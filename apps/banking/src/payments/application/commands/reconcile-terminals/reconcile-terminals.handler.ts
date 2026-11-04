import type { TerminalResult } from '../../../../../../../packages/contracts/settlement';
import { FinalizePaymentCommand } from '../finalize-payment/finalize-payment.command';
import type { FinalizePaymentHandler } from '../finalize-payment/finalize-payment.handler';
import type { ReconcileTerminalsCommand } from './reconcile-terminals.command';

export interface UniversityTerminalExportPort {
  read(cursor: string | null): Promise<{ items: TerminalResult[]; nextCursor: string | null }>;
}

export interface ReconciliationAuditPort {
  record(actor: string, inputCursor: string | null, summary: ReconciliationSummary): Promise<void>;
}

export type ReconciliationSummary = { matched: number; quarantined: number; nextCursor: string | null };

export class ReconcileTerminalsHandler {
  constructor(private readonly university: UniversityTerminalExportPort,
    private readonly finalize: FinalizePaymentHandler, private readonly audit: ReconciliationAuditPort) {}

  async execute({ actor, cursor }: ReconcileTerminalsCommand): Promise<ReconciliationSummary> {
    const page = await this.university.read(cursor);
    let matched = 0;
    for (const result of page.items) {
      if (await this.finalize.execute(new FinalizePaymentCommand(result, {
        source: 'EXPORT', expectedPaymentId: result.paymentId,
      }))) matched++;
    }
    const summary = { matched, quarantined: page.items.length - matched, nextCursor: page.nextCursor };
    await this.audit.record(actor, cursor, summary);
    return summary;
  }
}
