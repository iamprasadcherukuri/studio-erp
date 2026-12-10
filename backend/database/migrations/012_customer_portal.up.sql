ALTER TABLE studio_settings ADD COLUMN customer_portal_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE customer_portal_accounts (
  customer_id integer PRIMARY KEY REFERENCES customers(id),
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash text,
  invitation_hash text UNIQUE,
  invitation_expires_at timestamptz,
  active boolean NOT NULL DEFAULT true,
  password_version integer NOT NULL DEFAULT 0,
  CHECK ((invitation_hash IS NULL) = (invitation_expires_at IS NULL))
);

CREATE INDEX bookings_customer_id_id_idx ON bookings(customer_id,id DESC);
