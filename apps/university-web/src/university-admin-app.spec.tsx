import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UniversityAdminApp } from './university-admin-app';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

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

describe('<UniversityAdminApp />', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects invalid admin tokens and keeps the University portal locked', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      jsonResponse({ code: 'UNAUTHENTICATED', message: 'Invalid admin token' }, 401),
    );
    const user = userEvent.setup();

    render(<UniversityAdminApp />);
    await user.type(screen.getByLabelText('Admin API token'), 'wrong-token');
    await user.click(screen.getByRole('button', { name: 'Unlock Console' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid admin token');
    expect(screen.queryByRole('region', { name: 'University students' })).not.toBeInTheDocument();
  });

  it('manages students and tuition obligations independently from Banking and protects PAID obligations', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      if (url === '/student-admin/students?limit=500' && method === 'GET') {
        return jsonResponse({ items: initialProfiles, nextCursor: null }, 200);
      }
      if (url === '/tuition-admin/obligations' && method === 'GET') {
        return jsonResponse({ items: initialStudents }, 200);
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
      if (url === '/tuition-admin/students/522H0001/obligation/mark-paid' && method === 'POST') {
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
              status: 'PAID',
            },
          },
          200,
        );
      }
      if (url === '/tuition-admin/student-snapshots/reconcile' && method === 'POST') {
        return jsonResponse({ fetched: 2, applied: 1, staleSkipped: 1 }, 200);
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    const user = userEvent.setup();
    render(<UniversityAdminApp />);

    await user.type(
      screen.getByLabelText('Admin API token'),
      'dev_admin_token_for_local_compose_only',
    );
    await user.click(screen.getByRole('button', { name: 'Unlock Console' }));

    const studentsSection = await screen.findByRole('region', { name: 'University students' });
    expect(screen.queryByRole('region', { name: 'Banking accounts' })).not.toBeInTheDocument();
    expect(within(studentsSection).getByText('Nguyen Van A')).toBeInTheDocument();

    const studentSelect = screen.getByLabelText('Select student');
    await user.selectOptions(studentSelect, '522H0002');

    const paidCard = within(studentsSection).getByRole('article', { name: 'Student 522H0002' });
    expect(within(paidCard).getByRole('button', { name: 'Add new obligation' })).toBeEnabled();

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

    await user.selectOptions(studentSelect, '522H0001');
    const openStudentCard = within(studentsSection).getByRole('article', {
      name: 'Student 522H0001',
    });
    const openTuitionInput = within(openStudentCard).getByLabelText('Tuition amount (VND)');
    await user.clear(openTuitionInput);
    await user.type(openTuitionInput, '5500000');
    await user.click(within(openStudentCard).getByRole('button', { name: 'Set open tuition' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Updated open tuition for 522H0001',
    );

    await user.click(within(openStudentCard).getByRole('button', { name: 'Set PAID' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Marked obligation for 522H0001 as PAID.',
    );

    await user.click(screen.getByRole('button', { name: 'Reconcile snapshots' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Reconciled student snapshots: fetched 2, applied 1, stale skipped 1.',
    );
    expect(fetchMock).toHaveBeenCalledTimes(9);
  });
});
