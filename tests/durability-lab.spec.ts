import { afterEach, describe, expect, it, vi } from 'vitest';
import { verifyBearerToken } from '../tools/durability-lab/config.mjs';
import { createDurabilityInspector } from '../tools/durability-lab/inspector.mjs';
import { DURABILITY_DATASETS, DURABILITY_SCENARIOS } from '../tools/durability-lab/scenarios.mjs';
import { createDurabilityLabServer } from '../tools/durability-lab/server.mjs';

const TEST_TOKEN = 'test_admin_token_at_least_16_chars';
const SAMPLE_UUID = '01a202aa-3977-7465-b7e6-d668dc73dc96';

const BASE_CONFIG = {
  HTTP_PORT: 0,
  ADMIN_API_TOKEN: TEST_TOKEN,
  PAYMENT_DB_URL: 'postgresql://u:p@localhost:5432/payment_db',
  ACCOUNT_DB_URL: 'postgresql://u:p@localhost:5432/account_db',
  LEDGER_DB_URL: 'postgresql://u:p@localhost:5432/ledger_db',
  VERIFICATION_DB_URL: 'postgresql://u:p@localhost:5432/verification_db',
  NOTIFICATION_DB_URL: 'postgresql://u:p@localhost:5432/notification_db',
  RECONCILIATION_DB_URL: 'postgresql://u:p@localhost:5432/reconciliation_db',
  MONGO_READ_URI: 'mongodb://localhost:27017/banking_read',
  MONGO_READ_DB_NAME: 'banking_read',
  TUITION_BASE_URL: 'http://tuition:3102',
  PAYMENT_SERVICE_BASE_URL: 'http://payment-service:3101',
  PARTNER_BANK_ID: 'test-bank',
  TUITION_CALLBACK_TOKEN: 'test_callback_token_at_least_16',
  DATABASE_TIMEOUT_MS: 5000,
};

function makeStubPools() {
  const mk = () => ({
    query: vi.fn().mockResolvedValue({ rows: [] }),
    connect: vi.fn(),
    end: vi.fn().mockResolvedValue(undefined),
  });
  return {
    payment: mk(),
    account: mk(),
    ledger: mk(),
    verification: mk(),
    notification: mk(),
    reconciliation: mk(),
  };
}

