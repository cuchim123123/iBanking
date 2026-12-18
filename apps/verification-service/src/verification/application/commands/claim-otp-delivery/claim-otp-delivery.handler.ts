import type { OtpCryptographyPort } from '../../ports/otp-cryptography.port';
import type { ClaimOtpDeliveryCommand, ClaimOtpDeliveryOutput } from './claim-otp-delivery.command';
import type { OtpChallengeStorePort } from '../../ports/otp-challenge-store.port';
import type { VerificationUnitOfWorkPort } from '../../ports/verification-unit-of-work.port';

export class ClaimOtpDeliveryHandler {
  constructor(
    private readonly store: OtpChallengeStorePort,
    private readonly uow: VerificationUnitOfWorkPort,
    private readonly cryptography: Pick<OtpCryptographyPort, 'open'>,
    private readonly leaseMs = 10_000,
  ) {}

  async execute(command: ClaimOtpDeliveryCommand): Promise<ClaimOtpDeliveryOutput> {
    const paymentId = command.paymentId.toLowerCase();
    return this.uow.execute(paymentId, async ({ evidenceRepo, head, now }) => {
      const evidence = await evidenceRepo.findByPaymentId(paymentId);
      if (evidence)
        return { result: 'ALREADY_CONSUMED', expiresAtIso: evidence.verifiedAt.toISOString() };
      const challenge = await head.load();
      if (!challenge) return { result: 'NOT_FOUND', expiresAtIso: '' };
      const expiresAtIso = challenge.expiresAt.toISOString();
      if (challenge.expiresAt <= now) return { result: 'EXPIRED', expiresAtIso };
      if (
        command.expectedChallengeId
          ? command.expectedChallengeId !== challenge.challengeId
          : challenge.generation > 1
      ) {
        return { result: 'ALREADY_CONSUMED', expiresAtIso };
      }

      const claim = await this.store.claimDeliveryPayload({
        paymentId,
        expectedChallengeId: challenge.challengeId,
        leaseDurationMs: command.leaseDurationMs ?? this.leaseMs,
        nowMs: now.getTime(),
      });
      switch (claim.kind) {
        case 'CLAIMED':
          if (claim.challengeId !== challenge.challengeId)
            return { result: 'ALREADY_CONSUMED', expiresAtIso };
          return {
            result: 'SUCCESS',
            otpCode: this.cryptography.open(paymentId, claim.encryptedOtp),
            recipientEmail: claim.recipientEmail,
            expiresAtIso,
          };
        case 'SUPERSEDED':
        case 'ALREADY_CONSUMED':
          return { result: 'ALREADY_CONSUMED', expiresAtIso };
        case 'EXPIRED':
          return { result: 'EXPIRED', expiresAtIso };
        case 'NOT_FOUND':
        case 'LEASE_ACTIVE':
          return { result: 'NOT_FOUND', expiresAtIso: '' };
      }
    });
  }
}
