import { reportStartupError } from '@ibanking/runtime/bootstrap';
import { loadConfig } from '@ibanking/runtime/config';
import { runOperations } from '@ibanking/runtime/operations-cli';
import {
  appendOutboxEvent,
  appendSettlementSignalOutbox,
  nextAggregateVersion,
  pgOutboxRunner,
} from './database/outbox-event.writer';
import { PrismaService } from './database/prisma.service';
import {
  FinalizePaymentHandler,
  ReconcileTerminalsCommand,
  ReconcileTerminalsHandler,
} from './payments/application/commands';
import { PrismaReconciliationAuditRepository } from './payments/infrastructure/persistence/repositories/prisma-reconciliation-audit.repository';
import { PostgresPaymentSettlementUnitOfWork } from './payments/infrastructure/persistence/transactions/postgres-payment-settlement.unit-of-work';
import { UniversityTerminalClient } from './payments/infrastructure/clients/university-terminal.client';

async function main() {
  const config = loadConfig('banking');
  let prisma: PrismaService | undefined;
  try {
    await runOperations(config, 'outbox', (db) => {
      prisma = new PrismaService(config);
      const store = new PrismaReconciliationAuditRepository(prisma);
      const finalize = new FinalizePaymentHandler(
        new PostgresPaymentSettlementUnitOfWork(db, config),
        config.PARTNER_BANK_ID,
      );
      const reconcile = new ReconcileTerminalsHandler(
        new UniversityTerminalClient(config),
        finalize,
        store,
      );
      return {
        status: () => store.status(),
        reconcile: (actor, cursor) =>
          reconcile.execute(new ReconcileTerminalsCommand(actor, cursor)),
        onRedrive: async (client, item) => {
          const runner = pgOutboxRunner(client);
          if (item.operation === 'RECEIPT') {
            await client.query(
              `UPDATE email_deliveries
               SET status = 'FAILED',
                   last_error = NULL,
                   updated_at = clock_timestamp()
               WHERE dedupe_key = $1
                 AND status = 'DLQ'`,
              [`RECEIPT_EMAIL:${item.paymentId}`],
            );
            if (config.EMAIL_TRANSPORT_MODE === 'kafka') {
              const {
                rows: [payment],
              } = await client.query<{
                payerId: string;
                recipientEmail: string;
                amountVnd: string;
                completedAtUs: string;
              }>(
                `SELECT a.customer_id::text AS "payerId",
                        p.recipient_email AS "recipientEmail",
                        p.amount_vnd::text AS "amountVnd",
                        to_char(COALESCE(p.completed_at, clock_timestamp()) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "completedAtUs"
                 FROM payments p
                 JOIN accounts a ON a.id = p.account_id
                 WHERE p.id = $1::uuid
                   AND p.status = 'SUCCEEDED'`,
                [item.paymentId],
              );
              if (payment) {
                const aggregateVersion = await nextAggregateVersion(
                  runner,
                  'EmailJob',
                  item.paymentId,
                  'banking.email.receipt-requested.v1',
                );
                await appendOutboxEvent(runner, {
                  eventType: 'banking.email.receipt-requested.v1',
                  aggregateType: 'EmailJob',
                  aggregateId: item.paymentId,
                  aggregateVersion,
                  payerId: payment.payerId,
                  buildPayload: () => ({
                    kind: 'RECEIPT_EMAIL',
                    paymentId: item.paymentId,
                    payerId: payment.payerId,
                    recipientEmail: payment.recipientEmail,
                    amountVnd: payment.amountVnd,
                    completedAt: payment.completedAtUs,
                  }),
                });
              }
            }
            return;
          }

          if (
            (item.operation === 'REVALIDATE' || item.operation === 'RESOLVE') &&
            config.SETTLEMENT_TRANSPORT_MODE === 'kafka'
          ) {
            const {
              rows: [row],
            } = await client.query<{ payerId: string }>(
              `SELECT a.customer_id::text AS "payerId"
               FROM payments p
               JOIN accounts a ON a.id = p.account_id
               WHERE p.id = $1::uuid`,
              [item.paymentId],
            );
            if (row) {
              const signalType =
                item.operation === 'REVALIDATE'
                  ? 'banking.settlement.revalidate-requested.v1'
                  : 'banking.settlement.resolve-requested.v1';
              const aggregateVersion = await nextAggregateVersion(
                runner,
                'SettlementSignal',
                item.paymentId,
                signalType,
              );
              await appendSettlementSignalOutbox(runner, {
                signalType,
                paymentId: item.paymentId,
                payerId: row.payerId,
                aggregateVersion,
              });
            }
          }
        },
      };
    });
  } finally {
    await prisma?.onModuleDestroy();
  }
}

void main().catch(reportStartupError);
