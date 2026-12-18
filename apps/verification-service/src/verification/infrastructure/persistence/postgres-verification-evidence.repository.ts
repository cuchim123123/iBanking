import type { Pool, PoolClient } from 'pg';
import type {
  OtpVerificationEvidencePort,
  OtpChallengeIdentity,
  OtpVerificationRecord,
  RecordVerificationOutcome,
} from '../../application/ports/otp-verification-evidence.port';

interface OtpVerificationRow {
  payment_id: string;
  code_hash: Buffer;
  result: string;
  verify_idempotency_key: string | null;
  verified_at: Date;
  challenge_id: string | null;
  challenge_generation: number | null;
}

function mapVerificationRow(row: OtpVerificationRow): OtpVerificationRecord {
  const locked = row.result === 'LOCKED' || row.result === '5';
  if (!locked && row.result !== '1') {
    throw new Error('Unrecognized durable OTP verification result');
  }
  return {
    paymentId: row.payment_id,
    status: locked ? 'LOCKED' : 'CONSUMED',
    codeHash: Buffer.from(row.code_hash),
    result: row.result,
    verifyIdempotencyKey: row.verify_idempotency_key ?? null,
    verifiedAt: row.verified_at,
    ...(row.challenge_id &&
      row.challenge_generation !== null && {
        challenge: { challengeId: row.challenge_id, generation: row.challenge_generation },
      }),
  };
}

export class PostgresVerificationEvidenceRepository implements OtpVerificationEvidencePort {
  constructor(private readonly db: Pool | PoolClient) {}

  async findByPaymentId(paymentId: string): Promise<OtpVerificationRecord | null> {
    const { rows } = await this.db.query<OtpVerificationRow>(
      `SELECT payment_id, code_hash, result, verify_idempotency_key, verified_at, challenge_id, challenge_generation
       FROM otp_verifications
       WHERE payment_id = $1`,
      [paymentId],
    );
    if (rows.length === 0) return null;
    return mapVerificationRow(rows[0]!);
  }

  async recordVerified(input: {
    paymentId: string;
    codeHash: Buffer;
    result?: string;
    verifyIdempotencyKey?: string;
    challenge?: OtpChallengeIdentity;
  }): Promise<RecordVerificationOutcome> {
    const inserted = await this.db.query<OtpVerificationRow>(
      `INSERT INTO otp_verifications (payment_id, code_hash, result, verify_idempotency_key, challenge_id, challenge_generation)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (payment_id) DO NOTHING
       RETURNING payment_id, code_hash, result, verify_idempotency_key, verified_at, challenge_id, challenge_generation`,
      [
        input.paymentId,
        input.codeHash,
        input.result ?? '1',
        input.verifyIdempotencyKey ?? null,
        input.challenge?.challengeId ?? null,
        input.challenge?.generation ?? null,
      ],
    );
    if (inserted.rows.length > 0) {
      return {
        inserted: true,
        record: mapVerificationRow(inserted.rows[0]!),
      };
    }

    const existing = await this.findByPaymentId(input.paymentId);
    if (!existing) {
      throw new Error(`Missing otp_verifications row after conflict for ${input.paymentId}`);
    }
    return { inserted: false, record: existing };
  }

  async recordLocked(
    paymentId: string,
    result = 'LOCKED',
    challenge?: OtpChallengeIdentity,
  ): Promise<RecordVerificationOutcome> {
    const inserted = await this.db.query<OtpVerificationRow>(
      `INSERT INTO otp_verifications (payment_id, code_hash, result, verify_idempotency_key, challenge_id, challenge_generation)
       VALUES ($1, $2, $3, NULL, $4, $5)
       ON CONFLICT (payment_id) DO NOTHING
       RETURNING payment_id, code_hash, result, verify_idempotency_key, verified_at, challenge_id, challenge_generation`,
      [
        paymentId,
        Buffer.alloc(0),
        result,
        challenge?.challengeId ?? null,
        challenge?.generation ?? null,
      ],
    );
    if (inserted.rows.length > 0) {
      return {
        inserted: true,
        record: mapVerificationRow(inserted.rows[0]!),
      };
    }

    const existing = await this.findByPaymentId(paymentId);
    if (!existing) {
      throw new Error(`Missing otp_verifications row after lock conflict for ${paymentId}`);
    }
    return { inserted: false, record: existing };
  }
}
