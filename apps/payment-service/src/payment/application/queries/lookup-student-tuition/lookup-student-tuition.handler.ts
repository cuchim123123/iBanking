import type { UniversityClientPort } from '../../ports/payment.ports';

export type LookupStudentTuitionResult =
  | { kind: 'found'; tuition: unknown }
  | { kind: 'missing'; code: string }
  | { kind: 'unavailable'; reason?: string };

/**
 * Application query handler for looking up student tuition obligations.
 * Isolates HTTP controllers from direct outbound partner client dependencies.
 */
export class LookupStudentTuitionHandler {
  constructor(private readonly universityClient: UniversityClientPort) {}

  async execute(studentId: string): Promise<LookupStudentTuitionResult> {
    if (!this.universityClient.lookupStudentTuition) {
      return { kind: 'unavailable', reason: 'Tuition lookup not supported' };
    }
    return this.universityClient.lookupStudentTuition(studentId);
  }
}
