import { sagaReplyEnvelopeSchema } from '@ibanking/contracts/saga-commands';
import { loadConfig } from '@ibanking/runtime/config';
import { Postgres } from '@ibanking/runtime/postgres';
import type { PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import type { HistoryEntry } from '../apps/history-projection-service/src/projection/application/ports/payment-history.dao.port';
import {
  CqrsPaymentHistoryRouter,
  ProjectionCoverage,
} from '../apps/history-projection-service/src/projection/application/queries/cqrs-read-routers';
import { HttpUniversityClientAdapter } from '../apps/payment-service/src/payment/infrastructure/clients/http-university-client.adapter';
import { PostgresConfirmationUnitOfWork } from '../apps/tuition/src/tuition/infrastructure/persistence/transactions/postgres-confirmation.unit-of-work';

const PAYMENT_ID = '01933df5-0000-7000-8000-000000000001';
const OBLIGATION_ID = '01933df5-0000-7000-8000-000000000002';
const PAYER_ID = '01933df5-0000-7000-8000-000000000003';
const JOURNAL_ID = '01933df5-0000-7000-8000-000000000004';
const COMMAND_ID = '01933df5-0000-7000-8000-000000000005';
const REPLY_ID = '01933df5-0000-7000-8000-000000000006';
const PARTNER_ID = 'pass0-fixture';
const TEST_TOKEN = 'pass0-offline-fixture-token-only';
const TEST_UNIVERSITY = 'http://university.invalid';
const ACCEPT_UNTIL = '2026-12-06T00:00:01.000Z';

async function decideAfterSimulatedLockWait(obligationLockTime: string) {
  const config = loadConfig('tuition', {
    DATABASE_URL: 'postgresql://unused.invalid/pass0_fixture',
    PARTNER_BANK_ID: PARTNER_ID,
    BANK_PARTNER_TOKEN: TEST_TOKEN,
    TUITION_CALLBACK_TOKEN: TEST_TOKEN,
    PORT: '3102',
    DATABASE_TIMEOUT_MS: '500',
    WORK_POLL_MS: '100',
    WORK_LEASE_MS: '1000',
    WORK_ATTEMPT_LIMIT: '3',
    WORK_INQUIRY_MS: '100',
    BANKING_BASE_URL: 'http://banking.invalid',
    STUDENT_BASE_URL: 'http://student.invalid',
    PARTNER_HTTP_TIMEOUT_MS: '500',
    TUITION_MAX_WINDOW_SECONDS: '120',
  });
  const db = new Postgres(config);
  let clock = new Date('2026-12-06T00:00:00.000Z');
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('FROM confirmation_operations')) {
      return {
        rows: [
          {
            fingerprint: 'a'.repeat(64),
            accept_until: new Date(ACCEPT_UNTIL),
            request_envelope: {
              obligationId: OBLIGATION_ID,
              expectedVersion: '1',
              amountVnd: '10000',
              currency: 'VND',
              acceptUntil: ACCEPT_UNTIL,
            },
            result: null,
          },
        ],
      };
    }
    if (sql.includes('FROM obligations')) {
      clock = new Date(obligationLockTime);
      return {
        rows: [
          {
            id: OBLIGATION_ID,
            studentId: 'DEMO001',
            amount: '10000',
            version: '1',
            status: 'OPEN',
          },
        ],
      };
    }
    if (sql === 'SELECT clock_timestamp() AS now') return { rows: [{ now: clock }] };
    throw new Error('Unexpected SQL in offline deadline fixture');
  });
  // The fixture replaces the transaction before any connection can be acquired.
  vi.spyOn(db, 'transaction').mockImplementation((work) =>
    work({ query } as unknown as PoolClient),
  );

  try {
    const uow = new PostgresConfirmationUnitOfWork(db, config);
    return await uow.inDecisionTransaction(PARTNER_ID, PAYMENT_ID, async (tx) => {
      const operation = await tx.loadOperation();
      if (!operation) throw new Error('Missing confirmation operation in deadline fixture');
      const obligation = await tx.lockObligation(OBLIGATION_ID);
      if (!obligation) throw new Error('Missing obligation in deadline fixture');
      const decisionAt = await tx.decisionTime();
      const decision = operation.decide(obligation, decisionAt, () => JOURNAL_ID);
      return { outcome: decision.result.outcome, decisionAt, lockTime: clock };
    });
  } finally {
    await db.onApplicationShutdown();
  }
}

