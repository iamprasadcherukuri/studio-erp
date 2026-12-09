import React, { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { businessDate as today } from "../../../shared/business-date.mjs";
import { api, message } from "../services/api";

export default function Reports({ Heading, ErrorBox, Table, Empty }) {
  const [type, setType] = useState("summary"),
    [from, setFrom] = useState(today().slice(0, 7) + "-01"),
    [to, setTo] = useState(today()),
    [data, setData] = useState([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [page, setPage] = useState(1),
    [total, setTotal] = useState(null),
    [totals, setTotals] = useState({}),
    [exporting, setExporting] = useState(false),
    [sorting, setSorting] = useState("");
  const [sort, direction] = sorting.split(":");
  const sortable = {
    receipts: ["date","customer","amount"], bookings: ["event_date","customer","agreed_amount"],
    outstanding: ["event_date","customer","outstanding"], expenses: ["date","category","amount"],
    albums: ["customer","expected_delivery","actual_delivery"], customers: ["name","bookings","booked_amount"],
  }[type] || [];
  const detailed = ["receipts","bookings","outstanding","expenses","albums","customers"].includes(type);
  useEffect(() => {
    let active = true;
    setBusy(true);
    setError("");
    api
      .get("/reports", { params: { type, from, to, page, sort: sort || undefined, direction } })
      .then((r) => {
        if (active) {
          setData(r.data.data);
          setTotal(r.data.total ?? null);
          setTotals(r.data.totals ?? {});
        }
      })
      .catch((e) => {
        if (active) {
          setData([]);
          setError(message(e));
        }
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [type, from, to, page, sort, direction]);
  async function exportCSV() {
    setExporting(true);
    try {
      const response = await api.get("/reports", { params: { type, from, to, format: "csv", sort: sort || undefined, direction }, responseType: "blob" });
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = "studio-" + type + "-" + from + "-" + to + ".csv";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(message(e));
    } finally {
      setExporting(false);
    }
  }
  return (
    <>
      <Heading
        eyebrow="SEE THE BIGGER PICTURE"
        title="Reports & insights"
        subtitle="Clear numbers. Confident decisions."
      >
        <button
          className="primary"
          disabled={!data.length || busy || !!error || exporting}
          onClick={exportCSV}
        >
          <Download size={17} />
          Export CSV
        </button>
      </Heading>
      <section className="card">
        <div className="toolbar">
          <label className="inline-label">
            Report
            <select value={type} onChange={(e) => { setPage(1); setSorting(""); setType(e.target.value); }}>
              {Object.entries({
                summary: "Cash summary",
                daily: "Daily receipts",
                monthly: "Monthly receipts",
                yearly: "Yearly receipts",
                receipts: "Payment receipts",
                bookings: "Bookings",
                outstanding: "Outstanding balances",
                expenses: "Expenses",
                categories: "Expense categories",
                albums: "Album deliveries",
                customers: "Customer history",
              }).map(([v, n]) => (
                <option value={v} key={v}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label className="inline-label">
            From
            <input
              type="date"
              required
              value={from}
              onChange={(e) => { setPage(1); setFrom(e.target.value); }}
            />
          </label>
          <label className="inline-label">
            To
            <input
              type="date"
              required
              value={to}
              onChange={(e) => { setPage(1); setTo(e.target.value); }}
            />
          </label>
          {detailed && (
            <label className="inline-label">
              Sort
              <select value={sorting} onChange={(event) => { setPage(1); setSorting(event.target.value); }}>
                <option value="">Default order</option>
                {sortable.flatMap((column) => ["asc", "desc"].map((order) => (
                  <option key={column + order} value={column + ":" + order}>
                    {column.replaceAll("_", " ")} ({order === "asc" ? "ascending" : "descending"})
                  </option>
                )))}
              </select>
            </label>
          )}
          <div className="preset-buttons">
            {["Month", "Year", "All time"].map((p) => (
              <button
                key={p}
                onClick={() => {
                  setPage(1);
                  setTo(today());
                  setFrom(
                    p === "Month"
                      ? today().slice(0, 7) + "-01"
                      : p === "Year"
                        ? today().slice(0, 4) + "-01-01"
                        : "2000-01-01",
                  );
                }}
              >
                {p}
              </button>
            ))}
          </div>
        </div>
        <ErrorBox error={error} />
        {busy ? (
          <div className="loading">Preparing report…</div>
        ) : data.length ? (
          <Table rows={data} keys={Object.keys(data[0])} />
        ) : (
          <Empty
            text="No data in this period"
            detail="Choose another date range or add records to your studio."
          />
        )}
        {detailed && total != null && !error && (
          <>
            {Object.keys(totals).length > 0 && <Table rows={[totals]} keys={Object.keys(totals)} />}
            <div className="pagination">
              <span>Page {page} ? {total} records</span>
              <div>
                <button disabled={page <= 1 || busy} onClick={() => setPage(page - 1)}>Previous</button>
                <button disabled={page * 20 >= total || busy} onClick={() => setPage(page + 1)}>Next</button>
              </div>
            </div>
          </>
        )}
      </section>
      <p className="help-text">
        Net cash balance = payments received − expenses paid in the selected
        period. It is a cash measure, not accounting profit. Bookings and
        outstanding reports use event dates; deliveries use actual delivery, or
        expected delivery when undelivered.
      </p>
    </>
  );
}