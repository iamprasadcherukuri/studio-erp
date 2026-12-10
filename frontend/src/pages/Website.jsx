import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, message } from "../services/api";
import { websiteStarter } from "./website-starter.mjs";
import "./website.css";

const sections = {
  home: "Home", about: "About Us", services: "Services", portfolio: "Portfolio",
  packages: "Packages", gallery: "Client Gallery", testimonials: "Testimonials", enquiry: "Enquire", contact: "Contact",
};
const switches = {
  website_enabled: "Public website",
  online_enquiries_enabled: "Online enquiries",
  package_prices_visible: "Show package prices",
};
const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const blank = { title: "", body: "", images: [] };

function EnquiryForm({ submit }) {
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  return <form className="website-form" onSubmit={async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const body = Object.fromEntries(new FormData(form));
    setBusy(true);
    setFeedback("");
    try {
      await submit({ ...body, event_date: body.event_date || null });
      form.reset();
      setFeedback("Enquiry received.");
    } catch (error) {
      setFeedback(message(error));
    } finally {
      setBusy(false);
    }
  }}>
    <label>Name<input name="name" autoComplete="name" required minLength={2} maxLength={120} /></label>
    <label>Email<input name="email" autoComplete="email" type="email" required maxLength={254} /></label>
    <label>Phone<input name="mobile" autoComplete="tel" type="tel" required pattern="[+]?[0-9]{10,15}" /></label>
    <label>Event date<input name="event_date" type="date" /></label>
    <label>Tell us about your event<textarea name="message" required minLength={5} maxLength={2000} /></label>
    <button className="primary" disabled={busy}>Send enquiry</button>
    <p role="status">{feedback}</p>
  </form>;
}

export function PublicWebsite() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api.get("/public/website").then((result) => setData(result.data)).catch((err) =>
      setError(err.response?.status === 404 ? "The studio website is currently unavailable." : message(err)));
  }, []);
  if (!data) return <main className="studio-website"><div className="website-section">
    <p role="status">{error || "Opening website…"}</p><Link to="/">Staff sign in</Link>
  </div></main>;
  const { content, studio, packages, online_enquiries_enabled: canEnquire } = data;
  const brand = content.brand_name || studio.name;
  const hasContact = Boolean(studio.address || studio.phone || studio.email || content.whatsapp);
  const heroStyle = content.home?.images?.[0]
    ? { "--website-hero-image": `url("${new URL(content.home.images[0], window.location.href).href}")` }
    : undefined;
  const visible = Object.entries(sections).filter(([key]) => key !== "home" &&
    (content[key] || (key === "contact" && hasContact) || (key === "packages" && packages.length > 0) || (key === "enquiry" && canEnquire)) &&
    (key !== "gallery" || data.customer_portal_enabled));
  const hero = content.home?.images?.[0];
  return <main className="studio-website studio-public">
    <a className="website-skip-link" href="#main-content">Skip to content</a>
    <header className="website-header">
      <a href="#home">{brand}</a>
      <nav aria-label="Website"><a href="#home">Home</a>{visible.map(([key, label]) => <a key={key} href={"#" + key}>{label}</a>)}
        {data.customer_portal_enabled && <Link to="/customer">Customer login</Link>}
      </nav>
    </header>
    <section id="home" className="website-hero" aria-labelledby="website-title" style={heroStyle}>
      {hero && <div className="website-hero-image" aria-hidden="true" />}
      <div id="main-content"><p className="public-eyebrow">Saranya Events &amp; Photography</p><h1 id="website-title">{content.home?.title || brand}</h1><p>{content.home?.body}</p>
        <div className="website-hero-actions">
          {canEnquire && <a className="website-button" href="#enquiry">Book a shoot</a>}
          {content.portfolio?.images?.length > 0 && <a className="website-button website-button-secondary" href="#portfolio">View portfolio</a>}
        </div>
      </div>
    </section>
    {visible.map(([key, label]) => <section className="website-section" key={key} id={key}>
      <div className="public-section-heading"><div><span className="public-eyebrow">{label}</span><h2>{content[key]?.title || label}</h2></div>
        {content[key]?.body && (key === "services" ? <ul className="public-service-list">{content[key].body.split(/\r?\n/).filter(Boolean).map((service, index) => <li key={index}>{service}</li>)}</ul> : key === "testimonials" ? <blockquote>{content[key].body}</blockquote> : <p>{content[key].body}</p>)}
      </div>
      {content[key]?.images.length > 0 && <div className="website-grid">
        {content[key].images.map((url, index) =>
          <img key={index} src={url} alt={label + " photograph " + (index + 1)} loading="lazy" referrerPolicy="no-referrer" />)}
      </div>}
      {key === "gallery" && data.customer_portal_enabled && <Link className="website-button public-gallery-link" to="/customer">Open your client gallery <span aria-hidden="true">↗</span></Link>}
      {key === "packages" && <div className="website-grid">{packages.map((item) => <article key={item.name}>
        <h3>{item.name}</h3><p>{item.description}</p>
        {item.amount !== null && <strong>{money.format(item.amount)}</strong>}
        {canEnquire && <a className="package-enquiry-link" href="#enquiry" aria-label={`Enquire about ${item.name}`}>Enquire <span aria-hidden="true">↗</span></a>}
      </article>)}</div>}
      {key === "enquiry" && canEnquire && <EnquiryForm submit={(body) => api.post("/public/enquiries", body)} />}
      {key === "contact" && <address>
        {studio.address && <p>{studio.address}</p>}
        {studio.phone && <p><a href={"tel:" + studio.phone}>{studio.phone}</a></p>}
        {studio.email && <p><a href={"mailto:" + studio.email}>{studio.email}</a></p>}
        {content.whatsapp && <a className="website-button" href={"https://wa.me/" + content.whatsapp}>Chat on WhatsApp</a>}
      </address>}
    </section>)}
    <footer className="website-section public-footer"><div><strong>{brand}</strong><p>Photographs made to bring you back to the moment.</p></div><nav aria-label="Footer"><a href="#home">Home</a>{visible.map(([key, label]) => <a key={key} href={"#" + key}>{label}</a>)}{data.customer_portal_enabled && <Link to="/customer">Client gallery</Link>}<Link to="/">Staff sign in</Link></nav><a className="back-to-top" href="#home">Back to top ↑</a></footer>
  </main>;
}

