import { describe, expect, it, vi } from 'vitest';
import { PaymentController } from './payment.controller';
import type { InitiatePaymentHandler } from '../../application/commands/initiate-payment/initiate-payment.handler';
import type { ReissueOtpHandler } from '../../application/commands/reissue-otp/reissue-otp.handler';
import type { VerifyOtpHandler } from '../../application/commands/verify-otp/verify-otp.handler';
import type { PaymentStatusHandler } from '../../application/queries/payment-status.handler';

describe('PaymentController', () => {
  const mockInitiateHandler = {
    execute: vi.fn(async () => ({
      paymentId: 'pay-11111111-1111-1111-1111-111111111111',
      status: 'PENDING_OTP' as const,
      amountVnd: '2000000',
      recipientEmail: 'student@example.com',
      expiresAt: new Date().toISOString(),
    })),
  } as unknown as InitiatePaymentHandler;

  const mockReissueHandler = {
    execute: vi.fn(async () => ({
      paymentId: 'pay-11111111-1111-1111-1111-111111111111',
      status: 'PENDING_OTP' as const,
      amountVnd: '2000000',
      recipientEmail: 'student@example.com',
      expiresAt: new Date().toISOString(),
    })),
  } as unknown as ReissueOtpHandler;

  const mockVerifyHandler = {
    execute: vi.fn(async () => ({
      paymentId: 'pay-11111111-1111-1111-1111-111111111111',
      status: 'PROCESSING',
    })),
  } as unknown as VerifyOtpHandler;

  const mockStatusHandler = {
    execute: vi.fn(async () => ({
      paymentId: 'pay-11111111-1111-1111-1111-111111111111',
      invoiceId: 'ob-11111111-1111-1111-1111-111111111111',
      amountVnd: '2000000',
      status: 'PROCESSING',
      createdAt: new Date().toISOString(),
    })),
  } as unknown as PaymentStatusHandler;

  const controller = new PaymentController(
    mockInitiateHandler,
    mockReissueHandler,
    mockVerifyHandler,
    mockStatusHandler,
  );

  it('initiates payment and returns pending challenge with Location header', async () => {
    const headers: Record<string, string> = {};
    const res = {
      setHeader: (name: string, value: string) => {
        headers[name] = value;
      },
    };

    const result = await controller.initiate(
      'payer-1',
      'idemp-1',
      {
        invoiceId: '00000000-0000-0000-0000-000000000001',
        studentId: 'SV001',
        acceptedTermsVersion: '2026.1',
      },
      res,
    );

    expect(result.status).toBe('PENDING_OTP');
    expect(headers['Location']).toBe('/api/v1/payments/pay-11111111-1111-1111-1111-111111111111');
  });

  it('reissues OTP challenge and returns PENDING_OTP with Location header', async () => {
    const headers: Record<string, string> = {};
    const res = {
      setHeader: (name: string, value: string) => {
        headers[name] = value;
      },
    };

    const result = await controller.reissueOtp(
      'payer-1',
      'idemp-reissue-1',
      'pay-11111111-1111-1111-1111-111111111111',
      res,
    );

    expect(result.status).toBe('PENDING_OTP');
    expect(mockReissueHandler.execute).toHaveBeenCalled();
    expect(headers['Location']).toBe('/api/v1/payments/pay-11111111-1111-1111-1111-111111111111');
  });

  it('verifies OTP and returns PROCESSING status with Location header', async () => {
    const headers: Record<string, string> = {};
    const res = {
      setHeader: (name: string, value: string) => {
        headers[name] = value;
      },
    };

    const result = await controller.verify(
      'payer-1',
      'idemp-2',
      'pay-11111111-1111-1111-1111-111111111111',
      { otp: '123456' },
      res,
    );

    expect(result.status).toBe('PROCESSING');
    expect(headers['Location']).toBe('/api/v1/payments/pay-11111111-1111-1111-1111-111111111111');
  });

  it('retrieves payment status', async () => {
    const result = await controller.status('payer-1', 'pay-11111111-1111-1111-1111-111111111111');
    expect(result.status).toBe('PROCESSING');
    expect(result.paymentId).toBe('pay-11111111-1111-1111-1111-111111111111');
  });

  it('throws 404 when payment is not found', async () => {
    vi.mocked(mockStatusHandler.execute).mockResolvedValueOnce(null);
    await expect(controller.status('payer-1', 'pay-unknown')).rejects.toThrow();
  });
});
