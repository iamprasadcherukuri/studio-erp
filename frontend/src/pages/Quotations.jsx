import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft, ArrowUpRight, FileText, Plus } from "lucide-react";
import CustomerSearchSelect from "../components/CustomerSearchSelect";
import { api, message } from "../services/api";
import { displayBusinessDate } from "../../../shared/business-date.mjs";
import "./quotations.css";

const currency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const emptyDraft = {
  customer_id: "", event_type_id: "", package_id: "", event_date: "",
  location: "", total_amount: "", discount_type: "NONE", discount_value: "0",
  terms: "", valid_until: "", enquiry_id: null,
};

function QuotationForm({ quote, lookups, submit, busy }) {
  const [form, setForm] = useState(() => Object.fromEntries(
    Object.entries(emptyDraft).map(([key, value]) => [key, quote[key] ?? value]),
  ));
  const change = (key) => (event) => setForm({ ...form, [key]: event.target.value });
  return <form className="quote-panel quote-form" onSubmit={(event) => {
    event.preventDefault();
    submit({ ...form, discount_value: form.discount_type === "NONE" ? "0" : form.discount_value });
  }}>
    {form.enquiry_id && <p>Linked enquiry #{form.enquiry_id}</p>}
    <fieldset disabled={busy}>
      <legend>Event and pricing</legend>
      <CustomerSearchSelect id="quotation-customer" fieldLabel="Customer" value={form.customer_id}
        onChange={(customer_id) => setForm({ ...form, customer_id })} />
      <label>Event type<select required value={form.event_type_id} onChange={change("event_type_id")}>
        <option value="">Select event type</option>
        {lookups.event_types.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select></label>
      <label>Package<select value={form.package_id} onChange={(event) => {
        const item = lookups.packages.find((row) => String(row.id) === event.target.value);
        setForm({ ...form, package_id: event.target.value, total_amount: item?.amount ?? form.total_amount });
      }}>
        <option value="">No package</option>
        {lookups.packages.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select></label>
      <label>Event date<input type="date" required value={form.event_date} onChange={change("event_date")} /></label>
      <label>Location<input required value={form.location} onChange={change("location")} /></label>
      <label>Total amount (₹)<input type="number" required min="0" max="9999999999.99" step="0.01"
        value={form.total_amount} onChange={change("total_amount")} /></label>
      <label>Discount type<select value={form.discount_type} onChange={change("discount_type")}>
        <option value="NONE">None</option><option value="FIXED">Fixed</option><option value="PERCENTAGE">Percentage</option>
      </select></label>
      {form.discount_type !== "NONE" && <label>Discount value<input type="number" required min="0"
        max={form.discount_type === "PERCENTAGE" ? "100" : "9999999999.99"} step="0.01"
        value={form.discount_value} onChange={change("discount_value")} /></label>}
      <label>Valid until<input type="date" required value={form.valid_until} onChange={change("valid_until")} /></label>
      <label className="quote-wide">Terms<textarea rows={4} maxLength={4000} value={form.terms} onChange={change("terms")} /></label>
    </fieldset>
    <button className="primary" disabled={busy || !form.customer_id}>Save draft</button>
  </form>;
}

function QuoteStatus({ status }) {
  return <span className="quote-status" data-status={status.toLowerCase()}>{status}</span>;
}

export default function Quotations({ isAdmin }) {
  const [params] = useSearchParams();
  const enquiryId = params.get("enquiry_id");
  const eventDate = params.get("event_date");
  const [rows, setRows] = useState([]);
  const [next, setNext] = useState(null);
  const [selected, setSelected] = useState(null);
  const [editing, setEditing] = useState(false);
  const [lookups, setLookups] = useState(null);
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const heading = useRef(null);
  const returnFocus = useRef(null);
  const showingRecord = Boolean(selected);
  const selectedId = selected?.id;
  useEffect(() => {
    if (showingRecord) heading.current?.focus();
    else if (returnFocus.current) {
      document.getElementById(returnFocus.current)?.focus();
      returnFocus.current = null;
    }
  }, [showingRecord, selectedId, editing]);
  const load = useCallback(async (before) => {
    const { data } = await api.get("/quotations", { params: { before, enquiry_id: enquiryId || undefined } });
    setRows((value) => before ? [...value, ...data.data] : data.data);
    setNext(data.next);
  }, [enquiryId]);
  useEffect(() => {
    setLoading(true);
    load().catch((error) => setFeedback(message(error))).finally(() => setLoading(false));
  }, [load]);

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
  async function edit(quote) {
    if (!lookups) {
      const { data } = await api.get("/lookups", { params: { compact: 1 } });
      setLookups(data);
    }
    setSelected(quote);
    setEditing(true);
  }
  async function open(id) {
    const { data } = await api.get("/quotations/" + id);
    setSelected(data);
    setEditing(false);
  }
  const transitions = selected?.status === "Draft" ? ["Issued"] :
    selected?.status === "Issued" ? ["Approved", "Declined"] : [];
  const actionLabels = { Issued: "Issue quotation", Approved: "Record customer approval", Declined: "Record customer decline" };

  return <section className="quotes-page">
    {selected && <button className="quote-back" disabled={busy} onClick={() => { setSelected(null); setEditing(false); }}>
      <ArrowLeft size={16} aria-hidden="true" /> All quotations
    </button>}
    <header className="quote-heading">
      <div>
        <h1 ref={heading} tabIndex={showingRecord ? -1 : undefined}>{editing ? (selected.id ? "Edit draft" : "Add quotation") : selected ? "Quotation #" + selected.id : "Quotations"}</h1>
        <p>{selected ? (editing ? "Set the event details, pricing and terms." : selected.customer_name) :
          "Create quotes, track customer decisions and convert approvals to bookings."}</p>
      </div>
      {!selected && <button id="quote-add" className="primary quote-action" disabled={busy} onClick={() => {
        returnFocus.current = "quote-add";
        run(() => edit({ enquiry_id: enquiryId ? Number(enquiryId) : null, event_date: eventDate || "" }));
      }}><Plus size={17} aria-hidden="true" /> Add quotation</button>}
      {selected && !editing && <QuoteStatus status={selected.status} />}
    </header>
    {feedback && <p className="quote-feedback" role="alert">{feedback}</p>}
    {enquiryId && !selected && <p className="quote-filter">Enquiry #{enquiryId} <Link to="/quotations">Show all quotations</Link></p>}
    {editing ? <QuotationForm key={selected.id || "new"} quote={selected} lookups={lookups} busy={busy} submit={(body) => run(async () => {
      const { data } = selected.id
        ? await api.put("/quotations/" + selected.id, { ...body, version: selected.version })
        : await api.post("/quotations", body);
      await open(data.id);
      await load();
    })} /> : selected ? <div className="quote-panel quote-detail">
      <div className="quote-summary">
        <div><p>Agreed amount</p><strong>{currency.format(selected.agreed_amount)}</strong></div>
        <div><p>Valid until</p><strong>{displayBusinessDate(selected.valid_until)}</strong></div>
      </div>
      <dl>
        <div><dt>Event type</dt><dd>{selected.event_type}</dd></div>
        <div><dt>Event date</dt><dd>{displayBusinessDate(selected.event_date)}</dd></div>
        <div><dt>Location</dt><dd>{selected.location}</dd></div>
        {selected.package_name && <div><dt>Package</dt><dd>{selected.package_name}</dd></div>}
        {selected.terms && <div className="quote-wide"><dt>Terms</dt><dd className="quote-terms">{selected.terms}</dd></div>}
      </dl>
      <div className="quote-actions">
      {selected.booking_id && <Link className="quote-action" to={"/bookings?booking=" + selected.booking_id}>
        View booking #{selected.booking_id} <ArrowUpRight size={15} aria-hidden="true" />
      </Link>}
      {selected.status === "Draft" && <button disabled={busy} onClick={() => run(() => edit(selected))}>Edit draft</button>}
      {isAdmin && transitions.map((status) => <button key={status} disabled={busy} onClick={() => run(async () => {
        await api.post("/quotations/" + selected.id + "/status", { status, version: selected.version });
        await open(selected.id);
        await load();
      })}>{actionLabels[status]}</button>)}
      {isAdmin && selected.status === "Approved" && <button className="primary" disabled={busy} onClick={() => run(async () => {
        await api.post("/quotations/" + selected.id + "/booking");
        await open(selected.id);
        await load();
      })}>Create confirmed booking</button>}
      </div>
    </div> : <div className="quote-panel quote-list" aria-busy={loading}>
      {rows.length > 0 ? <div className="quote-table-scroll">
        <table role="table" aria-label="Quotations"><thead><tr><th scope="col">Quotation</th><th scope="col">Customer</th><th scope="col">Event date</th><th scope="col">Agreed amount</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead>
          <tbody>{rows.map((row) => <tr key={row.id}>
            <td><strong>#{row.id}</strong><small>{row.event_type}</small></td>
            <td data-label="Customer">{row.customer_name}</td>
            <td data-label="Event date"><time dateTime={row.event_date}>{displayBusinessDate(row.event_date)}</time></td>
            <td data-label="Agreed amount" className="quote-money">{currency.format(row.agreed_amount)}</td>
            <td className="quote-status-cell"><QuoteStatus status={row.status} /></td>
            <td className="quote-view-cell"><button id={"quote-view-" + row.id} className="quote-action" disabled={busy} aria-label={"View quotation #" + row.id}
              onClick={() => {
                returnFocus.current = "quote-view-" + row.id;
                run(() => open(row.id));
              }}>View <ArrowUpRight size={15} aria-hidden="true" /></button></td>
          </tr>)}</tbody></table>
      </div> : <div className="quote-empty" role="status">
        <FileText size={25} aria-hidden="true" />
        <p>{loading ? "Loading quotations…" : feedback ? "Quotations couldn’t be loaded." : "No quotations yet."}</p>
      </div>}
      {next && <div className="quote-list-footer"><button disabled={busy} onClick={() => run(() => load(next))}>Load older quotations</button></div>}
    </div>}
  </section>;
}
