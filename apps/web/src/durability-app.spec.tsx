import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DurabilityApp } from './durability-app';

const ADMIN_TOKEN = 'dev-admin-token-32-chars-minimum-000';
const PAYMENT_ID = '11111111-1111-4111-8111-111111111111';
const WORK_ID = '22222222-2222-4222-8222-222222222222';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('<DurabilityApp />', () => {
  it('unlocks with ADMIN_API_TOKEN, opens procedure modal, renders raw NULL values, and executes dataset queries', async () => {
    const user = userEvent.setup();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url.includes('dataset=payments')) {
        return jsonResponse({
          dataset: 'payments',
          queriedAt: '2026-11-17T10:00:00.000Z',
          columns: ['payment_id', 'mssv', 'status', 'failure_code'],
          rows: [
            {
              payment_id: PAYMENT_ID,
              mssv: 'DEMO001',
              status: 'PROCESSING',
              failure_code: null,
            },
          ],
        });
      }

      if (url.includes('dataset=work')) {
        return jsonResponse({
          dataset: 'work',
          queriedAt: '2026-11-17T10:00:05.000Z',
          columns: ['work_id', 'payment_id', 'operation', 'status', 'attempts'],
          rows: [
            {
              work_id: WORK_ID,
              payment_id: PAYMENT_ID,
              operation: 'REVALIDATE',
              status: 'STALLED',
              attempts: 6,
            },
          ],
        });
      }

      if (url.endsWith('/api/admin/v1/durability/redrive')) {
        return jsonResponse({
          workId: WORK_ID,
          rescheduled: true,
        });
      }

      return jsonResponse({ error: { message: 'Unexpected URL: ' + url } }, 500);
    });

    render(<DurabilityApp />);

    await user.type(screen.getByPlaceholderText(/Paste ADMIN_API_TOKEN/i), ADMIN_TOKEN);
    await user.click(screen.getByRole('button', { name: /^Unlock$/i }));

    await waitFor(() => {
      expect(screen.getByText('1. Failure Scenarios')).toBeInTheDocument();
    });

    // Raw query table renders actual values including NULL without prose evaluation
    expect(screen.getByText('DEMO001')).toBeInTheDocument();
    expect(screen.getByText('NULL')).toBeInTheDocument();

    // Open procedure modal for S01
    const s01Row = screen.getByText('Settlement Worker Downtime').closest('tr');
    expect(s01Row).not.toBeNull();
    await user.click(within(s01Row!).getByRole('button', { name: /Procedure/i }));

    const dialog = screen.getByRole('dialog', { name: /S01 Procedure/i });
    expect(
      within(dialog).getByText(/Stop container `banking-settlement-worker` in Docker Desktop/i),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /Close/i }));

    // Query Settlement Work dataset and trigger Re-drive on STALLED work row
    await user.click(screen.getByRole('button', { name: /Settlement Work/i }));
    await waitFor(() => {
      expect(screen.getByText('REVALIDATE')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /^Re-drive$/i }));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(/re-driven/i);
    });
  });

  it('restores session from localStorage on reload and clears token on Lock', async () => {
    localStorage.setItem('ibanking_admin_token', ADMIN_TOKEN);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url.includes('dataset=payments')) {
        return jsonResponse({
          dataset: 'payments',
          queriedAt: '2026-11-17T10:00:00.000Z',
          columns: ['payment_id', 'status'],
          rows: [{ payment_id: PAYMENT_ID, status: 'PROCESSING' }],
        });
      }

      return jsonResponse({ error: { message: 'Unexpected URL: ' + url } }, 500);
    });

    render(<DurabilityApp />);

    // Automatically unlocked without typing token
    await waitFor(() => {
      expect(screen.getByText('1. Failure Scenarios')).toBeInTheDocument();
    });

    const user = userEvent.setup();
    // Clicking Lock clears session and returns to unlock card
    await user.click(screen.getByRole('button', { name: /^Lock$/i }));

    await waitFor(() => {
      expect(screen.getByText('Unlock Durability Testing')).toBeInTheDocument();
    });
    expect(localStorage.getItem('ibanking_admin_token')).toBeNull();
  });
});
