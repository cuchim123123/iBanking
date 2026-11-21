import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  formatUtcMicrosecondIso,
  KAFKA_TOPICS,
  type VerificationEventEnvelope,
} from '@ibanking/contracts';
import {
  CONSUMER_INBOX_PORT,
  PAYMENT_OUTBOX_PORT,
  PAYMENT_REPOSITORY_PORT,
  PAYMENT_SAGA_REPOSITORY_PORT,
  PAYMENT_UNIT_OF_WORK_PORT,
  type ConsumerInboxPort,
  type PaymentOutboxPort,
  type PaymentRepositoryPort,
  type PaymentSagaRepositoryPort,
  type PaymentUnitOfWorkPort,
  type TransactionHandle,
} from '../../application/ports/payment.ports';
import { PaymentSagaRunner } from '../../application/saga/payment-saga.runner';

@Injectable()
export class VerificationEventConsumer {
  private readonly logger = new Logger(VerificationEventConsumer.name);

  constructor(
    @Inject(PAYMENT_REPOSITORY_PORT)
    private readonly paymentRepository: PaymentRepositoryPort,
    @Inject(PAYMENT_SAGA_REPOSITORY_PORT)
    private readonly sagaRepository: PaymentSagaRepositoryPort,
    @Inject(PAYMENT_OUTBOX_PORT)
    private readonly outbox: PaymentOutboxPort,
    @Inject(PAYMENT_UNIT_OF_WORK_PORT)
    private readonly uow: PaymentUnitOfWorkPort,
    @Inject(CONSUMER_INBOX_PORT)
    private readonly inbox: ConsumerInboxPort,
    @Optional()
    private readonly sagaRunner?: PaymentSagaRunner,
  ) {}

  async handleEvent(event: VerificationEventEnvelope): Promise<boolean> {
    this.logger.debug(
      `Handling verification event ${event.eventId} (${event.eventType}) for payment ${event.payload.paymentId}`,
    );

    let activated = false;

    await this.uow.transaction(async (tx: TransactionHandle) => {
      const isNew = await this.inbox.recordIfNew(
        'payment-verification-event-consumer',
        event.eventId,
        event.eventType,
        tx,
      );
      if (!isNew) {
        this.logger.debug(
          `Verification event ${event.eventId} already processed in consumer_inbox`,
        );
        return;
      }

      const paymentId = event.payload.paymentId.toLowerCase();
      const payment =
        (await this.paymentRepository.findByIdForUpdate(paymentId, tx)) ??
        (await this.paymentRepository.findById(paymentId, tx));

      if (!payment) {
        throw new Error(
          `Payment ${paymentId} not found when processing verification event ${event.eventId}`,
        );
      }

      if (payment.status !== 'PENDING_OTP') {
        this.logger.debug(
          `Payment ${paymentId} is already in status ${payment.status}; verification event ${event.eventId} is a race-safe no-op`,
        );
        return;
      }

      if (event.eventType === 'banking.verification.otp-verified.v1') {
        payment.markProcessing();
        await this.paymentRepository.update(payment, tx);

        const saga = await this.sagaRepository.findById(paymentId, tx);
        if (saga) {
          saga.activateFromOtp();
          await this.sagaRepository.update(saga, tx);
        }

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
              paymentId: payment.id,
              payerId: payment.payerId,
              status: 'PROCESSING',
              verifiedAt: formatUtcMicrosecondIso(new Date()),
            },
          },
          tx,
        );
        activated = true;
        return;
      }

      if (event.eventType === 'banking.verification.otp-failed.v1') {
        const saga = await this.sagaRepository.findById(paymentId, tx);
        if (event.payload.reason === 'OTP_EXPIRED') {
          payment.markExpired();
          await this.paymentRepository.update(payment, tx);
          if (saga) {
            saga.fail('OTP_EXPIRED');
            await this.sagaRepository.update(saga, tx);
          }
          await this.outbox.append(
            {
              aggregateType: 'Payment',
              aggregateId: payment.id,
              aggregateVersion: payment.version,
              payerId: payment.payerId,
              eventType: 'banking.payment.expired.v1',
              topic: KAFKA_TOPICS.PAYMENT_EVENTS,
              partitionKey: payment.payerId,
              payload: {
                paymentId: payment.id,
                payerId: payment.payerId,
                obligationId: payment.obligationId,
                status: 'EXPIRED',
                completedAt: formatUtcMicrosecondIso(new Date()),
              },
            },
            tx,
          );
        } else {
          payment.markFailed('OTP_ATTEMPTS_EXCEEDED');
          await this.paymentRepository.update(payment, tx);
          if (saga) {
            saga.fail('OTP_ATTEMPTS_EXCEEDED');
            await this.sagaRepository.update(saga, tx);
          }
          await this.outbox.append(
            {
              aggregateType: 'Payment',
              aggregateId: payment.id,
              aggregateVersion: payment.version,
              payerId: payment.payerId,
              eventType: 'banking.payment.failed.v1',
              topic: KAFKA_TOPICS.PAYMENT_EVENTS,
              partitionKey: payment.payerId,
              payload: {
                paymentId: payment.id,
                payerId: payment.payerId,
                obligationId: payment.obligationId,
                amountVnd: payment.amountVnd.toString(),
                status: 'FAILED',
                failureCode: 'OTP_ATTEMPTS_EXCEEDED',
                releasedHold: false,
                completedAt: formatUtcMicrosecondIso(new Date()),
              },
            },
            tx,
          );
        }
      }
    });

    if (activated) {
      this.sagaRunner?.wakeUp();
    }

    return true;
  }
}
