import { randomUUID } from 'node:crypto';
import { ReservationResult, type SagaCommandEnvelope } from '@ibanking/contracts';
import { submissionFingerprint } from '@ibanking/runtime/partner-identity';
import type { PaymentSaga } from '../../apps/payment-service/src/payment/domain';
import type { ParticipantReply } from '../../apps/payment-service/src/payment/domain/participant-evidence';
import type {
  AccountClientPort,
  LedgerClientPort,
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  PaymentUnitOfWorkPort,
  ObligationGuardRepositoryPort,
  UniversityClientPort,
} from '../../apps/payment-service/src/payment/application/ports/payment.ports';
import type { ParticipantEvidencePort } from '../../apps/payment-service/src/payment/application/ports/participant-evidence.port';
import { PaymentSagaOrchestrator } from '../../apps/payment-service/src/payment/application/saga/payment-saga.orchestrator';
import { SagaCommandDispatcher } from '../../apps/payment-service/src/payment/application/saga/saga-command.dispatcher';
import { ProcessSagaReplyHandler } from '../../apps/payment-service/src/payment/application/commands/process-saga-reply/process-saga-reply.handler';
import { ProcessSagaReplyCommand } from '../../apps/payment-service/src/payment/application/commands/process-saga-reply/process-saga-reply.command';
import { encodeSagaCommand } from '../../apps/payment-service/src/payment/infrastructure/messaging/encode-saga-command';
import { claimForTest, workerFixture } from './saga-worker-fixture';

// Drive the actual worker and reply handler. Only the transport between them is a test bridge.
export function grpcSagaFixture(
  payments: PaymentRepositoryPort,
  guards: ObligationGuardRepositoryPort,
  sagas: PaymentSagaRepositoryPort,
  output: PaymentOutboxPort,
  uow: PaymentUnitOfWorkPort,
  account: AccountClientPort,
  ledger: LedgerClientPort,
  university: UniversityClientPort,
  bank: string,
  owners: ParticipantEvidencePort,
) {
  const pending: SagaCommandEnvelope[] = [];
  const outbox: PaymentOutboxPort = {
    append: async (event, tx) => {
      await output.append(event, tx);
      if (event.aggregateType === 'PaymentSaga') pending.push(event.payload as SagaCommandEnvelope);
    },
  };
  const worker = new PaymentSagaOrchestrator(
    payments,
    guards,
    workerFixture(sagas),
    outbox,
    uow,
    university,
    bank,
    900,
    new SagaCommandDispatcher(outbox, encodeSagaCommand),
    20,
    owners,
  );
  let declined = false;
  const replies = new ProcessSagaReplyHandler(
    {
      transaction: (work) =>
        uow.transaction((tx) =>
          work({
            now: async () => new Date(),
            lockPayment: (id) => payments.findByIdForUpdate(id, tx),
            lockSaga: (id) => sagas.findByIdForUpdate!(id, tx),
            savePayment: (p) => payments.update(p, tx),
            saveSaga: (s) => sagas.update(s, tx),
            receive: async () => 'NEW',
            quarantine: async () => {
              throw new Error('Unexpected contradictory reply');
            },
            append: (event) => outbox.append(event, tx),
            releaseGuard: (id) => guards.release(id, tx),
          }),
        ),
    },
    {
      inquire: (id, step) =>
        declined && step === 'RESERVE' ? Promise.resolve(null) : owners.inquire(id, step),
    },
    bank,
    900,
    (id, body) => submissionFingerprint(bank, id, body),
    encodeSagaCommand,
  );

  async function deliver(command: SagaCommandEnvelope): Promise<ParticipantReply> {
    const identity = {
      paymentId: command.correlationId,
      sagaId: command.sagaId,
      commandId: command.commandId,
      replyId: randomUUID(),
    };
    const body = command.payload;
    switch (command.sagaStep) {
      case 'RESERVE': {
        const response = await account.reserveFunds({
          payment_id: identity.paymentId,
          account_id: String(body.accountId),
          amount_vnd: String(body.amountVnd),
          ttl_seconds: Number(body.ttlSeconds),
        });
        declined = response.result === ReservationResult.INSUFFICIENT_FUNDS;
        if (declined)
          return { ...identity, step: 'RESERVE', outcome: 'FAILED', code: 'INSUFFICIENT_FUNDS' };
        if (![ReservationResult.SUCCESS, 'RESERVATION_RESULT_SUCCESS'].includes(response.result))
          throw new Error('Unexpected reserve result');
        return {
          ...identity,
          step: 'RESERVE',
          outcome: 'SUCCESS',
          reservationId: response.reservation_id,
        };
      }
      case 'CAPTURE': {
        const response = await account.captureReservation({
          payment_id: identity.paymentId,
          amount_vnd: String(body.amountVnd),
          operation_reference: String(body.operationReference),
        });
        if (![1, 'CAPTURE_RESULT_SUCCESS'].includes(response.result))
          throw new Error('Unexpected capture result');
        return {
          ...identity,
          step: 'CAPTURE',
          outcome: 'SUCCESS',
          capturedAmountVnd: String(response.captured_amount_vnd),
        };
      }
      case 'RELEASE':
        await account.releaseReservation({
          payment_id: identity.paymentId,
          reason: String(body.reason),
        });
        return { ...identity, step: 'RELEASE', outcome: 'SUCCESS' };
      case 'POST_LEDGER': {
        const response = await ledger.postCaptureJournal({
          payment_id: identity.paymentId,
          payer_account_id: String(body.payerAccountId),
          amount_vnd: String(body.amountVnd),
        });
        if (!response.journal_id) throw new Error('Missing journal');
        return {
          ...identity,
          step: 'POST_LEDGER',
          outcome: 'SUCCESS',
          journalId: response.journal_id,
        };
      }
    }
  }
  return {
    async executeStepWithSaga(saga: PaymentSaga) {
      if (!pending.length && !(await worker.executeStepWithSaga(claimForTest(saga)))) return false;
      const command = pending.shift();
      if (!command) return saga.status === 'COMPLETED';
      let reply: ParticipantReply;
      try {
        reply = await deliver(command);
      } catch (error) {
        if ((error as { code?: number }).code === 14) return false;
        throw error;
      }
      const applied = await replies.execute(new ProcessSagaReplyCommand(reply, randomUUID()));
      return applied && reply.outcome === 'SUCCESS';
    },
  };
}
