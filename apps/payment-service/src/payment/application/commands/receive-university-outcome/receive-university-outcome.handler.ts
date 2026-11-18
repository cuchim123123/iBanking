import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  PAYMENT_REPOSITORY_PORT,
  PAYMENT_SAGA_REPOSITORY_PORT,
  PAYMENT_UNIT_OF_WORK_PORT,
  type PaymentRepositoryPort,
  type PaymentSagaRepositoryPort,
  type PaymentUnitOfWorkPort,
} from '../../ports/payment.ports';
import { PaymentSagaOrchestrator } from '../../saga/payment-saga.orchestrator';
import type { ReceiveUniversityOutcomeCommand } from './receive-university-outcome.command';

@Injectable()
export class ReceiveUniversityOutcomeHandler {
  private readonly logger = new Logger(ReceiveUniversityOutcomeHandler.name);

  constructor(
    @Inject(PAYMENT_REPOSITORY_PORT)
    private readonly paymentRepository: PaymentRepositoryPort,
    @Inject(PAYMENT_SAGA_REPOSITORY_PORT)
    private readonly sagaRepository: PaymentSagaRepositoryPort,
    @Inject(PAYMENT_UNIT_OF_WORK_PORT)
    private readonly uow: PaymentUnitOfWorkPort,
    private readonly orchestrator: PaymentSagaOrchestrator,
    private readonly partnerBankId: string,
  ) {}

  async execute({ callback }: ReceiveUniversityOutcomeCommand): Promise<boolean> {
    const { eventId, result } = callback;

    if (result.bankId !== this.partnerBankId) {
      this.logger.warn(
        `University callback rejected: bankId mismatch (${result.bankId} !== ${this.partnerBankId})`,
      );
      return false;
    }

    const paymentId = result.paymentId.toLowerCase();

    // Deduplicate in university_inbox
    const inserted = await this.uow.transaction(async (client) => {
      const res = await client.query<{ event_id: string }>(
        `INSERT INTO university_inbox (event_id, payment_id, evidence)
         VALUES ($1, $2, $3)
         ON CONFLICT (event_id) DO NOTHING
         RETURNING event_id`,
        [eventId, paymentId, JSON.stringify(result)],
      );
      return res.rows.length > 0;
    });

    if (!inserted) {
      this.logger.log(`Duplicate University callback ignored for event ${eventId}`);
      return true;
    }

    const payment = await this.paymentRepository.findById(paymentId);
    if (!payment) {
      this.logger.warn(`University callback rejected: Payment ${paymentId} not found`);
      return false;
    }

    if (payment.requestFingerprint && result.requestFingerprint !== payment.requestFingerprint) {
      this.logger.warn(
        `University callback rejected: fingerprint mismatch for Payment ${paymentId}`,
      );
      return false;
    }

    if (payment.status === 'SUCCEEDED' || payment.status === 'FAILED') {
      return true;
    }

    await this.uow.transaction(async (client) => {
      const saga = await this.sagaRepository.findById(paymentId, client);
      if (!saga || saga.status === 'COMPLETED' || saga.status === 'FAILED') {
        return;
      }

      if (result.outcome === 'ACCEPTED') {
        saga.transitionTo('CAPTURE_ACCOUNT', { outcome: result });
        saga.scheduleRetry(0);
        await this.sagaRepository.update(saga, client);
      } else {
        saga.markCompensating(result.code);
        saga.scheduleRetry(0);
        await this.sagaRepository.update(saga, client);
      }
    });

    // Eagerly advance step in background
    void this.orchestrator.executeStep(paymentId).catch(() => {});

    return true;
  }
}
