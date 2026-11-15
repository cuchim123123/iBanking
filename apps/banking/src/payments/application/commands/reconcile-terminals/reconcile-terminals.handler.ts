import type { UniversityTerminalExportPort } from '../../ports/external/university-terminal-export.port';
import type {
  ReconciliationAuditPort,
  ReconciliationSummary,
} from '../../ports/repositories/reconciliation-audit.repository.port';
import { FinalizePaymentCommand } from '../finalize-payment/finalize-payment.command';
import type { FinalizePaymentHandler } from '../finalize-payment/finalize-payment.handler';
import type { ReconcileTerminalsCommand } from './reconcile-terminals.command';

export type { ReconciliationAuditPort, ReconciliationSummary, UniversityTerminalExportPort };

export class ReconcileTerminalsHandler {
  constructor(
    private readonly university: UniversityTerminalExportPort,
    private readonly finalize: FinalizePaymentHandler,
    private readonly audit: ReconciliationAuditPort,
  ) {}

  async execute({ actor, cursor }: ReconcileTerminalsCommand): Promise<ReconciliationSummary> {
    const page = await this.university.read(cursor);
    let matched = 0;
    for (const result of page.items) {
      if (
        await this.finalize.execute(
          new FinalizePaymentCommand(result, {
            source: 'EXPORT',
            expectedPaymentId: result.paymentId,
          }),
        )
      ) {
        matched++;
      }
    }
    const summary = {
      matched,
      quarantined: page.items.length - matched,
      nextCursor: page.nextCursor,
    };
    await this.audit.record(actor, cursor, summary);
    return summary;
  }
}
