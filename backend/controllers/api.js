import { businessDate, isCalendarDate } from "../../shared/business-date.mjs";
import { once } from "node:events";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { calendarEvents } from "../services/calendar.js";
import { csvCell } from "../../shared/csv.mjs";
import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { rateLimit } from "express-rate-limit";
import { timingSafeEqual, randomBytes } from "node:crypto";
import { pool, transaction } from "../database/pool.js";
import { config } from "../config/env.js";
import { auth, admin } from "../middleware/auth.js";
import { parse, parseAdvancePayment, passwordInput } from "../services/validation.js";
import { setUserStatus } from "../services/user-status.js";
import { databaseReady } from "../services/readiness.js";
import { cancelBooking, createBookingWithAdvance, definitions, writeRecord, fail, packageIsActive } from "../services/records.js";
import { studioSettings, saveStudioSettings } from "../services/branding.js";
import { masterOptions } from "../services/master-values.js";
import {
  reversePayment,
  reversalHistory,
} from "../services/payment-reversals.js";
export const api = Router();
const gzipCalendar = promisify(gzip);
api.use("/auth", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
const makeLimiter = (limit, extra = {}) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (req, res, next, options) => {
      const minutes = Math.max(
        1,
        Math.ceil(
          (req.rateLimit?.resetTime
            ? req.rateLimit.resetTime.getTime() - Date.now()
            : options.windowMs) / 60000,
        ),
      );
      res.status(429).json({
        error: `Too many attempts. Please wait about ${minutes} minute${minutes === 1 ? "" : "s"} and try again.`,
      });
    },
    ...extra,
  });
