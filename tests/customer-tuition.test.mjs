import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LoginCommand } from '../dist/apps/banking/src/customers/application/commands/login/login.command.js';
import { LoginHandler } from '../dist/apps/banking/src/customers/application/commands/login/login.handler.js';
import { TuitionQueryHandler } from '../dist/apps/banking/src/tuition-lookup/application/queries/tuition-query.handler.js';

test('unknown usernames still invoke the password verifier and never issue a token', async () => {
  let verified = false;
  const handler = new LoginHandler({ findCredentials: async () => null }, {
    async verifyPassword(password, hash) {
      assert.equal(password, 'demo-password');
      assert.equal(hash, undefined);
      verified = true;
      return false;
    },
    issueAccessToken: () => assert.fail('No token may be issued'),
  });
  assert.equal(await handler.execute(new LoginCommand({ username: 'unknown', password: 'demo-password' })), null);
  assert.ok(verified);
});

test('tuition query preserves canonical amount and paid status', async () => {
  const handler = new TuitionQueryHandler({
    async lookup(studentId) {
      return {
        kind: 'found',
        obligation: { studentId, fullName: 'Student', obligationId: 'invoice', amountVnd: '9007199254740993', status: 'PAID' },
      };
    },
  });
  assert.deepEqual(await handler.execute('MSSV'), {
    kind: 'found',
    tuition: {
      student: { studentId: 'MSSV', fullName: 'Student' },
      invoice: { invoiceId: 'invoice', amountVnd: '9007199254740993', status: 'PAID' },
    },
  });
});
