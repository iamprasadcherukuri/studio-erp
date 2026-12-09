DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM enquiries)
    OR EXISTS (SELECT 1 FROM packages WHERE website_published)
    OR EXISTS (SELECT 1 FROM studio_settings WHERE website_enabled OR online_enquiries_enabled
      OR package_prices_visible OR website_content <> '{}') THEN
    RAISE EXCEPTION 'Website or enquiry data exists. Retain this migration when rolling back application code.';
  END IF;
END;
$$;
DROP TABLE enquiries;
ALTER TABLE packages DROP COLUMN website_published;
ALTER TABLE studio_settings DROP COLUMN website_enabled, DROP COLUMN online_enquiries_enabled,
  DROP COLUMN package_prices_visible, DROP COLUMN website_content;
