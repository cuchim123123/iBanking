import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { endpoint, eventually, sql } from './support/compose.mjs';

function resolveBrowserExecutable() {
  const candidates = [
    process.env.CHROME_EXECUTABLE_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(
    'No local Chromium/Chrome/Edge executable found. Set CHROME_EXECUTABLE_PATH to run pnpm test:e2e.',
  );
}

async function listMailpitMessages(gatewayMailpitUrl) {
  const response = await fetch(new URL('/mailpit/api/v1/messages', gatewayMailpitUrl), {
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200);
  return (await response.json()).messages;
}

async function readMailpitMessage(gatewayMailpitUrl, id) {
  const response = await fetch(new URL('/mailpit/api/v1/message/' + id, gatewayMailpitUrl), {
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200);
  return response.json();
}

test('full browser UI end-to-end flow through Nginx gateway from login to PAID tuition, ledger, history, and receipt', async () => {
  assert.equal(
    sql('tuition-db', "SELECT status FROM obligations WHERE mssv = 'DEMO001'"),
    'OPEN',
    'E2E test requires freshly seeded unpaid DEMO001 obligation',
  );

  const gatewayRoot = endpoint('gateway', '/');
  const executablePath = resolveBrowserExecutable();
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  const pageErrors = [];
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(error.message));

  try {
    await page.goto(gatewayRoot.href, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: 'Sign in' }).waitFor();

    // 1. Invalid credentials show error alert and stay on sign-in form
    await page.getByLabel('Username').fill('demo');
    await page.getByLabel('Password').fill('incorrect-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('alert').getByText('Invalid username or password').waitFor();

    // 2. Valid credentials sign in and render account profile + initial wallet balance
    await page.getByLabel('Password').fill('local-tuition-demo');
    await page.getByRole('button', { name: 'Sign in' }).click();

    const accountSection = page.locator('section[aria-label="Account"]');
    await accountSection.getByRole('heading', { name: 'Demo Payer' }).waitFor();
    await accountSection.getByText('payer@example.test · 0000000000').waitFor();
    await page
      .locator('section[aria-label="Account"][data-stream-mode="live"]')
      .waitFor({ timeout: 10_000 });
    await accountSection.getByRole('button', { name: 'Details' }).click();
    await page
      .getByRole('dialog', { name: 'Account details' })
      .getByText(/Posted balance:.*1\.000\.000/)
      .waitFor();
    await page
      .getByRole('dialog', { name: 'Account details' })
      .getByRole('button', { name: 'Close' })
      .click();
    await accountSection.getByText(/Available balance:.*1\.000\.000/).waitFor();

    // Verify session persistence across page reload without requiring re-login
    await page.reload({ waitUntil: 'domcontentloaded' });
    await accountSection.getByRole('heading', { name: 'Demo Payer' }).waitFor({ timeout: 10_000 });
    await page
      .locator('section[aria-label="Account"][data-stream-mode="live"]')
      .waitFor({ timeout: 10_000 });

    // Open a second browser tab logged into the same customer account to verify cross-tab SSE push.
    const secondTab = await context.newPage();
    secondTab.on('pageerror', (error) => pageErrors.push(error.message));
    await secondTab.goto(gatewayRoot.href, { waitUntil: 'domcontentloaded' });
    const tab2Account = secondTab.locator('section[aria-label="Account"]');
    if (
      await secondTab
        .getByLabel('Username')
        .isVisible({ timeout: 1000 })
        .catch(() => false)
    ) {
      await secondTab.getByLabel('Username').fill('demo');
      await secondTab.getByLabel('Password').fill('local-tuition-demo');
      await secondTab.getByRole('button', { name: 'Sign in' }).click();
    }
    await tab2Account.getByRole('heading', { name: 'Demo Payer' }).waitFor({ timeout: 10_000 });
    await secondTab
      .locator('section[aria-label="Account"][data-stream-mode="live"]')
      .waitFor({ timeout: 10_000 });
    await tab2Account.getByRole('button', { name: 'Details' }).click();
    await secondTab
      .getByRole('dialog', { name: 'Account details' })
      .getByText(/Posted balance:.*1\.000\.000/)
      .waitFor({ timeout: 10_000 });
    await secondTab
      .getByRole('dialog', { name: 'Account details' })
      .getByRole('button', { name: 'Close' })
      .click();
    await tab2Account.getByText(/Available balance:.*1\.000\.000/).waitFor();

    // 3. History initially has no completed payments
    const historySection = page.locator('section[aria-label="Transaction history"]');
    await historySection.getByRole('button', { name: 'View' }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'View transaction history' })
      .click();
    await historySection.getByText('No completed tuition payments.').waitFor();
    await historySection.getByRole('button', { name: '← Back to Dashboard' }).click();

    // 4. Unknown student lookup shows error alert cleanly
    await page.getByLabel('Student ID (MSSV)').fill('MISSING99');
    await page.getByRole('button', { name: 'Look up tuition' }).click();
    await page.getByRole('alert').getByText('Student or tuition obligation not found').waitFor();

    // 5. Lookup seeded DEMO001 displays student, amount, UNPAID status, and authorization panel
    await page.getByLabel('Student ID (MSSV)').fill('DEMO001');
    await page.getByRole('button', { name: 'Look up tuition' }).click();

    const tuitionSection = page.locator('section[aria-label="Tuition result"]');
    await tuitionSection.getByRole('heading', { name: 'Demo Student (DEMO001)' }).waitFor();
    await tuitionSection.getByText(/Tuition:.*800\.000/).waitFor();
    await tuitionSection.getByText('Status: Unpaid').waitFor();

    // 6. Accept terms and initiate OTP challenge through UI while verifying zero status polling
    const statusGetRequests = [];
    page.on('request', (req) => {
      if (
        req.method() === 'GET' &&
        /^\/api\/v1\/payments\/[a-f0-9-]+$/.test(new URL(req.url()).pathname)
      ) {
        statusGetRequests.push(req.url());
      }
    });
    const beforeIds = new Set((await listMailpitMessages(gatewayRoot)).map((m) => m.ID));
    const authSection = page.locator('section[aria-label="Payment authorization"]');
    await authSection.getByRole('checkbox').check();
    await authSection.getByRole('button', { name: 'Email verification code' }).click();
    await authSection.getByLabel('Verification code').waitFor();
    await authSection
      .getByRole('status')
      .getByText('Check your email for the verification code.')
      .waitFor();

    // 7. Read OTP email delivered asynchronously by otp_outbox worker via Gateway -> Mailpit
    const matchingOtpMessages = async () =>
      (await listMailpitMessages(gatewayRoot)).filter(
        (m) =>
          !beforeIds.has(m.ID) &&
          m.To.some((addr) => addr.Address === 'payer@example.test') &&
          m.Subject === 'iBanking tuition payment verification',
      );
    await eventually(
      async () => (await matchingOtpMessages()).length === 1,
      'Expected OTP verification email in Mailpit via Gateway',
      15_000,
    );
    const [otpMessage] = await matchingOtpMessages();
    const otpDetail = await readMailpitMessage(gatewayRoot, otpMessage.ID);
    const otpCode = /verification code is ([0-9]{6})\b/.exec(otpDetail.Text)?.[1];
    assert.ok(otpCode, 'Expected 6-digit verification code in email body');

    // 8. Submitting a wrong OTP surfaces inline validation error while keeping verification active
    const wrongOtp = otpCode === '000000' ? '000001' : '000000';
    await authSection.getByLabel('Verification code').fill(wrongOtp);
    await authSection.getByRole('button', { name: 'Verify code' }).click();
    await authSection.getByRole('alert').getByText('The verification code is incorrect').waitFor();

    // 9. Submitting the real OTP drives asynchronous settlement through to PAID & balance update
    await authSection.getByLabel('Verification code').fill(otpCode);
    await authSection.getByRole('button', { name: 'Verify code' }).click();

    await tuitionSection.getByText('Status: Paid').waitFor({ timeout: 20_000 });
    await tuitionSection.getByRole('status').getByText('Payment succeeded.').waitFor();
    assert.equal(await authSection.count(), 0, 'Payment form must hide once tuition is PAID');

    await accountSection.getByRole('button', { name: 'Details' }).click();
    await page
      .getByRole('dialog', { name: 'Account details' })
      .getByText(/Posted balance:.*200\.000/)
      .waitFor();
    await page
      .getByRole('dialog', { name: 'Account details' })
      .getByRole('button', { name: 'Close' })
      .click();
    await accountSection.getByText(/Available balance:.*200\.000/).waitFor();

    // Verify SSE drove completion without polling loops (only the single immediate post-verify fetch)
    assert.equal(
      statusGetRequests.length,
      1,
      `Expected only 1 explicit GET /api/v1/payments/:id (post-verify) and zero polling; got ${statusGetRequests.length}`,
    );

    // Verify second browser tab synced live via SSE without reload or clicks
    await tab2Account.getByRole('button', { name: 'Details' }).click();
    await secondTab
      .getByRole('dialog', { name: 'Account details' })
      .getByText(/Posted balance:.*200\.000/)
      .waitFor({ timeout: 10_000 });
    await secondTab
      .getByRole('dialog', { name: 'Account details' })
      .getByRole('button', { name: 'Close' })
      .click();
    await tab2Account.getByText(/Available balance:.*200\.000/).waitFor({ timeout: 10_000 });
    await secondTab.close();

    // 10. History row automatically populates after completion
    await historySection.getByRole('button', { name: 'View' }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'View transaction history' })
      .click();
    const historyItem = historySection.locator('li').first();
    await historyItem.waitFor();
    const historyText = await historyItem.textContent();
    assert.ok(historyText);
    assert.match(historyText, /800\.000/);
    const paymentIdMatch = /[a-f0-9-]{36}/.exec(historyText);
    assert.ok(paymentIdMatch, 'Expected payment UUID in transaction history item');
    const paymentId = paymentIdMatch[0];

    // 11. Receipt email arrives in Mailpit with payment ID & amount
    await eventually(
      async () =>
        (await listMailpitMessages(gatewayRoot)).some(
          (m) =>
            !beforeIds.has(m.ID) &&
            m.Subject === 'iBanking tuition payment receipt' &&
            m.Snippet.includes(paymentId),
        ),
      'Expected iBanking tuition payment receipt email in Mailpit',
      15_000,
    );

    // 11b. Refresh history until consolidated MongoDB projection catches up and verify consolidated UI + timeline
    await eventually(
      async () => {
        await historySection.getByRole('button', { name: 'Refresh' }).click();
        return (await historySection.getByText('Consolidated view').count()) >= 1;
      },
      'Expected consolidated MongoDB view badge in browser history UI',
      20_000,
    );
    await historySection.getByText('DEMO001').waitFor();
    await historySection.getByText('Demo Student').waitFor();
    await historySection.getByText('Tuition: PAID').waitFor();
    await historyItem.getByRole('button', { name: 'View timeline' }).click();
    await historyItem
      .getByLabel(`Timeline for payment ${paymentId}`)
      .getByText('Payment completed')
      .waitFor();

    // 12. Sovereign database invariants match UI outcome
    assert.equal(
      sql('banking-db', `SELECT status FROM payments WHERE id = '${paymentId}'`),
      'SUCCEEDED',
    );
    assert.equal(
      sql(
        'banking-db',
        "SELECT a.posted_balance_vnd || ':' || a.reserved_vnd FROM accounts a JOIN customers c ON c.id = a.customer_id WHERE c.username = 'demo'",
      ),
      '200000:0',
    );
    assert.equal(
      sql(
        'banking-db',
        `SELECT count(*) || ':' || sum(e.signed_amount_vnd) FROM journals j JOIN journal_entries e ON e.journal_id = j.id WHERE j.payment_id = '${paymentId}'`,
      ),
      '2:0',
    );
    assert.equal(
      sql('banking-db', `SELECT status FROM otp_challenges WHERE payment_id = '${paymentId}'`),
      'CONSUMED',
    );
    assert.equal(
      sql(
        'banking-db',
        `SELECT status || ':' || (encrypted_otp IS NULL)::text FROM otp_outbox WHERE payment_id = '${paymentId}'`,
      ),
      'DONE:true',
    );
    assert.equal(
      sql('tuition-db', "SELECT status FROM obligations WHERE mssv = 'DEMO001'"),
      'PAID',
    );

    // 13. Sign out restores login screen cleanly
    await accountSection.getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('heading', { name: 'Sign in' }).waitFor();

    // 14. Navigate to Durability Testing UI (/durability.html), unlock, open Procedure modal, and inspect raw database state
    await page.goto(new URL('/durability.html', gatewayRoot).href, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: 'Unlock Durability Testing' }).waitFor();
    await page.getByLabel('ADMIN_API_TOKEN').fill('dev_admin_token_for_local_compose_only');
    await page.getByRole('button', { name: 'Unlock' }).click();
    await page.getByRole('heading', { name: '1. Failure Scenarios' }).waitFor();

    await page.getByRole('button', { name: 'Procedure' }).first().click();
    const modal = page.getByRole('dialog');
    await modal
      .getByText(/Stop container `banking-settlement-worker` in Docker Desktop/i)
      .waitFor();
    await modal.getByRole('button', { name: 'Close' }).click();

    await page.getByRole('textbox', { name: 'Payment ID' }).fill(paymentId);
    await page.getByRole('button', { name: 'Journals & Ledger' }).click();
    await page.getByText('dataset: journals').waitFor();
    await page.getByText('rows: 2').waitFor();

    assert.deepEqual(pageErrors, [], 'Browser console must have zero uncaught page errors');
  } finally {
    await context.close();
    await browser.close();
  }
});
