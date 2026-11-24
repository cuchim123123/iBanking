import { ClaimOtpDeliveryResult } from '@ibanking/contracts';
import { openOtpEnvelope } from '@ibanking/runtime';
import { type VerificationUnitOfWorkPort } from '../ports/verification-unit-of-work.port';

const DEFAULT_OTP_CLAIM_LEASE_MS = 10_000;

export interface ClaimOtpDeliveryCommand {
  paymentId: string;
  otpKey?: string;
  leaseDurationMs?: number;
}

export interface ClaimOtpDeliveryOutput {
  result: ClaimOtpDeliveryResult;
  otpCode: string;
  recipientEmail: string;
  expiresAtIso: string;
}

export class ClaimOtpDeliveryHandler {
  constructor(
    private readonly uow: VerificationUnitOfWorkPort,
    private readonly defaultOtpKey?: string,
    private readonly defaultLeaseMs: number = DEFAULT_OTP_CLAIM_LEASE_MS,
  ) {}

  async execute(command: ClaimOtpDeliveryCommand): Promise<ClaimOtpDeliveryOutput> {
    const otpKey = command.otpKey ?? this.defaultOtpKey;
    if (!otpKey) {
      throw new Error('OTP HMAC key is required for ClaimOtpDeliveryHandler');
    }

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

      const deliveryEligibility = challenge.canDeliverOtp();
      if (deliveryEligibility === 'ALREADY_CONSUMED') {
        return {
          result: ClaimOtpDeliveryResult.ALREADY_CONSUMED,
          otpCode: '',
          recipientEmail: '',
          expiresAtIso: challenge.expiresAt.toISOString(),
        };
      }

      if (deliveryEligibility === 'EXPIRED') {
        await otpRepo.save(challenge);
        await payloads.scrubDeliveryPayload?.(normalizedPaymentId);
        return {
          result: ClaimOtpDeliveryResult.EXPIRED,
          otpCode: '',
          recipientEmail: '',
          expiresAtIso: challenge.expiresAt.toISOString(),
        };
      }

      const leaseDurationMs = command.leaseDurationMs ?? this.defaultLeaseMs;
      const payload = await payloads.claimDeliveryPayload(normalizedPaymentId, leaseDurationMs);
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
        otpCode = openOtpEnvelope(otpKey, normalizedPaymentId, payload.encryptedOtp);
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
