import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../features/auth/sign-in';
import { Dashboard } from './dashboard';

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

describe('<Dashboard /> component', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects whitespace-only student IDs before issuing HTTP requests and loads valid tuition + history', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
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
    expect(screen.getByText(/Posted balance:/)).toHaveTextContent(/1\.000\.000/);

    const studentInput = screen.getByLabelText(/Student ID/i);
    await user.type(studentInput, '   ');
    await user.click(screen.getByRole('button', { name: 'Look up tuition' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a valid student ID.');
    expect(fetchMock).not.toHaveBeenCalled();

    await user.clear(studentInput);
    await user.type(studentInput, 'DEMO001');
    await user.click(screen.getByRole('button', { name: 'Look up tuition' }));

    expect(await screen.findByText('Demo Student (DEMO001)')).toBeInTheDocument();
    expect(screen.getByText('Status: Unpaid')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Email verification code' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'View transaction history' }));
    expect(await screen.findByText(new RegExp(paymentId))).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'View timeline' }));
    expect(await screen.findByText('Payment completed')).toBeInTheDocument();
    expect(screen.getByText('Captured 800000 VND')).toBeInTheDocument();
  });

  it('renders consolidated MongoDB history fields, rename immutability indicator, and query filters', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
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

    await user.click(screen.getByRole('button', { name: 'View transaction history' }));
    expect(await screen.findByText('Historic Frozen Name')).toBeInTheDocument();
    expect(screen.getByText(/Current profile: Current Updated Name/)).toBeInTheDocument();
    expect(screen.getByText('Computer Science')).toBeInTheDocument();
    expect(screen.getByText('Tuition: PAID')).toBeInTheDocument();
    expect(screen.getByText('Consolidated view')).toBeInTheDocument();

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
    const onLogout = vi.fn();
    const user = userEvent.setup();

    render(<Dashboard session={baseSession} onLogout={onLogout} />);
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it('displays reserved held funds breakdown, quick-fill pills, and insufficient balance notice', async () => {
    const heldSession: Session = {
      token: 'jwt-held',
      account: [
        { fullName: 'Demo Payer', phone: '0000000000', email: 'payer@example.test' },
        { postedBalanceVnd: '1000000', availableBalanceVnd: '200000' },
      ],
    };

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({
        student: { studentId: 'DEMO001', fullName: 'Demo Student' },
        invoice: { invoiceId, amountVnd: '800000', status: 'UNPAID' },
      }),
    );

    const user = userEvent.setup();
    render(<Dashboard session={heldSession} onLogout={vi.fn()} />);

    expect(screen.getByText(/Held funds:/)).toHaveTextContent(/800\.000/);

    await user.click(screen.getByRole('button', { name: 'DEMO001' }));
    expect(screen.getByLabelText(/Student ID/i)).toHaveValue('DEMO001');

    await user.click(screen.getByRole('button', { name: 'Look up tuition' }));
    expect(await screen.findByText(/Insufficient available balance/i)).toBeInTheDocument();
    expect(screen.getByText(/Shortfall:/)).toHaveTextContent(/600\.000/);
  });
});
