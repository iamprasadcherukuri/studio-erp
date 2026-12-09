import { useEffect, useState } from "react";
import { api, message } from "../services/api";

function useAction() {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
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
  return { busy, feedback, run, setFeedback };
}

export function CustomerCommunications({ client, bookingId }) {
  const [notices, setNotices] = useState({ data: [], next: null });
  const [tickets, setTickets] = useState({ data: [], next: null });
  const [preferences, setPreferences] = useState(null);
  const [support, showSupport] = useState(false);
  const { busy, feedback, run, setFeedback } = useAction();
  async function load(path, setter, before) {
    const { data } = await client.get(path, { params: { before } });
    setter((previous) =>
      before ? { ...data, data: [...previous.data, ...data.data] } : data,
    );
  }
  useEffect(() => {
    run(async () => {
      const [result] = await Promise.all([
        client.get("/notification-preferences"),
        load("/notifications", setNotices),
        load("/support", setTickets),
      ]);
      setPreferences(result.data);
    });
  }, []);
  async function setPreference(key, value) {
    const { data } = await client.put("/notification-preferences", {
      notify_email: preferences.notify_email,
      notify_whatsapp: preferences.notify_whatsapp,
      [key]: value,
    });
    setPreferences({ ...preferences, ...data });
  }
  return (
    <section className="website-form">
      <h2>Notifications</h2>
      <p role="status">{feedback}</p>
      {!notices.data.length && <p>No notifications yet.</p>}
      {notices.data.map((notice) => (
        <article key={notice.id}>
          <h3>{notice.title}</h3>
          <p>{notice.body}</p>
          {notice.read_at ? (
            <small>Read</small>
          ) : (
            <button
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const { data } = await client.patch(
                    "/notifications/" + notice.id + "/read",
                  );
                  setNotices((previous) => ({
                    ...previous,
                    data: previous.data.map((item) =>
                      item.id === notice.id ? { ...item, ...data } : item,
                    ),
                  }));
                })
              }
            >
              Mark as read
            </button>
          )}
        </article>
      ))}
      {notices.next && (
        <button
          disabled={busy}
          onClick={() =>
            run(() => load("/notifications", setNotices, notices.next))
          }
        >
          Load older notifications
        </button>
      )}
      {preferences && (
        <fieldset disabled={busy}>
          <legend>Notification preferences</legend>
          <label className="website-check">
            <input
              type="checkbox"
              checked={preferences.notify_email}
              onChange={(e) =>
                run(() => setPreference("notify_email", e.target.checked))
              }
            />{" "}
            Receive email updates
          </label>
          <label className="website-check">
            <input
              type="checkbox"
              checked={preferences.notify_whatsapp}
              onChange={(e) =>
                run(() => setPreference("notify_whatsapp", e.target.checked))
              }
            />{" "}
            Receive WhatsApp updates on the mobile number on my account
          </label>
          {(!preferences.email_notifications_enabled ||
            !preferences.whatsapp_notifications_enabled) && (
            <p>
              The studio currently has one or more external notification
              channels turned off.
            </p>
          )}
        </fieldset>
      )}
      <h2>Support requests</h2>
      <button disabled={busy} onClick={() => showSupport(!support)}>
        {support ? "Close form" : "New support request"}
      </button>
      {support && (
        <form
          className="website-form"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const fields = Object.fromEntries(new FormData(form));
            run(async () => {
              const { data } = await client.post("/support", {
                ...fields,
                booking_id: bookingId || null,
              });
              setTickets((previous) => ({
                ...previous,
                data: [data, ...previous.data],
              }));
              form.reset();
              showSupport(false);
              setFeedback("Support request submitted.");
            });
          }}
        >
          {bookingId && <p>Related to booking #{bookingId}</p>}
          <label>
            Subject
            <input name="subject" required minLength={3} maxLength={120} />
          </label>
          <label>
            Message
            <textarea name="message" required minLength={5} maxLength={4000} />
          </label>
          <button className="primary" disabled={busy}>
            Send request
          </button>
        </form>
      )}
      {tickets.data.map((ticket) => (
        <article key={ticket.id}>
          <h3>
            #{ticket.id} · {ticket.subject}
          </h3>
          <p>{ticket.message}</p>
          {ticket.response ? (
            <p>Studio reply: {ticket.response}</p>
          ) : (
            <p>Awaiting studio response</p>
          )}
        </article>
      ))}
      {tickets.next && (
        <button
          disabled={busy}
          onClick={() => run(() => load("/support", setTickets, tickets.next))}
        >
          Load older requests
        </button>
      )}
    </section>
  );
}

