import sharp from "sharp";
import { StorageClient } from "@supabase/storage-js";
import { fail } from "./records.js";
import { localGalleryEnabled, removeLocalPhotos, signLocalPhoto, storeLocalPhoto } from "./local-gallery-storage.js";

export const galleryUrlLifetime = 600;
export const acceptedImageTypes = ["image/jpeg", "image/png", "image/webp"];
const supportedFormats = ["jpeg", "png", "webp"];

export async function preparePhoto(bytes, createThumbnail) {
  let clean;
  let thumbnail;
  try {
    const image = sharp(bytes, { limitInputPixels: 40_000_000, failOn: "error" });
    const metadata = await image.metadata();
    if (!supportedFormats.includes(metadata.format) || (metadata.pages ?? 1) !== 1)
      throw new Error("Unsupported image format");
    clean = await image.rotate().jpeg({ quality: 92, mozjpeg: true }).toBuffer();
    if (createThumbnail) {
      thumbnail = await sharp(clean).resize({ width: 420, height: 420, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 80 }).toBuffer();
    }
  } catch {
    throw fail("Upload a valid JPEG, PNG or WebP image smaller than 40 megapixels", 400);
  }
  return { clean, thumbnail };
}

async function bucket() {
  const { GALLERY_STORAGE_URL, GALLERY_STORAGE_KEY, GALLERY_STORAGE_BUCKET } = process.env;
  if (!GALLERY_STORAGE_URL || !GALLERY_STORAGE_KEY || !GALLERY_STORAGE_BUCKET)
    throw fail("Private gallery storage is not configured", 503);
  const url = new URL(GALLERY_STORAGE_URL);
  const testHost = process.env.NODE_ENV === "test" && url.protocol === "http:" && url.hostname === "127.0.0.1";
  if ((url.protocol !== "https:" && !testHost) || url.pathname !== "/" || url.username || url.password || url.search || url.hash)
    throw fail("Invalid private gallery storage configuration", 503);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(GALLERY_STORAGE_BUCKET))
    throw fail("Invalid private gallery bucket name", 503);
  const headers = {
    apikey: GALLERY_STORAGE_KEY,
    ...(GALLERY_STORAGE_KEY.startsWith("sb_secret_") ? {} : { Authorization: "Bearer " + GALLERY_STORAGE_KEY }),
  };
  const client = new StorageClient(url.origin + "/storage/v1", headers,
    (input, options) => fetch(input, { ...options, signal: AbortSignal.timeout(20000), redirect: "error" }));
  const { data, error } = await client.getBucket(GALLERY_STORAGE_BUCKET);
  if (error || data?.public !== false) throw fail("Gallery bucket must be accessible and private", 503);
  return client.from(GALLERY_STORAGE_BUCKET);
}

export async function storePhoto(key, bytes) {
  if (localGalleryEnabled()) return storeLocalPhoto(key, bytes);
  const { error } = await (await bucket()).upload(key, bytes, { contentType: "image/jpeg", upsert: false, cacheControl: "0" });
  if (error) throw fail("Could not save the photo to private storage", 502);
}

export async function removePhotos(keys) {
  try {
    if (localGalleryEnabled()) return await removeLocalPhotos(keys);
    const { error } = await (await bucket()).remove(keys);
    if (error) console.error("Gallery cleanup failed for", keys.join(", "));
  } catch {
    console.error("Gallery cleanup failed for", keys.join(", "));
  }
}

export async function signPhotos(keys) {
  if (!keys.length) return new Map();
  if (localGalleryEnabled())
    return new Map(keys.map((key) => [key, signLocalPhoto(key, galleryUrlLifetime)]));
  const { data, error } = await (await bucket()).createSignedUrls(keys, galleryUrlLifetime);
  if (error || data.some((row) => !row.signedUrl)) throw fail("Could not open photos from private storage", 502);
  return new Map(data.map((row) => [row.path, row.signedUrl]));
}

export async function signDownload(key, filename) {
  if (localGalleryEnabled()) return signLocalPhoto(key, galleryUrlLifetime, filename);
  const { data, error } = await (await bucket()).createSignedUrl(key, galleryUrlLifetime, { download: filename });
  if (error || !data?.signedUrl) throw fail("Could not open the photo from private storage", 502);
  return data.signedUrl;
}
