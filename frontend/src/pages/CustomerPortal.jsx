import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import "./customer-sign-in.css";
import axios from "axios";
import { resolveApiBase } from "../services/api-base";
import { api, message } from "../services/api";
import CustomerSearchSelect from "../components/CustomerSearchSelect";
import { CustomerGallery, CustomerAlbumProof } from "./Galleries";
import { CustomerOnlinePayment } from "./OnlinePayments";
import { CustomerCommunications } from "./PortalCommunications";

const sessionKey = "studio-customer-token";
const customerApi = axios.create({
  baseURL: resolveApiBase(import.meta.env.VITE_API_URL) + "/customer-portal",
  timeout: 30000,
});
customerApi.interceptors.request.use((request) => {
  const token = sessionStorage.getItem(sessionKey);
  if (token) request.headers.Authorization = "Bearer " + token;
  return request;
});
const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const customerDate = (value) => {
  if (!value) return "Date to be confirmed";
  const date = new Date(value.slice(0, 10) + "T12:00:00");
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat("en-IN", {
    day: "numeric", month: "short", year: "numeric",
  }).format(date);
};

function PortalSignIn({ onLogin, registrationEnabled }) {
  const [activation, setActivation] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  return <form className="portal-auth-form" onSubmit={async (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setFeedback("");
    try {
      if (activation) {
        await customerApi.post("/activate", values);
        setActivation(false);
        setFeedback("Account activated. Sign in with your email and new password.");
      } else {
        const { data } = await customerApi.post("/login", values);
        sessionStorage.setItem(sessionKey, data.token);
        await onLogin();
      }
    } catch (error) {
      setFeedback(message(error));
    } finally {
      setBusy(false);
    }
  }}>
    <h1>{activation ? "Activate your account" : "Customer sign in"}</h1>
    <p className="portal-auth-intro">{activation ? "Enter the invitation code from your studio and choose a password." : "View your bookings, photos, and invoices."}</p>
    {activation ? <label>Invitation code<input name="invitation" required maxLength={43} autoComplete="off" /></label> :
      <label>Email<input name="email" type="email" required autoComplete="username" /></label>}
    <label>Password<input key={String(activation)} name="password" type="password" required
      minLength={activation ? 12 : undefined} maxLength={72}
      autoComplete={activation ? "new-password" : "current-password"} />
      {activation && <small className="portal-auth-hint">Use at least 12 characters.</small>}
    </label>
    <button className="portal-auth-submit" disabled={busy}>{activation ? "Activate account" : "Sign in"}</button>
    {registrationEnabled && <button className="portal-auth-switch" type="button" aria-pressed={activation} disabled={busy} onClick={() => { setActivation(!activation); setFeedback(""); }}>
      {activation ? "Back to sign in" : "Activate with an invitation code"}
    </button>}
    <p className="portal-auth-feedback" role="status">{feedback}</p>
  </form>;
}

