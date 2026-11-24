import { z } from 'zod';

export const DURABILITY_DATASETS = [
  'payments',
  'balances',
  'holds',
  'work',
  'journals',
  'university',
  'outbox_events',
  'notifications',
  'mongo',
  'inbox_quarantine',
];

export const DATASET_LABELS = {
  payments: 'Payments & Sagas',
  balances: 'Balances',
  holds: 'Holds & Guards',
  work: 'Saga Steps & Work',
  journals: 'Journals & Ledger',
  university: 'University State',
  outbox_events: 'Outbox Relays',
  notifications: 'OTP & Email / DLQ',
  mongo: 'Mongo Watermarks',
  inbox_quarantine: 'Inbox & Quarantine',
};

export const DURABILITY_SCENARIOS = [
  {
    id: 'F01',
    name: 'Account Service Outage Pre-Dispatch',
    container: 'account-service',
    datasets: ['payments', 'work', 'holds', 'balances', 'outbox_events'],
    steps: [
      'Open Payer Portal (http://localhost:8080), initiate a payment for DEMO001, and read the 6-digit OTP in Mailpit (http://localhost:8025).',
      'Stop container `account-service` in Docker Desktop (`docker compose -f compose.microservices.yaml stop account-service`).',
      'Submit the OTP in Payer Portal (status transitions to `PROCESSING`).',
      'Inspect `Payments & Sagas`, `Outbox Relays`, and `Holds & Guards` to verify the Saga stays safely in `AWAITING_RESERVE_REPLY` with zero holds.',
      'Start `account-service` (`docker compose -f compose.microservices.yaml start account-service`).',
      'Inspect `Payments & Sagas`, `Balances`, and `Journals & Ledger` to confirm single reserve, capture, ledger journal, and `SUCCEEDED`.',
    ],
  },
  {
    id: 'F02',
    name: 'Mid-Capture Crash & Lock Barrier',
    container: 'account-service, ledger-service, payment-service',
    datasets: ['payments', 'work', 'holds', 'balances', 'journals'],
    supportsBarrier: true,
    supportsRedrive: true,
    steps: [
      'Initiate a payment in Payer Portal and read the OTP in Mailpit (http://localhost:8025).',
      'Click `Table Locks` -> `Lock journal_entries (20s)` (or `Lock fund_reservations (20s)`).',
      'Submit the OTP in Payer Portal so the Saga blocks inside capture/ledger posting.',
      'Kill or restart `payment-service` (or `ledger-service`) while locked, then click `Release [lock type]`.',
      'Inspect `Payments & Sagas`, `Balances`, and `Journals & Ledger` to verify lease fencing + `active_command_id` yield single capture and one balanced journal (`INV-001`, `INV-003`).',
    ],
  },
  {
    id: 'F03',
    name: 'University Commits ACCEPTED, Response Lost',
    container: 'payment-service, tuition',
    datasets: ['payments', 'work', 'holds', 'university', 'journals'],
    supportsBarrier: true,
    steps: [
      'Open Payer Portal (http://localhost:8080), initiate a payment for DEMO001, and read the OTP in Mailpit (http://localhost:8025).',
      'Click `Table Locks` -> `Lock university_inbox (20s)` to block incoming University callbacks (simulating a dropped response/callback).',
      'Submit the OTP in Payer Portal, wait ~1s for University to commit `ACCEPTED`, then kill `payment-service` (`docker kill ibanking-microservices-payment-service-1`).',
      'Click `Release university_inbox`, then inspect `Payments & Sagas` (`AWAITING_UNIVERSITY`), `Holds & Guards` (`ACTIVE`), and `University State` (`ACCEPTED` / `PAID`).',
      'Start `payment-service` (`docker compose -f compose.microservices.yaml start payment-service`).',
      'Refresh `Payments & Sagas`, `Holds & Guards`, and `Journals & Ledger` to observe authoritative inquiry recovery (`CAPTURED` -> `SUCCEEDED` with 1 balanced journal).',
    ],
  },
  {
    id: 'F04',
    name: 'Prolonged University Outage & Late Callback',
    container: 'tuition',
    datasets: ['payments', 'work', 'holds', 'balances', 'university'],
    supportsRedrive: true,
    steps: [
      'Initiate a payment in Payer Portal and read the OTP in Mailpit.',
      'Stop container `tuition` (`docker compose -f compose.microservices.yaml stop tuition`).',
      'Submit the OTP in Payer Portal.',
      'Inspect `Payments & Sagas` and `Saga Steps & Work` to observe safe backoff (`attempts`, `next_attempt_at`) without premature hold compensation.',
      'Restart `tuition` (`docker compose -f compose.microservices.yaml start tuition`); if a Saga reached `STALLED`, click `Re-drive`.',
      'Inspect `Payments & Sagas`, `University State`, and `Journals & Ledger` to confirm convergence to `SUCCEEDED` / `PAID`.',
    ],
  },
  {
    id: 'F05',
    name: 'Ledger Service Outage Post-Capture (PONR)',
    container: 'ledger-service',
    datasets: ['payments', 'work', 'holds', 'balances', 'journals'],
    steps: [
      'Open Payer Portal (http://localhost:8080), initiate a payment for DEMO001, and read the 6-digit OTP in Mailpit (http://localhost:8025).',
      'Stop container `ledger-service` (`docker compose -f compose.microservices.yaml stop ledger-service`) BEFORE submitting the OTP.',
      'Submit the OTP in Payer Portal (`:8080`).',
      'Inspect `Payments & Sagas` (`PROCESSING` / `AWAITING_LEDGER_REPLY`), `Balances` (`reserved_vnd = 0` after capture), `Holds & Guards` (`CAPTURED`), `Saga Steps & Work` (forward-only `POST_LEDGER` retries — never `COMPENSATE_RELEASE`), and `Journals & Ledger` (0 rows).',
      'Start `ledger-service` (`docker compose -f compose.microservices.yaml start ledger-service`).',
      'Refresh `Payments & Sagas` and `Journals & Ledger` to confirm convergence to `SUCCEEDED` with 1 balanced double-entry journal (`INV-003`).',
    ],
  },
  {
    id: 'F06',
    name: 'Kafka Broker Outage & Debezium WAL CDC Recovery',
    container: 'kafka',
    datasets: ['payments', 'outbox_events', 'work', 'mongo', 'notifications'],
    steps: [
      'Initiate a payment in Payer Portal and read the OTP in Mailpit.',
      'Stop container `kafka` (`docker compose -f compose.microservices.yaml stop kafka`).',
      'Submit the OTP in Payer Portal.',
      'Inspect `Payments & Sagas` (`PROCESSING` committed locally) and `Outbox CDC` (insert-only outbox row committed in PostgreSQL WAL; Debezium replication slot retains WAL until Kafka recovers).',
      'Start `kafka` and inspect `Outbox CDC` + `Mongo Watermarks` to confirm Debezium resumes from its committed LSN and drains events in partition key order.',
    ],
  },
  {
    id: 'F07',
    name: 'MongoDB Read-Model Outage & PG Fallback',
    container: 'banking-read-mongo',
    datasets: ['mongo', 'payments', 'outbox_events', 'journals'],
    steps: [
      'Stop container `banking-read-mongo` in Docker Desktop.',
      'Complete a full tuition payment in Payer Portal (http://localhost:8080).',
      'Reload Payment History in Payer Portal — reads automatically fall back to PostgreSQL gRPC so history still returns `200 OK` without crashing.',
      'Start `banking-read-mongo` and inspect `Mongo Watermarks` (`payer_projection_watermarks` + `payment_history_cases`) to verify catch-up convergence (or run `pnpm ops:rebuild-read-model`).',
    ],
  },
  {
    id: 'F08',
    name: 'Notification / SMTP Outage & Receipt Durability',
    container: 'mailpit, notification-service',
    datasets: ['notifications', 'outbox_events', 'payments', 'mongo'],
    supportsRedrive: true,
    steps: [
      'Initiate a payment in Payer Portal and read the OTP from Mailpit BEFORE stopping Mailpit.',
      'Stop `mailpit` (`docker compose -f compose.microservices.yaml stop mailpit`).',
      'Submit the OTP in Payer Portal.',
      'Inspect `Payments & Sagas` (payment finishes `SUCCEEDED` — receipt email failure never blocks settlement) and `OTP & Email / DLQ`.',
      'Start `mailpit`; if notification outbox exhausted retries, click `Re-drive` on the stalled row and inspect delivery completion.',
    ],
  },
  {
    id: 'F09',
    name: 'Payment & Verification Restart While PENDING_OTP',
    container: 'payment-service, verification-service',
    datasets: ['payments', 'holds', 'notifications'],
    steps: [
      'Initiate a payment in Payer Portal and read the OTP in Mailpit.',
      'Inspect `Payments & Sagas` (`PENDING_OTP`) and `OTP & Email / DLQ` (`ACTIVE`). Note: `obligation_guards` remains unclaimed until OTP submission starts the Saga.',
      'Restart `payment-service` and `verification-service` in Docker Desktop.',
      'Inspect `Payments & Sagas` again to verify durable pre-OTP state, then submit the OTP in Payer Portal to complete `SUCCEEDED`.',
    ],
  },
  {
    id: 'F10',
    name: 'PostgreSQL Restart Post-Commit (`banking-db`, `tuition-db`)',
    container: 'banking-db, tuition-db',
    datasets: ['payments', 'balances', 'holds', 'journals', 'university'],
    steps: [
      'Complete a payment (`SUCCEEDED`) and inspect `Payments & Sagas`, `Balances`, `Journals & Ledger`, and `University State`.',
      'Restart `banking-db` and `tuition-db` containers.',
      'Re-query all datasets to verify durability across database restarts and active triggers (`trg_verify_journal_balanced`, `trg_payments_succeeded_immutable`, `trg_settlements_immutable`).',
    ],
  },
  {
    id: 'F11',
    name: 'Duplicate & Tampered Callback Replay',
    container: 'payment-service (internal callback endpoint)',
    datasets: ['inbox_quarantine', 'payments', 'journals', 'balances'],
    supportsCallbackReplay: true,
    steps: [
      'Select or paste a settled `SUCCEEDED` Payment ID in the filter above.',
      'Click `Replay Duplicate Callback` — dispatches matching evidence to `/internal/v1/university/tuition-outcomes` (`204 No Content`, zero duplicate capture).',
      'Click `Replay Tampered Callback` — dispatches modified amount evidence (`409 OUTCOME_CONFLICT`) and inspect `Inbox & Quarantine` (`settlement_quarantine`).',
    ],
  },
  {
    id: 'F12',
    name: 'Concurrent Double-Payment Race (`INV-002`)',
    container: 'payment-service, tuition',
    datasets: ['holds', 'payments', 'balances', 'university', 'journals'],
    supportsConcurrentRace: true,
    steps: [
      'In Admin Console (http://localhost:8081), ensure two customer accounts (e.g. `demo` and a second customer) each have sufficient balance (>= 1,200,000 VND) and distinct emails.',
      "Under `Concurrent Race (F12)` below, enter both accounts' username + password and click `1. Initiate Both Payments` for `DEMO001`.",
      'Open Mailpit (http://localhost:8025), read both 6-digit OTPs, enter them into OTP 1 & OTP 2 below, and click `2. Fire Concurrent Verify-OTP`.',
      'Inspect the HTTP race output plus `Holds & Guards`, `Payments & Sagas`, `Balances`, and `University State`: `obligation_guards` + `tuition_db` locking enforce strictly 1 `SUCCEEDED` settlement (`INV-002`) and 0 net debit on the losing payer.',
    ],
  },
  {
    id: 'F13',
    name: 'Ephemeral Redis Restart & OTP Reissuance (`INV-006`)',
    container: 'redis, payment-service, verification-service',
    datasets: ['payments', 'notifications', 'outbox_events'],
    steps: [
      'Initiate a payment in Payer Portal (http://localhost:8080) and read the 6-digit OTP in Mailpit (http://localhost:8025).',
      'Restart ephemeral Redis (`docker compose -f compose.microservices.yaml restart redis`). Note Redis uses `save ""` and `appendonly no`.',
      'Submit the old OTP in Payer Portal — `verification-service` returns `NOT_FOUND` and `payment-service` fails closed with HTTP `409 OTP_REISSUE_REQUIRED` while keeping `PENDING_OTP`.',
      'Click `Resend OTP` in Payer Portal (`POST /api/v1/payments/:paymentId/otp/reissue`), read the new OTP in Mailpit, submit it, and confirm settlement converges to `SUCCEEDED`.',
    ],
  },
];

