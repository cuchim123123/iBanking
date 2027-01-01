import type { PaymentSaga } from '../../domain';
import type { PaymentSagaRepositoryPort, TransactionHandle } from './payment.ports';

export interface SagaWorkerPort extends Required<
  Pick<PaymentSagaRepositoryPort, 'findByIdForUpdate'>
> {
  now(tx?: TransactionHandle): Promise<Date>;
  updateClaimed(saga: PaymentSaga, tx: TransactionHandle): Promise<void>;
}
