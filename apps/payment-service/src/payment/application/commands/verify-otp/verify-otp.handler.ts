import { Inject, Injectable } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { formatUtcMicrosecondIso, KAFKA_TOPICS, VerifyChallengeResult } from '@ibanking/contracts';
import {
  PAYMENT_OPERATIONS_PORT,
  PAYMENT_OUTBOX_PORT,
  PAYMENT_REPOSITORY_PORT,
  PAYMENT_SAGA_REPOSITORY_PORT,
  PAYMENT_UNIT_OF_WORK_PORT,
  VERIFICATION_CLIENT_PORT,
  type PaymentOperationsRepositoryPort,
  type PaymentOutboxPort,
  type PaymentRepositoryPort,
  type PaymentSagaRepositoryPort,
  type PaymentUnitOfWorkPort,
  type VerificationClientPort,
} from '../../ports/payment.ports';
import { PaymentSagaOrchestrator } from '../../saga/payment-saga.orchestrator';
import type { AuthorizationResult, VerifyOtpCommand } from './verify-otp.command';

@Injectable()
export class VerifyOtpHandler {
  constructor(
    @Inject(PAYMENT_REPOSITORY_PORT)
    private readonly paymentRepository: PaymentRepositoryPort,
    @Inject(PAYMENT_SAGA_REPOSITORY_PORT)
    private readonly sagaRepository: PaymentSagaRepositoryPort,
    @Inject(PAYMENT_OPERATIONS_PORT)
    private readonly operationsRepository: PaymentOperationsRepositoryPort,
    @Inject(PAYMENT_OUTBOX_PORT)
    private readonly outbox: PaymentOutboxPort,
    @Inject(PAYMENT_UNIT_OF_WORK_PORT)
    private readonly uow: PaymentUnitOfWorkPort,
    @Inject(VERIFICATION_CLIENT_PORT)
    private readonly verificationClient: VerificationClientPort,
    private readonly orchestrator: PaymentSagaOrchestrator,
    private readonly otpKey: string,
  ) {}

  async execute({ data: input }: VerifyOtpCommand): Promise<AuthorizationResult> {
    const paymentId = input.paymentId.toLowerCase();
    const key = input.key.trim();
    const otp = input.otp.trim();

    const fingerprint = createHmac('sha256', this.otpKey)
      .update(JSON.stringify(['verify', paymentId, otp]))
      .digest();

    const replay = await this.operationsRepository.findOperation(input.payerId, 'VERIFY', key);
    if (replay) {
      if (fingerprint.equals(replay.fingerprint)) {
        return replay.response as AuthorizationResult;
      }
      return { error: 'IDEMPOTENCY_KEY_CONFLICT' };
    }

    const payment = await this.paymentRepository.findById(paymentId);
    if (!payment || payment.payerId !== input.payerId) {
      return { error: 'PAYMENT_NOT_FOUND' };
    }

    if (payment.status !== 'PENDING_OTP') {
      if (
        payment.status === 'PROCESSING' ||
        payment.status === 'AWAITING_UNIVERSITY' ||
        payment.status === 'SUCCEEDED'
      ) {
        return { paymentId, status: payment.status };
      }
      return { error: 'PAYMENT_ALREADY_FINALIZED' };
    }

    let verificationRes;
    try {
      verificationRes = await this.verificationClient.verifyChallenge({
        payment_id: paymentId,
        otp_code: otp,
      });
    } catch {
      return { error: 'OTP_INVALID' };
    }

    if (verificationRes.result === VerifyChallengeResult.SUCCESS) {
      const result = { paymentId, status: 'PROCESSING' };
      await this.uow.transaction(async (client) => {
        payment.markProcessing();
        await this.paymentRepository.update(payment, client);

        const saga = await this.sagaRepository.findById(paymentId, client);
        if (saga) {
          saga.scheduleRetry(0);
          await this.sagaRepository.update(saga, client);
        }

        await this.operationsRepository.saveOperation(
          input.payerId,
          'VERIFY',
          key,
          fingerprint,
          result,
          client,
        );

        await this.outbox.append(
          {
            aggregateType: 'Payment',
            aggregateId: payment.id,
            aggregateVersion: payment.version,
            payerId: payment.payerId,
            eventType: 'banking.payment.otp-verified.v1',
            topic: KAFKA_TOPICS.PAYMENT_EVENTS,
            partitionKey: payment.payerId,
            payload: {
              paymentId,
              payerId: input.payerId,
              status: 'PROCESSING',
              verifiedAt: formatUtcMicrosecondIso(new Date()),
            },
          },
          client,
        );
      });

      // Eagerly advance step in background without blocking response
      void this.orchestrator.executeStep(paymentId).catch(() => {});

      return result;
    }

    if (verificationRes.result === VerifyChallengeResult.EXPIRED) {
      await this.uow.transaction(async (client) => {
        payment.markExpired();
        await this.paymentRepository.update(payment, client);
      });
      return { error: 'OTP_EXPIRED' };
    }

    if (verificationRes.result === VerifyChallengeResult.LOCKED) {
      return { error: 'OTP_ATTEMPTS_EXCEEDED' };
    }

    if (verificationRes.result === VerifyChallengeResult.ALREADY_CONSUMED) {
      return { error: 'PAYMENT_ALREADY_FINALIZED' };
    }

    return { error: 'OTP_INVALID' };
  }
}
