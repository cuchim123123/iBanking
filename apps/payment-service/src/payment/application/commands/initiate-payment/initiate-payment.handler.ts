import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { formatUtcMicrosecondIso, KAFKA_TOPICS, uuidv7 } from '@ibanking/contracts';
import { normalizeStudentId } from '@ibanking/contracts/tuition';
import { Payment, PaymentSaga } from '../../../domain';
import {
  ACCOUNT_CLIENT_PORT,
  OBLIGATION_GUARD_REPOSITORY_PORT,
  PAYMENT_OPERATIONS_PORT,
  PAYMENT_OUTBOX_PORT,
  PAYMENT_REPOSITORY_PORT,
  PAYMENT_SAGA_REPOSITORY_PORT,
  PAYMENT_UNIT_OF_WORK_PORT,
  UNIVERSITY_CLIENT_PORT,
  VERIFICATION_CLIENT_PORT,
  type AccountClientPort,
  type ObligationGuardRepositoryPort,
  type PaymentOperationsRepositoryPort,
  type PaymentOutboxPort,
  type PaymentRepositoryPort,
  type PaymentSagaRepositoryPort,
  type PaymentUnitOfWorkPort,
  type UniversityClientPort,
  type VerificationClientPort,
} from '../../ports/payment.ports';
import type { Failure, InitiatePaymentCommand, Pending } from './initiate-payment.command';

@Injectable()
export class InitiatePaymentHandler {
  constructor(
    @Inject(PAYMENT_REPOSITORY_PORT)
    private readonly paymentRepository: PaymentRepositoryPort,
    @Inject(OBLIGATION_GUARD_REPOSITORY_PORT)
    private readonly obligationGuardRepository: ObligationGuardRepositoryPort,
    @Inject(PAYMENT_SAGA_REPOSITORY_PORT)
    private readonly sagaRepository: PaymentSagaRepositoryPort,
    @Inject(PAYMENT_OPERATIONS_PORT)
    private readonly operationsRepository: PaymentOperationsRepositoryPort,
    @Inject(PAYMENT_OUTBOX_PORT)
    private readonly outbox: PaymentOutboxPort,
    @Inject(PAYMENT_UNIT_OF_WORK_PORT)
    private readonly uow: PaymentUnitOfWorkPort,
    @Inject(ACCOUNT_CLIENT_PORT)
    private readonly accountClient: AccountClientPort,
    @Inject(VERIFICATION_CLIENT_PORT)
    private readonly verificationClient: VerificationClientPort,
    @Inject(UNIVERSITY_CLIENT_PORT)
    private readonly universityClient: UniversityClientPort,
    private readonly expectedTermsVersion: string,
    private readonly otpIssuanceLimit: number = 3,
    private readonly otpIssuanceWindowSeconds: number = 300,
  ) {}

