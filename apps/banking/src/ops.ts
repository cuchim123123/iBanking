import { reportStartupError } from '@ibanking/runtime/bootstrap';
import { loadConfig } from '@ibanking/runtime/config';
import { runOperations } from '@ibanking/runtime/operations-cli';
import { PrismaService } from './database/prisma.service';
import {
  ReconcileTerminalsCommand,
  ReconcileTerminalsHandler,
  FinalizePaymentHandler,
} from './payments/application/commands';
import { ReconciliationAdapter } from './payments/infrastructure/reconciliation.adapter';
import { SettlementAdapter } from './payments/infrastructure/settlement.adapter';
import { UniversityTerminalClient } from './payments/infrastructure/university-terminal.client';

async function main() {
  const config = loadConfig('banking');
  await runOperations(config, 'outbox', (db) => {
    const prisma = new PrismaService(config);
    const store = new ReconciliationAdapter(db, prisma);
    const finalize = new FinalizePaymentHandler(
      new SettlementAdapter(db, config, prisma),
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
}

void main().catch(reportStartupError);
