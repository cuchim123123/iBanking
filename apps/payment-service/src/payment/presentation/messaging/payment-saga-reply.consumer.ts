import { Inject, Injectable, Logger } from '@nestjs/common';
import { KAFKA_TOPICS, type SagaReplyEnvelope } from '@ibanking/contracts';
import { submissionFingerprint } from '@ibanking/runtime/partner-identity';
import type { Submission } from '@ibanking/contracts/settlement';
import {
  OBLIGATION_GUARD_REPOSITORY_PORT,
  PAYMENT_OUTBOX_PORT,
  PAYMENT_REPOSITORY_PORT,
  PAYMENT_SAGA_REPOSITORY_PORT,
  PAYMENT_UNIT_OF_WORK_PORT,
  type ObligationGuardRepositoryPort,
  type PaymentOutboxPort,
  type PaymentRepositoryPort,
  type PaymentSagaRepositoryPort,
  type PaymentUnitOfWorkPort,
} from '../../application/ports/payment.ports';
import { SagaCommandDispatcher } from '../../application/saga/saga-command.dispatcher';

@Injectable()
export class PaymentSagaReplyConsumer {
  private readonly logger = new Logger(PaymentSagaReplyConsumer.name);

  constructor(
    @Inject(PAYMENT_REPOSITORY_PORT)
    private readonly paymentRepository: PaymentRepositoryPort,
    @Inject(PAYMENT_SAGA_REPOSITORY_PORT)
    private readonly sagaRepository: PaymentSagaRepositoryPort,
    @Inject(OBLIGATION_GUARD_REPOSITORY_PORT)
    private readonly obligationGuardRepository: ObligationGuardRepositoryPort,
    @Inject(PAYMENT_OUTBOX_PORT)
    private readonly outbox: PaymentOutboxPort,
    @Inject(PAYMENT_UNIT_OF_WORK_PORT)
    private readonly uow: PaymentUnitOfWorkPort,
    private readonly commandDispatcher: SagaCommandDispatcher,
    private readonly partnerBankId: string = 'test-bank',
    private readonly tuitionWindowSeconds: number = 900,
  ) {}