export const uuidFilterSchema = z.string().trim().uuid();

export const inspectQuerySchema = z.object({
  dataset: z.enum(DURABILITY_DATASETS),
  paymentId: uuidFilterSchema.optional(),
});

export const crashBarrierBodySchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('hold'),
    target: z
      .enum(['journal_entries', 'fund_reservations', 'university_inbox', 'confirmation_operations'])
      .default('journal_entries'),
    durationSeconds: z.coerce.number().int().min(5).max(25).default(20),
  }),
  z.strictObject({
    action: z.literal('release'),
  }),
]);

export const redriveBodySchema = z.strictObject({
  kind: z
    .enum([
      'saga',
      'payment_outbox',
      'account_outbox',
      'ledger_outbox',
      'otp_outbox',
      'notification_outbox',
    ])
    .default('saga'),
  targetId: uuidFilterSchema,
  reason: z.string().trim().min(1).max(300).default('Manual operator re-drive via Durability Lab'),
});

export const replayCallbackBodySchema = z.strictObject({
  paymentId: uuidFilterSchema,
  mode: z.enum(['duplicate', 'tampered']),
});

const raceCredSchema = z.strictObject({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(200),
});

export const initiateRaceBodySchema = z.strictObject({
  studentId: z.string().trim().min(1).max(32).default('DEMO001'),
  payer1: raceCredSchema,
  payer2: raceCredSchema,
});

const raceVerifyTargetSchema = z.strictObject({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(200),
  paymentId: uuidFilterSchema,
  otp: z
    .string()
    .trim()
    .regex(/^[0-9]{6}$/, 'OTP must be 6 digits'),
});

export const fireRaceBodySchema = z.strictObject({
  payer1: raceVerifyTargetSchema,
  payer2: raceVerifyTargetSchema,
});
