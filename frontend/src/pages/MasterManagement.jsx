import React, { useEffect, useState } from "react";
import { Check, ChevronRight, Pencil, Plus, Search } from "lucide-react";
import "./master-management.css";
import { api, message } from "../services/api";
import { masterCode } from "../../../shared/master-code.mjs";
export default function MasterManagement({
  ui: { Modal, ErrorBox },
  embedded = false,
}) {
  const [entities, setEntities] = useState([]),
    [selected, setSelected] = useState(""),
    [rows, setRows] = useState([]),
    [entitySearch, setEntitySearch] = useState(""),
    [search, setSearch] = useState(""),
    [status, setStatus] = useState("all"),
    [page, setPage] = useState(1),
    [total, setTotal] = useState(0),
    [loadingEntities, setLoadingEntities] = useState(true),
    [loading, setLoading] = useState(false),
    [confirm, setConfirm] = useState(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [form, setForm] = useState(null),
    [busy, setBusy] = useState(false),
    [revision, setRevision] = useState(0),
    [entityPage, setEntityPage] = useState(1),
    [entityTotal, setEntityTotal] = useState(0);
  const entity = entities.find((e) => String(e.entity_id) === String(selected));
  useEffect(() => {
    let alive = true;
    setLoadingEntities(true);
    const timer = setTimeout(async () => {
      try {
        const { data } = await api.get("/master/entities", {
          params: { search: entitySearch, page: entityPage, limit: 100 },
        });
        if (alive) {
          setEntities(data.data);
          setEntityTotal(data.total);
          setSelected((previous) =>
            data.data.some((e) => String(e.entity_id) === String(previous))
              ? previous
              : data.data[0]?.entity_id || "",
          );
        }
      } catch (e) {
        if (alive) setError(message(e));
      } finally {
        if (alive) setLoadingEntities(false);
      }
    }, 180);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [entitySearch, entityPage, revision]);
  useEffect(() => {
    let alive = true;
    setRows([]);
    if (!selected) {
      setLoading(false);
      setTotal(0);
      return;
    }
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const { data } = await api.get(`/master/entities/${selected}/values`, {
          params: { search, status, page, limit: 20 },
        });
        if (alive) {
          setRows(data.data);
          setTotal(data.total);
        }
      } catch (e) {
        if (alive) setError(message(e));
      } finally {
        if (alive) setLoading(false);
      }
    }, 180);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [selected, search, status, page, revision]);
  function selectEntity(id) {
    setSelected(id);
    setSearch("");
    setStatus("all");
    setPage(1);
    setError("");
    setNotice("");
  }
  function start(kind, row) {
    setError("");
    setNotice("");
    setForm({
      kind,
      id: row?.[kind === "entity" ? "entity_id" : "entity_value_id"],
      name: row?.[kind === "entity" ? "entity_name" : "value_name"] || "",
      code: row?.[kind === "entity" ? "entity_code" : "value_code"] || "",
      description: row?.description || "",
      display_order: row?.display_order || 0,
      is_active: row?.is_active ?? true,
    });
  }
  let code = "",
    codeError = "";
  try {
    code = form?.id ? form.code : masterCode(form?.name || "");
  } catch (e) {
    if (form?.name?.trim()) codeError = e.message;
  }
  async function save(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const isEntity = form.kind === "entity",
        path = form.id
          ? `/master/${isEntity ? "entities" : "values"}/${form.id}`
          : isEntity
            ? "/master/entities"
            : `/master/entities/${selected}/values`;
      const { data } = await api[form.id ? "put" : "post"](path, {
        name: form.name,
        description: form.description,
        display_order: Number(form.display_order),
        is_active: form.is_active,
      });
      if (isEntity) {
        setSelected(data.entity_id);
        setEntitySearch("");
        setPage(1);
        setSearch("");
        setStatus("all");
        setEntityPage(1);
      }
      setNotice(form.id ? "Changes saved." : `${form.name} added.`);
      setForm(null);
      setRevision((n) => n + 1);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function toggle(kind, row) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api.patch(
        `/master/${kind === "entity" ? "entities" : "values"}/${row[kind === "entity" ? "entity_id" : "entity_value_id"]}/status`,
        { is_active: !row.is_active },
      );
      setConfirm(null);
      setNotice(`${row.entity_name || row.value_name} ${row.is_active ? "deactivated" : "activated"}.`);
      setRevision((n) => n + 1);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  function changeStatus(kind, row) {
    setError("");
    setNotice("");
    if (row.is_active) setConfirm({ kind, row });
    else toggle(kind, row);
  }

  return (
    <section id="master-management" className="card master-management">
      {!embedded && <h2>Master Management</h2>}
      {!form && !confirm && <ErrorBox error={error} />}
      {notice && <div className="notice success" role="status"><Check size={16} />{notice}</div>}
      <div className="master-workspace">
        <aside className="master-categories" aria-label="Dropdown lists">
          <div className="master-heading">
            <h3>Dropdown lists</h3>
            <button type="button" className="icon-button" aria-label="Add list" title="Add list" onClick={() => start("entity")}><Plus size={17} /></button>
          </div>
          <label className="master-search">
            <Search size={15} aria-hidden="true" />
            <input aria-label="Find a dropdown list" placeholder="Find a list" value={entitySearch} onChange={(e) => {
              setEntitySearch(e.target.value);
              setEntityPage(1);
              setSearch("");
              setStatus("all");
              setPage(1);
            }} />
          </label>
          <div className="master-list" aria-busy={loadingEntities}>
            {entities.map((item) => (
              <button type="button" key={item.entity_id} className="master-list-button"
                aria-pressed={String(item.entity_id) === String(selected)}
                onClick={() => selectEntity(item.entity_id)}>
                <span>{item.entity_name}{!item.is_active && <small>Inactive</small>}</span>
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            ))}
            {!entities.length && <p role="status">{loadingEntities ? "Loading lists?" : "No lists match your search."}</p>}
          </div>
          {entityTotal > 100 && (
            <div className="master-pagination">
              <button disabled={entityPage === 1 || loadingEntities} onClick={() => setEntityPage((p) => p - 1)}>Previous lists</button>
              <button disabled={entityPage * 100 >= entityTotal || loadingEntities} onClick={() => setEntityPage((p) => p + 1)}>Next lists</button>
            </div>
          )}
        </aside>
        {entity && (
          <div className="master-detail">
            <div className="master-heading">
              <div>
                <h3>{entity.entity_name}</h3>
                {entity.description && <p>{entity.description}</p>}
                {!entity.is_active && <p>This list is inactive. Activate it to add options.</p>}
              </div>
              <div className="master-actions">
                <button onClick={() => start("entity", entity)}><Pencil size={14} /> Edit list</button>
                <button disabled={busy} onClick={() => changeStatus("entity", entity)}>{entity.is_active ? "Deactivate list" : "Activate list"}</button>
              </div>
            </div>
            <div className="master-filters">
              <label className="master-search">
                <Search size={15} aria-hidden="true" />
                <input aria-label="Search options" placeholder="Search options" value={search} onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }} />
              </label>
              <select aria-label="Master value status" value={status} onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}>
                <option value="all">All statuses</option>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
              <button className="primary" disabled={!entity.is_active} onClick={() => start("value")}><Plus size={16} /> Add option</button>
            </div>
            <div className="master-options" aria-busy={loading}>
              {loading ? <p role="status">Loading options?</p> : rows.length ? (
                <ul>
                  {rows.map((row) => (
                    <li key={row.entity_value_id}>
                      <div className="master-option-name">
                        <strong>{row.value_name}</strong>
                        <span>{row.description || row.value_code}</span>
                      </div>
                      <span className={`master-state ${row.is_active ? "is-active" : ""}`}>{row.is_active ? "Active" : "Inactive"}</span>
                      <div className="master-actions">
                        <button onClick={() => start("value", row)}><Pencil size={14} /> Edit</button>
                        <button disabled={busy} onClick={() => changeStatus("value", row)}>{row.is_active ? "Deactivate" : "Activate"}</button>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : <p role="status">{search || status !== "all" ? "No options match your filters." : "No options in this list yet."}</p>}
            </div>
            {total > 20 && (
              <div className="master-pagination">
                <span>Page {page} of {Math.ceil(total / 20)} ? {total} options</span>
                <button disabled={page === 1 || loading} onClick={() => setPage((p) => p - 1)}>Previous</button>
                <button disabled={page * 20 >= total || loading} onClick={() => setPage((p) => p + 1)}>Next</button>
              </div>
            )}
          </div>
        )}
      </div>
      {confirm && (
        <Modal title={`Deactivate ${confirm.row.entity_name || confirm.row.value_name}?`} close={() => !busy && setConfirm(null)}>
          <ErrorBox error={error} />
          <p>{confirm.kind === "entity" ? "Options in this list will be hidden from new selections." : "This option will be hidden from new selections."} Existing records keep their saved choices.</p>
          <div className="modal-footer">
            <button disabled={busy} onClick={() => setConfirm(null)}>Keep active</button>
            <button className="danger-button" disabled={busy} onClick={() => toggle(confirm.kind, confirm.row)}>Confirm deactivation</button>
          </div>
        </Modal>
      )}
      {form && (
        <Modal
          title={`${form.id ? "Edit" : "Add"} ${form.kind === "entity" ? "list" : "option"}`}
          close={() => !busy && setForm(null)}
        >
          <form onSubmit={save}>
            <ErrorBox error={error} />
            <div className="form-grid">
              {form.kind === "value" && (
                <label>
                  Dropdown list
                  <input readOnly value={entity?.entity_name || selected} />
                </label>
              )}
              <label>
                {form.kind === "entity" ? "List" : "Option"} name
                <input
                  autoFocus
                  required
                  maxLength={150}
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </label>
              <label>
                {form.id ? "Code" : "Generated code"}
                <input readOnly value={code} />
                {codeError && <small role="alert">{codeError}</small>}
              </label>
              <label>
                Description
                <textarea
                  maxLength={2000}
                  value={form.description}
                  onChange={(e) =>
                    setForm({ ...form, description: e.target.value })
                  }
                />
              </label>
              <label>
                Display order
                <small>Lower numbers appear first.</small>
                <input
                  type="number"
                  required
                  min="0"
                  max="2147483647"
                  step="1"
                  value={form.display_order}
                  onChange={(e) =>
                    setForm({ ...form, display_order: e.target.value })
                  }
                />
              </label>
              <label>
                Status
                <select
                  value={String(form.is_active)}
                  onChange={(e) =>
                    setForm({ ...form, is_active: e.target.value === "true" })
                  }
                >
                  <option value="true">Active</option>
                  <option value="false">Inactive</option>
                </select>
              </label>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                disabled={busy}
                onClick={() => setForm(null)}
              >
                Cancel
              </button>
              <button className="primary" disabled={busy || !code}>
                {busy ? "Saving…" : "Save changes"}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
