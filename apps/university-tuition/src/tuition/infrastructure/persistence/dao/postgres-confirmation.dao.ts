import { Inject, Injectable } from '@nestjs/common';
import type { OperationStatus } from '@ibanking/contracts/settlement';
import { SERVICE_CONFIG, type UniversityConfig } from '@ibanking/runtime/config';
import { Postgres } from '@ibanking/runtime/postgres';
import type { CallbackSourcePort } from '../../../application/ports/dao/callback-source.dao.port';
import type { ConfirmationReadPort } from '../../../application/ports/dao/confirmation-read.dao.port';
import { parseTerminalResult } from '../mappers/confirmation-persistence.mapper';

@Injectable()
export class PostgresConfirmationDao implements ConfirmationReadPort, CallbackSourcePort {
  constructor(
    private readonly db: Postgres,
    @Inject(SERVICE_CONFIG) private readonly config: UniversityConfig,
  ) {}

  async inquire(bankId: string, paymentId: string): Promise<OperationStatus | null> {
    const [row] = await this.db.read<{
      fingerprint: string;
      acceptUntil: Date;
      result: unknown;
    }>(
      `SELECT fingerprint, accept_until AS "acceptUntil", result
       FROM confirmation_operations WHERE bank_id = $1 AND payment_id = $2`,
      [bankId, paymentId],
    );
    if (!row) return null;
    const terminal = parseTerminalResult(row.result);
    if (terminal) return terminal;
    return {
      outcome: 'QUEUED',
      bankId,
      paymentId,
      requestFingerprint: row.fingerprint,
      acceptUntil: row.acceptUntil.toISOString(),
    };
  }

  async loadPendingCallback(paymentId: string) {
    const [row] = await this.db.read<{ eventId: string; result: unknown }>(
      `SELECT w.id AS "eventId", c.result FROM work w JOIN confirmation_operations c USING (bank_id, payment_id)
       WHERE w.bank_id = $1 AND w.payment_id = $2 AND w.operation = 'CALLBACK' AND c.result IS NOT NULL`,
      [this.config.PARTNER_BANK_ID, paymentId],
    );
    if (!row) return null;
    const result = parseTerminalResult(row.result);
    return result ? { eventId: row.eventId, result } : null;
  }
}
