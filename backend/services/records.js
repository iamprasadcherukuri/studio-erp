import { transaction } from "../database/pool.js";
import { recordReceipt } from "./receipt-snapshots.js";
import { bookingPricing, bookingDiscountMetadata } from "./booking-pricing.js";
import { lockScheduling, updateBookingReservations } from "./scheduling.js";
import { createHash } from "node:crypto";
import Decimal from "decimal.js";
import { validateRecordMasters } from "./master-values.js";
import { paymentDiscount } from "./payment-discount.js";
import { notifyCustomer } from "./portal-notifications.js";

// Existing packages are active by default on databases predating migration 009.
export const packageIsActive = "coalesce((to_jsonb(p)->>'active')::boolean,true)";
export const definitions = {
  customers: {
    table: "customers",
    search: "t.name || ' ' || t.mobile",
    select: "t.*",
  },
  bookings: {
    table: "bookings",
    search: "c.name || ' ' || t.location || ' ' || e.name",
    join: "JOIN customers c ON c.id=t.customer_id JOIN event_types e ON e.id=t.event_type_id LEFT JOIN packages p ON p.id=t.package_id",
    selectJoin: "CROSS JOIN LATERAL (SELECT coalesce(sum(amount),0) AS paid FROM payment_ledger WHERE booking_id=t.id) cash",
    select:
      "t.*,coalesce((SELECT sum(payment_discount_amount) FROM payments WHERE booking_id=t.id),0) AS payment_discounts,coalesce(t.booking_discount_amount,t.discount_amount-coalesce((SELECT sum(payment_discount_amount) FROM payments WHERE booking_id=t.id),0)) AS booking_discount_amount,c.name AS customer_name,e.name AS event_type,p.name AS package_name,cash.paid,t.agreed_amount-cash.paid AS outstanding,CASE WHEN cash.paid>=t.agreed_amount THEN 'Fully Paid' WHEN cash.paid>0 THEN 'Partially Paid' ELSE 'Unpaid' END AS payment_status,ARRAY(SELECT staff_id FROM booking_staff WHERE booking_id=t.id) AS staff_ids,(SELECT json_agg(json_build_object('id',s.id,'name',s.name) ORDER BY s.id) FROM booking_staff bs JOIN staff s ON s.id=bs.staff_id WHERE bs.booking_id=t.id AND NOT s.active) AS inactive_staff",
  },
  payments: {
    table: "payments",
    search:
      "c.name || ' ' || t.method || ' ' || coalesce(t.reference,'') || ' ' || coalesce(t.receipt_number,'PAY-' || lpad(t.id::text,greatest(5,length(t.id::text)),'0'))",
    join: "JOIN bookings b ON b.id=t.booking_id JOIN customers c ON c.id=b.customer_id",
    select:
      "t.*,COALESCE(t.receipt_number,'PAY-'||lpad(t.id::text,greatest(5,length(t.id::text)),'0')) AS receipt_number,c.name AS customer_name,b.agreed_amount,COALESCE((SELECT sum(amount) FROM payment_reversals WHERE payment_id=t.id),0)::numeric(12,2) AS reversed_amount,(t.amount-COALESCE((SELECT sum(amount) FROM payment_reversals WHERE payment_id=t.id),0))::numeric(12,2) AS net_amount",
  },
  albums: {
    table: "albums",
    search: "c.name || ' ' || t.album_type || ' ' || t.status",
    join: "JOIN bookings b ON b.id=t.booking_id JOIN customers c ON c.id=b.customer_id",
    select: "t.*,c.name AS customer_name",
  },
  expenses: {
    table: "expenses",
    search: "t.description || ' ' || t.category",
    select: "t.*",
  },
  packages: { table: "packages", search: "t.name", select: "t.*" },
  staff: { table: "staff", search: "t.name", select: "t.*" },
};
export function fail(message, status = 400) {
  return Object.assign(new Error(message), { status });
}
function requireNoNetPayments(paid) {
  if (new Decimal(paid).gt(0))
    throw fail("A paid booking cannot be cancelled; resolve its payments first");
}

export async function cancelBooking(id, user) {
  return transaction(async (client) => {
    await lockScheduling(client);
    const { rows: [booking] } = await client.query(
      "SELECT * FROM bookings WHERE id=$1 FOR UPDATE",
      [id],
    );
    if (!booking) throw fail("Record not found", 404);
    if (booking.status === "cancelled") return booking;
    const { rows: [{ paid }] } = await client.query(
      "SELECT COALESCE(sum(amount),0) AS paid FROM payment_ledger WHERE booking_id=$1",
      [id],
    );
    requireNoNetPayments(paid);
    await updateBookingReservations(client, booking, { ...booking, status: "cancelled" }, user);
    const { rows: [cancelled] } = await client.query(
      "UPDATE bookings SET status='cancelled',updated_at=now() WHERE id=$1 RETURNING *",
      [id],
    );
    await client.query(
      "INSERT INTO audit_logs(user_id,action,entity,entity_id,details) VALUES($1,'cancel_booking','bookings',$2,$3)",
      [user.id, id, { previous_status: booking.status, new_status: "cancelled" }],
    );
    return cancelled;
  });
}

