import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../dist/packages/runtime/config.js';

const tuition = {
  PORT: '3102',
  PARTNER_BANK_ID: 'test',
  TUITION_CALLBACK_TOKEN: 'test_callback_token_long_enough_for_tests',
  WORK_POLL_MS: '100',
  WORK_LEASE_MS: '30000',
  WORK_ATTEMPT_LIMIT: '20',
  WORK_INQUIRY_MS: '300',
  BANKING_BASE_URL: 'http://localhost:3101',
  PARTNER_HTTP_TIMEOUT_MS: '2000',
  TUITION_MAX_WINDOW_SECONDS: '930',
  BANK_PARTNER_TOKEN: 'test_partner_token_long_enough_for_tests',
  STUDENT_BASE_URL: 'http://localhost:3103',
  STUDENT_TIMEOUT_MS: '2000',
  DATABASE_URL: 'postgresql://test:test@localhost/tuition',
  DATABASE_TIMEOUT_MS: '1000',
};

const student = {
  PORT: '3103',
  PARTNER_BANK_ID: 'test',
  BANK_PARTNER_TOKEN: 'test_partner_token_long_enough_for_tests',
  DATABASE_URL: 'postgresql://test:test@localhost/student',
  DATABASE_TIMEOUT_MS: '1000',
};

test('Tuition and Student configs do not require Banking integration settings', () => {
  assert.equal(loadConfig('tuition', tuition).PORT, 3102);
  assert.equal(loadConfig('student', student).PORT, 3103);
});

test('Banking config rejects a missing Tuition endpoint', () => {
  assert.throws(() => loadConfig('banking', tuition), /TUITION_BASE_URL/);
});

test('invalid database URLs are reported without credentials', () => {
  assert.throws(
    () => loadConfig('tuition', { ...tuition, DATABASE_URL: 'https://hidden:secret@example.test' }),
    { message: 'Invalid tuition configuration fields: DATABASE_URL' },
  );
  assert.throws(
    () => loadConfig('student', { ...student, DATABASE_URL: 'https://hidden:secret@example.test' }),
    { message: 'Invalid student configuration fields: DATABASE_URL' },
  );
});