describe('Durability Lab (Separated Tool)', () => {
  let activeServer: ReturnType<typeof createDurabilityLabServer> | null = null;

  afterEach(async () => {
    if (activeServer) {
      await new Promise<void>((resolve) => activeServer?.close(() => resolve()));
      activeServer = null;
    }
  });

  it('enforces fail-closed timing-safe Bearer authentication', () => {
    expect(verifyBearerToken(`Bearer ${TEST_TOKEN}`, undefined)).toMatchObject({
      ok: false,
      status: 403,
      code: 'ADMIN_DISABLED',
    });
    expect(verifyBearerToken(undefined, TEST_TOKEN)).toMatchObject({
      ok: false,
      status: 401,
    });
    expect(verifyBearerToken('Bearer wrong-token', TEST_TOKEN)).toMatchObject({
      ok: false,
      status: 401,
    });
    expect(verifyBearerToken(`Bearer ${TEST_TOKEN}`, TEST_TOKEN)).toEqual({ ok: true });
  });

  it('defines valid microservices failure test scenarios referencing supported datasets', () => {
    const allowed = new Set<string>(DURABILITY_DATASETS);
    const ids = new Set<string>();
    expect(DURABILITY_SCENARIOS.length).toBeGreaterThanOrEqual(10);
    for (const s of DURABILITY_SCENARIOS) {
      expect(ids.has(s.id)).toBe(false);
      ids.add(s.id);
      expect(s.steps.length).toBeGreaterThan(0);
      for (const d of s.datasets) {
        expect(allowed.has(d)).toBe(true);
      }
    }
  });

  it('serves static minimal dashboard and enforces Zod validation + auth on API endpoints', async () => {
    const stubInspector = {
      inspect: vi.fn().mockResolvedValue({
        dataset: 'payments',
        queriedAt: '2026-11-22T10:00:00.000Z',
        columns: ['payment_id', 'status'],
        rows: [{ payment_id: SAMPLE_UUID, status: 'SUCCEEDED' }],
      }),
      holdBarrier: vi.fn().mockResolvedValue({
        active: true,
        target: 'journal_entries',
        expiresAt: '2026-11-22T10:00:20.000Z',
      }),
      releaseBarrier: vi.fn().mockResolvedValue({
        active: false,
        target: null,
        expiresAt: null,
      }),
      getBarrierStatus: vi.fn().mockReturnValue({ active: false, target: null, expiresAt: null }),
      redriveWork: vi.fn().mockResolvedValue({
        targetId: SAMPLE_UUID,
        kind: 'saga',
        recorded: false,
        rescheduled: false,
      }),
      replayCallback: vi.fn().mockResolvedValue({
        httpStatus: 204,
        mode: 'duplicate',
        eventId: SAMPLE_UUID,
        paymentId: SAMPLE_UUID,
        responseBody: null,
      }),
      initiateConcurrentRace: vi.fn().mockResolvedValue({
        studentId: 'DEMO001',
        invoiceId: SAMPLE_UUID,
        amountVnd: '1200000',
        payer1: {
          username: 'demo',
          email: 'payer@example.test',
          paymentId: SAMPLE_UUID,
          status: 'PENDING_OTP',
        },
        payer2: {
          username: 'payer2',
          email: 'payer2@example.test',
          paymentId: SAMPLE_UUID,
          status: 'PENDING_OTP',
        },
      }),
      fireConcurrentRace: vi.fn().mockResolvedValue({
        firedAt: '2026-11-22T10:00:05.000Z',
        payer1: {
          username: 'demo',
          paymentId: SAMPLE_UUID,
          httpStatus: 202,
          body: { status: 'PROCESSING' },
        },
        payer2: {
          username: 'payer2',
          paymentId: SAMPLE_UUID,
          httpStatus: 202,
          body: { status: 'PROCESSING' },
        },
      }),
      close: vi.fn().mockResolvedValue(undefined),
    };

    activeServer = createDurabilityLabServer(BASE_CONFIG, stubInspector);
    await new Promise<void>((resolve) => activeServer!.listen(0, '127.0.0.1', () => resolve()));
    const addr = activeServer.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected TCP port');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const healthRes = await fetch(`${baseUrl}/health/ready`);
    expect(healthRes.status).toBe(200);

    const htmlRes = await fetch(`${baseUrl}/`);
    expect(htmlRes.status).toBe(200);
    expect(await htmlRes.text()).toContain('iBanking Durability Lab');

    const traversalRes = await fetch(`${baseUrl}/../config.mjs`);
    expect(traversalRes.status).toBe(404);

    const unauthRes = await fetch(`${baseUrl}/api/durability/scenarios`);
    expect(unauthRes.status).toBe(401);

    const badDatasetRes = await fetch(`${baseUrl}/api/durability/inspect?dataset=bogus`, {
      headers: { authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(badDatasetRes.status).toBe(400);

    const holdConfOpsRes = await fetch(`${baseUrl}/api/durability/barrier`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        action: 'hold',
        target: 'confirmation_operations',
        durationSeconds: 20,
      }),
    });
    expect(holdConfOpsRes.status).toBe(200);
    expect(stubInspector.holdBarrier).toHaveBeenCalledWith('confirmation_operations', 20);

    const appJsRes = await fetch(`${baseUrl}/app.js`);
    expect(appJsRes.status).toBe(200);
    const appJsText = await appJsRes.text();
    expect(appJsText).toContain('Table Locks');
    expect(appJsText).toContain('confirmation_operations');
    expect(appJsText).toContain('Release ${target}');

    const badUuidRes = await fetch(
      `${baseUrl}/api/durability/inspect?dataset=payments&paymentId=not-uuid`,
      { headers: { authorization: `Bearer ${TEST_TOKEN}` } },
    );
    expect(badUuidRes.status).toBe(400);

    const okInspect = await fetch(
      `${baseUrl}/api/durability/inspect?dataset=payments&paymentId=${SAMPLE_UUID}`,
      { headers: { authorization: `Bearer ${TEST_TOKEN}` } },
    );
    expect(okInspect.status).toBe(200);
    expect(stubInspector.inspect).toHaveBeenCalledWith('payments', SAMPLE_UUID);

    const redriveNotEligible = await fetch(`${baseUrl}/api/durability/redrive`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ kind: 'saga', targetId: SAMPLE_UUID }),
    });
    expect(redriveNotEligible.status).toBe(409);

    stubInspector.redriveWork.mockResolvedValueOnce({
      targetId: SAMPLE_UUID,
      kind: 'saga',
      recorded: true,
      rescheduled: false,
    });
    const recoveryRequest = await fetch(`${baseUrl}/api/durability/redrive`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ kind: 'saga', targetId: SAMPLE_UUID }),
    });
    expect(recoveryRequest.status).toBe(200);
    await expect(recoveryRequest.json()).resolves.toMatchObject({
      recorded: true,
      rescheduled: false,
    });

    const replayOk = await fetch(`${baseUrl}/api/durability/replay-callback`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ paymentId: SAMPLE_UUID, mode: 'duplicate' }),
    });
    expect(replayOk.status).toBe(200);
    expect(stubInspector.replayCallback).toHaveBeenCalledWith(SAMPLE_UUID, 'duplicate');

    const badRaceFire = await fetch(`${baseUrl}/api/durability/race/fire`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        payer1: { username: 'demo', password: 'pw1', paymentId: SAMPLE_UUID, otp: 'abc' },
        payer2: { username: 'payer2', password: 'pw2', paymentId: SAMPLE_UUID, otp: '123456' },
      }),
    });
    expect(badRaceFire.status).toBe(400);

    const raceInitOk = await fetch(`${baseUrl}/api/durability/race/initiate`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        studentId: 'DEMO001',
        payer1: { username: 'demo', password: 'pw1' },
        payer2: { username: 'payer2', password: 'pw2' },
      }),
    });
    expect(raceInitOk.status).toBe(200);
    expect(stubInspector.initiateConcurrentRace).toHaveBeenCalledTimes(1);

    const raceFireOk = await fetch(`${baseUrl}/api/durability/race/fire`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        payer1: { username: 'demo', password: 'pw1', paymentId: SAMPLE_UUID, otp: '111111' },
        payer2: { username: 'payer2', password: 'pw2', paymentId: SAMPLE_UUID, otp: '222222' },
      }),
    });
    expect(raceFireOk.status).toBe(200);
    expect(stubInspector.fireConcurrentRace).toHaveBeenCalledTimes(1);
  });

  it('records recovery requests without modifying saga claims and reports unreachable dependencies', async () => {
    const pools = makeStubPools();
    pools.payment.query
      .mockResolvedValueOnce({ rows: [{ attempts: 12 }] }) // observe saga without changing its claim
      .mockResolvedValueOnce({
        rows: [
          {
            id: SAMPLE_UUID,
            request_fingerprint: 'a'.repeat(64),
            outcome_evidence: {
              bankId: 'test-bank',
              paymentId: SAMPLE_UUID,
              requestFingerprint: 'a'.repeat(64),
              recordedAt: '2026-11-22T10:00:00.000Z',
              outcome: 'ACCEPTED',
              settlementId: SAMPLE_UUID,
            },
            completed_at: null,
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] }); // inbox query empty

    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('connect ECONNREFUSED tuition:3102'))
      .mockResolvedValueOnce({
        status: 409,
        json: async () => ({ code: 'OUTCOME_CONFLICT' }),
      });

    const inspector = createDurabilityInspector(BASE_CONFIG, {
      pools,
      fetchImpl: fetchMock,
      mongoClient: {
        connect: vi.fn(),
        db: vi.fn(() => ({
          collection: () => ({
            find: () => ({
              sort: () => ({
                limit: () => ({
                  toArray: async () => {
                    throw new Error('MongoServerSelectionError');
                  },
                }),
              }),
            }),
          }),
        })),
        close: vi.fn().mockResolvedValue(undefined),
      },
    });

    const redriveResult = await inspector.redriveWork('saga', SAMPLE_UUID, 'Retry stuck saga');
    expect(redriveResult).toEqual({
      targetId: SAMPLE_UUID,
      kind: 'saga',
      recorded: true,
      rescheduled: false,
    });
    expect(pools.payment.query).toHaveBeenCalledExactlyOnceWith(
      'SELECT attempts FROM payment_sagas WHERE id = $1::uuid',
      [SAMPLE_UUID],
    );
    expect(pools.reconciliation.query).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('INSERT INTO work_redrives'),
      [expect.any(String), SAMPLE_UUID, 'payment-service', 'Retry stuck saga', 12],
    );

    const tuitionOut = await inspector.inspect('university', SAMPLE_UUID);
    expect(tuitionOut.columns).toEqual(['tuition_status', 'message']);
    expect(tuitionOut.rows[0].tuition_status).toBe('UNREACHABLE');

    const replayTampered = await inspector.replayCallback(SAMPLE_UUID, 'tampered');
    expect(replayTampered.httpStatus).toBe(409);
    const sentBody = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    expect(sentBody.result.outcome).toBe('REJECTED');
    expect(sentBody.result.requestFingerprint).not.toBe('a'.repeat(64));

    await inspector.close();
  });

  it('initiates two PENDING_OTP payments and fires otp/verify concurrently for F12', async () => {
    const pools = makeStubPools();
    const calls: Array<{ url: string; body?: string }> = [];
    const secondUuid = '01a202aa-3977-7465-b7e6-d668dc73dc97';
    let initiateCount = 0;

    const fetchMock = vi.fn(async (url: string, init?: { body?: string }) => {
      calls.push({ url, body: init?.body });
      if (url.endsWith('/api/v1/auth/login')) {
        const parsed = JSON.parse(init?.body ?? '{}');
        return {
          ok: true,
          status: 200,
          json: async () => ({ accessToken: `jwt-${parsed.username}` }),
        };
      }
      if (url.endsWith('/api/v1/me')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ email: 'payer@example.test' }),
        };
      }
      if (url.endsWith('/api/v1/students/DEMO001/tuition')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            student: { studentId: 'DEMO001', fullName: 'Demo Student' },
            invoice: { invoiceId: SAMPLE_UUID, amountVnd: '1200000', status: 'UNPAID' },
          }),
        };
      }
      if (url.endsWith('/api/v1/payments')) {
        initiateCount += 1;
        return {
          ok: true,
          status: 201,
          json: async () => ({
            paymentId: initiateCount === 1 ? SAMPLE_UUID : secondUuid,
            status: 'PENDING_OTP',
          }),
        };
      }
      if (url.includes('/otp/verify')) {
        return {
          ok: url.includes(SAMPLE_UUID),
          status: url.includes(SAMPLE_UUID) ? 202 : 409,
          json: async () =>
            url.includes(SAMPLE_UUID)
              ? { paymentId: SAMPLE_UUID, status: 'PROCESSING' }
              : { error: { code: 'PAYMENT_ALREADY_FINALIZED' } },
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const inspector = createDurabilityInspector(BASE_CONFIG, { pools, fetchImpl: fetchMock });

    const initOut = await inspector.initiateConcurrentRace({
      studentId: 'demo001',
      payer1: { username: 'demo', password: 'pw1' },
      payer2: { username: 'payer2', password: 'pw2' },
    });
    expect(initOut.invoiceId).toBe(SAMPLE_UUID);
    expect(initOut.payer1.paymentId).toBe(SAMPLE_UUID);
    expect(initOut.payer2.paymentId).toBe(secondUuid);

    const fireOut = await inspector.fireConcurrentRace({
      payer1: { username: 'demo', password: 'pw1', paymentId: SAMPLE_UUID, otp: '111111' },
      payer2: { username: 'payer2', password: 'pw2', paymentId: secondUuid, otp: '222222' },
    });
    expect(fireOut.payer1.httpStatus).toBe(202);
    expect(fireOut.payer2.httpStatus).toBe(409);
    expect(calls.filter((c) => c.url.includes('/otp/verify'))).toHaveLength(2);

    await inspector.close();
  });

  it('holds and releases SHARE lock on confirmation_operations in tuition DB', async () => {
    const client = {
      query: vi.fn().mockResolvedValue({ rows: [] }),
      release: vi.fn(),
    };
    const pools = {
      ...makeStubPools(),
      tuition: {
        query: vi.fn().mockResolvedValue({ rows: [] }),
        connect: vi.fn().mockResolvedValue(client),
        end: vi.fn().mockResolvedValue(undefined),
      },
    };
    const inspector = createDurabilityInspector(
      { ...BASE_CONFIG, TUITION_DB_URL: 'postgresql://u:p@localhost:5432/tuition_db' },
      { pools },
    );

    const held = await inspector.holdBarrier('confirmation_operations', 20);
    expect(held.active).toBe(true);
    expect(held.target).toBe('confirmation_operations');
    expect(pools.tuition.connect).toHaveBeenCalledTimes(1);
    expect(client.query).toHaveBeenCalledWith('LOCK TABLE confirmation_operations IN SHARE MODE');

    const released = await inspector.releaseBarrier();
    expect(released).toEqual({ active: false, target: null, expiresAt: null });

    await inspector.close();
  });
});