// Separate counters so failed logins cannot block password changes or setup.
const limited = makeLimiter(30);
// Valid bcrypt hash so unknown emails cost the same as known ones.
const DUMMY_HASH = bcrypt.hashSync("unused-dummy-password", 12);
const loginLimited = makeLimiter(30);
const passwordLimited = makeLimiter(30);
const statusLimited = makeLimiter(120);
// Per-account limit for failed logins, in addition to the per-IP limit above.
const loginAccountLimited = makeLimiter(10, {
  keyGenerator: (req) =>
    "login:" + String(req.body?.email || "").toLowerCase().trim().slice(0, 254),
  skipSuccessfulRequests: true,
  validate: { keyGeneratorIpFallback: false },
});
api.get("/health", async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    if (!(await databaseReady())) throw new Error("Schema not ready");
    res.json({ status: "OK", service: "Studio Management API" });
  } catch {
    res.status(503).json({
      status: "ERROR",
      service: "Studio Management API",
      error: "Database unavailable",
    });
  }
});
api.get("/auth/status", statusLimited, async (req, res) => {
  const { rows } = await pool.query(
    "SELECT EXISTS(SELECT 1 FROM users) AS initialized",
  );
  res.json(rows[0]);
});
api.post("/auth/setup", limited, async (req, res) => {
  const supplied = Buffer.from(String(req.body.setup_token || ""));
  const expected = Buffer.from(process.env.SETUP_TOKEN || "");
  if (
    expected.length < 24 ||
    supplied.length !== expected.length ||
    !timingSafeEqual(supplied, expected)
  )
    throw fail("Invalid setup token", 403);
  const data = parse("users", { ...req.body, role: "admin" });
  const hash = await bcrypt.hash(data.password, 12);
  await transaction(async (c) => {
    await c.query("LOCK TABLE users IN EXCLUSIVE MODE");
    if ((await c.query("SELECT id FROM users LIMIT 1")).rowCount)
      throw fail("Setup already completed", 409);
    await c.query(
      "INSERT INTO users(name,email,password_hash,role_id) SELECT $1,$2,$3,id FROM roles WHERE name='admin'",
      [data.name, data.email, hash],
    );
  });
  res.status(201).json({ message: "Administrator created. Please sign in." });
});
api.post("/auth/login", loginLimited, loginAccountLimited, async (req, res) => {
  if (Buffer.byteLength(String(req.body.password || ""), "utf8") > 72)
    throw fail("Password must be at most 72 UTF-8 bytes");
  const { rows } = await pool.query(
    "SELECT u.*,r.name AS role FROM users u JOIN roles r ON r.id=u.role_id WHERE lower(email)=$1 AND active=true",
    [
      String(req.body.email || "")
        .toLowerCase()
        .trim(),
    ],
  );
  const user = rows[0];
  const valid = await bcrypt.compare(
    String(req.body.password || ""),
    user?.password_hash ||
      DUMMY_HASH,
  );
  if (!user || !valid) throw fail("Incorrect email or password", 401);
  res.json({
    token: jwt.sign(
      { sub: String(user.id), pv: user.password_version },
      config.secret,
      {
        expiresIn: "8h",
      },
    ),
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      must_change_password: user.must_change_password,
    },
  });
});
api.use(auth);
api.get("/calendar", async (req, res) => {
  const { start, end } = req.query;
  const encoding = req.acceptsEncodings("gzip", "identity");
  if (!encoding) throw fail("No supported response encoding", 406);
  const data = await calendarEvents(start, end, req.user.role);
  const body = JSON.stringify({ data });
  res.vary("Accept-Encoding").set("Cache-Control", "no-store").type("json");
  if (encoding === "gzip" && (Buffer.byteLength(body) >= 16_384 || !req.acceptsEncodings("identity"))) {
    const compressed = await gzipCalendar(body, { level: 1 });
    return res.set("Content-Encoding", "gzip").send(compressed);
  }
  res.send(body);
});
api.get("/bookings/search", async (req, res) => {
  const q = req.query.q ?? "";
  const id = req.query.id;
  if (typeof q !== "string" || q.length > 150) throw fail("Invalid search");
  if (id != null && (typeof id !== "string" || !/^[1-9][0-9]{0,9}$/.test(id) || Number(id) > 2147483647))
    throw fail("Invalid booking ID");
  const { rows } = await pool.query(
    `SELECT b.id AS customer_id,c.name || ' ? ' || e.name || ' ? #' || b.id AS customer_name
     FROM bookings b JOIN customers c ON c.id=b.customer_id JOIN event_types e ON e.id=b.event_type_id
     WHERE ${id != null ? "b.id=$1" : "strpos(lower(concat_ws(' ', b.id, 'BK-' || extract(year from b.created_at AT TIME ZONE 'Asia/Kolkata')::int || '-' || lpad(b.id::text,greatest(3,length(b.id::text)),'0'), c.name,c.customer_code,c.mobile,e.name)),lower($1))>0"}
     ORDER BY b.id DESC LIMIT 10`,
    [id ?? q.trim()],
  );
  res.set("Cache-Control", "no-store").json({ data: rows });
});
api.post("/bookings/:id/cancel", async (req, res) => {
  const id = Number(req.params.id);
  if (!/^[1-9][0-9]{0,9}$/.test(req.params.id) || id > 2147483647)
    throw fail("Invalid booking ID");
  res.json(await cancelBooking(id, req.user));
});
api.get("/bookings/:id", async (req, res) => {
  if (
    !/^[1-9][0-9]{0,9}$/.test(req.params.id) ||
    Number(req.params.id) > 2147483647
  )
    throw fail("Invalid booking ID");
  const def = definitions.bookings;
  const { rows } = await pool.query(
    `SELECT ${def.select},c.mobile AS customer_mobile,c.email AS customer_email,EXISTS(SELECT 1 FROM invoices i WHERE i.booking_id=t.id AND i.status='Issued') AS has_active_invoice,ARRAY(SELECT s.name FROM booking_staff bs JOIN staff s ON s.id=bs.staff_id WHERE bs.booking_id=t.id ORDER BY s.name,s.id) AS staff_names FROM bookings t ${def.join} ${def.selectJoin} WHERE t.id=$1`,
    [req.params.id],
  );
  if (!rows[0]) throw fail("Booking not found", 404);
  res.set("Cache-Control", "no-store").json(rows[0]);
});
api.get("/customers/search", async (req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  if (
    q.length > 150 ||
    (req.query.q != null && typeof req.query.q !== "string")
  )
    throw fail("Search must be at most 150 characters");
  const selected = req.query.id;
  if (selected != null && !/^[1-9][0-9]{0,9}$/.test(String(selected)))
    throw fail("Invalid customer ID");
  if (selected != null && Number(selected) > 2147483647)
    throw fail("Invalid customer ID");
  const { rows } = await pool.query(
    `SELECT id AS customer_id,name AS customer_name,mobile AS mobile_number FROM customers WHERE ${selected != null ? "id=$1" : "(strpos(lower(name),lower($1))>0 OR strpos(mobile,$1)>0 OR strpos(lower(customer_code),lower($1))>0)"} ORDER BY lower(name),id LIMIT 10`,
    [selected ?? q],
  );
  res.set("Cache-Control", "no-store").json({ data: rows });
});
api.post("/customers/duplicates", async (req, res) => {
  const { name, mobile, alternate_mobile, email } = parse("customers", req.body);
  const excluded = req.body.exclude_id ?? null;
  if (excluded != null && (!Number.isInteger(excluded) || excluded < 1 || excluded > 2147483647))
    throw fail("Invalid customer ID");
  const { rows } = await pool.query(
    `SELECT id,customer_code,name,mobile FROM customers
     WHERE id IS DISTINCT FROM $5::int AND (
       lower(btrim(regexp_replace(name,'[[:space:]]+',' ','g')))=lower(btrim(regexp_replace($1,'[[:space:]]+',' ','g')))
       OR EXISTS (
         SELECT 1 FROM unnest(ARRAY[$2::text,$3::text]) candidate
         WHERE nullif(regexp_replace(candidate,'[^0-9]','','g'),'') IN
           (regexp_replace(mobile,'[^0-9]','','g'),regexp_replace(alternate_mobile,'[^0-9]','','g'))
       ) OR (nullif(trim($4::text),'') IS NOT NULL AND lower(trim(email))=lower(trim($4)))
     ) ORDER BY name,id LIMIT 10`,
    [name, mobile, alternate_mobile, email, excluded],
  );
  res.set("Cache-Control","no-store").json({ data: rows });
});
api.get("/auth/me", (req, res) => res.json(req.user));
api.get("/payments/:id/reversals", admin, async (req, res) =>
  res.json({ data: await reversalHistory(req.params.id) }),
);
api.post("/payments/:id/reversals", admin, async (req, res) =>
  res.status(201).json(await reversePayment(req.params.id, req.body, req.user)),
);
api.post("/auth/change-password", passwordLimited, async (req, res) => {
  const data = parse("changePassword", req.body);
  await transaction(async (c) => {
    const { rows } = await c.query(
      "SELECT password_hash,password_version FROM users WHERE id=$1 AND active=true FOR UPDATE",
      [req.user.id],
    );
    const current = rows[0];
    if (!current || current.password_version !== req.user.password_version)
      throw fail("Session expired; please sign in again", 401);
    if (!(await bcrypt.compare(data.current_password, current.password_hash)))
      throw fail("Current password is incorrect", 400);
    if (await bcrypt.compare(data.new_password, current.password_hash))
      throw fail("Choose a different password from your temporary password");
    const hash = await bcrypt.hash(data.new_password, 12);
    await c.query(
      "UPDATE users SET password_hash=$1,must_change_password=false,password_version=password_version+1 WHERE id=$2",
      [hash, req.user.id],
    );
    await c.query(
      "INSERT INTO audit_logs(user_id,action,entity,entity_id) VALUES($1,'change_password','users',$1)",
      [req.user.id],
    );
  });
  res.json({ message: "Password changed. Sign in with your new password." });
});
api.get("/lookups", async (req, res) => {
  const result = {};
  for (const [key, sql] of Object.entries({
    customers: "SELECT id,name FROM customers ORDER BY name",
    bookings:
      "SELECT b.id,c.name || ' · ' || e.name || ' · #' || b.id AS name FROM bookings b JOIN customers c ON c.id=b.customer_id JOIN event_types e ON e.id=b.event_type_id ORDER BY b.id DESC",
    event_types:
      "SELECT v.legacy_event_type_id AS id,v.value_name AS name FROM master_entity_value v JOIN master_entity e USING(entity_id) WHERE e.entity_code='EVENT_TYPE' AND e.is_active AND v.is_active ORDER BY v.display_order,v.entity_value_id",
    packages: `SELECT p.* FROM packages p WHERE ${packageIsActive} ORDER BY name`,
    staff:
      "SELECT id,user_id,name,mobile,active FROM staff WHERE active=true ORDER BY name",
  }))
    if (req.query.compact !== "1" || !["customers", "bookings"].includes(key))
      result[key] = (await pool.query(sql)).rows;
  if (req.user.role !== "admin")
    result.staff = result.staff.map(({ mobile, ...row }) => row);
  result.master_values = await masterOptions();
  res.json(result);
});
api.get("/dashboard", async (req, res) => {
  const today = businessDate();
  const metrics = (
    await pool.query(
      `WITH cash AS MATERIALIZED (
        SELECT (SELECT COALESCE(sum(amount),0) FROM payment_ledger) AS received,
               (SELECT COALESCE(sum(amount),0) FROM expenses) AS expenses
      )
      SELECT (SELECT count(*) FROM customers) AS customers,
             (SELECT count(*) FROM bookings) AS bookings,received,
             (SELECT COALESCE(sum(agreed_amount),0) FROM bookings WHERE status<>'cancelled')-received AS pending,
             expenses,received-expenses AS cash_balance,
             (SELECT count(*) FROM albums WHERE status<>'Delivered') AS pending_albums
      FROM cash`,
    )
  ).rows[0];
  const months = (
    await pool.query(
      `SELECT to_char(m,'Mon') AS month,
         COALESCE((SELECT sum(amount) FROM payment_ledger WHERE date>=m AND date<m+interval '1 month'),0) AS revenue,
         COALESCE((SELECT sum(amount) FROM expenses WHERE date>=m AND date<m+interval '1 month'),0) AS expenses
       FROM generate_series(
         date_trunc('month',$1::date::timestamp)-interval '5 months',
         date_trunc('month',$1::date::timestamp), interval '1 month'
       ) m ORDER BY m`,
      [today],
    )
  ).rows;
  const bookings = (
    await pool.query(
      "SELECT b.id,c.name AS customer_name,e.name AS event_type,b.event_date,b.location,b.status FROM bookings b JOIN customers c ON c.id=b.customer_id JOIN event_types e ON e.id=b.event_type_id WHERE event_date>=$1::date AND status IN ('confirmed','in progress') ORDER BY event_date LIMIT 6",
      [today],
    )
  ).rows;
  const recent = (
    await pool.query(
      "SELECT b.id,c.name AS customer_name,c.mobile,b.event_date,b.agreed_amount,b.status FROM bookings b JOIN customers c ON c.id=b.customer_id ORDER BY b.id DESC LIMIT 5",
    )
  ).rows;
  const albums = (
    await pool.query(
      "SELECT status,count(*)::int AS count FROM albums GROUP BY status",
    )
  ).rows;
  if (req.user.role !== "admin") {
    const { customers, bookings: bookingCount, pending_albums } = metrics;
    return res.json({
      metrics: { customers, bookings: bookingCount, pending_albums },
      months: [],
      bookings,
      recent: recent.map(({ agreed_amount, ...row }) => row),
      albums,
    });
  }
  res.json({ metrics, months, bookings, recent, albums });
});
api.get("/customers/:id/history", async (req, res) => {
  if (
    !/^[1-9][0-9]{0,9}$/.test(req.params.id) ||
    Number(req.params.id) > 2147483647
  )
    throw fail("Invalid customer ID");
  const { rows } = await pool.query(
    `SELECT ${definitions.bookings.select} FROM bookings t ${definitions.bookings.join} ${definitions.bookings.selectJoin} WHERE t.customer_id=$1 ORDER BY t.event_date DESC`,
    [req.params.id],
  );
  res.json(rows);
});
api.get("/settings", async (req, res) => res.json(await studioSettings()));
api.put("/settings", admin, async (req, res) => {
  const v = parse("settings", req.body);
  await saveStudioSettings(v, req.user);
  res.json(await studioSettings());
});
api.get("/users", admin, async (req, res) =>
  res.json({
    data: (
      await pool.query(
        "SELECT u.id,u.name,u.email,u.active,r.name AS role FROM users u JOIN roles r ON r.id=u.role_id ORDER BY u.id",
      )
    ).rows,
  }),
);
api.post("/users", admin, async (req, res) => {
  const temporaryPassword =
    req.body.password || randomBytes(18).toString("base64url");
  const v = parse("users", { ...req.body, password: temporaryPassword });
  const hash = await bcrypt.hash(v.password, 12);
  res
    .set("Cache-Control", "no-store")
    .status(201)
    .json({
      ...(await transaction(async (c) => {
        const row = (
          await c.query(
            "INSERT INTO users(name,email,password_hash,role_id,must_change_password) SELECT $1,$2,$3,id,true FROM roles WHERE name=$4 RETURNING id,name,email,must_change_password",
            [v.name, v.email, hash, v.role],
          )
        ).rows[0];
        await c.query(
          "INSERT INTO audit_logs(user_id,action,entity,entity_id,details) VALUES($1,'create_user','users',$2,$3)",
          [req.user.id, row.id, { role: v.role }],
        );
        return row;
      })),
      temporary_password: temporaryPassword,
    });
});
api.patch("/users/:id", admin, async (req, res) => {
  res.json(
    await setUserStatus(Number(req.params.id), req.body.active, req.user),
  );
});
api.post("/users/:id/reset-password", admin, limited, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw fail("Invalid user ID");
  if (id === req.user.id)
    throw fail("Use your current password to change your own password instead");
  const input = parse("resetPassword", req.body);
  const temporaryPassword = randomBytes(18).toString("base64url");
  passwordInput.parse(temporaryPassword);
  const hash = await bcrypt.hash(temporaryPassword, 12);
  const user = await transaction(async (c) => {
    const rows = (
      await c.query(
        "SELECT id,name,email,password_hash,password_version,active FROM users WHERE id=ANY($1::int[]) ORDER BY id FOR UPDATE",
        [[req.user.id, id]],
      )
    ).rows;
    const actor = rows.find((row) => row.id === req.user.id),
      target = rows.find((row) => row.id === id);
    if (!actor?.active || actor.password_version !== req.user.password_version)
      throw fail("Session expired; please sign in again", 401);
    if (!(await bcrypt.compare(input.current_password, actor.password_hash)))
      throw fail("Your current password is incorrect");
    if (!target) throw fail("User not found", 404);
    if (!target.active)
      throw fail("Enable this account before resetting its password");
    await c.query(
      "UPDATE users SET password_hash=$1,must_change_password=true,password_version=password_version+1 WHERE id=$2",
      [hash, id],
    );
    await c.query(
      "INSERT INTO audit_logs(user_id,action,entity,entity_id) VALUES($1,'reset_password','users',$2)",
      [req.user.id, id],
    );
    return { id: target.id, name: target.name, email: target.email };
  });
  res.set("Cache-Control", "no-store").json({
    ...user,
    temporary_password: temporaryPassword,
    must_change_password: true,
    reset: true,
  });
});
api.get("/reports", admin, async (req, res) => {
  const from = String(req.query.from || "2000-01-01"),
    to = String(req.query.to || "2100-12-31");
  if (
    !isCalendarDate(from) || !isCalendarDate(to) ||
    from > to
  )
    throw fail("Select a valid date range");
  const sql = {
    receipts:
      "SELECT p.id,p.payment_id,p.entry_type,p.date,c.name AS customer,p.booking_id,p.amount,p.method FROM payment_ledger p JOIN bookings b ON b.id=p.booking_id JOIN customers c ON c.id=b.customer_id WHERE p.date BETWEEN $1 AND $2",
    bookings:
      "SELECT b.id,b.event_date,c.name AS customer,b.location,b.status,b.agreed_amount FROM bookings b JOIN customers c ON c.id=b.customer_id WHERE event_date BETWEEN $1 AND $2",
    outstanding:
      "SELECT b.id,c.name AS customer,b.event_date,b.agreed_amount,COALESCE(sum(p.amount),0) AS received,b.agreed_amount-COALESCE(sum(p.amount),0) AS outstanding FROM bookings b JOIN customers c ON c.id=b.customer_id LEFT JOIN payment_ledger p ON p.booking_id=b.id WHERE b.status<>'cancelled' AND b.event_date BETWEEN $1 AND $2 GROUP BY b.id,c.name HAVING b.agreed_amount>COALESCE(sum(p.amount),0)",
    expenses:
      "SELECT id,date,category,description,amount,method FROM expenses WHERE date BETWEEN $1 AND $2",
    albums:
      "SELECT a.id,c.name AS customer,a.status,a.expected_delivery,a.actual_delivery FROM albums a JOIN bookings b ON b.id=a.booking_id JOIN customers c ON c.id=b.customer_id WHERE COALESCE(a.actual_delivery,a.expected_delivery) BETWEEN $1 AND $2",
    customers:
      "SELECT c.customer_code,c.name,c.mobile,count(b.id)::int AS bookings,COALESCE(sum(b.agreed_amount),0) AS booked_amount FROM customers c LEFT JOIN bookings b ON b.customer_id=c.id AND b.event_date BETWEEN $1 AND $2 GROUP BY c.id",
    summary:
      "WITH cash AS MATERIALIZED (SELECT (SELECT COALESCE(sum(amount),0) FROM payment_ledger WHERE date BETWEEN $1 AND $2) AS receipts,(SELECT COALESCE(sum(amount),0) FROM expenses WHERE date BETWEEN $1 AND $2) AS expenses) SELECT item.category,item.amount FROM cash CROSS JOIN LATERAL (VALUES ('Receipts',receipts),('Expenses paid',expenses),('Net cash balance',receipts-expenses)) item(category,amount)",
    categories:
      "SELECT category,sum(amount) AS amount FROM expenses WHERE date BETWEEN $1 AND $2 GROUP BY category ORDER BY category",
    monthly:
      "SELECT to_char(date,'YYYY-MM') AS month,sum(amount) AS receipts FROM payment_ledger WHERE date BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 1",
    daily:
      "SELECT date,sum(amount) AS receipts FROM payment_ledger WHERE date BETWEEN $1 AND $2 GROUP BY date ORDER BY date",
    yearly:
      "SELECT to_char(date,'YYYY') AS year,sum(amount) AS receipts FROM payment_ledger WHERE date BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 1",
  };
  const kind = String(req.query.type || "summary");
  if (!Object.hasOwn(sql, kind)) throw fail("Unknown report");
  const columns = {
    receipts: ["date", "entry_type", "id", "customer", "amount"],
    bookings: ["event_date", "id", "customer", "agreed_amount"],
    outstanding: ["event_date", "id", "customer", "outstanding"],
    expenses: ["date", "id", "category", "amount"],
    albums: ["id", "customer", "actual_delivery", "expected_delivery"],
    customers: ["name", "customer_code", "bookings", "booked_amount"],
  }[kind];
  const defaultOrder = {
    receipts: "date DESC, entry_type, id", bookings: "event_date, id",
    outstanding: "event_date, id", expenses: "date DESC, id",
    albums: "id", customers: "name, customer_code",
  }[kind];
  const sort = req.query.sort;
  const direction = req.query.direction === "desc" ? "DESC" : "ASC";
  if (sort != null && !columns?.includes(sort)) throw fail("Unsupported sort column");
  const order = sort ? sort + " " + direction + ", " + defaultOrder : defaultOrder;
  const orderBy = order ? " ORDER BY " + order : "";
  const query = columns ? "SELECT * FROM (" + sql[kind] + ") report" + orderBy : sql[kind];
  if (req.query.format === "csv") {
    const controller = new AbortController();
    const abort = () => controller.abort();
    res.once("close", abort);
    try {
      await transaction(async (c) => {
        await c.query("SET TRANSACTION READ ONLY");
        await c.query("DECLARE studio_report NO SCROLL CURSOR FOR " + query, [from, to]);
        res.type("text/csv").attachment("studio-" + kind + "-" + from + "-" + to + ".csv");
        const first = await c.query("FETCH 250 FROM studio_report");
        const keys = first.fields.map(({ name }) => name);
        async function write(text) {
          if (controller.signal.aborted) return;
          if (!res.write(text)) await once(res, "drain", { signal: controller.signal });
        }
        await write("\uFEFF" + keys.map(csvCell).join(",") + "\r\n");
        for (let batch = first; batch.rowCount && !controller.signal.aborted;) {
          await write(batch.rows.map((row) => keys.map((key) => csvCell(row[key])).join(",")).join("\r\n") + "\r\n");
          if (batch.rowCount < 250 || controller.signal.aborted) break;
          batch = await c.query("FETCH 250 FROM studio_report");
        }
      });
      if (!controller.signal.aborted) res.end();
    } catch (error) {
      if (!controller.signal.aborted) {
        if (res.headersSent) res.destroy(error);
        else throw error;
      }
    } finally {
      res.off("close", abort);
    }
    return;
  }
  if (!columns || req.query.page == null) {
    const { rows } = await pool.query(query, [from, to]);
    return res.json({ data: rows });
  }
  const page = Math.min(1_000_000, Math.max(1, parseInt(req.query.page, 10) || 1));
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const amounts = {
    receipts: ["amount"], bookings: ["agreed_amount"], outstanding: ["agreed_amount","received","outstanding"],
    expenses: ["amount"], customers: ["booked_amount"], albums: [],
  }[kind];
  const result = await transaction(async (c) => {
    await c.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const windowTotals = amounts.map((key, index) => ",sum(" + key + ") OVER () AS __overall" + index).join("");
    const { rows } = await c.query(
      "SELECT report.*,count(*) OVER () AS __total" + windowTotals +
      " FROM (" + sql[kind] + ") report" + orderBy + " LIMIT $3 OFFSET $4",
      [from, to, limit, (page - 1) * limit],
    );
    if (rows.length) {
      const totals = Object.fromEntries(amounts.map((key, index) => [key, rows[0]["__overall" + index]]));
      const total = Number(rows[0].__total);
      const data = rows.map(({ __total, ...row }) => {
        amounts.forEach((_, index) => delete row["__overall" + index]);
        return row;
      });
      return { data, total, totals, page, limit };
    }
    const sums = amounts.map((key) => ",coalesce(sum(" + key + "),0) AS " + key).join("");
    const { rows: [{ total, ...totals }] } = await c.query(
      "SELECT count(*) AS total" + sums + " FROM (" + sql[kind] + ") report",
      [from, to],
    );
    return { data: [], total: Number(total), totals, page, limit };
  });
  res.json(result);
});
api.get("/staff/:id/upcoming", admin, async (req, res) => {
  const { rows } = await pool.query(
    "SELECT b.id,b.event_date FROM booking_staff bs JOIN bookings b ON b.id=bs.booking_id WHERE bs.staff_id=$1 AND b.event_date>=business_today() AND b.status IN ('confirmed','in progress') ORDER BY b.event_date,b.id",
    [req.params.id],
  );
  res.json({ data: rows });
});
for (const table of ["packages", "staff"]) {
  api.patch("/" + table + "/:id/status", admin, async (req, res) => {
    const { active } = req.body ?? {};
    if (typeof active !== "boolean") throw fail("Active status must be a boolean");
    const result = await transaction(async (c) => {
      const { rows } = await c.query("SELECT id,active FROM " + table + " WHERE id=$1 FOR UPDATE", [req.params.id]);
      if (!rows[0]) throw fail("Record not found", 404);
      if (rows[0].active !== active) {
        if (table === "staff" && !active && req.body.acknowledgeUpcoming !== true) {
          const upcoming = await c.query(
            "SELECT 1 FROM booking_staff bs JOIN bookings b ON b.id=bs.booking_id WHERE bs.staff_id=$1 AND b.event_date>=business_today() AND b.status IN ('confirmed','in progress') LIMIT 1",
            [req.params.id],
          );
          if (upcoming.rowCount) throw fail("Review the upcoming bookings before deactivating this staff member", 409);
        }
        await c.query("UPDATE " + table + " SET active=$1 WHERE id=$2", [active, req.params.id]);
        await c.query(
          "INSERT INTO audit_logs(user_id,action,entity,entity_id,details) VALUES($1,$2,$3,$4,$5)",
          [req.user.id, active ? "activate" : "deactivate", table, rows[0].id, { active }],
        );
      }
      return { id: rows[0].id, active };
    });
    res.json(result);
  });
}
for (const [kind, def] of Object.entries(definitions)) {
  const permission = (req, res, next) => {
    if (
      req.user.role === "staff" &&
      !["customers", "bookings", "albums"].includes(kind)
    )
      return res.status(403).json({ error: "Administrator access required" });
    next();
  };
  api.get("/" + kind, permission, async (req, res) => {
    const page = Math.max(1, parseInt(req.query.page) || 1),
      limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const params = [`%${String(req.query.search || "")}%`];
    let where = `WHERE (${def.search}) ILIKE $1`;
    if (req.query.status && ["bookings", "albums"].includes(kind)) {
      params.push(req.query.status);
      where += ` AND t.status=$${params.length}`;
    }
    if (["staff", "packages"].includes(kind) && ["active", "inactive"].includes(req.query.status)) {
      params.push(req.query.status === "active");
      where += " AND t.active=$" + params.length;
    }
    if (req.query.category && kind === "expenses") {
      params.push(req.query.category);
      where += ` AND t.category=$${params.length}`;
    }
    const dateField =
      kind === "bookings"
        ? "event_date"
        : ["payments", "expenses"].includes(kind)
          ? "date"
          : kind === "albums"
            ? "expected_delivery"
            : null;
    for (const [key, op] of [
      ["from", ">="],
      ["to", "<="],
    ])
      if (dateField && req.query[key]) {
        params.push(req.query[key]);
        where += ` AND t.${dateField}${op}$${params.length}`;
      }
    const base = `FROM ${def.table} t ${def.join || ""}`;
    const count = await pool.query(`SELECT count(*) ${base} ${where}`, params);
    const { rows } = await pool.query(
      `SELECT ${def.select} ${base} ${def.selectJoin || ""} ${where} ORDER BY t.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, (page - 1) * limit],
    );
    res.json({ data: rows, total: Number(count.rows[0].count), page, limit });
  });
  api.post("/" + kind, permission, async (req, res) => {
    const data = parse(kind, req.body);
    if (kind === "bookings" && req.body.advance_payment != null) {
      if (req.user.role !== "admin") throw fail("Administrator access required to collect payments", 403);
      const advance = parseAdvancePayment(req.body.advance_payment);
      return res.status(201).json(await createBookingWithAdvance(data, advance, req.user));
    }
    res.status(201).json(await writeRecord(kind, data, req.user));
  });
  if (kind !== "payments")
    api.put("/" + kind, permission, async (req, res) => {
      throw fail("Record ID required");
    });
  if (kind !== "payments")
    api.put("/" + kind + "/:id", permission, async (req, res) => {
      if (kind === "bookings" && req.body?.advance_payment != null)
        throw fail("Advance collection is only available when creating a booking");
      res.json(
        await writeRecord(kind, parse(kind, req.body), req.user, req.params.id),
      );
    });
  if (["customers", "expenses", "packages", "staff"].includes(kind))
    api.delete("/" + kind + "/:id", admin, async (req, res) => {
      await transaction(async (c) => {
        const result = await c.query(
          `DELETE FROM ${def.table} WHERE id=$1 RETURNING id`,
          [req.params.id],
        );
        if (!result.rowCount) throw fail("Record not found", 404);
        await c.query(
          "INSERT INTO audit_logs(user_id,action,entity,entity_id) VALUES($1,$2,$3,$4)",
          [req.user.id, "delete", kind, Number(req.params.id)],
        );
      });
      res.json({ message: "Deleted" });
    });
}
