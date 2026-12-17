ALTER TABLE email_deliveries
  ADD COLUMN job_attempt integer CHECK (job_attempt > 0);
