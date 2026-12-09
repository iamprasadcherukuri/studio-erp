import { businessDate, isCalendarDate } from "../../shared/business-date.mjs";
import { z } from "zod";
const text = z.string().trim().min(1).max(500);
const optional = z
  .string()
  .trim()
  .max(2000)
  .nullish()
  .transform((v) => v || null);
const id = z.coerce.number().int().positive();
const optionalId = z.preprocess(
  (v) => (v === "" || v == null ? null : v),
  id.nullable(),
);
const money = z.coerce
  .number()
  .finite()
  .min(0)
  .max(9999999999.99)
  .refine(
    (v) => Math.abs(v * 100 - Math.round(v * 100)) < 0.0001,
    "Use at most two decimal places",
  );
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    isCalendarDate,
    "Invalid date",
  );
const optionalDate = z.preprocess(
  (v) => (v === "" || v == null ? null : v),
  date.nullable(),
);
export const passwordInput = z
  .string()
  .min(12)
  .max(72)
  .refine(
    (v) => Buffer.byteLength(v, "utf8") <= 72,
    "Password must be at most 72 UTF-8 bytes",
  );
const currentPassword = z
  .string()
  .min(1)
  .max(72)
  .refine(
    (v) => Buffer.byteLength(v, "utf8") <= 72,
    "Password must be at most 72 UTF-8 bytes",
  );
const mobile = z
  .string()
  .trim()
  .regex(/^[0-9]{10}$/, "Enter exactly 10 digits");
const optionalMobile = z.preprocess(
  (v) => (v == null || v === "" ? null : v),
  mobile.nullable(),
);
export const methods = ["Cash", "UPI", "Bank transfer", "Cheque"];
export const paymentMethods = [
  "Cash",
  "UPI",
  "Card",
  "Bank transfer",
  "Cheque",
];
export const stages = [
  "Pending",
  "Photo Selection",
  "Editing",
  "Design",
  "Customer Approval",
  "Printing",
  "Ready for Delivery",
  "Delivered",
];
export const schemas = {
  customers: z.object({
    title: optional.optional(),
    gender: optional.optional(),
    name: text,
    mobile,
    alternate_mobile: optionalMobile,
    email: z
      .union([z.email(), z.literal("")])
      .nullish()
      .transform((v) => v || null),
    address: optional,
  }),
  bookings: z.object({
    booking_discount_type: z.preprocess(
      (v) => (v == null ? undefined : v),
      z.enum(["NONE", "FIXED", "PERCENTAGE"]).optional(),
    ),
    booking_discount_value: z.preprocess(
      (v) => (v == null ? undefined : v),
      money.optional(),
    ),
    customer_id: id,
    event_type_id: id,
    package_id: optionalId,
    event_date: date,
    location: text,
    agreed_amount: money.optional(),
    total_amount: money.optional(),
    discount_type: z.enum(["NONE", "PERCENTAGE", "FIXED"]).optional(),
    discount_value: money.optional(),
    discount_amount: money.optional(),
    notes: optional,
    status: z.enum(["confirmed", "in progress", "completed", "cancelled"]),
    staff_ids: z.array(id).optional(),
  }),
  payments: z.object({
    payment_discount_type: z
      .enum(["NONE", "FIXED", "PERCENTAGE"])
      .default("NONE"),
    payment_discount_value: money.default(0),
    booking_id: id,
    date: date.refine((v) => v <= businessDate(), "Payment date cannot be in the future"),
    amount: money.refine((v) => v > 0, "Amount must be positive"),
    method: z.preprocess(
      (value) => (value === "Bank Transfer" ? "Bank transfer" : value),
      text,
    ),
    payment_type: z
      .enum(["Payment", "Advance", "Partial", "Installment", "Final"])
      .default("Payment"),
    reference: optional,
    remarks: optional,
    idempotency_key: z.uuid(),
  }),
  albums: z
    .object({
      booking_id: id,
      album_type: text,
      size: text,
      pages: z.coerce.number().int().min(1).max(1000),
      printing_cost: money,
      expected_delivery: optionalDate,
      actual_delivery: optionalDate.refine(
        (v) =>
          !v ||
          v <=
            businessDate(),
        "Actual delivery date cannot be in the future",
      ),
      status: z.enum(stages),
      acknowledgement: optional,
      notes: optional,
    })
    .refine(
      (v) =>
        v.status !== "Delivered" || (v.actual_delivery && v.acknowledgement),
      "Delivery date and acknowledgement are required for delivered albums",
    ),
  expenses: z.object({
    idempotency_key: z.preprocess(
      (v) => (v == null ? undefined : v),
      z.uuid().optional(),
    ),
    date: date.refine((v) => v <= businessDate(), "Expense date cannot be in the future"),
    category: text,
    description: text,
    amount: money.refine((v) => v > 0, "Amount must be positive"),
    method: z.enum(methods),
    booking_id: optionalId,
    remarks: optional,
  }),
  packages: z.object({
    name: text,
    amount: money,
    description: optional,
    package_type: optional.optional(),
  }),
  staff: z.object({
    name: text,
    mobile: optionalMobile,
    dob: date.refine(
      (v) =>
        v <=
        businessDate(),
      "Date of birth cannot be in the future",
    ),
    email: z.email().transform((v) => v.toLowerCase()),
    address: z.string().trim().min(1, "Address is required").max(2000),
  }),
  settings: z.object({
    name: text,
    phone: z.union([mobile, z.literal("")]),
    email: z.union([z.email(), z.literal("")]),
    address: z.string().max(2000),
    tagline: z.string().trim().max(120).optional(),
    signatory_name: z.string().trim().max(100).optional(),
    signatory_title: z.string().trim().max(100).optional(),
    receipt_footer: z.string().trim().max(300).optional(),
    logo_data_url: z.string().max(140000).nullable().optional(),
  }),
  users: z.object({
    name: text,
    email: z.email().transform((v) => v.toLowerCase()),
    password: passwordInput,
    role: z.enum(["admin", "staff"]),
  }),
  changePassword: z.object({
    current_password: currentPassword,
    new_password: passwordInput,
  }),
  resetPassword: z.object({ current_password: currentPassword }),
};
export function parse(kind, data) {
  return schemas[kind].parse(data);
}

const advancePayment = schemas.payments.pick({
  date: true, amount: true, method: true, reference: true, remarks: true, idempotency_key: true,
});
export const parseAdvancePayment = (data) => advancePayment.parse(data);
