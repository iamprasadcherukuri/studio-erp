export const migrationVersions = [
  "001_invoices_equipment",
  "002_payment_reversals",
  "003_receipt_design",
  "004_master_management",
  "005_staff_details",
  "006_customer_title_gender",
  "007_payment_discounts",
  "008_audit_fixes",
  "009_stabilization",
  "010_website_enquiries",
  "011_quotations",
  "012_customer_portal",
  "013_galleries",
  "014_online_payments",
  "015_portal_communications",
];


// Existing installations may already have text-compatible optional customer fields.
export function normalizeMigration(version, sql) {
  if (version !== "006_customer_title_gender") return sql;
  return sql
  .replace("ADD COLUMN title TEXT", "ADD COLUMN IF NOT EXISTS title TEXT")
  .replace("ADD COLUMN gender TEXT", "ADD COLUMN IF NOT EXISTS gender TEXT")
  + `
DO $customer_details_types$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_attribute
   WHERE attrelid='customers'::regclass AND attname IN ('title','gender')
     AND NOT attisdropped AND (atttypid NOT IN ('text'::regtype,'varchar'::regtype) OR attgenerated<>'')) THEN
  RAISE EXCEPTION 'Existing customer title/gender columns must be text or varchar and not generated. No data changed.';
 END IF;
END;$customer_details_types$;
`;
}
