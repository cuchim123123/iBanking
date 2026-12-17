-- Preserve payload_hash for v1 readers during rolling consumer upgrades.
ALTER TABLE consumer_inbox
  ADD COLUMN identity_hash bytea
  CHECK (identity_hash IS NULL OR octet_length(identity_hash) = 32);
