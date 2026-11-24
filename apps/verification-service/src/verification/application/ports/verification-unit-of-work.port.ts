import type { OtpOutboxPort } from './otp-outbox.port';
import type { OtpVerificationEvidencePort } from './otp-verification-evidence.port';

export const VERIFICATION_UNIT_OF_WORK_PORT = Symbol('VERIFICATION_UNIT_OF_WORK_PORT');

export interface VerificationUnitOfWorkContext {
  readonly evidenceRepo: OtpVerificationEvidencePort;
  readonly outbox: OtpOutboxPort;
}

export interface VerificationUnitOfWorkPort {
  execute<T>(fn: (ctx: VerificationUnitOfWorkContext) => Promise<T>): Promise<T>;
}
