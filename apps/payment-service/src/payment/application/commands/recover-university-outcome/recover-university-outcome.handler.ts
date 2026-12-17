import { sameUniversityEvidence } from '../../../domain/university-evidence';
import { ApplyUniversityOutcomeCommand } from '../apply-university-outcome/apply-university-outcome.command';
import type { ApplyUniversityOutcomeHandler } from '../apply-university-outcome/apply-university-outcome.handler';
import type { UniversityGatewayPort } from '../../ports/university-gateway.port';
import type {
  RecoverUniversityOutcomeCommand,
  UniversityRecoveryResult,
} from './recover-university-outcome.command';

export class RecoverUniversityOutcomeHandler {
  constructor(
    private readonly university: Pick<UniversityGatewayPort, 'inquirePayment'>,
    private readonly apply: Pick<ApplyUniversityOutcomeHandler, 'execute'>,
  ) {}

  async execute({
    paymentId,
    source,
  }: RecoverUniversityOutcomeCommand): Promise<UniversityRecoveryResult> {
    const evidence = await this.university.inquirePayment(paymentId);
    if (!evidence || evidence.outcome === 'QUEUED' || evidence.outcome === 'UNRESOLVED') {
      return source.kind === 'EXPORT' ? 'CONFLICT' : 'NOT_TERMINAL';
    }
    if (
      evidence.paymentId !== paymentId ||
      (source.kind === 'EXPORT' && !sameUniversityEvidence(source.evidence, evidence))
    ) {
      return 'CONFLICT';
    }
    const result = await this.apply.execute(
      new ApplyUniversityOutcomeCommand(paymentId, evidence, {
        kind: source.kind === 'OPERATOR' ? 'OPERATOR_RECOVERY' : 'EXPORT_RECOVERY',
      }),
    );
    return result === 'STALE_CLAIM' ? 'BUSY' : result;
  }
}
