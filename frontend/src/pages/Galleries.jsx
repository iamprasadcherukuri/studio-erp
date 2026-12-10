import { useEffect, useState } from "react";
import CustomerSearchSelect from "../components/CustomerSearchSelect";
import { api, message } from "../services/api";

const accepted = "image/jpeg,image/png,image/webp";
const photoSettings = {
  photo_downloads_enabled: "Photo downloads",
  photo_selection_enabled: "Photo selection",
  album_approval_enabled: "Album approval",
};

function PhotoGrid({ photos, photoActions }) {
  return <div className="website-grid gallery-grid">{photos.map((photo) => <article key={photo.id}>
    <img src={photo.thumbnail_url} alt={photo.filename} loading="lazy" referrerPolicy="no-referrer" />
    {photoActions(photo)}
  </article>)}</div>;
}

export function GalleryManagement({ isAdmin }) {
  const [galleries, setGalleries] = useState({ data: [], next: null });
  const [selected, setSelected] = useState(null);
  const [bookingId, setBookingId] = useState("");
  const [title, setTitle] = useState("");
  const [photos, setPhotos] = useState({ data: [], next: null });
  const [albums, setAlbums] = useState([]);
  const [flags, setFlags] = useState(null);
  const [showAdd, setShowAdd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");

  async function list(before) {
    const { data } = await api.get("/gallery-management", { params: { before } });
    setGalleries((previous) => before ? { ...data, data: [...previous.data, ...data.data] } : data);
    return data.data;
  }
  async function run(action) {
    setBusy(true);
    setFeedback("");
    try { await action(); }
    catch (error) { setFeedback(message(error)); }
    finally { setBusy(false); }
  }
  async function loadPhotos(id, after) {
    const { data } = await api.get("/gallery-management/" + id + "/photos", { params: { after } });
    setPhotos((previous) => after ? { ...data, data: [...previous.data, ...data.data] } : data);
  }
  async function loadAlbums(id) {
    const { data } = await api.get("/gallery-management/bookings/" + id + "/albums");
    setAlbums(data);
  }
  async function open(gallery) {
    await Promise.all([loadPhotos(gallery.id), loadAlbums(gallery.booking_id)]);
    setSelected(gallery);
    setShowAdd(false);
  }
  useEffect(() => {
    run(async () => {
      await list();
      if (isAdmin) {
        const { data } = await api.get("/customer-portal-management");
        setFlags(Object.fromEntries(Object.keys(photoSettings).map((key) => [key, data[key]])));
      }
    });
  }, [isAdmin]);
  const upload = (path, file, filename) => api.post(path, file, {
    headers: { "Content-Type": file.type }, params: filename ? { filename: file.name } : undefined,
  });

  return <section className="erp-module">
    <header className="erp-module-heading">
      <h1>Photo Galleries</h1>
      {!selected && <button className={showAdd ? undefined : "primary"} disabled={busy}
        onClick={() => setShowAdd(!showAdd)}>{showAdd ? "Close" : "Add gallery"}</button>}
    </header>
    {feedback && <p role="status">{feedback}</p>}
    {!selected && flags && <fieldset disabled={busy}><legend>Customer photo and album access</legend>
      {Object.entries(photoSettings).map(([key, label]) => <label className="website-actions" key={key}>
        <input type="checkbox" checked={flags[key]} onChange={(event) => {
          const updated = { ...flags, [key]: event.target.checked };
          run(async () => {
            const { data } = await api.put("/gallery-management/settings", updated);
            setFlags(data);
          });
        }} />{label}
      </label>)}
    </fieldset>}
    {selected ? <>
      <button disabled={busy} onClick={() => { setSelected(null); run(() => list()); }}>Back to galleries</button>
      <h2>{selected.title}</h2>
      <p>Booking #{selected.booking_id} · {selected.published_at ? "Published" : "Unpublished"}</p>
      {selected.selected_at && <p>Customer submitted {selected.selected_count} selected photos.</p>}
      <button disabled={busy} onClick={() => run(async () => {
        const { data } = await api.patch("/gallery-management/" + selected.id + "/publication", { published: !selected.published_at });
        setSelected({ ...selected, ...data });
      })}>{selected.published_at ? "Unpublish gallery" : "Publish gallery"}</button>
      <label className="website-form">Upload photos (JPEG, PNG or WebP, up to 12 MB each)
        <input type="file" accept={accepted} multiple disabled={busy} onChange={(event) => {
          const input = event.currentTarget;
          const files = Array.from(input.files);
          input.value = "";
          if (!files.length) return;
          run(async () => {
            let uploaded = 0;
            try {
              for (const file of files) {
                await upload("/gallery-management/" + selected.id + "/photos", file, true);
                uploaded += 1;
              }
              setFeedback(uploaded + " photos uploaded.");
            } catch (error) {
              setFeedback(uploaded + " of " + files.length + " photos uploaded. " + message(error));
            } finally {
              await loadPhotos(selected.id);
            }
          });
        }} />
      </label>
      <PhotoGrid photos={photos.data} photoActions={(photo) => <p>{photo.filename}{photo.selected && " · Selected"}</p>} />
      {photos.next && <button disabled={busy} onClick={() => run(() => loadPhotos(selected.id, photos.next))}>Load more photos</button>}
      <h2>Album proofs</h2>
      {!albums.length && <p>No albums are linked to this booking.</p>}
      {albums.map((album) => <div className="website-form" key={album.id}>
        <p>{album.album_type} · {album.size} · {album.status}</p>
        {album.proof_status && <p>{album.proof_status}{album.feedback && " · " + album.feedback}</p>}
        {["Design", "Customer Approval"].includes(album.status) && <label>Publish proof image
          <input type="file" accept={accepted} disabled={busy} onChange={(event) => {
            const file = event.target.files[0];
            event.target.value = "";
            if (file) run(async () => {
              await upload("/gallery-management/albums/" + album.id + "/proofs", file, false);
              await loadAlbums(selected.booking_id);
            });
          }} />
        </label>}
      </div>)}
    </> : <>
      {showAdd ? <form className="website-form" onSubmit={(event) => {
        event.preventDefault();
        run(async () => {
          const { data } = await api.post("/gallery-management", { booking_id: bookingId, title });
          const rows = await list();
          await open(rows.find((row) => row.id === data.id) || data);
          setBookingId("");
          setTitle("");
        });
      }}>
        <CustomerSearchSelect id="gallery-booking" kind="bookings" fieldLabel="Search booking" value={bookingId} onChange={setBookingId} />
        <label>Gallery title<input required minLength={2} maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
        <button className="primary" disabled={busy || !bookingId}>Create gallery</button>
      </form> : <div className="table-wrap"><table>
        <thead><tr><th>Gallery</th><th>Booking</th><th>Customer</th><th>Photos</th><th>Selected</th><th>Publication</th><th>Actions</th></tr></thead>
        <tbody>{galleries.data.map((gallery) => <tr key={gallery.id}>
          <td>{gallery.title}</td><td>#{gallery.booking_id}</td><td>{gallery.customer_name}</td>
          <td>{gallery.photo_count}</td><td>{gallery.selected_count}</td>
          <td><span className="erp-state" data-active={Boolean(gallery.published_at)}>{gallery.published_at ? "Published" : "Unpublished"}</span></td>
          <td><button disabled={busy} onClick={() => run(() => open(gallery))}>View</button></td>
        </tr>)}</tbody>
      </table>
      {galleries.next && <button disabled={busy} onClick={() => run(() => list(galleries.next))}>Load older galleries</button>}
      </div>}
    </>}
  </section>;
}

export function CustomerGallery({ bookingId, client }) {
  const [gallery, setGallery] = useState(null);
  const [selected, setSelected] = useState([]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const path = "/bookings/" + bookingId + "/gallery";
  async function run(action) {
    setBusy(true);
    setFeedback("");
    try { await action(); }
    catch (error) { setFeedback(error.response?.status === 404 ? "A gallery is not available for this booking yet." : message(error)); }
    finally { setBusy(false); }
  }
  async function load(after) {
    const { data } = await client.get(path, { params: { after } });
    setGallery((previous) => after ? { ...data, data: [...previous.data, ...data.data] } : data);
    if (!after) setSelected(data.selected_ids);
  }
  return <section className="website-form">
    <h3>Private photo gallery</h3>
    {!gallery ? <button disabled={busy} onClick={() => run(() => load())}>Open gallery</button> : <>
      <h4>{gallery.title}</h4>
      {gallery.selected_at && <p>Photo selection submitted.</p>}
      <PhotoGrid photos={gallery.data} photoActions={(photo) => <>
        {gallery.photo_selection_enabled && <label className="website-actions">
          <input type="checkbox" checked={selected.includes(photo.id)} disabled={busy || Boolean(gallery.selected_at)}
            onChange={(event) => setSelected((previous) => event.target.checked ?
              [...previous, photo.id] : previous.filter((value) => value !== photo.id))} /> Select {photo.filename}
        </label>}
        {gallery.photo_downloads_enabled && <button disabled={busy} onClick={() => run(async () => {
          const { data } = await client.get(path + "/photos/" + photo.id + "/download");
          const link = document.createElement("a");
          link.href = data.url;
          link.rel = "noreferrer";
          link.click();
        })}>Download {photo.filename}</button>}
      </>} />
      {gallery.next && <button disabled={busy} onClick={() => run(() => load(gallery.next))}>Load more photos</button>}
      {gallery.photo_selection_enabled && !gallery.selected_at && <div className="website-actions">
        {[false, true].map((submit) => <button key={String(submit)} disabled={busy || (submit && !selected.length)}
          onClick={() => run(async () => {
            await client.put(path + "/selection", { photo_ids: selected, submit });
            if (submit) setGallery((previous) => ({ ...previous, selected_at: new Date().toISOString() }));
            setFeedback(submit ? "Photo selection submitted." : "Photo selection saved.");
          })}>{submit ? "Submit final selection" : "Save selection"}</button>)}
      </div>}
    </>}
    <p role="status">{feedback}</p>
  </section>;
}

export function CustomerAlbumProof({ albumId, client }) {
  const [proof, setProof] = useState(null);
  const [note, setNote] = useState("");
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  async function run(action) {
    setBusy(true);
    setFeedback("");
    try { await action(); }
    catch (error) { setFeedback(error.response?.status === 404 ? "There is no proof available for review." : message(error)); }
    finally { setBusy(false); }
  }
  const path = "/albums/" + albumId;
  return <div className="website-form">
    {!proof ? <button disabled={busy} onClick={() => run(async () => {
      const { data } = await client.get(path + "/proof");
      setProof(data);
    })}>Open album proof</button> : <>
      <img src={proof.url} alt="Album design proof" loading="lazy" referrerPolicy="no-referrer" />
      <p>{proof.status}</p>
      {proof.status === "Pending" && <>
        <label>Requested changes<textarea value={note} maxLength={2000} onChange={(event) => setNote(event.target.value)} /></label>
        <div className="website-actions">{["Approved", "Changes Requested"].map((status) =>
          <button key={status} disabled={busy || (status === "Changes Requested" && !note.trim())} onClick={() => run(async () => {
            const { data } = await client.post(path + "/proofs/" + proof.id + "/response", {
              status, feedback: status === "Approved" ? "" : note,
            });
            setProof({ ...proof, status: data.status });
          })}>{status === "Approved" ? "Approve album design" : "Request changes"}</button>)}</div>
      </>}
    </>}
    <p role="status">{feedback}</p>
  </div>;
}
