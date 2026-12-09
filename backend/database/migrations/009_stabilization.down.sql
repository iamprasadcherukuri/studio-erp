DO $$ BEGIN
 RAISE EXCEPTION 'Rollback refused: migration 009 protects issued identifiers and deleted expense submissions. Use a forward correction or reconcile a verified backup in a separate database.';
END $$;
