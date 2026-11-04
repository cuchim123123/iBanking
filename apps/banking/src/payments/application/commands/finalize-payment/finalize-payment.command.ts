import type { TerminalResult } from '../../../../../../../packages/contracts/settlement';
import type { EvidenceContext } from '../../ports/settlement.ports';

export class FinalizePaymentCommand {
  constructor(readonly result: TerminalResult, readonly evidence: EvidenceContext) {}
}
