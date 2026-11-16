import { reportStartupError } from '@ibanking/runtime/bootstrap';
import { loadConfig } from '@ibanking/runtime/config';
import { runOperations } from '@ibanking/runtime/operations-cli';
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
      };
    });
  } finally {
    await prisma?.onModuleDestroy();
  }
}

void main().catch(reportStartupError);
