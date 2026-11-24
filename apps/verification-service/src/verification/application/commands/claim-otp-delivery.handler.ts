import { ClaimOtpDeliveryResult } from '@ibanking/contracts';
import { openOtpEnvelope } from '@ibanking/runtime';
import { type OtpChallengeStorePort } from '../ports/otp-challenge-store.port';
import { type OtpVerificationEvidencePort } from '../ports/otp-verification-evidence.port';

const DEFAULT_OTP_CLAIM_LEASE_MS = 10_000;

export interface ClaimOtpDeliveryCommand {
  paymentId: string;
  expectedChallengeId?: string;
  otpKey?: string;
  leaseDurationMs?: number;
  nowMs?: number;
}

export interface ClaimOtpDeliveryOutput {
  result: ClaimOtpDeliveryResult;
  otpCode: string;
  recipientEmail: string;
  expiresAtIso: string;
}

export class ClaimOtpDeliveryHandler {
  constructor(
    private readonly store: OtpChallengeStorePort,
    private readonly evidenceReadRepo: OtpVerificationEvidencePort,
    private readonly defaultOtpKey?: string,
    private readonly defaultLeaseMs: number = DEFAULT_OTP_CLAIM_LEASE_MS,
  ) {}

  async execute(command: ClaimOtpDeliveryCommand): Promise<ClaimOtpDeliveryOutput> {
    const otpKey = command.otpKey ?? this.defaultOtpKey;
    if (!otpKey) {
      throw new Error('OTP HMAC key is required for ClaimOtpDeliveryHandler');
    }

    const normalizedPaymentId = command.paymentId.toLowerCase();
    const leaseDurationMs = command.leaseDurationMs ?? this.defaultLeaseMs;

    const claim = await this.store.claimDeliveryPayload({
      paymentId: normalizedPaymentId,
      ...(command.expectedChallengeId ? { expectedChallengeId: command.expectedChallengeId } : {}),
      leaseDurationMs,
      ...(command.nowMs !== undefined ? { nowMs: command.nowMs } : {}),
    });

    if (claim.kind === 'ALREADY_CONSUMED' || claim.kind === 'SUPERSEDED') {
      return {
        result: ClaimOtpDeliveryResult.ALREADY_CONSUMED,
        otpCode: '',
        recipientEmail: '',
        expiresAtIso: claim.expiresAt.toISOString(),
      };
    }

    if (claim.kind === 'EXPIRED') {
      return {
        result: ClaimOtpDeliveryResult.EXPIRED,
        otpCode: '',
        recipientEmail: '',
        expiresAtIso: claim.expiresAt.toISOString(),
      };
    }

    if (claim.kind === 'LEASE_ACTIVE') {
      return {
        result: ClaimOtpDeliveryResult.NOT_FOUND,
        otpCode: '',
        recipientEmail: '',
        expiresAtIso: '',
      };
    }

    if (claim.kind === 'NOT_FOUND') {
      const durable = await this.evidenceReadRepo.findByPaymentId(normalizedPaymentId);
      if (durable) {
        return {
          result: ClaimOtpDeliveryResult.ALREADY_CONSUMED,
          otpCode: '',
          recipientEmail: '',
          expiresAtIso: durable.verifiedAt.toISOString(),
        };
      }
      return {
        result: ClaimOtpDeliveryResult.NOT_FOUND,
        otpCode: '',
        recipientEmail: '',
        expiresAtIso: '',
      };
    }

    let otpCode: string;
    try {
      otpCode = openOtpEnvelope(otpKey, normalizedPaymentId, claim.encryptedOtp);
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
      recipientEmail: claim.recipientEmail,
      expiresAtIso: claim.expiresAt.toISOString(),
    };
  }
}