export async function writeRecord(kind, data, user, recordId) {
  const result = await transaction((client) => writeRecordInTransaction(client, kind, data, user, recordId));
  if (result.deletedExpenseConflict) throw fail(result.deletedExpenseConflict, 409);
  return result;
}

export async function createBookingWithAdvance(bookingData, advance, user) {
  if (user.role !== "admin") throw fail("Administrator access required to collect payments", 403);
  const key = advance.idempotency_key.toLowerCase();
  const requestHash = createHash("sha256").update(JSON.stringify({
    booking: bookingData,
    advance: { ...advance, idempotency_key: key },
  })).digest("hex");

  return transaction(async (client) => {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext(current_schema()||':booking-advance:'||$1))",
      [key],
    );
    const { rows: [existing] } = await client.query(
      `SELECT p.id,p.booking_id,p.receipt_number,a.user_id,a.details->>'request_hash' AS request_hash
       FROM payments p
       LEFT JOIN audit_logs a ON a.entity='payments' AND a.entity_id=p.id AND a.action='booking_advance'
       WHERE p.idempotency_key=$1`,
      [key],
    );
    let payment = existing;
    if (existing) {
      if (existing.user_id !== user.id || existing.request_hash !== requestHash)
        throw fail("This submission key is already used for different details", 409);
    } else {
      const booking = await writeRecordInTransaction(client, "bookings", bookingData, user);
      payment = await writeRecordInTransaction(client, "payments", {
        ...advance, booking_id: booking.id, idempotency_key: key, payment_type: "Advance",
        payment_discount_type: "NONE", payment_discount_value: 0,
      }, user);
      await client.query(
        "INSERT INTO audit_logs(user_id,action,entity,entity_id,details) VALUES($1,'booking_advance','payments',$2,$3)",
        [user.id, payment.id, { booking_id: booking.id, request_hash: requestHash }],
      );
    }
    const { select, join, selectJoin } = definitions.bookings;
    const { rows: [booking] } = await client.query(
      `SELECT ${select} FROM bookings t ${join} ${selectJoin} WHERE t.id=$1`,
      [payment.booking_id],
    );
    return { ...booking, advance_payment: { id: payment.id, receipt_number: payment.receipt_number } };
  });
}

