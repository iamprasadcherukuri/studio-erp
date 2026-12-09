DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM quotations) THEN
    RAISE EXCEPTION 'Quotation records exist. Retain this migration when rolling back application code.';
  END IF;
END;
$$;
DROP TABLE quotations;
