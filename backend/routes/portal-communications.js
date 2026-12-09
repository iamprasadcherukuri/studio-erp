import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { pool, transaction } from "../database/pool.js";
import { auth, admin } from "../middleware/auth.js";
import { fail } from "../services/records.js";
import {
  notificationProviderReady,
  notifyCustomer,
} from "../services/portal-notifications.js";

export const customerCommunications = Router();
export const communicationsManagement = Router();
const id = z.coerce.number().int().positive().max(2147483647);
const before = (req) =>
  req.query.before === undefined ? null : id.parse(req.query.before);
const page = (rows) => ({
  data: rows.slice(0, 30),
  next: rows.length > 30 ? rows[29].id : null,
});
const ticketLimit = rateLimit({
  windowMs: 3600000,
  limit: 10,
  keyGenerator: (req) => String(req.customer.id),
  message: { error: "Support request limit reached. Try again later." },
});

function supportAudit(db, userId, action, ticketId, details) {
  return db.query(
    "INSERT INTO audit_logs(user_id,action,entity,entity_id,details) VALUES($1,$2,'customer_support_requests',$3,$4)",
    [userId, action, ticketId, details],
  );
}

customerCommunications.get("/notifications", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id,title,body,read_at,created_at FROM portal_notifications
     WHERE customer_id=$1 AND ($2::int IS NULL OR id<$2) ORDER BY id DESC LIMIT 31`,
    [req.customer.id, before(req)],
  );
  res.json(page(rows));
});
customerCommunications.patch("/notifications/:id/read", async (req, res) => {
  const {
    rows: [notification],
  } = await pool.query(
    "UPDATE portal_notifications SET read_at=coalesce(read_at,now()) WHERE id=$1 AND customer_id=$2 RETURNING id,read_at",
    [id.parse(req.params.id), req.customer.id],
  );
  if (!notification) throw fail("Notification not found", 404);
  res.json(notification);
});
customerCommunications.get("/notification-preferences", async (req, res) => {
  const {
    rows: [settings],
  } = await pool.query(
    `SELECT a.notify_email,coalesce(a.notify_whatsapp_mobile=c.mobile,false) AS notify_whatsapp,
       s.email_notifications_enabled,s.whatsapp_notifications_enabled
     FROM customer_portal_accounts a JOIN customers c ON c.id=a.customer_id CROSS JOIN studio_settings s
     WHERE a.customer_id=$1 AND s.id=1`,
    [req.customer.id],
  );
  res.json(settings);
});
customerCommunications.put("/notification-preferences", async (req, res) => {
  const { notify_email, notify_whatsapp } = z
    .object({
      notify_email: z.boolean(),
      notify_whatsapp: z.boolean(),
    })
    .strict()
    .parse(req.body);
  const { rowCount } = await pool.query(
    `UPDATE customer_portal_accounts a SET notify_email=$2,notify_whatsapp_mobile=CASE WHEN $3 THEN c.mobile ELSE NULL END
     FROM customers c WHERE c.id=a.customer_id AND c.id=$1 AND (NOT $3 OR c.mobile ~ '^[0-9]{10}$')`,
    [req.customer.id, notify_email, notify_whatsapp],
  );
  if (!rowCount)
    throw fail(
      "Ask the studio to update the mobile number on your account",
      409,
    );
  res.json({ notify_email, notify_whatsapp });
});
customerCommunications.get("/support", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id,booking_id,subject,message,response,resolved_at,created_at FROM customer_support_requests
     WHERE customer_id=$1 AND ($2::int IS NULL OR id<$2) ORDER BY id DESC LIMIT 31`,
    [req.customer.id, before(req)],
  );
  res.json(page(rows));
});
customerCommunications.post("/support", ticketLimit, async (req, res) => {
  const input = z
    .object({
      booking_id: id.nullable().optional(),
      subject: z.string().trim().min(3).max(120),
      message: z.string().trim().min(5).max(4000),
    })
    .strict()
    .parse(req.body);
  const ticket = await transaction(async (db) => {
    if (
      input.booking_id &&
      !(
        await db.query(
          "SELECT 1 FROM bookings WHERE id=$1 AND customer_id=$2 FOR SHARE",
          [input.booking_id, req.customer.id],
        )
      ).rowCount
    )
      throw fail("Booking not found", 404);
    const {
      rows: [saved],
    } = await db.query(
      `INSERT INTO customer_support_requests(customer_id,booking_id,subject,message) VALUES($1,$2,$3,$4)
       RETURNING id,booking_id,subject,message,response,resolved_at,created_at`,
      [req.customer.id, input.booking_id ?? null, input.subject, input.message],
    );
    await supportAudit(db, null, "submit", saved.id, {
      customer_id: req.customer.id,
    });
    return saved;
  });
  res.status(201).json(ticket);
});

