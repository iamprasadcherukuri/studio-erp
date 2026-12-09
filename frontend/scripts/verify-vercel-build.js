import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { resolveApiBase } from "../src/services/api-base.js";
import { websiteStarter } from "../src/pages/website-starter.mjs";

const api = resolveApiBase(process.env.VITE_API_URL);
assert.ok(api.startsWith("https://"), "Provide the same HTTPS backend origin used to build the artifact");
const output = new URL("../.vercel/output/", import.meta.url);
const config = JSON.parse(await readFile(new URL("config.json", output), "utf8"));
assert.equal(config.version, 3);
const rewriteIndex = config.routes.findIndex((route) => route.dest === api + "/$1");
const spaIndex = config.routes.findIndex((route) => route.dest === "/index.html");
const filesystemIndex = config.routes.findIndex((route) => route.handle === "filesystem");
assert.ok(rewriteIndex >= 0 && rewriteIndex < filesystemIndex && filesystemIndex < spaIndex);
const apiRoute = config.routes[rewriteIndex];
for (const path of ["/public/website", "/customer-portal/status", "/health"]) {
  assert.equal(("/api" + path).replace(new RegExp(apiRoute.src), apiRoute.dest), api + path);
}
const spaRoute = new RegExp(config.routes[spaIndex].src);
assert.ok(["/website", "/customer", "/gallery-management"].every((path) => spaRoute.test(path)));
const missingImageRoute = config.routes.slice(filesystemIndex + 1, spaIndex)
  .find((route) => route.status === 404 && new RegExp(route.src).test("/website-media/missing.webp"));
assert.ok(missingImageRoute, "Missing public images must return 404 before the SPA fallback");
const starterImages = new Set(Object.values(websiteStarter).flatMap((block) => block.images));
for (const filename of starterImages) {
  const data = await readFile(new URL("static" + filename, output));
  assert.equal(data.toString("ascii", 0, 4), "RIFF");
  assert.equal(data.toString("ascii", 8, 12), "WEBP");
}
assert.ok(config.routes.some((route) => route.headers?.["Content-Security-Policy"]?.includes("connect-src 'self';")));

const index = await readFile(new URL("static/index.html", output), "utf8");
const files = await readdir(new URL("static/assets/", output));
const entry = index.match(/<script[^>]+src="\/assets\/([^"]+\.js)"/)?.[1];
assert.ok(entry && files.includes(entry), "The generated index references a built script");
for (const name of files.filter((file) => file.endsWith(".js"))) {
  const script = await readFile(new URL("static/assets/" + name, output), "utf8");
  assert.ok(!script.includes(new URL(api).origin), "The backend origin belongs in the proxy, not in browser bundles");
}
console.log("PASS: Vercel API forwarding, same-origin client, static assets and SPA route fallback.");