function PortalDashboard({ customer, signOut }) {
  const [bookings, setBookings] = useState({ data: [], next: null });
  const [quotes, setQuotes] = useState({ data: [], next: null });
  const [details, setDetails] = useState(null);
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  async function run(action) {
    setBusy(true);
    setFeedback("");
    try {
      await action();
    } catch (error) {
      if (error.response?.status === 401) signOut();
      else setFeedback(message(error));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    run(async () => {
      const [bookingList, quotationList] = await Promise.all([
        customerApi.get("/bookings"), customerApi.get("/quotations"),
      ]);
      setBookings(bookingList.data);
      setQuotes(quotationList.data);
    });
  }, []);
  async function loadBooking(id) {
    const { data } = await customerApi.get("/bookings/" + id);
    const { payments, invoices, albums, gallery_available, ...summary } = data;
    setBookings((previous) => ({
      ...previous, data: previous.data.map((row) => row.id === id ? summary : row),
    }));
    setDetails(data);
  }
  function more(path, state, setter) {
    return run(async () => {
      const { data } = await customerApi.get(path, { params: { before: state.next } });
      setter({ data: [...state.data, ...data.data], next: data.next });
    });
  }
  function download(path, name) {
    return run(async () => {
      const { data } = await customerApi.get(path, { responseType: "blob" });
      const url = URL.createObjectURL(data);
      const link = document.createElement("a");
      link.href = url;
      link.download = name + ".pdf";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }
  function respond(quote, status) {
    return run(async () => {
      const { data } = await customerApi.post("/quotations/" + quote.id + "/response", { status, version: quote.version });
      setQuotes((previous) => ({ ...previous, data: previous.data.map((row) => row.id === quote.id ? { ...row, ...data } : row) }));
    });
  }
  return <div className="customer-workspace">
    <header className="customer-welcome">
      <div>
        <span className="customer-eyebrow">YOUR PRIVATE STUDIO SPACE</span>
        <h1>Welcome, {customer.name}</h1>
        <p>Keep up with your event, photographs, and next steps.</p>
      </div>
      <button onClick={signOut}>Sign out <span aria-hidden="true">↗</span></button>
    </header>
    {(feedback || busy) && <p className="customer-feedback" role="status">{feedback || "Loading your studio details…"}</p>}
    <section className="customer-panel">
    <div className="customer-panel-heading">
      <div><span className="customer-eyebrow">EVENTS & SESSIONS</span><h2>Your bookings</h2>
        <p>Event schedules, package details, payments, and galleries.</p></div>
      <span className="customer-count">{bookings.data.length}{bookings.next ? "+" : ""} {bookings.data.length === 1 && !bookings.next ? "booking" : "bookings"}</span>
    </div>
    {details ? <article className="customer-booking-detail">
      <button className="customer-back-button" disabled={busy} onClick={() => setDetails(null)}>← Back to bookings</button>
      <div className="customer-event-heading">
        <div><span className="customer-eyebrow">BOOKING #{details.id}</span><h3>{details.event_type}</h3></div>
        <span className="customer-status">{details.status}</span>
      </div>
      <dl className="customer-event-meta">
        <div><dt>Event date</dt><dd>{customerDate(details.event_date)}</dd></div>
        {details.location && <div><dt>Location</dt><dd>{details.location}</dd></div>}
        {details.package_name && <div><dt>Package</dt><dd>{details.package_name}{details.package_description ? " · " + details.package_description : ""}</dd></div>}
      </dl>
      <dl className="customer-amounts">
        <div><dt>Total</dt><dd>{rupees.format(details.agreed_amount)}</dd></div>
        <div><dt>Received</dt><dd>{rupees.format(details.paid)}</dd></div>
        <div className="customer-outstanding"><dt>Outstanding</dt><dd>{rupees.format(details.outstanding)}</dd></div>
      </dl>
      <CustomerOnlinePayment key={details.id} booking={details} client={customerApi} onRefresh={() => loadBooking(details.id)} />
      <div className="customer-detail-section">
        <div className="customer-subheading"><h3>Payments & receipts</h3><span>{details.payments.length}</span></div>
        {details.payments.length ? <div className="customer-record-list">{details.payments.map((payment) => <article className="customer-record" key={payment.id}>
          <div><strong>{rupees.format(payment.amount)}</strong><p>{customerDate(payment.date)} · {payment.payment_type} · {payment.method}
            {Number(payment.refunded) > 0 && " · Refunded " + rupees.format(payment.refunded)}</p></div>
          <button className="customer-button-secondary" disabled={busy} onClick={() => download("/payments/" + payment.id + "/receipt", payment.receipt_number || "Receipt-" + payment.id)}>Download receipt</button>
        </article>)}</div> : <p className="customer-empty-note">Receipts will appear here after a payment is recorded.</p>}
      </div>
      <div className="customer-detail-section">
        <div className="customer-subheading"><h3>Invoices</h3><span>{details.invoices.length}</span></div>
        {details.invoices.length ? <div className="customer-record-list">{details.invoices.map((invoice) => <article className="customer-record" key={invoice.id}>
          <div><strong>{invoice.invoice_number}</strong><p>{customerDate(invoice.invoice_date)} · {rupees.format(invoice.total_amount)}</p></div>
          <button className="customer-button-secondary" disabled={busy} onClick={() => download("/invoices/" + invoice.id + "/pdf", invoice.invoice_number)}>Download invoice</button>
        </article>)}</div> : <p className="customer-empty-note">There are no invoices for this booking yet.</p>}
      </div>
      <div className="customer-detail-section">
        <div className="customer-subheading"><h3>Albums</h3><span>{details.albums.length}</span></div>
        {details.albums.length ? <div className="customer-record-list">{details.albums.map((album) => <article className="customer-record customer-album-record" key={album.id}>
          <div><strong>{album.album_type} album</strong><p>{album.size} · {album.pages} pages · {album.status}
            {album.actual_delivery ? " · Delivered " + customerDate(album.actual_delivery) :
              album.expected_delivery ? " · Expected " + customerDate(album.expected_delivery) : ""}</p></div>
          <span className="customer-status">{album.status}</span>
          {album.proof_available && <CustomerAlbumProof albumId={album.id} client={customerApi} />}
        </article>)}</div> : <p className="customer-empty-note">Album progress will appear here when preparation begins.</p>}
      </div>
      {details.gallery_available && <CustomerGallery key={details.id} bookingId={details.id} client={customerApi} />}
    </article> : <>
      <div className="website-grid customer-booking-grid">{bookings.data.map((booking) => <article key={booking.id}>
        <div className="customer-event-card-heading">
          <div><span className="customer-eyebrow">{customerDate(booking.event_date)}</span><h3>{booking.event_type}</h3></div>
          <span className="customer-status">{booking.status}</span>
        </div>
        <p className="customer-booking-balance">Outstanding <strong>{rupees.format(booking.outstanding)}</strong></p>
        <button className="customer-card-link" disabled={busy} onClick={() => run(() => loadBooking(booking.id))}>View event details <span aria-hidden="true">→</span></button>
      </article>)}</div>
      {!bookings.data.length && <div className="customer-empty-state"><span aria-hidden="true">✦</span><h3>Your next chapter starts here</h3><p>Confirmed events and schedules from the studio will show up in this space.</p></div>}
      {bookings.next && <button className="customer-button-secondary customer-load-more" disabled={busy} onClick={() => more("/bookings", bookings, setBookings)}>Load older bookings</button>}
    </>}
    </section>
    <section className="customer-panel">
    <div className="customer-panel-heading">
      <div><span className="customer-eyebrow">YOUR PROPOSALS</span><h2>Quotations</h2>
        <p>Review a proposal and let the studio know what you decide.</p></div>
      <span className="customer-count">{quotes.data.length}{quotes.next ? "+" : ""} {quotes.data.length === 1 && !quotes.next ? "quotation" : "quotations"}</span>
    </div>
    <div className="website-grid customer-quote-grid">{quotes.data.map((quote) => <article key={quote.id}>
      <div className="customer-event-card-heading"><div><span className="customer-eyebrow">PROPOSAL #{quote.id}</span><h3>{quote.event_type}</h3></div><span className="customer-status">{quote.status}</span></div>
      <p>{customerDate(quote.event_date)}{quote.location ? " · " + quote.location : ""}</p>
      {quote.package_name && <p className="customer-quote-package">{quote.package_name}</p>}
      <strong className="customer-quote-amount">{rupees.format(quote.agreed_amount)}</strong>
      <p className="customer-validity">Valid until {customerDate(quote.valid_until)}</p>
      {quote.terms && <p>{quote.terms}</p>}
      {quote.status === "Issued" && <div className="website-actions">
        <button className="primary" disabled={busy} onClick={() => respond(quote, "Approved")}>Approve quotation</button>
        <button className="customer-button-secondary" disabled={busy} onClick={() => respond(quote, "Declined")}>Decline</button>
      </div>}
    </article>)}</div>
    {!quotes.data.length && <div className="customer-empty-state customer-empty-state-compact"><p>When the studio prepares a quotation, you’ll be able to review and approve it here.</p></div>}
    {quotes.next && <button className="customer-button-secondary customer-load-more" disabled={busy} onClick={() => more("/quotations", quotes, setQuotes)}>Load older quotations</button>}
    </section>
    <div className="customer-panel"><CustomerCommunications client={customerApi} bookingId={details?.id} /></div>
  </div>;
}

export function CustomerPortal() {
  const [customer, setCustomer] = useState(null);
  const [ready, setReady] = useState(false);
  const [registrationEnabled, setRegistrationEnabled] = useState(false);
  const [error, setError] = useState("");
  function signOut() {
    sessionStorage.removeItem(sessionKey);
    setCustomer(null);
  }
  async function loadCustomer() {
    const { data } = await customerApi.get("/me");
    setCustomer(data);
  }
  useEffect(() => {
    async function load() {
      try {
        const { data } = await customerApi.get("/status");
        setRegistrationEnabled(data.registration_enabled);
        if (sessionStorage.getItem(sessionKey)) await loadCustomer();
      } catch (error) {
        if (error.response?.status === 401) signOut();
        else setError(message(error));
      } finally {
        setReady(true);
      }
    }
    load();
  }, []);
  if (!customer) return <main className="portal-auth">
    <div className="portal-auth-card">
      <div className="portal-auth-photo" aria-hidden="true">
        <img src="/website-media/courtyard-wedding.webp" alt="" fetchPriority="high" />
      </div>
      <div className="portal-auth-panel">
        <Link className="portal-auth-back" to="/website">← Studio website</Link>
        {!ready || error ? <p role="status">{error || "Opening customer portal…"}</p> :
          <PortalSignIn onLogin={loadCustomer} registrationEnabled={registrationEnabled} />}
      </div>
    </div>
  </main>;
  return <main className="studio-website customer-portal">
    <div className="website-section">
      <Link className="customer-site-link" to="/website">← Studio website</Link>
      <PortalDashboard customer={customer} signOut={signOut} />
    </div>
  </main>;
}

export function PortalManagement() {
  const [settings, setSettings] = useState(null);
  const [customerId, setCustomerId] = useState("");
  const [address, setAddress] = useState("");
  const [invitation, setInvitation] = useState(null);
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  async function load(before) {
    const { data } = await api.get("/customer-portal-management", { params: { before } });
    setSettings((previous) => before ? { ...data, accounts: [...previous.accounts, ...data.accounts] } : data);
  }
  useEffect(() => { load().catch((error) => setFeedback(message(error))); }, []);
  async function run(action) {
    setFeedback("");
    setBusy(true);
    try { await action(); }
    catch (error) { setFeedback(message(error)); }
    finally { setBusy(false); }
  }
  if (!settings) return <p role="status">{feedback || "Loading portal management…"}</p>;
  return <section className="erp-module">
    <h1>Customer Portal Management</h1><p role="status">{feedback}</p>
    <label className="website-actions"><input type="checkbox" disabled={busy}
      checked={settings.customer_portal_enabled} onChange={(event) => {
        const enabled = event.target.checked;
        run(async () => {
          const { data } = await api.put("/customer-portal-management/settings", { enabled });
          setSettings((previous) => ({ ...previous, ...data }));
        });
      }} /> Enable customer portal</label>
    <label className="website-actions"><input type="checkbox" disabled={busy}
      checked={settings.customer_registration_enabled} onChange={(event) => {
        const registration_enabled = event.target.checked;
        run(async () => {
          const { data } = await api.put("/customer-portal-management/settings", { registration_enabled });
          setSettings((previous) => ({ ...previous, ...data }));
        });
      }} /> Allow customer registration by invitation</label>
    <form className="website-form" onSubmit={(event) => {
      event.preventDefault();
      run(async () => {
        setInvitation(null);
        const { data } = await api.post("/customer-portal-management/invite", { customer_id: customerId, email: address });
        setInvitation(data);
        await load();
      });
    }}>
      <h2>Issue or reset an invitation</h2>
      <p>A new invitation replaces the existing password and signs the customer out.</p>
      <CustomerSearchSelect id="portal-customer" value={customerId} onChange={setCustomerId} />
      <label>Email on the customer record<input type="email" required value={address} onChange={(event) => setAddress(event.target.value)} /></label>
      <button className="primary" disabled={busy || !customerId}>Generate invitation code</button>
    </form>
    {invitation && <div className="website-form">
      <label>Share this code privately with the customer<input readOnly value={invitation.invitation} /></label>
      <p>Expires {new Date(invitation.expires_at).toLocaleString()}.</p>
    </div>}
    <div className="table-wrap"><table>
      <thead><tr><th>Customer</th><th>Email</th><th>Account</th><th>Actions</th></tr></thead>
      <tbody>{settings.accounts.map((account) => <tr key={account.customer_id}>
        <td>{account.name}</td><td>{account.email}</td><td>{account.active ? account.state : "Disabled"}</td>
        <td><button disabled={busy} onClick={() => run(async () => {
          await api.patch("/customer-portal-management/accounts/" + account.customer_id, { active: !account.active });
          await load();
        })}>{account.active ? "Disable" : "Enable"}</button></td>
      </tr>)}</tbody>
    </table></div>
    {settings.next && <button disabled={busy} onClick={() => run(() => load(settings.next))}>Load older accounts</button>}
  </section>;
}
