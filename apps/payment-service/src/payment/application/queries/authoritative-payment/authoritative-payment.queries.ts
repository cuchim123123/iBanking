import { formatUtcMicrosecondIso } from '@ibanking/contracts';
import type { PaymentRepositoryPort, PaymentSagaRepositoryPort } from '../../ports/payment.ports';

export interface AuthoritativePaymentView {
  paymentId: string;
  payerId: string;
  accountId: string;
  obligationId: string;
  studentId: string;
  amountVnd: string;
  status: string;
  failureCode: string;
  version: number;
  createdAtIso: string;
  completedAtIso: string;
  termsVersion: string;
  recipientEmail: string;
}

export interface AuthoritativePaymentTimelineView {
  paymentId: string;
  status: string;
  steps: Array<{
    stepName: string;
    status: string;
    executedAtIso: string;
  }>;
}

/**
 * Application query service for authoritative Payment & Timeline reads (used by gRPC & fallback reads).
 * Keeps PaymentGrpcController thin and decoupled from write repositories.
 */
export class AuthoritativePaymentQueries {
  constructor(
    private readonly paymentRepository: PaymentRepositoryPort,
    private readonly sagaRepository: PaymentSagaRepositoryPort,
  ) {}

  async getPayment(paymentId: string): Promise<AuthoritativePaymentView | null> {
    const payment = await this.paymentRepository.findById(paymentId);
    if (!payment) return null;

    return {
      paymentId: payment.id,
      payerId: payment.payerId,
      accountId: payment.accountId,
      obligationId: payment.obligationId,
      studentId: payment.studentId ?? '',
      amountVnd: payment.amountVnd.toString(),
      status: payment.status,
      failureCode: payment.failureCode ?? '',
      version: payment.version,
      createdAtIso: formatUtcMicrosecondIso(payment.createdAt),
      completedAtIso: payment.completedAt ? formatUtcMicrosecondIso(payment.completedAt) : '',
      termsVersion: payment.termsVersion,
      recipientEmail: payment.recipientEmail,
    };
  }

  async getPaymentTimeline(paymentId: string): Promise<AuthoritativePaymentTimelineView | null> {
    const payment = await this.paymentRepository.findById(paymentId);
    if (!payment) return null;

    const saga = await this.sagaRepository.findById(paymentId);
    const steps = saga ? saga.stepHistory : [];

    return {
      paymentId: payment.id,
      status: payment.status,
      steps: steps.map((s) => ({
        stepName: s.stepName,
        status: s.status,
        executedAtIso: formatUtcMicrosecondIso(s.executedAt),
      })),
    };
  }
}
