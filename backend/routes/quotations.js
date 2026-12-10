import { Router } from "express";
import { z } from "zod";
import { auth, admin } from "../middleware/auth.js";
import { pool, transaction } from "../database/pool.js";
import { bookingPricing } from "../services/booking-pricing.js";
import { fail, writeRecordInTransaction } from "../services/records.js";
import { schemas } from "../services/validation.js";
import { businessDate } from "../../shared/business-date.mjs";
import { notifyCustomer } from "../services/portal-notifications.js";

export const quotations = Router();
const id = z.coerce.number().int().positive().max(2147483647);
const draft = schemas.bookings.pick({
  customer_id: true, event_type_id: true, package_id: true, event_date: true,
  location: true, discount_type: true, discount_value: true,
}).extend({
  total_amount: schemas.bookings.shape.total_amount.unwrap(),
  enquiry_id: id.nullable().optional(),
  valid_until: z.iso.date(),
  terms: z.string().trim().max(4000).default(""),
}).strict();
const select =
  `SELECT q.*,c.name AS customer_name,e.name AS event_type,p.name AS package_name
   FROM quotations q JOIN customers c ON c.id=q.customer_id
   JOIN event_types e ON e.id=q.event_type_id LEFT JOIN packages p ON p.id=q.package_id`;

async function log(db, user, action, quoteId, details = {}) {
  await db.query(
    "INSERT INTO audit_logs(user_id,action,entity,entity_id,details) VALUES($1,$2,'quotations',$3,$4)",
    [user.id, action, quoteId, details],
  );
}

async function lockQuote(db, quoteId) {
  const { rows: [quote] } = await db.query("SELECT * FROM quotations WHERE id=$1 FOR UPDATE", [quoteId]);
  if (!quote) throw fail("Quotation not found", 404);
  return quote;
}

function quoteValues(input) {
  const pricing = bookingPricing(input);
  return [
    input.enquiry_id ?? null, input.customer_id, input.event_type_id, input.package_id,
    input.event_date, input.location, input.total_amount, pricing.discount_type,
    pricing.discount_value, pricing.agreed_amount, input.terms, input.valid_until,
  ];
}

quotations.use(auth, (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
quotations.get("/", async (req, res) => {
  const before = req.query.before === undefined ? null : id.parse(req.query.before);
  const enquiry = req.query.enquiry_id === undefined ? null : id.parse(req.query.enquiry_id);
  const { rows } = await pool.query(
    select + " WHERE ($1::int IS NULL OR q.id<$1) AND ($2::int IS NULL OR q.enquiry_id=$2) ORDER BY q.id DESC LIMIT 51",
    [before, enquiry],
  );
  res.json({ data: rows.slice(0, 50), next: rows.length > 50 ? rows[49].id : null });
});
quotations.get("/:id", async (req, res) => {
  const { rows: [quote] } = await pool.query(select + " WHERE q.id=$1", [id.parse(req.params.id)]);
  if (!quote) throw fail("Quotation not found", 404);
  res.json(quote);
});
quotations.post("/", async (req, res) => {
  const values = quoteValues(draft.parse(req.body));
  const quote = await transaction(async (db) => {
    const { rows: [created] } = await db.query(
      `INSERT INTO quotations(enquiry_id,customer_id,event_type_id,package_id,event_date,location,
       total_amount,discount_type,discount_value,agreed_amount,terms,valid_until,created_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [...values, req.user.id],
    );
    await log(db, req.user, "create", created.id);
    return created;
  });
  res.status(201).json(quote);
});
quotations.put("/:id", async (req, res) => {
  const { version, ...body } = draft.extend({ version: id }).parse(req.body);
  const values = quoteValues(body);
  const quoteId = id.parse(req.params.id);
  const quote = await transaction(async (db) => {
    const { rows: [updated] } = await db.query(
      `UPDATE quotations SET enquiry_id=$1,customer_id=$2,event_type_id=$3,package_id=$4,
       event_date=$5,location=$6,total_amount=$7,discount_type=$8,discount_value=$9,agreed_amount=$10,
       terms=$11,valid_until=$12,version=version+1 WHERE id=$13 AND version=$14 AND status='Draft' RETURNING *`,
      [...values, quoteId, version],
    );
    if (!updated) throw fail("The draft changed or is no longer editable. Refresh and try again.", 409);
    await log(db, req.user, "update_draft", quoteId);
    return updated;
  });
  res.json(quote);
});
quotations.post("/:id/status", admin, async (req, res) => {
  const { status, version } = z.object({
    status: z.enum(["Issued", "Approved", "Declined"]), version: id,
  }).strict().parse(req.body);
  const quoteId = id.parse(req.params.id);
  const quote = await transaction(async (db) => {
    const current = await lockQuote(db, quoteId);
    const from = status === "Issued" ? "Draft" : "Issued";
    if (current.status !== from || current.version !== version)
      throw fail("The quotation changed. Refresh before changing its status.", 409);
    if (status !== "Declined" && current.valid_until < businessDate())
      throw fail("Quotation validity has expired", 409);
    const { rows: [updated] } = await db.query(
      "UPDATE quotations SET status=$2,version=version+1 WHERE id=$1 RETURNING *", [quoteId, status],
    );
    await log(db, req.user, "update_status", quoteId, { from, status });
    if (status === "Issued")
      await notifyCustomer(db, current.customer_id, "Quotation ready", "Quotation #" + quoteId + " is ready for review.");
    return updated;
  });
  res.json(quote);
});
quotations.post("/:id/booking", admin, async (req, res) => {
  const quoteId = id.parse(req.params.id);
  const result = await transaction(async (db) => {
    const quote = await lockQuote(db, quoteId);
    if (quote.booking_id) return { booking_id: quote.booking_id, created: false };
    if (quote.status !== "Approved") throw fail("Only approved quotations can be booked", 409);
    const booking = await writeRecordInTransaction(db, "bookings", schemas.bookings.parse({
      ...quote, status: "confirmed",
    }), req.user);
    await db.query(
      "UPDATE quotations SET status='Converted',booking_id=$2,version=version+1 WHERE id=$1",
      [quoteId, booking.id],
    );
    await log(db, req.user, "convert_to_booking", quoteId, { booking_id: booking.id });
    return { booking_id: booking.id, created: true };
  });
  res.status(result.created ? 201 : 200).json(result);
});
