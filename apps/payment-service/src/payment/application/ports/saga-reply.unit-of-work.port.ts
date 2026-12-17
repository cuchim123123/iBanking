import type { Payment, PaymentSaga } from '../../domain';
import type { ParticipantReply } from '../../domain/participant-evidence';
import type { PaymentOutboxPort } from './payment.ports';

export const SAGA_REPLY_UNIT_OF_WORK = Symbol('SAGA_REPLY_UNIT_OF_WORK');

export interface SagaReplyTransaction {
  now(): Promise<Date>;
  lockPayment(id: string): Promise<Payment | null>;
  lockSaga(id: string): Promise<PaymentSaga | null>;
  receive(reply: ParticipantReply, digest: string): Promise<'NEW' | 'REPLAY' | 'CONFLICT'>;
  quarantine(reply: ParticipantReply, digest: string, reason: string): Promise<void>;
  savePayment(payment: Payment): Promise<void>;
  saveSaga(saga: PaymentSaga): Promise<void>;
  releaseGuard(paymentId: string): Promise<void>;
  append(event: Parameters<PaymentOutboxPort['append']>[0]): Promise<void>;
}

export interface SagaReplyUnitOfWork {
  transaction<T>(work: (tx: SagaReplyTransaction) => Promise<T>): Promise<T>;
}
