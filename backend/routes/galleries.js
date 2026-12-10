import { randomUUID } from "node:crypto";
import { Router, raw } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { pool, transaction } from "../database/pool.js";
import { auth, admin } from "../middleware/auth.js";
import { fail } from "../services/records.js";
import { notifyCustomer } from "../services/portal-notifications.js";
import {
  acceptedImageTypes, preparePhoto, storePhoto, removePhotos, signPhotos, signDownload,
} from "../services/gallery-storage.js";

export const galleryManagement = Router();
export const customerGalleries = Router();
const id = z.coerce.number().int().positive().max(2147483647);
const uploadLimit = rateLimit({ windowMs: 60_000, limit: 120, message: { error: "Upload limit reached. Try again shortly." } });
const imageBody = raw({ type: acceptedImageTypes, limit: "12mb", inflate: false });
const galleryFlags = z.object({
  photo_downloads_enabled: z.boolean(),
  photo_selection_enabled: z.boolean(),
  album_approval_enabled: z.boolean(),
}).strict();
const portalFlags = "photo_downloads_enabled,photo_selection_enabled,album_approval_enabled";
const cursors = (req) => req.query.after === undefined ? 0 : id.parse(req.query.after);
const audit = (db, userId, action, entity, target, details = {}) =>
  db.query("INSERT INTO audit_logs(user_id,action,entity,entity_id,details) VALUES($1,$2,$3,$4,$5)",
    [userId, action, entity, target, details]);

async function imageUpload(req, prefix, thumbnail) {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw fail("An image upload is required", 415);
  const { clean, thumbnail: preview } = await preparePhoto(req.body, thumbnail);
  const base = prefix + "/" + randomUUID();
  const storage_key = base + ".jpg";
  const thumbnail_key = thumbnail ? base + "-thumb.jpg" : null;
  try {
    await storePhoto(storage_key, clean);
    if (thumbnail_key) await storePhoto(thumbnail_key, preview);
  } catch (error) {
    if (error.status !== 503) await removePhotos([storage_key, thumbnail_key].filter(Boolean));
    throw error;
  }
  return { storage_key, thumbnail_key };
}

async function pictureRows(galleryId, after) {
  const { rows } = await pool.query(
    "SELECT id,filename,selected,thumbnail_key FROM gallery_photos WHERE gallery_id=$1 AND id>$2 ORDER BY id LIMIT 31",
    [galleryId, after],
  );
  const page = rows.slice(0, 30);
  const urls = await signPhotos(page.map((photo) => photo.thumbnail_key));
  return {
    data: page.map(({ thumbnail_key, ...photo }) => ({ ...photo, thumbnail_url: urls.get(thumbnail_key) })),
    next: rows.length > 30 ? page.at(-1).id : null,
  };
}

