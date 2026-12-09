-- Retain existing stored codes, including any historical truncated codes.
ALTER TABLE customers ALTER COLUMN customer_code DROP EXPRESSION;
ALTER TABLE invoices ALTER COLUMN invoice_number DROP EXPRESSION;

CREATE FUNCTION assign_customer_code() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP = 'INSERT' THEN
  NEW.customer_code := 'CUS-' || lpad(NEW.id::text, greatest(5, length(NEW.id::text)), '0');
 ELSIF NEW.id IS DISTINCT FROM OLD.id OR NEW.customer_code IS DISTINCT FROM OLD.customer_code THEN
  RAISE EXCEPTION 'Customer identifiers are immutable' USING ERRCODE = '23514';
 END IF;
 RETURN NEW;
END;
$$;

CREATE FUNCTION assign_invoice_number() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP = 'INSERT' THEN
  NEW.invoice_number := 'INV-' || lpad(NEW.id::text, greatest(8, length(NEW.id::text)), '0');
 ELSIF NEW.id IS DISTINCT FROM OLD.id OR NEW.invoice_number IS DISTINCT FROM OLD.invoice_number THEN
  RAISE EXCEPTION 'Invoice identifiers are immutable' USING ERRCODE = '23514';
 END IF;
 RETURN NEW;
END;
$$;

CREATE TRIGGER assign_customer_code BEFORE INSERT OR UPDATE ON customers
 FOR EACH ROW EXECUTE FUNCTION assign_customer_code();
CREATE TRIGGER assign_invoice_number BEFORE INSERT OR UPDATE ON invoices
 FOR EACH ROW EXECUTE FUNCTION assign_invoice_number();

CREATE TABLE expense_submission_tombstones (
 idempotency_key uuid PRIMARY KEY,
 request_hash text NOT NULL,
 expense_id integer NOT NULL,
 deleted_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION retain_expense_submission() RETURNS trigger LANGUAGE plpgsql
 SET search_path FROM CURRENT AS $$
BEGIN
 IF OLD.idempotency_key IS NOT NULL THEN
  INSERT INTO expense_submission_tombstones(idempotency_key, request_hash, expense_id)
  VALUES (OLD.idempotency_key, OLD.request_hash, OLD.id);
 END IF;
 RETURN OLD;
END;
$$;

CREATE TRIGGER retain_expense_submission AFTER DELETE ON expenses
 FOR EACH ROW EXECUTE FUNCTION retain_expense_submission();

CREATE FUNCTION business_today() RETURNS date LANGUAGE sql STABLE AS $$
 SELECT (statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date
$$;
ALTER TABLE payments ALTER COLUMN date SET DEFAULT business_today();

ALTER TABLE packages ADD COLUMN active boolean NOT NULL DEFAULT true;
