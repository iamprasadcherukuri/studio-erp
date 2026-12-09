// End-to-end API checks use a temporary schema; studio records are never modified.
import "dotenv/config";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { businessDate } from "../../shared/business-date.mjs";
const schema = "studio_test_" + randomBytes(6).toString("hex");
assert.match(schema, /^studio_test_[a-f0-9]{12}$/);
const database = new pg.Client({ connectionString: process.env.DATABASE_URL });
await database.connect();
let server, pool;
try {
  const sql = (
    await readFile(new URL("../database/schema.sql", import.meta.url), "utf8")
  ).replace(/\bstudio\b/g, schema);
  await database.query(sql);
  const { migrate } = await import("../database/migrate.js");
  await migrate(database, schema);
  process.env.NODE_ENV = "test";
  process.env.DB_SCHEMA = schema;
  process.env.SETUP_TOKEN = randomBytes(24).toString("hex");
  const { app } = await import("../server.js");
  ({ pool } = await import("../database/pool.js"));
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.on("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const { config } = await import("../config/env.js");
  const expectedService = { status: "OK", service: "Studio Management API" };
  const rootResponse = await fetch(new URL("/", base));
  assert.equal(rootResponse.status, 200);
  assert.deepEqual(await rootResponse.json(), expectedService);
  const healthResponse = await fetch(base + "/health");
  assert.equal(healthResponse.status, 200);
  assert.deepEqual(await healthResponse.json(), expectedService);
  const missing = await fetch(new URL("/missing-route", base));
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "Endpoint not found" });
  const allowed = await fetch(base + "/auth/login", {
    method: "OPTIONS",
    headers: {
      Origin: config.origins[0],
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type,authorization",
    },
  });
  assert.equal(allowed.status, 204);
  assert.equal(
    allowed.headers.get("access-control-allow-origin"),
    config.origins[0],
  );
  assert.match(
    allowed.headers.get("access-control-allow-headers"),
    /Authorization/i,
  );
  const blocked = await fetch(base + "/auth/login", {
    method: "OPTIONS",
    headers: {
      Origin: "https://not-allowed.example",
      "Access-Control-Request-Method": "POST",
    },
  });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.headers.get("access-control-allow-origin"), null);
  const originalQuery = pool.query;
  try {
    pool.query = async () => {
      throw new Error("Sensitive database details must not be returned");
    };
    const unavailable = await fetch(base + "/health");
    assert.equal(unavailable.status, 503);
    assert.deepEqual(await unavailable.json(), {
      status: "ERROR",
      service: "Studio Management API",
      error: "Database unavailable",
    });
  } finally {
    pool.query = originalQuery;
  }
  let token = "";
  async function request(
    path,
    { method = "GET", body, status = 200, auth = token } = {},
  ) {
    const response = await fetch(base + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json();
    assert.equal(
      response.status,
      status,
      `${method} ${path}: ${JSON.stringify(data)}`,
    );
    return data;
  }
  assert.equal((await request("/auth/status")).initialized, false);
  await request("/customers", { status: 401 });
  const password = randomBytes(18).toString("hex");
  const admin = {
    name: "Verification Admin",
    email: "verify@example.test",
    password,
    setup_token: process.env.SETUP_TOKEN,
  };
  await request("/auth/setup", { method: "POST", body: admin, status: 201 });
  await request("/auth/setup", { method: "POST", body: admin, status: 409 });
  await request("/auth/login", {
    method: "POST",
    body: { email: admin.email, password: "invalid" },
    status: 401,
  });
  token = (await request("/auth/login", { method: "POST", body: admin })).token;
  const customer = await request("/customers", {
    method: "POST",
    body: {
      name: "Test Customer",
      mobile: "9876543210",
      title: "Mr.",
      gender: "Male",
    },
    status: 201,
  });
  assert.equal(customer.title, "Mr.");
  assert.equal(customer.gender, "Male");
  await request("/customers", {
    method: "POST",
    body: { name: "Invalid profile", mobile: "9876543210", title: "Unknown" },
    status: 400,
  });
  await request("/customers", {
    method: "POST",
    body: { name: "Invalid gender", mobile: "9876543210", gender: "Unknown" },
    status: 400,
  });
  const updatedCustomer = await request(`/customers/${customer.id}`, {
    method: "PUT",
    body: {
      name: customer.name,
      mobile: customer.mobile,
      title: "Dr.",
      gender: "Prefer not to say",
    },
  });
  assert.equal(updatedCustomer.title, "Dr.");
  assert.equal(updatedCustomer.gender, "Prefer not to say");
  for (const q of ["Test Customer", "Customer", "test", "9876543210", "9876"]) {
    const found = await request("/customers/search?q=" + encodeURIComponent(q));
    assert.deepEqual(found.data, [
      {
        customer_id: customer.id,
        customer_name: customer.name,
        mobile_number: customer.mobile,
      },
    ]);
  }
  assert.deepEqual(
    (await request(`/customers/search?id=${customer.id}`)).data[0].customer_id,
    customer.id,
  );
  for (const q of ["No-such-customer", "' OR 1=1 --", "%"])
    assert.equal(
      (await request("/customers/search?q=" + encodeURIComponent(q))).data
        .length,
      0,
    );
  await request("/customers/search?id=invalid", { status: 400 });
  await request("/customers/search?q=" + "a".repeat(151), { status: 400 });
  const fixtures = (
    await database.query(
      "INSERT INTO customers(name,mobile) SELECT 'Search fixture '||n,'9000000000' FROM generate_series(1,12) n RETURNING id",
    )
  ).rows;
  const firstSearch = await request("/customers/search?q=Search%20fixture");
  assert.equal(firstSearch.data.length, 10);
  assert.deepEqual(
    (await request("/customers/search?q=Search%20fixture")).data,
    firstSearch.data,
  );
  await database.query("DELETE FROM customers WHERE id=ANY($1::int[])", [
    fixtures.map((c) => c.id),
  ]);
  const pkg = await request("/packages", {
    method: "POST",
    body: { name: "Test Package", amount: 10000 },
    status: 201,
  });
  const staff = await request("/staff", {
    method: "POST",
    body: {
      name: "Test Photographer",
      mobile: "9876543210",
      dob: "1990-01-15",
      email: "photographer@example.test",
      address: "Hyderabad",
    },
    status: 201,
  });
  assert.equal(staff.dob, "1990-01-15");
  await request("/staff", {
    method: "POST",
    body: { name: "Missing profile" },
    status: 400,
  });
  await request(`/staff/${staff.id}`, {
    method: "PUT",
    body: { ...staff, mobile: "12345678901" },
    status: 400,
  });
  const updatedStaff = await request(`/staff/${staff.id}`, {
    method: "PUT",
    body: { ...staff, address: "Updated address" },
  });
  assert.equal(updatedStaff.address, "Updated address");
  const lookups = await request("/lookups");
  const booking = await request("/bookings", {
    method: "POST",
    body: {
      customer_id: customer.id,
      event_type_id: lookups.event_types[0].id,
      package_id: pkg.id,
      event_date: "2026-11-15",
      location: "Test Venue",
      agreed_amount: 10000,
      status: "confirmed",
      staff_ids: [staff.id],
    },
    status: 201,
  });
  assert.equal(booking.customer_id, customer.id);
  const bookingInformation = await request(`/bookings/${booking.id}`);
  assert.equal(bookingInformation.customer_id, customer.id);
  assert.equal(bookingInformation.customer_mobile, customer.mobile);
  assert.deepEqual(bookingInformation.staff_names, ["Test Photographer"]);
  await request("/bookings/2147483647", { status: 404 });
  await request("/bookings/invalid", { status: 400 });
  await request(`/bookings/${booking.id}`, { auth: "", status: 401 });
  await request(`/customers/${customer.id}`, { method: "DELETE", status: 409 });
  const payment = {
    booking_id: booking.id,
    date: "2026-11-13",
    amount: 3000,
    method: "UPI",
    idempotency_key: randomUUID(),
  };
  const receipt = await request("/payments", {
    method: "POST",
    body: payment,
    status: 201,
  });
  assert.equal(
    (await request("/payments", { method: "POST", body: payment, status: 201 }))
      .id,
    receipt.id,
  );
  await request("/payments", {
    method: "POST",
    body: { ...payment, amount: 3001 },
    status: 400,
  });
  await request("/payments", {
    method: "POST",
    body: { ...payment, idempotency_key: randomUUID(), amount: 7001 },
    status: 400,
  });
  // Two competing receipts cannot overdraw the remaining balance.
  const concurrent = await Promise.all(
    [1, 2].map(() =>
      fetch(base + "/payments", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          ...payment,
          amount: 4000,
          idempotency_key: randomUUID(),
        }),
      }),
    ),
  );
  assert.deepEqual(concurrent.map((r) => r.status).sort(), [201, 400]);
  let history = await request(`/customers/${customer.id}/history`);
  assert.equal(Number(history[0].paid), 7000);
  assert.equal(history[0].event_date, "2026-11-15");
  assert.equal(Number(history[0].outstanding), 3000);
  assert.deepEqual(history[0].staff_ids, [staff.id]);
  await request(`/bookings/${booking.id}`, {
    method: "PUT",
    body: {
      ...booking,
      agreed_amount: 100,
      status: "confirmed",
      staff_ids: [staff.id],
    },
    status: 400,
  });
  const album = await request("/albums", {
    method: "POST",
    body: {
      booking_id: booking.id,
      album_type: "Wedding Album",
      size: "12×18",
      pages: 30,
      printing_cost: 500,
      status: "Pending",
    },
    status: 201,
  });
  await request(`/albums/${album.id}`, {
    method: "PUT",
    body: { ...album, status: "Delivered" },
    status: 400,
  });
  await request(`/albums/${album.id}`, {
    method: "PUT",
    body: {
      ...album,
      status: "Delivered",
      actual_delivery: "2026-11-13",
      acknowledgement: "Received by customer",
    },
  });
  const expense = await request("/expenses", {
    method: "POST",
    body: {
      date: "2026-11-13",
      category: "Printing",
      description: "Album production",
      idempotency_key: randomUUID(),
      amount: 500,
      method: "Cash",
    },
    status: 201,
  });
  await request(`/expenses/${expense.id}`, {
    method: "PUT",
    body: { ...expense, date: "2026-11-13", amount: 600 },
  });
  // The dashboard and booking form must also work without these migration 009 objects.
  await database.query("ALTER FUNCTION business_today() RENAME TO hidden_business_today");
  await database.query("ALTER TABLE packages RENAME COLUMN active TO hidden_active");
  let dash;
  try {
    dash = await request("/dashboard");
    const featureSummary = await request("/feature-summary");
    assert.equal(featureSummary.total_equipment, 0);
    assert.deepEqual((await request("/equipment?status=Available")).data, []);
    assert.ok((await request("/lookups?compact=1")).packages.some((row) => row.id === pkg.id));
    const bookingBody = {
      customer_id: customer.id,
      event_type_id: lookups.event_types[0].id,
      package_id: pkg.id,
      event_date: "2026-11-15",
      location: "Compatibility fixture",
      agreed_amount: 1000,
      status: "confirmed",
    };
    const fixture = await request("/bookings", { method: "POST", body: bookingBody, status: 201 });
    const cancelled = await request(`/bookings/${fixture.id}`, {
      method: "PUT",
      body: { ...bookingBody, status: "cancelled" },
    });
    assert.equal(cancelled.status, "cancelled");
  } finally {
    await database.query("ALTER TABLE packages RENAME COLUMN hidden_active TO active");
    await database.query("ALTER FUNCTION hidden_business_today() RENAME TO business_today");
  }
  assert.equal(dash.recent.find((row) => row.id === booking.id)?.mobile, customer.mobile);
  assert.equal(Number(dash.metrics.received), 7000);
  assert.equal(Number(dash.metrics.expenses), 600);
  assert.equal(Number(dash.metrics.pending), 3000);
  assert.equal(Number(dash.metrics.pending_albums), 0);
  for (const type of [
    "summary",
    "daily",
    "monthly",
    "yearly",
    "receipts",
    "bookings",
    "outstanding",
    "expenses",
    "categories",
    "albums",
    "customers",
  ])
    assert.ok(
      (await request(`/reports?type=${type}&from=2026-01-01&to=2026-12-31`))
        .data.length,
      `Report ${type}`,
    );
  await request("/settings", {
    method: "PUT",
    body: {
      name: "Test Studio",
      phone: "9876543210",
      email: "studio@example.test",
      address: "Test address",
    },
  });
  const account = await request("/users", {
    method: "POST",
    body: {
      name: "Staff Account",
      email: "staff@example.test",
      role: "staff",
    },
    status: 201,
  });
  assert.ok(account.temporary_password.length >= 12);
  const temporaryLogin = await request("/auth/login", {
    method: "POST",
    body: { email: account.email, password: account.temporary_password },
  });
  const temporaryToken = temporaryLogin.token;
  assert.equal(temporaryLogin.user.must_change_password, true);
  await request("/customers", { auth: temporaryToken, status: 403 });
  await request("/auth/me", { auth: temporaryToken });
  await request("/auth/change-password", {
    method: "POST",
    auth: temporaryToken,
    body: { current_password: "wrong", new_password: password },
    status: 400,
  });
  await request("/auth/change-password", {
    method: "POST",
    auth: temporaryToken,
    body: {
      current_password: account.temporary_password,
      new_password: account.temporary_password,
    },
    status: 400,
  });
  await request("/auth/change-password", {
    method: "POST",
    auth: temporaryToken,
    body: {
      current_password: account.temporary_password,
      new_password: "short",
    },
    status: 400,
  });
  await request("/auth/change-password", {
    method: "POST",
    auth: temporaryToken,
    body: {
      current_password: account.temporary_password,
      new_password: password,
    },
  });
  await request("/customers", { auth: temporaryToken, status: 401 });
  await request("/auth/login", {
    method: "POST",
    body: { email: account.email, password: account.temporary_password },
    status: 401,
  });
  let staffToken = (
    await request("/auth/login", {
      method: "POST",
      body: { email: "staff@example.test", password },
    })
  ).token;
  await request("/customers", { auth: staffToken });
  const staffDashboard = await request("/dashboard", { auth: staffToken });
  const calendarRange = "/calendar?start=2026-11-13&end=2026-11-16";
  await request(calendarRange, { auth: null, status: 401 });
  await request("/calendar?start=2026-02-30&end=2026-03-05", { status: 400 });
  await request("/calendar?start=2026-01-01&end=2026-12-01", { status: 400 });
  const staffCalendar = (await request(calendarRange, { auth: staffToken })).data;
  const compressedCalendar = await fetch(base + calendarRange, {
    headers: { Authorization: `Bearer ${staffToken}`, "Accept-Encoding": "gzip, identity;q=0" },
  });
  assert.equal(compressedCalendar.status, 200);
  assert.equal(compressedCalendar.headers.get("content-encoding"), "gzip");
  assert.match(compressedCalendar.headers.get("vary"), /Accept-Encoding/i);
  assert.deepEqual((await compressedCalendar.json()).data, staffCalendar);
  const unsupportedEncoding = await fetch(base + calendarRange, {
    headers: { Authorization: `Bearer ${staffToken}`, "Accept-Encoding": "br, identity;q=0" },
  });
  assert.equal(unsupportedEncoding.status, 406);
  assert.ok(staffCalendar.some((entry) => entry.id === `booking-${booking.id}` && entry.start === "2026-11-15"));
  assert.ok(staffCalendar.some((entry) => entry.category === "staff" && entry.title === "Test Photographer"));
  assert.ok(staffCalendar.some((entry) => entry.id === `album-${album.id}` && entry.start === "2026-11-13"));
  const beforeBooking = await request("/calendar?start=2026-11-13&end=2026-11-15");
  assert.ok(!beforeBooking.data.some((entry) => entry.id === `booking-${booking.id}`));
  const recentBooking = staffDashboard.recent.find((row) => row.id === booking.id);
  assert.equal(recentBooking?.mobile, customer.mobile);
  assert.equal(Object.hasOwn(recentBooking, "agreed_amount"), false);
  await request("/albums", { auth: staffToken });
  for (const path of ["/payments", "/expenses", "/reports", "/users"])
    await request(path, { auth: staffToken, status: 403 });
  await request("/settings", {
    auth: staffToken,
    method: "PUT",
    body: {},
    status: 403,
  });
  await request(`/users/${account.id}/reset-password`, {
    method: "POST",
    body: { current_password: "wrong" },
    status: 400,
  });
  await request(`/users/${account.id}/reset-password`, {
    method: "POST",
    body: { current_password: password },
    auth: staffToken,
    status: 403,
  });
  const reset = await request(`/users/${account.id}/reset-password`, {
    method: "POST",
    body: { current_password: password },
  });
  assert.ok(reset.temporary_password.length >= 12);
  assert.equal(reset.must_change_password, true);
  await request("/customers", { auth: staffToken, status: 401 });
  await request("/auth/login", {
    method: "POST",
    body: { email: account.email, password },
    status: 401,
  });
  const resetLogin = await request("/auth/login", {
    method: "POST",
    body: { email: account.email, password: reset.temporary_password },
  });
  await request("/customers", { auth: resetLogin.token, status: 403 });
  await request("/auth/change-password", {
    method: "POST",
    auth: resetLogin.token,
    body: {
      current_password: reset.temporary_password,
      new_password: password,
    },
  });
  staffToken = (
    await request("/auth/login", {
      method: "POST",
      body: { email: account.email, password },
    })
  ).token;
  const postingDate = businessDate();
  const reportPath = `/reports?type=receipts&from=${postingDate}&to=${postingDate}`;
  const draft = {
    customer_id: customer.id,
    event_type_id: lookups.event_types[0].id,
    event_date: "2026-12-29",
    location: "Advance workflow",
    total_amount: 1000,
    booking_discount_type: "PERCENTAGE",
    booking_discount_value: 10,
    status: "confirmed",
    staff_ids: [staff.id],
    advance_payment: {
      amount: 400, method: "UPI", date: postingDate, reference: "VERIFY-ADV",
      remarks: "Booking advance", idempotency_key: randomUUID(),
    },
  };
  const submitAdvance = (body, status = 201, auth = token) =>
    request("/bookings", { method: "POST", body, status, auth });
  const counts = async () => (await database.query(
    "SELECT (SELECT count(*) FROM bookings) AS bookings,(SELECT count(*) FROM payments) AS payments,(SELECT count(*) FROM audit_logs) AS audits",
  )).rows[0];
  const beforeAdvance = await counts();
  const receivedBeforeAdvance = Number((await request("/dashboard")).metrics.received);
  await submitAdvance(draft, 403, staffToken);
  await submitAdvance({ ...draft, advance_payment: { ...draft.advance_payment, amount: 900.01 } }, 400);
  await submitAdvance({ ...draft, advance_payment: { ...draft.advance_payment, method: "Unsupported mode" } }, 400);
  assert.deepEqual(await counts(), beforeAdvance);
  await database.query("ALTER TABLE payments ADD CONSTRAINT test_fail_receipt CHECK(receipt_snapshot IS NULL) NOT VALID");
  try {
    await submitAdvance(draft, 400);
    assert.deepEqual(await counts(), beforeAdvance);
  } finally {
    await database.query("ALTER TABLE payments DROP CONSTRAINT test_fail_receipt");
  }
  const [withAdvance, retry] = await Promise.all([submitAdvance(draft), submitAdvance(draft)]);
  assert.equal(withAdvance.id, retry.id);
  assert.deepEqual(withAdvance.advance_payment, retry.advance_payment);
  assert.match(withAdvance.advance_payment.receipt_number, /^REC-/);
  assert.equal(withAdvance.discount_amount, "100.00");
  assert.equal(withAdvance.agreed_amount, "900.00");
  assert.equal(withAdvance.paid, "400.00");
  assert.equal(withAdvance.outstanding, "500.00");
  assert.equal(withAdvance.payment_status, "Partially Paid");
  assert.deepEqual(withAdvance.staff_ids, [staff.id]);
  const afterAdvance = await counts();
  assert.equal(Number(afterAdvance.bookings), Number(beforeAdvance.bookings) + 1);
  assert.equal(Number(afterAdvance.payments), Number(beforeAdvance.payments) + 1);
  await submitAdvance({ ...draft, location: "Changed details" }, 409);
  assert.deepEqual(await counts(), afterAdvance);
  const paymentId = withAdvance.advance_payment.id;
  const advanceReceipt = await request(`/payments/${paymentId}/receipt`);
  assert.equal(advanceReceipt.current_payment, "400.00");
  assert.equal(advanceReceipt.balance_due, "500.00");
  assert.equal(advanceReceipt.payment_type, "Advance");
  assert.equal(advanceReceipt.reference, "VERIFY-ADV");
  assert.equal(advanceReceipt.remarks, "Booking advance");
  assert.equal(Number((await request("/dashboard")).metrics.received), receivedBeforeAdvance + 400);
  assert.ok((await request(reportPath)).data.some((row) => row.payment_id === paymentId && Number(row.amount) === 400));
  assert.equal((await request(`/customers/${customer.id}/history`)).find((row) => row.id === withAdvance.id).paid, "400.00");
  await request(`/payments/${paymentId}/reversals`, {
    method: "POST", status: 201,
    body: { date: postingDate, amount: 400, reason: "Verification refund", idempotency_key: randomUUID() },
  });
  assert.equal((await request(`/bookings/${withAdvance.id}`)).payment_status, "Unpaid");
  assert.equal((await request(`/payments/${paymentId}/receipt`)).current_payment, "400.00");
  const settled = await submitAdvance({
    ...draft, advance_payment: { ...draft.advance_payment, amount: 900, idempotency_key: randomUUID() },
  });
  assert.equal(settled.payment_status, "Fully Paid");
  assert.equal(settled.outstanding, "0.00");
  const unpaid = await submitAdvance({ ...draft, advance_payment: undefined }, 201, staffToken);
  assert.equal((await request(`/bookings/${unpaid.id}`)).payment_status, "Unpaid");
  await request("/users/" + account.id, {
    method: "PATCH",
    body: { active: false },
  });
  await request("/customers", { auth: staffToken, status: 401 });
  await request(`/expenses/${expense.id}`, { method: "DELETE" });
  assert.equal(Number((await request("/dashboard")).metrics.expenses), 0);
  console.log(
    "PASS: root/health/404 routes, database failure sanitization, allowed/blocked CORS preflight, setup/login, roles, customers, bookings, payments/concurrency, albums, expenses, reports, settings and user revocation.",
  );
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (pool) await pool.end();
  // The generated schema is verified above and contains only this run's fixtures.
  await database.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await database.end();
}
