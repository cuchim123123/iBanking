import { createHash, randomInt, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { SERVICE_CONFIG, type BankingConfig } from '../../../../../packages/runtime/config';
import { Postgres } from '../../../../../packages/runtime/postgres';
import type {
  DeliveryStatus, Failure, PaymentInitiationPort, Pending,
} from '../application/ports/payment.ports';
import type { InitiatePaymentCommand } from '../application/commands/initiate-payment/initiate-payment.command';
import { otpFingerprint } from './otp-fingerprint';
import { Payment } from '../domain/payment';
import { PaymentInitiation } from '../domain/payment-initiation';

type Stored<T> = { fingerprint: Buffer; response: T };
type Account = { id: string; available: string; email: string };

const conflict: Failure = { error: 'IDEMPOTENCY_KEY_CONFLICT' };

function replay<T>(entry: Stored<T>, fingerprint: Buffer): T | Failure {
  return entry.fingerprint.equals(fingerprint) ? entry.response : conflict;
}

@Injectable()
export class PaymentStore implements PaymentInitiationPort {
  private readonly logger = new Logger(PaymentStore.name);

  constructor(private readonly db: Postgres, @Inject(SERVICE_CONFIG) private readonly config: BankingConfig) {}

  async findInitiation(input: InitiatePaymentCommand['data']): Promise<Pending | Failure | null> {
    const [entry] = await this.db.read<Stored<Pending>>(
      "SELECT fingerprint, response FROM operations WHERE payer_id = $1 AND operation = 'INITIATE' AND key = $2",
      [input.payerId, input.key],
    );
    return entry ? replay(entry, this.initiationFingerprint(input)) : null;
  }

  async issue(input: InitiatePaymentCommand['data'], obligation: { amountVnd: string; version: string }) {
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
      if (!PaymentInitiation.canAfford(account.available, obligation.amountVnd)) return { error: 'INSUFFICIENT_FUNDS' };

      const { rows: [usage] } = await client.query<{ count: number }>(
        `SELECT count(*)::int FROM payments
         WHERE account_id = $1 AND created_at >= clock_timestamp() - $2 * interval '1 second'`,
        [account.id, this.config.OTP_ISSUANCE_WINDOW_SECONDS],
      );
      if (PaymentInitiation.issuanceLimitReached(usage.count, this.config.OTP_ISSUANCE_LIMIT)) return { error: 'RATE_LIMITED' };

      const paymentId = randomUUID();
      const payment = Payment.start(paymentId, { obligationId: input.invoiceId, ...obligation });
      await client.query(
        `INSERT INTO payments (id, account_id, obligation_id, obligation_version, amount_vnd,
          terms_version, recipient_email, otp_delivery_status, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'REQUESTED', $8)`,
        [paymentId, account.id, input.invoiceId, obligation.version, obligation.amountVnd,
          input.termsVersion, account.email, payment.status],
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

  private async createChallenge(client: PoolClient, paymentId: string) {
    const collisionLimit = 8;
    for (let attempt = 0; attempt < collisionLimit; attempt++) {
      const otp = randomInt(1_000_000).toString().padStart(6, '0');
      const fingerprint = otpFingerprint(this.config.OTP_HMAC_KEY, 'code', otp);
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

  private initiationFingerprint(input: InitiatePaymentCommand['data']): Buffer {
    return createHash('sha256').update(JSON.stringify([input.invoiceId, input.studentId, input.termsVersion])).digest();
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
