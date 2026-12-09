import { useEffect, useState } from "react";
import { api, message } from "../services/api";

const currency = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
});
const formatPaise = (value) => currency.format(Number(value) / 100);

export function CustomerOnlinePayment({ booking, client, onRefresh }) {
  const [settings, setSettings] = useState(null);
  const [amount, setAmount] = useState(booking.outstanding);
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const path = "/bookings/" + booking.id + "/online-payments";
  async function load() {
    const { data } = await client.get(path);
    setSettings(data);
  }
  async function run(action) {
    setBusy(true);
    setFeedback("");
    try {
      await action();
    } catch (error) {
      setFeedback(message(error));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    run(load);
  }, [path]);
  useEffect(() => {
    setAmount(booking.outstanding);
  }, [booking.outstanding]);
  if (!settings) return feedback ? <p role="status">{feedback}</p> : null;
  const checkout = settings.links.find((link) => link.checkout_url);
  const recentReview = settings.links.find((link) => link.status === "Review");
  if (!settings.enabled && !recentReview && !settings.links.length) return null;
  return (
    <section className="website-form">
      <h3>Online payment</h3>
      {recentReview && (
        <p>
          A payment of {formatPaise(recentReview.amount_paise)} is being
          reviewed by the studio.
        </p>
      )}
      {checkout ? (
        <a
          className="website-button"
          href={checkout.checkout_url}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open Razorpay checkout for {formatPaise(checkout.amount_paise)}
        </a>
      ) : (
        settings.enabled &&
        Number(booking.outstanding) >= 1 && (
          <form
            className="website-form"
            onSubmit={(event) => {
              event.preventDefault();
              const [whole, fraction = ""] = amount.split(".");
              const amount_paise =
                Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
              run(async () => {
                await client.post(path, { amount_paise });
                await load();
              });
            }}
          >
            <label>
              Amount (₹)
              <input
                required
                type="number"
                min="1"
                step="0.01"
                max={booking.outstanding}
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
              />
            </label>
            <button className="primary" disabled={busy}>
              Create payment link
            </button>
          </form>
        )
      )}
      <button
        disabled={busy}
        onClick={() =>
          run(async () => {
            await load();
            await onRefresh();
          })
        }
      >
        Refresh payment status
      </button>
      <p role="status">{feedback}</p>
    </section>
  );
}

export function OnlinePaymentManagement() {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  async function load() {
    const { data } = await api.get("/online-payment-management");
    setData(data);
  }
  async function run(action) {
    setBusy(true);
    setFeedback("");
    try {
      await action();
    } catch (error) {
      setFeedback(message(error));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    run(load);
  }, []);
  return (
    <section className="erp-module">
      <h1>Online Payments</h1>
      <p role="status">{feedback || (busy ? "Loading…" : "")}</p>
      {data && (
        <>
          <label className="website-actions">
            <input
              type="checkbox"
              disabled={busy}
              checked={data.enabled}
              onChange={(event) => {
                const enabled = event.target.checked;
                run(async () => {
                  await api.put("/online-payment-management/settings", {
                    enabled,
                  });
                  await load();
                });
              }}
            />{" "}
            Enable Razorpay checkout
          </label>
          <button disabled={busy} onClick={() => run(load)}>
            Refresh
          </button>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Booking</th>
                  <th>Requested</th>
                  <th>Captured</th>
                  <th>Refunded</th>
                  <th>Status</th>
                  <th>Reference</th>
                  <th>Review notes</th>
                </tr>
              </thead>
              <tbody>
                {data.links.map((row) => (
                  <tr key={row.id}>
                    <td>#{row.booking_id}</td>
                    <td>{formatPaise(row.amount_paise)}</td>
                    <td>
                      {row.captured_paise === null
                        ? "—"
                        : formatPaise(row.captured_paise)}
                    </td>
                    <td>{formatPaise(row.refunded_paise)}</td>
                    <td>
                      {row.status === "Pending" &&
                      new Date(row.expires_at) <= new Date()
                        ? "Expired"
                        : row.status}
                    </td>
                    <td>{row.gateway_payment_id || "—"}</td>
                    <td>
                      {row.review_reason ||
                        (row.refund_review
                          ? "Refund requires reconciliation"
                          : "—")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!data.links.length && <p>No online payment attempts yet.</p>}
        </>
      )}
    </section>
  );
}
