import { MAX_OTP_TTL_SECONDS, OtpChallenge } from '../../../domain/entities/otp-challenge.entity';
import {
  ChallengeStoreUnavailableError,
  type OtpChallengeStorePort,
} from '../../ports/otp-challenge-store.port';
import type { OtpCryptographyPort } from '../../ports/otp-cryptography.port';
import type { VerificationUnitOfWorkPort } from '../../ports/verification-unit-of-work.port';
import type { CreateChallengeCommand } from '../create-challenge/create-challenge.command';

export interface IssuedChallenge {
  challengeId: string;
  expiresAtIso: string;
  ttlSeconds: number;
  generation: number;
}

type Issuance = { kind: 'CREATE' } | { kind: 'REISSUE'; requestKey?: string; eligibleUntil?: Date };

export class ChallengeAlreadyFinalizedError extends Error {
  constructor() {
    super('The payment has a committed verification or lockout');
  }
}

export class ChallengeExpiredError extends Error {
  constructor() {
    super('The OTP window has expired');
  }
}

export class OtpChallengeIssuance {
  constructor(
    private readonly store: OtpChallengeStorePort,
    private readonly uow: VerificationUnitOfWorkPort,
    private readonly cryptography: Pick<OtpCryptographyPort, 'allocate'>,
    private readonly defaultTtlSeconds: number = MAX_OTP_TTL_SECONDS,
  ) {}

  async issue(command: CreateChallengeCommand, action: Issuance): Promise<IssuedChallenge> {
    const paymentId = command.paymentId.toLowerCase();
    const payerId = command.payerId.toLowerCase();
    const issued = await this.uow.execute(
      paymentId,
      async ({ evidenceRepo, head, outbox, now }) => {
        if (await evidenceRepo.findByPaymentId(paymentId))
          throw new ChallengeAlreadyFinalizedError();
        const current = await head.load();
        if (current && current.expiresAt <= now) throw new ChallengeExpiredError();
        if (
          !current &&
          action.kind === 'REISSUE' &&
          (!action.eligibleUntil || !(action.eligibleUntil > now))
        ) {
          throw new ChallengeExpiredError();
        }

        const cached = await this.store.findActiveByPaymentId(paymentId);
        const cacheMatches =
          current &&
          cached?.challengeId === current.challengeId &&
          cached.generation === current.generation;
        const sameRequest =
          action.kind === 'REISSUE' && action.requestKey && action.requestKey === current?.issueKey;
        if (current && (action.kind === 'CREATE' || sameRequest)) {
          if (!cacheMatches) {
            if (action.kind === 'REISSUE')
              throw new ChallengeStoreUnavailableError('A new reissue request is required');
            // Initiation replay may publish the existing response. It cannot recreate the lost secret.
          }
          return {
            challengeId: current.challengeId,
            generation: current.generation,
            expiresAtIso: current.expiresAt.toISOString(),
            ttlSeconds: Math.ceil((current.expiresAt.getTime() - now.getTime()) / 1000),
          };
        }

        const ttlSeconds = OtpChallenge.boundedTtlSeconds(
          command.ttlSeconds ?? this.defaultTtlSeconds,
        );
        const generation = current ? current.generation + 1 : action.kind === 'REISSUE' ? 2 : 1;
        const priorCodes = (current?.priorCodes ?? []).filter(
          ({ expiresAtMs }) => expiresAtMs > now.getTime(),
        );
        const currentFingerprint =
          current?.fingerprintHex ?? (cacheMatches ? cached?.fingerprintHex : undefined);
        if (current && currentFingerprint)
          priorCodes.push({
            fingerprintHex: currentFingerprint,
            expiresAtMs: current.expiresAt.getTime(),
          });
        for (let attempt = 0; attempt < 8; attempt++) {
          const candidate = this.cryptography.allocate(paymentId);
          if (priorCodes.some(({ fingerprintHex }) => fingerprintHex === candidate.fingerprintHex))
            continue;
          const reserved = await this.store.tryCreateActiveChallenge({
            ...candidate,
            paymentId,
            payerId,
            recipientEmail: command.recipientEmail,
            ttlSeconds,
            forceReissue: true,
            generation,
            expectedChallengeId: cached?.challengeId ?? null,
            nowMs: now.getTime(),
          });
          if (reserved.kind === 'CODE_COLLISION') continue;
          if (reserved.kind !== 'CREATED' || reserved.generation !== generation) {
            throw new ChallengeStoreUnavailableError('OTP cache changed during issuance');
          }
          await head.save({
            challengeId: candidate.challengeId,
            generation,
            expiresAt: reserved.expiresAt,
            fingerprintHex: candidate.fingerprintHex,
            priorCodes,
            issueKey: action.kind === 'REISSUE' ? action.requestKey : undefined,
          });
          await outbox.publishOtpEmailRequested({
            challengeId: candidate.challengeId,
            generation,
            paymentId,
            payerId,
            recipientEmail: command.recipientEmail,
            amountVnd: command.amountVnd,
            expiresAt: reserved.expiresAt,
          });
          return {
            challengeId: candidate.challengeId,
            generation,
            expiresAtIso: reserved.expiresAt.toISOString(),
            ttlSeconds: reserved.ttlSeconds,
          };
        }
        throw new ChallengeStoreUnavailableError('Could not reserve a unique OTP');
      },
    );
    await this.store.markOutboxPublished(paymentId, issued.challengeId).catch(() => undefined);
    return issued;
  }
}
