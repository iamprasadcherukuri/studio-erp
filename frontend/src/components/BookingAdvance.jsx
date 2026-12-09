import React from "react";
import { businessDate } from "../../../shared/business-date.mjs";
import { previewBookingPrice, previewPaymentDiscount } from "../services/booking-pricing";
import { formatMoney } from "../services/money";

export default function BookingAdvance({ booking, onChange, methods }) {
  const advance = booking.advance_payment;
  const pricing = previewBookingPrice(booking);
  let outstanding = "";
  if (pricing.agreed_amount) {
    try {
      outstanding = previewPaymentDiscount({ amount: advance?.amount }, pricing.agreed_amount).balance;
    } catch {
      // Keep the balance blank until the entered amount is valid.
    }
  }
  const totals = [
    ["Gross amount", pricing.agreed_amount ? booking.total_amount : ""],
    ["Discount", pricing.discount_amount],
    ["Agreed amount", pricing.agreed_amount],
    ["Advance payment", advance?.amount || "0"],
    ["Outstanding balance", outstanding],
  ];
  const change = (field) => (event) => onChange({ ...advance, [field]: event.target.value });

  return (
    <fieldset className="booking-advance">
      <legend>Payment summary</legend>
      <dl className="booking-advance-totals" aria-live="polite">
        {totals.map(([label, amount]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{amount === "" ? "—" : formatMoney(amount)}</dd>
          </div>
        ))}
      </dl>
      <label className="booking-advance-toggle">
        <input
          type="checkbox"
          checked={Boolean(advance)}
          onChange={(event) => onChange(event.target.checked
            ? { amount: "", method: "", date: businessDate(), reference: "", remarks: "", idempotency_key: booking.idempotency_key }
            : null)}
        />
        Collect advance payment
      </label>
      {advance && (
        <div className="form-grid">
          <label>Advance amount
            <input type="number" required min="0.01" step="0.01" max={pricing.agreed_amount || undefined}
              value={advance.amount} onChange={change("amount")} />
          </label>
          <label>Payment mode
            <select required value={advance.method} onChange={change("method")}>
              <option value="">Select payment mode</option>
              {methods.map((method) => <option key={method.entity_value_id} value={method.stored_value}>{method.value_name}</option>)}
            </select>
          </label>
          <label>Payment date
            <input type="date" required max={businessDate()} value={advance.date} onChange={change("date")} />
          </label>
          <label>Reference number
            <input maxLength={2000} value={advance.reference} onChange={change("reference")} />
          </label>
          <label className="wide">Remarks
            <textarea maxLength={2000} value={advance.remarks} onChange={change("remarks")} />
          </label>
        </div>
      )}
    </fieldset>
  );
}
