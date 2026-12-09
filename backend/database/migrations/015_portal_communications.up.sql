ALTER TABLE studio_settings ADD COLUMN email_notifications_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN whatsapp_notifications_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN customer_registration_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE customer_portal_accounts ADD COLUMN notify_email boolean NOT NULL DEFAULT false,
  ADD COLUMN notify_whatsapp_mobile text CHECK (notify_whatsapp_mobile ~ '^[0-9]{10}$');

CREATE TABLE portal_notifications (
  id serial PRIMARY KEY,
  customer_id integer NOT NULL REFERENCES customers(id),
  title text NOT NULL,
  body text NOT NULL,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX portal_notifications_customer_idx ON portal_notifications(customer_id,id DESC);

CREATE TABLE portal_notification_deliveries (
  notification_id integer NOT NULL REFERENCES portal_notifications(id),
  channel text NOT NULL CHECK (channel IN ('Email','WhatsApp')),
  status text NOT NULL DEFAULT 'Queued' CHECK (status IN ('Queued','Sending','Sent','Failed','Skipped')),
  started_at timestamptz,
  completed_at timestamptz,
  provider_id text,
  PRIMARY KEY(notification_id,channel)
);
CREATE INDEX portal_notification_deliveries_queued_idx ON portal_notification_deliveries(notification_id) WHERE status='Queued';

CREATE TABLE customer_support_requests (
  id serial PRIMARY KEY,
  customer_id integer NOT NULL REFERENCES customers(id),
  booking_id integer REFERENCES bookings(id),
  subject text NOT NULL,
  message text NOT NULL,
  response text,
  resolved_by integer REFERENCES users(id),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((response IS NULL) = (resolved_at IS NULL)),
  CHECK ((resolved_by IS NULL) = (resolved_at IS NULL))
);
CREATE INDEX customer_support_requests_customer_idx ON customer_support_requests(customer_id,id DESC);
