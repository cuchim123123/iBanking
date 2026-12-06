-- Database owners opt in only on disposable fixtures using ALTER DATABASE.
-- Read the persistent database setting. A session SET cannot enable these operations.
CREATE FUNCTION account_fixture_admin_enabled() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_db_role_setting AS settings
    JOIN pg_catalog.pg_database AS db ON db.oid = settings.setdatabase
    WHERE db.datname = current_database() AND settings.setrole = 0
      AND 'ibanking.fixture_admin_enabled=on' = ANY(settings.setconfig)
  )
$$;

ALTER TABLE fund_reservations DROP CONSTRAINT fund_reservations_account_id_fkey;
ALTER TABLE fund_reservations ADD CONSTRAINT fund_reservations_account_id_fkey
  FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE RESTRICT;
ALTER TABLE account_operations DROP CONSTRAINT account_operations_account_id_fkey;
ALTER TABLE account_operations ADD CONSTRAINT account_operations_account_id_fkey
  FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE RESTRICT;

CREATE FUNCTION guard_account_fixture_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' OR TG_TABLE_NAME IN ('fund_reservations', 'account_operations') THEN
    RAISE EXCEPTION USING ERRCODE = 'P0F02', MESSAGE = 'Financial records cannot be erased';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.posted_balance_vnd = OLD.posted_balance_vnd
      OR (NEW.posted_balance_vnd < OLD.posted_balance_vnd
        AND OLD.posted_balance_vnd - NEW.posted_balance_vnd = OLD.reserved_vnd - NEW.reserved_vnd) THEN
      RETURN NEW;
    END IF;
  END IF;
  IF NOT account_fixture_admin_enabled() THEN
    RAISE EXCEPTION USING ERRCODE = 'P0F01', MESSAGE = 'Operation requires a disposable fixture database';
  END IF;
  IF TG_TABLE_NAME = 'accounts' THEN
    IF OLD.reserved_vnd <> 0
      OR EXISTS (SELECT 1 FROM fund_reservations WHERE account_id = OLD.id)
      OR EXISTS (
        SELECT 1 FROM account_operations
        WHERE account_id = OLD.id AND (TG_OP = 'DELETE' OR type IN ('RESERVE', 'CAPTURE', 'RELEASE'))
      ) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0F02', MESSAGE = 'Account has protected payment activity';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' THEN RETURN NEW; END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER customers_fixture_delete BEFORE DELETE ON customers
  FOR EACH ROW EXECUTE FUNCTION guard_account_fixture_mutation();
CREATE TRIGGER accounts_fixture_delete BEFORE DELETE ON accounts
  FOR EACH ROW EXECUTE FUNCTION guard_account_fixture_mutation();
CREATE TRIGGER accounts_fixture_balance BEFORE UPDATE OF posted_balance_vnd ON accounts
  FOR EACH ROW EXECUTE FUNCTION guard_account_fixture_mutation();
CREATE TRIGGER reservations_no_delete BEFORE DELETE ON fund_reservations
  FOR EACH ROW EXECUTE FUNCTION guard_account_fixture_mutation();
CREATE TRIGGER account_operations_no_delete BEFORE DELETE ON account_operations
  FOR EACH ROW EXECUTE FUNCTION guard_account_fixture_mutation();
CREATE TRIGGER account_watermarks_fixture_delete BEFORE DELETE ON account_watermarks
  FOR EACH ROW EXECUTE FUNCTION guard_account_fixture_mutation();
CREATE TRIGGER accounts_no_truncate BEFORE TRUNCATE ON accounts
  FOR EACH STATEMENT EXECUTE FUNCTION guard_account_fixture_mutation();
CREATE TRIGGER reservations_no_truncate BEFORE TRUNCATE ON fund_reservations
  FOR EACH STATEMENT EXECUTE FUNCTION guard_account_fixture_mutation();
CREATE TRIGGER account_operations_no_truncate BEFORE TRUNCATE ON account_operations
  FOR EACH STATEMENT EXECUTE FUNCTION guard_account_fixture_mutation();
CREATE TRIGGER account_watermarks_no_truncate BEFORE TRUNCATE ON account_watermarks
  FOR EACH STATEMENT EXECUTE FUNCTION guard_account_fixture_mutation();
