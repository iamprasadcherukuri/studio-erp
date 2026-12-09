ALTER TABLE studio_settings
  ADD COLUMN website_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN online_enquiries_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN package_prices_visible boolean NOT NULL DEFAULT false,
  ADD COLUMN website_content jsonb NOT NULL DEFAULT '{}';
ALTER TABLE packages ADD COLUMN website_published boolean NOT NULL DEFAULT false;

CREATE TABLE enquiries (
  id serial PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL,
  mobile text NOT NULL,
  event_date date,
  message text NOT NULL,
  status text NOT NULL DEFAULT 'New' CHECK (status IN ('New', 'Contacted', 'Closed')),
  source text NOT NULL CHECK (source IN ('Website', 'Staff')),
  created_at timestamptz NOT NULL DEFAULT now()
);
