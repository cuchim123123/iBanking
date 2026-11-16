import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextStatusPollDelayMs, PaymentPanel } from './payment-panel';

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

  it('initiates payment after terms acceptance and updates status from PROCESSING to SUCCEEDED', async () => {
    let statusPolls = 0;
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
      if (url === `/api/v1/payments/${paymentId}/verify-otp`) {
        return jsonResponse({ paymentId, status: 'PROCESSING' }, 202);
      }
      if (url === `/api/v1/payments/${paymentId}`) {
        statusPolls++;
        return jsonResponse(
          statusPolls === 1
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
      <PaymentPanel token="jwt-1" invoiceId={invoiceId} studentId="DEMO001" onStatus={onStatus} />,
    );

    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Email verification code' }));

    expect(await screen.findByLabelText(/verification code/i)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Check your email for the verification code.',
    );

    await user.type(screen.getByLabelText(/verification code/i), '654321');
    await user.click(screen.getByRole('button', { name: 'Verify code' }));

    await waitFor(() => {
      expect(onStatus).toHaveBeenCalledWith('PROCESSING');
    });
    expect(await screen.findByText(/settling asynchronously with University/i)).toBeInTheDocument();

    await waitFor(
      () => {
        expect(onStatus).toHaveBeenCalledWith('SUCCEEDED');
      },
      { timeout: 3000 },
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Payment completed successfully. Receipt has been queued for email delivery.',
    );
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
      if (url === `/api/v1/payments/${paymentId}/verify-otp`) {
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
    await user.click(screen.getByRole('button', { name: 'Email verification code' }));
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
    await user.click(screen.getByRole('button', { name: 'Email verification code' }));

    expect(await screen.findByText(/Expires in 03:0[45]/)).toBeInTheDocument();
  });

  it('polls quickly at first before backing off to 1500ms while waiting on settlement', () => {
    expect([0, 1, 2, 3].map(nextStatusPollDelayMs)).toEqual([250, 250, 250, 250]);
    expect([4, 5, 6, 7].map(nextStatusPollDelayMs)).toEqual([500, 500, 500, 500]);
    expect([8, 9, 20].map(nextStatusPollDelayMs)).toEqual([1500, 1500, 1500]);
  });
});
