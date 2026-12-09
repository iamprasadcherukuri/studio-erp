CREATE TABLE quotations (
  id serial PRIMARY KEY,
  enquiry_id integer REFERENCES enquiries(id),
  customer_id integer NOT NULL REFERENCES customers(id),
  event_type_id integer NOT NULL REFERENCES event_types(id),
  package_id integer REFERENCES packages(id),
  event_date date NOT NULL,
  location text NOT NULL,
  total_amount numeric(12,2) NOT NULL CHECK (total_amount >= 0),
  discount_type text NOT NULL CHECK (discount_type IN ('NONE', 'FIXED', 'PERCENTAGE')),
  discount_value numeric(12,2) NOT NULL CHECK (discount_value >= 0),
  agreed_amount numeric(12,2) NOT NULL CHECK (agreed_amount BETWEEN 0 AND total_amount),
  terms text NOT NULL DEFAULT '',
  valid_until date NOT NULL,
  status text NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft', 'Issued', 'Approved', 'Declined', 'Converted')),
  booking_id integer UNIQUE REFERENCES bookings(id),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((booking_id IS NOT NULL) = (status = 'Converted'))
);
CREATE INDEX quotations_customer_id_id_idx ON quotations (customer_id, id DESC);
CREATE INDEX quotations_enquiry_id_idx ON quotations (enquiry_id) WHERE enquiry_id IS NOT NULL;
