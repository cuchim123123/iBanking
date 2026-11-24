import { timingSafeEqual } from 'node:crypto';
import { VerifyChallengeResult } from '@ibanking/contracts';
import { computeOtpFingerprint } from '../../domain/policies/otp-fingerprint.policy';
import { type OtpChallengeStorePort } from '../ports/otp-challenge-store.port';
import {
  type OtpVerificationEvidencePort,
  type OtpVerificationRecord,
} from '../ports/otp-verification-evidence.port';
import { type VerificationUnitOfWorkPort } from '../ports/verification-unit-of-work.port';

export interface VerifyChallengeCommand {
  paymentId: string;
  otpCode: string;
  otpKey?: string;
  verifyIdempotencyKey?: string;
  maxAttempts?: number;
  nowMs?: number;
}

export interface VerifyChallengeOutput {
  result: VerifyChallengeResult;
  remainingAttempts: number;
}

const DEFAULT_VERIFY_LEASE_MS = 5_000;
const IN_FLIGHT_WAIT_SLICE_MS = 25;
const MAX_IN_FLIGHT_WAIT_MS = 2_000;

function matchesDurableVerification(
  record: OtpVerificationRecord,
  candidateFingerprint: Buffer,
  verifyIdempotencyKey?: string,
): boolean {
  const hashMatches =
    candidateFingerprint.length === record.codeHash.length &&
    timingSafeEqual(candidateFingerprint, record.codeHash);
  const keyMatches =
    !record.verifyIdempotencyKey ||
    !verifyIdempotencyKey ||
    record.verifyIdempotencyKey === verifyIdempotencyKey;
  return hashMatches && keyMatches;
}

export class VerifyChallengeHandler {
  constructor(
    private readonly store: OtpChallengeStorePort,
    private readonly evidenceReadRepo: OtpVerificationEvidencePort,
    private readonly uow: VerificationUnitOfWorkPort,
    private readonly defaultOtpKey?: string,
    private readonly defaultMaxAttempts: number = 3,
    private readonly verifyLeaseMs: number = DEFAULT_VERIFY_LEASE_MS,
  ) {}