  async execute({ data: input }: InitiatePaymentCommand): Promise<Pending | Failure> {
    const invoiceId = input.invoiceId.trim().toLowerCase();
    const studentId = normalizeStudentId(input.studentId);
    const termsVersion = input.termsVersion.trim();

    const fingerprint = createHash('sha256')
      .update(JSON.stringify([invoiceId, studentId, termsVersion]))
      .digest();

    const replay = await this.operationsRepository.findOperation(
      input.payerId,
      'INITIATE',
      input.key,
    );
    if (replay) {
      if (fingerprint.equals(replay.fingerprint)) {
        return replay.response as Pending;
      }
      return { error: 'IDEMPOTENCY_KEY_CONFLICT' };
    }

    if (termsVersion !== this.expectedTermsVersion) {
      return { error: 'INVALID_TERMS_VERSION' };
    }

    const existingGuard = await this.obligationGuardRepository.findByObligationId(invoiceId);
    if (existingGuard) {
      return { error: 'INVOICE_ALREADY_PAID' };
    }

    const obligationRes = await this.universityClient.lookupObligation(invoiceId);
    if (obligationRes.kind === 'unavailable') {
      return { error: 'DEPENDENCY_UNAVAILABLE' };
    }
    if (obligationRes.kind === 'missing') {
      return { error: 'INVOICE_NOT_FOUND' };
    }

    const { obligation } = obligationRes;
    if (obligation.studentId && normalizeStudentId(obligation.studentId) !== studentId) {
      return { error: 'INVOICE_NOT_FOUND' };
    }
    if (obligation.status !== 'OPEN') {
      return { error: 'INVOICE_ALREADY_PAID' };
    }

    let wallet;
    try {
      wallet = await this.accountClient.getWallet(input.payerId);
    } catch {
      return { error: 'DEPENDENCY_UNAVAILABLE' };
    }

    if (!wallet || !wallet.account_id) {
      return { error: 'WALLET_NOT_FOUND' };
    }

    if (BigInt(wallet.available_balance_vnd) < BigInt(obligation.amountVnd)) {
      return { error: 'INSUFFICIENT_FUNDS' };
    }

    const recentIssuanceCount = await this.paymentRepository.countRecentIssuances(
      input.payerId,
      this.otpIssuanceWindowSeconds,
    );
    if (recentIssuanceCount >= this.otpIssuanceLimit) {
      return { error: 'RATE_LIMITED' };
    }

    const paymentId = uuidv7();
    const payment = Payment.create({
      id: paymentId,
      payerId: input.payerId,
      accountId: wallet.account_id,
      obligationId: invoiceId,
      obligationVersion: obligation.version,
      studentId: studentId,
      amountVnd: BigInt(obligation.amountVnd),
      termsVersion: termsVersion,
      recipientEmail: wallet.customer_email,
    });

    // TX 1 (Payment-First Initiation - F-18 / B1): Persist Payment & PaymentSaga before issuing OTP challenge
    await this.uow.transaction(async (client) => {
      await this.paymentRepository.save(payment, client);

      const saga = PaymentSaga.create({
        id: paymentId,
        payload: {
          invoiceId,
          studentId,
          termsVersion,
          amountVnd: obligation.amountVnd.toString(),
        },
        initialStep: 'REVALIDATE',
      });
      saga.scheduleRetry(365 * 86400 * 1000);
      await this.sagaRepository.save(saga, client);
    });

    let challenge;
    try {
      challenge = await this.verificationClient.createChallenge({
        payment_id: paymentId,
        payer_id: input.payerId,
        recipient_email: wallet.customer_email,
        amount_vnd: obligation.amountVnd.toString(),
      });
    } catch {
      return { error: 'DEPENDENCY_UNAVAILABLE' };
    }

    const pending: Pending = {
      paymentId,
      status: 'PENDING_OTP',
      amountVnd: obligation.amountVnd.toString(),
      recipientEmail: wallet.customer_email,
      expiresAt: challenge.expires_at_iso,
    };

    // TX 2: Finalize idempotency operation record and emit initiated.v1 event
    await this.uow.transaction(async (client) => {
      await this.operationsRepository.saveOperation(
        input.payerId,
        'INITIATE',
        input.key,
        fingerprint,
        pending,
        client,
      );

      await this.outbox.append(
        {
          aggregateType: 'Payment',
          aggregateId: payment.id,
          aggregateVersion: payment.version,
          payerId: payment.payerId,
          eventType: 'banking.payment.initiated.v1',
          topic: KAFKA_TOPICS.PAYMENT_EVENTS,
          partitionKey: payment.payerId,
          payload: {
            paymentId: payment.id,
            payerId: payment.payerId,
            accountId: payment.accountId,
            obligationId: payment.obligationId,
            obligationVersion: payment.obligationVersion,
            ...(payment.studentId ? { mssv: payment.studentId } : {}),
            amountVnd: payment.amountVnd.toString(),
            recipientEmail: payment.recipientEmail,
            termsVersion: payment.termsVersion,
            otpDeliveryStatus: 'REQUESTED',
            status: 'PENDING_OTP',
            otpExpiresAt: formatUtcMicrosecondIso(new Date(challenge.expires_at_iso)),
            createdAt: formatUtcMicrosecondIso(new Date()),
          },
        },
        client,
      );
    });

    return pending;
  }
}
