import assert from "node:assert/strict";
import test from "node:test";

test("local gallery links expire, reject tampering and stay disabled in production", async () => {
  process.env.DATABASE_TARGET = "local";
  process.env.DATABASE_URL = "postgresql://fixture@127.0.0.1/studio_test";
  process.env.JWT_SECRET = "local-gallery-fixture-signing-key";
  process.env.NODE_ENV = "development";
  process.env.GALLERY_STORAGE_LOCAL = "true";
  const { serveLocalPhoto, signLocalPhoto } = await import("../services/local-gallery-storage.js");
  const object = "galleries/1/636dc774-4b65-4ba0-99fe-73cdd5242f17.jpg";

  function request(link, change = () => {}) {
    const url = new URL(link, "http://localhost");
    change(url.searchParams);
    const result = { status: 200 };
    const response = {
      status(code) { result.status = code; return this; },
      json() {},
      attachment(filename) { result.filename = filename; return this; },
      set(header, value) { result[header] = value; return this; },
      sendFile(path, options) { result.path = path; result.options = options; },
    };
    serveLocalPhoto({ query: Object.fromEntries(url.searchParams) }, response, (error) => { throw error; });
    return result;
  }

  const valid = signLocalPhoto(object, 600, "demo.jpg");
  const result = request(valid);
  assert.equal(result.status, 200);
  assert.equal(result.filename, "demo.jpg");
  assert.equal(result["Cache-Control"], "private, no-store");
  assert.equal(result.options.dotfiles, "allow");
  assert.ok(result.path.replaceAll("\\", "/").endsWith("/.phase1-local/erp-gallery-storage/" + object));
  assert.equal(request(valid, (params) => params.set("filename", "different.jpg")).status, 404);
  assert.equal(request(valid, (params) => params.set("object", "../other.jpg")).status, 404);
  assert.equal(request(signLocalPhoto(object, -1)).status, 404);

  process.env.DATABASE_URL = "postgresql://fixture@db.example.test/studio_test";
  assert.equal(request(valid).status, 404);
  process.env.DATABASE_URL = "postgresql://fixture@127.0.0.1/studio_test";
  process.env.NODE_ENV = "production";
  assert.equal(request(valid).status, 404);
});
