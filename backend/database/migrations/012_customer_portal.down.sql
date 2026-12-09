DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM customer_portal_accounts)
    OR EXISTS (SELECT 1 FROM studio_settings WHERE customer_portal_enabled) THEN
    RAISE EXCEPTION 'Customer portal data exists. Retain this migration when rolling back application code.';
  END IF;
END;
$$;
DROP INDEX bookings_customer_id_id_idx;
DROP TABLE customer_portal_accounts;
ALTER TABLE studio_settings DROP COLUMN customer_portal_enabled;
