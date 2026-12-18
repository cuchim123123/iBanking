import type { PoolClient } from 'pg';
import type {
  OtpChallengeHead,
  OtpChallengeHeadPort,
} from '../../application/ports/otp-challenge-head.port';

interface ChallengeHeadRow {
  challenge_id: string;
  generation: number;
  expires_at: Date;
  fingerprint_hex: string | null;
  issue_key: string | null;
  prior_codes: OtpChallengeHead['priorCodes'];
}

export class PostgresOtpChallengeHeadRepository implements OtpChallengeHeadPort {
  constructor(
    private readonly client: PoolClient,
    private readonly paymentId: string,
  ) {}

  async load(): Promise<OtpChallengeHead | null> {
    const {
      rows: [head],
    } = await this.client.query<ChallengeHeadRow>(
      'SELECT challenge_id, generation, expires_at, fingerprint_hex, issue_key, prior_codes FROM otp_challenge_heads WHERE payment_id = $1',
      [this.paymentId],
    );
    return head
      ? {
          challengeId: head.challenge_id,
          generation: head.generation,
          expiresAt: head.expires_at,
          fingerprintHex: head.fingerprint_hex ?? undefined,
          priorCodes: head.prior_codes,
          issueKey: head.issue_key ?? undefined,
        }
      : null;
  }

  async save(head: OtpChallengeHead): Promise<void> {
    const result = await this.client.query(
      `INSERT INTO otp_challenge_heads (payment_id, challenge_id, generation, expires_at, fingerprint_hex, issue_key, prior_codes)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (payment_id) DO UPDATE SET
         challenge_id = EXCLUDED.challenge_id,
         generation = EXCLUDED.generation,
         expires_at = EXCLUDED.expires_at,
         fingerprint_hex = EXCLUDED.fingerprint_hex,
         issue_key = EXCLUDED.issue_key,
         prior_codes = EXCLUDED.prior_codes
       WHERE otp_challenge_heads.generation < EXCLUDED.generation`,
      [
        this.paymentId,
        head.challengeId,
        head.generation,
        head.expiresAt,
        head.fingerprintHex ?? null,
        head.issueKey ?? null,
        JSON.stringify(head.priorCodes ?? []),
      ],
    );
    if (result.rowCount !== 1) throw new Error('OTP generation must advance');
  }
}
