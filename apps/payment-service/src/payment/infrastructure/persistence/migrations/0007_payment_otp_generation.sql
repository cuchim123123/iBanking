ALTER TABLE payments ADD COLUMN otp_generation integer CHECK (otp_generation > 0);
