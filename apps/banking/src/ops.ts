import { reportStartupError } from '@ibanking/runtime/bootstrap';
import { loadConfig } from '@ibanking/runtime/config';
import { runOperations } from '@ibanking/runtime/operations-cli';
import { PrismaService } from './database/prisma.service';
import {
  FinalizePaymentHandler,
  ReconcileTerminalsCommand,
  ReconcileTerminalsHandler,
} from './payments/application/commands';
import { ReconciliationAdapter } from './payments/infrastructure/reconciliation.adapter';
import { SettlementAdapter } from './payments/infrastructure/settlement.adapter';
import { UniversityTerminalClient } from './payments/infrastructure/university-terminal.client';

async function main() {
  const config = loadConfig('banking');
  let prisma: PrismaService | undefined;
  try {
    await runOperations(config, 'outbox', (db) => {
      prisma = new PrismaService(config);
      const store = new ReconciliationAdapter(prisma);
      const finalize = new FinalizePaymentHandler(
        new SettlementAdapter(db, config),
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
    await prisma?.$disconnect();
  }
}

void main().catch(reportStartupError);
