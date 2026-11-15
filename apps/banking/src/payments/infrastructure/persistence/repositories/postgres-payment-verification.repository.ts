import { timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { VerifyOtpCommand } from '../../../application/commands/verify-otp/verify-otp.command';
import type { PaymentVerificationRepository } from '../../../application/ports/repositories/payment-verification.repository.port';
import { Payment } from '../../../domain/payment';
import type { AuthorizedTuition, PaymentStatus } from '../../../domain/payment.types';
import { otpFingerprint } from '../../messaging/otp-fingerprint';

export class PostgresPaymentVerificationRepository implements PaymentVerificationRepository {
  constructor(
    private readonly client: PoolClient,
    private readonly otpKey: string,
  ) {}

  async load({ data }: VerifyOtpCommand) {
    const {
      rows: [record],
    } = await this.client.query<
      Omit<AuthorizedTuition, 'amount'> & { status: PaymentStatus; failure_code: string | null }
    >(
      `SELECT p.status, p.failure_code, p.obligation_id AS "obligationId", p.amount_vnd::text AS "amountVnd",
       p.obligation_version AS version FROM payments p JOIN accounts a ON a.id = p.account_id
       WHERE p.id = $1 AND a.customer_id = $2 FOR UPDATE OF p`,
      [data.paymentId, data.payerId],
    );
    if (!record) return null;
    const challenge =
      record.status === 'PENDING_OTP' ? await this.lockChallenge(data.paymentId) : null;
    return {
      payment: Payment.reconstitute({
        id: data.paymentId,
        status: record.status,
        failureCode: record.failure_code,
        tuition: {
          obligationId: record.obligationId,
          amountVnd: record.amountVnd,
          version: record.version,
        },
        challenge: challenge && {
          id: challenge.id,
          status: challenge.status,
          expiresAt: challenge.expires_at,
          failedAttempts: challenge.failed_attempts,
        },
      }),
      matches:
        challenge !== null &&
        timingSafeEqual(challenge.fingerprint, otpFingerprint(this.otpKey, 'code', data.otp)),
    };
  }

  async save(payment: Payment): Promise<void> {
    const { id, status, failureCode, challenge } = payment.verificationState();
    if (!challenge) throw new Error('OTP transition has no challenge to persist');
    await this.client.query(
      'UPDATE otp_challenges SET status = $2, failed_attempts = $3 WHERE id = $1',
      [challenge.id, challenge.status, challenge.failedAttempts],
    );
    if (challenge.status !== 'ACTIVE') {
      await this.client.query('UPDATE otp_outbox SET encrypted_otp = NULL WHERE payment_id = $1', [
        id,
      ]);
    }
    if (status === 'PENDING_OTP') return;
    await this.client.query(
      `UPDATE payments SET status = $2, failure_code = $3,
       completed_at = CASE WHEN $2 IN ('EXPIRED', 'FAILED') THEN clock_timestamp() ELSE completed_at END
       WHERE id = $1`,
      [id, status, failureCode],
    );
  }

  private async lockChallenge(paymentId: string) {
    const {
      rows: [challenge],
    } = await this.client.query<{
      id: string;
      status: 'ACTIVE' | 'EXPIRED';
      fingerprint: Buffer;
      failed_attempts: number;
      expires_at: Date;
    }>(
      `SELECT id, status, fingerprint, failed_attempts, expires_at FROM otp_challenges
       WHERE payment_id = $1 AND status IN ('ACTIVE', 'EXPIRED') FOR UPDATE`,
      [paymentId],
    );
    return challenge ?? null;
  }
}
