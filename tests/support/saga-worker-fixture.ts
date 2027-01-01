import { randomUUID } from 'node:crypto';
import type { PaymentSaga } from '../../apps/payment-service/src/payment/domain';
import type { PaymentSagaRepositoryPort } from '../../apps/payment-service/src/payment/application/ports/payment.ports';

export function claimForTest(saga: PaymentSaga) {
  if (!saga.claimToken) {
    saga.acquireLease(randomUUID(), 30000, new Date());
    saga.commitVersion();
  }
  return saga;
}

export function workerFixture(repo: PaymentSagaRepositoryPort) {
  return {
    ...repo,
    now: async () => new Date(),
    findByIdForUpdate: repo.findByIdForUpdate!,
    updateClaimed: repo.update,
  };
}
