import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SsePaymentUpdatedPayload } from '@ibanking/contracts/sse';
import { PaymentPanel } from './payment-panel';

const paymentId = '33333333-3333-4333-8333-333333333333';
const invoiceId = '11111111-1111-4111-8111-111111111111';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('<PaymentPanel /> component', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('initiates payment and transitions PROCESSING -> SUCCEEDED via SSE without HTTP polling', async () => {
    let statusGetCalls = 0;
    const onStatus = vi.fn().mockResolvedValue(undefined);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/v1/payments') {
        return jsonResponse(
          {
            paymentId,
            status: 'PENDING_OTP',
            amountVnd: '800000',
            otpExpiresAt: '2026-11-15T12:00:00.000Z',
            deliveryStatus: 'REQUESTED',
          },
          201,
        );
      }
      if (url === `/api/v1/payments/${paymentId}/otp/verify`) {
        return jsonResponse({ paymentId, status: 'PROCESSING' }, 202);
      }
      if (url === `/api/v1/payments/${paymentId}`) {
        statusGetCalls += 1;
        return jsonResponse({ status: 'PROCESSING', deliveryStatus: 'ACCEPTED_BY_SMTP' }, 200);
      }
      throw new Error('Unexpected URL: ' + url);
    });

    const user = userEvent.setup();
    const { rerender } = render(
      <PaymentPanel
        token="jwt-1"
        invoiceId={invoiceId}
        studentId="DEMO001"
        onStatus={onStatus}
        fallbackSync={false}
      />,
    );

    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Proceed' }));

    expect(await screen.findByLabelText(/verification code/i)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Check your email for the verification code.',
    );

    // Live delivery update arrives over SSE without polling.
    const deliveryEvent: SsePaymentUpdatedPayload = {
      paymentId,
      invoiceId,
      status: 'PENDING_OTP',
      deliveryStatus: 'ACCEPTED_BY_SMTP',
      amountVnd: '800000',
      payerSeq: '10',
    };
    rerender(
      <PaymentPanel
        token="jwt-1"
        invoiceId={invoiceId}
        studentId="DEMO001"
        onStatus={onStatus}
        ssePaymentUpdate={deliveryEvent}
        fallbackSync={false}
      />,
    );
    expect(
      await screen.findByText(/Check your email for the verification code\./i),
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText(/verification code/i), '654321');
    await user.click(screen.getByRole('button', { name: 'Verify code' }));

    await waitFor(() => {
      expect(onStatus).toHaveBeenCalledWith('PROCESSING');
    });
    expect(await screen.findByText(/settling asynchronously with University/i)).toBeInTheDocument();
    expect(statusGetCalls).toBe(1);

    const settledEvent: SsePaymentUpdatedPayload = {
      paymentId,
      invoiceId,
      status: 'SUCCEEDED',
      deliveryStatus: 'ACCEPTED_BY_SMTP',
      amountVnd: '800000',
      payerSeq: '12',
      completedAt: '2026-11-15T12:01:00.000Z',
    };
    rerender(
      <PaymentPanel
        token="jwt-1"
        invoiceId={invoiceId}
        studentId="DEMO001"
        onStatus={onStatus}
        ssePaymentUpdate={settledEvent}
        fallbackSync={false}
      />,
    );

    await waitFor(() => {
      expect(onStatus).toHaveBeenCalledWith('SUCCEEDED');
    });
    expect(
      screen.queryByText(/Payment completed successfully\. Receipt has been queued/i),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('PENDING OTP')).not.toBeInTheDocument();
    expect(screen.queryByText('Email Requested')).not.toBeInTheDocument();
    expect(screen.queryByText('SMTP Delivered')).not.toBeInTheDocument();
    expect(statusGetCalls).toBe(1);
  });

  it('refreshes status and reveals Start a fresh attempt when OTP verification reports OTP_EXPIRED', async () => {
    const onStatus = vi.fn().mockResolvedValue(undefined);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/v1/payments') {
        return jsonResponse(
          {
            paymentId,
            status: 'PENDING_OTP',
            amountVnd: '800000',
            otpExpiresAt: '2026-11-15T12:00:00.000Z',
            deliveryStatus: 'REQUESTED',
          },
          201,
        );
      }
      if (url === `/api/v1/payments/${paymentId}/otp/verify`) {
        return jsonResponse(
          { error: { code: 'OTP_EXPIRED', message: 'Verification code has expired' } },
          422,
        );
      }
      if (url === `/api/v1/payments/${paymentId}`) {
        return jsonResponse({ status: 'EXPIRED', deliveryStatus: 'ACCEPTED_BY_SMTP' }, 200);
      }
      throw new Error('Unexpected URL: ' + url);
    });

    const user = userEvent.setup();
    render(
      <PaymentPanel token="jwt-1" invoiceId={invoiceId} studentId="DEMO001" onStatus={onStatus} />,
    );

    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Proceed' }));
    await user.type(await screen.findByLabelText(/verification code/i), '111111');
    await user.click(screen.getByRole('button', { name: 'Verify code' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Verification code has expired');
    expect(
      await screen.findByRole('button', { name: 'Start a fresh attempt' }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/verification code/i)).not.toBeInTheDocument();
    expect(onStatus).toHaveBeenCalledWith('EXPIRED');
  });

  it('displays live OTP expiry countdown while pending verification', async () => {
    const futureIso = new Date(Date.now() + 185_000).toISOString();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse(
        {
          paymentId,
          status: 'PENDING_OTP',
          amountVnd: '800000',
          otpExpiresAt: futureIso,
          deliveryStatus: 'REQUESTED',
        },
        201,
      ),
    );

    const user = userEvent.setup();
    render(
      <PaymentPanel
        token="jwt-1"
        invoiceId={invoiceId}
        studentId="DEMO001"
        onStatus={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Proceed' }));

    expect(await screen.findByText(/Expires in 03:0[45]/)).toBeInTheDocument();
  });

  it('falls back to bounded HTTP reconciliation only while fallbackSync is active during SSE/Kafka outage', async () => {
    let statusCalls = 0;
    const onStatus = vi.fn().mockResolvedValue(undefined);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/v1/payments') {
        return jsonResponse(
          {
            paymentId,
            status: 'PENDING_OTP',
            amountVnd: '800000',
            otpExpiresAt: '2026-11-15T12:00:00.000Z',
            deliveryStatus: 'ACCEPTED_BY_SMTP',
          },
          201,
        );
      }
      if (url === `/api/v1/payments/${paymentId}/otp/verify`) {
        return jsonResponse({ paymentId, status: 'PROCESSING' }, 202);
      }
      if (url === `/api/v1/payments/${paymentId}`) {
        statusCalls += 1;
        return jsonResponse(
          statusCalls === 1
            ? { status: 'PROCESSING', deliveryStatus: 'ACCEPTED_BY_SMTP' }
            : {
                status: 'SUCCEEDED',
                deliveryStatus: 'ACCEPTED_BY_SMTP',
                completedAt: '2026-11-15T12:01:00.000Z',
              },
          200,
        );
      }
      throw new Error('Unexpected URL: ' + url);
    });

    const user = userEvent.setup();
    render(
      <PaymentPanel
        token="jwt-1"
        invoiceId={invoiceId}
        studentId="DEMO001"
        onStatus={onStatus}
        fallbackSync={true}
      />,
    );

    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Proceed' }));
    await user.type(await screen.findByLabelText(/verification code/i), '654321');
    await user.click(screen.getByRole('button', { name: 'Verify code' }));

    await waitFor(
      () => {
        expect(onStatus).toHaveBeenCalledWith('SUCCEEDED');
      },
      { timeout: 3000 },
    );
    expect(statusCalls).toBe(2);
  });

  it('allows resending OTP code when Redis reset returns OTP_REISSUE_REQUIRED', async () => {
    const onStatus = vi.fn().mockResolvedValue(undefined);
    let reissueCalled = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/v1/payments') {
        return jsonResponse(
          {
            paymentId,
            status: 'PENDING_OTP',
            amountVnd: '800000',
            otpExpiresAt: '2026-11-15T12:00:00.000Z',
          },
          201,
        );
      }
      if (url === `/api/v1/payments/${paymentId}/otp/verify`) {
        if (reissueCalled === 0) {
          return jsonResponse(
            {
              error: {
                code: 'OTP_REISSUE_REQUIRED',
                message: 'Your active OTP was cleared; request a fresh verification code.',
              },
            },
            409,
          );
        }
        return jsonResponse({ paymentId, status: 'PROCESSING' }, 202);
      }
      if (url === `/api/v1/payments/${paymentId}/otp/reissue`) {
        reissueCalled += 1;
        return jsonResponse(
          {
            paymentId,
            status: 'PENDING_OTP',
            amountVnd: '800000',
            otpExpiresAt: '2026-11-15T12:05:00.000Z',
          },
          200,
        );
      }
      if (url === `/api/v1/payments/${paymentId}`) {
        return jsonResponse({ status: 'PROCESSING', deliveryStatus: 'ACCEPTED_BY_SMTP' }, 200);
      }
      throw new Error('Unexpected URL: ' + url);
    });

    const user = userEvent.setup();
    render(
      <PaymentPanel
        token="jwt-1"
        invoiceId={invoiceId}
        studentId="DEMO001"
        onStatus={onStatus}
        fallbackSync={false}
      />,
    );

    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Proceed' }));
    await user.type(await screen.findByLabelText(/verification code/i), '111111');
    await user.click(screen.getByRole('button', { name: 'Verify code' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /request a fresh verification code/i,
    );

    await user.click(screen.getByRole('button', { name: /Resend verification code/i }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      /new verification code has been emailed/i,
    );
    expect(reissueCalled).toBe(1);

    await user.clear(screen.getByLabelText(/verification code/i));
    await user.type(screen.getByLabelText(/verification code/i), '654321');
    await user.click(screen.getByRole('button', { name: 'Verify code' }));

    await waitFor(() => {
      expect(onStatus).toHaveBeenCalledWith('PROCESSING');
    });
  });

  it('hides settlement stages and Start a fresh attempt button when payment status is FAILED', async () => {
    const onStatus = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/v1/payments') {
        return jsonResponse(
          {
            paymentId,
            status: 'PENDING_OTP',
            amountVnd: '800000',
            otpExpiresAt: '2026-11-15T12:00:00.000Z',
            deliveryStatus: 'REQUESTED',
          },
          201,
        );
      }
      if (url === `/api/v1/payments/${paymentId}/otp/verify`) {
        return jsonResponse({ paymentId, status: 'PROCESSING' }, 202);
      }
      if (url === `/api/v1/payments/${paymentId}`) {
        return jsonResponse({
          status: 'FAILED',
          deliveryStatus: 'ACCEPTED_BY_SMTP',
          failureCode: 'UNIVERSITY_DECLINED',
        });
      }
      throw new Error('Unexpected URL: ' + url);
    });

    const user = userEvent.setup();
    render(
      <PaymentPanel
        token="jwt-1"
        invoiceId={invoiceId}
        studentId="DEMO001"
        onStatus={onStatus}
        fallbackSync={false}
      />,
    );

    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Proceed' }));
    await user.type(await screen.findByLabelText(/verification code/i), '654321');
    await user.click(screen.getByRole('button', { name: 'Verify code' }));

    await waitFor(() => {
      expect(onStatus).toHaveBeenCalledWith('FAILED');
    });
    expect(screen.queryByRole('button', { name: 'Start a fresh attempt' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Wallet Hold/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/University Confirmation/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Ledger Captured/i)).not.toBeInTheDocument();
  });
});
