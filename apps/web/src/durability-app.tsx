import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { describeAdminError, isAdminAuthError } from './api/admin';
import {
  DURABILITY_DATASETS,
  holdCrashBarrier,
  inspectDurabilityDataset,
  redriveStalledWork,
  releaseCrashBarrier,
  replayUniversityCallback,
  type CrashBarrierStatus,
  type DurabilityCellValue,
  type DurabilityDataset,
  type DurabilityInspectionResult,
} from './api/durability';
import {
  BankIcon,
  EyeIcon,
  EyeOffIcon,
  LockIcon,
  LogOutIcon,
  RefreshIcon,
} from './components/icons';

export interface ScenarioSpec {
  readonly id: string;
  readonly name: string;
  readonly container: string;
  readonly datasets: readonly DurabilityDataset[];
  readonly supportsBarrier?: boolean;
  readonly supportsRedrive?: boolean;
  readonly supportsCallbackReplay?: boolean;
  readonly steps: readonly string[];
}

export const DURABILITY_SCENARIOS: readonly ScenarioSpec[] = [
  {
    id: 'S01',
    name: 'Settlement Worker Downtime',
    container: 'banking-settlement-worker',
    datasets: ['payments', 'work', 'holds', 'balances', 'journals'],
    steps: [
      'Open Payer Portal (/) and initiate a tuition payment; read the OTP in Mailpit (/mailpit/).',
      'Stop container `banking-settlement-worker` in Docker Desktop.',
      'Submit the OTP in Payer Portal (status becomes PROCESSING).',
      'Click `Payments & OTP`, `Settlement Work`, and `Holds & Guards` to inspect queued `REVALIDATE` work (`PENDING`) with 0 holds.',
      'Start container `banking-settlement-worker` in Docker Desktop.',
      'Click `Payments & OTP`, `Settlement Work`, `Balances`, and `Journals & Ledger` to inspect `SUCCEEDED` and double-entry capture.',
    ],
  },
  {
    id: 'S02',
    name: 'Settlement Worker Mid-Capture Crash',
    container: 'banking-settlement-worker',
    datasets: ['payments', 'work', 'holds', 'balances', 'journals', 'university'],
    supportsBarrier: true,
    steps: [
      'Initiate a payment in Payer Portal and read the OTP in Mailpit.',
      'Click `Lock journal_entries (20s)` in the toolbar below.',
      'Submit the OTP in Payer Portal; wait 1-2s for `banking-settlement-worker` to block inside capture.',
      'Restart or stop/start `banking-settlement-worker` in Docker Desktop, then click `Release Lock`.',
      'Click `Payments & OTP`, `Balances`, and `Journals & Ledger` during/after lease expiry (~5s) to inspect rollback and single capture recovery.',
    ],
  },
  {
    id: 'S03',
    name: 'University Service Outage',
    container: 'tuition',
    datasets: ['payments', 'holds', 'balances', 'work', 'university'],
    supportsRedrive: true,
    steps: [
      'Initiate a payment in Payer Portal and read the OTP in Mailpit.',
      'Stop container `tuition` in Docker Desktop.',
      'Submit the OTP in Payer Portal.',
      'Click `Settlement Work`, `Payments & OTP`, and `University State` to inspect retry attempts (`attempts`, `next_attempt_at`) and unreachable Tuition.',
      'Start container `tuition` in Docker Desktop (if retries reached `STALLED`, click `Re-drive` on the work row).',
      'Click `Payments & OTP`, `University State`, and `Journals & Ledger` to inspect recovery to `SUCCEEDED` / `PAID`.',
    ],
  },
  {
    id: 'S04',
    name: 'Debezium CDC Outage & 5s PG Sweep',
    container: 'debezium-connect',
    datasets: ['payments', 'work', 'outbox_events', 'mongo', 'journals'],
    steps: [
      'Initiate a payment in Payer Portal and read the OTP in Mailpit.',
      'Stop or pause container `debezium-connect` in Docker Desktop.',
      'Submit the OTP in Payer Portal.',
      'Wait ~5s (`WORK_SWEEP_MS`), then click `Payments & OTP` and `Mongo Watermarks` to inspect `SUCCEEDED` in PG while `read_route` is `write-fallback (watermark_lag)`.',
      'Start or unpause `debezium-connect` in Docker Desktop.',
      'Click `Outbox & Slot LSN` and `Mongo Watermarks` to inspect `slot_active = true` and `read_route = read-db`.',
    ],
  },
  {
    id: 'S05',
    name: 'Kafka Broker Outage',
    container: 'kafka',
    datasets: ['payments', 'work', 'outbox_events', 'mongo', 'notifications'],
    steps: [
      'Initiate a payment in Payer Portal and read the OTP in Mailpit.',
      'Stop container `kafka` in Docker Desktop.',
      'Submit the OTP in Payer Portal.',
      'Wait ~5s, then click `Payments & OTP`, `Settlement Work`, and `Mongo Watermarks` to inspect PG settlement completion (`SUCCEEDED`) while Kafka is down.',
      'Start container `kafka` (and `debezium-connect` if stopped) in Docker Desktop.',
      'Click `Mongo Watermarks` and `Notifications & DLQ` to inspect automatic projection and receipt email recovery.',
    ],
  },
  {
    id: 'S06',
    name: 'MongoDB Read-Model Outage',
    container: 'banking-read-mongo',
    datasets: ['mongo', 'payments', 'outbox_events'],
    steps: [
      'Stop container `banking-read-mongo` in Docker Desktop.',
      'Complete a payment in Payer Portal (or refresh payment history).',
      'Click `Mongo Watermarks` and `Payments & OTP` to inspect `mongo_status = OFFLINE` and `read_route = write-fallback (read_db_error)`.',
      'Start container `banking-read-mongo` in Docker Desktop.',
      'Click `Mongo Watermarks` to inspect `mongo_status = ONLINE`, watermark catch-up (`mongo_max_contiguous_seq = pg_last_seq`), and `read_route = read-db`.',
    ],
  },
  {
    id: 'S07',
    name: 'Notification Worker Downtime',
    container: 'banking-notification-worker',
    datasets: ['payments', 'notifications', 'work', 'mongo'],
    steps: [
      'Initiate a payment in Payer Portal and read the OTP in Mailpit.',
      'Stop container `banking-notification-worker` in Docker Desktop.',
      'Submit the OTP in Payer Portal.',
      'Click `Payments & OTP` and `Notifications & DLQ` to inspect `SUCCEEDED` payment while `RECEIPT` outbox status is `PENDING`.',
      'Start container `banking-notification-worker` in Docker Desktop.',
      'Click `Notifications & DLQ` and `Mongo Watermarks` to inspect `ACCEPTED_BY_SMTP` and `outbox_status = DONE`.',
    ],
  },
  {
    id: 'S08',
    name: 'SMTP Outage, Retry & Re-Drive',
    container: 'mailpit',
    datasets: ['payments', 'notifications', 'work', 'journals'],
    supportsRedrive: true,
    steps: [
      'Initiate a payment in Payer Portal and read the OTP in Mailpit.',
      'Stop container `mailpit` in Docker Desktop.',
      'Submit the OTP in Payer Portal.',
      'Click `Payments & OTP` and `Notifications & DLQ` to inspect committed `SUCCEEDED` payment while email delivery records `UNKNOWN` / `DLQ` (`STALLED`).',
      'Start container `mailpit` in Docker Desktop; if `outbox_status` is `STALLED`, click `Re-drive` on the row.',
      'Click `Notifications & DLQ` to inspect `ACCEPTED_BY_SMTP` and `redrive_count`.',
    ],
  },
  {
    id: 'S09',
    name: 'Banking API Restart (Pending OTP)',
    container: 'banking',
    datasets: ['payments', 'notifications', 'balances'],
    steps: [
      'Initiate a payment in Payer Portal and read the OTP in Mailpit.',
      'Click `Payments & OTP` to inspect `status = PENDING_OTP` and `otp_status = ACTIVE`.',
      'Restart container `banking` in Docker Desktop.',
      'Click `Payments & OTP` to confirm persisted `PENDING_OTP` state.',
      'Submit the OTP in Payer Portal and click `Payments & OTP` to inspect `SUCCEEDED`.',
    ],
  },
  {
    id: 'S10',
    name: 'PostgreSQL Restart (Post-Commit)',
    container: 'banking-db, tuition-db',
    datasets: ['payments', 'balances', 'holds', 'journals', 'university', 'outbox_events'],
    steps: [
      'Complete a payment (`SUCCEEDED`) and click `Payments & OTP`, `Balances`, `Journals & Ledger`, and `University State`.',
      'Restart containers `banking-db` and `tuition-db` in Docker Desktop.',
      'Click `Payments & OTP`, `Balances`, `Journals & Ledger`, `University State`, and `Outbox & Slot LSN` to inspect durable state and `slot_active = true`.',
    ],
  },
  {
    id: 'S11',
    name: 'Duplicate & Tampered Callbacks',
    container: 'banking (HTTP Callback Endpoint)',
    datasets: ['inbox_quarantine', 'journals', 'payments', 'balances'],
    supportsCallbackReplay: true,
    steps: [
      'Select or paste a `SUCCEEDED` `Payment ID` in the filter input below.',
      'Click `Replay Duplicate Callback` in the toolbar, then click `Inbox & Quarantine` and `Journals & Ledger`.',
      'Click `Replay Tampered Callback` in the toolbar, then click `Inbox & Quarantine` and `Journals & Ledger`.',
    ],
  },
];

