import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../dist/packages/runtime/config.js';

const university = {
  PORT: '3102',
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
