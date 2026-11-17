import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminApp } from './admin-app';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const initialAccounts = [
  {
    customerId: '11111111-1111-4111-8111-111111111111',
    accountId: '22222222-2222-4222-8222-222222222222',
    username: 'demo',
    fullName: 'Demo Payer',
    phone: '0900000001',
    email: 'demo@example.test',
    postedBalanceVnd: '20000000',
    reservedVnd: '5000000',
    availableBalanceVnd: '15000000',
  },
];

describe('<AdminApp /> (iBanking Admin Console)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects invalid admin tokens and keeps the console locked', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      jsonResponse({ error: { code: 'UNAUTHENTICATED', message: 'Invalid admin token' } }, 401),
    );
    const user = userEvent.setup();

    render(<AdminApp />);
    await user.type(screen.getByLabelText('Admin API token'), 'wrong-token');
    await user.click(screen.getByRole('button', { name: 'Unlock Console' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid admin token');
    expect(screen.queryByRole('region', { name: 'Banking accounts' })).not.toBeInTheDocument();
  });

  it('unlocks, creates banking accounts, updates balances, and surfaces INV-001 errors without university admin sections', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      if (url === '/api/admin/v1/accounts' && method === 'GET') {
        return jsonResponse({ items: initialAccounts }, 200);
      }
      if (url === '/api/admin/v1/accounts' && method === 'POST') {
        return jsonResponse(
          {
            customerId: '55555555-5555-4555-8555-555555555555',
            accountId: '66666666-6666-4666-8666-666666666666',
            username: 'payer2',
            fullName: 'Payer Two',
            phone: '0909123456',
            email: 'payer2@example.test',
            postedBalanceVnd: '8000000',
            reservedVnd: '0',
            availableBalanceVnd: '8000000',
          },
          201,
        );
      }
      if (url === `/api/admin/v1/accounts/${initialAccounts[0].customerId}` && method === 'PATCH') {
        return jsonResponse(
          {
            error: {
              code: 'POSTED_BELOW_RESERVED',
              message: 'Posted balance cannot be less than reserved balance',
            },
          },
          422,
        );
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    const user = userEvent.setup();
    render(<AdminApp />);

    await user.type(
      screen.getByLabelText('Admin API token'),
      'dev_admin_token_for_local_compose_only',
    );
    await user.click(screen.getByRole('button', { name: 'Unlock Console' }));

    const accountsSection = await screen.findByRole('region', { name: 'Banking accounts' });
    expect(screen.queryByRole('region', { name: 'University students' })).not.toBeInTheDocument();
    expect(within(accountsSection).getByText('Demo Payer')).toBeInTheDocument();

    const createAccountForm = within(accountsSection)
      .getByRole('button', { name: 'Create account' })
      .closest('form')!;
    await user.type(within(createAccountForm).getByLabelText('Username'), 'payer2');
    await user.type(within(createAccountForm).getByLabelText('Initial password'), 'password123');
    await user.type(within(createAccountForm).getByLabelText('Full name'), 'Payer Two');
    await user.type(within(createAccountForm).getByLabelText('Phone'), '0909123456');
    await user.type(within(createAccountForm).getByLabelText('Email'), 'payer2@example.test');
    const balanceInput = within(createAccountForm).getByLabelText('Initial balance (VND)');
    await user.clear(balanceInput);
    await user.type(balanceInput, '8000000');
    await user.click(within(createAccountForm).getByRole('button', { name: 'Create account' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Created account "payer2"');
    expect(within(accountsSection).getByText('Payer Two')).toBeInTheDocument();

    const accountSelect = screen.getByLabelText('Select account');
    await user.selectOptions(accountSelect, initialAccounts[0].customerId);

    const demoAccountCard = within(accountsSection).getByRole('article', { name: 'Account demo' });
    const demoPostedInput = within(demoAccountCard).getByLabelText('Posted balance (VND)');
    await user.clear(demoPostedInput);
    await user.type(demoPostedInput, '1000');
    await user.click(within(demoAccountCard).getByRole('button', { name: 'Save account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Posted balance cannot be less than reserved balance',
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
