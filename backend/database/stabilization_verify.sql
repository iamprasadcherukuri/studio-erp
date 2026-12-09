BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path TO studio, public;

SELECT version, applied_at FROM schema_migrations ORDER BY version;
SELECT table_name, column_name, data_type, column_default
FROM information_schema.columns
WHERE table_schema = 'studio'
  AND (column_name IN ('date', 'created_at', 'customer_code', 'invoice_number', 'active')
       OR table_name = 'expense_submission_tombstones')
ORDER BY table_name, ordinal_position;
SELECT c.relname AS relation, p.conname, p.convalidated
FROM pg_constraint p JOIN pg_class c ON c.oid = p.conrelid
WHERE c.relnamespace = 'studio'::regnamespace ORDER BY c.relname, p.conname;
SELECT schemaname, tablename, indexname, indexdef FROM pg_indexes
WHERE schemaname = 'studio' ORDER BY tablename, indexname;
SELECT v.viewname, v.definition FROM pg_views v WHERE v.schemaname = 'studio';
SELECT c.relname AS relation, t.tgname, t.tgenabled, p.proname AS function_name
FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_proc p ON p.oid=t.tgfoid
WHERE c.relnamespace='studio'::regnamespace AND NOT t.tgisinternal ORDER BY c.relname,t.tgname;

WITH today AS (SELECT (statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date AS date)
SELECT 'payments' AS source, p.id, p.date FROM payments p, today t WHERE p.date > t.date
UNION ALL SELECT 'expenses', e.id, e.date FROM expenses e, today t WHERE e.date > t.date
UNION ALL SELECT 'payment_reversals', r.id, r.date FROM payment_reversals r JOIN payments p ON p.id=r.payment_id CROSS JOIN today t
WHERE r.date > t.date OR r.date < p.date
UNION ALL SELECT 'albums', a.id, a.actual_delivery FROM albums a, today t WHERE a.actual_delivery > t.date
ORDER BY 1,2;

-- Group possible duplicates without exposing names, emails or phone numbers.
WITH normalized AS (
 SELECT id, lower(btrim(regexp_replace(name,'[[:space:]]+',' ','g'))) AS name,
        lower(trim(email)) AS email, regexp_replace(mobile,'[^0-9]','','g') AS mobile,
        regexp_replace(alternate_mobile,'[^0-9]','','g') AS alternate
 FROM customers
), keys AS (
 SELECT id, 'name' AS kind, name AS value FROM normalized
 UNION ALL SELECT id, 'email', email FROM normalized
 UNION ALL SELECT id, 'phone', mobile FROM normalized
 UNION ALL SELECT id, 'phone', alternate FROM normalized
)
SELECT kind, array_agg(DISTINCT id ORDER BY id) AS customer_ids
FROM keys WHERE nullif(value, '') IS NOT NULL
GROUP BY kind, value HAVING count(DISTINCT id) > 1
ORDER BY kind, customer_ids;
ROLLBACK;
