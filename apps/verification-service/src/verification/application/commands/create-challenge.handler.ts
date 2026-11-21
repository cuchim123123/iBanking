import { randomInt, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sealOtpEnvelope } from '@ibanking/runtime';
import { OtpChallenge } from '../../domain/entities/otp-challenge.entity';
import { computeOtpFingerprint } from '../../domain/policies/otp-fingerprint.policy';
import {
  VERIFICATION_UNIT_OF_WORK_PORT,
  type VerificationUnitOfWorkPort,
} from '../ports/verification-unit-of-work.port';

export interface CreateChallengeCommand {
  paymentId: string;
  payerId: string;
  recipientEmail: string;
  amountVnd: bigint;
  otpKey: string;
}

export interface CreateChallengeResult {
  challengeId: string;
  expiresAtIso: string;
  ttlSeconds: number;
}

@Injectable()
export class CreateChallengeHandler {
  constructor(
    @Inject(VERIFICATION_UNIT_OF_WORK_PORT)
    private readonly uow: VerificationUnitOfWorkPort,
  ) {}

  async execute(command: CreateChallengeCommand): Promise<CreateChallengeResult> {
    const code = randomInt(100000, 1000000).toString();
    const fingerprint = computeOtpFingerprint(command.otpKey, code);
    const challengeId = randomUUID();
    const normalizedPaymentId = command.paymentId.toLowerCase();

    const challenge = OtpChallenge.create({
      id: challengeId,
      paymentId: normalizedPaymentId,
      payerId: command.payerId,
      fingerprint,
      ttlSeconds: 300,
    });

    const sealedEnvelope = sealOtpEnvelope(command.otpKey, normalizedPaymentId, code);

    await this.uow.execute(async ({ otpRepo, outbox, payloads }) => {
      await otpRepo.save(challenge);
      await payloads.saveDeliveryPayload(
        normalizedPaymentId,
        command.recipientEmail,
        sealedEnvelope,
        challenge.expiresAt,
      );
      await outbox.publishOtpEmailRequested({
        paymentId: normalizedPaymentId,
        payerId: command.payerId,
        recipientEmail: command.recipientEmail,
        amountVnd: command.amountVnd,
        expiresAt: challenge.expiresAt,
      });
    });

    return {
      challengeId: challenge.id,
      expiresAtIso: challenge.expiresAt.toISOString(),
      ttlSeconds: 300,
    };
  }
}
