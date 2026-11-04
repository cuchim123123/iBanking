import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../dist/packages/runtime/config.js';

const university = {
  PORT: '3102',
  PARTNER_BANK_ID: 'test',
  UNIVERSITY_CALLBACK_TOKEN: 'test_callback_token_long_enough_for_tests',
  WORK_POLL_MS: '100',
  WORK_LEASE_MS: '30000',
  WORK_ATTEMPT_LIMIT: '20',
  WORK_INQUIRY_MS: '300',
  BANKING_BASE_URL: 'http://localhost:3101',
  PARTNER_HTTP_TIMEOUT_MS: '2000',
  UNIVERSITY_MAX_WINDOW_SECONDS: '930',
  BANK_PARTNER_TOKEN: 'test_partner_token_long_enough_for_tests',
  DATABASE_URL: 'postgresql://test:test@localhost/university',
  DATABASE_TIMEOUT_MS: '1000',
};

test('University config does not require Banking integration settings', () => {
  assert.equal(loadConfig('university', university).PORT, 3102);
});

test('Banking config rejects a missing University endpoint', () => {
  assert.throws(() => loadConfig('banking', university), /UNIVERSITY_BASE_URL/);
});

test('invalid database URLs are reported without credentials', () => {
  assert.throws(
    () => loadConfig('university', { ...university, DATABASE_URL: 'https://hidden:secret@example.test' }),
    { message: 'Invalid university configuration fields: DATABASE_URL' },
  );
});
