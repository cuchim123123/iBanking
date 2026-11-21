import { Inject, Injectable, Logger } from '@nestjs/common';
import { formatUtcMicrosecondIso, KAFKA_TOPICS, type SagaReplyEnvelope } from '@ibanking/contracts';
import { submissionFingerprint } from '@ibanking/runtime/partner-identity';
import type { Submission } from '@ibanking/contracts/settlement';
import {
  CONSUMER_INBOX_PORT,
  OBLIGATION_GUARD_REPOSITORY_PORT,
  PAYMENT_OUTBOX_PORT,
  PAYMENT_REPOSITORY_PORT,
  PAYMENT_SAGA_REPOSITORY_PORT,
  PAYMENT_UNIT_OF_WORK_PORT,
  type ConsumerInboxPort,
  type ObligationGuardRepositoryPort,
  type PaymentOutboxPort,
  type PaymentRepositoryPort,
  type PaymentSagaRepositoryPort,
  type PaymentUnitOfWorkPort,
  type TransactionHandle,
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
    @Inject(CONSUMER_INBOX_PORT)
    private readonly inbox: ConsumerInboxPort,
    private readonly commandDispatcher: SagaCommandDispatcher,
    private readonly partnerBankId: string = 'test-bank',
    private readonly tuitionWindowSeconds: number = 900,
  ) {}

  async handleReply(reply: SagaReplyEnvelope): Promise<boolean> {
    this.logger.debug(
      `Handling saga reply ${reply.replyId} (${reply.replyType}) for payment ${reply.correlationId} status ${reply.status}`,
    );

    return this.uow.transaction(async (tx: TransactionHandle) => {
      // 1. Transactional Inbox Deduplication via dedicated port
      const isNew = await this.inbox.recordIfNew(
        'payment-saga-reply-consumer',
        reply.replyId,
        reply.replyType,
        tx,
      );

      if (!isNew) {
        this.logger.log(`Reply ${reply.replyId} already processed in consumer_inbox`);
        return true;
      }

      const payment = await this.paymentRepository.findByIdForUpdate(reply.correlationId, tx);
      if (!payment) {
        this.logger.warn(`Payment ${reply.correlationId} not found for reply ${reply.replyId}`);
        return false;
      }

      const saga = await this.sagaRepository.findById(reply.correlationId, tx);
      if (!saga || saga.status === 'COMPLETED' || saga.status === 'FAILED') {
        this.logger.warn(
          `Saga ${reply.correlationId} not in runnable state for reply ${reply.replyId}`,
        );
        return true;
      }

      if (saga.status === 'COMPENSATING' && reply.replyType !== 'account.reply.release-funds.v1') {
        this.logger.warn(
          `Dropping late reply ${reply.replyId} (${reply.replyType}) as saga is already COMPENSATING`,
        );
        return true;
      }

      if (saga.lastCommandId && reply.commandId && saga.lastCommandId !== reply.commandId) {
        this.logger.warn(
          `Dropping stale reply ${reply.replyId} for saga ${payment.id}: commandId mismatch (expected ${saga.lastCommandId}, received ${reply.commandId})`,
        );
        return true;
      }

      switch (reply.replyType) {
        case 'account.reply.reserve-funds.v1': {
          if (saga.currentStep !== 'REVALIDATE' && saga.currentStep !== 'AWAITING_RESERVE_REPLY') {
            this.logger.warn(
              `Dropping reserve reply ${reply.replyId} because saga ${payment.id} is in step ${saga.currentStep}`,
            );
            return true;
          }

          if (reply.status === 'SUCCESS') {
            saga.transitionTo('DISPATCH_UNIVERSITY', { reservation: reply.payload });

            const acceptUntil = new Date(Date.now() + this.tuitionWindowSeconds * 1000);
            const submissionPayload: Submission = {
              obligationId: payment.obligationId,
              expectedVersion: payment.obligationVersion,
              amountVnd: payment.amountVnd.toString(),
              currency: 'VND',
              acceptUntil: acceptUntil.toISOString(),
            };

            const fingerprint = submissionFingerprint(
              this.partnerBankId,
              payment.id,
              submissionPayload,
            );

            payment.placeHold(acceptUntil, submissionPayload, fingerprint);
            await this.paymentRepository.update(payment, tx);
            await this.sagaRepository.update(saga, tx);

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
                  status: 'AWAITING_UNIVERSITY',
                  acceptUntil: formatUtcMicrosecondIso(acceptUntil),
                },
              },
              tx,
            );
          } else {
            this.logger.warn(`Reserve funds rejected for payment ${payment.id}: ${reply.code}`);
            payment.markFailed(`RESERVE_FAILED_${reply.code}`);
            await this.paymentRepository.update(payment, tx);
            await this.obligationGuardRepository.release(payment.id, tx);

            saga.fail(`RESERVE_FAILED_${reply.code}`);
            await this.sagaRepository.update(saga, tx);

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
                  failureCode: `RESERVE_FAILED_${reply.code}`,
                  releasedHold: false,
                  completedAt: formatUtcMicrosecondIso(new Date()),
                },
              },
              tx,
            );
          }
          return true;
        }

        case 'account.reply.capture-funds.v1': {
          if (
            saga.currentStep !== 'CAPTURE_ACCOUNT' &&
            saga.currentStep !== 'AWAITING_CAPTURE_REPLY'
          ) {
            this.logger.warn(
              `Dropping capture reply ${reply.replyId} because saga ${payment.id} is in step ${saga.currentStep}`,
            );
            return true;
          }

          if (reply.status === 'SUCCESS') {
            saga.transitionTo('POST_LEDGER', { capture: reply.payload });

            // Forward recovery: Immediately dispatch post-ledger command via Outbox BEFORE updating saga so active_command_id is persisted
            await this.commandDispatcher.dispatchPostJournal(payment, saga, tx);
            await this.sagaRepository.update(saga, tx);
          } else {
            this.logger.error(
              `Capture reply returned non-success for payment ${payment.id}: ${reply.code}`,
            );
            saga.scheduleRetry(3000);
            await this.sagaRepository.update(saga, tx);
          }
          return true;
        }

        case 'ledger.reply.post-journal.v1': {
          if (saga.currentStep !== 'POST_LEDGER' && saga.currentStep !== 'AWAITING_LEDGER_REPLY') {
            this.logger.warn(
              `Dropping ledger reply ${reply.replyId} because saga ${payment.id} is in step ${saga.currentStep}`,
            );
            return true;
          }

          if (reply.status === 'SUCCESS') {
            payment.markSucceeded(saga.payload);
            await this.paymentRepository.update(payment, tx);
            await this.obligationGuardRepository.release(payment.id, tx);

            saga.complete();
            await this.sagaRepository.update(saga, tx);

            const journalId =
              typeof reply.payload === 'object' &&
              reply.payload !== null &&
              'journalId' in reply.payload
                ? String((reply.payload as { journalId?: string }).journalId)
                : payment.id;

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
                  accountId: payment.accountId,
                  obligationId: payment.obligationId,
                  ...(payment.studentId ? { mssv: payment.studentId } : {}),
                  amountVnd: payment.amountVnd.toString(),
                  recipientEmail: payment.recipientEmail,
                  journalId,
                  completedAt: formatUtcMicrosecondIso(new Date()),
                },
              },
              tx,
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
                  completedAt: formatUtcMicrosecondIso(new Date()),
                },
              },
              tx,
            );
          } else {
            this.logger.error(`Ledger reply returned non-success for payment ${payment.id}`);
            saga.scheduleRetry(3000);
            await this.sagaRepository.update(saga, tx);
          }
          return true;
        }

        case 'account.reply.release-funds.v1': {
          if (
            saga.status !== 'COMPENSATING' ||
            (saga.currentStep !== 'COMPENSATE_RELEASE' &&
              saga.currentStep !== 'AWAITING_RELEASE_REPLY')
          ) {
            this.logger.warn(
              `Dropping release reply ${reply.replyId} because saga ${payment.id} is in status ${saga.status}, step ${saga.currentStep}`,
            );
            return true;
          }

          if (reply.status !== 'SUCCESS') {
            this.logger.error(
              `Release funds reply failed for payment ${payment.id}: ${reply.code}. Retrying release; hold remains unreleased.`,
            );
            saga.scheduleRetry(3000);
            await this.sagaRepository.update(saga, tx);
            return true;
          }

          const reason = (saga.payload.reason as string) ?? 'SETTLEMENT_REJECTED';
          payment.markFailed(reason);
          await this.paymentRepository.update(payment, tx);
          await this.obligationGuardRepository.release(payment.id, tx);

          saga.fail(reason);
          await this.sagaRepository.update(saga, tx);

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
                releasedHold: true,
                completedAt: formatUtcMicrosecondIso(new Date()),
              },
            },
            tx,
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