export const DATASET_LABELS: Record<DurabilityDataset, string> = {
  payments: 'Payments & OTP',
  balances: 'Balances',
  holds: 'Holds & Guards',
  work: 'Settlement Work',
  journals: 'Journals & Ledger',
  university: 'University State',
  outbox_events: 'Outbox & Slot LSN',
  notifications: 'Notifications & DLQ',
  mongo: 'Mongo Watermarks',
  inbox_quarantine: 'Inbox & Quarantine',
};

const STORAGE_KEY = 'ibanking_admin_token';

function formatCell(value: DurabilityCellValue): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
}

export function DurabilityApp() {
  const [tokenInput, setTokenInput] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [error, setError] = useState('');

  const [selectedScenarioId, setSelectedScenarioId] = useState<string>('S01');
  const [modalScenario, setModalScenario] = useState<ScenarioSpec | null>(null);
  const [showAllDatasets, setShowAllDatasets] = useState(false);

  const [paymentIdFilter, setPaymentIdFilter] = useState('');
  const [knownPaymentIds, setKnownPaymentIds] = useState<string[]>([]);
  const [activeDataset, setActiveDataset] = useState<DurabilityDataset>('payments');
  const [loadingQuery, setLoadingQuery] = useState(false);
  const [result, setResult] = useState<DurabilityInspectionResult | null>(null);

  const [barrier, setBarrier] = useState<CrashBarrierStatus>({
    active: false,
    target: null,
    expiresAt: null,
  });
  const [actionStatus, setActionStatus] = useState('');

  useEffect(() => {
    try {
      const savedToken = localStorage.getItem(STORAGE_KEY);
      if (savedToken) {
        setUnlocking(true);
        inspectDurabilityDataset(savedToken, 'payments')
          .then((initial) => {
            setToken(savedToken);
            setActiveDataset('payments');
            setResult(initial);
            const ids = initial.rows
              .map((r) => (typeof r.payment_id === 'string' ? r.payment_id : null))
              .filter((id): id is string => Boolean(id));
            setKnownPaymentIds(ids);
          })
          .catch((err) => {
            if (isAdminAuthError(err)) {
              try {
                localStorage.removeItem(STORAGE_KEY);
              } catch {
                // ignore
              }
            }
          })
          .finally(() => {
            setUnlocking(false);
          });
      }
    } catch {
      // ignore
    }
  }, []);

  const selectedScenario =
    DURABILITY_SCENARIOS.find((s) => s.id === selectedScenarioId) ?? DURABILITY_SCENARIOS[0]!;

  const visibleDatasets: readonly DurabilityDataset[] = showAllDatasets
    ? DURABILITY_DATASETS
    : selectedScenario.datasets;

  const runInspection = useCallback(
    async (activeToken: string, dataset: DurabilityDataset, paymentId = paymentIdFilter) => {
      setLoadingQuery(true);
      setActiveDataset(dataset);
      setError('');
      try {
        const res = await inspectDurabilityDataset(activeToken, dataset, paymentId);
        setResult(res);
        if (dataset === 'payments') {
          const ids = res.rows
            .map((r) => (typeof r.payment_id === 'string' ? r.payment_id : null))
            .filter((id): id is string => Boolean(id));
          if (ids.length > 0) {
            setKnownPaymentIds(ids);
          }
        }
      } catch (err) {
        if (isAdminAuthError(err)) {
          try {
            localStorage.removeItem(STORAGE_KEY);
          } catch {
            // ignore
          }
          setToken(null);
          setResult(null);
        }
        setError(describeAdminError(err));
      } finally {
        setLoadingQuery(false);
      }
    },
    [paymentIdFilter],
  );

  async function handleUnlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate = tokenInput.trim();
    if (!candidate) {
      setError('Enter ADMIN_API_TOKEN.');
      return;
    }
    setUnlocking(true);
    setError('');
    try {
      const initial = await inspectDurabilityDataset(candidate, 'payments');
      setToken(candidate);
      setTokenInput('');
      setActiveDataset('payments');
      setResult(initial);
      const ids = initial.rows
        .map((r) => (typeof r.payment_id === 'string' ? r.payment_id : null))
        .filter((id): id is string => Boolean(id));
      setKnownPaymentIds(ids);
      try {
        localStorage.setItem(STORAGE_KEY, candidate);
      } catch {
        // ignore
      }
    } catch (err) {
      setError(describeAdminError(err));
    } finally {
      setUnlocking(false);
    }
  }

  function handleLock() {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    setToken(null);
    setResult(null);
    setActionStatus('');
  }

  async function handleHoldBarrier(target: 'journal_entries' | 'holds') {
    if (!token) return;
    setError('');
    setActionStatus('');
    try {
      const next = await holdCrashBarrier(token, target, 20);
      setBarrier(next);
      setActionStatus(`LOCK TABLE ${target} IN SHARE MODE active until ${next.expiresAt}`);
    } catch (err) {
      setError(describeAdminError(err));
    }
  }

  async function handleReleaseBarrier() {
    if (!token) return;
    setError('');
    try {
      const next = await releaseCrashBarrier(token);
      setBarrier(next);
      setActionStatus('Lock barrier released.');
    } catch (err) {
      setError(describeAdminError(err));
    }
  }

  async function handleRedrive(workId: string) {
    if (!token) return;
    setError('');
    setActionStatus('');
    try {
      const res = await redriveStalledWork(token, workId);
      setActionStatus(`Work ${res.workId} re-driven (rescheduled=${String(res.rescheduled)}).`);
      await runInspection(token, activeDataset);
    } catch (err) {
      setError(describeAdminError(err));
    }
  }

  async function handleReplayCallback(mode: 'duplicate' | 'tampered') {
    if (!token) return;
    const targetPaymentId = paymentIdFilter.trim() || knownPaymentIds[0] || '';
    if (!targetPaymentId) {
      setError('Enter or select a Payment ID first.');
      return;
    }
    setError('');
    setActionStatus('');
    try {
      const res = await replayUniversityCallback(token, targetPaymentId, mode);
      setActionStatus(
        `Callback replay (${res.mode}) -> HTTP ${res.httpStatus} (event_id=${res.eventId})`,
      );
      await runInspection(token, 'inbox_quarantine', targetPaymentId);
    } catch (err) {
      setError(describeAdminError(err));
    }
  }

  return (
    <div className="app-shell durability-shell">
      <header className="app-header durability-header">
        <div className="app-header__inner">
          <div className="app-brand">
            <span className="app-brand__mark">
              <BankIcon size={18} />
            </span>
            <div>
              <h1 className="app-brand__title">iBanking Durability Testing</h1>
            </div>
          </div>

          <div className="admin-header-actions">
            <a href="/" className="btn btn--secondary btn--sm">
              Payer Portal
            </a>
            <a href="/admin.html" className="btn btn--secondary btn--sm">
              Admin Console
            </a>
            <a
              href="/mailpit/"
              target="_blank"
              rel="noreferrer"
              className="btn btn--secondary btn--sm"
            >
              Mailpit
            </a>
            {token && (
              <button
                type="button"
                className="btn btn--ghost btn--sm admin-lock-btn"
                onClick={handleLock}
              >
                <LogOutIcon size={14} />
                <span>Lock</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="app-main durability-main">
        {!token ? (
          <div className="auth-stage">
            <section className="card admin-unlock-card" aria-label="Unlock durability testing">
              <div className="card-header">
                <h2 className="card-title">Unlock Durability Testing</h2>
              </div>

              {error && (
                <p role="alert" className="alert alert--error">
                  {error}
                </p>
              )}

              <form onSubmit={handleUnlock} className="admin-unlock-form">
                <label className="field">
                  <span className="field-label">ADMIN_API_TOKEN</span>
                  <div className="input-wrap">
                    <span className="input-icon">
                      <LockIcon size={16} />
                    </span>
                    <input
                      className="input input--with-icon input--with-action mono"
                      type={showSecret ? 'text' : 'password'}
                      autoComplete="off"
                      placeholder="Paste ADMIN_API_TOKEN"
                      value={tokenInput}
                      onChange={(e) => setTokenInput(e.target.value)}
                      required
                    />
                    <button
                      type="button"
                      className="input-action"
                      aria-label={showSecret ? 'Hide token' : 'Show token'}
                      onClick={() => setShowSecret((prev) => !prev)}
                    >
                      {showSecret ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
                    </button>
                  </div>
                </label>

                <button type="submit" className="btn btn--primary btn--full" disabled={unlocking}>
                  {unlocking ? 'Unlocking...' : 'Unlock'}
                </button>
              </form>
            </section>
          </div>
        ) : (
          <div className="durability-workspace">
            {/* 1. Compact Failure Scenarios Table */}
            <section className="card durability-card" aria-label="Failure scenarios">
              <div className="durability-section-bar">
                <h2 className="durability-section-title">1. Failure Scenarios</h2>
                <span className="durability-meta mono">
                  Selected: {selectedScenario.id} ({selectedScenario.container})
                </span>
              </div>

              <div className="durability-table-wrap">
                <table className="durability-table">
                  <thead>
                    <tr>
                      <th>ID</th>
                      <th>Scenario</th>
                      <th>Container / Target</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {DURABILITY_SCENARIOS.map((scenario) => {
                      const isSelected = scenario.id === selectedScenario.id;
                      return (
                        <tr
                          key={scenario.id}
                          className={isSelected ? 'durability-row--active' : ''}
                          onClick={() => {
                            setSelectedScenarioId(scenario.id);
                            if (!scenario.datasets.includes(activeDataset)) {
                              void runInspection(token, scenario.datasets[0]!);
                            }
                          }}
                        >
                          <td className="mono">{scenario.id}</td>
                          <td>
                            <strong>{scenario.name}</strong>
                          </td>
                          <td className="mono">{scenario.container}</td>
                          <td>
                            <button
                              type="button"
                              className="btn btn--secondary btn--xs"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedScenarioId(scenario.id);
                                setModalScenario(scenario);
                              }}
                            >
                              Procedure
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            {/* 2. Database Inspection Controls & Query Results */}
            <section className="card durability-card" aria-label="Database inspection">
              <div className="durability-controls">
                <div className="durability-filter-row">
                  <label className="durability-filter-label">
                    <span>Payment ID</span>
                    <input
                      className="input input--compact mono"
                      placeholder="All recent (or paste UUID)"
                      value={paymentIdFilter}
                      onChange={(e) => setPaymentIdFilter(e.target.value)}
                    />
                  </label>

                  {knownPaymentIds.length > 0 && (
                    <select
                      aria-label="Recent payment IDs"
                      className="input input--compact mono durability-select"
                      value={paymentIdFilter}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setPaymentIdFilter(nextId);
                        void runInspection(token, activeDataset, nextId);
                      }}
                    >
                      <option value="">All recent payments</option>
                      {knownPaymentIds.map((id) => (
                        <option key={id} value={id}>
                          {id}
                        </option>
                      ))}
                    </select>
                  )}

                  {paymentIdFilter && (
                    <button
                      type="button"
                      className="btn btn--ghost btn--xs"
                      onClick={() => {
                        setPaymentIdFilter('');
                        void runInspection(token, activeDataset, '');
                      }}
                    >
                      Clear
                    </button>
                  )}

                  <label className="durability-checkbox">
                    <input
                      type="checkbox"
                      checked={showAllDatasets}
                      onChange={(e) => setShowAllDatasets(e.target.checked)}
                    />
                    <span>Show all datasets</span>
                  </label>

                  <button
                    type="button"
                    className="btn btn--secondary btn--xs"
                    disabled={loadingQuery}
                    onClick={() => void runInspection(token, activeDataset)}
                  >
                    <RefreshIcon size={13} />
                    <span>Refresh</span>
                  </button>
                </div>

                {/* Dataset query buttons */}
                <div
                  className="durability-dataset-bar"
                  role="group"
                  aria-label="Inspection queries"
                >
                  {visibleDatasets.map((dataset) => (
                    <button
                      key={dataset}
                      type="button"
                      className={`btn btn--xs ${
                        activeDataset === dataset ? 'btn--primary' : 'btn--secondary'
                      }`}
                      disabled={loadingQuery}
                      onClick={() => void runInspection(token, dataset)}
                    >
                      {DATASET_LABELS[dataset]}
                    </button>
                  ))}
                </div>

                {/* Scenario-specific precision fault / recovery triggers */}
                {(selectedScenario.supportsBarrier || selectedScenario.supportsCallbackReplay) && (
                  <div className="durability-Auxiliary-bar">
                    {selectedScenario.supportsBarrier && (
                      <>
                        <button
                          type="button"
                          className="btn btn--secondary btn--xs"
                          onClick={() => void handleHoldBarrier('journal_entries')}
                        >
                          Lock journal_entries (20s)
                        </button>
                        <button
                          type="button"
                          className="btn btn--secondary btn--xs"
                          onClick={() => void handleHoldBarrier('holds')}
                        >
                          Lock holds (20s)
                        </button>
                        {barrier.active && (
                          <button
                            type="button"
                            className="btn btn--primary btn--xs"
                            onClick={() => void handleReleaseBarrier()}
                          >
                            Release Lock ({barrier.target})
                          </button>
                        )}
                      </>
                    )}

                    {selectedScenario.supportsCallbackReplay && (
                      <>
                        <button
                          type="button"
                          className="btn btn--secondary btn--xs"
                          onClick={() => void handleReplayCallback('duplicate')}
                        >
                          Replay Duplicate Callback
                        </button>
                        <button
                          type="button"
                          className="btn btn--secondary btn--xs"
                          onClick={() => void handleReplayCallback('tampered')}
                        >
                          Replay Tampered Callback
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>

              {error && (
                <p role="alert" className="alert alert--error durability-alert">
                  {error}
                </p>
              )}

              {actionStatus && (
                <p role="status" className="durability-status-line mono">
                  {actionStatus}
                </p>
              )}

              {/* Raw Query Result Table (No prose, no automatic evaluation) */}
              {result && (
                <div className="durability-results">
                  <div className="durability-results__meta mono">
                    <span>dataset: {result.dataset}</span>
                    <span>rows: {result.rows.length}</span>
                    <span>queried_at: {result.queriedAt}</span>
                  </div>

                  <div className="durability-table-wrap">
                    <table className="durability-table durability-table--results mono">
                      <thead>
                        <tr>
                          {result.columns.map((col) => (
                            <th key={col}>{col}</th>
                          ))}
                          {(result.dataset === 'work' || result.dataset === 'notifications') && (
                            <th>action</th>
                          )}
                        </tr>
                      </thead>
                      <tbody>
                        {result.rows.length === 0 ? (
                          <tr>
                            <td colSpan={result.columns.length + 1} className="durability-empty">
                              0 rows
                            </td>
                          </tr>
                        ) : (
                          result.rows.map((row, idx) => {
                            const stalledWorkId =
                              result.dataset === 'work' &&
                              row.status === 'STALLED' &&
                              typeof row.work_id === 'string'
                                ? row.work_id
                                : result.dataset === 'notifications' &&
                                    row.outbox_status === 'STALLED' &&
                                    typeof row.outbox_work_id === 'string'
                                  ? row.outbox_work_id
                                  : null;

                            return (
                              <tr key={idx}>
                                {result.columns.map((col) => {
                                  const val = row[col] ?? null;
                                  return (
                                    <td
                                      key={col}
                                      className={val === null ? 'durability-null' : undefined}
                                    >
                                      {formatCell(val)}
                                    </td>
                                  );
                                })}
                                {(result.dataset === 'work' ||
                                  result.dataset === 'notifications') && (
                                  <td>
                                    {stalledWorkId ? (
                                      <button
                                        type="button"
                                        className="btn btn--primary btn--xs"
                                        onClick={() => void handleRedrive(stalledWorkId)}
                                      >
                                        Re-drive
                                      </button>
                                    ) : (
                                      <span className="durability-null">—</span>
                                    )}
                                  </td>
                                )}
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </section>
          </div>
        )}
      </main>

      {/* Procedure Modal */}
      {modalScenario && (
        <div
          className="durability-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`${modalScenario.id} Procedure`}
          onClick={() => setModalScenario(null)}
        >
          <div className="durability-modal" onClick={(e) => e.stopPropagation()}>
            <div className="durability-modal__head">
              <div>
                <h3 className="durability-modal__title">
                  {modalScenario.id}: {modalScenario.name}
                </h3>
                <div className="durability-modal__sub mono">Target: {modalScenario.container}</div>
              </div>
              <button
                type="button"
                className="btn btn--ghost btn--xs"
                onClick={() => setModalScenario(null)}
              >
                Close
              </button>
            </div>
            <ol className="durability-modal__steps">
              {modalScenario.steps.map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ol>
          </div>
        </div>
      )}
    </div>
  );
}
