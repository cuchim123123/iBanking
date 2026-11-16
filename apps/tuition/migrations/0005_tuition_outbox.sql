CREATE TABLE outbox_events (
  id uuid PRIMARY KEY,
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  aggregate_version bigint NOT NULL,
  event_type text NOT NULL,
  topic text NOT NULL,
  partition_key text NOT NULL,
  payload jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (aggregate_type, aggregate_id, aggregate_version, event_type)
);

CREATE INDEX tuition_outbox_occurred_idx ON outbox_events (occurred_at);

CREATE TABLE debezium_heartbeat (
  id integer PRIMARY KEY,
  ts timestamptz NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO debezium_heartbeat (id, ts)
VALUES (1, clock_timestamp())
ON CONFLICT (id) DO NOTHING;