export function CommunicationsManagement() {
  const [settings, setSettings] = useState(null);
  const [tickets, setTickets] = useState({ data: [], next: null });
  const [ticket, setTicket] = useState(null);
  const [reply, setReply] = useState("");
  const { busy, feedback, run } = useAction();
  const base = "/portal-communications-management";
  async function load(before) {
    const [flags, list] = await Promise.all([
      api.get(base + "/settings"),
      api.get(base + "/support", { params: { before } }),
    ]);
    setSettings(flags.data);
    setTickets((previous) =>
      before
        ? { ...list.data, data: [...previous.data, ...list.data.data] }
        : list.data,
    );
  }
  useEffect(() => {
    run(() => load());
  }, []);
  async function update(key, value) {
    await api.put(base + "/settings", {
      email_notifications_enabled: settings.email_notifications_enabled,
      whatsapp_notifications_enabled: settings.whatsapp_notifications_enabled,
      [key]: value,
    });
    await load();
  }
  return (
    <section className="erp-module">
      <h1>Portal Communications</h1>
      <p role="status">{feedback || (busy ? "Working…" : "")}</p>
      {settings && (
        <fieldset disabled={busy}>
          <legend>External notifications</legend>
          <label className="website-actions">
            <input
              type="checkbox"
              checked={settings.email_notifications_enabled}
              onChange={(event) =>
                run(() =>
                  update("email_notifications_enabled", event.target.checked),
                )
              }
            />{" "}
            Email notifications
          </label>
          <label className="website-actions">
            <input
              type="checkbox"
              checked={settings.whatsapp_notifications_enabled}
              onChange={(event) =>
                run(() =>
                  update(
                    "whatsapp_notifications_enabled",
                    event.target.checked,
                  ),
                )
              }
            />{" "}
            WhatsApp notifications
          </label>
          {settings.deliveries.map((row) => (
            <p key={row.channel + row.status}>
              {row.channel} · {row.status} · {row.count}
            </p>
          ))}
        </fieldset>
      )}
      <h2>Support requests</h2>
      {ticket ? (
        <>
          <button
            disabled={busy}
            onClick={() => {
              setTicket(null);
              setReply("");
            }}
          >
            Back to requests
          </button>
          <h3>
            {ticket.subject} · {ticket.customer_name}
          </h3>
          <p>{ticket.message}</p>
          {ticket.response ? (
            <p>{ticket.response}</p>
          ) : (
            <form
              className="website-form"
              onSubmit={(event) => {
                event.preventDefault();
                run(async () => {
                  await api.post(base + "/support/" + ticket.id + "/resolve", {
                    response: reply,
                  });
                  setTicket(null);
                  setReply("");
                  await load();
                });
              }}
            >
              <label>
                Response
                <textarea
                  required
                  minLength={3}
                  maxLength={4000}
                  value={reply}
                  onChange={(event) => setReply(event.target.value)}
                />
              </label>
              <button className="primary" disabled={busy}>
                Send response and resolve
              </button>
            </form>
          )}
        </>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Request</th>
                <th>Customer</th>
                <th>Subject</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {tickets.data.map((row) => (
                <tr key={row.id}>
                  <td>#{row.id}</td>
                  <td>{row.customer_name}</td>
                  <td>{row.subject}</td>
                  <td>{row.resolved_at ? "Resolved" : "Open"}</td>
                  <td>
                    <button disabled={busy} onClick={() => setTicket(row)}>
                      View
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {tickets.next && (
            <button
              disabled={busy}
              onClick={() => run(() => load(tickets.next))}
            >
              Load older requests
            </button>
          )}
        </div>
      )}
    </section>
  );
}
