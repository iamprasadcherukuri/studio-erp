import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import CustomerSearchSelect from "../components/CustomerSearchSelect";
import { api, message } from "../services/api";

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
  return <form className="website-form" onSubmit={(event) => {
    event.preventDefault();
    submit({ ...form, discount_value: form.discount_type === "NONE" ? "0" : form.discount_value });
  }}>
    <h2>{quote.id ? "Edit draft" : "Add quotation"}</h2>
    {form.enquiry_id && <p>Linked enquiry #{form.enquiry_id}</p>}
    <fieldset disabled={busy}>
      <label htmlFor="quotation-customer">Customer</label>
      <CustomerSearchSelect id="quotation-customer" value={form.customer_id}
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
      <label>Terms<textarea maxLength={4000} value={form.terms} onChange={change("terms")} /></label>
    </fieldset>
    <button className="primary" disabled={busy || !form.customer_id}>Save draft</button>
  </form>;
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
  const load = useCallback(async (before) => {
    const { data } = await api.get("/quotations", { params: { before, enquiry_id: enquiryId || undefined } });
    setRows((value) => before ? [...value, ...data.data] : data.data);
    setNext(data.next);
  }, [enquiryId]);
  useEffect(() => {
    load().catch((error) => setFeedback(message(error)));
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

  return <section>
    <h1>Quotations</h1><p role="status">{feedback}</p>
    {enquiryId && <p>Enquiry #{enquiryId} · <Link to="/quotations">Show all quotations</Link></p>}
    {selected ? <button disabled={busy} onClick={() => { setSelected(null); setEditing(false); }}>Back to grid</button> :
      <button className="primary" disabled={busy} onClick={() => run(() => edit({
        enquiry_id: enquiryId ? Number(enquiryId) : null, event_date: eventDate || "",
      }))}>Add quotation</button>}
    {editing ? <QuotationForm key={selected.id || "new"} quote={selected} lookups={lookups} busy={busy} submit={(body) => run(async () => {
      const { data } = selected.id
        ? await api.put("/quotations/" + selected.id, { ...body, version: selected.version })
        : await api.post("/quotations", body);
      await open(data.id);
      await load();
    })} /> : selected ? <div className="website-form">
      <h2>Quotation #{selected.id}</h2>
      <p>{selected.customer_name} · {selected.status}</p>
      <p>{selected.event_type} · {selected.event_date} · {selected.location}</p>
      {selected.package_name && <p>Package {selected.package_name}</p>}
      <p>Agreed amount {currency.format(selected.agreed_amount)} · Valid until {selected.valid_until}</p>
      {selected.terms && <p style={{ whiteSpace: "pre-line" }}>{selected.terms}</p>}
      {selected.booking_id && <p>Booking #{selected.booking_id}</p>}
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
    </div> : <div className="table-wrap">
      <table><thead><tr><th>Quotation</th><th>Customer</th><th>Event date</th><th>Agreed amount</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>{rows.map((row) => <tr key={row.id}>
          <td>#{row.id}</td><td>{row.customer_name}</td><td>{row.event_date}</td>
          <td>{currency.format(row.agreed_amount)}</td><td>{row.status}</td>
          <td><button disabled={busy} onClick={() => run(() => open(row.id))}>View</button></td>
        </tr>)}</tbody></table>
      {!rows.length && <p>No quotations yet.</p>}
      {next && <button disabled={busy} onClick={() => run(() => load(next))}>Load older quotations</button>}
    </div>}
  </section>;
}
