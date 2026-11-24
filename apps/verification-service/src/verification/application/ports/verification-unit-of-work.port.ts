import type { OtpChallengeRepositoryPort } from './otp-challenge.repository.port';
import type { OtpDeliveryPayloadPort } from './otp-delivery-payload.port';
import type { OtpOutboxPort } from './otp-outbox.port';

export const VERIFICATION_UNIT_OF_WORK_PORT = Symbol('VERIFICATION_UNIT_OF_WORK_PORT');

export interface VerificationUnitOfWorkContext {
  otpRepo: OtpChallengeRepositoryPort;
  outbox: OtpOutboxPort;
  payloads: OtpDeliveryPayloadPort;
  withSavepoint?<T>(fn: () => Promise<T>): Promise<T>;
}

export interface VerificationUnitOfWorkPort {
  execute<T>(fn: (ctx: VerificationUnitOfWorkContext) => Promise<T>): Promise<T>;
}
