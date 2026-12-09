DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM portal_notifications) OR EXISTS (SELECT 1 FROM customer_support_requests)
    OR EXISTS (SELECT 1 FROM studio_settings WHERE email_notifications_enabled OR whatsapp_notifications_enabled OR NOT customer_registration_enabled)
    OR EXISTS (SELECT 1 FROM customer_portal_accounts WHERE notify_email OR notify_whatsapp_mobile IS NOT NULL) THEN
    RAISE EXCEPTION 'Portal communications data exists. Retain this migration during application rollback.';
  END IF;
END;
$$;
DROP TABLE customer_support_requests;
DROP TABLE portal_notification_deliveries;
DROP TABLE portal_notifications;
ALTER TABLE customer_portal_accounts DROP COLUMN notify_email, DROP COLUMN notify_whatsapp_mobile;
ALTER TABLE studio_settings DROP COLUMN email_notifications_enabled, DROP COLUMN whatsapp_notifications_enabled,
  DROP COLUMN customer_registration_enabled;
