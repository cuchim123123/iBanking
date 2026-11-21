import { Inject, Injectable } from '@nestjs/common';
import { ClaimOtpDeliveryResult } from '@ibanking/contracts';
import { openOtpEnvelope } from '@ibanking/runtime';
import {
  VERIFICATION_UNIT_OF_WORK_PORT,
  type VerificationUnitOfWorkPort,
} from '../ports/verification-unit-of-work.port';

export interface ClaimOtpDeliveryCommand {
  paymentId: string;
  otpKey: string;
}

export interface ClaimOtpDeliveryOutput {
  result: ClaimOtpDeliveryResult;
  otpCode: string;
  recipientEmail: string;
  expiresAtIso: string;
}

@Injectable()
export class ClaimOtpDeliveryHandler {
  constructor(
    @Inject(VERIFICATION_UNIT_OF_WORK_PORT)
    private readonly uow: VerificationUnitOfWorkPort,
  ) {}

  async execute(command: ClaimOtpDeliveryCommand): Promise<ClaimOtpDeliveryOutput> {
    return this.uow.execute(async ({ otpRepo, payloads }) => {
      const normalizedPaymentId = command.paymentId.toLowerCase();
      const challenge = await otpRepo.findByPaymentId(normalizedPaymentId);
      if (!challenge) {
        return {
          result: ClaimOtpDeliveryResult.NOT_FOUND,
          otpCode: '',
          recipientEmail: '',
          expiresAtIso: '',
        };
      }

      if (challenge.status === 'CONSUMED' || challenge.status === 'LOCKED') {
        return {
          result: ClaimOtpDeliveryResult.ALREADY_CONSUMED,
          otpCode: '',
          recipientEmail: '',
          expiresAtIso: challenge.expiresAt.toISOString(),
        };
      }

      if (challenge.isExpired()) {
        return {
          result: ClaimOtpDeliveryResult.EXPIRED,
          otpCode: '',
          recipientEmail: '',
          expiresAtIso: challenge.expiresAt.toISOString(),
        };
      }

      const payload = await payloads.claimDeliveryPayload(normalizedPaymentId);
      if (!payload) {
        return {
          result: ClaimOtpDeliveryResult.NOT_FOUND,
          otpCode: '',
          recipientEmail: '',
          expiresAtIso: '',
        };
      }

      let otpCode: string;
      try {
        otpCode = openOtpEnvelope(command.otpKey, normalizedPaymentId, payload.encryptedOtp);
      } catch {
        return {
          result: ClaimOtpDeliveryResult.NOT_FOUND,
          otpCode: '',
          recipientEmail: '',
          expiresAtIso: '',
        };
      }

      return {
        result: ClaimOtpDeliveryResult.SUCCESS,
        otpCode,
        recipientEmail: payload.recipientEmail,
        expiresAtIso: payload.expiresAt.toISOString(),
      };
    });
  }
}
