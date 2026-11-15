import type { TerminalResult } from '@ibanking/contracts/settlement';
import type { EvidenceContext } from '../../ports/transactions/payment-settlement.unit-of-work.port';

export class FinalizePaymentCommand {
  constructor(
    readonly result: TerminalResult,
    readonly evidence: EvidenceContext,
  ) {}
}
