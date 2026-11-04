import { createHash, createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { SERVICE_CONFIG, type BankingConfig } from '../../../../../packages/runtime/config';
import { Postgres } from '../../../../../packages/runtime/postgres';
import type {
  Authorization, DeliveryStatus, Failure, Initiation, PaymentCommands, Pending, Verification,
} from '../application/ports/payment.ports';
import { evaluateOtp } from '../domain/otp';

type Stored<T> = { fingerprint: Buffer; response: T };
type Account = { id: string; available: string; email: string };
type Challenge = { id: string; fingerprint: Buffer; failed_attempts: number; expires_at: Date };

const conflict: Failure = { error: 'IDEMPOTENCY_KEY_CONFLICT' };

function replay<T>(entry: Stored<T>, fingerprint: Buffer): T | Failure {
  return entry.fingerprint.equals(fingerprint) ? entry.response : conflict;
}

@Injectable()
export class PaymentStore implements PaymentCommands {
  private readonly logger = new Logger(PaymentStore.name);

  constructor(private readonly db: Postgres, @Inject(SERVICE_CONFIG) private readonly config: BankingConfig) {}

  async findInitiation(input: Initiation): Promise<Pending | Failure | null> {
    const [entry] = await this.db.read<Stored<Pending>>(
      "SELECT fingerprint, response FROM operations WHERE payer_id = $1 AND operation = 'INITIATE' AND key = $2",
      [input.payerId, input.key],
    );
    return entry ? replay(entry, this.initiationFingerprint(input)) : null;
  }

  async issue(input: Initiation, obligation: { amountVnd: string; version: string }) {
    return this.db.transaction(async (client): Promise<Failure | {
      pending: Pending; mail?: { recipient: string; otp: string };
    }> => {
      await this.lockPayer(client, input.payerId);
      const fingerprint = this.initiationFingerprint(input);
      const existing = await this.findOperation<Pending>(client, input, 'INITIATE');
      if (existing) {
        const stored = replay(existing, fingerprint);
        return 'error' in stored ? stored : { pending: stored };
      }

      const { rows: [account] } = await client.query<Account>(
        `SELECT a.id, (a.posted_balance_vnd - a.reserved_vnd)::text AS available, c.email
         FROM accounts a JOIN customers c ON c.id = a.customer_id
         WHERE c.id = $1 AND a.role = 'PAYER'`, [input.payerId],
      );
      if (!account) return { error: 'WALLET_NOT_FOUND' };
      if (BigInt(account.available) < BigInt(obligation.amountVnd)) return { error: 'INSUFFICIENT_FUNDS' };

      const { rows: [usage] } = await client.query<{ count: number }>(
        `SELECT count(*)::int FROM payments
         WHERE account_id = $1 AND created_at >= clock_timestamp() - $2 * interval '1 second'`,
        [account.id, this.config.OTP_ISSUANCE_WINDOW_SECONDS],
      );
      if (usage.count >= this.config.OTP_ISSUANCE_LIMIT) return { error: 'RATE_LIMITED' };

      const paymentId = randomUUID();
      await client.query(
        `INSERT INTO payments (id, account_id, obligation_id, obligation_version, amount_vnd,
          terms_version, recipient_email, otp_delivery_status, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'REQUESTED', 'PENDING_OTP')`,
        [paymentId, account.id, input.invoiceId, obligation.version, obligation.amountVnd,
          input.termsVersion, account.email],
      );
      const challenge = await this.createChallenge(client, paymentId);
      const pending: Pending = {
        paymentId, status: 'PENDING_OTP', amountVnd: obligation.amountVnd,
        otpExpiresAt: challenge.expiresAt.toISOString(), deliveryStatus: 'REQUESTED',
      };
      await this.saveOperation(client, input, 'INITIATE', fingerprint, pending);
      return { pending, mail: { recipient: account.email, otp: challenge.otp } };
    });
  }

  async recordDelivery(paymentId: string, status: DeliveryStatus): Promise<void> {
    try {
      await this.db.read("UPDATE payments SET otp_delivery_status = $2 WHERE id = $1 AND otp_delivery_status = 'REQUESTED'",
        [paymentId, status]);
    } catch {
      this.logger.warn('Could not persist OTP delivery outcome for payment ' + paymentId);
    }
  }

  async authorize(input: Verification): Promise<Authorization | Failure> {
    const fingerprint = this.digest('verify', input.paymentId, input.otp);
    return this.db.transaction(async (client) => {
      await this.lockPayer(client, input.payerId);
      const existing = await this.findOperation<Authorization | Failure>(client, input, 'VERIFY');
      if (existing) return replay(existing, fingerprint);

      const result = await this.verifyAndApply(client, input);
      await this.saveOperation(client, input, 'VERIFY', fingerprint, result);
      return result;
    });
  }

  private async verifyAndApply(client: PoolClient, input: Verification): Promise<Authorization | Failure> {
    const { rows: [payment] } = await client.query<{ status: string; failure_code: string | null }>(
      `SELECT p.status, p.failure_code FROM payments p JOIN accounts a ON a.id = p.account_id
       WHERE p.id = $1 AND a.customer_id = $2 FOR UPDATE OF p`, [input.paymentId, input.payerId],
    );
    if (!payment) return { error: 'PAYMENT_NOT_FOUND' };
    if (payment.status === 'EXPIRED') return { error: 'OTP_EXPIRED' };
    if (payment.failure_code === 'OTP_ATTEMPTS_EXCEEDED') return { error: 'OTP_ATTEMPTS_EXCEEDED' };
    if (payment.status !== 'PENDING_OTP') return { error: 'PAYMENT_ALREADY_FINALIZED' };

    const { rows: [challenge] } = await client.query<Challenge>(
      "SELECT id, fingerprint, failed_attempts, expires_at FROM otp_challenges WHERE payment_id = $1 AND status IN ('ACTIVE', 'EXPIRED') FOR UPDATE",
      [input.paymentId],
    );
    if (!challenge) throw new Error('Pending payment has no OTP challenge');
    const { rows: [{ now }] } = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
    const decision = evaluateOtp({
      now, expiresAt: challenge.expires_at,
      matches: timingSafeEqual(challenge.fingerprint, this.digest('code', input.otp)),
      failedAttempts: challenge.failed_attempts, attemptLimit: this.config.OTP_ATTEMPT_LIMIT,
    });
    if (decision === 'VALID') {
      await client.query("UPDATE otp_challenges SET status = 'CONSUMED' WHERE id = $1", [challenge.id]);
      await client.query("UPDATE payments SET status = 'PROCESSING' WHERE id = $1", [input.paymentId]);
      await client.query("INSERT INTO outbox (id, payment_id, operation, status) VALUES ($1, $2, 'REVALIDATE', 'PENDING')",
        [randomUUID(), input.paymentId]);
      return { paymentId: input.paymentId, status: 'PROCESSING' };
    }

    if (decision === 'EXPIRED') {
      await client.query("UPDATE otp_challenges SET status = 'EXPIRED' WHERE id = $1", [challenge.id]);
      await client.query(
        "UPDATE payments SET status = 'EXPIRED', completed_at = clock_timestamp() WHERE id = $1", [input.paymentId],
      );
      return { error: 'OTP_EXPIRED' };
    }
    const locked = decision === 'LOCKED';
    await client.query('UPDATE otp_challenges SET failed_attempts = failed_attempts + 1, status = $2 WHERE id = $1',
      [challenge.id, locked ? 'LOCKED' : 'ACTIVE']);
    if (locked) {
      await client.query(
        "UPDATE payments SET status = 'FAILED', failure_code = 'OTP_ATTEMPTS_EXCEEDED', completed_at = clock_timestamp() WHERE id = $1",
        [input.paymentId],
      );
    }
    return { error: locked ? 'OTP_ATTEMPTS_EXCEEDED' : 'OTP_INVALID' };
  }

  private async createChallenge(client: PoolClient, paymentId: string) {
    const collisionLimit = 8;
    for (let attempt = 0; attempt < collisionLimit; attempt++) {
      const otp = randomInt(1_000_000).toString().padStart(6, '0');
      const fingerprint = this.digest('code', otp);
      await client.query(
        "UPDATE otp_challenges SET status = 'EXPIRED' WHERE fingerprint = $1 AND status = 'ACTIVE' AND expires_at <= clock_timestamp()",
        [fingerprint],
      );
      const { rows: [challenge] } = await client.query<{ expires_at: Date }>(
        `WITH stamp AS (SELECT clock_timestamp() AS issued_at)
         INSERT INTO otp_challenges (id, payment_id, fingerprint, status, created_at, expires_at)
         SELECT $1, $2, $3, 'ACTIVE', issued_at, issued_at + $4 * interval '1 second' FROM stamp
         ON CONFLICT DO NOTHING RETURNING expires_at`,
        [randomUUID(), paymentId, fingerprint, this.config.OTP_TTL_SECONDS],
      );
      if (challenge) return { otp, expiresAt: challenge.expires_at };
    }
    throw new Error('OTP collision retry limit reached');
  }

  private async lockPayer(client: PoolClient, payerId: string): Promise<void> {
    await client.query('SELECT id FROM customers WHERE id = $1 FOR UPDATE', [payerId]);
  }

  private initiationFingerprint(input: Initiation): Buffer {
    return createHash('sha256').update(JSON.stringify([input.invoiceId, input.studentId, input.termsVersion])).digest();
  }

  private digest(scope: string, ...parts: string[]): Buffer {
    return createHmac('sha256', this.config.OTP_HMAC_KEY).update(JSON.stringify([scope, ...parts])).digest();
  }

  private async findOperation<T>(client: PoolClient, input: { payerId: string; key: string }, operation: string) {
    const { rows: [entry] } = await client.query<Stored<T>>(
      'SELECT fingerprint, response FROM operations WHERE payer_id = $1 AND operation = $2 AND key = $3',
      [input.payerId, operation, input.key],
    );
    return entry;
  }

  private async saveOperation(
    client: PoolClient, input: { payerId: string; key: string }, operation: string, fingerprint: Buffer, response: object,
  ): Promise<void> {
    await client.query('INSERT INTO operations (payer_id, operation, key, fingerprint, response) VALUES ($1, $2, $3, $4, $5)',
      [input.payerId, operation, input.key, fingerprint, response]);
  }
}