communicationsManagement.use(auth, admin, (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
communicationsManagement.get("/settings", async (req, res) => {
  const {
    rows: [settings],
  } = await pool.query(
    "SELECT email_notifications_enabled,whatsapp_notifications_enabled FROM studio_settings WHERE id=1",
  );
  const { rows: deliveries } = await pool.query(
    "SELECT channel,status,count(*)::int AS count FROM portal_notification_deliveries GROUP BY channel,status ORDER BY channel,status",
  );
  res.json({ ...settings, deliveries });
});
communicationsManagement.put("/settings", async (req, res) => {
  const flags = z
    .object({
      email_notifications_enabled: z.boolean(),
      whatsapp_notifications_enabled: z.boolean(),
    })
    .strict()
    .parse(req.body);
  if (
    (flags.email_notifications_enabled &&
      !notificationProviderReady("Email")) ||
    (flags.whatsapp_notifications_enabled &&
      !notificationProviderReady("WhatsApp")) ||
    ((flags.email_notifications_enabled ||
      flags.whatsapp_notifications_enabled) &&
      process.env.NOTIFICATION_WORKER_ENABLED !== "true" &&
      process.env.NODE_ENV !== "test")
  )
    throw fail(
      "Configure the notification provider and background worker before enabling this channel",
      409,
    );
  await transaction(async (db) => {
    await db.query(
      "UPDATE studio_settings SET email_notifications_enabled=$1,whatsapp_notifications_enabled=$2 WHERE id=1",
      [flags.email_notifications_enabled, flags.whatsapp_notifications_enabled],
    );
    await db.query(
      "INSERT INTO audit_logs(user_id,action,entity,entity_id,details) VALUES($1,'configure_notifications','studio_settings',1,$2)",
      [req.user.id, flags],
    );
  });
  res.json(flags);
});
communicationsManagement.get("/support", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT t.id,t.subject,t.message,t.response,t.booking_id,t.created_at,t.resolved_at,c.name AS customer_name
     FROM customer_support_requests t JOIN customers c ON c.id=t.customer_id
     WHERE ($1::int IS NULL OR t.id<$1) ORDER BY t.id DESC LIMIT 31`,
    [before(req)],
  );
  res.json(page(rows));
});
communicationsManagement.post("/support/:id/resolve", async (req, res) => {
  const ticketId = id.parse(req.params.id);
  const { response } = z
    .object({ response: z.string().trim().min(3).max(4000) })
    .strict()
    .parse(req.body);
  const ticket = await transaction(async (db) => {
    const {
      rows: [row],
    } = await db.query(
      `UPDATE customer_support_requests SET response=$2,resolved_by=$3,resolved_at=now()
       WHERE id=$1 AND resolved_at IS NULL RETURNING id,customer_id,resolved_at`,
      [ticketId, response, req.user.id],
    );
    if (!row)
      throw fail("Support request was already resolved or does not exist", 409);
    await supportAudit(db, req.user.id, "resolve", ticketId, {});
    await notifyCustomer(
      db,
      row.customer_id,
      "Support response",
      "The studio replied to support request #" + ticketId + ".",
    );
    return row;
  });
  res.json({ id: ticket.id, resolved_at: ticket.resolved_at });
});
