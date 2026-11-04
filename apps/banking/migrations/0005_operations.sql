CREATE TABLE settlement_quarantine (
  digest text PRIMARY KEY,
  payment_id uuid NOT NULL,
  source text NOT NULL CHECK (source IN ('CALLBACK', 'INQUIRY', 'EXPORT')),
  reason text NOT NULL,
  event_id uuid,
  evidence jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX settlement_quarantine_recorded ON settlement_quarantine (recorded_at DESC, digest);

CREATE TABLE work_redrives (
  id uuid PRIMARY KEY,
  work_id uuid NOT NULL REFERENCES outbox(id),
  actor text NOT NULL,
  reason text NOT NULL,
  previous_attempts integer NOT NULL CHECK (previous_attempts >= 0),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX payments_overdue_hold ON payments (accept_until, id) WHERE status = 'AWAITING_UNIVERSITY';
CREATE INDEX outbox_stalled ON outbox (next_attempt_at, id) WHERE status = 'STALLED';

CREATE TABLE reconciliation_pages (
  id uuid PRIMARY KEY,
  actor text NOT NULL,
  input_cursor text,
  next_cursor text,
  matched integer NOT NULL,
  quarantined integer NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
