import type { Pool, PoolClient } from 'pg';
import type {
  OtpVerificationEvidencePort,
  OtpVerificationRecord,
  RecordVerificationOutcome,
} from '../../application/ports/otp-verification-evidence.port';

interface OtpVerificationRow {
  payment_id: string;
  code_hash: Buffer;
  result: string;
  verify_idempotency_key: string | null;
  verified_at: Date;
}

function mapVerificationRow(row: OtpVerificationRow): OtpVerificationRecord {
  const status = row.result === 'LOCKED' || row.result === '5' ? 'LOCKED' : 'CONSUMED';
  return {
    paymentId: row.payment_id,
    status,
    codeHash: Buffer.from(row.code_hash),
    result: row.result,
    verifyIdempotencyKey: row.verify_idempotency_key ?? null,
    verifiedAt: row.verified_at,
  };
}

export class PostgresVerificationEvidenceRepository implements OtpVerificationEvidencePort {
  constructor(private readonly db: Pool | PoolClient) {}

  async findByPaymentId(paymentId: string): Promise<OtpVerificationRecord | null> {
    const { rows } = await this.db.query<OtpVerificationRow>(
      `SELECT payment_id, code_hash, result, verify_idempotency_key, verified_at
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
    result: string;
    verifyIdempotencyKey?: string;
  }): Promise<RecordVerificationOutcome> {
    const inserted = await this.db.query<OtpVerificationRow>(
      `INSERT INTO otp_verifications (payment_id, code_hash, result, verify_idempotency_key)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (payment_id) DO NOTHING
       RETURNING payment_id, code_hash, result, verify_idempotency_key, verified_at`,
      [input.paymentId, input.codeHash, input.result, input.verifyIdempotencyKey ?? null],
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

  async recordLocked(paymentId: string, result = 'LOCKED'): Promise<RecordVerificationOutcome> {
    const inserted = await this.db.query<OtpVerificationRow>(
      `INSERT INTO otp_verifications (payment_id, code_hash, result, verify_idempotency_key)
       VALUES ($1, $2, $3, NULL)
       ON CONFLICT (payment_id) DO NOTHING
       RETURNING payment_id, code_hash, result, verify_idempotency_key, verified_at`,
      [paymentId, Buffer.alloc(0), result],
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
