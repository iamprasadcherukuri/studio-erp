import React, { useEffect, useState } from "react";
import { NavLink } from "react-router-dom";
import { ArrowUpRight, CalendarDays, ChevronRight, Images, Plus, Receipt, Users, Wallet } from "lucide-react";
import { businessDate as today, displayBusinessDate as date } from "../../../shared/business-date.mjs";
import { api, message } from "../services/api";
import { formatMoney as money, subtractMoney } from "../services/money";
import { FeatureSummary } from "../components/DocumentTools";

const RevenueChart = React.lazy(() => import("../components/RevenueChart"));

export default function Dashboard({ user, Heading, Empty, ErrorBox, Table, featureUi }) {
  const [data, setData] = useState(null),
    [error, setError] = useState("");
  const load = () => {
    setError("");
    api
      .get("/dashboard")
      .then((r) => setData(r.data))
      .catch((e) => setError(message(e)));
  };
  useEffect(load, []);
  if (!data)
    return (
      <>
        <Heading
          title="Your studio overview"
          subtitle="A clear view of what’s happening."
        />
        <ErrorBox error={error} />
        {error ? (
          <button onClick={load}>Try again</button>
        ) : (
          <div className="loading">Loading your studio overview…</div>
        )}
      </>
    );
  const m = data.metrics;
  const isAdmin = user.role === "admin";
  const cards = [
    ["Total customers", m.customers, Users, "Your growing community"],
    [
      "Total bookings",
      m.bookings,
      CalendarDays,
      "Every moment on the calendar",
    ],
    [
      "Payments received",
      money(m.received),
      Wallet,
      "Net receipts after reversals",
    ],
    [
      "Pending payments",
      money(m.pending),
      Receipt,
      "Outstanding booking balance",
    ],
  ];
  return (
    <>
      <Heading
        title={`A little clarity. A lot of possibility.`}
        subtitle={`Welcome back, ${user.name.split(" ")[0]}. Here’s how your studio is doing.`}
      >
        <div className="date-pill">
          <CalendarDays size={16} />
          {date(today())}
        </div>
        {user.role === "admin" && (
          <NavLink className="primary" to="/bookings?new=1">
            <Plus size={17} />
            New booking
          </NavLink>
        )}
      </Heading>
      <div className="stat-grid">
        {(isAdmin ? cards : cards.slice(0, 2)).map(([label, value, Icon, caption], i) => (
          <article className="stat-card" key={label}>
            <div className="stat-top">
              <span>{label}</span>
              <div className={"stat-icon tone-" + i}>
                <Icon size={19} />
              </div>
            </div>
            <h2>{value}</h2>
            <small>
              <span className="mini-dot" />
              {caption}
            </small>
          </article>
        ))}
      </div>
      <div className="dashboard-middle">
        {isAdmin && (
        <section className="card chart-card">
          <div className="card-heading">
            <div>
              <h2>Money in, money out</h2>
              <p>Your studio’s cash flow over the last 6 months</p>
            </div>
            <span className="subtle-tag">Monthly overview</span>
          </div>
          <div className="chart-legend">
            <span>
              <i />
              Payments received
            </span>
            <span>
              <i />
              Expenses paid
            </span>
          </div>
          <div className="chart">
            <React.Suspense
              fallback={<div className="loading">Loading chart?</div>}
            >
              <RevenueChart months={data.months} />
            </React.Suspense>
          </div>
          <div className="chart-bottom">
            <span>
              Net cash balance{" "}
              <strong>
                {money(m.cash_balance ?? subtractMoney(m.received, m.expenses))}
              </strong>
            </span>
            <span>All time · receipts − expenses</span>
          </div>
        </section>
        )}
        <section className="card upcoming">
          <div className="card-heading">
            <div>
              <h2>Coming into focus</h2>
              <p>Your next scheduled events</p>
            </div>
            <CalendarDays size={20} />
          </div>
          {data.bookings.length ? (
            data.bookings.map((b) => (
              <NavLink
                className="event-row"
                key={b.id}
                to={`/bookings?booking=${b.id}`}
                aria-label={`View booking for ${b.customer_name}`}
              >
                <div className="date-square">
                  <strong>{Number(b.event_date.slice(8, 10))}</strong>
                  <small>
                    {date(b.event_date, {
                      month: "short",
                    })}
                  </small>
                </div>
                <div>
                  <strong>{b.customer_name}</strong>
                  <p>
                    {b.event_type} · {b.location}
                  </p>
                </div>
                <ChevronRight size={15} />
              </NavLink>
            ))
          ) : (
            <Empty
              text="A little room to create"
              detail="Upcoming bookings will appear here."
            />
          )}
          <NavLink className="card-link" to="/bookings">
            View all bookings <ArrowUpRight size={16} />
          </NavLink>
        </section>
      </div>
      <div className="dashboard-bottom">
        <section className="card">
          <div className="card-heading">
            <div>
              <h2>Recent bookings</h2>
              <p>The latest additions to your calendar</p>
            </div>
            <NavLink className="text-link" to="/bookings">
              View all <ArrowUpRight size={14} />
            </NavLink>
          </div>
          {data.recent.length ? (
            <Table
              rows={data.recent}
              keys={
                isAdmin
                  ? ["customer_name", "mobile", "event_date", "agreed_amount", "status"]
                  : ["customer_name", "mobile", "event_date", "status"]
              }
            />
          ) : (
            <Empty
              text="Your next chapter starts here"
              detail="Add a customer and create your first booking."
            />
          )}
        </section>
        <section className="card delivery">
          <div className="card-heading">
            <div>
              <h2>From screen to keepsake</h2>
              <p>Album delivery progress</p>
            </div>
            <Images size={20} />
          </div>
          <div className="delivery-count">
            <strong>{m.pending_albums}</strong>
            <span>albums in the making</span>
          </div>
          {[
            "Pending",
            "Photo Selection",
            "Editing",
            "Design",
            "Customer Approval",
            "Printing",
            "Ready for Delivery",
          ].map((s, i) => {
            const n = data.albums.find((x) => x.status === s)?.count || 0;
            return (
              <div className="progress-row" key={s}>
                <div>
                  <span>{s}</span>
                  <strong>{n}</strong>
                </div>
                <div className="track">
                  <i
                    style={{
                      width: `${Math.min(100, (n / Math.max(1, Number(m.pending_albums))) * 100)}%`,
                      background: [
                        "#86adf7",
                        "#729ef4",
                        "#6190ee",
                        "#5083e3",
                        "#3e77d9",
                        "#2b69cf",
                      ][i],
                    }}
                  />
                </div>
              </div>
            );
          })}
          <NavLink className="card-link" to="/albums">
            Manage albums <ArrowUpRight size={16} />
          </NavLink>
        </section>
      </div>
      {user.role === "admin" && <FeatureSummary ui={featureUi} />}
      <div className="mini-stats">
        <span>
          <Receipt size={18} />
          Total expenses <strong>{money(m.expenses)}</strong>
        </span>
        <span>
          <Wallet size={18} />
          Net cash balance{" "}
          <strong>
            {money(m.cash_balance ?? subtractMoney(m.received, m.expenses))}
          </strong>
        </span>
        <span>
          <Images size={18} />
          Pending albums <strong>{m.pending_albums}</strong>
        </span>
      </div>
    </>
  );
}
