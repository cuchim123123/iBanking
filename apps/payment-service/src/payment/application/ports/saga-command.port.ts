import type { Payment, PaymentSaga } from '../../domain';
import type { PaymentOutboxPort } from './payment.ports';

export type ParticipantIntent =
  | { step: 'RESERVE'; ttlSeconds: number }
  | { step: 'CAPTURE' }
  | { step: 'RELEASE'; reason: string }
  | { step: 'POST_LEDGER' };

export type SagaCommandEncoder = (
  payment: Payment,
  saga: PaymentSaga,
  intent: ParticipantIntent,
  now: Date,
) => {
  commandId: string;
  event: Parameters<PaymentOutboxPort['append']>[0];
};