export function WebsiteManagement() {
  const [settings, setSettings] = useState(null);
  const [feedback, setFeedback] = useState("");
  const [section, setSection] = useState("home");
  const [saving, setSaving] = useState(false);
  const [starterRevision, setStarterRevision] = useState(0);
  useEffect(() => {
    api.get("/website-management").then(({ data }) => setSettings(data)).catch((error) => setFeedback(message(error)));
  }, []);
  if (!settings) return <p role="status">{feedback || "Loading website settings…"}</p>;
  const { website_content: content, packages } = settings;
  const block = content[section] || blank;
  const updateContent = (key, value) => setSettings({ ...settings, website_content: { ...content, [key]: value } });
  return <form className="website-form erp-website-editor" onSubmit={async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      const { packages, ...body } = settings;
      await api.put("/website-management", {
        ...body,
        published_package_ids: packages.filter((row) => row.website_published).map((row) => row.id),
      });
      setFeedback("Website settings saved.");
    } catch (error) {
      setFeedback(message(error));
    } finally {
      setSaving(false);
    }
  }}>
    <header className="erp-module-heading">
      <h1>Website Management</h1><Link to="/website">Open public website</Link>
    </header>
    <fieldset disabled={saving}><legend>Features</legend>{Object.entries(switches).map(([key, label]) =>
      <label className="website-check" key={key}>
        <input type="checkbox" checked={settings[key]} onChange={(e) => setSettings({ ...settings, [key]: e.target.checked })} />{label}
      </label>)}</fieldset>
    <fieldset disabled={saving}><legend>Content</legend>
      <label>Public website name<input value={content.brand_name || ""} maxLength={120}
        onChange={(e) => updateContent("brand_name", e.target.value)} /></label>
      <button type="button" onClick={() => {
        const missing = Object.fromEntries(Object.entries(websiteStarter).filter(([key]) => !content[key]));
        setSettings({ ...settings, website_content: { ...missing, ...content } });
        if (missing[section]) setStarterRevision((version) => version + 1);
        setFeedback(Object.keys(missing).length ? "Starter content added to empty sections. Save to publish your changes." : "The starter sections already have content.");
      }}>Fill empty sections with starter content</button>
      <label>Section<select value={section} onChange={(e) => setSection(e.target.value)}>
        {Object.entries(sections).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>Heading<input value={block.title} maxLength={120} onChange={(e) => updateContent(section, { ...block, title: e.target.value })} /></label>
      <label>Body<textarea value={block.body} maxLength={4000} onChange={(e) => updateContent(section, { ...block, body: e.target.value })} /></label>
      <label>Photo URLs, one per line<textarea key={section + "|" + starterRevision}
        defaultValue={block.images.join("\n")} onChange={(e) =>
          updateContent(section, { ...block, images: e.target.value.split(/\r?\n/).map((url) => url.trim()).filter(Boolean) })} /></label>
      <label>WhatsApp number with country code<input value={content.whatsapp || ""} onChange={(e) => updateContent("whatsapp", e.target.value)} /></label>
    </fieldset>
    <fieldset disabled={saving}><legend>Published packages</legend>{packages.map((row) =>
      <label className="website-check" key={row.id}><input type="checkbox" disabled={!row.active && !row.website_published}
        checked={row.website_published} onChange={(e) => setSettings({ ...settings, packages: packages.map((item) =>
          item.id === row.id ? { ...item, website_published: e.target.checked } : item) })} />{row.name}</label>)}</fieldset>
    <button className="primary" disabled={saving}>Save website settings</button><p role="status">{feedback}</p>
  </form>;
}

