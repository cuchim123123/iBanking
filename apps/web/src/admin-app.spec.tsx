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

const initialProfiles = [
  {
    mssv: '522H0001',
    fullName: 'Nguyen Van A',
    faculty: 'Software Engineering',
    enrollmentStatus: 'ACTIVE' as const,
    studentVersion: 1,
    updatedAt: '2026-11-16T01:00:00.000000Z',
  },
  {
    mssv: '522H0002',
    fullName: 'Tran Thi B',
    faculty: 'Information Systems',
    enrollmentStatus: 'ACTIVE' as const,
    studentVersion: 1,
    updatedAt: '2026-11-16T01:00:00.000000Z',
  },
];

const initialStudents = [
  {
    mssv: '522H0001',
    fullName: 'Nguyen Van A',
    faculty: 'Software Engineering',
    enrollmentStatus: 'ACTIVE' as const,
    obligation: {
      obligationId: '33333333-3333-4333-8333-333333333333',
      amountVnd: '5000000',
      version: '1',
      status: 'OPEN' as const,
    },
  },
  {
    mssv: '522H0002',
    fullName: 'Tran Thi B',
    faculty: 'Information Systems',
    enrollmentStatus: 'ACTIVE' as const,
    obligation: {
      obligationId: '44444444-4444-4444-8444-444444444444',
      amountVnd: '4000000',
      version: '1',
      status: 'PAID' as const,
    },
  },
];

describe('<AdminApp />', () => {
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

  it('unlocks, creates accounts and students, updates values, surfaces INV-001 errors, and protects PAID obligations', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      if (url === '/api/admin/v1/accounts' && method === 'GET') {
        return jsonResponse({ items: initialAccounts }, 200);
      }
      if (url === '/student-admin/students' && method === 'GET') {
        return jsonResponse({ items: initialProfiles }, 200);
      }
      if (url === '/tuition-admin/obligations' && method === 'GET') {
        return jsonResponse({ items: initialStudents }, 200);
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
      if (url === '/student-admin/students' && method === 'POST') {
        return jsonResponse(
          {
            mssv: '522H0099',
            fullName: 'Le Van C',
            faculty: 'Software Engineering',
            enrollmentStatus: 'ACTIVE',
            studentVersion: 1,
            updatedAt: '2026-11-16T01:05:00.000000Z',
          },
          201,
        );
      }
      if (url === '/tuition-admin/students/522H0099/obligation' && method === 'PUT') {
        return jsonResponse(
          {
            mssv: '522H0099',
            fullName: 'Le Van C',
            faculty: 'Software Engineering',
            enrollmentStatus: 'ACTIVE',
            obligation: {
              obligationId: '77777777-7777-4777-8777-777777777777',
              amountVnd: '9000000',
              version: '1',
              status: 'OPEN',
            },
          },
          200,
        );
      }
      if (url === '/tuition-admin/students/522H0001/obligation' && method === 'PUT') {
        return jsonResponse(
          {
            mssv: '522H0001',
            fullName: 'Nguyen Van A',
            faculty: 'Software Engineering',
            enrollmentStatus: 'ACTIVE',
            obligation: {
              obligationId: '33333333-3333-4333-8333-333333333333',
              amountVnd: '5500000',
              version: '2',
              status: 'OPEN',
            },
          },
          200,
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
    const studentsSection = screen.getByRole('region', { name: 'University students' });

    expect(within(accountsSection).getByText('Demo Payer')).toBeInTheDocument();
    expect(within(studentsSection).getByText('Nguyen Van A')).toBeInTheDocument();

    // PAID obligation input & button are disabled (INV-002)
    const paidCard = within(studentsSection).getByRole('article', { name: 'Student 522H0002' });
    expect(within(paidCard).getByLabelText('Open tuition amount (VND)')).toBeDisabled();
    expect(within(paidCard).getByRole('button', { name: 'Set open tuition' })).toBeDisabled();
    expect(within(paidCard).getByText(/INV-002 protected/i)).toBeInTheDocument();

    // Create a new account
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

    // Invariant violation (posted < reserved) surfaces cleanly
    const demoAccountCard = within(accountsSection).getByRole('article', { name: 'Account demo' });
    const demoPostedInput = within(demoAccountCard).getByLabelText('Posted balance (VND)');
    await user.clear(demoPostedInput);
    await user.type(demoPostedInput, '1000');
    await user.click(within(demoAccountCard).getByRole('button', { name: 'Save account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Posted balance cannot be less than reserved balance',
    );

    // Create student & update open obligation fee (bumping version)
    const createStudentForm = within(studentsSection)
      .getByRole('button', { name: 'Create student' })
      .closest('form')!;
    await user.type(within(createStudentForm).getByLabelText('Student ID (MSSV)'), '522H0099');
    await user.type(within(createStudentForm).getByLabelText('Student full name'), 'Le Van C');
    await user.type(
      within(createStudentForm).getByLabelText('Initial open tuition (VND, optional)'),
      '9000000',
    );
    await user.click(within(createStudentForm).getByRole('button', { name: 'Create student' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Registered student 522H0099');

    const openStudentCard = within(studentsSection).getByRole('article', {
      name: 'Student 522H0001',
    });
    const openTuitionInput = within(openStudentCard).getByLabelText('Open tuition amount (VND)');
    await user.clear(openTuitionInput);
    await user.type(openTuitionInput, '5500000');
    await user.click(within(openStudentCard).getByRole('button', { name: 'Set open tuition' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Updated open tuition for 522H0001',
    );
    expect(within(openStudentCard).getByText('OPEN · v2')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalled();
  }, 15_000);
});
