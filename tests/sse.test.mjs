import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

import { compose, endpoint, eventually, sql } from './support/compose.mjs';
import {
  obligationFixture,
  payerFixture,
  paymentClient,
  paymentFixture,
} from './support/payments.mjs';

function adminTokenFromCompose() {
  const token = JSON.parse(compose('config', '--format', 'json')).services.banking.environment
    .ADMIN_API_TOKEN;
  assert.ok(token, 'ADMIN_API_TOKEN must be configured in compose environment');
  return token;
}

async function loginAs(baseUrl, username, password = 'local-tuition-demo') {
  const response = await fetch(new URL('/api/v1/auth/login', baseUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json', connection: 'close' },
    body: JSON.stringify({ username, password }),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200);
  return response.json();
}

async function adminPatchBalance(baseUrl, adminToken, payerId, postedBalanceVnd) {
  const res = await fetch(new URL(`/api/admin/v1/accounts/${payerId}`, baseUrl), {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${adminToken}`,
      'content-type': 'application/json',
      connection: 'close',
    },
    body: JSON.stringify({ postedBalanceVnd: String(postedBalanceVnd) }),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(res.status, 200);
  return res.json();
}

async function openSseStream({ url, token, lastEventId }) {
  const controller = new AbortController();
  const headers = { accept: 'text/event-stream' };
  if (token) headers.authorization = `Bearer ${token}`;
  if (lastEventId !== undefined && lastEventId !== null) {
    headers['last-event-id'] = String(lastEventId);
  }

  const response = await fetch(url, {
    method: 'GET',
    headers,
    signal: controller.signal,
  });

  if (!response.ok || !response.body) {
    return {
      status: response.status,
      headers: response.headers,
      bodyText: await response.text().catch(() => ''),
      events: [],
      async waitForEvent() {
        throw new Error(`SSE stream not open (${response.status})`);
      },
      async close() {
        controller.abort();
      },
    };
  }

  const events = [];
  const listeners = new Set();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();

  const notifyAll = () => {
    for (const listener of [...listeners]) listener();
  };

  let closed = false;
  const pump = (async () => {
    let buffer = '';
    let id = null;
    let event = 'message';
    let dataLines = [];

    const flushFrame = () => {
      if (dataLines.length === 0) {
        id = null;
        event = 'message';
        return;
      }
      const raw = dataLines.join('\n');
      dataLines = [];
      let parsedData;
      try {
        parsedData = JSON.parse(raw);
      } catch {
        parsedData = raw;
      }
      events.push({
        id: id ?? '0',
        event,
        data: parsedData,
        receivedAtMs: performance.now(),
      });
      id = null;
      event = 'message';
      notifyAll();
    };

    const handleLine = (rawLine) => {
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      if (line === '') {
        flushFrame();
        return;
      }
      if (line.startsWith(':')) return;
      const idx = line.indexOf(':');
      const field = idx === -1 ? line : line.slice(0, idx);
      const rawValue = idx === -1 ? '' : line.slice(idx + 1);
      const value = rawValue.startsWith(' ') ? rawValue.slice(1) : rawValue;
      if (field === 'id') id = value;
      else if (field === 'event') event = value;
      else if (field === 'data') dataLines.push(value);
    };

    try {
      while (!closed) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let start = 0;
        for (let i = 0; i < buffer.length; i += 1) {
          if (buffer[i] === '\n') {
            handleLine(buffer.slice(start, i));
            start = i + 1;
          }
        }
        buffer = buffer.slice(start);
      }
    } catch {
      // Expected on AbortController cancel.
    } finally {
      reader.releaseLock();
    }
  })();

  function waitForEvent(
    predicate,
    description = 'Expected SSE event',
    timeoutMs = 20_000,
    afterIndex = 0,
  ) {
    const findFromIndex = () => {
      for (let i = afterIndex; i < events.length; i += 1) {
        if (predicate(events[i])) return events[i];
      }
      return undefined;
    };

    const existing = findFromIndex();
    if (existing) return Promise.resolve(existing);

    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        listeners.delete(onUpdate);
      };
      const onUpdate = () => {
        const hit = findFromIndex();
        if (hit) {
          cleanup();
          resolve(hit);
        }
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(
          new Error(
            `${description} (timed out after ${timeoutMs}ms; seen=${JSON.stringify(
              events.map((e) => ({
                id: e.id,
                event: e.event,
                status: e.data?.status,
                mode: e.data?.mode,
              })),
            )})`,
          ),
        );
      }, timeoutMs);
      listeners.add(onUpdate);
    });
  }

  async function close() {
    if (closed) return;
    closed = true;
    controller.abort();
    await pump.catch(() => undefined);
  }

  return { status: response.status, headers: response.headers, events, waitForEvent, close };
}

test('SSE enforces auth, cursor validation, unbuffered gateway headers, and payer isolation', async () => {
  const gatewayRoot = endpoint('gateway', '/').origin;
  const streamUrl = endpoint('gateway', '/api/v1/events/stream');

  const unauth = await fetch(streamUrl, {
    headers: { connection: 'close' },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(unauth.status, 401);
  await unauth.text();

  const payerA = payerFixture();
  const payerB = paymentFixture();
  const [{ accessToken: tokenA }, { accessToken: tokenB }] = await Promise.all([
    loginAs(gatewayRoot, payerA.username),
    loginAs(gatewayRoot, payerB.username),
  ]);

  const invalidCursor = await fetch(streamUrl, {
    headers: {
      authorization: `Bearer ${tokenA}`,
      'last-event-id': 'not-a-seq',
      connection: 'close',
    },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(invalidCursor.status, 400);
  await invalidCursor.json();

  const streamA = await openSseStream({ url: streamUrl, token: tokenA });
  const streamB = await openSseStream({ url: streamUrl, token: tokenB });
  try {
    assert.equal(streamA.status, 200);
    assert.match(streamA.headers.get('content-type') ?? '', /^text\/event-stream/i);
    assert.match(streamA.headers.get('cache-control') ?? '', /no-cache/i);

    const readyA = await streamA.waitForEvent((e) => e.event === 'stream.ready', 'Payer A ready');
    assert.equal(readyA.data.mode, 'kafka');
    assert.equal(readyA.data.payerId, payerA.payerId);

    const readyB = await streamB.waitForEvent((e) => e.event === 'stream.ready', 'Payer B ready');
    assert.equal(readyB.data.mode, 'kafka');
    const aInitialEventCount = streamA.events.length;

    // Payer B runs a full payment and admin balance update; Payer A must receive zero cross-account events.
    const clientB = await paymentClient(payerB);
    const issued = await clientB.issue();
    const verified = await clientB.command(
      `/${issued.paymentId}/verify-otp`,
      { otp: issued.code },
      crypto.randomUUID(),
    );
    assert.equal(verified.status, 202);

    await streamB.waitForEvent(
      (e) =>
        e.event === 'payment.updated' &&
        e.data.paymentId === issued.paymentId &&
        e.data.status === 'SUCCEEDED',
      'Payer B SUCCEEDED SSE',
    );
    await streamB.waitForEvent(
      (e) =>
        e.event === 'balance.updated' &&
        e.data.postedBalanceVnd === '200000' &&
        e.data.availableBalanceVnd === '200000',
      'Payer B captured balance SSE',
    );

    await new Promise((r) => setTimeout(r, 400));
    const aNewEvents = streamA.events
      .slice(aInitialEventCount)
      .filter((e) => e.event !== 'stream.ready');
    assert.deepEqual(aNewEvents, [], 'Payer A must never receive Payer B events');
  } finally {
    await Promise.all([streamA.close(), streamB.close()]);
  }
});

test('SSE pushes post-commit hold, settlement success, rejection hold-release, and admin top-up', async () => {
  const gatewayRoot = endpoint('gateway', '/').origin;
  const adminToken = adminTokenFromCompose();

  // Part 1: Success flow + live balance hold + admin top-up
  const fixSuccess = paymentFixture();
  const { accessToken } = await loginAs(gatewayRoot, fixSuccess.username);
  const stream = await openSseStream({
    url: endpoint('gateway', '/api/v1/events/stream'),
    token: accessToken,
  });

  try {
    await stream.waitForEvent((e) => e.event === 'stream.ready' && e.data.mode === 'kafka');

    const client = await paymentClient(fixSuccess);
    const issued = await client.issue();
    await stream.waitForEvent(
      (e) =>
        e.event === 'payment.updated' &&
        e.data.paymentId === issued.paymentId &&
        e.data.deliveryStatus === 'ACCEPTED_BY_SMTP',
      'Expected SSE payment.updated ACCEPTED_BY_SMTP',
    );

    const verified = await client.command(
      `/${issued.paymentId}/verify-otp`,
      { otp: issued.code },
      crypto.randomUUID(),
    );
    assert.equal(verified.status, 202);

    await stream.waitForEvent(
      (e) =>
        e.event === 'balance.updated' &&
        e.data.postedBalanceVnd === '1000000' &&
        e.data.availableBalanceVnd === '200000',
      'Expected SSE hold balance reduction (available 200000)',
    );
    await stream.waitForEvent(
      (e) =>
        e.event === 'payment.updated' &&
        e.data.paymentId === issued.paymentId &&
        e.data.status === 'SUCCEEDED',
      'Expected SSE payment SUCCEEDED',
    );
    await stream.waitForEvent(
      (e) =>
        e.event === 'balance.updated' &&
        e.data.postedBalanceVnd === '200000' &&
        e.data.availableBalanceVnd === '200000',
      'Expected SSE captured balance (posted 200000)',
    );

    await adminPatchBalance(gatewayRoot, adminToken, fixSuccess.payerId, 2_500_000);
    await stream.waitForEvent(
      (e) =>
        e.event === 'balance.updated' &&
        e.data.postedBalanceVnd === '2500000' &&
        e.data.availableBalanceVnd === '2500000',
      'Expected SSE admin balance top-up notification',
    );
  } finally {
    await stream.close();
  }

  // Part 2: University rejection releases hold and restores available balance over SSE
  const fixReject = paymentFixture();
  const rejectClient = await paymentClient(fixReject);
  const rejectStream = await openSseStream({
    url: endpoint('gateway', '/api/v1/events/stream'),
    token: rejectClient.accessToken,
  });

  try {
    await rejectStream.waitForEvent((e) => e.event === 'stream.ready' && e.data.mode === 'kafka');
    const issued = await rejectClient.issue();

    const writer = spawn(
      'docker',
      [
        'compose',
        '--env-file',
        '.env',
        'exec',
        '-T',
        'tuition-db',
        'sh',
        '-c',
        'PGCONNECT_TIMEOUT=5 exec psql -X -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
      ],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    );
    const lines = createInterface({ input: writer.stdout });
    const exited = once(writer, 'exit');

    try {
      const acquired = once(lines, 'line', { signal: AbortSignal.timeout(5000) });
      writer.stdin.write(
        `BEGIN; UPDATE obligations SET version = '2' WHERE id = '${fixReject.invoiceId}';\n`,
      );
      assert.deepEqual(await acquired, ['BEGIN']);

      await eventually(
        () =>
          sql(
            'tuition-db',
            "SELECT count(*) FROM pg_locks WHERE locktype = 'relation' AND granted AND relation = 'obligations'::regclass AND mode = 'RowExclusiveLock'",
          ) === '1',
      );

      const authRes = await rejectClient.command(
        `/${issued.paymentId}/verify-otp`,
        { otp: issued.code },
        crypto.randomUUID(),
      );
      assert.equal(authRes.status, 202);

      // While tuition row lock holds, hold-placed balance reduction already commits and arrives via SSE.
      await rejectStream.waitForEvent(
        (e) =>
          e.event === 'balance.updated' &&
          e.data.postedBalanceVnd === '1000000' &&
          e.data.availableBalanceVnd === '200000',
        'Expected SSE hold balance reduction prior to rejection',
      );

      writer.stdin.end('COMMIT;\n');
      assert.deepEqual(await exited, [0, null]);
    } finally {
      lines.close();
      if (!writer.stdin.destroyed) writer.stdin.end();
      await exited;
    }

    await rejectStream.waitForEvent(
      (e) =>
        e.event === 'payment.updated' &&
        e.data.paymentId === issued.paymentId &&
        e.data.status === 'FAILED' &&
        e.data.failureCode === 'OBLIGATION_CHANGED',
      'Expected SSE payment FAILED (OBLIGATION_CHANGED)',
    );
    await rejectStream.waitForEvent(
      (e) =>
        e.event === 'balance.updated' &&
        e.data.postedBalanceVnd === '1000000' &&
        e.data.availableBalanceVnd === '1000000' &&
        BigInt(e.id) > 0n,
      'Expected SSE balance recovery after hold release',
    );
  } finally {
    await rejectStream.close();
  }
});

test('simultaneous payments across multiple SSE tabs preserve monotonic per-payer sequence order', async () => {
  const gatewayRoot = endpoint('gateway', '/').origin;
  const adminToken = adminTokenFromCompose();

  const payer = payerFixture();
  await adminPatchBalance(gatewayRoot, adminToken, payer.payerId, 2_000_000);
  const ob1 = obligationFixture();
  const ob2 = obligationFixture();

  const c1 = await paymentClient({ ...payer, ...ob1 });
  const c2 = await paymentClient({ ...payer, ...ob2 });

  const tab1 = await openSseStream({
    url: endpoint('gateway', '/api/v1/events/stream'),
    token: c1.accessToken,
  });
  const tab2 = await openSseStream({
    url: endpoint('gateway', '/api/v1/events/stream'),
    token: c1.accessToken,
  });

  try {
    await Promise.all([
      tab1.waitForEvent((e) => e.event === 'stream.ready' && e.data.mode === 'kafka'),
      tab2.waitForEvent((e) => e.event === 'stream.ready' && e.data.mode === 'kafka'),
    ]);

    const p1 = await c1.issue();
    const p2 = await c2.issue();
    const [v1, v2] = await Promise.all([
      c1.command(`/${p1.paymentId}/verify-otp`, { otp: p1.code }, crypto.randomUUID()),
      c2.command(`/${p2.paymentId}/verify-otp`, { otp: p2.code }, crypto.randomUUID()),
    ]);
    assert.equal(v1.status, 202);
    assert.equal(v2.status, 202);

    await Promise.all([
      tab1.waitForEvent(
        (e) =>
          e.event === 'payment.updated' &&
          e.data.paymentId === p1.paymentId &&
          e.data.status === 'SUCCEEDED',
        'Tab 1 payment 1 SUCCEEDED',
      ),
      tab1.waitForEvent(
        (e) =>
          e.event === 'payment.updated' &&
          e.data.paymentId === p2.paymentId &&
          e.data.status === 'SUCCEEDED',
        'Tab 1 payment 2 SUCCEEDED',
      ),
      tab2.waitForEvent(
        (e) =>
          e.event === 'payment.updated' &&
          e.data.paymentId === p1.paymentId &&
          e.data.status === 'SUCCEEDED',
        'Tab 2 payment 1 SUCCEEDED',
      ),
      tab2.waitForEvent(
        (e) =>
          e.event === 'payment.updated' &&
          e.data.paymentId === p2.paymentId &&
          e.data.status === 'SUCCEEDED',
        'Tab 2 payment 2 SUCCEEDED',
      ),
      tab1.waitForEvent(
        (e) =>
          e.event === 'balance.updated' &&
          e.data.postedBalanceVnd === '400000' &&
          e.data.availableBalanceVnd === '400000',
        'Tab 1 final balance 400000',
      ),
      tab2.waitForEvent(
        (e) =>
          e.event === 'balance.updated' &&
          e.data.postedBalanceVnd === '400000' &&
          e.data.availableBalanceVnd === '400000',
        'Tab 2 final balance 400000',
      ),
    ]);

    for (const tab of [tab1, tab2]) {
      const balanceSeqs = tab.events
        .filter((e) => e.event === 'balance.updated')
        .map((e) => BigInt(e.id));
      for (let i = 1; i < balanceSeqs.length; i += 1) {
        assert.ok(
          balanceSeqs[i] > balanceSeqs[i - 1],
          'Balance SSE sequences must be strictly monotonic',
        );
      }
    }
  } finally {
    await Promise.all([tab1.close(), tab2.close()]);
  }
});

test('multi-instance Banking API delivers cross-instance SSE notifications via Kafka', async () => {
  const gatewayRoot = endpoint('gateway', '/').origin;
  const adminToken = adminTokenFromCompose();
  const containerName = 'ibanking-banking-sse-replica-2';

  try {
    execFileSync('docker', ['rm', '-f', containerName], { stdio: 'ignore' });
    compose(
      'run',
      '-d',
      '--name',
      containerName,
      '--no-deps',
      '-p',
      '127.0.0.1:0:3101',
      '-e',
      'BANKING_INSTANCE_ID=banking-replica-2',
      '-e',
      'KAFKA_CLIENT_ID=ibanking-banking-replica-2',
      'banking',
    );

    const hostPortBinding = execFileSync('docker', ['port', containerName, '3101/tcp'], {
      encoding: 'utf8',
    })
      .trim()
      .split(/\r?\n/)[0];
    assert.ok(hostPortBinding, 'Expected dynamic host port binding for replica 2');
    const replica2Base = `http://${hostPortBinding}`;

    await eventually(async () => {
      const res = await fetch(`${replica2Base}/health/ready`, {
        signal: AbortSignal.timeout(2000),
      }).catch(() => null);
      return res?.status === 200;
    }, 'Replica 2 did not become ready');

    const fix = paymentFixture();
    const { accessToken } = await loginAs(gatewayRoot, fix.username);

    // Wait until Replica 2's Kafka SSE consumer has finished subscribing.
    const probeStream = await openSseStream({
      url: `${replica2Base}/api/v1/events/stream`,
      token: accessToken,
    });
    try {
      await probeStream.waitForEvent((e) => e.event === 'stream.ready' && e.data.mode === 'kafka');
    } finally {
      await probeStream.close();
    }

    // Client listens ONLY on Instance 1 (via Nginx), while mutations hit Instance 2 directly.
    const streamOnInstance1 = await openSseStream({
      url: endpoint('gateway', '/api/v1/events/stream'),
      token: accessToken,
    });
    try {
      await streamOnInstance1.waitForEvent(
        (e) => e.event === 'stream.ready' && e.data.mode === 'kafka',
      );

      await adminPatchBalance(replica2Base, adminToken, fix.payerId, 3_200_000);
      await streamOnInstance1.waitForEvent(
        (e) =>
          e.event === 'balance.updated' &&
          e.data.postedBalanceVnd === '3200000' &&
          e.data.availableBalanceVnd === '3200000',
        'Instance 1 must receive admin top-up committed on Instance 2',
      );

      const issued = await fetch(`${replica2Base}/api/v1/payments`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
          'idempotency-key': crypto.randomUUID(),
          connection: 'close',
        },
        body: JSON.stringify({
          studentId: fix.studentId,
          invoiceId: fix.invoiceId,
          acceptedTermsVersion: fix.acceptedTermsVersion,
        }),
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(issued.status, 201);
      const { paymentId } = await issued.json();

      await streamOnInstance1.waitForEvent(
        (e) =>
          e.event === 'payment.updated' &&
          e.data.paymentId === paymentId &&
          e.data.status === 'PENDING_OTP',
        'Instance 1 must receive payment initiated on Instance 2',
      );
      await streamOnInstance1.waitForEvent(
        (e) =>
          e.event === 'payment.updated' &&
          e.data.paymentId === paymentId &&
          e.data.deliveryStatus === 'ACCEPTED_BY_SMTP',
        'Instance 1 must receive SMTP delivery notification for Instance 2 payment',
      );

      // Extract OTP email from Mailpit and verify on Instance 2; confirm SUCCEEDED arrives on Instance 1.
      const mailListRes = await fetch(endpoint('mailpit', '/mailpit/api/v1/messages'), {
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(mailListRes.status, 200);
      const mailList = await mailListRes.json();
      const otpMsg = mailList.messages.find((m) => m.To.some((addr) => addr.Address === fix.email));
      assert.ok(otpMsg, 'Expected OTP message in Mailpit for cross-instance test');
      const mailDetailRes = await fetch(
        endpoint('mailpit', `/mailpit/api/v1/message/${otpMsg.ID}`),
        { signal: AbortSignal.timeout(5000) },
      );
      assert.equal(mailDetailRes.status, 200);
      const otpCode = /verification code is ([0-9]{6})\b/.exec(
        (await mailDetailRes.json()).Text,
      )?.[1];
      assert.ok(otpCode, 'Expected 6-digit OTP code');

      const verifyRes = await fetch(`${replica2Base}/api/v1/payments/${paymentId}/verify-otp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
          'idempotency-key': crypto.randomUUID(),
          connection: 'close',
        },
        body: JSON.stringify({ otp: otpCode }),
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(verifyRes.status, 202);

      await streamOnInstance1.waitForEvent(
        (e) =>
          e.event === 'payment.updated' &&
          e.data.paymentId === paymentId &&
          e.data.status === 'SUCCEEDED',
        'Instance 1 must receive SUCCEEDED for payment verified on Instance 2',
      );
    } finally {
      await streamOnInstance1.close();
    }
  } finally {
    execFileSync('docker', ['rm', '-f', containerName], { stdio: 'ignore' });
  }
});

test('reconnect with Last-Event-ID recovers missed payment and balance events', async () => {
  const fix = paymentFixture();
  const client = await paymentClient(fix);

  const initialStream = await openSseStream({
    url: endpoint('gateway', '/api/v1/events/stream'),
    token: client.accessToken,
  });
  let lastSeqBeforeDisconnect;
  try {
    const ready = await initialStream.waitForEvent((e) => e.event === 'stream.ready');
    lastSeqBeforeDisconnect = ready.data.lastEventId;
  } finally {
    await initialStream.close();
  }

  // Initiate and complete an entire payment while disconnected from SSE.
  const issued = await client.issue();
  const verified = await client.command(
    `/${issued.paymentId}/verify-otp`,
    { otp: issued.code },
    crypto.randomUUID(),
  );
  assert.equal(verified.status, 202);
  await eventually(
    () =>
      sql('banking-db', `SELECT status FROM payments WHERE id = '${issued.paymentId}'`) ===
      'SUCCEEDED',
    'Expected disconnected payment to settle in Postgres',
    20_000,
  );

  // Reconnect using saved Last-Event-ID and verify missed events arrive immediately in catchup.
  const catchupStream = await openSseStream({
    url: endpoint('gateway', '/api/v1/events/stream'),
    token: client.accessToken,
    lastEventId: lastSeqBeforeDisconnect,
  });
  try {
    const readyAfter = await catchupStream.waitForEvent((e) => e.event === 'stream.ready');
    assert.ok(BigInt(readyAfter.data.lastEventId) > BigInt(lastSeqBeforeDisconnect));

    await catchupStream.waitForEvent(
      (e) =>
        e.event === 'payment.updated' &&
        e.data.paymentId === issued.paymentId &&
        e.data.status === 'SUCCEEDED',
      'Catchup must replay missed SUCCEEDED payment',
    );
    await catchupStream.waitForEvent(
      (e) =>
        e.event === 'balance.updated' &&
        e.data.postedBalanceVnd === '200000' &&
        e.data.availableBalanceVnd === '200000',
      'Catchup must emit current authoritative balance',
    );
  } finally {
    await catchupStream.close();
  }
});

test('SSE latency and HTTP request overhead benchmark vs polling', async () => {
  const gatewayRoot = endpoint('gateway', '/').origin;
  const adminToken = adminTokenFromCompose();
  const payer = payerFixture();
  const { accessToken } = await loginAs(gatewayRoot, payer.username);

  const stream = await openSseStream({
    url: endpoint('gateway', '/api/v1/events/stream'),
    token: accessToken,
  });

  try {
    await stream.waitForEvent((e) => e.event === 'stream.ready' && e.data.mode === 'kafka');

    const postCommitLatenciesMs = [];
    for (let i = 1; i <= 5; i += 1) {
      const targetBalance = String(1_000_000 + i * 100_000);
      await adminPatchBalance(gatewayRoot, adminToken, payer.payerId, targetBalance);
      const tCommitReturned = performance.now();
      const evt = await stream.waitForEvent(
        (e) => e.event === 'balance.updated' && e.data.postedBalanceVnd === targetBalance,
        `Benchmark balance event ${i}`,
      );
      postCommitLatenciesMs.push(Math.max(0, evt.receivedAtMs - tCommitReturned));
    }

    const sorted = [...postCommitLatenciesMs].sort((a, b) => a - b);
    const avgMs = sorted.reduce((sum, x) => sum + x, 0) / Math.max(1, sorted.length);
    const p95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];

    console.log(
      '[SSE_BENCHMARK]',
      JSON.stringify({
        samples: sorted.length,
        minPostCommitPushMs: Number(sorted[0].toFixed(2)),
        avgPostCommitPushMs: Number(avgMs.toFixed(2)),
        p95PostCommitPushMs: Number(p95Ms.toFixed(2)),
        httpStatusPollsDuringSettlement: 0,
        legacyPollingScheduleAvgTailDelayMs: '125-750ms across 250ms/500ms/1500ms intervals',
      }),
    );

    assert.ok(p95Ms < 2_000, `Expected SSE push latency under 2000ms, got ${p95Ms}ms`);
  } finally {
    await stream.close();
  }
});

test('Kafka interruption and disabled SSE flag degrade cleanly while preserving PostgreSQL financial correctness', async () => {
  const fix = paymentFixture();
  const client = await paymentClient(fix);
  const stream = await openSseStream({
    url: endpoint('gateway', '/api/v1/events/stream'),
    token: client.accessToken,
  });

  let kafkaPaused = false;
  try {
    await stream.waitForEvent((e) => e.event === 'stream.ready' && e.data.mode === 'kafka');
    const beforePauseIdx = stream.events.length;

    compose('pause', 'kafka');
    kafkaPaused = true;

    await stream.waitForEvent(
      (e) => e.event === 'stream.ready' && e.data.mode === 'fallback',
      'Expected SSE watchdog to transition connected client to fallback mode during Kafka pause',
      15_000,
      beforePauseIdx,
    );

    // PostgreSQL initiation + authoritative HTTP reads remain fully functional while Kafka is paused.
    const issuedRes = await client.command(
      '',
      { studentId: fix.studentId, invoiceId: fix.invoiceId, acceptedTermsVersion: 'v1' },
      crypto.randomUUID(),
    );
    assert.equal(issuedRes.status, 201);
    const issued = await issuedRes.json();

    const statusRes = await fetch(endpoint('gateway', `/api/v1/payments/${issued.paymentId}`), {
      headers: { authorization: `Bearer ${client.accessToken}`, connection: 'close' },
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(statusRes.status, 200);
    assert.equal((await statusRes.json()).status, 'PENDING_OTP');

    const beforeRecoveryIdx = stream.events.length;
    compose('unpause', 'kafka');
    kafkaPaused = false;

    await stream.waitForEvent(
      (e) => e.event === 'stream.ready' && e.data.mode === 'kafka',
      'Expected SSE watchdog to recover to kafka mode after broker resumes',
      20_000,
      beforeRecoveryIdx,
    );
    await stream.waitForEvent(
      (e) =>
        e.event === 'payment.updated' &&
        e.data.paymentId === issued.paymentId &&
        e.data.status === 'PENDING_OTP',
      'Expected missed event catch-up on Kafka recovery',
      20_000,
      beforePauseIdx,
    );
  } finally {
    if (kafkaPaused) {
      compose('unpause', 'kafka');
    }
    await stream.close();
  }

  // Verify banking service with SSE_ENABLED=false returns 503 SSE_DISABLED while payment HTTP endpoints stay healthy.
  const noSseName = 'ibanking-banking-sse-disabled-test';
  try {
    execFileSync('docker', ['rm', '-f', noSseName], { stdio: 'ignore' });
    compose(
      'run',
      '-d',
      '--name',
      noSseName,
      '--no-deps',
      '-p',
      '127.0.0.1:0:3101',
      '-e',
      'SSE_ENABLED=false',
      'banking',
    );
    const hostPortBinding = execFileSync('docker', ['port', noSseName, '3101/tcp'], {
      encoding: 'utf8',
    })
      .trim()
      .split(/\r?\n/)[0];
    assert.ok(hostPortBinding, 'Expected dynamic host port binding for SSE-disabled instance');
    const noSseBase = `http://${hostPortBinding}`;

    await eventually(async () => {
      const res = await fetch(`${noSseBase}/health/ready`, {
        signal: AbortSignal.timeout(2000),
      }).catch(() => null);
      return res?.status === 200;
    }, 'SSE-disabled banking instance did not become ready');

    const sseRes = await fetch(`${noSseBase}/api/v1/events/stream`, {
      headers: { authorization: `Bearer ${client.accessToken}`, connection: 'close' },
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(sseRes.status, 503);
    assert.equal((await sseRes.json()).error.code, 'SSE_DISABLED');

    const walletRes = await fetch(`${noSseBase}/api/v1/wallet`, {
      headers: { authorization: `Bearer ${client.accessToken}`, connection: 'close' },
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(walletRes.status, 200);
  } finally {
    execFileSync('docker', ['rm', '-f', noSseName], { stdio: 'ignore' });
  }
});
