ALTER TABLE studio_settings
  ADD COLUMN photo_downloads_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN photo_selection_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN album_approval_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE photo_galleries (
  id serial PRIMARY KEY,
  booking_id integer NOT NULL UNIQUE REFERENCES bookings(id),
  title text NOT NULL,
  shared_with integer REFERENCES customers(id),
  published_at timestamptz,
  created_by integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (published_at IS NULL OR shared_with IS NOT NULL)
);
CREATE TABLE gallery_photos (
  id serial PRIMARY KEY,
  gallery_id integer NOT NULL REFERENCES photo_galleries(id),
  storage_key text NOT NULL UNIQUE,
  thumbnail_key text NOT NULL UNIQUE,
  filename text NOT NULL,
  selected boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX gallery_photos_gallery_id_id_idx ON gallery_photos(gallery_id,id);
ALTER TABLE photo_galleries ADD COLUMN selected_at timestamptz;

CREATE TABLE album_proofs (
  id serial PRIMARY KEY,
  album_id integer NOT NULL REFERENCES albums(id),
  shared_with integer NOT NULL REFERENCES customers(id),
  storage_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Approved','Changes Requested','Superseded')),
  feedback text,
  responded_at timestamptz,
  created_by integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX album_proofs_album_id_id_idx ON album_proofs(album_id,id DESC);
CREATE UNIQUE INDEX album_proofs_one_pending_idx ON album_proofs(album_id) WHERE status='Pending';