export function Enquiries() {
  const [rows, setRows] = useState([]);
  const [next, setNext] = useState(null);
  const [selected, setSelected] = useState(null);
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  async function load(before) {
    setBusy(true);
    try {
      const { data } = await api.get("/enquiries", { params: { before } });
      setRows((previous) => before ? [...previous, ...data.data] : data.data);
      setNext(data.next);
    } catch (error) {
      setFeedback(message(error));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => { load(); }, []);
  return <section className="erp-module">
    <header className="erp-module-heading">
      <h1>Enquiries</h1>
      {selected ? <button onClick={() => setSelected(null)}>Back to enquiries</button> :
        <button className="primary" onClick={() => setSelected("new")}>Add enquiry</button>}
    </header>
    {feedback && <p role="status">{feedback}</p>}
    {selected === "new" ? <EnquiryForm submit={async (body) => {
      await api.post("/enquiries", body);
      setSelected(null);
      await load();
    }} /> : selected ? <div className="website-form">
      <h2>{selected.name}</h2><p>{selected.email} · {selected.mobile}</p>
      <p>{selected.event_date}</p><p>{selected.message}</p>
      <Link to={"/quotations?" + new URLSearchParams({
        enquiry_id: selected.id, event_date: selected.event_date || "",
      })}>Open linked quotations</Link>
      <label>Status<select disabled={busy} value={selected.status} onChange={async (event) => {
        setBusy(true);
        try {
          const { data } = await api.patch("/enquiries/" + selected.id, { status: event.target.value });
          setSelected(data);
          setRows((previous) => previous.map((row) => row.id === data.id ? data : row));
        } catch (error) {
          setFeedback(message(error));
        } finally {
          setBusy(false);
        }
      }}><option>New</option><option>Contacted</option><option>Closed</option></select></label>
    </div> : <div className="table-wrap">
      <table><thead><tr><th>Name</th><th>Event date</th><th>Source</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>{rows.map((row) => <tr key={row.id}><td>{row.name}</td><td>{row.event_date}</td>
          <td>{row.source}</td><td>{row.status}</td><td><button onClick={() => setSelected(row)}>View</button></td>
        </tr>)}</tbody></table>
      {!busy && !rows.length && <p>No enquiries yet.</p>}
      {next && <button disabled={busy} onClick={() => load(next)}>Load older enquiries</button>}
    </div>}
  </section>;
}