export async function writeRecordInTransaction(client, kind, data, user, recordId) {
  const table = definitions[kind].table;
  const { staff_ids, ...values } = data;
  if (kind === "expenses" && !recordId && !data.idempotency_key)
    throw fail(
      "An expense submission key is required; refresh the form and try again",
    );
  if (kind === "expenses" && !recordId && data.idempotency_key) {
    const { idempotency_key, ...payload } = data;
    const hash = createHash("sha256")
      .update(JSON.stringify(payload))
      .digest("hex");
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext(current_schema()||':expense:'||$1))",
      [idempotency_key],
    );
    const old = (
      await client.query("SELECT * FROM expenses WHERE idempotency_key=$1 FOR UPDATE", [
        idempotency_key,
      ])
    ).rows[0];
    if (old) {
      if (old.request_hash !== hash)
        throw fail(
          "This expense submission key is already used for different details",
          409,
        );
      return old;
    }
    const deleted = (
      await client.query(
        "SELECT expense_id,request_hash FROM expense_submission_tombstones WHERE idempotency_key=$1",
        [idempotency_key],
      )
    ).rows[0];
    if (deleted) {
      const samePayload = deleted.request_hash === hash;
      await client.query(
        "INSERT INTO audit_logs(user_id,action,entity,entity_id,details) VALUES($1,'reject_expense_retry','expenses',$2,$3)",
        [user.id, deleted.expense_id, { reason: samePayload ? "original_deleted" : "payload_changed" }],
      );
      return { deletedExpenseConflict: samePayload
        ? "The original expense was deleted. Submit a new expense to record it again."
        : "This expense submission key is already used for different details" };
    }
    values.request_hash = hash;
  }
  if (kind === "expenses" && recordId) delete values.idempotency_key;
  if (kind === "bookings") {
    if (recordId) await lockScheduling(client);
    const old = recordId
      ? (
          await client.query(
            "SELECT * FROM bookings WHERE id=$1 FOR UPDATE",
            [recordId],
          )
        ).rows[0]
      : null;
    if (recordId && !old) throw fail("Record not found", 404);
    const granted = recordId
      ? (
          await client.query(
            "SELECT coalesce(sum(payment_discount_amount),0) amount FROM payments WHERE booking_id=$1",
            [recordId],
          )
        ).rows[0].amount
      : 0;
    if (values.package_id && values.package_id !== old?.package_id) {
      const { rows } = await client.query(
        `SELECT ${packageIsActive} AS active FROM packages p WHERE id=$1 FOR SHARE`,
        [values.package_id],
      );
      if (!rows[0]?.active) throw fail("Choose an active package");
    }
    if (staff_ids?.length) {
      const { rows } = await client.query(
        "SELECT s.active, EXISTS(SELECT 1 FROM booking_staff bs WHERE bs.booking_id=$2 AND bs.staff_id=s.id) AS assigned FROM staff s WHERE id=ANY($1::int[]) ORDER BY id FOR SHARE",
        [staff_ids, recordId ?? null],
      );
      if (rows.length !== new Set(staff_ids).size || rows.some((row) => !row.active && !row.assigned))
        throw fail("Choose active staff for new assignments");
    }
    Object.assign(values, bookingPricing(data, old, granted));
    if (old) await updateBookingReservations(client, old, data, user);
    delete values.total_amount;
  }
  if (kind === "payments") {
    await client.query("SELECT id FROM bookings WHERE id=$1 FOR UPDATE", [
      data.booking_id,
    ]);
    const duplicate = await client.query(
      "SELECT * FROM payments WHERE idempotency_key=$1",
      [data.idempotency_key],
    );
    if (duplicate.rows[0]) {
      const old = duplicate.rows[0];
      const oldDate =
        typeof old.date === "string"
          ? old.date.slice(0, 10)
          : [
              old.date.getFullYear(),
              String(old.date.getMonth() + 1).padStart(2, "0"),
              String(old.date.getDate()).padStart(2, "0"),
            ].join("-");
      if (
        old.booking_id !== data.booking_id ||
        Number(old.amount) !== data.amount ||
        oldDate !== data.date ||
        old.method !== data.method ||
        old.payment_type !== data.payment_type ||
        old.payment_discount_type !== data.payment_discount_type ||
        !new Decimal(old.payment_discount_value).eq(
          data.payment_discount_value,
        ) ||
        (old.reference || null) !== data.reference ||
        (old.remarks || null) !== data.remarks
      )
        throw fail("This submission key is already used");
      return old;
    }
    const { rows } = await client.query(
      "SELECT b.*,agreed_amount-COALESCE((SELECT sum(amount) FROM payment_ledger WHERE booking_id=b.id),0) AS due FROM bookings b WHERE id=$1",
      [data.booking_id],
    );
    if (!rows[0]) throw fail("Booking not found", 404);
    if (rows[0].status === "cancelled")
      throw fail("Cannot receive payments for a cancelled booking");
    const discount = paymentDiscount(
      rows[0].due,
      data.payment_discount_type,
      data.payment_discount_value,
    );
    if (new Decimal(data.amount).gt(discount.remaining))
      throw fail("Payment exceeds the outstanding balance");
    if (
      data.payment_type === "Final" &&
      !new Decimal(data.amount).eq(discount.remaining)
    )
      throw fail("A final payment must settle the outstanding balance");
    values.payment_discount_amount = discount.amount;
    values.payment_discount_basis = discount.basis;
    if (new Decimal(discount.amount).gt(0)) {
      if (
        (
          await client.query(
            "SELECT id FROM invoices WHERE booking_id=$1 AND status='Issued'",
            [data.booking_id],
          )
        ).rowCount
      )
        throw fail(
          "Void the active invoice before applying a payment discount, then issue a replacement invoice.",
          409,
        );
      const cumulative = new Decimal(rows[0].discount_amount)
        .plus(discount.amount)
        .toFixed(2);
      const priorGranted = (
        await client.query(
          "SELECT coalesce(sum(payment_discount_amount),0) amount FROM payments WHERE booking_id=$1",
          [data.booking_id],
        )
      ).rows[0].amount;
      const meta = bookingDiscountMetadata(rows[0], priorGranted);
      await client.query(
        "UPDATE bookings SET agreed_amount=agreed_amount-$1,discount_amount=$2,discount_type='FIXED',discount_value=$2,booking_discount_type=$4,booking_discount_value=$5,booking_discount_amount=$6,updated_at=now() WHERE id=$3",
        [
          discount.amount,
          cumulative,
          data.booking_id,
          meta.booking_discount_type,
          meta.booking_discount_value,
          meta.booking_discount_amount,
        ],
      );
      await client.query(
        "INSERT INTO audit_logs(user_id,action,entity,entity_id) VALUES($1,$2,'bookings',$3)",
        [
          user.id,
          `payment discount ${discount.amount}; basis ${discount.basis}; submission ${data.idempotency_key}`,
          data.booking_id,
        ],
      );
    }
    values.created_by = user.id;
  }
  if (kind === "bookings" && recordId) {
    await client.query("SELECT id FROM bookings WHERE id=$1 FOR UPDATE", [
      recordId,
    ]);
    const { rows } = await client.query(
      "SELECT COALESCE(sum(amount),0) AS paid FROM payment_ledger WHERE booking_id=$1",
      [recordId],
    );
    if (new Decimal(values.agreed_amount).lt(rows[0].paid))
      throw fail("Agreed amount cannot be below payments already received");
    if (data.status === "cancelled") requireNoNetPayments(rows[0].paid);
  }
  const previous = recordId
    ? (
        await client.query(`SELECT * FROM ${table} WHERE id=$1 FOR UPDATE`, [
          recordId,
        ])
      ).rows[0]
    : null;
  if (kind === "albums") {
    if (previous && (previous.booking_id !== data.booking_id || previous.status !== data.status)) {
      const { rows: [proof] } = await client.query(
        `SELECT p.status,s.album_approval_enabled FROM album_proofs p CROSS JOIN studio_settings s
         WHERE p.album_id=$1 AND s.id=1 ORDER BY p.id DESC LIMIT 1`, [recordId],
      );
      if (proof && previous.booking_id !== data.booking_id)
        throw fail("An album with a published proof cannot be moved to another booking", 409);
      if (proof?.album_approval_enabled && proof.status !== "Approved"
        && ["Printing", "Ready for Delivery", "Delivered"].includes(data.status))
        throw fail("The latest album proof must be approved before printing or delivery", 409);
    }
    const booking = (
      await client.query(
        "SELECT status FROM bookings WHERE id=$1 FOR SHARE",
        [data.booking_id],
      )
    ).rows[0];
    if (!booking) throw fail("Booking not found", 404);
    if (
      data.status === "Delivered" &&
      booking.status === "cancelled" &&
      !(
        previous?.status === "Delivered" &&
        previous.booking_id === data.booking_id &&
        previous.actual_delivery === data.actual_delivery &&
        previous.acknowledgement === data.acknowledgement
      )
    )
      throw fail("A cancelled booking cannot be newly marked Delivered");
  }
  await validateRecordMasters(client, kind, values, previous);
  const keys = Object.keys(values);
  const params = Object.values(values);
  const sql = recordId
    ? `UPDATE ${table} SET ${keys.map((k, i) => `${k}=$${i + 1}`).join(",")} WHERE id=$${keys.length + 1} RETURNING *`
    : `INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(",")}) RETURNING *`;
  const { rows } = await client.query(
    sql,
    recordId ? [...params, recordId] : params,
  );
  if (!rows[0]) throw fail("Record not found", 404);
  if (kind === "bookings" && staff_ids) {
    await client.query("DELETE FROM booking_staff WHERE booking_id=$1", [
      rows[0].id,
    ]);
    for (const staffId of staff_ids)
      await client.query(
        "INSERT INTO booking_staff(booking_id,staff_id) VALUES($1,$2)",
        [rows[0].id, staffId],
      );
  }
  if (kind === "payments") {
    await recordReceipt(client, rows[0].id, true);
    const { rows: [booking] } = await client.query("SELECT customer_id FROM bookings WHERE id=$1", [values.booking_id]);
    await notifyCustomer(client, booking.customer_id, "Payment received", "A receipt is available for booking #" + values.booking_id + ".");
  }
  if (kind === "bookings" && !recordId)
    await notifyCustomer(client, values.customer_id, "Booking confirmed", "View the details for booking #" + rows[0].id + ".");
  if (kind === "albums" && values.status === "Delivered" && previous?.status !== "Delivered") {
    const { rows: [booking] } = await client.query("SELECT customer_id FROM bookings WHERE id=$1", [values.booking_id]);
    await notifyCustomer(client, booking.customer_id, "Album delivered", "Your album has been marked delivered.");
  }
  await client.query(
    "INSERT INTO audit_logs(user_id,action,entity,entity_id) VALUES($1,$2,$3,$4)",
    [user.id, recordId ? "update" : "create", kind, rows[0].id],
  );
  return rows[0];
}
