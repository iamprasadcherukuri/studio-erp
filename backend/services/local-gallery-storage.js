import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { config, databaseTarget } from "../config/env.js";

const root = fileURLToPath(new URL("../../.phase1-local/erp-gallery-storage/", import.meta.url));
const keyPattern = /^(galleries|album-proofs)\/[1-9][0-9]{0,9}\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?:-thumb)?\.jpg$/;
const key = createHmac("sha256", config.secret).update("studio-local-gallery/v1").digest();
const signature = (object, expires, filename) =>
  createHmac("sha256", key).update(JSON.stringify([object, expires, filename])).digest();

export function localGalleryEnabled() {
  if (databaseTarget !== "local" || process.env.NODE_ENV !== "development" ||
    process.env.GALLERY_STORAGE_LOCAL !== "true") return false;
  return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(process.env.DATABASE_URL).hostname);
}

function objectPath(object) {
  if (typeof object !== "string" || !keyPattern.test(object)) throw new Error("Invalid local gallery object");
  return resolve(root, object);
}

export async function storeLocalPhoto(object, bytes) {
  const path = objectPath(object);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes, { flag: "wx" });
}

export async function removeLocalPhotos(objects) {
  await Promise.all(objects.map((object) => rm(objectPath(object), { force: true })));
}

export function signLocalPhoto(object, lifetime, filename = "") {
  objectPath(object);
  const expires = Math.floor(Date.now() / 1000) + lifetime;
  const query = new URLSearchParams({ object, expires: String(expires), filename, token: signature(object, expires, filename).toString("hex") });
  return "/api/local-gallery-files?" + query;
}

export function serveLocalPhoto(req, res, next) {
  const { object, expires, filename, token } = req.query;
  const deadline = Number(expires);
  if (!localGalleryEnabled() || typeof object !== "string" || !keyPattern.test(object) ||
    typeof filename !== "string" || filename.length > 200 || typeof token !== "string" ||
    !/^[a-f0-9]{64}$/.test(token) || typeof expires !== "string" || !/^\d{1,12}$/.test(expires) ||
    deadline <= Math.floor(Date.now() / 1000) ||
    !timingSafeEqual(signature(object, deadline, filename), Buffer.from(token, "hex"))) {
    return res.status(404).json({ error: "Photo unavailable" });
  }
  if (filename) res.attachment(filename);
  res.set("Cache-Control", "private, no-store");
  res.sendFile(objectPath(object), { cacheControl: false, dotfiles: "allow" }, (error) => {
    if (error) next(error);
  });
}
