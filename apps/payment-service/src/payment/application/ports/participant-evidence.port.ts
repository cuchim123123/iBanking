import type { ParticipantEvidence, ParticipantStep } from '../../domain/participant-evidence';

export const PARTICIPANT_EVIDENCE_PORT = Symbol('PARTICIPANT_EVIDENCE_PORT');

export interface ParticipantEvidencePort {
  inquire(paymentId: string, step: ParticipantStep): Promise<ParticipantEvidence | null>;
}
