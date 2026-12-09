import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import Decimal from "decimal.js";
import { Router, raw } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { pool, transaction } from "../database/pool.js";
import { auth, admin } from "../middleware/auth.js";
import { fail, writeRecordInTransaction } from "../services/records.js";
import { reversePaymentInTransaction } from "../services/payment-reversals.js";
import { schemas } from "../services/validation.js";
import { businessDate } from "../../shared/business-date.mjs";

export const onlinePaymentManagement = Router();
export const customerPayments = Router();
export const paymentWebhooks = Router();
const id = z.coerce.number().int().positive().max(2147483647);
const paise = z.number().int().positive().max(999999999999);
const gatewayId = (prefix) =>
  z.string().regex(new RegExp("^" + prefix + "_[A-Za-z0-9]{1,60}$"));
const timestamp = z.number().int().positive().max(4102444800);
const createLimit = rateLimit({
  windowMs: 60_000,
  limit: 10,
  keyGenerator: (req) => String(req.customer.id),
  message: { error: "Too many checkout attempts. Try again shortly." },
});
const rupees = (amount) => new Decimal(amount).div(100).toFixed(2);

function settings() {
  const {
    RAZORPAY_KEY_ID,
    RAZORPAY_KEY_SECRET,
    RAZORPAY_WEBHOOK_SECRET,
    RAZORPAY_ACCOUNT_ID,
  } = process.env;
  if (
    !RAZORPAY_KEY_ID ||
    !RAZORPAY_KEY_SECRET ||
    !RAZORPAY_WEBHOOK_SECRET ||
    !RAZORPAY_ACCOUNT_ID
  )
    throw fail("Online payment gateway is not configured", 503);
  return {
    key: RAZORPAY_KEY_ID,
    secret: RAZORPAY_KEY_SECRET,
    webhookSecret: RAZORPAY_WEBHOOK_SECRET,
    account: RAZORPAY_ACCOUNT_ID,
  };
}

