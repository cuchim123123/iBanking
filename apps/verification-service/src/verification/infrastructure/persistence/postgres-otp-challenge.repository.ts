import type { PoolClient } from 'pg';
import { OtpChallenge, type OtpStatus } from '../../domain/entities/otp-challenge.entity';
import type {
  OtpChallengeRepositoryPort,
  OtpVerificationRecord,
} from '../../application/ports/otp-challenge.repository.port';

interface OtpChallengeRow {
  id: string;
  payment_id: string;
  payer_id: string;
  fingerprint: Buffer;
  status: string;
  failed_attempts: number;
  created_at: Date;
  expires_at: Date;
}

interface OtpVerificationRow {
  payment_id: string;
  code_hash: Buffer;
  result: string;
  verified_at: Date;
}

export class PostgresOtpChallengeRepository implements OtpChallengeRepositoryPort {
  constructor(private readonly client: PoolClient) {}

  async findByPaymentId(paymentId: string): Promise<OtpChallenge | null> {
    const { rows } = await this.client.query<OtpChallengeRow>(
      `SELECT id, payment_id, payer_id, fingerprint, status, failed_attempts, created_at, expires_at
       FROM otp_challenges
       WHERE payment_id = $1
       FOR UPDATE`,
      [paymentId],
    );

    if (rows.length === 0) {
      return null;
    }

    const row = rows[0];
    return OtpChallenge.reconstitute({
      id: row.id,
      paymentId: row.payment_id,
      payerId: row.payer_id,
      fingerprint: row.fingerprint,
      status: row.status as OtpStatus,
      failedAttempts: row.failed_attempts,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    });
  }

  async save(challenge: OtpChallenge): Promise<void> {
    const snapshot = challenge.toSnapshot();
    await this.client.query(
      `INSERT INTO otp_challenges (
        id, payment_id, payer_id, fingerprint, status, failed_attempts, created_at, expires_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (id) DO UPDATE SET
        status = EXCLUDED.status,
        failed_attempts = EXCLUDED.failed_attempts`,
      [
        snapshot.id,
        snapshot.paymentId,
        snapshot.payerId,
        snapshot.fingerprint,
        snapshot.status,
        snapshot.failedAttempts,
        snapshot.createdAt,
        snapshot.expiresAt,
      ],
    );
  }

  async recordVerification(paymentId: string, codeHash: Buffer, result: string): Promise<void> {
    await this.client.query(
      `INSERT INTO otp_verifications (payment_id, code_hash, result)
       VALUES ($1, $2, $3)
       ON CONFLICT (payment_id) DO NOTHING`,
      [paymentId, codeHash, result],
    );
  }

  async getVerification(paymentId: string): Promise<OtpVerificationRecord | null> {
    const { rows } = await this.client.query<OtpVerificationRow>(
      `SELECT payment_id, code_hash, result, verified_at
       FROM otp_verifications
       WHERE payment_id = $1`,
      [paymentId],
    );

    if (rows.length === 0) {
      return null;
    }

    return {
      paymentId: rows[0].payment_id,
      codeHash: rows[0].code_hash,
      result: rows[0].result,
      verifiedAt: rows[0].verified_at,
    };
  }
}
