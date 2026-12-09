DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM online_payment_links) OR EXISTS (SELECT 1 FROM online_payment_refunds)
    OR EXISTS (SELECT 1 FROM studio_settings WHERE online_payments_enabled_by IS NOT NULL) THEN
    RAISE EXCEPTION 'Online payment data exists. Keep this migration during application rollback.';
  END IF;
END;
$$;
DROP TABLE online_payment_refunds;
DROP TABLE online_payment_links;
ALTER TABLE studio_settings DROP COLUMN online_payments_enabled_by;
