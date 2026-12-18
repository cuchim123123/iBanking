import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { before, test } from 'node:test';

const adminBase = 'http://127.0.0.1:3103';
const tuitionBase = 'http://127.0.0.1:3102';
const adminToken = process.env.ADMIN_API_TOKEN ?? 'dev_admin_api_token_for_local_compose_only';
const partnerToken = process.env.BANK_PARTNER_TOKEN ?? 'dev_partner_token_for_local_compose_only';
const fixtures = process.env.TEST_UNIVERSITY_FIXTURE_ADMIN === '1';

function compose(...args) {
  return execFileSync('docker', ['compose', '-f', 'compose.microservices.yaml', ...args], {
    encoding: 'utf8',
    timeout: 30_000,
  }).trim();
}

function query(owner, sql) {
  return compose(
    'exec',
    '-T',
    `${owner}-db`,
    'psql',
    '-XAt',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    `${owner}_user`,
    '-d',
    `${owner}_db`,
    '-c',
    sql,
  );
}

async function request(path, { method = 'GET', body, token = adminToken, base = adminBase } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  return { status: response.status, body: await response.json() };
}

function expectStatus(response, status, code) {
  assert.equal(response.status, status, JSON.stringify(response.body));
  if (code) assert.equal(response.body.code, code);
  return response.body;
}

function id() {
  return 'P6' + randomBytes(5).toString('hex').toUpperCase();
}

function studentInput(mssv) {
  return { mssv, fullName: 'Pass Six Student', faculty: 'Engineering', enrollmentStatus: 'ACTIVE' };
}

async function enroll(mssv) {
  return expectStatus(
    await request('/student-admin/students', { method: 'POST', body: studentInput(mssv) }),
    201,
  );
}

function tuitionPath(mssv) {
  return `/tuition-admin/students/${mssv}/obligation`;
}

function fee(mssv, amountVnd, expected) {
  return request(tuitionPath(mssv), { method: 'PUT', body: { amountVnd, expected } });
}

function target({ obligationId, version }) {
  return { obligationId, version };
}

function snapshot(mssv) {
  return query(
    'tuition',
    `SELECT student_version || ':' || full_name FROM student_snapshots WHERE mssv = '${mssv}'`,
  );
}

before(async () => {
  const project = process.env.COMPOSE_PROJECT_NAME ?? '';
  assert.match(
    project,
    /^ibanking-pass\d+-[a-z0-9-]+$/,
    'Use a disposable Pass verification project',
  );
  const title = await fetch(adminBase, { signal: AbortSignal.timeout(5000) });
  assert.equal(title.status, 200);
});

test('Tuition admin fences concurrent creation, edits, cross-student targets and fixture operations', async () => {
  const mssv = id();
  const otherMssv = id();
  await Promise.all([enroll(mssv), enroll(otherMssv)]);

  expectStatus(await fee(mssv, '800000', undefined), 400);
  const creates = await Promise.all([fee(mssv, '800000', null), fee(mssv, '900000', null)]);
  assert.deepEqual(creates.map((response) => response.status).sort(), [200, 409]);
  const initial = creates.find((response) => response.status === 200).body.obligation;
  const edits = await Promise.all([
    fee(mssv, '1000000', target(initial)),
    fee(mssv, '1100000', target(initial)),
  ]);
  assert.deepEqual(edits.map((response) => response.status).sort(), [200, 409]);
  const winner = edits.find((response) => response.status === 200).body.obligation;
  assert.equal(winner.version, '2');
  expectStatus(await fee(otherMssv, '1200000', target(winner)), 409, 'OBLIGATION_CHANGED');

  const mark = (expected) =>
    request(tuitionPath(mssv) + '/mark-paid', { method: 'POST', body: expected });
  const erase = (expected) =>
    request(tuitionPath(mssv) + '?' + new URLSearchParams(expected), { method: 'DELETE' });
  if (fixtures) {
    expectStatus(await mark(target(initial)), 409, 'OBLIGATION_CHANGED');
    expectStatus(await erase(target(initial)), 409, 'OBLIGATION_CHANGED');
    assert.equal(expectStatus(await mark(target(winner)), 200).obligation.status, 'PAID');
    assert.equal(expectStatus(await mark(target(winner)), 200).obligation.status, 'PAID');
    const replacement = expectStatus(await fee(mssv, '1200000', null), 200).obligation;
    assert.notEqual(replacement.obligationId, winner.obligationId);
    expectStatus(await fee(mssv, '1300000', target(winner)), 409, 'OBLIGATION_CHANGED');
    expectStatus(await erase(target(winner)), 409, 'OBLIGATION_CHANGED');
    expectStatus(await erase(target(replacement)), 200);
  } else {
    expectStatus(await mark(target(winner)), 403, 'FIXTURE_ONLY');
    expectStatus(await erase(target(winner)), 403, 'FIXTURE_ONLY');
    expectStatus(
      await request('/student-admin/students/' + mssv, { method: 'DELETE' }),
      403,
      'FIXTURE_ONLY',
    );
    assert.throws(
      () =>
        query(
          'tuition',
          `UPDATE obligations SET status = 'PAID' WHERE id = '${winner.obligationId}'`,
        ),
      /disposable fixture database/,
    );
  }

  assert.equal(
    query(
      'tuition',
      `SELECT count(*) || ':' || max(version) || ':' || max(status) || ':' || max(amount_vnd)
      FROM obligations WHERE mssv = '${mssv}'`,
    ),
    `1:2:${fixtures ? 'PAID' : 'OPEN'}:${winner.amountVnd}`,
  );
  assert.equal(
    query(
      'tuition',
      `SELECT count(*) FROM settlements WHERE obligation_id = '${winner.obligationId}'`,
    ),
    '0',
  );
  assert.equal(
    query('tuition', `SELECT count(*) FROM obligations WHERE mssv = '${otherMssv}'`),
    '0',
  );
});

