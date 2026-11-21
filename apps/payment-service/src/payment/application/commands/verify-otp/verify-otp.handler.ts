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

    // On a new Idempotency-Key, any non-PENDING_OTP payment is already past OTP verification (F-20 / B3)
    if (payment.status !== 'PENDING_OTP') {
      return { error: 'PAYMENT_ALREADY_FINALIZED' };
    }

    let verificationRes;
    try {
      verificationRes = await this.verificationClient.verifyChallenge({
        payment_id: paymentId,
        otp_code: otp,
        verify_idempotency_key: key,
      });
    } catch {
      return { error: 'DEPENDENCY_UNAVAILABLE' };
    }

    if (verificationRes.result === VerifyChallengeResult.SUCCESS) {
      const result = { paymentId, status: 'PROCESSING' };
      await this.uow.transaction(async (client) => {
        const lockedPayment =
          (await this.paymentRepository.findByIdForUpdate(paymentId, client)) ?? payment;

        if (lockedPayment.status === 'PENDING_OTP') {
          lockedPayment.markProcessing();
          await this.paymentRepository.update(lockedPayment, client);

          const saga = await this.sagaRepository.findById(paymentId, client);
          if (saga) {
            saga.activateFromOtp();
            await this.sagaRepository.update(saga, client);
          }

          await this.outbox.append(
            {
              aggregateType: 'Payment',
              aggregateId: lockedPayment.id,
              aggregateVersion: lockedPayment.version,
              payerId: lockedPayment.payerId,
              eventType: 'banking.payment.otp-verified.v1',
              topic: KAFKA_TOPICS.PAYMENT_EVENTS,
              partitionKey: lockedPayment.payerId,
              payload: {
                paymentId,
                payerId: input.payerId,
                status: 'PROCESSING',
                verifiedAt: formatUtcMicrosecondIso(new Date()),
              },
            },
            client,
          );
        }

        await this.operationsRepository.saveOperation(
          input.payerId,
          'VERIFY',
          key,
          fingerprint,
          result,
          client,
        );
      });

      // Eagerly advance step in background without blocking response
      void this.orchestrator.executeStep(paymentId).catch(() => {});

      return result;
    }

    if (verificationRes.result === VerifyChallengeResult.EXPIRED) {
      const failure: AuthorizationResult = { error: 'OTP_EXPIRED' };
      await this.uow.transaction(async (client) => {
        const lockedPayment =
          (await this.paymentRepository.findByIdForUpdate(paymentId, client)) ?? payment;
        if (lockedPayment.status === 'PENDING_OTP') {
          lockedPayment.markExpired();
          await this.paymentRepository.update(lockedPayment, client);
          const saga = await this.sagaRepository.findById(paymentId, client);
          if (saga) {
            saga.fail('OTP_EXPIRED');
            await this.sagaRepository.update(saga, client);
          }
        }
        await this.operationsRepository.saveOperation(
          input.payerId,
          'VERIFY',
          key,
          fingerprint,
          failure,
          client,
        );
      });
      return failure;
    }

    if (verificationRes.result === VerifyChallengeResult.LOCKED) {
      const failure: AuthorizationResult = { error: 'OTP_ATTEMPTS_EXCEEDED' };
      await this.uow.transaction(async (client) => {
        const lockedPayment =
          (await this.paymentRepository.findByIdForUpdate(paymentId, client)) ?? payment;
        if (lockedPayment.status === 'PENDING_OTP') {
          lockedPayment.markFailed('OTP_ATTEMPTS_EXCEEDED');
          await this.paymentRepository.update(lockedPayment, client);
          const saga = await this.sagaRepository.findById(paymentId, client);
          if (saga) {
            saga.fail('OTP_ATTEMPTS_EXCEEDED');
            await this.sagaRepository.update(saga, client);
          }
        }
        await this.operationsRepository.saveOperation(
          input.payerId,
          'VERIFY',
          key,
          fingerprint,
          failure,
          client,
        );
      });
      return failure;
    }

    if (verificationRes.result === VerifyChallengeResult.ALREADY_CONSUMED) {
      return { error: 'PAYMENT_ALREADY_FINALIZED' };
    }

    const invalidFailure: AuthorizationResult = { error: 'OTP_INVALID' };
    await this.uow.transaction(async (client) => {
      await this.operationsRepository.saveOperation(
        input.payerId,
        'VERIFY',
        key,
        fingerprint,
        invalidFailure,
        client,
      );
    });
    return invalidFailure;
  }
}
