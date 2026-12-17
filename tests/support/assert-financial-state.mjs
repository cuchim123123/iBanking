import assert from 'node:assert/strict';

const CLOSED_CODE = 'ACCEPTANCE_WINDOW_ELAPSED';
const verifiedEvents = [
  'account.command.capture-funds.v1',
  'account.command.release-funds.v1',
  'banking.email.receipt-requested.v1',
  'banking.payment.captured.v1',
  'banking.payment.failed.v1',
  'banking.payment.hold-placed.v1',
  'banking.payment.university-confirmed.v1',
  'ledger.command.post-journal.v1',
];

function uuidLiteral(value) {
  assert.match(String(value), /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i);
  return `'${value}'`;
}

async function readRow(read, sql) {
  const text = await read(sql);
  assert.ok(text, 'Expected a financial state snapshot from PostgreSQL');
  return JSON.parse(text);
}

/**
 * Use one read-only statement per owning database after traffic has reached the specified phase.
 * The readers accept the same arguments as psql(dbUser, dbName, sql) and tuitionDb(sql).
 */
export async function assertFinancialState(
  { queryBanking, queryUniversity, bankId = 'test-bank' },
  {
    paymentId,
    payerId,
    accountId,
    obligationId,
    studentId,
    obligationVersion = '2026.1',
    initialBalance,
    amountVnd,
  },
  phase,
) {
  assert.ok(['HELD', 'SUCCEEDED', 'CLOSED'].includes(phase), 'Unsupported financial test phase');
  const id = uuidLiteral(paymentId);
  const payer = uuidLiteral(payerId);
  const obligationIdSql = uuidLiteral(obligationId);
  const amount = String(amountVnd);
  const initial = String(initialBalance);
  const held = phase === 'HELD';
  const succeeded = phase === 'SUCCEEDED';
  const closed = phase === 'CLOSED';
  const posted = succeeded ? String(BigInt(initial) - BigInt(amount)) : initial;
  const reserved = held ? amount : '0';
  const reason = closed ? CLOSED_CODE : null;
  const [banking, wallet, ledger, university] = await Promise.all([
    readRow(
      (sql) => queryBanking('payment_user', 'payment_db', sql),
      `SELECT jsonb_build_object(
        'payment', jsonb_build_object('payerId', p.payer_id, 'accountId', p.account_id,
          'obligationId', p.obligation_id, 'studentId', p.student_id, 'version', p.obligation_version,
          'amountVnd', p.amount_vnd::text, 'status', p.status, 'failureCode', p.failure_code,
          'completed', p.completed_at IS NOT NULL, 'fingerprint', p.request_fingerprint,
          'deadline', p.accept_until, 'submission', p.request_envelope, 'evidence', p.outcome_evidence),
        'saga', CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('status', s.status,
          'step', s.current_step, 'commandId', s.active_command_id,
          'hasLease', s.claim_token IS NOT NULL OR s.lease_until IS NOT NULL) END,
        'guards', COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'paymentId', g.payment_id, 'obligationId', g.obligation_id))
          FROM obligation_guards g WHERE g.payment_id = p.id OR g.obligation_id = p.obligation_id), '[]'),
        'events', COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'type', o.event_type, 'payload', o.payload->'payload', 'commandId', o.payload->>'commandId',
          'partitionKey', o.partition_key, 'correlationId', o.correlation_id) ORDER BY o.event_type)
          FROM payment_outbox_events o WHERE o.aggregate_id = p.id
            AND o.event_type IN (${verifiedEvents.map((event) => `'${event}'`).join(', ')})), '[]')
      ) FROM payments p LEFT JOIN payment_sagas s ON s.id = p.id WHERE p.id = ${id}`,
    ),
    readRow(
      (sql) => queryBanking('account_user', 'account_db', sql),
      `SELECT jsonb_build_object(
        'account', (SELECT jsonb_build_object('id', a.id, 'posted', a.posted_balance_vnd::text,
          'reserved', a.reserved_vnd::text, 'available', (a.posted_balance_vnd - a.reserved_vnd)::text)
          FROM accounts a WHERE a.customer_id = ${payer}),
        'hold', (SELECT jsonb_build_object('accountId', f.account_id, 'amountVnd', f.amount_vnd::text,
          'status', f.status, 'reason', f.reason, 'resolvedAt', f.resolved_at)
          FROM fund_reservations f WHERE f.id = ${id}),
        'operations', COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'type', o.type, 'accountId', o.account_id, 'amountVnd', o.amount_vnd::text,
          'posted', o.resulting_posted_vnd::text, 'reserved', o.resulting_reserved_vnd::text,
          'recordedAt', o.recorded_at)
          ORDER BY CASE WHEN o.type = 'RESERVE' THEN 0 ELSE 1 END, o.recorded_at, o.id)
          FROM account_operations o WHERE o.payment_id = ${id}), '[]')
      )`,
    ),
    readRow(
      (sql) => queryBanking('ledger_user', 'ledger_db', sql),
      `SELECT jsonb_build_object(
        'clearingAccountId', (SELECT a.id FROM ledger_accounts a WHERE a.code = 'TUITION_POSTING'),
        'journal', (SELECT jsonb_build_object('id', j.id, 'operation', j.operation,
          'postedAt', j.posted_at, 'legs', COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'accountId', e.account_id, 'amountVnd', e.signed_amount_vnd::text)
            ORDER BY e.signed_amount_vnd, e.account_id) FROM journal_entries e WHERE e.journal_id = j.id), '[]'))
          FROM journals j WHERE j.payment_id = ${id})
      )`,
    ),
    readRow(
      queryUniversity,
      `SELECT jsonb_build_object(
        'obligation', (SELECT jsonb_build_object('studentId', o.mssv,
          'amountVnd', o.amount_vnd::text, 'version', o.version, 'status', o.status)
          FROM obligations o WHERE o.id = ${obligationIdSql}),
        'confirmations', COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'bankId', c.bank_id, 'paymentId', c.payment_id, 'fingerprint', c.fingerprint,
          'deadline', c.accept_until, 'submission', c.request_envelope, 'outcome', c.outcome, 'result', c.result))
          FROM confirmation_operations c WHERE c.payment_id = ${id}
            OR c.request_envelope->>'obligationId' = ${obligationIdSql}), '[]'),
        'settlements', COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'id', s.id, 'paymentId', s.payment_id, 'bankId', s.bank_id,
          'obligationId', s.obligation_id, 'acceptedAt', s.accepted_at))
          FROM settlements s WHERE s.obligation_id = ${obligationIdSql} OR s.payment_id = ${id}), '[]')
      )`,
    ),
  ]);

  const { payment, saga, guards, events } = banking;
  const { deadline, submission, fingerprint, evidence, ...paymentIdentity } = payment;
  assert.deepEqual(
    paymentIdentity,
    {
      payerId,
      accountId,
      obligationId,
      studentId,
      version: obligationVersion,
      amountVnd: amount,
      status: held ? 'AWAITING_UNIVERSITY' : succeeded ? 'SUCCEEDED' : 'FAILED',
      failureCode: reason,
      completed: !held,
    },
    'Payment identity and disposition',
  );
  assert.match(fingerprint, /^[a-f0-9]{64}$/, 'Payment must persist its request fingerprint');
  assert.deepEqual(
    submission,
    {
      obligationId,
      expectedVersion: obligationVersion,
      amountVnd: amount,
      currency: 'VND',
      acceptUntil: new Date(deadline).toISOString(),
    },
    'Payment submission bound to the fixture and recorded deadline',
  );
  assert.deepEqual(
    guards,
    closed ? [] : [{ obligationId, paymentId }],
    'Exclusive obligation guard',
  );
  assert.ok(saga, 'Expected a saga owned by the payment');
  assert.equal(saga.commandId, null, 'No participant command should remain active');
  if (held) {
    assert.ok(
      ['RUNNING', 'STALLED'].includes(saga.status),
      'Uncertain settlement retains its saga',
    );
    assert.ok(['DISPATCH_UNIVERSITY', 'AWAIT_UNIVERSITY'].includes(saga.step));
  } else {
    assert.equal(saga.status, succeeded ? 'COMPLETED' : 'FAILED');
    assert.equal(saga.hasLease, false, 'Terminal saga must clear its worker lease');
    if (succeeded) assert.equal(saga.step, 'FINALIZATION');
  }

  const expectedEvents = ['banking.payment.hold-placed.v1'];
  if (succeeded)
    expectedEvents.push(
      'banking.email.receipt-requested.v1',
      'banking.payment.captured.v1',
      'banking.payment.university-confirmed.v1',
    );
  if (closed) expectedEvents.push('banking.payment.failed.v1');
  const businessEvents = events.filter(({ type }) => type.startsWith('banking.'));
  assert.deepEqual(
    businessEvents.map(({ type }) => type),
    expectedEvents.sort(),
    'Exactly the expected financial and receipt outbox events',
  );
  const commands = events.filter(({ type }) => !type.startsWith('banking.'));
  const expectedCommands = succeeded
    ? ['account.command.capture-funds.v1', 'ledger.command.post-journal.v1']
    : closed
      ? ['account.command.release-funds.v1']
      : [];
  assert.deepEqual(
    [...new Set(commands.map(({ type }) => type))],
    expectedCommands,
    'Only the authorized settlement operations are dispatched',
  );
  for (const type of expectedCommands) {
    const [first, ...retries] = commands.filter((command) => command.type === type);
    uuidLiteral(first.commandId);
    for (const retry of retries) {
      assert.equal(retry.commandId, first.commandId, 'Retries preserve the logical command ID');
      assert.deepEqual(retry.payload, first.payload, 'Retries preserve the command payload');
    }
  }
  for (const command of commands) {
    assert.equal(command.correlationId, paymentId);
    assert.equal(command.payload.paymentId, paymentId);
    if (command.type === 'account.command.release-funds.v1') {
      assert.equal(command.partitionKey, accountId);
      assert.equal(command.payload.reason, reason);
    } else {
      assert.equal(command.payload.amountVnd, amount);
      if (command.type === 'ledger.command.post-journal.v1') {
        assert.equal(command.partitionKey, paymentId);
        assert.equal(command.payload.payerAccountId, accountId);
      } else {
        assert.equal(command.partitionKey, accountId);
      }
    }
  }

  assert.deepEqual(
    wallet.account,
    {
      id: accountId,
      posted,
      reserved,
      available: String(BigInt(posted) - BigInt(reserved)),
    },
    'Authoritative payer balance',
  );
  assert.ok(wallet.hold, 'Expected a reservation for the payment');
  const { resolvedAt, ...reservation } = wallet.hold;
  assert.deepEqual(
    reservation,
    {
      accountId,
      amountVnd: amount,
      status: held ? 'ACTIVE' : succeeded ? 'CAPTURED' : 'RELEASED',
      reason,
    },
    'Reservation bound to the payer account and amount',
  );
  assert.equal(resolvedAt !== null, !held, 'Only terminal reservations are resolved');
  const expectedOperations = [
    { type: 'RESERVE', accountId, amountVnd: amount, posted: initial, reserved: amount },
  ];
  if (!held)
    expectedOperations.push({
      type: succeeded ? 'CAPTURE' : 'RELEASE',
      accountId,
      amountVnd: amount,
      posted,
      reserved,
    });
  assert.deepEqual(
    wallet.operations.map(({ type, accountId, amountVnd, posted, reserved }) => ({
      type,
      accountId,
      amountVnd,
      posted,
      reserved,
    })),
    expectedOperations,
    'Exactly one balance transition for each phase, with no duplicate financial effects',
  );
  if (!held) {
    assert.equal(
      wallet.operations[1].recordedAt,
      resolvedAt,
      'Operation records the reservation resolution',
    );
  }

  assert.deepEqual(
    university.obligation,
    {
      studentId,
      amountVnd: amount,
      version: obligationVersion,
      status: succeeded ? 'PAID' : 'OPEN',
    },
    'University still owns the tuition status and amount',
  );
  assert.equal(
    university.confirmations.length,
    held ? 0 : 1,
    'One durable University decision per payment',
  );
  assert.equal(
    university.settlements.length,
    succeeded ? 1 : 0,
    'One University settlement only on success',
  );
  if (held) {
    assert.equal(evidence, null, 'Uncertainty does not manufacture terminal evidence');
  } else {
    const [confirmation] = university.confirmations;
    const { result, deadline: universityDeadline, ...confirmedSubmission } = confirmation;
    assert.deepEqual(
      confirmedSubmission,
      {
        bankId,
        paymentId,
        fingerprint,
        submission,
        outcome: succeeded ? 'ACCEPTED' : 'CLOSED',
      },
      'University decision belongs to the exact Banking submission',
    );
    assert.equal(Date.parse(universityDeadline), Date.parse(deadline));
    assert.deepEqual(evidence, result, 'Banking uses the committed University evidence');
    assert.equal(evidence.bankId, bankId);
    assert.equal(evidence.paymentId, paymentId);
    assert.equal(evidence.requestFingerprint, fingerprint);
    if (succeeded) {
      const { acceptedAt, ...settlement } = university.settlements[0];
      assert.deepEqual(
        settlement,
        {
          id: evidence.settlementId,
          obligationId,
          bankId,
          paymentId,
        },
        'University settlement binds to the exact accepted payment',
      );
      assert.equal(Date.parse(acceptedAt), Date.parse(evidence.recordedAt));
      assert.ok(
        Date.parse(evidence.recordedAt) < Date.parse(deadline),
        'Acceptance precedes the deadline',
      );
    } else {
      assert.equal(evidence.code, reason);
      assert.ok(
        Date.parse(evidence.recordedAt) >= Date.parse(deadline),
        'Closure fences acceptance until the deadline',
      );
    }
  }

  if (succeeded) {
    assert.ok(ledger.journal?.id, 'Expected one persisted capture journal');
    assert.equal(ledger.journal.operation, 'CAPTURE');
    assert.ok(ledger.clearingAccountId && ledger.clearingAccountId !== accountId);
    assert.deepEqual(
      ledger.journal.legs,
      [
        { accountId, amountVnd: String(-BigInt(amount)) },
        { accountId: ledger.clearingAccountId, amountVnd: amount },
      ],
      'One debit and one equal credit to the designated clearing account',
    );
    const captured = events.find(({ type }) => type === 'banking.payment.captured.v1').payload;
    assert.equal(captured.journalId, ledger.journal.id);
    assert.equal(captured.amountVnd, amount);
    const receipt = events.find(
      ({ type }) => type === 'banking.email.receipt-requested.v1',
    ).payload;
    assert.equal(receipt.paymentId, paymentId);
    assert.equal(receipt.amountVnd, amount);
  } else {
    assert.equal(
      ledger.journal,
      null,
      'No ledger posting before verified success or after closure',
    );
  }
  return { universityEvidence: evidence };
}