// Each known-gap test records the specific incorrect observation. When fixing it, replace
// the characterization with an assertion of the safety rule documented in that case.
describe('Pass 0 offline audit characterization', () => {
  it('PAY1: closure conflict without bound evidence remains unresolved', async () => {
    const fetchFixture = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      if (url.origin !== TEST_UNIVERSITY) throw new Error('Unexpected University fixture request');
      if (init?.method === 'PUT' && url.pathname.endsWith('/closure')) {
        return Response.json({ code: 'IDEMPOTENCY_CONFLICT' }, { status: 409 });
      }
      if (init?.method === 'GET') return new Response(null, { status: 404 });
      throw new Error('Unexpected method or route in University fixture');
    });

    try {
      const client = new HttpUniversityClientAdapter(TEST_UNIVERSITY, PARTNER_ID, TEST_TOKEN);
      const decision = await client.closePayment({
        paymentId: PAYMENT_ID,
        body: {
          obligationId: OBLIGATION_ID,
          expectedVersion: '1',
          amountVnd: '10000',
          currency: 'VND',
          acceptUntil: ACCEPT_UNTIL,
        },
      });
      expect(decision).toEqual({ outcome: 'UNRESOLVED' });
    } finally {
      fetchFixture.mockRestore();
    }
  });

  it('U1 control: an eligible obligation can be accepted before the cutoff', async () => {
    expect((await decideAfterSimulatedLockWait('2026-12-06T00:00:00.500Z')).outcome).toBe(
      'ACCEPTED',
    );
  });

  it('U1: closes using the database clock after the obligation wait crosses the cutoff', async () => {
    const observed = await decideAfterSimulatedLockWait('2026-12-06T00:00:02.000Z');
    expect(observed.lockTime.getTime()).toBeGreaterThan(new Date(ACCEPT_UNTIL).getTime());
    // The decision must close when the authoritative clock is past the cutoff after both locks.
    expect(observed).toMatchObject({
      decisionAt: observed.lockTime,
      outcome: 'CLOSED',
    });
  });

  it('PAY3: ledger success requires a journal ID and posted timestamp', () => {
    const reply = {
      replyId: REPLY_ID,
      commandId: COMMAND_ID,
      correlationId: PAYMENT_ID,
      sagaId: PAYMENT_ID,
      sagaStep: 'POST_LEDGER',
      replyType: 'ledger.reply.post-journal.v1',
      status: 'SUCCESS',
      timestamp: '2026-12-06T00:00:00.000000Z',
    };
    expect(
      sagaReplyEnvelopeSchema.safeParse({
        ...reply,
        payload: { result: 'SUCCESS', journalId: JOURNAL_ID, postedAtIso: reply.timestamp },
      }).success,
    ).toBe(true);
    // An empty payload cannot prove journal posting.
    expect(sagaReplyEnvelopeSchema.safeParse({ ...reply, payload: {} }).success).toBe(false);
  });

  it('H1: an available but stale history projection falls back to the posted owner record', async () => {
    const findWatermark = vi.fn(async () => null);
    const postedEntry: HistoryEntry = {
      paymentId: PAYMENT_ID,
      invoiceId: OBLIGATION_ID,
      amountVnd: '10000',
      postedAt: '2026-12-06T00:00:00.000000Z',
      status: 'SUCCEEDED',
      journalId: JOURNAL_ID,
      tuitionStatus: 'PAID',
    };
    const listWithWatermark = vi.fn(async () => ({ rows: [postedEntry], lastSeq: 1n }));
    const router = new CqrsPaymentHistoryRouter(
      { list: async () => [], findEntries: async () => [] },
      { listWithWatermark },
      new ProjectionCoverage(
        { isAvailable: () => true, findWatermark },
        { findLastSeq: async () => 1n },
      ),
    );
    // An available Mongo connection cannot prove coverage. The posted entry must remain visible.
    await expect(router.list(PAYER_ID, null, 20)).resolves.toEqual([postedEntry]);
    expect(findWatermark).toHaveBeenCalledWith(PAYER_ID);
    expect(listWithWatermark).toHaveBeenCalledWith(PAYER_ID, null, 20, undefined);
  });
});
