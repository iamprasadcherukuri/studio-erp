ALTER TABLE studio_settings ADD COLUMN online_payments_enabled_by integer REFERENCES users(id);

CREATE TABLE online_payment_links (
  id uuid PRIMARY KEY,
  booking_id integer NOT NULL REFERENCES bookings(id),
  customer_id integer NOT NULL REFERENCES customers(id),
  created_by integer NOT NULL REFERENCES users(id),
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 100 AND 999999999999),
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Posted','Review','Refunded')),
  gateway_link_id text UNIQUE,
  checkout_url text,
  gateway_payment_id text UNIQUE,
  captured_paise bigint,
  payment_id integer UNIQUE REFERENCES payments(id),
  review_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status='Posted') = (payment_id IS NOT NULL))
);
CREATE INDEX online_payment_links_booking_idx ON online_payment_links(booking_id,created_at DESC);
CREATE TABLE online_payment_refunds (
  gateway_refund_id text PRIMARY KEY,
  gateway_payment_id text NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 1 AND 999999999999),
  refund_date date NOT NULL,
  reversal_key uuid UNIQUE NOT NULL,
  reversal_id integer UNIQUE REFERENCES payment_reversals(id),
  review_reason text
);
CREATE INDEX online_payment_refunds_payment_idx ON online_payment_refunds(gateway_payment_id);
