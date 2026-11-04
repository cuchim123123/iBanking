CREATE SEQUENCE confirmation_export_position AS bigint;

ALTER TABLE confirmation_operations ADD COLUMN export_position bigint;
UPDATE confirmation_operations SET export_position = nextval('confirmation_export_position') WHERE result IS NOT NULL;

ALTER TABLE confirmation_operations ADD CONSTRAINT terminal_export_position
  CHECK ((outcome = 'QUEUED') = (export_position IS NULL));
CREATE UNIQUE INDEX terminal_export_by_bank ON confirmation_operations (bank_id, export_position)
  WHERE export_position IS NOT NULL;

CREATE FUNCTION publish_terminal_confirmation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.export_position IS NOT NULL THEN
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'A published University outcome is immutable';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.outcome <> 'QUEUED' THEN
    -- Allocate only while holding a bank-scoped lock through commit. A later visible
    -- position cannot leapfrog an earlier uncommitted terminal result for that bank.
    PERFORM pg_advisory_xact_lock(hashtextextended('tuition-export:' || NEW.bank_id, 0));
    NEW.export_position := nextval('confirmation_export_position');
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER publish_terminal_confirmation
  BEFORE INSERT OR UPDATE ON confirmation_operations
  FOR EACH ROW EXECUTE FUNCTION publish_terminal_confirmation();

CREATE TABLE work_redrives (
  id uuid PRIMARY KEY,
  work_id uuid NOT NULL REFERENCES work(id),
  actor text NOT NULL,
  reason text NOT NULL,
  previous_attempts integer NOT NULL CHECK (previous_attempts >= 0),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX university_work_stalled ON work (next_attempt_at, id) WHERE status = 'STALLED';
