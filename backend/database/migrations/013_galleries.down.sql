DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM photo_galleries) OR EXISTS (SELECT 1 FROM album_proofs)
    OR EXISTS (SELECT 1 FROM studio_settings WHERE photo_downloads_enabled OR photo_selection_enabled OR album_approval_enabled) THEN
    RAISE EXCEPTION 'Gallery or album proof data exists. Retain the migration during application rollback.';
  END IF;
END;
$$;
DROP TABLE album_proofs;
DROP TABLE gallery_photos;
DROP TABLE photo_galleries;
ALTER TABLE studio_settings DROP COLUMN photo_downloads_enabled,
  DROP COLUMN photo_selection_enabled, DROP COLUMN album_approval_enabled;
