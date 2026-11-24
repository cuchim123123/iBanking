import type { PoolClient } from 'pg';
import type {
  OtpDeliveryPayloadPort,
  StoredDeliveryPayload,
} from '../../application/ports/otp-delivery-payload.port';

export const DEFAULT_OTP_CLAIM_LEASE_MS = 10_000;

export class PostgresOtpDeliveryPayloadAdapter implements OtpDeliveryPayloadPort {
  constructor(private readonly client: PoolClient) {}

  async saveDeliveryPayload(
    paymentId: string,
    recipientEmail: string,
    encryptedOtp: Buffer,
    expiresAt: Date,
  ): Promise<void> {
    await this.client.query(
      `INSERT INTO otp_delivery_payloads (
        payment_id, recipient_email, encrypted_otp, expires_at
      ) VALUES ($1, $2, $3, $4)
      ON CONFLICT (payment_id) DO UPDATE
      SET recipient_email = $2,
          encrypted_otp = $3,
          expires_at = $4,
          claimed_at = NULL,
          lease_until = NULL,
          created_at = clock_timestamp()`,
      [paymentId, recipientEmail, encryptedOtp, expiresAt],
    );
  }

  async claimDeliveryPayload(
    paymentId: string,
    leaseDurationMs: number = DEFAULT_OTP_CLAIM_LEASE_MS,
  ): Promise<StoredDeliveryPayload | null> {
    const result = await this.client.query<{
      recipient_email: string;
      encrypted_otp: Buffer | null;
      expires_at: Date;
    }>(
      `UPDATE otp_delivery_payloads
       SET claimed_at = clock_timestamp(),
           lease_until = clock_timestamp() + ($2 || ' milliseconds')::interval
       WHERE payment_id = $1
         AND encrypted_otp IS NOT NULL
         AND expires_at > clock_timestamp()
         AND (lease_until IS NULL OR lease_until <= clock_timestamp())
       RETURNING recipient_email, encrypted_otp, expires_at`,
      [paymentId, Math.max(1, Math.floor(leaseDurationMs)).toString()],
    );

    const row = result.rows[0];
    if (!row || !row.encrypted_otp) {
      return null;
    }

    return {
      recipientEmail: row.recipient_email,
      encryptedOtp: row.encrypted_otp,
      expiresAt: row.expires_at,
    };
  }

  async scrubDeliveryPayload(paymentId: string): Promise<void> {
    await this.client.query(`DELETE FROM otp_delivery_payloads WHERE payment_id = $1`, [paymentId]);
  }
}
