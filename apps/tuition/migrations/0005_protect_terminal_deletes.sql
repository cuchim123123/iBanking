-- ==============================================================================
-- Tuition Service Database Migration 0005
-- Protects published terminal confirmation operations and settlements against
-- accidental or unauthorized DELETE / UPDATE mutations.
-- ==============================================================================

CREATE OR REPLACE FUNCTION publish_terminal_confirmation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.export_position IS NOT NULL THEN
      RAISE EXCEPTION 'A published University outcome is immutable and cannot be deleted';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.export_position IS NOT NULL THEN
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'A published University outcome is immutable';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.outcome <> 'QUEUED' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('tuition-export:' || NEW.bank_id, 0));
    NEW.export_position := nextval('confirmation_export_position');
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS publish_terminal_confirmation ON confirmation_operations;

CREATE TRIGGER publish_terminal_confirmation
  BEFORE INSERT OR UPDATE OR DELETE ON confirmation_operations
  FOR EACH ROW EXECUTE FUNCTION publish_terminal_confirmation();

CREATE OR REPLACE FUNCTION prevent_settlement_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Published University settlements are immutable and cannot be modified or deleted';
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'trg_settlements_immutable'
  ) THEN
    CREATE TRIGGER trg_settlements_immutable
      BEFORE UPDATE OR DELETE ON settlements
      FOR EACH ROW EXECUTE FUNCTION prevent_settlement_mutation();
  END IF;
END $$;