  async execute(command: VerifyChallengeCommand): Promise<VerifyChallengeOutput> {
    const normalizedPaymentId = command.paymentId.toLowerCase();
    const otpKey = command.otpKey ?? this.defaultOtpKey;
    if (!otpKey) {
      throw new Error('OTP HMAC key is required for VerifyChallengeHandler');
    }

    const maxAttempts = command.maxAttempts ?? this.defaultMaxAttempts;
    const candidateFingerprint = computeOtpFingerprint(otpKey, command.otpCode);
    const candidateFingerprintHex = candidateFingerprint.toString('hex');

    // 1. Check durable PostgreSQL verification/lockout ledger FIRST so Redis loss can never allow replay or bypass.
    const existingDurable = await this.evidenceReadRepo.findByPaymentId(normalizedPaymentId);
    if (existingDurable) {
      return this.resolveFromDurableEvidence(
        normalizedPaymentId,
        existingDurable,
        candidateFingerprint,
        command.verifyIdempotencyKey,
      );
    }

    // 2. Atomically evaluate & claim Redis attempt/verification lease (handling concurrent in-flight winners).
    const deadlineMs = Date.now() + MAX_IN_FLIGHT_WAIT_MS;
    while (true) {
      const decision = await this.store.evaluateAndLockAttempt({
        paymentId: normalizedPaymentId,
        candidateFingerprintHex,
        maxAttempts,
        verifyIdempotencyKey: command.verifyIdempotencyKey,
        verifyLeaseMs: this.verifyLeaseMs,
        ...(command.nowMs !== undefined ? { nowMs: command.nowMs } : {}),
      });

      if (decision.kind === 'IN_FLIGHT') {
        const committed = await this.evidenceReadRepo.findByPaymentId(normalizedPaymentId);
        if (committed) {
          return this.resolveFromDurableEvidence(
            normalizedPaymentId,
            committed,
            candidateFingerprint,
            command.verifyIdempotencyKey,
          );
        }
        if (Date.now() < deadlineMs) {
          await new Promise((resolve) => setTimeout(resolve, IN_FLIGHT_WAIT_SLICE_MS));
          continue;
        }
        return {
          result: VerifyChallengeResult.ALREADY_CONSUMED,
          remainingAttempts: 0,
        };
      }

      if (decision.kind === 'MISSING') {
        const racedDurable = await this.evidenceReadRepo.findByPaymentId(normalizedPaymentId);
        if (racedDurable) {
          return this.resolveFromDurableEvidence(
            normalizedPaymentId,
            racedDurable,
            candidateFingerprint,
            command.verifyIdempotencyKey,
          );
        }
        return {
          result: VerifyChallengeResult.NOT_FOUND,
          remainingAttempts: 0,
        };
      }

      if (decision.kind === 'INVALID') {
        return {
          result: VerifyChallengeResult.INVALID_CODE,
          remainingAttempts: decision.remainingAttempts,
        };
      }

      if (decision.kind === 'EXPIRED') {
        await this.uow.execute(async ({ evidenceRepo, outbox }) => {
          const durable = await evidenceRepo.findByPaymentId(normalizedPaymentId);
          if (!durable) {
            await outbox.publishOtpFailed?.({
              paymentId: normalizedPaymentId,
              payerId: decision.payerId,
              reason: 'EXPIRED',
            });
          }
        });
        return {
          result: VerifyChallengeResult.EXPIRED,
          remainingAttempts: 0,
        };
      }

      if (decision.kind === 'COMMIT_LOCKED') {
        const lockOutcome = await this.uow.execute(async ({ evidenceRepo, outbox }) => {
          const outcome = await evidenceRepo.recordLocked(normalizedPaymentId, 'LOCKED');
          if (outcome.inserted) {
            await outbox.publishOtpFailed?.({
              paymentId: normalizedPaymentId,
              payerId: decision.payerId,
              reason: 'LOCKED',
            });
          }
          return outcome;
        });

        await this.store
          .finalizeChallenge(normalizedPaymentId, decision.fingerprintHex)
          .catch(() => undefined);

        if (lockOutcome.record.status === 'CONSUMED') {
          return this.mapConsumedRecord(
            lockOutcome.record,
            candidateFingerprint,
            command.verifyIdempotencyKey,
          );
        }

        return {
          result: VerifyChallengeResult.LOCKED,
          remainingAttempts: 0,
        };
      }

      // 3. decision.kind === 'COMMIT_VERIFIED': persist durable verification + outbox atomically in PG.
      const verifyOutcome = await this.uow.execute(async ({ evidenceRepo, outbox }) => {
        const outcome = await evidenceRepo.recordVerified({
          paymentId: normalizedPaymentId,
          codeHash: candidateFingerprint,
          result: String(VerifyChallengeResult.SUCCESS),
          verifyIdempotencyKey: command.verifyIdempotencyKey,
        });
        if (outcome.inserted) {
          await outbox.publishOtpVerified?.({
            paymentId: normalizedPaymentId,
            payerId: decision.payerId,
            verifyIdempotencyKey: command.verifyIdempotencyKey,
          });
        }
        return outcome;
      });

      await this.store
        .finalizeChallenge(normalizedPaymentId, decision.fingerprintHex)
        .catch(() => undefined);

      if (verifyOutcome.record.status === 'LOCKED') {
        return {
          result: VerifyChallengeResult.LOCKED,
          remainingAttempts: 0,
        };
      }

      return this.mapConsumedRecord(
        verifyOutcome.record,
        candidateFingerprint,
        command.verifyIdempotencyKey,
      );
    }
  }

  private async resolveFromDurableEvidence(
    paymentId: string,
    record: OtpVerificationRecord,
    candidateFingerprint: Buffer,
    verifyIdempotencyKey?: string,
  ): Promise<VerifyChallengeOutput> {
    await this.store
      .finalizeChallenge(
        paymentId,
        record.codeHash.length > 0 ? record.codeHash.toString('hex') : undefined,
      )
      .catch(() => undefined);

    if (record.status === 'LOCKED') {
      return {
        result: VerifyChallengeResult.LOCKED,
        remainingAttempts: 0,
      };
    }

    return this.mapConsumedRecord(record, candidateFingerprint, verifyIdempotencyKey);
  }

  private mapConsumedRecord(
    record: OtpVerificationRecord,
    candidateFingerprint: Buffer,
    verifyIdempotencyKey?: string,
  ): VerifyChallengeOutput {
    if (matchesDurableVerification(record, candidateFingerprint, verifyIdempotencyKey)) {
      return {
        result: Number(record.result) as VerifyChallengeResult,
        remainingAttempts: 0,
      };
    }

    return {
      result: VerifyChallengeResult.ALREADY_CONSUMED,
      remainingAttempts: 0,
    };
  }
}
