import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../features/auth/sign-in';
import { Dashboard } from './dashboard';

const payerId = '22222222-2222-4222-8222-222222222222';
const invoiceId = 'fbf6a0bf-33ad-460a-938a-f348ae5f56f5';
const paymentId = '33333333-3333-4333-8333-333333333333';

const baseSession: Session = {
  token: 'jwt-token',
  account: [
    { fullName: 'Demo Payer', phone: '0000000000', email: 'payer@example.test' },
    { postedBalanceVnd: '1000000', availableBalanceVnd: '1000000' },
  ],
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function createMockSseResponse(
  signal?: AbortSignal | null,
  onReady?: (push: (chunk: string) => void) => void,
) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          `id: 1\nevent: stream.ready\ndata: {"payerId":"${payerId}","lastEventId":"1","mode":"kafka","connectedAt":"2026-11-15T10:00:00.000Z"}\n\n`,
        ),
      );
      onReady?.((chunk) => controller.enqueue(encoder.encode(chunk)));
      signal?.addEventListener('abort', () => {
        try {
          controller.close();
        } catch {
          // Stream already closed.
        }
      });
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

describe('<Dashboard /> component', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.pushState({}, '', '/');
  });

  it('rejects whitespace-only student IDs before issuing HTTP requests and loads valid tuition + history', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/events/stream') {
        return createMockSseResponse(init?.signal);
      }
      if (url === '/api/v1/students/DEMO001/tuition') {
        return jsonResponse({
          student: { studentId: 'DEMO001', fullName: 'Demo Student' },
          invoice: { invoiceId, amountVnd: '800000', status: 'UNPAID' },
        });
      }
      if (url === '/api/v1/payments') {
        return jsonResponse({
          items: [
            {
              paymentId,
              invoiceId,
              amountVnd: '800000',
              postedAt: '2026-11-15T10:00:00.000000Z',
            },
          ],
          nextCursor: null,
        });
      }
      if (url === `/api/v1/payments/${paymentId}/timeline`) {
        return jsonResponse({
          paymentId,
          invoiceId,
          amountVnd: '800000',
          status: 'SUCCEEDED',
          deliveryStatus: 'ACCEPTED_BY_SMTP',
          receiptStatus: 'ACCEPTED_BY_SMTP',
          steps: [
            {
              stepType: 'PAYMENT_SUCCEEDED',
              title: 'Payment completed',
              detail: 'Captured 800000 VND',
              occurredAt: '2026-11-15T10:00:00.000000Z',
            },
          ],
        });
      }
      throw new Error('Unexpected URL: ' + url);
    });

    const onLogout = vi.fn();
    const user = userEvent.setup();

    render(<Dashboard session={baseSession} onLogout={onLogout} />);

    expect(screen.getByText('Demo Payer')).toBeInTheDocument();
    expect(screen.getByText(/Available balance:/)).toHaveTextContent(/1\.000\.000/);
    await user.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText(/Posted balance:/)).toHaveTextContent(/1\.000\.000/);
    await user.click(screen.getByRole('button', { name: 'Close' }));

    const studentInput = screen.getByLabelText(/Student ID/i);
    await user.type(studentInput, '   ');
    await user.click(screen.getByRole('button', { name: 'Look up tuition' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a valid student ID.');
    expect(
      fetchMock.mock.calls.filter(([input]) => String(input) !== '/api/v1/events/stream'),
    ).toHaveLength(0);

    await user.clear(studentInput);
    await user.type(studentInput, 'DEMO001');
    await user.click(screen.getByRole('button', { name: 'Look up tuition' }));

    expect(await screen.findByText('Demo Student (DEMO001)')).toBeInTheDocument();
    expect(screen.getByText('Tuition Status: Unpaid')).toBeInTheDocument();
    expect(screen.getByText('Payment Status: Unpaid')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Proceed' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'View' }));
    await user.click(screen.getByRole('button', { name: 'View transaction history' }));
    expect(await screen.findByText(new RegExp(paymentId))).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'View timeline' }));
    expect(await screen.findByText('Payment completed')).toBeInTheDocument();
    expect(screen.getByText('Captured 800000 VND')).toBeInTheDocument();
  });

  it('renders consolidated MongoDB history fields, rename immutability indicator, and query filters', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/events/stream') {
        return createMockSseResponse(init?.signal);
      }
      if (url === '/api/v1/payments') {
        return jsonResponse({
          items: [
            {
              paymentId,
              invoiceId,
              amountVnd: '800000',
              postedAt: '2026-11-16T01:00:00.000000Z',
              mssv: 'DEMO001',
              studentName: 'Historic Frozen Name',
              studentCurrentName: 'Current Updated Name',
              faculty: 'Computer Science',
              enrollmentStatus: 'ACTIVE',
              status: 'SUCCEEDED',
              tuitionStatus: 'PAID',
              receiptDeliveryStatus: 'ACCEPTED_BY_SMTP',
              enrichmentSource: 'CONSOLIDATED_MONGO',
            },
          ],
          nextCursor: null,
        });
      }
      if (url === '/api/v1/payments?mssv=DEMO001&status=SUCCEEDED&q=Frozen') {
        return jsonResponse({ items: [], nextCursor: null });
      }
      throw new Error('Unexpected URL: ' + url);
    });

    const user = userEvent.setup();
    render(<Dashboard session={baseSession} onLogout={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'View' }));
    await user.click(screen.getByRole('button', { name: 'View transaction history' }));
    expect(await screen.findByText('Historic Frozen Name')).toBeInTheDocument();
    expect(screen.getByText(/Current profile: Current Updated Name/)).toBeInTheDocument();
    expect(screen.getByText('Computer Science')).toBeInTheDocument();
    expect(screen.queryByText(/Tuition: PAID/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Receipt: ACCEPTED_BY_SMTP/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Consolidated view')).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Search payment history'), 'Frozen');
    await user.type(screen.getByLabelText('Filter history by MSSV'), 'demo001');
    await user.selectOptions(screen.getByLabelText('Filter history by status'), 'SUCCEEDED');
    await user.click(screen.getByRole('button', { name: 'Filter' }));

    expect(await screen.findByText('No matching tuition payments found.')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/payments?mssv=DEMO001&status=SUCCEEDED&q=Frozen',
      expect.anything(),
    );
  });

  it('triggers onLogout when Sign out is clicked', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input) === '/api/v1/events/stream') {
        return createMockSseResponse(init?.signal);
      }
      throw new Error('Unexpected URL: ' + String(input));
    });
    const onLogout = vi.fn();
    const user = userEvent.setup();

    render(<Dashboard session={baseSession} onLogout={onLogout} />);
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it('displays reserved held funds breakdown, student lookup, and insufficient balance notice', async () => {
    const heldSession: Session = {
      token: 'jwt-held',
      account: [
        { fullName: 'Demo Payer', phone: '0000000000', email: 'payer@example.test' },
        { postedBalanceVnd: '1000000', availableBalanceVnd: '200000' },
      ],
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/events/stream') {
        return createMockSseResponse(init?.signal);
      }
      if (url === '/api/v1/students/DEMO001/tuition') {
        return jsonResponse({
          student: { studentId: 'DEMO001', fullName: 'Demo Student' },
          invoice: { invoiceId, amountVnd: '800000', status: 'UNPAID' },
        });
      }
      throw new Error('Unexpected URL: ' + url);
    });

    const user = userEvent.setup();
    render(<Dashboard session={heldSession} onLogout={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText(/Held funds:/)).toHaveTextContent(/800\.000/);
    await user.click(screen.getByRole('button', { name: 'Close' }));

    await user.type(screen.getByLabelText(/Student ID/i), 'DEMO001');
    expect(screen.getByLabelText(/Student ID/i)).toHaveValue('DEMO001');

    await user.click(screen.getByRole('button', { name: 'Look up tuition' }));
    expect(await screen.findByText(/Insufficient available balance/i)).toBeInTheDocument();
    expect(screen.getByText(/Shortfall:/)).toHaveTextContent(/600\.000/);
  });

  it('updates wallet balances live via SSE balance.updated events without polling /wallet', async () => {
    let pushSse: ((chunk: string) => void) | undefined;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/events/stream') {
        return createMockSseResponse(init?.signal, (push) => {
          pushSse = push;
        });
      }
      throw new Error('Unexpected URL: ' + url);
    });

    const user = userEvent.setup();
    render(<Dashboard session={baseSession} onLogout={vi.fn()} />);

    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Account' })).toHaveAttribute(
        'data-stream-mode',
        'live',
      ),
    );
    expect(screen.queryByText('Authenticated')).not.toBeInTheDocument();
    expect(screen.queryByText('Live updates')).not.toBeInTheDocument();
    expect(screen.getByText(/Available balance:/)).toHaveTextContent(/1\.000\.000/);

    pushSse?.(
      'id: 9\nevent: balance.updated\ndata: {"postedBalanceVnd":"5000000","availableBalanceVnd":"4200000","payerSeq":"9","updatedAt":"2026-11-15T10:05:00.000Z"}\n\n',
    );

    expect(await screen.findByText(/4\.200\.000/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Details' }));
    expect(await screen.findByText(/Posted balance:/)).toHaveTextContent(/5\.000\.000/);
    expect(screen.getAllByText(/Available balance:/)[0]).toHaveTextContent(/4\.200\.000/);
    expect(fetchMock.mock.calls.some(([u]) => String(u) === '/api/v1/wallet')).toBe(false);
  });

  it('displays a deduplicated top-center success toast on SSE SUCCEEDED and auto-dismisses after 5 seconds', async () => {
    let pushSse: ((chunk: string) => void) | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/events/stream') {
        return createMockSseResponse(init?.signal, (push) => {
          pushSse = push;
        });
      }
      throw new Error('Unexpected URL: ' + url);
    });

    render(<Dashboard session={baseSession} onLogout={vi.fn()} />);
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Account' })).toHaveAttribute(
        'data-stream-mode',
        'live',
      ),
    );

    const paymentId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const invoiceId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    // Non-terminal PROCESSING must not show success toast
    pushSse?.(
      `id: 10\nevent: payment.updated\ndata: {"paymentId":"${paymentId}","invoiceId":"${invoiceId}","status":"PROCESSING","deliveryStatus":"ACCEPTED_BY_SMTP","amountVnd":"800000","payerSeq":"10"}\n\n`,
    );
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    // Terminal SUCCEEDED shows minimal top-center toast
    pushSse?.(
      `id: 11\nevent: payment.updated\ndata: {"paymentId":"${paymentId}","invoiceId":"${invoiceId}","status":"SUCCEEDED","deliveryStatus":"ACCEPTED_BY_SMTP","amountVnd":"800000","payerSeq":"11"}\n\n`,
    );
    const toast = await screen.findByRole('status');
    expect(toast).toHaveClass('toast-top-center');
    expect(toast).toHaveTextContent(/Payment succeeded/i);
    expect(toast).toHaveTextContent(/800\.000/);

    // Auto-dismisses after 5 seconds
    await waitFor(
      () => {
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
      },
      { timeout: 6000 },
    );

    // Duplicate delivery for same paymentId (e.g. reconnect catch-up) does not re-toast
    pushSse?.(
      `id: 12\nevent: payment.updated\ndata: {"paymentId":"${paymentId}","invoiceId":"${invoiceId}","status":"SUCCEEDED","deliveryStatus":"ACCEPTED_BY_SMTP","amountVnd":"800000","payerSeq":"12"}\n\n`,
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  }, 10_000);

  it('displays independent Tuition Status and Payment Status accurately across reloads', async () => {
    let lookupCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/events/stream') {
        return createMockSseResponse(init?.signal);
      }
      if (url === '/api/v1/students/DEMO001/tuition') {
        lookupCount += 1;
        return jsonResponse({
          studentId: 'DEMO001',
          fullName: 'Demo Student',
          obligationId: invoiceId,
          version: '1',
          amountVnd: '800000',
          status: 'PAID',
          paymentStatus: lookupCount === 1 ? 'PROCESSING' : 'SUCCEEDED',
        });
      }
      throw new Error('Unexpected URL: ' + url);
    });

    const user = userEvent.setup();
    render(<Dashboard session={baseSession} onLogout={vi.fn()} />);

    const input = screen.getByLabelText(/Student ID/i);
    await user.type(input, 'DEMO001');
    await user.click(screen.getByRole('button', { name: 'Look up tuition' }));

    expect(await screen.findByText('Tuition Status: Paid')).toBeInTheDocument();
    expect(screen.getByText('Payment Status: Processing')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Look up tuition' }));
    expect(await screen.findByText('Payment Status: Succeeded')).toBeInTheDocument();
  });

  it('reflects live holds, compensation release, capture, and admin balance adjustment via SSE without reload or polling', async () => {
    let pushSse: ((chunk: string) => void) | undefined;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/events/stream') {
        return createMockSseResponse(init?.signal, (push) => {
          pushSse = push;
        });
      }
      throw new Error('Unexpected URL: ' + url);
    });

    const user = userEvent.setup();
    render(<Dashboard session={baseSession} onLogout={vi.fn()} />);

    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Account' })).toHaveAttribute(
        'data-stream-mode',
        'live',
      ),
    );

    // 1. Hold placed during ongoing payment (before finalization)
    pushSse?.(
      'id: 1\nevent: balance.updated\ndata: {"postedBalanceVnd":"1000000","reservedVnd":"800000","availableBalanceVnd":"200000","payerSeq":"1","updatedAt":"2026-11-25T05:00:00.000Z"}\n\n',
    );
    expect(await screen.findByText(/200\.000/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Details' }));
    expect(await screen.findByText(/Posted balance:/)).toHaveTextContent(/1\.000\.000/);
    expect(screen.getByText(/Held funds:/)).toHaveTextContent(/800\.000/);
    expect(screen.getByText('Active holds')).toBeInTheDocument();

    // 2. Saga compensation releases hold without reload
    pushSse?.(
      'id: 2\nevent: balance.updated\ndata: {"postedBalanceVnd":"1000000","reservedVnd":"0","availableBalanceVnd":"1000000","payerSeq":"2","updatedAt":"2026-11-25T05:00:01.000Z"}\n\n',
    );
    expect(await screen.findByText('Clear')).toBeInTheDocument();
    expect(screen.getByText(/Held funds:/)).toHaveTextContent(/0/);

    // 3. Reserve again then capture
    pushSse?.(
      'id: 3\nevent: balance.updated\ndata: {"postedBalanceVnd":"1000000","reservedVnd":"800000","availableBalanceVnd":"200000","payerSeq":"3","updatedAt":"2026-11-25T05:00:02.000Z"}\n\n',
    );
    expect(await screen.findByText('Active holds')).toBeInTheDocument();

    pushSse?.(
      'id: 4\nevent: balance.updated\ndata: {"postedBalanceVnd":"200000","reservedVnd":"0","availableBalanceVnd":"200000","payerSeq":"4","updatedAt":"2026-11-25T05:00:03.000Z"}\n\n',
    );
    expect(await screen.findByText('Clear')).toBeInTheDocument();
    expect(screen.getByText(/Posted balance:/)).toHaveTextContent(/200\.000/);

    // 4. Admin balance top-up adjustment reflected immediately
    pushSse?.(
      'id: 5\nevent: balance.updated\ndata: {"postedBalanceVnd":"5200000","reservedVnd":"0","availableBalanceVnd":"5200000","payerSeq":"5","updatedAt":"2026-11-25T05:00:04.000Z"}\n\n',
    );
    expect(await screen.findByText(/Posted balance:/)).toHaveTextContent(/5\.200\.000/);
    expect(fetchMock.mock.calls.some(([u]) => String(u) === '/api/v1/wallet')).toBe(false);
  });

  it('reuses the top-center toast with failure variant when an ALREADY_PAID rejection is compensated', async () => {
    let pushSse: ((chunk: string) => void) | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/events/stream') {
        return createMockSseResponse(init?.signal, (push) => {
          pushSse = push;
        });
      }
      throw new Error('Unexpected URL: ' + url);
    });

    render(<Dashboard session={baseSession} onLogout={vi.fn()} />);
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Account' })).toHaveAttribute(
        'data-stream-mode',
        'live',
      ),
    );

    const paymentId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const invoiceId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

    // Non-ALREADY_PAID or uncompensated FAILED should not trigger this toast
    pushSse?.(
      `id: 10\nevent: payment.updated\ndata: {"paymentId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","invoiceId":"${invoiceId}","status":"FAILED","deliveryStatus":"ACCEPTED_BY_SMTP","amountVnd":"800000","payerSeq":"10","failureCode":"SETTLEMENT_FAILED","releasedHold":true}\n\n`,
    );
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    pushSse?.(
      `id: 11\nevent: payment.updated\ndata: {"paymentId":"${paymentId}","invoiceId":"${invoiceId}","status":"FAILED","deliveryStatus":"ACCEPTED_BY_SMTP","amountVnd":"800000","payerSeq":"11","failureCode":"ALREADY_PAID","releasedHold":true}\n\n`,
    );

    const toast = await screen.findByRole('status');
    expect(toast).toHaveClass('toast-top-center', 'toast-top-center--danger');
    expect(toast).toHaveTextContent('Payment failed — Held funds released');
  });
});
