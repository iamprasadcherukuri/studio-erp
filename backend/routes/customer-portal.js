import { createHash, createHmac, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { config } from "../config/env.js";
import { pool, transaction } from "../database/pool.js";
import { auth, admin } from "../middleware/auth.js";
import { fail } from "../services/records.js";
import { passwordInput } from "../services/validation.js";
import { invoiceDetails, receiptDetails } from "../services/invoices.js";
import { renderPdf } from "../services/pdf.js";
import { businessDate } from "../../shared/business-date.mjs";
import { customerGalleries } from "./galleries.js";
import { customerPayments } from "./online-payments.js";
import { customerCommunications } from "./portal-communications.js";

export const portal = Router();
export const portalManagement = Router();
const id = z.coerce.number().int().positive().max(2147483647);
const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const key = createHmac("sha256", config.secret).update("studio-customer-portal/v1").digest();
const audience = "studio-customer-portal";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const unusedPassword = await bcrypt.hash(randomBytes(36).toString("hex"), 12);
const accessLimit = rateLimit({ windowMs: 15 * 60_000, limit: 15, message: { error: "Too many attempts. Try again later." } });
const accountLimit = rateLimit({
  windowMs: 15 * 60_000,
  limit: 10,
  keyGenerator: (req) => String(req.body?.email || "").trim().toLowerCase().slice(0, 254),
  message: { error: "Too many sign-in attempts. Try again later." },
});

function privateResponse(req, res, next) {
  res.set("Cache-Control", "private, no-store");
  next();
}

async function audit(db, userId, action, customerId, details = {}) {
  await db.query(
    "INSERT INTO audit_logs(user_id,action,entity,entity_id,details) VALUES($1,$2,'customer_portal_accounts',$3,$4)",
    [userId, action, customerId, details],
  );
}

portalManagement.use(privateResponse, auth, admin);
portalManagement.get("/", async (req, res) => {
  const { rows: [settings] } = await pool.query(
    "SELECT customer_portal_enabled,customer_registration_enabled,photo_downloads_enabled,photo_selection_enabled,album_approval_enabled FROM studio_settings WHERE id=1",
  );
  const before = req.query.before === undefined ? null : id.parse(req.query.before);
  const { rows } = await pool.query(
    `SELECT a.customer_id,a.email,a.active,c.name,
       CASE WHEN a.password_hash IS NOT NULL THEN 'Activated'
            WHEN a.invitation_expires_at>now() THEN 'Invited' ELSE 'Invitation expired' END AS state
     FROM customer_portal_accounts a JOIN customers c ON c.id=a.customer_id
     WHERE ($1::integer IS NULL OR a.customer_id<$1) ORDER BY a.customer_id DESC LIMIT 51`,
    [before],
  );
  res.json({ ...settings, accounts: rows.slice(0, 50), next: rows.length > 50 ? rows[49].customer_id : null });
});
portalManagement.put("/settings", async (req, res) => {
  const { enabled, registration_enabled } = z.object({
    enabled: z.boolean().optional(), registration_enabled: z.boolean().optional(),
  }).strict().parse(req.body);
  const flags = await transaction(async (db) => {
    const { rows: [saved] } = await db.query(
      `UPDATE studio_settings SET customer_portal_enabled=coalesce($1,customer_portal_enabled),
       customer_registration_enabled=coalesce($2,customer_registration_enabled) WHERE id=1
       RETURNING customer_portal_enabled,customer_registration_enabled`,
      [enabled ?? null, registration_enabled ?? null],
    );
    await audit(db, req.user.id, "configure_portal", null, saved);
    return saved;
  });
  res.json(flags);
});
portalManagement.post("/invite", async (req, res) => {
  const { customer_id, email: address } = z.object({ customer_id: id, email }).strict().parse(req.body);
  const invitation = randomBytes(32).toString("base64url");
  const account = await transaction(async (db) => {
    const { rows: [current] } = await db.query("SELECT email FROM customers WHERE id=$1 FOR SHARE", [customer_id]);
    if (!current) throw fail("Customer not found", 404);
    if (!current.email || current.email.trim().toLowerCase() !== address)
      throw fail("The invitation email must match the email on the customer record", 409);
    const { rows: [row] } = await db.query(
      `INSERT INTO customer_portal_accounts (customer_id,email,invitation_hash,invitation_expires_at)
       VALUES ($1,$2,$3,now()+interval '24 hours')
       ON CONFLICT (customer_id) DO UPDATE SET email=excluded.email,active=true,password_hash=NULL,
         notify_email=false,notify_whatsapp_mobile=NULL,
         invitation_hash=excluded.invitation_hash,invitation_expires_at=excluded.invitation_expires_at,
         password_version=customer_portal_accounts.password_version+1
       RETURNING invitation_expires_at`,
      [customer_id, address, hash(invitation)],
    );
    await audit(db, req.user.id, "issue_invitation", customer_id);
    return row;
  });
  res.status(201).json({ invitation, expires_at: account.invitation_expires_at });
});
portalManagement.patch("/accounts/:id", async (req, res) => {
  const customerId = id.parse(req.params.id);
  const { active } = z.object({ active: z.boolean() }).strict().parse(req.body);
  await transaction(async (db) => {
    const { rowCount } = await db.query(
      `UPDATE customer_portal_accounts SET active=$2,password_version=password_version+1,
       invitation_hash=NULL,invitation_expires_at=NULL WHERE customer_id=$1`, [customerId, active],
    );
    if (!rowCount) throw fail("Portal account not found", 404);
    await audit(db, req.user.id, active ? "activate" : "deactivate", customerId);
  });
  res.json({ active });
});

portal.use(privateResponse, async (req, res, next) => {
  const { rows: [flags] } = await pool.query(
    "SELECT customer_registration_enabled FROM studio_settings WHERE id=1 AND customer_portal_enabled",
  );
  if (!flags) throw fail("Customer portal is unavailable", 404);
  req.registrationEnabled = flags.customer_registration_enabled;
  next();
});
portal.get("/status", (req, res) => res.json({ enabled: true, registration_enabled: req.registrationEnabled }));
portal.post("/activate", accessLimit, async (req, res) => {
  if (!req.registrationEnabled) throw fail("Customer registration is currently unavailable", 404);
  const { invitation, password } = z.object({
    invitation: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    password: passwordInput,
  }).strict().parse(req.body);
  const digest = hash(invitation);
  const { rowCount } = await pool.query(
    "SELECT 1 FROM customer_portal_accounts WHERE invitation_hash=$1 AND active AND invitation_expires_at>now()", [digest],
  );
  if (!rowCount) throw fail("Invitation is invalid or expired", 400);
  const passwordHash = await bcrypt.hash(password, 12);
  await transaction(async (db) => {
    const { rows: [row] } = await db.query(
      `UPDATE customer_portal_accounts SET password_hash=$2,invitation_hash=NULL,invitation_expires_at=NULL,
       password_version=password_version+1 WHERE invitation_hash=$1 AND active AND invitation_expires_at>now()
       RETURNING customer_id`,
      [digest, passwordHash],
    );
    if (!row) throw fail("Invitation is invalid or expired", 400);
    await audit(db, null, "accept_invitation", row.customer_id);
  });
  res.json({ activated: true });
});
portal.post("/login", accessLimit, accountLimit, async (req, res) => {
  const input = z.object({ email, password: z.string().max(72).refine((value) => Buffer.byteLength(value) <= 72) }).strict().parse(req.body);
  const { rows: [account] } = await pool.query(
    `SELECT a.customer_id,a.password_hash,a.password_version
     FROM customer_portal_accounts a JOIN customers c ON c.id=a.customer_id
     WHERE a.email=$1 AND a.active AND a.email=lower(trim(c.email))`,
    [input.email],
  );
  const valid = await bcrypt.compare(input.password, account?.password_hash ?? unusedPassword);
  if (!valid || !account?.password_hash) throw fail("Incorrect email or password", 401);
  const token = jwt.sign({ pv: account.password_version }, key, {
    subject: String(account.customer_id), audience, algorithm: "HS256", expiresIn: "2h",
  });
  res.json({ token });
});

portal.use(async (req, res, next) => {
  const token = req.get("Authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  let claims;
  try {
    claims = jwt.verify(token, key, { algorithms: ["HS256"], audience });
  } catch {
    throw fail("Please sign in to your customer account", 401);
  }
  const { rows: [customer] } = await pool.query(
    `SELECT c.id,c.name FROM customer_portal_accounts a JOIN customers c ON c.id=a.customer_id
     WHERE a.customer_id=$1 AND a.active AND a.password_hash IS NOT NULL AND a.password_version=$2
       AND a.email=lower(trim(c.email))`,
    [id.parse(claims.sub), claims.pv],
  );
  if (!customer) throw fail("Please sign in to your customer account", 401);
  req.customer = customer;
  next();
});

portal.get("/me", (req, res) => res.json(req.customer));
portal.use(customerGalleries);
portal.use(customerPayments);
portal.use(customerCommunications);
portal.get("/bookings", async (req, res) => {
  const before = req.query.before === undefined ? null : id.parse(req.query.before);
  const { rows } = await pool.query(
    `SELECT b.id,b.event_date,b.location,b.status,b.agreed_amount,e.name AS event_type,p.name AS package_name,
      p.description AS package_description,coalesce(l.paid,0) AS paid,b.agreed_amount-coalesce(l.paid,0) AS outstanding
     FROM bookings b JOIN event_types e ON e.id=b.event_type_id LEFT JOIN packages p ON p.id=b.package_id
     LEFT JOIN LATERAL (SELECT sum(amount) AS paid FROM payment_ledger WHERE booking_id=b.id) l ON true
     WHERE b.customer_id=$1 AND ($2::integer IS NULL OR b.id<$2) ORDER BY b.id DESC LIMIT 21`,
    [req.customer.id, before],
  );
  res.json({ data: rows.slice(0, 20), next: rows.length > 20 ? rows[19].id : null });
});
portal.get("/bookings/:id", async (req, res) => {
  const { rows: [booking] } = await pool.query(
    `SELECT b.id,b.agreed_amount,coalesce(l.paid,0) AS paid,b.agreed_amount-coalesce(l.paid,0) AS outstanding,
      EXISTS(SELECT 1 FROM photo_galleries g WHERE g.booking_id=b.id
        AND g.shared_with=c.id AND g.published_at IS NOT NULL AND b.status<>'cancelled') AS gallery_available,
      (SELECT coalesce(json_agg(entry ORDER BY entry.id DESC),'[]') FROM (
        SELECT p.id,p.date,p.amount,p.method,p.payment_type,p.receipt_number,
          coalesce((SELECT sum(amount) FROM payment_reversals WHERE payment_id=p.id),0) AS refunded
        FROM payments p WHERE p.booking_id=b.id AND (p.receipt_snapshot IS NULL
          OR p.receipt_snapshot->'customer'->>'code'=c.customer_code)) entry) AS payments,
      (SELECT coalesce(json_agg(entry ORDER BY entry.id DESC),'[]') FROM (
        SELECT i.id,i.invoice_number,i.invoice_date,i.total_amount FROM invoices i
        WHERE i.booking_id=b.id AND i.customer_id=c.id AND i.status='Issued') entry) AS invoices,
      (SELECT coalesce(json_agg(entry ORDER BY entry.id DESC),'[]') FROM (
        SELECT a.id,a.album_type,a.size,a.pages,a.status,a.expected_delivery,a.actual_delivery,
          (b.status<>'cancelled' AND EXISTS(SELECT 1 FROM studio_settings WHERE id=1 AND album_approval_enabled)
            AND EXISTS(SELECT 1 FROM album_proofs ap WHERE ap.album_id=a.id AND ap.shared_with=c.id
              AND ap.status<>'Superseded')) AS proof_available
        FROM albums a WHERE a.booking_id=b.id) entry) AS albums
     FROM bookings b JOIN customers c ON c.id=b.customer_id
     LEFT JOIN LATERAL (SELECT sum(amount) AS paid FROM payment_ledger WHERE booking_id=b.id) l ON true
     WHERE b.id=$1 AND b.customer_id=$2`,
    [id.parse(req.params.id), req.customer.id],
  );
  if (!booking) throw fail("Booking not found", 404);
  res.json(booking);
});
portal.get("/quotations", async (req, res) => {
  const before = req.query.before === undefined ? null : id.parse(req.query.before);
  const { rows } = await pool.query(
    `SELECT q.id,q.version,q.event_date,q.location,q.agreed_amount,q.terms,q.status,q.valid_until,q.booking_id,
      e.name AS event_type,p.name AS package_name
     FROM quotations q JOIN event_types e ON e.id=q.event_type_id LEFT JOIN packages p ON p.id=q.package_id
     WHERE q.customer_id=$1 AND q.status<>'Draft' AND ($2::integer IS NULL OR q.id<$2)
     ORDER BY q.id DESC LIMIT 21`,
    [req.customer.id, before],
  );
  res.json({ data: rows.slice(0, 20), next: rows.length > 20 ? rows[19].id : null });
});
portal.post("/quotations/:id/response", async (req, res) => {
  const quoteId = id.parse(req.params.id);
  const { status, version } = z.object({ status: z.enum(["Approved", "Declined"]), version: id }).strict().parse(req.body);
  const updated = await transaction(async (db) => {
    const { rows: [quote] } = await db.query(
      "SELECT status,version,valid_until FROM quotations WHERE id=$1 AND customer_id=$2 AND status<>'Draft' FOR UPDATE",
      [quoteId, req.customer.id],
    );
    if (!quote) throw fail("Quotation not found", 404);
    if (quote.status !== "Issued" || quote.version !== version || quote.valid_until < businessDate())
      throw fail("This quotation is no longer awaiting a response", 409);
    const { rows: [row] } = await db.query(
      "UPDATE quotations SET status=$2,version=version+1 WHERE id=$1 RETURNING id,status,version", [quoteId, status],
    );
    await audit(db, null, "respond_to_quotation", req.customer.id, { quotation_id: quoteId, status });
    return row;
  });
  res.json(updated);
});

async function sendDocument(res, kind, document) {
  const number = kind === "invoice" ? document.invoice_number : document.receipt_number;
  const filename = String(number).replace(/[^a-zA-Z0-9_-]/g, "_") + ".pdf";
  const pdf = await renderPdf(kind, document);
  res.type("application/pdf").attachment(filename).send(pdf);
}
portal.get("/invoices/:id/pdf", async (req, res) => {
  await sendDocument(res, "invoice", await invoiceDetails(id.parse(req.params.id), req.customer.id));
});
portal.get("/payments/:id/receipt", async (req, res) => {
  const receipt = await receiptDetails(id.parse(req.params.id), req.customer.id);
  await sendDocument(res, "receipt", { ...receipt, remarks: null });
});
