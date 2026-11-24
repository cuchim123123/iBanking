import type { PaymentRepositoryPort, UniversityClientPort } from '../../ports/payment.ports';

export type LookupStudentTuitionResult =
  | { kind: 'found'; tuition: unknown }
  | { kind: 'missing'; code: string }
  | { kind: 'unavailable'; reason?: string };

/**
 * Application query handler for looking up student tuition obligations
 * enriched with the authenticated payer's authoritative Banking Payment Status.
 */
export class LookupStudentTuitionHandler {
  constructor(
    private readonly universityClient: UniversityClientPort,
    private readonly paymentRepository?: PaymentRepositoryPort,
  ) {}

  async execute(studentId: string, payerId?: string): Promise<LookupStudentTuitionResult> {
    if (!this.universityClient.lookupStudentTuition) {
      return { kind: 'unavailable', reason: 'Tuition lookup not supported' };
    }
    const result = await this.universityClient.lookupStudentTuition(studentId);
    if (
      result.kind !== 'found' ||
      !payerId ||
      !this.paymentRepository?.findLatestStatusForObligation
    ) {
      return result;
    }

    const raw = result.tuition as Record<string, unknown>;
    const obligationId =
      typeof raw.obligationId === 'string'
        ? raw.obligationId
        : typeof (raw.invoice as Record<string, unknown> | undefined)?.invoiceId === 'string'
          ? String((raw.invoice as Record<string, unknown>).invoiceId)
          : null;

    if (!obligationId) {
      return result;
    }

    const paymentStatus = await this.paymentRepository.findLatestStatusForObligation(
      obligationId,
      payerId,
    );
    return {
      kind: 'found',
      tuition: {
        ...raw,
        paymentStatus,
      },
    };
  }
}
