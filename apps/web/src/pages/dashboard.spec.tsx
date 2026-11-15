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
  });

  it('triggers onLogout when Sign out is clicked', async () => {
    const onLogout = vi.fn();
    const user = userEvent.setup();

    render(<Dashboard session={baseSession} onLogout={onLogout} />);
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(onLogout).toHaveBeenCalledTimes(1);
  });
});
