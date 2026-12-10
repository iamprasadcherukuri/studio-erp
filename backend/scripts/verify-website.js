import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { businessDate } from "../../shared/business-date.mjs";
import { once } from "node:events";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import dotenv from "dotenv";
import jwt from "jsonwebtoken";
import pg from "pg";
import sharp from "sharp";

dotenv.config({ path: new URL("../.env", import.meta.url), quiet: true });
const dbUrl = new URL(process.env.DATABASE_URL);
assert.ok(["localhost", "127.0.0.1"].includes(dbUrl.hostname));
assert.match(dbUrl.pathname, /^\/studio_(erp|test)$/);
const schema = "studio_website_test_" + randomBytes(6).toString("hex");
process.env.DB_SCHEMA = schema;
process.env.DATABASE_TARGET = "local";
process.env.NODE_ENV = "test";
const db = new pg.Client({ connectionString: dbUrl.href });
await db.connect();
const { app } = await import("../server.js");
const { pool } = await import("../database/pool.js");
let server;
let storage;
let gateway;
try {
  const sql = await readFile(new URL("../database/install_all.sql", import.meta.url), "utf8");
  await db.query(sql.replace(/\bstudio\b/g, schema));
  await db.query(`SET search_path TO ${schema},public`);
  const { rows: users } = await db.query(
    "INSERT INTO users(name,email,password_hash,role_id) SELECT name,name||'@example.test','unused',id FROM roles RETURNING id,name,password_version",
  );
  const { rows: packages } = await db.query(
    "INSERT INTO packages(name,amount,active) VALUES('Portrait',1250,true),('Internal',5000,true),('Retired',2000,false) RETURNING id,name",
  );
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port + "/api";
  async function request(path, expected, { method = "GET", body, role, token, pdf, raw } = {}) {
    const headers = {};
    if (body) headers["Content-Type"] = "application/json";
    if (role) {
      const user = users.find((candidate) => candidate.name === role);
      headers.Authorization = "Bearer " + jwt.sign({ sub: user.id, pv: user.password_version }, process.env.JWT_SECRET);
    }
    if (token) headers.Authorization = "Bearer " + token;
    if (raw) headers["Content-Type"] = "image/jpeg";
    const response = await fetch(origin + path, { method, headers, body: raw ?? JSON.stringify(body) });
    if (pdf) {
      assert.equal(response.status, expected);
      assert.match(response.headers.get("Content-Type"), /^application\/pdf/);
      assert.equal(Buffer.from(await response.arrayBuffer()).subarray(0, 4).toString(), "%PDF");
      return;
    }
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  }

  const enquiry = { name: "Portal Test", email: "portrait@example.test", mobile: "9876543210", message: "Portrait session enquiry" };
  const content = {
    website_enabled: true,
    online_enquiries_enabled: true,
    package_prices_visible: false,
    website_content: {
      brand_name: "Portrait and Events",
      home: { title: "Portrait studio", body: "Portrait sessions", images: ["/website-media/courtyard-wedding.webp"] },
      gallery: { title: "Your private gallery", body: "View your booking photographs securely.", images: [] },
    },
    published_package_ids: packages.filter(({ name }) => name !== "Internal").map(({ id }) => id),
  };
  await request("/health", 200);
  await request("/public/website", 404);
  await request("/public/enquiries", 404, { method: "POST", body: enquiry });
  await request("/enquiries", 401);
  await request("/website-management", 403, { role: "staff" });
  await request("/website-management", 200, { method: "PUT", role: "admin", body: content });
  const website = await request("/public/website", 200);
  assert.deepEqual(website.content, content.website_content);
  await request("/website-management", 400, { method: "PUT", role: "admin", body: {
    ...content, website_content: { home: { ...content.website_content.home, images: ["/api/settings"] } },
  } });
  assert.deepEqual(website.packages, [{ name: "Portrait", description: null, amount: null }]);
  await request("/website-management", 200, { method: "PUT", role: "admin", body: { ...content, package_prices_visible: true } });
  assert.equal((await request("/public/website", 200)).packages[0].amount, "1250.00");
  await request("/public/enquiries", 400, { method: "POST", body: { ...enquiry, email: "invalid" } });
  assert.deepEqual(await request("/public/enquiries", 201, { method: "POST", body: enquiry }), { received: true });
  const result = await request("/enquiries", 200, { role: "staff" });
  assert.equal(result.data.length, 1);
  assert.equal(result.data[0].source, "Website");
  const updated = await request("/enquiries/" + result.data[0].id, 200,
    { method: "PATCH", role: "staff", body: { status: "Contacted" } });
  assert.equal(updated.status, "Contacted");
  assert.equal((await db.query("SELECT id FROM audit_logs WHERE entity='enquiries'")).rowCount, 2);
  console.log("PASS: website publishing, pricing, permissions, enquiry intake, staff review and audit records");

  const { rows: [customer] } = await db.query("INSERT INTO customers(name,mobile) VALUES('Quote Test','9876543210') RETURNING id");
  const { rows: [eventType] } = await db.query("SELECT id FROM event_types ORDER BY id LIMIT 1");
  const quotation = {
    enquiry_id: updated.id, customer_id: customer.id, event_type_id: eventType.id,
    package_id: null, event_date: "2099-06-01", location: "Test studio",
    total_amount: "1200.00", discount_type: "PERCENTAGE", discount_value: "10",
    terms: "Test terms", valid_until: "2099-05-31",
  };
  await request("/quotations", 401);
  const created = await request("/quotations", 201, { method: "POST", role: "staff", body: quotation });
  assert.equal(created.agreed_amount, "1080.00");
  const quotePath = "/quotations/" + created.id;
  const edit = await request(quotePath, 200, { method: "PUT", role: "staff", body: { ...quotation, version: created.version } });
  await request(quotePath, 409, { method: "PUT", role: "staff", body: { ...quotation, version: created.version } });
  await request(quotePath + "/booking", 409, { method: "POST", role: "admin" });
  await request(quotePath + "/status", 403, { method: "POST", role: "staff", body: { status: "Issued", version: edit.version } });
  const issue = await request(quotePath + "/status", 200, { method: "POST", role: "admin", body: { status: "Issued", version: edit.version } });
  await request(quotePath, 409, { method: "PUT", role: "staff", body: { ...quotation, version: issue.version } });
  await request(quotePath + "/status", 200, { method: "POST", role: "admin", body: { status: "Approved", version: issue.version } });
  const conversion = await request(quotePath + "/booking", 201, { method: "POST", role: "admin" });
  const retry = await request(quotePath + "/booking", 200, { method: "POST", role: "admin" });
  assert.equal(retry.booking_id, conversion.booking_id);
  assert.equal(retry.created, false);
  const { rows: [booking] } = await db.query("SELECT * FROM bookings WHERE id=$1", [conversion.booking_id]);
  assert.equal(booking.agreed_amount, "1080.00");
  assert.equal(booking.status, "confirmed");
  assert.equal((await db.query("SELECT id FROM bookings WHERE customer_id=$1", [customer.id])).rowCount, 1);
  console.log("PASS: enquiry to quotation to confirmed booking, including approvals, stale edits and conversion retries");

  const portal = "/customer-portal";
  const management = "/customer-portal-management";
  const { rows: [other] } = await db.query(
    "INSERT INTO customers(name,mobile,email) VALUES('Other Customer','9876543211','other@example.test') RETURNING id",
  );
  await db.query("UPDATE customers SET email='owner@example.test' WHERE id=$1", [customer.id]);
  await request(portal + "/status", 404);
  await request(management, 403, { role: "staff" });
  await request(management + "/settings", 200, { method: "PUT", role: "admin", body: { enabled: true } });
  await request(management + "/settings", 200, { method: "PUT", role: "admin", body: { registration_enabled: false } });
  assert.equal((await request(portal + "/status", 200)).registration_enabled, false);
  await request(portal + "/activate", 404, { method: "POST", body: { invitation: "unused", password: "unused" } });
  await request(management + "/settings", 200, { method: "PUT", role: "admin", body: { registration_enabled: true } });
  await request(management + "/invite", 409, {
    method: "POST", role: "admin", body: { customer_id: customer.id, email: "different@example.test" },
  });
  const password = "Test-passphrase-for-customer!";
  async function customerToken(customerId, email) {
    const { invitation } = await request(management + "/invite", 201, {
      method: "POST", role: "admin", body: { customer_id: customerId, email },
    });
    await request(portal + "/activate", 200, { method: "POST", body: { invitation, password } });
    await request(portal + "/activate", 400, { method: "POST", body: { invitation, password } });
    return (await request(portal + "/login", 200, { method: "POST", body: { email, password } })).token;
  }
  const ownerToken = await customerToken(customer.id, "owner@example.test");
  const otherToken = await customerToken(other.id, "other@example.test");
  await request(portal + "/me", 401, { role: "admin" });
  await request("/auth/me", 401, { token: ownerToken });
  assert.equal((await request(portal + "/bookings", 200, { token: ownerToken })).data[0].id, conversion.booking_id);
  assert.equal((await request(portal + "/bookings", 200, { token: otherToken })).data.length, 0);
  await request(portal + "/bookings/" + conversion.booking_id, 404, { token: otherToken });

  const pending = await request("/quotations", 201, { method: "POST", role: "staff", body: quotation });
  const awaiting = await request("/quotations/" + pending.id + "/status", 200,
    { method: "POST", role: "admin", body: { status: "Issued", version: pending.version } });
  const responsePath = portal + "/quotations/" + pending.id + "/response";
  const response = { status: "Approved", version: awaiting.version };
  await request(responsePath, 404, { method: "POST", token: otherToken, body: response });
  await request(responsePath, 200, { method: "POST", token: ownerToken, body: response });
  await request(responsePath, 409, { method: "POST", token: ownerToken, body: response });

  const payment = await request("/payments", 201, {
    method: "POST", role: "admin", body: {
      booking_id: conversion.booking_id, date: businessDate(), amount: 100,
      payment_type: "Advance", method: "Cash", idempotency_key: randomUUID(),
    },
  });
  const invoice = await request("/invoices", 201, {
    method: "POST", role: "admin", body: {
      booking_id: conversion.booking_id, invoice_date: businessDate(), due_date: businessDate(),
      items: [{ description: "Photography", quantity: "1", unit_price: "1200" }],
      discount: "120", idempotency_key: randomUUID(),
    },
  });
  const receiptPath = portal + "/payments/" + payment.id + "/receipt";
  const invoicePath = portal + "/invoices/" + invoice.id + "/pdf";
  await request(receiptPath, 200, { token: ownerToken, pdf: true });
  await request(invoicePath, 200, { token: ownerToken, pdf: true });
  await request(receiptPath, 404, { token: otherToken });
  await request(invoicePath, 404, { token: otherToken });
  assert.equal((await request(portal + "/bookings", 200, { token: ownerToken })).data[0].outstanding, "980.00");

  const objects = new Map();
  let publicBucket = false;
  storage = createServer(async (incoming, outgoing) => {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    const path = incoming.url;
    const send = (data, status = 200) => outgoing.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
    if (path === "/storage/v1/bucket/test-galleries") return send({ id: "test-galleries", public: publicBucket });
    const uploadPrefix = "/storage/v1/object/test-galleries/";
    if (path.startsWith(uploadPrefix)) {
      const key = path.slice(uploadPrefix.length);
      objects.set(key, bytes);
      return send({ Key: "test-galleries/" + key });
    }
    const signPrefix = "/storage/v1/object/sign/test-galleries";
    const signed = (key) => "/object/sign/test-galleries/" + key + "?token=test";
    if (path === signPrefix) return send(JSON.parse(bytes).paths.map((key) =>
      objects.has(key) ? { path: key, signedURL: signed(key) } : { path: key, error: "missing" }));
    if (path.startsWith(signPrefix + "/")) return send({ signedURL: signed(path.slice(signPrefix.length + 1)) });
    return send({ message: "Unknown test storage path" }, 404);
  });
  storage.listen(0, "127.0.0.1");
  await once(storage, "listening");
  process.env.GALLERY_STORAGE_URL = "http://127.0.0.1:" + storage.address().port;
  process.env.GALLERY_STORAGE_KEY = "sb_secret_test_only";
  process.env.GALLERY_STORAGE_BUCKET = "test-galleries";
  const gallery = await request("/gallery-management", 201, {
    method: "POST", role: "staff", body: { booking_id: conversion.booking_id, title: "Private portraits" },
  });
  const galleryPath = portal + "/bookings/" + conversion.booking_id + "/gallery";
  const uploadPath = "/gallery-management/" + gallery.id + "/photos?filename=portrait.jpg";
  await request(galleryPath, 404, { token: ownerToken });
  await request(uploadPath, 400, { method: "POST", role: "staff", raw: Buffer.from("invalid image") });
  const image = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#804020" } }).jpeg().toBuffer();
  publicBucket = true;
  await request(uploadPath, 503, { method: "POST", role: "staff", raw: image });
  publicBucket = false;
  const photo = await request(uploadPath, 201, { method: "POST", role: "staff", raw: image });
  const thumbnail = [...objects.entries()].find(([key]) => key.endsWith("-thumb.jpg"))[1];
  assert.equal((await sharp(thumbnail).metadata()).width, 420);
  await request("/gallery-management/" + gallery.id + "/publication", 200, {
    method: "PATCH", role: "staff", body: { published: true },
  });
  const galleryData = await request(galleryPath, 200, { token: ownerToken });
  assert.match(galleryData.data[0].thumbnail_url, /token=test/);
  assert.equal(galleryData.data[0].storage_key, undefined);
  await request(galleryPath, 404, { token: otherToken });
  const photoDownload = galleryPath + "/photos/" + photo.id + "/download";
  await request(photoDownload, 404, { token: ownerToken });
  await request("/gallery-management/settings", 200, {
    method: "PUT", role: "admin",
    body: { photo_downloads_enabled: true, photo_selection_enabled: true, album_approval_enabled: true },
  });
  await request(photoDownload, 404, { token: otherToken });
  assert.match((await request(photoDownload, 200, { token: ownerToken })).url, /download=portrait.jpg/);
  const selection = { photo_ids: [photo.id], submit: true };
  await request(galleryPath + "/selection", 404, { method: "PUT", token: otherToken, body: selection });
  await request(galleryPath + "/selection", 400, { method: "PUT", token: ownerToken, body: { ...selection, photo_ids: [photo.id + 1] } });
  await request(galleryPath + "/selection", 200, { method: "PUT", token: ownerToken, body: selection });
  await request(galleryPath + "/selection", 409, { method: "PUT", token: ownerToken, body: selection });
  const { rows: [album] } = await db.query(
    "INSERT INTO albums(booking_id,album_type,size,pages,status) VALUES($1,'Standard','12x12',10,'Design') RETURNING id",
    [conversion.booking_id],
  );
  await request("/bookings/" + conversion.booking_id, 200, { method: "PUT", role: "staff", body: {
    customer_id: customer.id, event_type_id: eventType.id, event_date: quotation.event_date,
    location: quotation.location, total_amount: 1200, discount_type: "PERCENTAGE", discount_value: 10,
    status: "completed",
  } });
  const proofRoute = "/gallery-management/albums/" + album.id + "/proofs";
  const albumRoute = portal + "/albums/" + album.id;
  const proof = await request(proofRoute, 201, { method: "POST", role: "staff", raw: image });
  const albumUpdate = {
    booking_id: conversion.booking_id, album_type: "Standard", size: "12x12", pages: 10,
    printing_cost: 0, status: "Printing",
  };
  await request("/albums/" + album.id, 409, { method: "PUT", role: "staff", body: albumUpdate });
  await request(albumRoute + "/proof", 404, { token: otherToken });
  assert.equal((await request(albumRoute + "/proof", 200, { token: ownerToken })).id, proof.id);
  const proofResponse = albumRoute + "/proofs/" + proof.id + "/response";
  await request(proofResponse, 404, { method: "POST", token: otherToken, body: { status: "Approved" } });
  await request(proofResponse, 200, {
    method: "POST", token: ownerToken, body: { status: "Changes Requested", feedback: "Change the cover." },
  });
  const revision = await request(proofRoute, 201, { method: "POST", role: "staff", raw: image });
  await request(albumRoute + "/proofs/" + revision.id + "/response", 200,
    { method: "POST", token: ownerToken, body: { status: "Approved" } });
  await request("/albums/" + album.id, 200, { method: "PUT", role: "staff", body: albumUpdate });
  await request("/albums/" + album.id, 200, { method: "PUT", role: "staff", body: { ...albumUpdate, status: "Delivered",
    actual_delivery: businessDate(), acknowledgement: "Received by customer" } });
  const finalBooking = await request(portal + "/bookings/" + conversion.booking_id, 200, { token: ownerToken });
  assert.equal(finalBooking.albums[0].status, "Delivered");
  const finalSummary = (await request(portal + "/bookings", 200, { token: ownerToken })).data[0];
  for (const [key, value] of Object.entries(finalSummary)) assert.deepEqual(finalBooking[key], value, key);
  await request("/gallery-management/" + gallery.id + "/publication", 200, {
    method: "PATCH", role: "staff", body: { published: false },
  });
  await request(galleryPath, 404, { token: ownerToken });
  console.log("PASS: private bucket enforcement, image decoding, thumbnails, gallery isolation, selection and album proof revisions");

  const checkouts = new Map();
  const externalMessages = [];
  gateway = createServer(async (incoming, outgoing) => {
    const send = (data, code = 200) => outgoing.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(data));
    const url = new URL(incoming.url, "http://127.0.0.1");
    if (url.pathname === "/emails" || url.pathname === "/v99.0/123/messages") {
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      externalMessages.push({ path: url.pathname, body: JSON.parse(Buffer.concat(chunks)) });
      return send(url.pathname === "/emails" ? { id: "email_test" } : { messages: [{ id: "whatsapp_test" }] });
    }
    if (url.pathname !== "/v1/payment_links") return send({}, 404);
    if (incoming.method === "GET") {
      const link = checkouts.get(url.searchParams.get("reference_id"));
      return send({ payment_links: link ? [link] : [] });
    }
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    if (checkouts.has(body.reference_id)) return send({}, 400);
    const link = {
      id: "plink_Test" + (checkouts.size + 1), reference_id: body.reference_id,
      amount: body.amount, currency: "INR", status: "created",
      short_url: "https://rzp.io/i/test" + (checkouts.size + 1),
    };
    checkouts.set(body.reference_id, link);
    return send(link);
  });
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  process.env.RAZORPAY_TEST_ORIGIN = "http://127.0.0.1:" + gateway.address().port;
  process.env.RAZORPAY_KEY_ID = "test_id";
  process.env.RAZORPAY_KEY_SECRET = "test_secret";
  process.env.RAZORPAY_WEBHOOK_SECRET = "test_webhook_secret";
  process.env.RAZORPAY_ACCOUNT_ID = "acc_Test";
  async function webhook(event, expected = 200, invalidSignature = false) {
    const body = JSON.stringify({ account_id: process.env.RAZORPAY_ACCOUNT_ID, ...event });
    const signature = createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET).update(body).digest("hex");
    const response = await fetch(origin + "/webhooks/razorpay", {
      method: "POST", body, headers: {
        "Content-Type": "application/json",
        "X-Razorpay-Signature": invalidSignature ? "0".repeat(64) : signature,
      },
    });
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
  }
  const onlinePath = portal + "/bookings/" + conversion.booking_id + "/online-payments";
  const onlineBody = { amount_paise: 25_000 };
  await request(onlinePath, 409, { method: "POST", token: ownerToken, body: onlineBody });
  await request("/online-payment-management/settings", 200, { method: "PUT", role: "admin", body: { enabled: true } });
  await request(onlinePath, 404, { method: "POST", token: otherToken, body: onlineBody });
  await request(onlinePath, 409, { method: "POST", token: ownerToken, body: { amount_paise: 98_001 } });
  const checkout = await request(onlinePath, 201, { method: "POST", token: ownerToken, body: onlineBody });
  assert.equal((await request(onlinePath, 200, { method: "POST", token: ownerToken, body: onlineBody })).checkout_url, checkout.checkout_url);
  assert.equal(checkouts.size, 1);
  const onlineLink = [...checkouts.values()][0];
  const gatewayPayment = {
    id: "pay_Test1", amount: 25_000, currency: "INR", status: "captured", captured: true,
    created_at: Math.floor(Date.now() / 1000), method: "upi",
  };
  const paid = {
    event: "payment_link.paid",
    payload: { payment_link: { entity: { ...onlineLink, status: "paid", amount_paid: 25_000 } }, payment: { entity: gatewayPayment } },
  };
  const refund = {
    event: "refund.processed",
    payload: {
      payment: { entity: gatewayPayment },
      refund: { entity: { id: "rfnd_Test1", payment_id: gatewayPayment.id, amount: 5000,
        status: "processed", currency: "INR", created_at: gatewayPayment.created_at } },
    },
  };
  await webhook(paid, 401, true);
  await webhook(refund);
  await webhook(paid);
  await webhook(paid);
  await webhook(refund);
  const { rows: [posted] } = await db.query("SELECT payment_id,status FROM online_payment_links WHERE id=$1", [onlineLink.reference_id]);
  assert.equal(posted.status, "Posted");
  assert.equal((await db.query("SELECT id FROM payments WHERE reference=$1", [gatewayPayment.id])).rowCount, 1);
  assert.equal((await db.query("SELECT id FROM payment_reversals WHERE payment_id=$1", [posted.payment_id])).rowCount, 1);
  assert.equal((await request(portal + "/bookings", 200, { token: ownerToken })).data[0].outstanding, "780.00");
  await request("/payments/" + posted.payment_id + "/reversals", 409, { method: "POST", role: "admin", body: {
    amount: "1.00", date: businessDate(), reason: "Duplicate refund attempt", idempotency_key: randomUUID(),
  } });
  await request(onlinePath, 201, { method: "POST", token: ownerToken, body: { amount_paise: 78_000 } });
  const nextLink = [...checkouts.values()][1];
  await request("/payments", 201, { method: "POST", role: "admin", body: {
    booking_id: conversion.booking_id, date: businessDate(), amount: 30, method: "Cash", idempotency_key: randomUUID(),
  } });
  await webhook({
    event: "payment_link.paid",
    payload: {
      payment_link: { entity: { ...nextLink, status: "paid", amount_paid: 78_000 } },
      payment: { entity: { ...gatewayPayment, id: "pay_Test2", amount: 78_000 } },
    },
  });
  const { rows: [review] } = await db.query("SELECT status,payment_id FROM online_payment_links WHERE id=$1", [nextLink.reference_id]);
  assert.deepEqual(review, { status: "Review", payment_id: null });
  console.log("PASS: hosted checkout, webhook signatures, duplicate capture and refund prevention, out-of-order refund, ledger balance and reconciliation");

  const messages = "/portal-communications-management";
  process.env.NOTIFICATION_TEST_ORIGIN = process.env.RAZORPAY_TEST_ORIGIN;
  process.env.RESEND_API_KEY = "test_email_key";
  process.env.NOTIFICATION_FROM_EMAIL = "test@example.test";
  process.env.WHATSAPP_ACCESS_TOKEN = "test_whatsapp_key";
  process.env.WHATSAPP_PHONE_NUMBER_ID = "123";
  process.env.WHATSAPP_GRAPH_VERSION = "v99.0";
  process.env.WHATSAPP_TEMPLATE_NAME = "customer_update";
  process.env.WHATSAPP_TEMPLATE_LANGUAGE = "en";
  process.env.WHATSAPP_COUNTRY_CODE = "91";
  await request(messages + "/settings", 200, { method: "PUT", role: "admin", body: {
    email_notifications_enabled: true, whatsapp_notifications_enabled: true,
  } });
  await request(portal + "/notification-preferences", 200, { method: "PUT", token: ownerToken, body: {
    notify_email: true, notify_whatsapp: true,
  } });
  const supportBody = { booking_id: conversion.booking_id, subject: "Schedule update", message: "Please confirm the event schedule." };
  await request(portal + "/support", 404, { method: "POST", token: otherToken, body: supportBody });
  const ticket = await request(portal + "/support", 201, { method: "POST", token: ownerToken, body: supportBody });
  assert.equal((await request(portal + "/support", 200, { token: otherToken })).data.length, 0);
  await request(messages + "/support/" + ticket.id + "/resolve", 200, {
    method: "POST", role: "admin", body: { response: "The event remains on schedule." },
  });
  const notices = await request(portal + "/notifications", 200, { token: ownerToken });
  const notice = notices.data.find((row) => row.title === "Support response");
  assert.ok(notice);
  await request(portal + "/notifications/" + notice.id + "/read", 404, { method: "PATCH", token: otherToken });
  await request(portal + "/notifications/" + notice.id + "/read", 200, { method: "PATCH", token: ownerToken });
  const { deliverNotifications } = await import("../services/portal-notifications.js");
  await Promise.all([deliverNotifications(), deliverNotifications()]);
  assert.equal(externalMessages.length, 2);
  assert.equal(externalMessages.find((row) => row.path === "/emails").body.to[0], "owner@example.test");
  assert.equal(externalMessages.find((row) => row.path.endsWith("/messages")).body.to, "919876543210");
  assert.ok(externalMessages.every((row) => !JSON.stringify(row.body).includes("Schedule update")));
  console.log("PASS: isolated support tickets and notifications, opt-in preferences and deduplicated delivery claims");

  for (const [path, token] of [["/public/website"], [portal + "/bookings", ownerToken], [portal + "/notifications", ownerToken]]) {
    const samples = [];
    for (let index = 0; index < 20; index += 1) {
      const started = performance.now();
      await request(path, 200, { token });
      samples.push(performance.now() - started);
    }
    samples.sort((a, b) => a - b);
    console.log(`Local HTTP p95 ${path}: ${samples[18].toFixed(1)} ms (20 requests)`);
  }

  await request(management + "/accounts/" + customer.id, 200, { method: "PATCH", role: "admin", body: { active: false } });
  await request(portal + "/me", 401, { token: ownerToken });
  console.log("PASS: invitation activation, customer quotation approval, balance and PDF access, cross-customer isolation and revocation");
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (storage) await new Promise((resolve) => storage.close(resolve));
  if (gateway) await new Promise((resolve) => gateway.close(resolve));
  await pool.end();
  await db.query("ROLLBACK");
  await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await db.end();
}
