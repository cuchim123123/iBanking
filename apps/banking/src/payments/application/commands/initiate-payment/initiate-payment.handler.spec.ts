import { describe, expect, it, vi } from 'vitest';
import { TuitionLookupDomainViolation } from '../../../../tuition-lookup/domain/tuition-obligation-summary';
import type { TuitionReadPort } from '../../../../tuition-lookup/application/ports/tuition-read.port';
import type { OtpDeliveryQueuePort } from '../../ports/external/otp-delivery-queue.port';
import type {
  PaymentInitiationContext,
  PaymentInitiationUnitOfWork,
} from '../../ports/transactions/payment-initiation.unit-of-work.port';
import type { Pending } from '../../shared/payment.types';
import { InitiatePaymentCommand } from './initiate-payment.command';
import { InitiatePaymentHandler } from './initiate-payment.handler';

const invoiceId = '11111111-1111-4111-8111-111111111111';
const payerId = '22222222-2222-4222-8222-222222222222';

function makeInput(
  overrides: Partial<InitiatePaymentCommand['data']> = {},
): InitiatePaymentCommand['data'] {
  return {
    payerId,
    key: 'idem-1',
    invoiceId,
    studentId: 'STU001',
    termsVersion: 'terms-v1',
    ...overrides,
  };
}

describe('InitiatePaymentHandler orchestration', () => {
  it('rejects initiation when invoice belongs to a different student without touching persistence', async () => {
    const initiateTransaction = vi.fn();
    const commands: PaymentInitiationUnitOfWork = {
      findInitiation: vi.fn().mockResolvedValue(null),
      initiateTransaction,
    };
    const tuition: TuitionReadPort = {
      lookup: vi.fn(),
      lookupObligation: vi.fn().mockResolvedValue({
        kind: 'found',
        obligation: {
          studentId: 'STU-OTHER',
          fullName: 'Other Student',
          obligationId: invoiceId,
          amountVnd: '500000',
          version: '1',
          status: 'OPEN',
        },
      }),
    };
    const otpQueue: OtpDeliveryQueuePort = { scheduleImmediate: vi.fn() };
    const handler = new InitiatePaymentHandler(commands, tuition, otpQueue, 'terms-v1', 3);

    const result = await handler.execute(new InitiatePaymentCommand(makeInput()));

    expect(result).toEqual({ error: 'INVOICE_NOT_FOUND' });
    expect(initiateTransaction).not.toHaveBeenCalled();
    expect(tuition.lookup).not.toHaveBeenCalled();
    expect(otpQueue.scheduleImmediate).not.toHaveBeenCalled();
  });

  it('enforces affordability and rate limits inside transaction context and triggers OTP outbox wakeup after commit', async () => {
    const pending: Pending = {
      paymentId: '33333333-3333-4333-8333-333333333333',
      status: 'PENDING_OTP',
      amountVnd: '500000',
      otpExpiresAt: '2026-11-15T10:05:00.000Z',
      deliveryStatus: 'REQUESTED',
    };
    let persisted = false;

    const context: PaymentInitiationContext = {
      findReplay: vi.fn().mockResolvedValue(null),
      loadPayerState: vi.fn().mockResolvedValue({
        accountId: 'acc-1',
        recipientEmail: 'payer@example.test',
        availableVnd: '500000',
        recentIssuanceCount: 2,
      }),
      persistInitiation: vi.fn().mockImplementation(async (payment) => {
        expect(payment.status).toBe('PENDING_OTP');
        expect(payment.amountVnd).toBe('500000');
        persisted = true;
        return { pending, enqueuedOtp: true as const };
      }),
    };

    const commands: PaymentInitiationUnitOfWork = {
      findInitiation: vi.fn().mockResolvedValue(null),
      initiateTransaction: vi.fn().mockImplementation((_input, work) => work(context)),
    };
    const tuition: TuitionReadPort = {
      lookup: vi.fn(),
      lookupObligation: vi.fn().mockResolvedValue({
        kind: 'found',
        obligation: {
          studentId: 'STU001',
          fullName: 'Student One',
          obligationId: invoiceId,
          amountVnd: '500000',
          version: '1',
          status: 'OPEN',
        },
      }),
    };
    const otpQueue: OtpDeliveryQueuePort = { scheduleImmediate: vi.fn() };
    const handler = new InitiatePaymentHandler(commands, tuition, otpQueue, 'terms-v1', 3);

    const result = await handler.execute(new InitiatePaymentCommand(makeInput()));

    expect(persisted).toBe(true);
    expect(result).toEqual(pending);
    expect(otpQueue.scheduleImmediate).toHaveBeenCalledTimes(1);
  });

  it('normalizes uppercase invoice UUIDs and lowercase student IDs before replay lookup and rejects malformed student IDs or zero tuition', async () => {
    const findInitiation = vi.fn().mockResolvedValue(null);
    const initiateTransaction = vi.fn().mockResolvedValue({
      paymentId: '33333333-3333-4333-8333-333333333333',
      status: 'PENDING_OTP',
      amountVnd: '500000',
      otpExpiresAt: '2026-11-15T10:05:00.000Z',
      deliveryStatus: 'REQUESTED',
    });
    const commands: PaymentInitiationUnitOfWork = { findInitiation, initiateTransaction };
    const tuition: TuitionReadPort = {
      lookup: vi.fn(),
      lookupObligation: vi.fn().mockResolvedValue({
        kind: 'found',
        obligation: {
          studentId: 'STU001',
          fullName: 'Student One',
          obligationId: invoiceId,
          amountVnd: '500000',
          version: '1',
          status: 'OPEN',
        },
      }),
    };
    const handler = new InitiatePaymentHandler(
      commands,
      tuition,
      { scheduleImmediate: vi.fn() },
      'terms-v1',
      3,
    );

    await handler.execute(
      new InitiatePaymentCommand(
        makeInput({
          invoiceId: invoiceId.toUpperCase(),
          studentId: ' stu001 ',
        }),
      ),
    );

    expect(findInitiation).toHaveBeenCalledWith(
      expect.objectContaining({ invoiceId, studentId: 'STU001' }),
    );
    expect(tuition.lookupObligation).toHaveBeenCalledWith(invoiceId);

    await expect(
      handler.execute(new InitiatePaymentCommand(makeInput({ studentId: 'STU 001' }))),
    ).rejects.toThrow(TuitionLookupDomainViolation);

    (tuition.lookupObligation as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      kind: 'found',
      obligation: {
        studentId: 'STU001',
        fullName: 'Student One',
        obligationId: invoiceId,
        amountVnd: '0',
        version: '1',
        status: 'OPEN',
      },
    });
    await expect(handler.execute(new InitiatePaymentCommand(makeInput()))).rejects.toThrow(
      TuitionLookupDomainViolation,
    );
  });
});
