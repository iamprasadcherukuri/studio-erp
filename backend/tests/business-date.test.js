import assert from "node:assert/strict";
import test from "node:test";
import { businessDate, displayBusinessDate } from "../../shared/business-date.mjs";

test("business dates roll over at 18:30 UTC at month and year end", () => {
  assert.equal(businessDate(new Date("2024-02-29T18:29:59Z")), "2024-02-29");
  assert.equal(businessDate(new Date("2024-02-29T18:30:00Z")), "2024-03-01");
  assert.equal(businessDate(new Date("2025-12-31T18:29:59Z")), "2025-12-31");
  assert.equal(businessDate(new Date("2025-12-31T18:30:00Z")), "2026-01-01");
  assert.equal(displayBusinessDate("2025-12-31T18:30:00Z"), displayBusinessDate("2026-01-01"));
  assert.notEqual(displayBusinessDate("2025-12-31"), displayBusinessDate("2026-01-01"));
});
