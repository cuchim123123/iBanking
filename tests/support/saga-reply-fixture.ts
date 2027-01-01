import { encodeSagaCommand } from '../../apps/payment-service/src/payment/infrastructure/messaging/encode-saga-command';
import {
  SAGA_COMMAND_TOPICS,
  sagaReplyEnvelopeSchema,
  type SagaReplyEnvelope,
} from '@ibanking/contracts';
import { submissionFingerprint } from '@ibanking/runtime/partner-identity';
import { ProcessSagaReplyHandler } from '../../apps/payment-service/src/payment/application/commands/process-saga-reply/process-saga-reply.handler';
import type {
  ConsumerInboxPort,
  ObligationGuardRepositoryPort,
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  PaymentUnitOfWorkPort,
  SagaWakeUpPort,
} from '../../apps/payment-service/src/payment/application/ports/payment.ports';
import type { ParticipantEvidencePort } from '../../apps/payment-service/src/payment/application/ports/participant-evidence.port';
import { PaymentSagaReplyConsumer } from '../../apps/payment-service/src/payment/infrastructure/messaging/payment-saga-reply.consumer';

export function makeSagaReplyFixture(
  payments: PaymentRepositoryPort,
  sagas: PaymentSagaRepositoryPort,
  guards: ObligationGuardRepositoryPort,
  outbox: PaymentOutboxPort,
  uow: PaymentUnitOfWorkPort,
  inbox: ConsumerInboxPort,
  owners: ParticipantEvidencePort,
  bankId = 'test-bank',
  seconds = 900,
  wake?: SagaWakeUpPort,
) {
  const handler = new ProcessSagaReplyHandler(
    {
      transaction: (work) =>
        uow.transaction((tx) =>
          work({
            now: async () => new Date(),
            lockPayment: (id) => payments.findByIdForUpdate(id, tx),
            lockSaga: (id) =>
              sagas.findByIdForUpdate ? sagas.findByIdForUpdate(id, tx) : sagas.findById(id, tx),
            receive: async (reply) =>
              (await inbox.recordIfNew(
                'payment-saga-reply-consumer',
                reply.replyId,
                reply.step,
                tx,
              ))
                ? 'NEW'
                : 'REPLAY',
            quarantine: async () => undefined,
            savePayment: (payment) => payments.update(payment, tx),
            saveSaga: (saga) => sagas.update(saga, tx),
            releaseGuard: (id) => guards.release(id, tx),
            append: (event) => outbox.append(event, tx),
          }),
        ),
    },
    owners,
    bankId,
    seconds,
    (id, input) => submissionFingerprint(bankId, id, input),
    encodeSagaCommand,
    wake,
  );
  const consumer = new PaymentSagaReplyConsumer(handler);
  return {
    handleReply: (message: SagaReplyEnvelope) =>
      consumer.handleReply(sagaReplyEnvelopeSchema.parse(message), {
        key: message.correlationId,
        topic:
          message.sagaStep === 'POST_LEDGER'
            ? SAGA_COMMAND_TOPICS.LEDGER_REPLIES
            : SAGA_COMMAND_TOPICS.ACCOUNT_REPLIES,
      }),
  };
}
