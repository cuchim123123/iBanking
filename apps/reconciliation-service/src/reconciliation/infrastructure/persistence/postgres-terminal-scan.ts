import type { Pool, PoolClient } from 'pg';
import { runPoolTransaction } from '@ibanking/runtime/postgres';
import type {
  TerminalScanCheckpoint,
  TerminalScanPage,
  TerminalScanPort,
} from '../../application/ports/repositories/terminal-scan.port';
import { PostgresReconciliationAuditRepository } from './postgres-reconciliation-audit.repository';
import { PostgresDiscrepancyRepository } from './postgres-discrepancy.repository';

export class PostgresTerminalScan implements TerminalScanPort {
  constructor(private readonly pool: Pool) {}

  getCursor(stream: string): Promise<string | null> {
    return new PostgresReconciliationAuditRepository(this.pool).getCursor(stream);
  }

  commitPage(batch: TerminalScanPage): Promise<boolean> {
    return runPoolTransaction(this.pool, async (client) => {
      if (batch.checkpoint && !(await moveCheckpoint(client, batch.checkpoint))) return false;
      const audit = new PostgresReconciliationAuditRepository(client);
      const discrepancies = new PostgresDiscrepancyRepository(client);
      await audit.record(batch.page);
      await audit.recordQuarantineBatch(batch.quarantines);
      await discrepancies.insertNewOpenBatch(batch.discrepancies);
      return true;
    });
  }
}

async function moveCheckpoint(
  client: PoolClient,
  { stream, expected, resume }: TerminalScanCheckpoint,
): Promise<boolean> {
  await client.query(
    'INSERT INTO reconciliation_cursors (stream_name) VALUES ($1) ON CONFLICT DO NOTHING',
    [stream],
  );
  const result = await client.query(
    `UPDATE reconciliation_cursors SET high_watermark = $3, updated_at = clock_timestamp()
      WHERE stream_name = $1 AND high_watermark IS NOT DISTINCT FROM $2`,
    [stream, expected, resume],
  );
  return result.rowCount === 1;
}