test('Student import across independent PostgreSQL databases retains identity and fences stale pushes', async () => {
  const mssv = id();
  const created = await enroll(mssv);
  assert.equal(snapshot(mssv), '1:Pass Six Student');
  const report = expectStatus(
    await request('/student-admin/students/import', {
      method: 'POST',
      body: { students: [studentInput(mssv), { ...studentInput(mssv), fullName: 'Revised Name' }] },
    }),
    200,
  );
  assert.deepEqual([report.createdCount, report.updatedCount, report.unchangedCount], [0, 1, 1]);
  assert.deepEqual(
    report.items.map((item) => [item.mssv, item.studentVersion]),
    [
      [mssv, 2],
      [mssv, 2],
    ],
  );
  const replay = expectStatus(
    await request('/internal/v1/student-snapshots/sync', {
      method: 'POST',
      body: { students: [created] },
      token: partnerToken,
      base: tuitionBase,
    }),
    200,
  );
  assert.deepEqual(replay, { received: 1, applied: 0, staleSkipped: 1 });
  assert.equal(snapshot(mssv), '2:Revised Name');
  assert.equal(
    query(
      'student',
      `SELECT student_version || ':' || full_name FROM students WHERE mssv = '${mssv}'`,
    ),
    '2:Revised Name',
  );
});

test('Real paginated reconciliation repairs at least 507 missed pushes, including equal timestamps', async () => {
  const prefix = id();
  query(
    'student',
    `INSERT INTO students (mssv, full_name, faculty, enrollment_status, updated_at)
    SELECT '${prefix}' || lpad(n::text, 4, '0'), 'Pass Six Directory', 'Engineering', 'ACTIVE', statement_timestamp()
    FROM generate_series(1, 507) AS n`,
  );
  const legacy = expectStatus(await request('/student-admin/students'), 200);
  assert.deepEqual(Object.keys(legacy), ['items']);
  assert.equal(legacy.items.length, 500);
  expectStatus(await request('/student-admin/students?limit=501'), 400);
  const first = expectStatus(await request('/student-admin/students?limit=500'), 200);
  assert.equal(first.items.length, 500);
  assert.equal(first.nextCursor, first.items.at(-1).mssv);
  const second = expectStatus(
    await request(
      '/student-admin/students?' +
        new URLSearchParams({
          limit: '500',
          afterMssv: first.nextCursor,
        }),
    ),
    200,
  );
  assert.ok(second.items.length > 0);
  assert.ok(second.items.every(({ mssv }) => mssv > first.nextCursor));

  const run = () => request('/tuition-admin/student-snapshots/reconcile', { method: 'POST' });
  const synced = expectStatus(await run(), 200);
  assert.ok(synced.fetched >= 507);
  assert.equal(
    query('tuition', `SELECT count(*) FROM student_snapshots WHERE mssv LIKE '${prefix}%'`),
    '507',
  );
  assert.equal(snapshot(prefix + '0507'), '1:Pass Six Directory');
  const replay = expectStatus(await run(), 200);
  assert.equal(replay.applied, 0);
  assert.equal(replay.staleSkipped, replay.fetched);
});

test('Chromium University console creates a student and saves an explicitly versioned tuition edit', async () => {
  const { chromium } = createRequire(import.meta.url)('playwright-core');
  const browser = await chromium.launch({
    headless: true,
    channel: process.env.E2E_CHROMIUM_CHANNEL ?? 'chrome',
  });
  try {
    const mssv = id();
    const page = await browser.newPage();
    await page.goto(adminBase);
    await page.getByLabel('Admin API token').fill(adminToken);
    await page.getByRole('button', { name: 'Unlock Console' }).click();
    const students = page.getByRole('region', { name: 'University students' });
    const registration = students.locator('form').filter({
      has: page.getByRole('heading', { name: 'Register student' }),
    });
    await registration.getByLabel('Student ID (MSSV)', { exact: true }).fill(mssv);
    await registration.getByLabel('Student full name').fill('Browser Student');
    await registration.getByLabel('Initial open tuition (VND, optional)').fill('800000');
    await registration.getByRole('button', { name: 'Create student' }).click();
    await page.getByText(`Registered student ${mssv}`, { exact: false }).waitFor();
    await students.getByLabel('Select student').selectOption(mssv);
    const card = students.getByRole('article', { name: 'Student ' + mssv });
    await card.getByLabel('Tuition amount (VND)').fill('900000');
    await card.getByRole('button', { name: 'Set open tuition' }).click();
    await page.getByText(`Updated open tuition for ${mssv}`, { exact: false }).waitFor();
    assert.equal(snapshot(mssv), '1:Browser Student');
    assert.equal(
      query(
        'tuition',
        `SELECT amount_vnd || ':' || version || ':' || status FROM obligations WHERE mssv = '${mssv}'`,
      ),
      '900000:2:OPEN',
    );
  } finally {
    await browser.close();
  }
});
