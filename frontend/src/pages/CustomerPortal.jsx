import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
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

function PortalSignIn({ onLogin, registrationEnabled }) {
  const [activation, setActivation] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  return <form className="website-form" onSubmit={async (event) => {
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
    {activation ? <label>Invitation code<input name="invitation" required maxLength={43} autoComplete="off" /></label> :
      <label>Email<input name="email" type="email" required autoComplete="username" /></label>}
    <label>Password<input key={String(activation)} name="password" type="password" required
      minLength={activation ? 12 : undefined} maxLength={72}
      autoComplete={activation ? "new-password" : "current-password"} /></label>
    <button className="primary" disabled={busy}>{activation ? "Activate account" : "Sign in"}</button>
    {registrationEnabled && <button type="button" disabled={busy} onClick={() => { setActivation(!activation); setFeedback(""); }}>
      {activation ? "Back to sign in" : "Activate with an invitation code"}
    </button>}
    <p role="status">{feedback}</p>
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
  function showBooking(booking) {
    return run(async () => {
      const { data } = await customerApi.get("/bookings/" + booking.id);
      setDetails({ ...booking, ...data });
    });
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
  return <>
    <h1>Welcome, {customer.name}</h1><button onClick={signOut}>Sign out</button>
    <p role="status">{feedback || (busy ? "Loading…" : "")}</p>
    <h2>Your bookings</h2>
    {details ? <article className="website-form">
      <button disabled={busy} onClick={() => setDetails(null)}>Back to bookings</button>
      <h3>{details.event_type} · Booking #{details.id}</h3>
      <p>{details.event_date} · {details.location} · {details.status}</p>
      {details.package_name && <p>{details.package_name} · {details.package_description}</p>}
      <p>Total {rupees.format(details.agreed_amount)} · Received {rupees.format(details.paid)} · Outstanding {rupees.format(details.outstanding)}</p>
      <CustomerOnlinePayment key={details.id} booking={details} client={customerApi} onRefresh={async () => {
        const { data } = await customerApi.get("/bookings/" + details.id);
        setBookings((previous) => ({
          ...previous, data: previous.data.map((row) => row.id === details.id
            ? { ...row, paid: data.paid, outstanding: data.outstanding, agreed_amount: data.agreed_amount } : row),
        }));
        setDetails({ ...details, ...data });
      }} />
      <h3>Payments and receipts</h3>
      {details.payments.length ? details.payments.map((payment) => <div key={payment.id}>
        <p>{payment.date} · {payment.payment_type} · {rupees.format(payment.amount)} · {payment.method}
          {Number(payment.refunded) > 0 && " · Refunded " + rupees.format(payment.refunded)}</p>
        <button disabled={busy} onClick={() => download("/payments/" + payment.id + "/receipt", payment.receipt_number || "Receipt-" + payment.id)}>Download receipt</button>
      </div>) : <p>No receipts yet.</p>}
      <h3>Invoices</h3>
      {details.invoices.length ? details.invoices.map((invoice) => <div key={invoice.id}>
        <p>{invoice.invoice_number} · {invoice.invoice_date} · {rupees.format(invoice.total_amount)}</p>
        <button disabled={busy} onClick={() => download("/invoices/" + invoice.id + "/pdf", invoice.invoice_number)}>Download invoice</button>
      </div>) : <p>No invoices yet.</p>}
      <h3>Albums</h3>
      {details.albums.length ? details.albums.map((album) => <div key={album.id}><p>
        {album.album_type} · {album.size} · {album.pages} pages · {album.status}
        {album.actual_delivery ? " · Delivered " + album.actual_delivery :
          album.expected_delivery ? " · Expected " + album.expected_delivery : ""}
      </p>{album.proof_available && <CustomerAlbumProof albumId={album.id} client={customerApi} />}</div>) : <p>No albums yet.</p>}
      {details.gallery_available && <CustomerGallery key={details.id} bookingId={details.id} client={customerApi} />}
    </article> : <>
      <div className="website-grid">{bookings.data.map((booking) => <article key={booking.id}>
        <h3>{booking.event_type}</h3><p>{booking.event_date} · {booking.status}</p>
        <p>Outstanding {rupees.format(booking.outstanding)}</p>
        <button disabled={busy} onClick={() => showBooking(booking)}>View booking</button>
      </article>)}</div>
      {!bookings.data.length && <p>No bookings yet.</p>}
      {bookings.next && <button disabled={busy} onClick={() => more("/bookings", bookings, setBookings)}>Load older bookings</button>}
    </>}
    <h2>Your quotations</h2>
    <div className="website-grid">{quotes.data.map((quote) => <article key={quote.id}>
      <h3>{quote.event_type} · #{quote.id}</h3>
      <p>{quote.event_date} · {quote.location}</p>
      {quote.package_name && <p>{quote.package_name}</p>}
      <p>{rupees.format(quote.agreed_amount)} · {quote.status} · Valid until {quote.valid_until}</p>
      {quote.terms && <p>{quote.terms}</p>}
      {quote.status === "Issued" && <div className="website-actions">
        <button disabled={busy} onClick={() => respond(quote, "Approved")}>Approve quotation</button>
        <button disabled={busy} onClick={() => respond(quote, "Declined")}>Decline quotation</button>
      </div>}
    </article>)}</div>
    {!quotes.data.length && <p>No quotations yet.</p>}
    {quotes.next && <button disabled={busy} onClick={() => more("/quotations", quotes, setQuotes)}>Load older quotations</button>}
    <CustomerCommunications client={customerApi} bookingId={details?.id} />
  </>;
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
  return <main className="studio-website">
    <div className="website-section">
      <Link to="/website">Studio website</Link>
      {!ready || error ? <p role="status">{error || "Opening customer portal…"}</p> :
        customer ? <PortalDashboard customer={customer} signOut={signOut} /> :
          <><h1>Customer sign in</h1><PortalSignIn onLogin={loadCustomer} registrationEnabled={registrationEnabled} /></>}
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
