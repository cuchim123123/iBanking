// Executed inside a service container against that service's own PostgreSQL database.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { loadConfig } from './dist/packages/runtime/config.js';
import { Postgres } from './dist/packages/runtime/postgres.js';
import { WorkRunner } from './dist/packages/runtime/work-runner.js';

const [role, operation, ...paymentIds] = process.argv.slice(2);
const config = loadConfig(role);
const db = new Postgres(config);

async function extraWorker() {
  let handle;
  let pending;
  const banking = role === 'banking';
  if (banking) {
    const base = './dist/apps/banking/src/';
    const [
      { PostgresPaymentSettlementUnitOfWork },
      { UniversitySettlementClient },
      { UniversityTuitionClient },
      { RevalidatePaymentCommand },
      { RevalidatePaymentHandler },
    ] = await Promise.all([
      import(
        base +
          'payments/infrastructure/persistence/transactions/postgres-payment-settlement.unit-of-work.js'
      ),
      import(base + 'payments/infrastructure/clients/university-settlement.client.js'),
      import(base + 'tuition-lookup/infrastructure/clients/university-tuition.client.js'),
      import(
        base + 'payments/application/commands/revalidate-payment/revalidate-payment.command.js'
      ),
      import(
        base + 'payments/application/commands/revalidate-payment/revalidate-payment.handler.js'
      ),
    ]);
    const handler = new RevalidatePaymentHandler(
      new PostgresPaymentSettlementUnitOfWork(db, config),
      new UniversitySettlementClient(config, new UniversityTuitionClient(config)),
    );
    handle = (item) => handler.execute(new RevalidatePaymentCommand(item.payment_id));
    pending =
      "SELECT count(*)::int FROM payments WHERE id = ANY($1::uuid[]) AND status = 'PROCESSING'";
  } else {
    const base = './dist/apps/university-tuition/src/tuition/';
    const [
      { PostgresConfirmationUnitOfWork },
      { DecideConfirmationCommand },
      { DecideConfirmationHandler },
    ] = await Promise.all([
      import(
        base + 'infrastructure/persistence/transactions/postgres-confirmation.unit-of-work.js'
      ),
      import(base + 'application/commands/decide-confirmation/decide-confirmation.command.js'),
      import(base + 'application/commands/decide-confirmation/decide-confirmation.handler.js'),
    ]);
    const handler = new DecideConfirmationHandler(
      new PostgresConfirmationUnitOfWork(db, config),
      config.PARTNER_BANK_ID,
    );
    handle = (item) => handler.execute(new DecideConfirmationCommand(item.payment_id));
    pending =
      "SELECT count(*)::int FROM confirmation_operations WHERE payment_id = ANY($1::uuid[]) AND outcome = 'QUEUED'";
  }
  const runner = new WorkRunner(db, config, banking ? 'outbox' : 'work', [operation], handle);
  runner.onApplicationBootstrap();
  try {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const table = banking ? 'outbox' : 'work';
      const [{ count: workCount }] = await db.read(
        'SELECT count(*)::int FROM ' +
          table +
          ' WHERE payment_id = ANY($1::uuid[]) AND operation = $2',
        [paymentIds, operation],
      );
      const [{ count }] = await db.read(pending, [paymentIds]);
      if (workCount === paymentIds.length && count === 0) return;
      await wait(100);
    }
    assert.fail('Extra worker timed out waiting for fixtures');
  } finally {
    await runner.beforeApplicationShutdown();
  }
}

async function leaseFence() {
  const [paymentId] = paymentIds;
  const workId = randomUUID();
  await db.read(
    "INSERT INTO outbox (id, payment_id, operation, status) VALUES ($1, $2, $3, 'PENDING')",
    [workId, paymentId, operation],
  );
  const oldClaim = Promise.withResolvers();
  const newClaim = Promise.withResolvers();
  const finishOld = Promise.withResolvers();
  const finishNew = Promise.withResolvers();
  const oldRunner = new WorkRunner(db, config, 'outbox', [operation], async () => {
    oldClaim.resolve();
    return finishOld.promise;
  });
  const newRunner = new WorkRunner(db, config, 'outbox', [operation], async () => {
    newClaim.resolve();
    return finishNew.promise;
  });
  const read = async () =>
    (await db.read('SELECT status, claim_token FROM outbox WHERE id = $1', [workId]))[0];
  // Invoke one real polling cycle per worker so ordering depends on committed rows and explicit barriers.
  const oldTick = oldRunner.processNext();
  let newTick;
  try {
    await Promise.race([
      oldClaim.promise,
      oldTick.then(() => assert.fail('Old worker did not claim')),
    ]);
    const oldToken = (await read()).claim_token;
    assert.ok(oldToken);
    await db.read(
      "UPDATE outbox SET lease_until = clock_timestamp() - interval '1 second' WHERE id = $1",
      [workId],
    );
    newTick = newRunner.processNext();
    await Promise.race([
      newClaim.promise,
      newTick.then(() => assert.fail('Replacement worker did not claim')),
    ]);
    const newToken = (await read()).claim_token;
    assert.notEqual(newToken, oldToken);
    finishOld.resolve('done');
    await oldTick;
    assert.deepEqual(await read(), { status: 'PENDING', claim_token: newToken });
    finishNew.resolve('done');
    await newTick;
    assert.deepEqual(await read(), { status: 'DONE', claim_token: null });
  } finally {
    finishOld.resolve('done');
    finishNew.resolve('done');
    await Promise.allSettled([oldTick, newTick]);
  }
}

async function deadlockRetry() {
  const [paymentId, firstAccount, secondAccount] = paymentIds;
  const workId = randomUUID();
  await db.read(
    "INSERT INTO outbox (id, payment_id, operation, status) VALUES ($1, $2, $3, 'PENDING')",
    [workId, paymentId, operation],
  );
  const firstLocked = Promise.withResolvers();
  const secondLocked = Promise.withResolvers();
  const lock = (client, id) =>
    client.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [id]);
  const other = db.transaction(async (client) => {
    await client.query("SET LOCAL deadlock_timeout = '5s'");
    await lock(client, secondAccount);
    secondLocked.resolve();
    await firstLocked.promise;
    await lock(client, firstAccount);
  });
  const errors = [];
  let attempts = 0;
  const runner = new WorkRunner(db, config, 'outbox', [operation], async () => {
    attempts++;
    try {
      await db.transaction(async (client) => {
        await client.query("SET LOCAL deadlock_timeout = '100ms'");
        await lock(client, firstAccount);
        firstLocked.resolve();
        await secondLocked.promise;
        await lock(client, secondAccount);
      });
    } catch (error) {
      errors.push(error.code);
      throw error;
    }
    return 'done';
  });
  const read = async () =>
    (await db.read('SELECT status, attempts FROM outbox WHERE id = $1', [workId]))[0];
  await Promise.all([runner.processNext(), other]);
  assert.deepEqual(errors, ['40P01']);
  assert.deepEqual(await read(), { status: 'PENDING', attempts: 1 });
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    await runner.processNext();
    if ((await read()).status === 'DONE') break;
    await wait(50);
  }
  assert.equal(attempts, 2);
  assert.deepEqual(await read(), { status: 'DONE', attempts: 0 });
}

const run = operation.startsWith('TEST_LEASE_')
  ? leaseFence
  : operation.startsWith('TEST_DEADLOCK_')
    ? deadlockRetry
    : extraWorker;
run()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.onApplicationShutdown());