async function razorpay(path, body) {
  const { key, secret } = settings();
  const origin =
    process.env.NODE_ENV === "test" && process.env.RAZORPAY_TEST_ORIGIN
      ? process.env.RAZORPAY_TEST_ORIGIN
      : "https://api.razorpay.com";
  try {
    const response = await fetch(origin + "/v1/payment_links" + path, {
      method: body ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: {
        Authorization:
          "Basic " + Buffer.from(key + ":" + secret).toString("base64"),
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw new Error("Provider request failed");
    return await response.json();
  } catch {
    throw fail("Could not open Razorpay checkout. Retry shortly.", 502);
  }
}

async function gatewayLink(intent) {
  const amount = Number(intent.amount_paise);
  let link;
  try {
    link = await razorpay("", {
      amount,
      currency: "INR",
      reference_id: intent.id,
      accept_partial: false,
      description: "Photography booking #" + intent.booking_id,
      expire_by: Math.floor(new Date(intent.expires_at).getTime() / 1000),
      notify: { email: false, sms: false },
      reminder_enable: false,
    });
  } catch (error) {
    const previous = await razorpay(
      "?reference_id=" + encodeURIComponent(intent.id),
    );
    link = previous.payment_links?.find(
      (candidate) => candidate.reference_id === intent.id,
    );
    if (!link) throw error;
  }
  const checkout = z
    .object({
      id: gatewayId("plink"),
      reference_id: z.literal(intent.id),
      currency: z.literal("INR"),
      amount: z.literal(amount),
      status: z.literal("created"),
      short_url: z.url({
        protocol: /^https$/,
        hostname: /^(rzp\.io|razorpay\.com|pages\.razorpay\.com)$/,
      }),
    })
    .safeParse(link);
  if (!checkout.success)
    throw fail("Could not open the checkout for this payment", 502);
  return checkout.data;
}

function audit(db, userId, action, details) {
  return db.query(
    "INSERT INTO audit_logs(user_id,action,entity,details) VALUES($1,$2,'online_payments',$3)",
    [userId, action, details],
  );
}

onlinePaymentManagement.use(auth, admin, (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
onlinePaymentManagement.get("/", async (req, res) => {
  const {
    rows: [flags],
  } = await pool.query(
    "SELECT online_payments_enabled_by IS NOT NULL AS enabled FROM studio_settings WHERE id=1",
  );
  const { rows: links } = await pool.query(
    `SELECT l.id,l.booking_id,l.amount_paise,l.captured_paise,l.status,l.payment_id,l.gateway_payment_id,
       l.review_reason,l.created_at,l.expires_at,
       (SELECT coalesce(sum(r.amount_paise),0) FROM online_payment_refunds r WHERE r.gateway_payment_id=l.gateway_payment_id) AS refunded_paise,
       EXISTS(SELECT 1 FROM online_payment_refunds r WHERE r.gateway_payment_id=l.gateway_payment_id AND r.review_reason IS NOT NULL) AS refund_review
     FROM online_payment_links l ORDER BY (l.status='Review') DESC,l.created_at DESC LIMIT 100`,
  );
  res.json({ ...flags, links });
});
onlinePaymentManagement.put("/settings", async (req, res) => {
  const { enabled } = z
    .object({ enabled: z.boolean() })
    .strict()
    .parse(req.body);
  if (enabled) settings();
  await transaction(async (db) => {
    await db.query(
      "UPDATE studio_settings SET online_payments_enabled_by=$1 WHERE id=1",
      [enabled ? req.user.id : null],
    );
    await audit(db, req.user.id, "configure", { enabled });
  });
  res.json({ enabled });
});

customerPayments.get("/bookings/:id/online-payments", async (req, res) => {
  const {
    rows: [booking],
  } = await pool.query(
    `SELECT b.id,(s.online_payments_enabled_by IS NOT NULL AND b.status<>'cancelled') AS enabled
     FROM bookings b CROSS JOIN studio_settings s WHERE s.id=1 AND b.id=$1 AND b.customer_id=$2`,
    [id.parse(req.params.id), req.customer.id],
  );
  if (!booking) throw fail("Booking not found", 404);
  const { rows: links } = await pool.query(
    `SELECT l.amount_paise,l.status,l.expires_at,
       CASE WHEN $3 AND l.status='Pending' AND l.expires_at>now() THEN l.checkout_url END AS checkout_url
     FROM online_payment_links l JOIN bookings b ON b.id=l.booking_id
     WHERE l.booking_id=$1 AND l.customer_id=$2 AND b.customer_id=$2 ORDER BY l.created_at DESC LIMIT 10`,
    [booking.id, req.customer.id, booking.enabled],
  );
  res.json({ enabled: booking.enabled, links });
});
customerPayments.post(
  "/bookings/:id/online-payments",
  createLimit,
  async (req, res) => {
    const bookingId = id.parse(req.params.id);
    const { amount_paise: amount } = z
      .object({ amount_paise: paise.min(100) })
      .strict()
      .parse(req.body);
    const intent = await transaction(async (db) => {
      const {
        rows: [booking],
      } = await db.query(
        "SELECT id,agreed_amount,status FROM bookings WHERE id=$1 AND customer_id=$2 FOR UPDATE",
        [bookingId, req.customer.id],
      );
      if (!booking) throw fail("Booking not found", 404);
      const {
        rows: [flags],
      } = await db.query(
        "SELECT online_payments_enabled_by FROM studio_settings WHERE id=1 FOR SHARE",
      );
      if (!flags?.online_payments_enabled_by || booking.status === "cancelled")
        throw fail("Online payment is unavailable for this booking", 409);
      const {
        rows: [previous],
      } = await db.query(
        `SELECT * FROM online_payment_links WHERE booking_id=$1 AND customer_id=$2 AND status='Pending'
       AND expires_at>now() ORDER BY created_at DESC LIMIT 1`,
        [bookingId, req.customer.id],
      );
      const {
        rows: [ledger],
      } = await db.query(
        "SELECT coalesce(sum(amount),0) AS paid FROM payment_ledger WHERE booking_id=$1",
        [bookingId],
      );
      if (
        new Decimal(booking.agreed_amount)
          .minus(ledger.paid)
          .times(100)
          .lt(amount)
      )
        throw fail("Payment exceeds the outstanding balance", 409);
      if (previous) {
        if (Number(previous.amount_paise) !== amount)
          throw fail("A checkout for a different amount is still open", 409);
        return previous;
      }
      settings();
      const {
        rows: [row],
      } = await db.query(
        `INSERT INTO online_payment_links(id,booking_id,customer_id,created_by,amount_paise,expires_at)
       VALUES($1,$2,$3,$4,$5,date_trunc('second',now())+interval '30 minutes') RETURNING *`,
        [
          randomUUID(),
          bookingId,
          req.customer.id,
          flags.online_payments_enabled_by,
          amount,
        ],
      );
      await audit(db, null, "request_checkout", {
        booking_id: bookingId,
        customer_id: req.customer.id,
        link_id: row.id,
      });
      return row;
    });
    if (intent.checkout_url)
      return res.json({
        checkout_url: intent.checkout_url,
        expires_at: intent.expires_at,
      });
    const link = await gatewayLink(intent);
    const { rowCount } = await pool.query(
      `UPDATE online_payment_links SET gateway_link_id=$2,checkout_url=$3 WHERE id=$1 AND status='Pending'
     AND (gateway_link_id IS NULL OR gateway_link_id=$2)`,
      [intent.id, link.id, link.short_url],
    );
    if (!rowCount)
      throw fail("Checkout already completed. Refresh the booking.", 409);
    res
      .status(201)
      .json({ checkout_url: link.short_url, expires_at: intent.expires_at });
  },
);

const paidPayload = z.object({
  payment_link: z.object({
    entity: z.object({
      id: gatewayId("plink"),
      reference_id: z.string(),
      status: z.literal("paid"),
      currency: z.literal("INR"),
      amount_paid: paise,
      amount: paise,
    }),
  }),
  payment: z.object({
    entity: z.object({
      id: gatewayId("pay"),
      amount: paise,
      currency: z.literal("INR"),
      status: z.literal("captured"),
      captured: z.literal(true),
      created_at: timestamp,
      method: z.string(),
    }),
  }),
});
const refundPayload = z.object({
  refund: z.object({
    entity: z.object({
      id: gatewayId("rfnd"),
      payment_id: gatewayId("pay"),
      amount: paise,
      status: z.literal("processed"),
      currency: z.literal("INR"),
      created_at: timestamp,
    }),
  }),
  payment: z.object({
    entity: z.object({ id: gatewayId("pay"), captured: z.boolean() }),
  }),
});

async function postCapture(data) {
  const link = data.payment_link.entity;
  const payment = data.payment.entity;
  const reference = z.uuid().safeParse(link.reference_id);
  if (!reference.success) return;
  return transaction(async (db) => {
    const {
      rows: [intent],
    } = await db.query("SELECT * FROM online_payment_links WHERE id=$1", [
      reference.data,
    ]);
    if (!intent) return;
    const {
      rows: [booking],
    } = await db.query("SELECT * FROM bookings WHERE id=$1 FOR UPDATE", [
      intent.booking_id,
    ]);
    const {
      rows: [current],
    } = await db.query(
      "SELECT * FROM online_payment_links WHERE id=$1 FOR UPDATE",
      [intent.id],
    );
    if (current.gateway_payment_id && current.gateway_payment_id !== payment.id)
      throw fail("Unexpected payment for this checkout", 409);
    if (current.status !== "Pending") return current.gateway_payment_id;
    if (current.gateway_link_id && current.gateway_link_id !== link.id)
      throw fail("Payment link identity mismatch", 409);
    const {
      rows: [totals],
    } = await db.query(
      "SELECT coalesce(sum(amount),0) AS paid, count(*) FILTER (WHERE entry_type='Payment')::int AS receipts FROM payment_ledger WHERE booking_id=$1",
      [booking.id],
    );
    const due = new Decimal(booking.agreed_amount).minus(totals.paid);
    const amount = Number(current.amount_paise);
    const date = businessDate(new Date(payment.created_at * 1000));
    let reason = null;
    if (
      amount !== payment.amount ||
      amount !== link.amount_paid ||
      amount !== link.amount
    )
      reason = "Gateway captured an unexpected amount";
    else if (
      booking.customer_id !== current.customer_id ||
      booking.status === "cancelled"
    )
      reason = "Booking customer or status changed before capture";
    else if (due.lt(rupees(amount)))
      reason = "Outstanding balance changed before capture";
    else if (date > businessDate())
      reason = "Gateway reported a future payment date";

    let saved = null;
    if (!reason) {
      saved = await writeRecordInTransaction(
        db,
        "payments",
        schemas.payments.parse({
          booking_id: booking.id,
          date,
          amount: rupees(amount),
          method:
            payment.method === "upi"
              ? "UPI"
              : payment.method === "netbanking"
                ? "Bank transfer"
                : "Card",
          payment_type: due.eq(rupees(amount))
            ? "Final"
            : totals.receipts
              ? "Partial"
              : "Advance",
          reference: payment.id,
          remarks: "Razorpay payment",
          idempotency_key: current.id,
        }),
        { id: current.created_by, role: "admin" },
      );
    }
    await db.query(
      `UPDATE online_payment_links SET gateway_link_id=$2,gateway_payment_id=$3,captured_paise=$4,
       status=$5,payment_id=$6,review_reason=$7 WHERE id=$1`,
      [
        current.id,
        link.id,
        payment.id,
        payment.amount,
        saved ? "Posted" : "Review",
        saved?.id ?? null,
        reason,
      ],
    );
    await audit(
      db,
      current.created_by,
      saved ? "post_gateway_payment" : "flag_gateway_payment",
      {
        booking_id: booking.id,
        payment_id: saved?.id,
        gateway_payment_id: payment.id,
        reason,
      },
    );
    return payment.id;
  });
}

async function applyRefunds(gatewayPaymentId) {
  if (!gatewayPaymentId) return;
  await transaction(async (db) => {
    const {
      rows: [intent],
    } = await db.query(
      "SELECT * FROM online_payment_links WHERE gateway_payment_id=$1",
      [gatewayPaymentId],
    );
    if (!intent) return;
    await db.query("SELECT id FROM bookings WHERE id=$1 FOR UPDATE", [
      intent.booking_id,
    ]);
    const { rows } = await db.query(
      `SELECT * FROM online_payment_refunds WHERE gateway_payment_id=$1 AND reversal_id IS NULL
       AND review_reason IS NULL ORDER BY refund_date,gateway_refund_id FOR UPDATE`,
      [gatewayPaymentId],
    );
    if (!intent.payment_id) {
      const {
        rows: [refunds],
      } = await db.query(
        "SELECT coalesce(sum(amount_paise),0) AS total FROM online_payment_refunds WHERE gateway_payment_id=$1",
        [gatewayPaymentId],
      );
      if (Number(refunds.total) === Number(intent.captured_paise))
        await db.query(
          "UPDATE online_payment_links SET status='Refunded',review_reason=NULL WHERE id=$1 AND status='Review'",
          [intent.id],
        );
      return;
    }
    for (const refund of rows) {
      const {
        rows: [available],
      } = await db.query(
        `SELECT p.date,p.amount-coalesce((SELECT sum(amount) FROM payment_reversals WHERE payment_id=p.id),0) AS amount
         FROM payments p WHERE p.id=$1`,
        [intent.payment_id],
      );
      if (
        refund.refund_date < available.date ||
        refund.refund_date > businessDate() ||
        new Decimal(available.amount).lt(rupees(refund.amount_paise))
      ) {
        await db.query(
          "UPDATE online_payment_refunds SET review_reason='Refund date or amount differs from the ledger' WHERE gateway_refund_id=$1",
          [refund.gateway_refund_id],
        );
        continue;
      }
      const reversal = await reversePaymentInTransaction(
        db,
        intent.payment_id,
        {
          date: refund.refund_date,
          amount: rupees(refund.amount_paise),
          reason: "Razorpay refund " + refund.gateway_refund_id,
          idempotency_key: refund.reversal_key,
        },
        { id: intent.created_by },
        true,
      );
      await db.query(
        "UPDATE online_payment_refunds SET reversal_id=$2 WHERE gateway_refund_id=$1",
        [refund.gateway_refund_id, reversal.id],
      );
    }
  });
}

paymentWebhooks.post(
  "/razorpay",
  raw({ type: "application/json", limit: "128kb", inflate: false }),
  async (req, res) => {
    const { webhookSecret, account } = settings();
    const signature = req.get("X-Razorpay-Signature");
    if (
      !Buffer.isBuffer(req.body) ||
      !signature ||
      !/^[a-f0-9]{64}$/i.test(signature) ||
      !timingSafeEqual(
        Buffer.from(signature, "hex"),
        createHmac("sha256", webhookSecret).update(req.body).digest(),
      )
    )
      throw fail("Invalid webhook signature", 401);
    let event;
    try {
      event = JSON.parse(req.body.toString("utf8"));
    } catch {
      throw fail("Invalid webhook payload", 400);
    }
    if (event?.account_id !== account)
      throw fail("Invalid webhook account", 401);
    if (event.event === "payment_link.paid")
      await applyRefunds(await postCapture(paidPayload.parse(event.payload)));
    if (event.event === "refund.processed") {
      const { refund, payment } = refundPayload.parse(event.payload);
      if (
        payment.entity.captured &&
        payment.entity.id === refund.entity.payment_id
      ) {
        const item = refund.entity;
        await pool.query(
          `INSERT INTO online_payment_refunds(gateway_refund_id,gateway_payment_id,amount_paise,refund_date,reversal_key)
         VALUES($1,$2,$3,$4,$5) ON CONFLICT(gateway_refund_id) DO NOTHING`,
          [
            item.id,
            item.payment_id,
            item.amount,
            businessDate(new Date(item.created_at * 1000)),
            randomUUID(),
          ],
        );
        await applyRefunds(item.payment_id);
      }
    }
    res.json({ received: true });
  },
);
