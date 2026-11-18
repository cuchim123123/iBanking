import { Inject, Injectable } from '@nestjs/common';
import { VerifyChallengeResult } from '@ibanking/contracts';
import { computeOtpFingerprint } from '../../domain/policies/otp-fingerprint.policy';
import {
  VERIFICATION_UNIT_OF_WORK_PORT,
  type VerificationUnitOfWorkPort,
} from '../ports/verification-unit-of-work.port';

export interface VerifyChallengeCommand {
  paymentId: string;
  otpCode: string;
  otpKey: string;
}

export interface VerifyChallengeOutput {
  result: VerifyChallengeResult;
  remainingAttempts: number;
}

@Injectable()
export class VerifyChallengeHandler {
  constructor(
    @Inject(VERIFICATION_UNIT_OF_WORK_PORT)
    private readonly uow: VerificationUnitOfWorkPort,
  ) {}

  async execute(command: VerifyChallengeCommand): Promise<VerifyChallengeOutput> {
    return this.uow.execute(async ({ otpRepo }) => {
      // 1. Idempotency Check: if already verified, return idempotent result
      const previousVerification = await otpRepo.getVerification(command.paymentId);
      if (previousVerification) {
        return {
          result: Number(previousVerification.result) as VerifyChallengeResult,
          remainingAttempts: 0,
        };
      }

      // 2. Load active challenge by paymentId
      const challenge = await otpRepo.findByPaymentId(command.paymentId);
      if (!challenge) {
        return {
          result: VerifyChallengeResult.NOT_FOUND,
          remainingAttempts: 0,
        };
      }

      // 3. Compute fingerprint and verify domain rules
      const candidateFingerprint = computeOtpFingerprint(command.otpKey, command.otpCode);
      const decision = challenge.verify(candidateFingerprint);

      let mappedResult: VerifyChallengeResult;
      switch (decision) {
        case 'VALID':
          mappedResult = VerifyChallengeResult.SUCCESS;
          break;
        case 'ALREADY_CONSUMED':
          mappedResult = VerifyChallengeResult.ALREADY_CONSUMED;
          break;
        case 'INVALID':
          mappedResult = VerifyChallengeResult.INVALID_CODE;
          break;
        case 'EXPIRED':
          mappedResult = VerifyChallengeResult.EXPIRED;
          break;
        case 'LOCKED':
          mappedResult = VerifyChallengeResult.LOCKED;
          break;
        default:
          mappedResult = VerifyChallengeResult.UNSPECIFIED;
      }

      // 4. Persist updated challenge state
      await otpRepo.save(challenge);

      // 5. If terminal success, record verification
      if (mappedResult === VerifyChallengeResult.SUCCESS) {
        await otpRepo.recordVerification(
          command.paymentId,
          candidateFingerprint,
          String(mappedResult),
        );
      }

      const remainingAttempts = Math.max(0, 3 - challenge.failedAttempts);

      return {
        result: mappedResult,
        remainingAttempts,
      };
    });
  }
}
