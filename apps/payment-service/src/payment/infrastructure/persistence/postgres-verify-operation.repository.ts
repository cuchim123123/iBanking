import type { Pool, PoolClient } from 'pg';
import type { AuthorizationResult } from '../../application/commands/verify-otp/verify-otp.command';
import {
  VerifyClaimLost,
  type VerifyAdmission,
  type VerifyIdentity,
  type VerifyOperationPort,
} from '../../application/ports/verify-operation.port';

type ClaimRow = { verify_claim: string; verify_generation: number | null };

export class PostgresVerifyOperationRepository implements VerifyOperationPort {
  constructor(
    private readonly pool: Pool,
    private readonly leaseMs: number,
  ) {}

  async admit(
    identity: VerifyIdentity,
    generation: number | null,
    allowNew: boolean,
  ): Promise<VerifyAdmission> {
    const { payerId, key, fingerprint, paymentId } = identity;
    const params = [payerId, key, fingerprint, paymentId, this.leaseMs];
    if (allowNew) {
      const inserted = await this.pool.query<ClaimRow>(
        `INSERT INTO payment_operations
           (payer_id, operation, key, fingerprint, payment_id, status, verify_claim,
            lease_until, verify_generation)
         VALUES ($1, 'VERIFY', $2, $3, $4, 'IN_PROGRESS', gen_random_uuid(),
                 clock_timestamp() + $5 * interval '1 millisecond', $6)
         ON CONFLICT (payer_id, operation, key) DO NOTHING
         RETURNING verify_claim, verify_generation`,
        [...params, generation],
      );
      if (inserted.rows[0]) return this.claim(inserted.rows[0]);
    }

    // Reclaim only the original input. Never refresh the generation from a replacement challenge.
    const resumed = await this.pool.query<ClaimRow>(
      `UPDATE payment_operations
          SET verify_claim = gen_random_uuid(),
              lease_until = clock_timestamp() + $5 * interval '1 millisecond'
        WHERE payer_id = $1 AND operation = 'VERIFY' AND key = $2 AND fingerprint = $3
          AND payment_id = $4 AND status = 'IN_PROGRESS' AND lease_until <= clock_timestamp()
        RETURNING verify_claim, verify_generation`,
      params,
    );
    if (resumed.rows[0]) return this.claim(resumed.rows[0]);
    const existing = await this.pool.query<{
      status: string;
      fingerprint: Buffer;
      response: AuthorizationResult;
    }>(
      `SELECT status, fingerprint, response FROM payment_operations
        WHERE payer_id = $1 AND operation = 'VERIFY' AND key = $2`,
      [payerId, key],
    );
    const row = existing.rows[0];
    if (!row) return { kind: 'ABSENT' };
    if (row.status === 'COMPLETED' && fingerprint.equals(row.fingerprint))
      return { kind: 'COMPLETED', response: row.response };
    return { kind: 'CONFLICT' };
  }

  private claim(row: ClaimRow): VerifyAdmission {
    return { kind: 'ACQUIRED', token: row.verify_claim, generation: row.verify_generation };
  }

  async relinquish(
    { payerId, key, paymentId, fingerprint }: VerifyIdentity,
    token: string,
  ): Promise<void> {
    // Transport uncertainty permits a retry, never reassignment of the key.
    await this.pool.query(
      `UPDATE payment_operations SET lease_until = clock_timestamp(), verify_claim = NULL
        WHERE payer_id = $1 AND operation = 'VERIFY' AND key = $2 AND payment_id = $3
          AND fingerprint = $4 AND status = 'IN_PROGRESS' AND verify_claim = $5`,
      [payerId, key, paymentId, fingerprint, token],
    );
  }

  async complete(
    { payerId, key, paymentId, fingerprint }: VerifyIdentity,
    token: string,
    response: AuthorizationResult,
    tx: PoolClient,
  ): Promise<void> {
    const result = await tx.query(
      `UPDATE payment_operations
          SET status = 'COMPLETED', response = $6, lease_until = NULL, verify_claim = NULL
        WHERE payer_id = $1 AND operation = 'VERIFY' AND key = $2 AND payment_id = $3
          AND fingerprint = $4 AND status = 'IN_PROGRESS' AND verify_claim = $5 AND lease_until > clock_timestamp()`,
      [payerId, key, paymentId, fingerprint, token, JSON.stringify(response)],
    );
    // Reject the entire transaction including any provisional aggregate and outbox writes.
    if (result.rowCount !== 1)
      throw new VerifyClaimLost('Verification claim expired or superseded');
  }
}
