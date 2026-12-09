export const businessTimeZone = "Asia/Kolkata";

const calendar = new Intl.DateTimeFormat("en-CA", {
  timeZone: businessTimeZone,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function businessDate(now = new Date()) {
  const parts = Object.fromEntries(calendar.formatToParts(now).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function displayBusinessDate(value, options = { day: "numeric", month: "short", year: "numeric" }) {
  if (!value) return "—";
  const instant = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(value + "T00:00:00Z")
    : new Date(value);
  return instant.toLocaleDateString("en-IN", { ...options, timeZone: businessTimeZone });
}

export function isCalendarDate(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !value.startsWith("0000") && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0, 10) === value;
}

export function displayBusinessTimestamp(value) {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: businessTimeZone,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}
