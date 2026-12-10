import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { pool, transaction } from "../database/pool.js";
import { auth, admin } from "../middleware/auth.js";
import { fail } from "../services/records.js";

export const website = Router();
const id = z.coerce.number().int().positive().max(2147483647);
const text = (length) => z.string().trim().max(length);
const enquiry = z.object({
  name: text(120).min(2),
  email: text(254).pipe(z.email()),
  mobile: text(16).regex(/^\+?[0-9]{10,15}$/),
  event_date: z.iso.date().nullable().optional(),
  message: text(2000).min(5),
}).strict();
const statuses = z.enum(["New", "Contacted", "Closed"]);
const blocks = ["home", "about", "services", "portfolio", "packages", "gallery", "testimonials", "enquiry", "contact"];
const block = z.object({
  title: text(120),
  body: text(4000),
  images: z.array(z.union([
    z.url({ protocol: /^https$/ }),
    z.string().regex(/^\/website-media\/[a-z0-9-]+\.webp$/),
  ])).max(12),
}).strict();
const configuration = z.object({
  website_enabled: z.boolean(),
  online_enquiries_enabled: z.boolean(),
  package_prices_visible: z.boolean(),
  website_content: z.object({
    ...Object.fromEntries(blocks.map((key) => [key, block.optional()])),
    brand_name: text(120).optional(),
    whatsapp: text(15).regex(/^([1-9][0-9]{9,14})?$/).optional(),
  }).strict(),
  published_package_ids: z.array(id).max(500),
}).strict();
const settingsFields = "website_enabled,online_enquiries_enabled,package_prices_visible,website_content";
const intakeLimit = rateLimit({
  windowMs: 15 * 60_000, limit: 10,
  message: { error: "Too many enquiries. Try again later." },
});

async function audit(db, userId, action, entity, entityId, details = {}) {
  await db.query(
    "INSERT INTO audit_logs(user_id,action,entity,entity_id,details) VALUES($1,$2,$3,$4,$5)",
    [userId, action, entity, entityId, details],
  );
}

website.get("/public/website", async (req, res) => {
  const { rows: [settings] } = await pool.query(
    `SELECT name,phone,email,address,customer_portal_enabled,${settingsFields} FROM studio_settings WHERE id=1`,
  );
  if (!settings?.website_enabled) throw fail("Website unavailable", 404);
  const { rows: packages } = await pool.query(
    `SELECT name,description,CASE WHEN $1::boolean THEN amount END AS amount
     FROM packages WHERE active AND website_published ORDER BY name`,
    [settings.package_prices_visible],
  );
  const { name, phone, email, address, website_content, online_enquiries_enabled, customer_portal_enabled } = settings;
  res.json({ studio: { name, phone, email, address }, content: website_content, online_enquiries_enabled, customer_portal_enabled, packages });
});

async function submitEnquiry(input, source, userId) {
  return transaction(async (db) => {
    if (source === "Website") {
      const { rowCount } = await db.query(
        "SELECT 1 FROM studio_settings WHERE id=1 AND website_enabled AND online_enquiries_enabled FOR SHARE",
      );
      if (!rowCount) throw fail("Online enquiries are unavailable", 404);
    }
    const { rows: [row] } = await db.query(
      `INSERT INTO enquiries(name,email,mobile,event_date,message,source)
       VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
      [input.name, input.email, input.mobile, input.event_date ?? null, input.message, source],
    );
    await audit(db, userId, "create", "enquiries", row.id);
    return row;
  });
}

website.post("/public/enquiries", intakeLimit, async (req, res) => {
  await submitEnquiry(enquiry.parse(req.body), "Website", null);
  res.status(201).json({ received: true });
});
website.get("/enquiries", auth, async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const before = req.query.before === undefined ? null : id.parse(req.query.before);
  const { rows } = await pool.query(
    "SELECT * FROM enquiries WHERE ($1::int IS NULL OR id<$1) ORDER BY id DESC LIMIT 51", [before],
  );
  res.json({ data: rows.slice(0, 50), next: rows.length > 50 ? rows[49].id : null });
});
website.post("/enquiries", auth, async (req, res) => {
  res.status(201).json(await submitEnquiry(enquiry.parse(req.body), "Staff", req.user.id));
});
website.patch("/enquiries/:id", auth, async (req, res) => {
  const enquiryId = id.parse(req.params.id);
  const { status } = z.object({ status: statuses }).strict().parse(req.body);
  const updated = await transaction(async (db) => {
    const { rows: [row] } = await db.query(
      "UPDATE enquiries SET status=$2 WHERE id=$1 RETURNING *", [enquiryId, status],
    );
    if (!row) throw fail("Enquiry not found", 404);
    await audit(db, req.user.id, "update_status", "enquiries", row.id, { status });
    return row;
  });
  res.json(updated);
});

website.get("/website-management", auth, admin, async (req, res) => {
  const { rows: [settings] } = await pool.query(`SELECT ${settingsFields} FROM studio_settings WHERE id=1`);
  const { rows: packages } = await pool.query("SELECT id,name,active,website_published FROM packages ORDER BY name");
  res.set("Cache-Control", "private, no-store").json({ ...settings, packages });
});
website.put("/website-management", auth, admin, async (req, res) => {
  const input = configuration.parse(req.body);
  await transaction(async (db) => {
    await db.query(
      `UPDATE studio_settings SET website_enabled=$1,online_enquiries_enabled=$2,
       package_prices_visible=$3,website_content=$4 WHERE id=1`,
      [input.website_enabled, input.online_enquiries_enabled, input.package_prices_visible, input.website_content],
    );
    await db.query(
      `UPDATE packages SET website_published=id=ANY($1::integer[])
       WHERE website_published IS DISTINCT FROM (id=ANY($1::integer[]))`,
      [input.published_package_ids],
    );
    await audit(db, req.user.id, "update", "website_management", 1);
  });
  res.json({ saved: true });
});
