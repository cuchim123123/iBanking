import { reportStartupError } from '../../../packages/runtime/bootstrap';
import { loadConfig } from '../../../packages/runtime/config';
import { runOperations } from '../../../packages/runtime/operations-cli';
import { ReconcileTerminalsCommand } from './payments/application/commands/reconcile-terminals/reconcile-terminals.command';
import { ReconcileTerminalsHandler } from './payments/application/commands/reconcile-terminals/reconcile-terminals.handler';
import { FinalizePaymentHandler } from './payments/application/commands/finalize-payment/finalize-payment.handler';
import { ReconciliationStore } from './payments/infrastructure/reconciliation.store';
import { SettlementStore } from './payments/infrastructure/settlement.store';
import { UniversityTerminalClient } from './payments/infrastructure/university-terminal.client';

async function main() {
  const config = loadConfig('banking');
  await runOperations(config, 'outbox', db => {
    const store = new ReconciliationStore(db);
    const finalize = new FinalizePaymentHandler(new SettlementStore(db, config), config.PARTNER_BANK_ID);
    const reconcile = new ReconcileTerminalsHandler(new UniversityTerminalClient(config), finalize, store);
    return { status: () => store.status(), reconcile: (actor, cursor) => reconcile.execute(new ReconcileTerminalsCommand(actor, cursor)) };
  });
}

void main().catch(reportStartupError);
