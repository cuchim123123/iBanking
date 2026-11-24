import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { MongoClient, ReadConcern, ReadPreference } from 'mongodb';
import pg from 'pg';

const { Pool } = pg;

function makePool(connectionString, timeoutMs, name) {
  const pool = new Pool({
    connectionString,
    max: 4,
    idleTimeoutMillis: 15000,
    connectionTimeoutMillis: timeoutMs,
    statement_timeout: timeoutMs,
  });
  pool.on('error', (err) => {
    console.warn(`[durability-lab:${name}] idle PG pool error:`, err.message);
  });
  return pool;
}

function serializeCell(val) {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'bigint') return val.toString();
  if (typeof val === 'object') return JSON.stringify(val);
  return val;
}

function toTableResult(dataset, queriedAt, columns, rows) {
  return {
    dataset,
    queriedAt,
    columns,
    rows: rows.map((row) => {
      const out = {};
      for (const col of columns) {
        out[col] = serializeCell(row[col]);
      }
      return out;
    }),
  };
}

export function createDurabilityInspector(config, deps = {}) {
  const pools = deps.pools ?? {
    payment: makePool(config.PAYMENT_DB_URL, config.DATABASE_TIMEOUT_MS, 'payment'),
    account: makePool(config.ACCOUNT_DB_URL, config.DATABASE_TIMEOUT_MS, 'account'),
    ledger: makePool(config.LEDGER_DB_URL, config.DATABASE_TIMEOUT_MS, 'ledger'),
    verification: makePool(config.VERIFICATION_DB_URL, config.DATABASE_TIMEOUT_MS, 'verification'),
    notification: makePool(config.NOTIFICATION_DB_URL, config.DATABASE_TIMEOUT_MS, 'notification'),
    reconciliation: makePool(
      config.RECONCILIATION_DB_URL,
      config.DATABASE_TIMEOUT_MS,
      'reconciliation',
    ),
    ...(config.TUITION_DB_URL
      ? { tuition: makePool(config.TUITION_DB_URL, config.DATABASE_TIMEOUT_MS, 'tuition') }
      : {}),
  };

  let mongoClient = deps.mongoClient ?? null;
  let redisClient = deps.redisClient ?? null;
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;

  let activeBarrier = null;

  function getRedisClient() {
    if (!config.REDIS_URL) return null;
    if (!redisClient) {
      redisClient = new Redis(config.REDIS_URL, {
        connectTimeout: 1500,
        commandTimeout: 1500,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
      });
      redisClient.on('error', (err) => {
        console.warn('[durability-lab:redis] Redis error:', err.message);
      });
    }
    return redisClient;
  }

  async function inspectRedisOtpChallenges(paymentId) {
    const client = getRedisClient();
    if (!client) return new Map();

    const byPay = new Map();
    const readOne = async (key) => {
      const hash = await client.hgetall(key);
      if (!hash || Object.keys(hash).length === 0) return;
      const pid = String(hash.payment_id ?? key.replace(/^otp:challenge:/, '')).toLowerCase();
      byPay.set(pid, {
        payment_id: pid,
        otp_status: hash.status ?? 'ACTIVE',
        failed_attempts: hash.failed_attempts !== undefined ? Number(hash.failed_attempts) : 0,
        expires_at: hash.expires_at_ms ? new Date(Number(hash.expires_at_ms)).toISOString() : null,
      });
    };

    if (paymentId) {
      await readOne(`otp:challenge:${paymentId.toLowerCase()}`);
      return byPay;
    }

    let cursor = '0';
    const keys = [];
    do {
      const [nextCursor, batch] = await client.scan(
        cursor,
        'MATCH',
        'otp:challenge:*',
        'COUNT',
        '50',
      );
      cursor = nextCursor;
      for (const k of batch) {
        keys.push(k);
        if (keys.length >= 25) break;
      }
    } while (cursor !== '0' && keys.length < 25);

    await Promise.all(keys.map((k) => readOne(k)));
    return byPay;
  }

  async function getMongoDb() {
    if (!mongoClient) {
      mongoClient = new MongoClient(config.MONGO_READ_URI, {
        serverSelectionTimeoutMS: 2000,
        connectTimeoutMS: 2000,
      });
      await mongoClient.connect();
    }
    return mongoClient.db(config.MONGO_READ_DB_NAME);
  }

  function getBarrierStatus() {
    if (!activeBarrier) {
      return { active: false, target: null, expiresAt: null };
    }
    return {
      active: true,
      target: activeBarrier.target,
      expiresAt: activeBarrier.expiresAt,
    };
  }

  async function releaseBarrier() {
    const current = activeBarrier;
    if (!current) {
      return { active: false, target: null, expiresAt: null };
    }
    activeBarrier = null;
    current.release();
    await current.done.catch(() => undefined);
    return { active: false, target: null, expiresAt: null };
  }

  async function holdBarrier(target, durationSeconds = 20) {
    await releaseBarrier();

    const clampedSeconds = Math.min(Math.max(Number(durationSeconds) || 20, 5), 25);
    const expiresAt = new Date(Date.now() + clampedSeconds * 1000).toISOString();
    const barrierTargets = {
      journal_entries: { pool: pools.ledger, sql: 'LOCK TABLE journal_entries IN SHARE MODE' },
      fund_reservations: { pool: pools.account, sql: 'LOCK TABLE fund_reservations IN SHARE MODE' },
      university_inbox: { pool: pools.payment, sql: 'LOCK TABLE university_inbox IN SHARE MODE' },
      confirmation_operations: {
        pool: pools.tuition,
        sql: 'LOCK TABLE confirmation_operations IN SHARE MODE',
      },
    };
    const barrierTarget = barrierTargets[target];
    if (!barrierTarget) {
      throw new Error(`Unsupported barrier target: ${target}`);
    }
    if (!barrierTarget.pool) {
      throw new Error(`Barrier target pool is not configured for: ${target}`);
    }
    const targetPool = barrierTarget.pool;
    const lockSql = barrierTarget.sql;

    let releaseFn = () => {};
    const releaseSignal = new Promise((resolve) => {
      releaseFn = resolve;
    });
    let lockedResolve = () => {};
    let lockedReject = () => {};
    const lockedReady = new Promise((resolve, reject) => {
      lockedResolve = resolve;
      lockedReject = reject;
    });

    const done = (async () => {
      const client = await targetPool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SET LOCAL statement_timeout = '30000ms'");
        await client.query(lockSql);
        lockedResolve();
        await Promise.race([
          releaseSignal,
          new Promise((resolve) => setTimeout(resolve, clampedSeconds * 1000)),
        ]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        lockedReject(err);
      } finally {
        client.release();
        if (activeBarrier?.done === done) {
          activeBarrier = null;
        }
      }
    })();

    activeBarrier = { target, expiresAt, release: releaseFn, done };
    await lockedReady;
    return getBarrierStatus();
  }

  async function inspectPayments(queriedAt, paymentId) {
    const columns = [
      'payment_id',
      'status',
      'failure_code',
      'student_id',
      'amount_vnd',
      'saga_step',
      'saga_status',
      'attempts',
      'active_command_id',
      'claim_token',
      'lease_until',
      'accept_until',
      'created_at',
      'completed_at',
    ];
    const whereClause = paymentId ? 'WHERE p.id = $1::uuid' : '';
    const params = paymentId ? [paymentId] : [];
    const { rows } = await pools.payment.query(
      `
      SELECT
        p.id AS payment_id,
        p.status,
        p.failure_code,
        p.student_id,
        p.amount_vnd,
        s.current_step AS saga_step,
        s.status AS saga_status,
        s.attempts,
        s.active_command_id,
        s.claim_token,
        s.lease_until,
        p.accept_until,
        p.created_at,
        p.completed_at
      FROM payments p
      LEFT JOIN payment_sagas s ON s.id = p.id
      ${whereClause}
      ORDER BY p.created_at DESC, p.id DESC
      LIMIT 30
      `,
      params,
    );
    return toTableResult('payments', queriedAt, columns, rows);
  }

  async function inspectBalances(queriedAt, paymentId) {
    const columns = [
      'account_id',
      'username',
      'account_number',
      'role',
      'posted_balance_vnd',
      'reserved_vnd',
      'available_vnd',
      'updated_at',
    ];
    let params = [];
    let whereClause = '';
    if (paymentId) {
      const pRes = await pools.payment.query(
        'SELECT account_id FROM payments WHERE id = $1::uuid',
        [paymentId],
      );
      if (pRes.rows.length > 0) {
        whereClause = 'WHERE a.id = $1::uuid';
        params = [pRes.rows[0].account_id];
      }
    }
    const { rows } = await pools.account.query(
      `
      SELECT
        a.id AS account_id,
        c.username,
        a.account_number,
        a.role,
        a.posted_balance_vnd,
        a.reserved_vnd,
        (a.posted_balance_vnd - a.reserved_vnd) AS available_vnd,
        a.updated_at
      FROM accounts a
      JOIN customers c ON c.id = a.customer_id
      ${whereClause}
      ORDER BY a.updated_at DESC, a.created_at DESC, a.id DESC
      LIMIT 30
      `,
      params,
    );
    return toTableResult('balances', queriedAt, columns, rows);
  }

  async function inspectHolds(queriedAt, paymentId) {
    const columns = [
      'payment_id',
      'account_id',
      'amount_vnd',
      'reservation_status',
      'reason',
      'guard_obligation_id',
      'guard_claimed_at',
      'created_at',
      'resolved_at',
      'expires_at',
    ];
    const whereRes = paymentId ? 'WHERE r.id = $1::uuid' : '';
    const params = paymentId ? [paymentId] : [];
    const { rows: resRows } = await pools.account.query(
      `
      SELECT
        r.id AS payment_id,
        r.account_id,
        r.amount_vnd,
        r.status AS reservation_status,
        r.reason,
        r.created_at,
        r.resolved_at,
        r.expires_at
      FROM fund_reservations r
      ${whereRes}
      ORDER BY r.created_at DESC
      LIMIT 30
      `,
      params,
    );

    const guardWhere = paymentId ? 'WHERE payment_id = $1::uuid' : '';
    const { rows: guardRows } = await pools.payment.query(
      `SELECT obligation_id, payment_id, claimed_at FROM obligation_guards ${guardWhere} ORDER BY claimed_at DESC LIMIT 50`,
      params,
    );
    const guardByPayment = new Map(guardRows.map((g) => [String(g.payment_id), g]));

    const merged = resRows.map((r) => {
      const g = guardByPayment.get(String(r.payment_id));
      return {
        ...r,
        guard_obligation_id: g?.obligation_id ?? null,
        guard_claimed_at: g?.claimed_at ?? null,
      };
    });

    for (const g of guardRows) {
      if (!merged.some((m) => String(m.payment_id) === String(g.payment_id))) {
        merged.push({
          payment_id: g.payment_id,
          account_id: null,
          amount_vnd: null,
          reservation_status: 'NO_RESERVATION',
          reason: null,
          guard_obligation_id: g.obligation_id,
          guard_claimed_at: g.claimed_at,
          created_at: g.claimed_at,
          resolved_at: null,
          expires_at: null,
        });
      }
    }

    merged.sort(
      (a, b) => new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime(),
    );

    return toTableResult('holds', queriedAt, columns, merged.slice(0, 30));
  }

  async function inspectWork(queriedAt, paymentId) {
    const columns = [
      'saga_id',
      'current_step',
      'status',
      'attempts',
      'active_command_id',
      'claim_token',
      'lease_until',
      'next_attempt_at',
      'step_name',
      'step_status',
      'executed_at',
    ];
    const whereClause = paymentId ? 'WHERE s.id = $1::uuid' : '';
    const params = paymentId ? [paymentId] : [];
    const { rows } = await pools.payment.query(
      `
      SELECT
        s.id AS saga_id,
        s.current_step,
        s.status,
        s.attempts,
        s.active_command_id,
        s.claim_token,
        s.lease_until,
        s.next_attempt_at,
        st.step_name,
        st.status AS step_status,
        st.executed_at
      FROM payment_sagas s
      LEFT JOIN payment_saga_steps st ON st.saga_id = s.id
      ${whereClause}
      ORDER BY s.created_at DESC, st.executed_at DESC NULLS LAST, s.id DESC
      LIMIT 40
      `,
      params,
    );
    return toTableResult('work', queriedAt, columns, rows);
  }

  async function inspectJournals(queriedAt, paymentId) {
    const columns = [
      'journal_id',
      'payment_id',
      'operation',
      'account_id',
      'signed_amount_vnd',
      'posted_at',
    ];
    const whereClause = paymentId ? 'WHERE j.payment_id = $1::uuid' : '';
    const params = paymentId ? [paymentId] : [];
    const { rows } = await pools.ledger.query(
      `
      SELECT
        j.id AS journal_id,
        j.payment_id,
        j.operation,
        e.account_id,
        e.signed_amount_vnd,
        j.posted_at
      FROM journals j
      LEFT JOIN journal_entries e ON e.journal_id = j.id
      ${whereClause}
      ORDER BY j.posted_at DESC, j.id DESC, e.signed_amount_vnd ASC
      LIMIT 40
      `,
      params,
    );
    return toTableResult('journals', queriedAt, columns, rows);
  }

  async function inspectUniversity(queriedAt, paymentId) {
    const columns = [
      'payment_id',
      'obligation_id',
      'mssv',
      'obligation_status',
      'amount_vnd',
      'version',
      'confirmation_outcome',
      'settlement_id',
      'export_position',
      'decide_status',
      'decide_attempts',
      'callback_status',
      'callback_attempts',
      'accepted_at',
    ];
    const url = new URL('/v1/admin/durability/tuition', config.TUITION_BASE_URL);
    if (paymentId) url.searchParams.set('paymentId', paymentId);
    try {
      const res = await fetchImpl(url.toString(), {
        headers: { authorization: `Bearer ${config.ADMIN_API_TOKEN}` },
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) {
        return toTableResult(
          'university',
          queriedAt,
          ['tuition_status', 'http_status'],
          [{ tuition_status: 'HTTP_ERROR', http_status: res.status }],
        );
      }
      const data = await res.json();
      const items = [...(data.items ?? [])].sort((a, b) => {
        const aQueued = a.confirmation_outcome === 'QUEUED' ? 1 : 0;
        const bQueued = b.confirmation_outcome === 'QUEUED' ? 1 : 0;
        if (aQueued !== bQueued) return bQueued - aQueued;
        const aExp = a.export_position ? Number(a.export_position) : -1;
        const bExp = b.export_position ? Number(b.export_position) : -1;
        if (aExp !== bExp) return bExp - aExp;
        return new Date(b.accepted_at ?? 0).getTime() - new Date(a.accepted_at ?? 0).getTime();
      });
      return toTableResult('university', queriedAt, columns, items);
    } catch (err) {
      return toTableResult(
        'university',
        queriedAt,
        ['tuition_status', 'message'],
        [
          {
            tuition_status: 'UNREACHABLE',
            message: err instanceof Error ? err.message : 'Tuition service offline',
          },
        ],
      );
    }
  }

  async function inspectOutbox(queriedAt, paymentId) {
    const columns = [
      'source_db',
      'outbox_id',
      'kind',
      'event_type',
      'topic',
      'partition_key',
      'cdc_mode',
      'occurred_at',
    ];
    const pArgs = paymentId ? [paymentId] : [];
    const filterSql = pArgs.length > 0 ? 'WHERE payload::text LIKE $3' : '';
    const queryWithFilter = async (pool, sourceDb, table, kind) => {
      const args = pArgs.length > 0 ? [sourceDb, kind, `%${pArgs[0]}%`] : [sourceDb, kind];
      const { rows } = await pool.query(
        `
        SELECT
          $1::text AS source_db,
          id AS outbox_id,
          $2::text AS kind,
          event_type,
          topic,
          partition_key,
          'DEBEZIUM_WAL_CDC'::text AS cdc_mode,
          occurred_at
        FROM ${table}
        ${filterSql}
        ORDER BY occurred_at DESC
        LIMIT 10
        `,
        args,
      );
      return rows;
    };

    const chunks = await Promise.all([
      queryWithFilter(pools.payment, 'payment_db', 'payment_outbox_events', 'payment_outbox'),
      queryWithFilter(pools.account, 'account_db', 'account_outbox_events', 'account_outbox'),
      queryWithFilter(pools.ledger, 'ledger_db', 'ledger_outbox_events', 'ledger_outbox'),
      queryWithFilter(pools.verification, 'verification_db', 'otp_outbox_events', 'otp_outbox'),
      queryWithFilter(
        pools.notification,
        'notification_db',
        'notification_outbox_events',
        'notification_outbox',
      ),
    ]);
    const combined = chunks
      .flat()
      .sort((a, b) => new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime())
      .slice(0, 35);
    return toTableResult('outbox_events', queriedAt, columns, combined);
  }

  async function inspectNotifications(queriedAt, paymentId) {
    const columns = [
      'payment_id',
      'otp_status',
      'otp_failed_attempts',
      'otp_expires_at',
      'email_kind',
      'email_status',
      'email_attempts',
      'recipient_email',
      'last_error',
      'outbox_status',
      'outbox_work_id',
      'updated_at',
    ];
    const params = paymentId ? [paymentId] : [];
    const whereOtp = paymentId ? 'WHERE payment_id = $1::uuid' : '';
    const whereEmail = paymentId ? 'WHERE payment_id = $1::uuid' : '';

    const [{ rows: verRows }, { rows: emailRows }, { rows: outboxRows }, redisChallenges] =
      await Promise.all([
        pools.verification.query(
          `SELECT payment_id, result, verified_at FROM otp_verifications ${whereOtp} ORDER BY verified_at DESC LIMIT 20`,
          params,
        ),
        pools.notification.query(
          `SELECT payment_id, kind, status, attempts, recipient_email, last_error, updated_at FROM email_deliveries ${whereEmail} ORDER BY updated_at DESC LIMIT 25`,
          params,
        ),
        pools.notification.query(
          `SELECT id, occurred_at, payload->>'paymentId' AS payment_id FROM notification_outbox_events ORDER BY occurred_at DESC LIMIT 30`,
        ),
        inspectRedisOtpChallenges(paymentId).catch(() => new Map()),
      ]);

    const otpByPay = new Map();
    for (const v of verRows) {
      const pid = String(v.payment_id).toLowerCase();
      otpByPay.set(pid, {
        payment_id: v.payment_id,
        otp_status: v.result === 'LOCKED' ? 'LOCKED' : 'CONSUMED',
        failed_attempts: v.result === 'LOCKED' ? 5 : 0,
        expires_at: v.verified_at,
      });
    }
    for (const [pid, rc] of redisChallenges.entries()) {
      otpByPay.set(pid, rc);
    }

    const otpRows = [...otpByPay.values()];
    const outboxByPay = new Map();
    for (const ob of outboxRows) {
      if (ob.payment_id && !outboxByPay.has(String(ob.payment_id))) {
        outboxByPay.set(String(ob.payment_id), ob);
      }
    }

    const rows = emailRows.map((e) => {
      const otp = otpByPay.get(String(e.payment_id).toLowerCase());
      const ob = outboxByPay.get(String(e.payment_id));
      const outboxStatus = ob ? 'CDC_COMMITTED' : null;
      return {
        payment_id: e.payment_id,
        otp_status: otp?.otp_status ?? null,
        otp_failed_attempts: otp?.failed_attempts ?? null,
        otp_expires_at: otp?.expires_at ?? null,
        email_kind: e.kind,
        email_status: e.status,
        email_attempts: e.attempts,
        recipient_email: e.recipient_email,
        last_error: e.last_error,
        outbox_status: outboxStatus,
        outbox_work_id: ob?.id ?? null,
        updated_at: e.updated_at,
      };
    });

    for (const otp of otpRows) {
      if (
        !rows.some(
          (r) => String(r.payment_id).toLowerCase() === String(otp.payment_id).toLowerCase(),
        )
      ) {
        rows.push({
          payment_id: otp.payment_id,
          otp_status: otp.otp_status,
          otp_failed_attempts: otp.failed_attempts,
          otp_expires_at: otp.expires_at,
          email_kind: null,
          email_status: null,
          email_attempts: null,
          recipient_email: null,
          last_error: null,
          outbox_status: null,
          outbox_work_id: null,
          updated_at: otp.expires_at,
        });
      }
    }

    rows.sort(
      (a, b) => new Date(b.updated_at ?? 0).getTime() - new Date(a.updated_at ?? 0).getTime(),
    );

    return toTableResult('notifications', queriedAt, columns, rows.slice(0, 30));
  }

  async function inspectMongo(queriedAt, paymentId) {
    const columns = [
      'payment_id',
      'payer_id',
      'mssv',
      'status',
      'tuition_status',
      'otp_delivery_status',
      'receipt_delivery_status',
      'journal_id',
      'watermark_last_seq',
      'updated_at_iso',
    ];
    try {
      const db = await getMongoDb();
      const filter = paymentId ? { _id: paymentId } : {};
      const cases = await db
        .collection('payment_history_cases')
        .find(filter, { readConcern: ReadConcern.MAJORITY, readPreference: ReadPreference.PRIMARY })
        .sort({ sortAtIso: -1, createdAtIso: -1, _id: -1 })
        .limit(25)
        .toArray();
      const payerIds = [...new Set(cases.map((c) => c.payerId).filter(Boolean))];
      const watermarks =
        payerIds.length > 0
          ? await db
              .collection('payer_projection_watermarks')
              .find({ _id: { $in: payerIds } })
              .toArray()
          : [];
      const wmByPayer = new Map(watermarks.map((w) => [String(w._id), w]));

      const rows = cases.map((c) => {
        const wm = wmByPayer.get(String(c.payerId));
        return {
          payment_id: c.paymentId ?? c._id,
          payer_id: c.payerId ?? null,
          mssv: c.mssv ?? c.student?.mssv ?? null,
          status: c.status ?? null,
          tuition_status: c.tuition?.status ?? null,
          otp_delivery_status: c.otpDeliveryStatus ?? null,
          receipt_delivery_status: c.receiptDeliveryStatus ?? c.receipt?.deliveryStatus ?? null,
          journal_id: c.journalId ?? null,
          watermark_last_seq: wm?.lastProjectedSeq ?? wm?.lastSeq ?? null,
          updated_at_iso: c.sortAtIso ?? c.completedAtIso ?? c.createdAtIso ?? null,
        };
      });
      return toTableResult('mongo', queriedAt, columns, rows);
    } catch (err) {
      return toTableResult(
        'mongo',
        queriedAt,
        ['mongo_status', 'message'],
        [
          {
            mongo_status: 'UNREACHABLE',
            message: err instanceof Error ? err.message : 'MongoDB read replica unreachable',
          },
        ],
      );
    }
  }

  async function inspectInboxQuarantine(queriedAt, paymentId) {
    const columns = [
      'source',
      'record_id',
      'payment_id',
      'category',
      'detail',
      'resolved',
      'recorded_at',
    ];
    const params = paymentId ? [paymentId] : [];
    const pWhere = paymentId ? 'WHERE payment_id = $1::uuid' : '';

    const [{ rows: inboxRows }, { rows: quarRows }, { rows: discRows }] = await Promise.all([
      pools.payment.query(
        `SELECT 'university_inbox' AS source, event_id::text AS record_id, payment_id, COALESCE(evidence->>'outcome', 'EVIDENCE') AS category, evidence::text AS detail, true AS resolved, received_at AS recorded_at FROM university_inbox ${pWhere} ORDER BY received_at DESC LIMIT 15`,
        params,
      ),
      pools.payment.query(
        `SELECT 'settlement_quarantine' AS source, digest AS record_id, payment_id, reason AS category, evidence::text AS detail, false AS resolved, recorded_at FROM settlement_quarantine ${pWhere} ORDER BY recorded_at DESC LIMIT 15`,
        params,
      ),
      pools.reconciliation.query(
        `SELECT 'reconciliation_discrepancies' AS source, id::text AS record_id, payment_id, discrepancy_type AS category, details::text AS detail, resolved, detected_at AS recorded_at FROM reconciliation_discrepancies ${pWhere} ORDER BY detected_at DESC LIMIT 15`,
        params,
      ),
    ]);

    const combined = [...quarRows, ...discRows, ...inboxRows]
      .sort((a, b) => new Date(b.recorded_at).getTime() - new Date(a.recorded_at).getTime())
      .slice(0, 30);
    return toTableResult('inbox_quarantine', queriedAt, columns, combined);
  }

  async function inspect(dataset, paymentId) {
    const queriedAt = new Date().toISOString();
    switch (dataset) {
      case 'payments':
        return inspectPayments(queriedAt, paymentId);
      case 'balances':
        return inspectBalances(queriedAt, paymentId);
      case 'holds':
        return inspectHolds(queriedAt, paymentId);
      case 'work':
        return inspectWork(queriedAt, paymentId);
      case 'journals':
        return inspectJournals(queriedAt, paymentId);
      case 'university':
        return inspectUniversity(queriedAt, paymentId);
      case 'outbox_events':
        return inspectOutbox(queriedAt, paymentId);
      case 'notifications':
        return inspectNotifications(queriedAt, paymentId);
      case 'mongo':
        return inspectMongo(queriedAt, paymentId);
      case 'inbox_quarantine':
        return inspectInboxQuarantine(queriedAt, paymentId);
      default:
        throw new Error(`Unsupported dataset: ${dataset}`);
    }
  }

  const outboxRedriveTargets = {
    payment_outbox: {
      pool: pools.payment,
      table: 'payment_outbox_events',
      service: 'payment-service',
    },
    account_outbox: {
      pool: pools.account,
      table: 'account_outbox_events',
      service: 'account-service',
    },
    ledger_outbox: {
      pool: pools.ledger,
      table: 'ledger_outbox_events',
      service: 'ledger-service',
    },
    otp_outbox: {
      pool: pools.verification,
      table: 'otp_outbox_events',
      service: 'verification-service',
    },
    notification_outbox: {
      pool: pools.notification,
      table: 'notification_outbox_events',
      service: 'notification-service',
    },
  };

  async function redriveWork(kind, targetId, reason) {
    let rescheduled = false;
    let serviceName = 'payment-service';
    let previousAttempts = 0;

    if (kind === 'saga') {
      const { rows } = await pools.payment.query(
        `
        UPDATE payment_sagas
        SET
          status = 'RUNNING',
          attempts = 0,
          claim_token = NULL,
          lease_until = NULL,
          next_attempt_at = clock_timestamp(),
          updated_at = clock_timestamp()
        WHERE id = $1::uuid AND status IN ('STALLED', 'RUNNING')
        RETURNING attempts, pg_notify('payment_saga_runnable', id::text)
        `,
        [targetId],
      );
      if (rows.length > 0) {
        rescheduled = true;
        previousAttempts = Number(rows[0].attempts ?? 0);
      }
    } else {
      const target = outboxRedriveTargets[kind];
      if (!target) {
        throw new Error(`Unsupported redrive kind: ${kind}`);
      }
      serviceName = target.service;
      // Under Debezium WAL CDC, outbox rows are insert-only and streamed from PostgreSQL WAL
      // without polling relay columns. Verify the event exists cleanly for operator audit.
      const { rows } = await target.pool.query(
        `SELECT id FROM ${target.table} WHERE id = $1::uuid`,
        [targetId],
      );
      if (rows.length > 0) {
        rescheduled = true;
        previousAttempts = 0;
      }
    }

    if (rescheduled) {
      await pools.reconciliation
        .query(
          `
          INSERT INTO work_redrives (id, work_id, service_name, actor, reason, previous_attempts)
          VALUES ($1::uuid, $2::uuid, $3, 'durability-lab', $4, $5)
          `,
          [randomUUID(), targetId, serviceName, reason, previousAttempts],
        )
        .catch(() => undefined);
    }

    return { targetId, kind, rescheduled };
  }

  async function replayCallback(paymentId, mode) {
    const pRes = await pools.payment.query(
      `
      SELECT id, request_fingerprint, outcome_evidence, completed_at
      FROM payments
      WHERE id = $1::uuid
      LIMIT 1
      `,
      [paymentId],
    );
    if (pRes.rows.length === 0) {
      return {
        httpStatus: 404,
        mode,
        eventId: randomUUID(),
        paymentId,
        responseBody: { message: 'Payment not found in payment_db' },
      };
    }

    const payment = pRes.rows[0];
    const inboxRes = await pools.payment.query(
      `SELECT event_id, evidence FROM university_inbox WHERE payment_id = $1::uuid ORDER BY received_at DESC LIMIT 1`,
      [paymentId],
    );

    const existingEvidence = inboxRes.rows[0]?.evidence ?? payment.outcome_evidence;
    const baseResult =
      existingEvidence && typeof existingEvidence === 'object'
        ? { ...existingEvidence }
        : {
            bankId: config.PARTNER_BANK_ID,
            paymentId,
            requestFingerprint: payment.request_fingerprint ?? '0'.repeat(64),
            recordedAt: new Date().toISOString(),
            outcome: 'ACCEPTED',
            settlementId: randomUUID(),
          };

    const eventId =
      mode === 'duplicate' && inboxRes.rows[0]?.event_id
        ? String(inboxRes.rows[0].event_id)
        : randomUUID();

    let payloadResult = baseResult;
    if (mode === 'tampered') {
      const fp = String(baseResult.requestFingerprint ?? '0'.repeat(64));
      const flippedLast = fp.endsWith('0') ? '1' : '0';
      payloadResult = {
        bankId: String(baseResult.bankId ?? config.PARTNER_BANK_ID),
        paymentId,
        requestFingerprint: fp.slice(0, -1) + flippedLast,
        recordedAt: new Date().toISOString(),
        outcome: 'REJECTED',
        code: 'OBLIGATION_CHANGED',
      };
    }

    const cbUrl = new URL(
      '/internal/v1/university/tuition-outcomes',
      config.PAYMENT_SERVICE_BASE_URL,
    );
    const response = await fetchImpl(cbUrl.toString(), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${config.TUITION_CALLBACK_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ eventId, result: payloadResult }),
      signal: AbortSignal.timeout(5000),
    });

    const responseBody = await response.json().catch(() => null);
    return {
      httpStatus: response.status,
      mode,
      eventId,
      paymentId,
      responseBody,
    };
  }

  async function gatewayJson(pathname, options = {}) {
    const baseUrl = config.GATEWAY_BASE_URL ?? 'http://gateway:80';
    const url = new URL(pathname, baseUrl).toString();
    const response = await fetchImpl(url, {
      ...options,
      signal: AbortSignal.timeout(8000),
    });
    const body = await response.json().catch(() => null);
    return { status: response.status, ok: response.ok, body };
  }

  async function loginGatewayCustomer(username, password) {
    const res = await gatewayJson('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (!res.ok || !res.body?.accessToken) {
      throw Object.assign(
        new Error(
          res.body?.error?.message ??
            `Customer login failed for "${username}" (HTTP ${res.status})`,
        ),
        {
          status: res.status >= 400 && res.status < 500 ? res.status : 502,
          code: 'RACE_LOGIN_FAILED',
        },
      );
    }
    const token = String(res.body.accessToken);
    const meRes = await gatewayJson('/api/v1/me', {
      headers: { authorization: `Bearer ${token}` },
    });
    return {
      username,
      token,
      email: meRes.ok && meRes.body?.email ? String(meRes.body.email) : null,
    };
  }

  async function initiateConcurrentRace({ studentId, payer1, payer2 }) {
    const normalizedStudentId = String(studentId || 'DEMO001')
      .trim()
      .toUpperCase();
    const [auth1, auth2] = await Promise.all([
      loginGatewayCustomer(payer1.username, payer1.password),
      loginGatewayCustomer(payer2.username, payer2.password),
    ]);

    const tuitionRes = await gatewayJson(
      `/api/v1/students/${encodeURIComponent(normalizedStudentId)}/tuition`,
      { headers: { authorization: `Bearer ${auth1.token}` } },
    );
    if (!tuitionRes.ok || !tuitionRes.body) {
      throw Object.assign(
        new Error(
          tuitionRes.body?.error?.message ??
            `Tuition lookup failed for ${normalizedStudentId} (HTTP ${tuitionRes.status})`,
        ),
        {
          status: tuitionRes.status >= 400 && tuitionRes.status < 500 ? tuitionRes.status : 502,
          code: 'RACE_TUITION_LOOKUP_FAILED',
        },
      );
    }

    const invoiceId = tuitionRes.body.invoice?.invoiceId ?? tuitionRes.body.obligationId;
    const invoiceStatus = tuitionRes.body.invoice?.status ?? tuitionRes.body.status;
    const amountVnd = tuitionRes.body.invoice?.amountVnd ?? tuitionRes.body.amountVnd ?? null;
    if (!invoiceId || invoiceStatus === 'PAID') {
      throw Object.assign(
        new Error(
          invoiceStatus === 'PAID'
            ? `Student ${normalizedStudentId} tuition is already PAID.`
            : `Missing invoiceId in tuition lookup response for ${normalizedStudentId}`,
        ),
        { status: 409, code: 'RACE_INVOICE_NOT_OPEN' },
      );
    }

    const initiateOne = async (auth) => {
      const res = await gatewayJson('/api/v1/payments', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${auth.token}`,
          'content-type': 'application/json',
          'idempotency-key': randomUUID(),
        },
        body: JSON.stringify({
          invoiceId,
          studentId: normalizedStudentId,
          acceptedTermsVersion: '2026.1',
        }),
      });
      if (!res.ok || !res.body?.paymentId) {
        throw Object.assign(
          new Error(
            `${auth.username}: ` +
              (res.body?.error?.message ?? `Payment initiation failed (HTTP ${res.status})`),
          ),
          {
            status: res.status >= 400 && res.status < 500 ? res.status : 502,
            code: res.body?.error?.code ?? 'RACE_INITIATE_FAILED',
          },
        );
      }
      return {
        username: auth.username,
        email: auth.email,
        paymentId: String(res.body.paymentId),
        status: String(res.body.status ?? 'PENDING_OTP'),
      };
    };

    const p1 = await initiateOne(auth1);
    const p2 = await initiateOne(auth2);

    return {
      studentId: normalizedStudentId,
      invoiceId: String(invoiceId),
      amountVnd: amountVnd !== null ? String(amountVnd) : null,
      payer1: p1,
      payer2: p2,
    };
  }

  async function fireConcurrentRace({ payer1, payer2 }) {
    const [auth1, auth2] = await Promise.all([
      loginGatewayCustomer(payer1.username, payer1.password),
      loginGatewayCustomer(payer2.username, payer2.password),
    ]);

    const verifyOne = (auth, target) =>
      gatewayJson(`/api/v1/payments/${encodeURIComponent(target.paymentId)}/otp/verify`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${auth.token}`,
          'content-type': 'application/json',
          'idempotency-key': randomUUID(),
        },
        body: JSON.stringify({ otp: target.otp }),
      });

    const firedAt = new Date().toISOString();
    const [res1, res2] = await Promise.all([verifyOne(auth1, payer1), verifyOne(auth2, payer2)]);

    return {
      firedAt,
      payer1: {
        username: payer1.username,
        paymentId: payer1.paymentId,
        httpStatus: res1.status,
        body: res1.body,
      },
      payer2: {
        username: payer2.username,
        paymentId: payer2.paymentId,
        httpStatus: res2.status,
        body: res2.body,
      },
    };
  }

  async function close() {
    await releaseBarrier();
    await Promise.all([
      ...Object.values(pools).map((pool) => pool.end?.().catch(() => undefined)),
      mongoClient?.close?.().catch(() => undefined),
      redisClient?.quit?.().catch(() => undefined),
    ]);
  }

  return {
    inspect,
    holdBarrier,
    releaseBarrier,
    getBarrierStatus,
    redriveWork,
    replayCallback,
    initiateConcurrentRace,
    fireConcurrentRace,
    close,
  };
}