  async handleReply(reply: SagaReplyEnvelope): Promise<boolean> {
    this.logger.debug(
      `Handling saga reply ${reply.replyId} (${reply.replyType}) for payment ${reply.correlationId} status ${reply.status}`,
    );

    return this.uow.transaction(async (client) => {
      // 1. Transactional Inbox Deduplication
      const inboxRes = await client.query<{ event_id: string }>(
        `INSERT INTO consumer_inbox (consumer_name, event_id, event_type, processed_at)
         VALUES ($1, $2, $3, clock_timestamp())
         ON CONFLICT (consumer_name, event_id) DO NOTHING
         RETURNING event_id`,
        ['payment-saga-reply-consumer', reply.replyId, reply.replyType],
      );

      if (inboxRes.rows.length === 0) {
        this.logger.log(`Reply ${reply.replyId} already processed in consumer_inbox`);
        return true;
      }

      const payment = await this.paymentRepository.findByIdForUpdate(reply.correlationId, client);
      if (!payment) {
        this.logger.warn(`Payment ${reply.correlationId} not found for reply ${reply.replyId}`);
        return false;
      }

      const saga = await this.sagaRepository.findById(reply.correlationId, client);
      if (!saga || saga.status === 'COMPLETED' || saga.status === 'FAILED') {
        this.logger.warn(
          `Saga ${reply.correlationId} not in runnable state for reply ${reply.replyId}`,
        );
        return true;
      }

      switch (reply.replyType) {
        case 'account.reply.reserve-funds.v1': {
          if (saga.currentStep !== 'REVALIDATE' && saga.currentStep !== 'AWAITING_RESERVE_REPLY') {
            this.logger.warn(
              `Ignoring late Reserve reply for saga ${saga.id} in step ${saga.currentStep} (status: ${saga.status})`,
            );
            return true;
          }

          if (reply.status === 'SUCCESS') {
            const deadline = new Date(Date.now() + this.tuitionWindowSeconds * 1000);
            const envelopeBody: Submission = {
              obligationId: payment.obligationId,
              expectedVersion: payment.obligationVersion,
              amountVnd: payment.amountVnd.toString(),
              currency: 'VND',
              acceptUntil: deadline.toISOString(),
            };
            const fingerprint = submissionFingerprint(this.partnerBankId, payment.id, envelopeBody);

            payment.placeHold(deadline, envelopeBody, fingerprint);
            await this.paymentRepository.update(payment, client);

            saga.transitionTo('DISPATCH_UNIVERSITY', { envelope: envelopeBody, fingerprint });
            await this.sagaRepository.update(saga, client);

            await this.outbox.append(
              {
                aggregateType: 'Payment',
                aggregateId: payment.id,
                aggregateVersion: payment.version,
                payerId: payment.payerId,
                eventType: 'banking.payment.hold-placed.v1',
                topic: KAFKA_TOPICS.PAYMENT_EVENTS,
                partitionKey: payment.payerId,
                payload: {
                  paymentId: payment.id,
                  payerId: payment.payerId,
                  obligationId: payment.obligationId,
                  amountVnd: payment.amountVnd.toString(),
                  acceptUntil: deadline.toISOString(),
                },
              },
              client,
            );
          } else {
            const reason = reply.code ?? 'INSUFFICIENT_FUNDS';
            payment.markFailed(reason);
            await this.paymentRepository.update(payment, client);
            await this.obligationGuardRepository.release(payment.id, client);

            saga.fail(reason);
            await this.sagaRepository.update(saga, client);

            await this.outbox.append(
              {
                aggregateType: 'Payment',
                aggregateId: payment.id,
                aggregateVersion: payment.version,
                payerId: payment.payerId,
                eventType: 'banking.payment.failed.v1',
                topic: KAFKA_TOPICS.PAYMENT_EVENTS,
                partitionKey: payment.payerId,
                payload: { paymentId: payment.id, payerId: payment.payerId, failureCode: reason },
              },
              client,
            );
          }
          return true;
        }

        case 'account.reply.capture-funds.v1': {
          if (reply.status === 'SUCCESS') {
            saga.transitionTo('POST_LEDGER', { capture: reply.payload });
            await this.sagaRepository.update(saga, client);

            // Forward recovery: Immediately dispatch post-ledger command via Outbox
            await this.commandDispatcher.dispatchPostJournal(payment, saga, client);
          } else {
            this.logger.error(
              `Capture reply returned non-success for payment ${payment.id}: ${reply.code}`,
            );
            saga.scheduleRetry(3000);
            await this.sagaRepository.update(saga, client);
          }
          return true;
        }

        case 'ledger.reply.post-journal.v1': {
          if (reply.status === 'SUCCESS') {
            payment.markSucceeded(saga.payload);
            await this.paymentRepository.update(payment, client);
            await this.obligationGuardRepository.release(payment.id, client);

            saga.complete();
            await this.sagaRepository.update(saga, client);

            await this.outbox.append(
              {
                aggregateType: 'Payment',
                aggregateId: payment.id,
                aggregateVersion: payment.version,
                payerId: payment.payerId,
                eventType: 'banking.payment.captured.v1',
                topic: KAFKA_TOPICS.PAYMENT_EVENTS,
                partitionKey: payment.payerId,
                payload: {
                  paymentId: payment.id,
                  payerId: payment.payerId,
                  obligationId: payment.obligationId,
                  amountVnd: payment.amountVnd.toString(),
                  status: 'SUCCEEDED',
                },
              },
              client,
            );

            await this.outbox.append(
              {
                aggregateType: 'Payment',
                aggregateId: payment.id,
                aggregateVersion: payment.version,
                payerId: payment.payerId,
                eventType: 'banking.email.receipt-requested.v1',
                topic: KAFKA_TOPICS.EMAIL_REQUESTS,
                partitionKey: payment.payerId,
                payload: {
                  kind: 'RECEIPT_EMAIL',
                  paymentId: payment.id,
                  payerId: payment.payerId,
                  recipientEmail: payment.recipientEmail,
                  amountVnd: payment.amountVnd.toString(),
                  completedAt: new Date().toISOString(),
                },
              },
              client,
            );
          } else {
            this.logger.error(`Ledger reply returned non-success for payment ${payment.id}`);
            saga.scheduleRetry(3000);
            await this.sagaRepository.update(saga, client);
          }
          return true;
        }

        case 'account.reply.release-funds.v1': {
          const reason = (saga.payload.reason as string) ?? 'SETTLEMENT_REJECTED';
          payment.markFailed(reason);
          await this.paymentRepository.update(payment, client);
          await this.obligationGuardRepository.release(payment.id, client);

          saga.fail(reason);
          await this.sagaRepository.update(saga, client);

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
                failureCode: reason,
              },
            },
            client,
          );
          return true;
        }

        default:
          this.logger.warn(`Unknown reply type: ${reply.replyType}`);
          return false;
      }
    });
  }
}