galleryManagement.use(auth, (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
galleryManagement.put("/settings", admin, async (req, res) => {
  const flags = galleryFlags.parse(req.body);
  await transaction(async (db) => {
    await db.query(
      "UPDATE studio_settings SET photo_downloads_enabled=$1,photo_selection_enabled=$2,album_approval_enabled=$3 WHERE id=1",
      [flags.photo_downloads_enabled, flags.photo_selection_enabled, flags.album_approval_enabled],
    );
    await audit(db, req.user.id, "configure_gallery", "studio_settings", 1, flags);
  });
  res.json(flags);
});
galleryManagement.get("/", async (req, res) => {
  const before = req.query.before === undefined ? null : id.parse(req.query.before);
  const { rows } = await pool.query(
    `SELECT g.id,g.title,g.booking_id,g.published_at,g.selected_at,c.name AS customer_name,
      (SELECT count(*)::int FROM gallery_photos ph WHERE ph.gallery_id=g.id) AS photo_count,
      (SELECT count(*)::int FROM gallery_photos ph WHERE ph.gallery_id=g.id AND ph.selected) AS selected_count
     FROM photo_galleries g JOIN bookings b ON b.id=g.booking_id JOIN customers c ON c.id=b.customer_id
     WHERE ($1::int IS NULL OR g.id<$1) ORDER BY g.id DESC LIMIT 51`, [before],
  );
  res.json({ data: rows.slice(0, 50), next: rows.length > 50 ? rows[49].id : null });
});
galleryManagement.post("/", async (req, res) => {
  const body = z.object({ booking_id: id, title: z.string().trim().min(2).max(120) }).strict().parse(req.body);
  const gallery = await transaction(async (db) => {
    const { rows: [row] } = await db.query(
      "INSERT INTO photo_galleries(booking_id,title,created_by) VALUES($1,$2,$3) RETURNING id,booking_id,title",
      [body.booking_id, body.title, req.user.id],
    );
    await audit(db, req.user.id, "create", "photo_galleries", row.id);
    return row;
  });
  res.status(201).json(gallery);
});
galleryManagement.get("/:id/photos", async (req, res) => {
  const galleryId = id.parse(req.params.id);
  res.json(await pictureRows(galleryId, cursors(req)));
});
galleryManagement.post("/:id/photos", uploadLimit, imageBody, async (req, res) => {
  const galleryId = id.parse(req.params.id);
  const filename = z.string().trim().min(1).max(180).parse(req.query.filename)
    .replace(/\.[^.]+$/, "").replace(/[^\p{L}\p{N}_ ().-]/gu, "_") + ".jpg";
  if (!(await pool.query("SELECT 1 FROM photo_galleries WHERE id=$1", [galleryId])).rowCount)
    throw fail("Gallery not found", 404);
  const image = await imageUpload(req, "galleries/" + galleryId, true);
  try {
    const photo = await transaction(async (db) => {
      const { rows: [row] } = await db.query(
        "INSERT INTO gallery_photos(gallery_id,storage_key,thumbnail_key,filename) VALUES($1,$2,$3,$4) RETURNING id,filename",
        [galleryId, image.storage_key, image.thumbnail_key, filename],
      );
      await audit(db, req.user.id, "upload_photo", "photo_galleries", galleryId, { photo_id: row.id });
      return row;
    });
    res.status(201).json(photo);
  } catch (error) {
    await removePhotos([image.storage_key, image.thumbnail_key]);
    throw error;
  }
});
galleryManagement.patch("/:id/publication", async (req, res) => {
  const galleryId = id.parse(req.params.id);
  const { published } = z.object({ published: z.boolean() }).strict().parse(req.body);
  const gallery = await transaction(async (db) => {
    const { rows: [row] } = await db.query(
      `SELECT g.shared_with,g.published_at,b.customer_id,b.status FROM photo_galleries g JOIN bookings b ON b.id=g.booking_id
       WHERE g.id=$1 FOR UPDATE OF g,b`, [galleryId],
    );
    if (!row) throw fail("Gallery not found", 404);
    if (published) {
      if (row.status === "cancelled" || (row.shared_with !== null && row.shared_with !== row.customer_id))
        throw fail("This gallery cannot be published for the current booking customer", 409);
      if (!(await db.query("SELECT 1 FROM gallery_photos WHERE gallery_id=$1 LIMIT 1", [galleryId])).rowCount)
        throw fail("Upload a photo before publishing", 409);
    }
    const { rows: [saved] } = await db.query(
      `UPDATE photo_galleries SET published_at=CASE WHEN $2 THEN now() ELSE NULL END,
       shared_with=CASE WHEN $2 THEN $3 ELSE shared_with END WHERE id=$1 RETURNING id,published_at`,
      [galleryId, published, row.customer_id],
    );
    await audit(db, req.user.id, published ? "publish" : "unpublish", "photo_galleries", galleryId);
    if (published && !row.published_at)
      await notifyCustomer(db, row.customer_id, "Photos are ready", "Your private photo gallery is available in your booking.");
    return saved;
  });
  res.json(gallery);
});
galleryManagement.get("/bookings/:id/albums", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT a.id,a.album_type,a.size,a.status,p.id AS proof_id,p.status AS proof_status,p.feedback
     FROM albums a LEFT JOIN LATERAL (
       SELECT id,status,feedback FROM album_proofs WHERE album_id=a.id ORDER BY id DESC LIMIT 1
     ) p ON true WHERE a.booking_id=$1 ORDER BY a.id DESC`, [id.parse(req.params.id)],
  );
  res.json(rows);
});
galleryManagement.post("/albums/:id/proofs", uploadLimit, imageBody, async (req, res) => {
  const albumId = id.parse(req.params.id);
  if (!(await pool.query("SELECT 1 FROM albums WHERE id=$1", [albumId])).rowCount)
    throw fail("Album not found", 404);
  const { storage_key } = await imageUpload(req, "album-proofs/" + albumId, false);
  try {
    const proof = await transaction(async (db) => {
      const { rows: [album] } = await db.query(
        `SELECT a.status,b.customer_id,b.status AS booking_status FROM albums a JOIN bookings b ON b.id=a.booking_id
         WHERE a.id=$1 FOR UPDATE OF a,b`, [albumId],
      );
      if (!album || album.booking_status === "cancelled" || !["Design", "Customer Approval"].includes(album.status))
        throw fail("Move the album to Design before sending a proof", 409);
      const { rows: [previous] } = await db.query(
        "SELECT shared_with FROM album_proofs WHERE album_id=$1 ORDER BY id DESC LIMIT 1", [albumId],
      );
      if (previous && previous.shared_with !== album.customer_id)
        throw fail("A proof was already shared with another booking customer", 409);
      await db.query("UPDATE album_proofs SET status='Superseded' WHERE album_id=$1 AND status='Pending'", [albumId]);
      const { rows: [row] } = await db.query(
        `INSERT INTO album_proofs(album_id,shared_with,storage_key,created_by) VALUES($1,$2,$3,$4)
         RETURNING id,status`, [albumId, album.customer_id, storage_key, req.user.id],
      );
      await db.query("UPDATE albums SET status='Customer Approval' WHERE id=$1", [albumId]);
      await audit(db, req.user.id, "publish_proof", "albums", albumId, { proof_id: row.id });
      await notifyCustomer(db, album.customer_id, "Album proof ready", "An album proof is ready for your review.");
      return row;
    });
    res.status(201).json(proof);
  } catch (error) {
    await removePhotos([storage_key]);
    throw error;
  }
});

const ownGallery = `FROM photo_galleries g JOIN bookings b ON b.id=g.booking_id
  WHERE g.booking_id=$1 AND b.customer_id=$2 AND g.shared_with=$2 AND g.published_at IS NOT NULL AND b.status<>'cancelled'`;

customerGalleries.get("/bookings/:id/gallery", async (req, res) => {
  const { rows: [gallery] } = await pool.query(
    "SELECT g.id,g.title,g.selected_at " + ownGallery, [id.parse(req.params.id), req.customer.id],
  );
  if (!gallery) throw fail("Published gallery not found", 404);
  const { rows: [flags] } = await pool.query("SELECT " + portalFlags + " FROM studio_settings WHERE id=1");
  const { rows: selected } = await pool.query("SELECT id FROM gallery_photos WHERE gallery_id=$1 AND selected ORDER BY id", [gallery.id]);
  res.json({ ...gallery, ...flags, selected_ids: selected.map(({ id }) => id), ...await pictureRows(gallery.id, cursors(req)) });
});
customerGalleries.get("/bookings/:id/gallery/photos/:photo/download", async (req, res) => {
  const { rows: [photo] } = await pool.query(
    `SELECT ph.storage_key,ph.filename FROM gallery_photos ph
     WHERE ph.gallery_id=(SELECT g.id ${ownGallery}) AND ph.id=$3
     AND EXISTS(SELECT 1 FROM studio_settings WHERE id=1 AND photo_downloads_enabled)`,
    [id.parse(req.params.id), req.customer.id, id.parse(req.params.photo)],
  );
  if (!photo) throw fail("Photo download unavailable", 404);
  res.json({ url: await signDownload(photo.storage_key, photo.filename) });
});
customerGalleries.put("/bookings/:id/gallery/selection", async (req, res) => {
  const bookingId = id.parse(req.params.id);
  const { photo_ids, submit } = z.object({
    photo_ids: z.array(id).max(1000), submit: z.boolean(),
  }).strict().parse(req.body);
  const selected = [...new Set(photo_ids)];
  if (submit && !selected.length) throw fail("Select at least one photo");
  const result = await transaction(async (db) => {
    const { rowCount: enabled } = await db.query("SELECT 1 FROM studio_settings WHERE id=1 AND photo_selection_enabled FOR SHARE");
    if (!enabled) throw fail("Photo selection is unavailable", 404);
    const { rows: [gallery] } = await db.query(
      "SELECT g.id,g.selected_at " + ownGallery + " FOR UPDATE OF g,b", [bookingId, req.customer.id],
    );
    if (!gallery) throw fail("Published gallery not found", 404);
    if (gallery.selected_at) throw fail("Photo selection was already submitted", 409);
    const { rowCount } = await db.query("SELECT 1 FROM gallery_photos WHERE gallery_id=$1 AND id=ANY($2::integer[])", [gallery.id, selected]);
    if (rowCount !== selected.length) throw fail("Every selected photo must belong to this gallery");
    await db.query(
      "UPDATE gallery_photos SET selected=(id=ANY($2::integer[])) WHERE gallery_id=$1 AND selected IS DISTINCT FROM (id=ANY($2::integer[]))",
      [gallery.id, selected],
    );
    if (submit) {
      await db.query("UPDATE photo_galleries SET selected_at=now() WHERE id=$1", [gallery.id]);
      await audit(db, null, "submit_selection", "photo_galleries", gallery.id, { customer_id: req.customer.id, count: selected.length });
    }
    return { selected_count: selected.length, submitted: submit };
  });
  res.json(result);
});

const ownProof = ` FROM album_proofs p JOIN albums a ON a.id=p.album_id JOIN bookings b ON b.id=a.booking_id
  WHERE a.id=$1 AND b.customer_id=$2 AND p.shared_with=$2 AND p.status<>'Superseded' AND b.status<>'cancelled'`;

customerGalleries.get("/albums/:id/proof", async (req, res) => {
  const { rows: [proof] } = await pool.query(
    `SELECT p.id,p.storage_key,p.status,p.feedback${ownProof}
     AND EXISTS(SELECT 1 FROM studio_settings WHERE id=1 AND album_approval_enabled) ORDER BY p.id DESC LIMIT 1`,
    [id.parse(req.params.id), req.customer.id],
  );
  if (!proof) throw fail("Album proof not found", 404);
  const { storage_key, ...data } = proof;
  const urls = await signPhotos([storage_key]);
  res.json({ ...data, url: urls.get(storage_key) });
});
customerGalleries.post("/albums/:id/proofs/:proof/response", async (req, res) => {
  const albumId = id.parse(req.params.id);
  const proofId = id.parse(req.params.proof);
  const { status, feedback } = z.object({
    status: z.enum(["Approved", "Changes Requested"]), feedback: z.string().trim().max(2000).default(""),
  }).strict().parse(req.body);
  if (status === "Changes Requested" && !feedback) throw fail("Describe the requested changes");
  await transaction(async (db) => {
    if (!(await db.query("SELECT 1 FROM studio_settings WHERE id=1 AND album_approval_enabled FOR SHARE")).rowCount)
      throw fail("Album approval is unavailable", 404);
    const { rows: [proof] } = await db.query(
      `SELECT p.status,a.status AS album_status${ownProof} AND p.id=$3 FOR UPDATE OF p,a,b`,
      [albumId, req.customer.id, proofId],
    );
    if (!proof) throw fail("Album proof not found", 404);
    if (proof.status !== "Pending" || proof.album_status !== "Customer Approval") throw fail("This proof is no longer awaiting a response", 409);
    await db.query("UPDATE album_proofs SET status=$2,feedback=$3,responded_at=now() WHERE id=$1", [proofId, status, feedback]);
    if (status === "Changes Requested") await db.query("UPDATE albums SET status='Design' WHERE id=$1", [albumId]);
    await audit(db, null, "respond_to_proof", "albums", albumId, { customer_id: req.customer.id, proof_id: proofId, status });
  });
  res.json({ status });
});
