import {
  ChallengeStoreUnavailableError,
  type OtpChallengeStorePort,
} from '../../ports/otp-challenge-store.port';
import type { OtpCryptographyPort } from '../../ports/otp-cryptography.port';
import type { OtpVerificationRecord } from '../../ports/otp-verification-evidence.port';
import type { VerificationUnitOfWorkPort } from '../../ports/verification-unit-of-work.port';
import type { VerifyChallengeCommand, VerifyChallengeOutput } from './verify-challenge.command';

type Attempt =
  | { kind: 'EVIDENCE'; record: OtpVerificationRecord }
  | { kind: 'RESULT'; output: VerifyChallengeOutput }
  | { kind: 'IN_FLIGHT' };

const MAX_IN_FLIGHT_WAIT_MS = 2_000;
const IN_FLIGHT_WAIT_SLICE_MS = 25;

export class VerifyChallengeHandler {
  constructor(
    private readonly store: OtpChallengeStorePort,
    private readonly uow: VerificationUnitOfWorkPort,
    private readonly cryptography: Pick<OtpCryptographyPort, 'fingerprint' | 'fingerprintsMatch'>,
    private readonly maxAttempts = 3,
    private readonly verifyLeaseMs = 5_000,
  ) {}

  async execute(command: VerifyChallengeCommand): Promise<VerifyChallengeOutput> {
    const paymentId = command.paymentId.toLowerCase();
    const fingerprint = this.cryptography.fingerprint(command.otpCode);
    const deadline = performance.now() + MAX_IN_FLIGHT_WAIT_MS;
    do {
      const attempt = await this.evaluate(paymentId, fingerprint, command);
      if (attempt.kind === 'RESULT') return attempt.output;
      if (attempt.kind === 'EVIDENCE') {
        const { record } = attempt;
        if (record.challenge) {
          await this.store
            .finalizeChallenge(paymentId, record.challenge.challengeId)
            .catch(() => undefined);
        }
        const matches =
          record.verifyIdempotencyKey === (command.verifyIdempotencyKey ?? null) &&
          this.cryptography.fingerprintsMatch(fingerprint, record.codeHash);
        return {
          result: record.status === 'LOCKED' ? 'LOCKED' : matches ? 'SUCCESS' : 'ALREADY_CONSUMED',
          remainingAttempts: 0,
        };
      }
      await new Promise<void>((resolve) => setTimeout(resolve, IN_FLIGHT_WAIT_SLICE_MS));
    } while (performance.now() < deadline);
    throw new ChallengeStoreUnavailableError(
      'An OTP verification attempt is still being recovered',
    );
  }

  private evaluate(
    paymentId: string,
    fingerprint: Buffer,
    command: VerifyChallengeCommand,
  ): Promise<Attempt> {
    return this.uow.execute(paymentId, async ({ head, evidenceRepo, now, outbox }) => {
      const existing = await evidenceRepo.findByPaymentId(paymentId);
      if (existing) return { kind: 'EVIDENCE', record: existing };
      const challenge = await head.load();
      if (!challenge)
        return { kind: 'RESULT', output: { result: 'NOT_FOUND', remainingAttempts: 0 } };
      if (challenge.expiresAt <= now)
        return { kind: 'RESULT', output: { result: 'EXPIRED', remainingAttempts: 0 } };

      const fingerprintHex = fingerprint.toString('hex');
      const superseded =
        command.expectedGeneration !== undefined &&
        command.expectedGeneration !== challenge.generation;
      const retiredCode = challenge.priorCodes?.some(
        (prior) => prior.expiresAtMs > now.getTime() && prior.fingerprintHex === fingerprintHex,
      );
      if (superseded || retiredCode) {
        return { kind: 'RESULT', output: { result: 'INVALID_CODE', remainingAttempts: 0 } };
      }

      const decision = await this.store.evaluateAndLockAttempt({
        paymentId,
        expectedChallengeId: challenge.challengeId,
        candidateFingerprintHex: fingerprintHex,
        maxAttempts: command.maxAttempts ?? this.maxAttempts,
        verifyIdempotencyKey: command.verifyIdempotencyKey,
        verifyLeaseMs: this.verifyLeaseMs,
        nowMs: now.getTime(),
      });
      if (decision.kind === 'IN_FLIGHT') return { kind: 'IN_FLIGHT' };
      if (decision.kind === 'INVALID')
        return {
          kind: 'RESULT',
          output: { result: 'INVALID_CODE', remainingAttempts: decision.remainingAttempts },
        };
      if (
        decision.kind === 'MISSING' ||
        decision.kind === 'EXPIRED' ||
        decision.challengeId !== challenge.challengeId ||
        decision.generation !== challenge.generation
      ) {
        return {
          kind: 'RESULT',
          output: { result: 'NOT_FOUND', remainingAttempts: 0, reissueRequired: true },
        };
      }

      const identity = { challengeId: challenge.challengeId, generation: challenge.generation };
      if (decision.kind === 'COMMIT_LOCKED') {
        const outcome = await evidenceRepo.recordLocked(paymentId, 'LOCKED', identity);
        if (outcome.inserted)
          await outbox.publishOtpFailed?.({
            paymentId,
            payerId: decision.payerId,
            reason: 'LOCKED',
          });
        return { kind: 'EVIDENCE', record: outcome.record };
      }
      const outcome = await evidenceRepo.recordVerified({
        paymentId,
        codeHash: fingerprint,
        challenge: identity,
        verifyIdempotencyKey: command.verifyIdempotencyKey,
      });
      if (outcome.inserted)
        await outbox.publishOtpVerified?.({
          paymentId,
          payerId: decision.payerId,
          verifyIdempotencyKey: command.verifyIdempotencyKey,
        });
      return { kind: 'EVIDENCE', record: outcome.record };
    });
  }
}
