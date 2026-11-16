import { timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import { appendOutboxEvent, pgOutboxRunner } from '../../../../database/outbox-event.writer';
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
      `SELECT p.status, p.failure_code, p.obligation_id AS "obligationId", p.mssv AS "studentId",
       p.amount_vnd::text AS "amountVnd", p.obligation_version AS version
       FROM payments p JOIN accounts a ON a.id = p.account_id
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
          ...(record.studentId ? { studentId: record.studentId } : {}),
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
    const {
      rows: [updated],
    } = await this.client.query<{
      version: number;
      obligationId: string;
      amountVnd: string;
      payerId: string | null;
      completedAtUs: string;
    }>(
      `UPDATE payments p
       SET status = $2,
           failure_code = $3,
           version = p.version + 1,
           completed_at = CASE WHEN $2 IN ('EXPIRED', 'FAILED') THEN clock_timestamp() ELSE p.completed_at END
       FROM accounts a
       WHERE p.id = $1
         AND p.account_id = a.id
       RETURNING p.version AS version,
                 p.obligation_id::text AS "obligationId",
                 p.amount_vnd::text AS "amountVnd",
                 a.customer_id::text AS "payerId",
                 to_char(COALESCE(p.completed_at, clock_timestamp()) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "completedAtUs"`,
      [id, status, failureCode],
    );
    if (!updated?.payerId) {
      throw new Error(`Payment ${id} is missing payer linkage while recording verification outbox`);
    }

    const payerId = updated.payerId;
    const runner = pgOutboxRunner(this.client);
    const aggregateVersion = Number(updated.version);

    if (status === 'PROCESSING') {
      await appendOutboxEvent(runner, {
        eventType: 'banking.payment.otp-verified.v1',
        aggregateType: 'Payment',
        aggregateId: id,
        aggregateVersion,
        payerId,
        buildPayload: (occurredAtUs) => ({
          paymentId: id,
          payerId,
          status: 'PROCESSING',
          verifiedAt: occurredAtUs,
        }),
      });
      return;
    }

    if (status === 'FAILED') {
      await appendOutboxEvent(runner, {
        eventType: 'banking.payment.failed.v1',
        aggregateType: 'Payment',
        aggregateId: id,
        aggregateVersion,
        payerId,
        buildPayload: () => ({
          paymentId: id,
          payerId,
          obligationId: updated.obligationId,
          amountVnd: updated.amountVnd,
          status: 'FAILED',
          failureCode: failureCode ?? 'OTP_FAILED',
          releasedHold: false,
          completedAt: updated.completedAtUs,
        }),
      });
      return;
    }

    if (status === 'EXPIRED') {
      await appendOutboxEvent(runner, {
        eventType: 'banking.payment.expired.v1',
        aggregateType: 'Payment',
        aggregateId: id,
        aggregateVersion,
        payerId,
        buildPayload: () => ({
          paymentId: id,
          payerId,
          obligationId: updated.obligationId,
          status: 'EXPIRED',
          completedAt: updated.completedAtUs,
        }),
      });
    }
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
