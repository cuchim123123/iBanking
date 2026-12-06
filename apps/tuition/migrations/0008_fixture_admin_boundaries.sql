CREATE FUNCTION tuition_fixture_admin_enabled() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_db_role_setting AS settings
    JOIN pg_catalog.pg_database AS db ON db.oid = settings.setdatabase
    WHERE db.datname = current_database() AND settings.setrole = 0
      AND 'ibanking.fixture_admin_enabled=on' = ANY(settings.setconfig)
  )
$$;

-- Keep admissions independent of obligation row locks held by decision workers.
-- Serialize admission only with fixture operations targeting the same debt.
CREATE FUNCTION fence_confirmation_admission() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('tuition-fixture:' || (NEW.request_envelope->>'obligationId'), 0));
  RETURN NEW;
END;
$$;
CREATE TRIGGER confirmation_fence_admission BEFORE INSERT ON confirmation_operations
  FOR EACH ROW EXECUTE FUNCTION fence_confirmation_admission();

CREATE FUNCTION guard_tuition_fixture_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' OR TG_TABLE_NAME IN ('confirmation_operations', 'work', 'work_redrives') THEN
    RAISE EXCEPTION USING ERRCODE = 'P0F02', MESSAGE = 'Settlement and admission evidence cannot be erased';
  END IF;
  IF NOT tuition_fixture_admin_enabled() THEN
    RAISE EXCEPTION USING ERRCODE = 'P0F01', MESSAGE = 'Operation requires a disposable fixture database';
  END IF;
  IF TG_TABLE_NAME = 'obligations' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('tuition-fixture:' || OLD.id::text, 0));
    IF OLD.status = 'PAID' OR EXISTS (
      SELECT 1 FROM confirmation_operations WHERE request_envelope->>'obligationId' = OLD.id::text
    ) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0F02', MESSAGE = 'Tuition obligation has protected payment activity';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM obligations WHERE mssv = OLD.mssv) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0F02', MESSAGE = 'Student snapshot has tuition obligations';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER confirmation_no_delete BEFORE DELETE ON confirmation_operations
  FOR EACH ROW EXECUTE FUNCTION guard_tuition_fixture_delete();
CREATE TRIGGER work_no_delete BEFORE DELETE ON work
  FOR EACH ROW EXECUTE FUNCTION guard_tuition_fixture_delete();
CREATE TRIGGER work_redrive_no_delete BEFORE DELETE ON work_redrives
  FOR EACH ROW EXECUTE FUNCTION guard_tuition_fixture_delete();
CREATE TRIGGER obligation_fixture_delete BEFORE DELETE ON obligations
  FOR EACH ROW EXECUTE FUNCTION guard_tuition_fixture_delete();
CREATE TRIGGER snapshot_fixture_delete BEFORE DELETE ON student_snapshots
  FOR EACH ROW EXECUTE FUNCTION guard_tuition_fixture_delete();
CREATE TRIGGER confirmation_no_truncate BEFORE TRUNCATE ON confirmation_operations
  FOR EACH STATEMENT EXECUTE FUNCTION guard_tuition_fixture_delete();
CREATE TRIGGER settlement_no_truncate BEFORE TRUNCATE ON settlements
  FOR EACH STATEMENT EXECUTE FUNCTION guard_tuition_fixture_delete();
CREATE TRIGGER work_no_truncate BEFORE TRUNCATE ON work
  FOR EACH STATEMENT EXECUTE FUNCTION guard_tuition_fixture_delete();
CREATE TRIGGER work_redrive_no_truncate BEFORE TRUNCATE ON work_redrives
  FOR EACH STATEMENT EXECUTE FUNCTION guard_tuition_fixture_delete();
CREATE TRIGGER obligations_no_truncate BEFORE TRUNCATE ON obligations
  FOR EACH STATEMENT EXECUTE FUNCTION guard_tuition_fixture_delete();
CREATE TRIGGER snapshots_no_truncate BEFORE TRUNCATE ON student_snapshots
  FOR EACH STATEMENT EXECUTE FUNCTION guard_tuition_fixture_delete();

CREATE FUNCTION preserve_paid_obligation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'P0F02', MESSAGE = 'Paid tuition obligations are immutable';
END;
$$;
CREATE TRIGGER paid_obligations_immutable BEFORE UPDATE ON obligations
  FOR EACH ROW WHEN (OLD.status = 'PAID' AND NEW IS DISTINCT FROM OLD)
  EXECUTE FUNCTION preserve_paid_obligation();

-- The normal decision transaction inserts the immutable settlement and final outcome.
-- Verify both at commit, when the transaction has applied all of its writes.
CREATE FUNCTION ensure_paid_obligation_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM settlements s
    JOIN confirmation_operations o USING (bank_id, payment_id)
    WHERE s.obligation_id = NEW.id AND o.outcome = 'ACCEPTED'
      AND o.result->>'settlementId' = s.id::text
      AND o.request_envelope->>'obligationId' = NEW.id::text
  ) THEN
    RETURN NEW;
  END IF;
  IF NOT tuition_fixture_admin_enabled() THEN
    RAISE EXCEPTION USING ERRCODE = 'P0F01', MESSAGE = 'Manual PAID requires a disposable fixture database';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('tuition-fixture:' || NEW.id::text, 0));
  IF EXISTS (SELECT 1 FROM confirmation_operations WHERE request_envelope->>'obligationId' = NEW.id::text) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0F02', MESSAGE = 'Tuition obligation has protected payment activity';
  END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER paid_requires_evidence
  AFTER UPDATE OF status ON obligations DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.status = 'OPEN' AND NEW.status = 'PAID')
  EXECUTE FUNCTION ensure_paid_obligation_evidence();
CREATE CONSTRAINT TRIGGER paid_insert_requires_evidence
  AFTER INSERT ON obligations DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.status = 'PAID') EXECUTE FUNCTION ensure_paid_obligation_evidence();
