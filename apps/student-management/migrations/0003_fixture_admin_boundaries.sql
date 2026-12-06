CREATE FUNCTION guard_student_fixture_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_db_role_setting AS settings
    JOIN pg_catalog.pg_database AS db ON db.oid = settings.setdatabase
    WHERE db.datname = current_database() AND settings.setrole = 0
      AND 'ibanking.fixture_admin_enabled=on' = ANY(settings.setconfig)
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0F01', MESSAGE = 'Operation requires a disposable fixture database';
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER student_fixture_delete BEFORE DELETE ON students
  FOR EACH ROW EXECUTE FUNCTION guard_student_fixture_delete();
CREATE TRIGGER student_no_truncate BEFORE TRUNCATE ON students
  FOR EACH STATEMENT EXECUTE FUNCTION guard_student_fixture_delete();
