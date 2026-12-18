ALTER TABLE otp_verifications
  ADD COLUMN challenge_id uuid,
  ADD COLUMN challenge_generation integer,
  ADD CONSTRAINT otp_verifications_challenge_identity_check CHECK (
    (challenge_id IS NULL AND challenge_generation IS NULL)
    OR (challenge_id IS NOT NULL AND challenge_generation IS NOT NULL AND challenge_generation > 0)
  );
