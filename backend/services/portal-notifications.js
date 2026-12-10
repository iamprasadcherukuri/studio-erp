import { config } from "../config/env.js";
import { pool, transaction } from "../database/pool.js";

export async function notifyCustomer(db, customerId, title, body) {
  await db.query(
    `WITH notice AS (
       INSERT INTO portal_notifications(customer_id,title,body)
       SELECT $1,$2,$3 WHERE EXISTS(
         SELECT 1 FROM customer_portal_accounts a WHERE a.customer_id=$1 AND a.active AND a.password_hash IS NOT NULL
       ) RETURNING id,customer_id
     )
     INSERT INTO portal_notification_deliveries(notification_id,channel)
     SELECT n.id,v.channel FROM notice n JOIN customer_portal_accounts a ON a.customer_id=n.customer_id
     JOIN customers c ON c.id=a.customer_id CROSS JOIN studio_settings s
     CROSS JOIN LATERAL (VALUES
       ('Email',s.email_notifications_enabled AND a.notify_email),
       ('WhatsApp',s.whatsapp_notifications_enabled AND a.notify_whatsapp_mobile=c.mobile)
     ) v(channel,enabled)
     WHERE s.id=1 AND s.customer_portal_enabled AND a.active AND a.password_hash IS NOT NULL
       AND a.email=lower(trim(c.email)) AND v.enabled`,
    [customerId, title, body],
  );
}

export function notificationProviderReady(channel) {
  const env = process.env;
  if (channel === "Email")
    return Boolean(env.RESEND_API_KEY && env.NOTIFICATION_FROM_EMAIL);
  return Boolean(
    env.WHATSAPP_ACCESS_TOKEN &&
    /^\d+$/.test(env.WHATSAPP_PHONE_NUMBER_ID ?? "") &&
    /^v\d+\.\d+$/.test(env.WHATSAPP_GRAPH_VERSION ?? "") &&
    env.WHATSAPP_TEMPLATE_NAME &&
    env.WHATSAPP_TEMPLATE_LANGUAGE &&
    /^[1-9]\d{0,3}$/.test(env.WHATSAPP_COUNTRY_CODE ?? ""),
  );
}

async function claimDelivery() {
  return transaction(async (db) => {
    const {
      rows: [job],
    } = await db.query(
      `SELECT d.notification_id,d.channel FROM portal_notification_deliveries d
       WHERE d.status='Queued' ORDER BY d.notification_id,d.channel FOR UPDATE SKIP LOCKED LIMIT 1`,
    );
    if (!job) return null;
    await db.query(
      `UPDATE portal_notification_deliveries SET status='Sending',started_at=now()
       WHERE notification_id=$1 AND channel=$2`,
      [job.notification_id, job.channel],
    );
    return job;
  });
}

async function sendDelivery(job) {
  const {
    rows: [recipient],
  } = await pool.query(
    `SELECT a.email,c.mobile,CASE WHEN $2='Email' THEN s.email_notifications_enabled AND a.notify_email
      ELSE s.whatsapp_notifications_enabled AND a.notify_whatsapp_mobile=c.mobile END AS allowed
     FROM portal_notifications n JOIN customer_portal_accounts a ON a.customer_id=n.customer_id
     JOIN customers c ON c.id=a.customer_id CROSS JOIN studio_settings s
     WHERE n.id=$1 AND s.id=1 AND a.active AND a.password_hash IS NOT NULL
       AND a.email=lower(trim(c.email)) AND s.customer_portal_enabled`,
    [job.notification_id, job.channel],
  );
  if (!recipient?.allowed) return { status: "Skipped" };
  if (!notificationProviderReady(job.channel)) return { status: "Failed" };
  const env = process.env;
  const email = job.channel === "Email";
  const token = email ? env.RESEND_API_KEY : env.WHATSAPP_ACCESS_TOKEN;
  const origin = email
    ? "https://api.resend.com"
    : "https://graph.facebook.com";
  const testOrigin =
    env.NODE_ENV === "test" ? env.NOTIFICATION_TEST_ORIGIN : undefined;
  const path = email
    ? "/emails"
    : "/" +
      env.WHATSAPP_GRAPH_VERSION +
      "/" +
      env.WHATSAPP_PHONE_NUMBER_ID +
      "/messages";
  if (!email && !/^\d{10}$/.test(recipient.mobile))
    return { status: "Skipped" };
  const body = email
    ? {
        from: env.NOTIFICATION_FROM_EMAIL,
        to: [recipient.email],
        subject: "New update from your photography studio",
        text:
          "Sign in to your customer portal to view your update: " +
          config.origin +
          "/customer",
      }
    : {
        messaging_product: "whatsapp",
        to: env.WHATSAPP_COUNTRY_CODE + recipient.mobile,
        type: "template",
        template: {
          name: env.WHATSAPP_TEMPLATE_NAME,
          language: { code: env.WHATSAPP_TEMPLATE_LANGUAGE },
        },
      };
  try {
    const response = await fetch((testOrigin || origin) + path, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        ...(email
          ? { "Idempotency-Key": "studio-notice-" + job.notification_id }
          : {}),
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) return { status: "Failed" };
    const data = await response.json();
    return {
      status: "Sent",
      providerId: email ? data.id : data.messages?.[0]?.id,
    };
  } catch {
    return { status: "Failed" };
  }
}

export async function deliverNotifications(limit = 5) {
  await pool.query(
    "UPDATE portal_notification_deliveries SET status='Failed',completed_at=now() WHERE status='Sending' AND started_at<now()-interval '10 minutes'",
  );
  for (let index = 0; index < limit; index += 1) {
    const job = await claimDelivery();
    if (!job) return;
    const outcome = await sendDelivery(job);
    await pool.query(
      `UPDATE portal_notification_deliveries SET status=$3,completed_at=now(),provider_id=$4
       WHERE notification_id=$1 AND channel=$2 AND status='Sending'`,
      [
        job.notification_id,
        job.channel,
        outcome.status,
        outcome.providerId ?? null,
      ],
    );
  }
}

export function startNotificationWorker() {
  if (process.env.NOTIFICATION_WORKER_ENABLED !== "true") return;
  let running = false;
  setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await deliverNotifications();
    } catch (error) {
      console.error(
        "Notification delivery job failed",
        error.code ?? "unknown",
      );
    } finally {
      running = false;
    }
  }, 15000).unref();
}
