import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { SsePaymentUpdatedPayload } from '@ibanking/contracts/sse';
import type { PaymentTimelineResponse } from '@ibanking/contracts/events';
import {
  describeError,
  getWallet,
  isUnauthorizedError,
  paymentStatus,
  type HistoryEntry,
  type HistoryFilterParams,
  type HistoryStatusFilter,
} from '../api/banking';
import { paymentTimeline } from '../api/banking-timeline';
import { CopyButton } from '../components/copy-button';
import { AlertIcon, CheckIcon, LogOutIcon, SearchIcon } from '../components/icons';
import { StatusBadge, type BadgeTone } from '../components/status-badge';
import { WalletCards } from '../components/wallet-cards';
import type { Session } from '../features/auth/sign-in';
import { PaymentPanel } from '../features/payments/payment-panel';
import { useBankingEvents, type RealtimeStreamMode } from '../hooks/use-banking-events';
import { usePaymentHistory } from '../hooks/use-payment-history';
import { useTuitionLookup } from '../hooks/use-tuition-lookup';
import {
  avatarInitials,
  computeWalletSummary,
  evaluateTuitionCoverage,
  formatVnd,
} from '../lib/format';

function paymentBadge(status?: HistoryEntry['status']): { tone: BadgeTone; label: string } {
  switch (status) {
    case undefined:
    case 'SUCCEEDED':
      return { tone: 'success', label: 'Settled' };
    case 'PENDING_OTP':
      return { tone: 'warning', label: 'Pending OTP' };
    case 'PROCESSING':
    case 'AWAITING_UNIVERSITY':
      return { tone: 'info', label: 'Processing' };
    case 'FAILED':
      return { tone: 'danger', label: 'Failed' };
    case 'EXPIRED':
      return { tone: 'neutral', label: 'Expired' };
  }
}

type PublicPaymentStatusValue = 'PENDING_OTP' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED';

function paymentStatusPill(status: PublicPaymentStatusValue | null): {
  label: string;
  toneClass: string;
} {
  switch (status) {
    case 'SUCCEEDED':
      return { label: 'Succeeded', toneClass: 'tuition-status-pill--paid' };
    case 'PROCESSING':
      return { label: 'Processing', toneClass: 'tuition-status-pill--unpaid' };
    case 'PENDING_OTP':
      return { label: 'Pending OTP', toneClass: 'tuition-status-pill--unpaid' };
    case 'FAILED':
      return { label: 'Failed', toneClass: 'tuition-status-pill--unpaid' };
    case 'EXPIRED':
      return { label: 'Expired', toneClass: 'tuition-status-pill--unpaid' };
    case null:
      return { label: 'Unpaid', toneClass: 'tuition-status-pill--unpaid' };
  }
}

function streamStatusBadge(mode: RealtimeStreamMode): {
  tone: BadgeTone;
  pulse: boolean;
  label: string;
} | null {
  switch (mode) {
    case 'live':
    case 'connecting':
      return null;
    case 'fallback':
      return { tone: 'warning', pulse: false, label: 'Fallback sync' };
  }
}

export function Dashboard({
  session,
  onLogout,
}: {
  session: Session;
  onLogout(reason?: string): void;
}) {
  const [profile] = session.account;
  const [balance, setBalance] = useState(session.account[1]);
  const [studentIdInput, setStudentIdInput] = useState('');
  const [historyQuery, setHistoryQuery] = useState('');
  const [historyMssv, setHistoryMssv] = useState('');
  const [historyStatus, setHistoryStatus] = useState<'' | HistoryStatusFilter>('');
  const [timelines, setTimelines] = useState<Record<string, PaymentTimelineResponse>>({});
  const [expandedTimelineId, setExpandedTimelineId] = useState<string | null>(null);
  const [timelinePendingId, setTimelinePendingId] = useState<string | null>(null);
  const [timelineError, setTimelineError] = useState('');

  // Modals & Navigation state
  const [showDetailsModal, setShowDetailsModal] = useState(false);
  const [showRecentModal, setShowRecentModal] = useState(false);
  const [viewMode, setViewMode] = useState<'main' | 'history'>(() => {
    if (typeof window !== 'undefined' && window.location.pathname === '/history') {
      return 'history';
    }
    return 'main';
  });
  const [paymentPanelState, setPaymentPanelState] = useState<{
    invoiceId: string;
    status: PublicPaymentStatusValue;
  } | null>(null);
  const [statusToast, setStatusToast] = useState<{
    kind: 'success' | 'failure';
    paymentId: string;
    amountVnd: string;
  } | null>(null);

  const syncedSucceededInvoicesRef = useRef<Set<string>>(new Set());
  const toastedPaymentIdsRef = useRef<Set<string>>(new Set());
  const notifyExpired = () => onLogout('Your session has expired. Please sign in again.');

  const {
    tuition,
    completedInvoiceId,
    error: tuitionError,
    pending: tuitionPending,
    lookup,
    refreshPaidTuition,
  } = useTuitionLookup(session.token, notifyExpired);

  const {
    history,
    pending: historyPending,
    error: historyError,
    load: loadHistory,
  } = usePaymentHistory(session.token, notifyExpired);

  useEffect(() => {
    if (!history) return;
    for (const entry of history.items) {
      if (entry.status === 'SUCCEEDED' || entry.status === 'FAILED') {
        toastedPaymentIdsRef.current.add(entry.paymentId);
      }
    }
  }, [history]);

  useEffect(() => {
    if (!statusToast) return;
    const timer = setTimeout(() => {
      setStatusToast(null);
    }, 5_000);
    return () => clearTimeout(timer);
  }, [statusToast]);

  const { streamMode, paymentUpdatesById } = useBankingEvents({
    token: session.token,
    onSessionExpired: (message) => onLogout(message),
    onBalanceUpdated: (payload) => {
      setBalance({
        postedBalanceVnd: payload.postedBalanceVnd,
        availableBalanceVnd: payload.availableBalanceVnd,
      });
    },
    onPaymentUpdated: (payload) => {
      if (
        payload.status === 'FAILED' &&
        payload.failureCode === 'ALREADY_PAID' &&
        payload.releasedHold === true
      ) {
        if (!toastedPaymentIdsRef.current.has(payload.paymentId)) {
          toastedPaymentIdsRef.current.add(payload.paymentId);
          setStatusToast({
            kind: 'failure',
            paymentId: payload.paymentId,
            amountVnd: payload.amountVnd,
          });
        }
        return;
      }
      if (payload.status !== 'SUCCEEDED') return;
      if (!toastedPaymentIdsRef.current.has(payload.paymentId)) {
        toastedPaymentIdsRef.current.add(payload.paymentId);
        setStatusToast({
          kind: 'success',
          paymentId: payload.paymentId,
          amountVnd: payload.amountVnd,
        });
      }
      if (syncedSucceededInvoicesRef.current.has(payload.invoiceId)) return;
      syncedSucceededInvoicesRef.current.add(payload.invoiceId);
      if (
        tuition?.invoice.invoiceId === payload.invoiceId &&
        completedInvoiceId !== payload.invoiceId
      ) {
        void refreshPaidTuition().catch(() => undefined);
      }
      if (history !== null || tuition?.invoice.invoiceId === payload.invoiceId) {
        void loadHistory(buildHistoryFilters());
      }
    },
  });

  function buildHistoryFilters(cursor?: string): HistoryFilterParams {
    const q = historyQuery.trim();
    const mssv = historyMssv.trim().toUpperCase();
    return {
      ...(cursor ? { cursor } : {}),
      ...(q ? { q } : {}),
      ...(mssv ? { mssv } : {}),
      ...(historyStatus ? { status: historyStatus } : {}),
    };
  }

  function showHistory(cursor?: string) {
    return loadHistory(buildHistoryFilters(cursor));
  }

  function applyHistoryFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void loadHistory(buildHistoryFilters());
  }

  function resetHistoryFilters() {
    setHistoryQuery('');
    setHistoryMssv('');
    setHistoryStatus('');
    void loadHistory({});
  }

  useEffect(() => {
    setPaymentPanelState(null);
  }, [tuition?.invoice.invoiceId]);

  function navigateTo(path: '/' | '/history') {
    if (typeof window !== 'undefined' && window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    if (path === '/history') {
      setViewMode('history');
      void loadHistory(buildHistoryFilters());
    } else {
      setViewMode('main');
    }
  }

  useEffect(() => {
    function onPopState() {
      if (typeof window !== 'undefined' && window.location.pathname === '/history') {
        setViewMode('history');
        void loadHistory(buildHistoryFilters());
      } else {
        setViewMode('main');
      }
    }
    window.addEventListener('popstate', onPopState);
    if (typeof window !== 'undefined' && window.location.pathname === '/history') {
      void loadHistory(buildHistoryFilters());
    }
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  async function openRecentModalHandler() {
    setShowRecentModal(true);
    await loadHistory({});
  }

  async function openAllPaymentsPageHandler() {
    setShowRecentModal(false);
    navigateTo('/history');
  }

  async function toggleTimeline(paymentId: string) {
    if (expandedTimelineId === paymentId) {
      setExpandedTimelineId(null);
      return;
    }
    setTimelineError('');
    setExpandedTimelineId(paymentId);
    if (timelines[paymentId]) return;
    setTimelinePendingId(paymentId);
    try {
      const loaded = await paymentTimeline(session.token, paymentId);
      setTimelines((prev) => ({ ...prev, [paymentId]: loaded }));
    } catch (failure) {
      if (isUnauthorizedError(failure)) {
        notifyExpired();
        return;
      }
      setTimelineError(describeError(failure));
    } finally {
      setTimelinePendingId(null);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void lookup(new FormData(event.currentTarget).get('studentId'));
  }

  async function refreshPayment(status: Awaited<ReturnType<typeof paymentStatus>>['status']) {
    const currentInvoiceId = tuition?.invoice.invoiceId;
    if (currentInvoiceId) {
      setPaymentPanelState({ invoiceId: currentInvoiceId, status });
    }
    try {
      if (streamMode !== 'live') {
        setBalance(await getWallet(session.token));
      }
      if (status !== 'SUCCEEDED') return;
      const invoiceId = tuition?.invoice.invoiceId;
      if (invoiceId && syncedSucceededInvoicesRef.current.has(invoiceId)) return;
      if (invoiceId) {
        syncedSucceededInvoicesRef.current.add(invoiceId);
      }
      await refreshPaidTuition();
      await showHistory();
    } catch (failure) {
      if (isUnauthorizedError(failure)) notifyExpired();
    }
  }

  const activeInvoiceUpdate: SsePaymentUpdatedPayload | null = tuition
    ? (Object.values(paymentUpdatesById)
        .filter((item) => item.invoiceId === tuition.invoice.invoiceId)
        .sort((a, b) => Number(BigInt(b.payerSeq) - BigInt(a.payerSeq)))[0] ?? null)
    : null;

  const streamBadge = streamStatusBadge(streamMode);

  const coverage = tuition
    ? evaluateTuitionCoverage(balance.availableBalanceVnd, tuition.invoice.amountVnd)
    : null;

  const livePanelPaymentStatus =
    paymentPanelState && paymentPanelState.invoiceId === tuition?.invoice.invoiceId
      ? paymentPanelState.status
      : null;

  const resolvedPaymentStatus: PublicPaymentStatusValue | null =
    completedInvoiceId === tuition?.invoice.invoiceId
      ? 'SUCCEEDED'
      : (activeInvoiceUpdate?.status ?? livePanelPaymentStatus ?? tuition?.paymentStatus ?? null);

  const resolvedPaymentPill = paymentStatusPill(resolvedPaymentStatus);

  const isPaymentInProgressOrDone =
    resolvedPaymentStatus === 'PROCESSING' || resolvedPaymentStatus === 'SUCCEEDED';

  const walletSummary = computeWalletSummary({
    postedBalanceVnd: balance.postedBalanceVnd,
    availableBalanceVnd: balance.availableBalanceVnd,
  });

  const totalLoadedVnd =
    history?.items
      .filter((entry) => !entry.status || entry.status === 'SUCCEEDED')
      .reduce((sum, entry) => sum + BigInt(entry.amountVnd), 0n) ?? 0n;

  const nearestPayments = (history?.items ?? []).slice(0, 5);

  const renderPaymentItem = (entry: HistoryEntry) => {
    const badge = paymentBadge(entry.status);
    const hasRename =
      Boolean(entry.studentCurrentName) &&
      Boolean(entry.studentName) &&
      entry.studentCurrentName !== entry.studentName;
    const displayStudentName = entry.studentName ?? entry.studentCurrentName ?? null;

    return (
      <li key={entry.paymentId} className="ledger-item">
        <div className="ledger-item__top">
          <div className="ledger-item__left">
            <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
            <time dateTime={entry.postedAt} className="ledger-item__date">
              {new Date(entry.postedAt).toLocaleString()}
            </time>
          </div>
          <strong className="ledger-item__amount">-{formatVnd(BigInt(entry.amountVnd))}</strong>
        </div>

        {(entry.mssv || displayStudentName || entry.faculty || entry.enrollmentStatus) && (
          <div className="ledger-consolidation">
            {entry.mssv && <span className="code-pill mono">{entry.mssv}</span>}
            {displayStudentName && <strong>{displayStudentName}</strong>}
            {hasRename && (
              <span className="ledger-rename-note">
                Current profile: {entry.studentCurrentName}
              </span>
            )}
            {entry.faculty && <span>{entry.faculty}</span>}
            {entry.enrollmentStatus && (
              <StatusBadge tone="neutral">{entry.enrollmentStatus}</StatusBadge>
            )}
          </div>
        )}

        <div className="ledger-item__meta">
          <div className="ledger-id-row">
            <span className="ledger-id-row__label">Payment</span>
            <div className="ledger-id-row__value">
              <code>{entry.paymentId}</code>
              <CopyButton value={entry.paymentId} label="Copy payment ID" />
            </div>
          </div>
          <div className="ledger-id-row">
            <span className="ledger-id-row__label">Invoice</span>
            <div className="ledger-id-row__value">
              <code>{entry.invoiceId}</code>
              <CopyButton value={entry.invoiceId} label="Copy invoice ID" />
            </div>
          </div>
          {entry.journalId && (
            <div className="ledger-id-row">
              <span className="ledger-id-row__label">Journal</span>
              <div className="ledger-id-row__value">
                <code>{entry.journalId}</code>
                <CopyButton value={entry.journalId} label="Copy journal ID" />
              </div>
            </div>
          )}
          <div className="ledger-timeline-toggle">
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              disabled={timelinePendingId === entry.paymentId}
              onClick={() => void toggleTimeline(entry.paymentId)}
            >
              {expandedTimelineId === entry.paymentId ? 'Hide timeline' : 'View timeline'}
            </button>
          </div>
          {expandedTimelineId === entry.paymentId && timelines[entry.paymentId] && (
            <ol className="ledger-timeline" aria-label={`Timeline for payment ${entry.paymentId}`}>
              {(timelines[entry.paymentId].mssv ||
                timelines[entry.paymentId].tuitionStatus ||
                timelines[entry.paymentId].enrichmentSource) && (
                <li className="ledger-timeline__summary">
                  {timelines[entry.paymentId].mssv && (
                    <span className="mono">MSSV {timelines[entry.paymentId].mssv}</span>
                  )}
                  {timelines[entry.paymentId].studentName && (
                    <span>Beneficiary: {timelines[entry.paymentId].studentName}</span>
                  )}
                  {timelines[entry.paymentId].faculty && (
                    <span>Faculty: {timelines[entry.paymentId].faculty}</span>
                  )}
                  {timelines[entry.paymentId].tuitionStatus && (
                    <span>Tuition: {timelines[entry.paymentId].tuitionStatus}</span>
                  )}
                  {timelines[entry.paymentId].enrichmentSource && (
                    <span>Source: {timelines[entry.paymentId].enrichmentSource}</span>
                  )}
                </li>
              )}
              {timelines[entry.paymentId].steps.map((step, index) => (
                <li
                  key={`${step.stepType}-${step.occurredAt}-${index}`}
                  className="ledger-timeline__step"
                >
                  <div className="ledger-timeline__head">
                    <strong>{step.title}</strong>
                    <time dateTime={step.occurredAt}>
                      {new Date(step.occurredAt).toLocaleString()}
                    </time>
                  </div>
                  <p className="ledger-timeline__detail">{step.detail}</p>
                </li>
              ))}
            </ol>
          )}
          {expandedTimelineId === entry.paymentId && timelineError && (
            <p role="alert" className="alert alert--error">
              {timelineError}
            </p>
          )}
        </div>
      </li>
    );
  };

  return (
    <div className="dashboard">
      {statusToast && (
        <div
          className={`toast-top-center${statusToast.kind === 'failure' ? ' toast-top-center--danger' : ''}`}
          role="status"
          aria-live="polite"
        >
          <span className="toast-top-center__icon" aria-hidden="true">
            {statusToast.kind === 'failure' ? <AlertIcon size={15} /> : <CheckIcon size={15} />}
          </span>
          {statusToast.kind === 'failure' ? (
            <span>Payment failed — Held funds released</span>
          ) : (
            <span>
              Payment succeeded ·{' '}
              <strong className="tabular">{formatVnd(statusToast.amountVnd)}</strong>
            </span>
          )}
        </div>
      )}

      <section aria-label="Account" className="account-section" data-stream-mode={streamMode}>
        <div className="account-banner">
          <div className="account-identity">
            <span className="account-avatar" aria-hidden="true">
              {avatarInitials(profile.fullName)}
            </span>
            <div>
              <h2 className="account-name">{profile.fullName}</h2>
              <p className="account-meta">
                {profile.email} · {profile.phone}
              </p>
            </div>
          </div>

          <div className="account-actions">
            {streamBadge && (
              <StatusBadge tone={streamBadge.tone} pulse={streamBadge.pulse}>
                {streamBadge.label}
              </StatusBadge>
            )}
            <button type="button" className="btn btn--ghost" onClick={() => onLogout()}>
              <LogOutIcon size={15} />
              <span>Sign out</span>
            </button>
          </div>
        </div>

        <WalletCards
          postedBalanceVnd={balance.postedBalanceVnd}
          availableBalanceVnd={balance.availableBalanceVnd}
          onOpenDetails={() => setShowDetailsModal(true)}
        />
      </section>

      {/* Account Details Modal */}
      {showDetailsModal && (
        <div className="modal-backdrop" onClick={() => setShowDetailsModal(false)}>
          <div
            className="modal-dialog"
            role="dialog"
            aria-label="Account details"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-dialog__head">
              <h3 className="modal-dialog__title">Account &amp; Balance Details</h3>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => setShowDetailsModal(false)}
              >
                ✕
              </button>
            </div>

            <div className="modal-dialog__body">
              <div className="details-grid">
                <div className="details-cell">
                  <span className="details-cell__label">Available balance</span>
                  <span className="details-cell__value tabular">
                    Available balance: {formatVnd(walletSummary.available)}
                  </span>
                </div>
                <div className="details-cell">
                  <span className="details-cell__label">Posted balance</span>
                  <span className="details-cell__value tabular">
                    Posted balance: {formatVnd(walletSummary.posted)}
                  </span>
                </div>
                <div className="details-cell">
                  <span className="details-cell__label">Held funds</span>
                  <span className="details-cell__value tabular">
                    Held funds: {formatVnd(walletSummary.held)}
                  </span>
                </div>
                <div className="details-cell">
                  <span className="details-cell__label">Reservation status</span>
                  <span className="details-cell__value">
                    <StatusBadge
                      tone={walletSummary.hasHold ? 'warning' : 'neutral'}
                      pulse={walletSummary.hasHold}
                    >
                      {walletSummary.hasHold ? 'Active holds' : 'Clear'}
                    </StatusBadge>
                  </span>
                </div>
              </div>

              <div className="details-cell" style={{ marginTop: '4px' }}>
                <span className="details-cell__label">Account owner</span>
                <span className="details-cell__value" style={{ fontSize: '0.85rem' }}>
                  {profile.fullName} ({profile.email})
                </span>
              </div>
            </div>

            <div className="modal-dialog__footer">
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                onClick={() => setShowDetailsModal(false)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 5 Nearest Payments Modal */}
      {showRecentModal && (
        <div className="modal-backdrop" onClick={() => setShowRecentModal(false)}>
          <div
            className="modal-dialog modal-dialog--wide"
            role="dialog"
            aria-label="Recent payments"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-dialog__head">
              <div>
                <h3 className="modal-dialog__title">Recent Payments (5 Nearest)</h3>
                <span className="field-hint" style={{ marginTop: '2px', display: 'block' }}>
                  Most recent settled or processing transactions
                </span>
              </div>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => setShowRecentModal(false)}
              >
                ✕
              </button>
            </div>

            <div className="modal-dialog__body">
              {historyPending ? (
                <div className="history-empty">
                  <span className="spinner" aria-hidden="true" />
                  <p>Loading recent payments...</p>
                </div>
              ) : nearestPayments.length > 0 ? (
                <ul className="ledger-list">{nearestPayments.map(renderPaymentItem)}</ul>
              ) : (
                <div className="history-empty">
                  <p>No payment records found.</p>
                </div>
              )}
            </div>

            <div className="modal-dialog__footer">
              <button
                type="button"
                className="btn btn--primary btn--sm"
                onClick={() => {
                  setShowRecentModal(false);
                  void openAllPaymentsPageHandler();
                }}
              >
                View transaction history
              </button>
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                onClick={() => setShowRecentModal(false)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {viewMode === 'history' ? (
        /* Dedicated Full Paginated Payment History View */
        <section aria-label="Transaction history" className="card history-card">
          <div className="history-view-header">
            <div>
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                onClick={() => navigateTo('/')}
                style={{ marginBottom: '8px' }}
              >
                ← Back to Dashboard
              </button>
              <h2 className="card-title">All Payment Transactions</h2>
            </div>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              disabled={historyPending}
              onClick={() => void showHistory()}
            >
              {historyPending && <span className="spinner" aria-hidden="true" />}
              <span>Refresh</span>
            </button>
          </div>

          <form className="history-filters" onSubmit={applyHistoryFilters}>
            <input
              className="input"
              aria-label="Search payment history"
              placeholder="Search MSSV, name, or ID"
              value={historyQuery}
              onChange={(e) => setHistoryQuery(e.target.value)}
            />
            <input
              className="input mono"
              aria-label="Filter history by MSSV"
              placeholder="MSSV"
              value={historyMssv}
              onChange={(e) => setHistoryMssv(e.target.value)}
            />
            <select
              className="input"
              aria-label="Filter history by status"
              value={historyStatus}
              onChange={(e) => setHistoryStatus(e.target.value as '' | HistoryStatusFilter)}
            >
              <option value="">All statuses</option>
              <option value="SUCCEEDED">Settled</option>
              <option value="PROCESSING">Processing</option>
              <option value="AWAITING_UNIVERSITY">Awaiting university</option>
              <option value="PENDING_OTP">Pending OTP</option>
              <option value="FAILED">Failed</option>
              <option value="EXPIRED">Expired</option>
            </select>
            <div className="history-filters__actions">
              <button
                type="submit"
                className="btn btn--secondary btn--sm"
                disabled={historyPending}
              >
                Filter
              </button>
              {(historyQuery || historyMssv || historyStatus) && (
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  disabled={historyPending}
                  onClick={resetHistoryFilters}
                >
                  Clear
                </button>
              )}
            </div>
          </form>

          {history &&
            (history.items.length ? (
              <>
                <div className="history-summary">
                  <span>
                    Showing <strong>{history.items.length}</strong>{' '}
                    {history.items.length === 1 ? 'payment' : 'payments'}
                  </span>
                  <strong className="tabular">{formatVnd(totalLoadedVnd)}</strong>
                </div>
                <ul className="ledger-list">{history.items.map(renderPaymentItem)}</ul>
              </>
            ) : (
              <div className="history-empty">
                <p>
                  {historyQuery || historyMssv || historyStatus
                    ? 'No matching tuition payments found.'
                    : 'No completed tuition payments.'}
                </p>
              </div>
            ))}

          {history?.nextCursor && (
            <button
              type="button"
              className="btn btn--ghost btn--full"
              disabled={historyPending}
              onClick={() => void showHistory(history.nextCursor ?? undefined)}
              style={{ marginTop: '12px' }}
            >
              Load more
            </button>
          )}

          {historyError && (
            <p role="alert" className="alert alert--error">
              {historyError}
            </p>
          )}
        </section>
      ) : (
        /* Main View */
        <div className="dashboard-grid">
          <div className="workspace-primary">
            <form onSubmit={submit} className="card lookup-form">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Tuition lookup</h2>
                  <p className="card-subtitle">Query fee status by student ID (MSSV).</p>
                </div>
              </div>

              <div className="field">
                <label htmlFor="student-id-input" className="field-label">
                  Student ID (MSSV)
                </label>
                <div className="lookup-row">
                  <div className="input-wrap">
                    <span className="input-icon">
                      <SearchIcon size={16} />
                    </span>
                    <input
                      id="student-id-input"
                      name="studentId"
                      className={`input input--with-icon${studentIdInput ? ' input--with-action' : ''}`}
                      value={studentIdInput}
                      onChange={(event) => setStudentIdInput(event.target.value)}
                      placeholder="e.g. DEMO001"
                      maxLength={64}
                      required
                    />
                    {studentIdInput && (
                      <button
                        type="button"
                        className="input-action"
                        aria-label="Clear student input"
                        onClick={() => setStudentIdInput('')}
                      >
                        ×
                      </button>
                    )}
                  </div>

                  <button type="submit" className="btn btn--primary" disabled={tuitionPending}>
                    {tuitionPending && <span className="spinner" aria-hidden="true" />}
                    <span>{tuitionPending ? 'Looking up…' : 'Look up tuition'}</span>
                  </button>
                </div>
              </div>

              {tuitionError && (
                <p role="alert" className="alert alert--error">
                  {tuitionError}
                </p>
              )}
            </form>

            {tuition && (
              <section aria-label="Tuition result" aria-live="polite" className="card tuition-card">
                <div className="tuition-header">
                  <div>
                    <span className="field-hint">Verified University Obligation</span>
                    <h3 className="tuition-student-name">
                      {tuition.student.fullName} ({tuition.student.studentId})
                    </h3>
                  </div>
                  <div className="tuition-status-group">
                    <p
                      className={`tuition-status-pill ${
                        tuition.invoice.status === 'PAID'
                          ? 'tuition-status-pill--paid'
                          : 'tuition-status-pill--unpaid'
                      }`}
                    >
                      Tuition Status: {tuition.invoice.status === 'PAID' ? 'Paid' : 'Unpaid'}
                    </p>
                    <p className={`tuition-status-pill ${resolvedPaymentPill.toneClass}`}>
                      Payment Status: {resolvedPaymentPill.label}
                    </p>
                  </div>
                </div>

                <div className="invoice-box">
                  <p className="tuition-amount">
                    Tuition:{' '}
                    <strong className="tuition-amount__value">
                      {formatVnd(BigInt(tuition.invoice.amountVnd))}
                    </strong>
                  </p>
                  <div className="invoice-meta">
                    <span className="invoice-meta__label">Invoice ID</span>
                    <div className="invoice-meta__id-row">
                      <code className="code-pill">{tuition.invoice.invoiceId}</code>
                      <CopyButton value={tuition.invoice.invoiceId} label="Copy invoice ID" />
                    </div>
                  </div>
                </div>

                {tuition.invoice.status === 'UNPAID' &&
                  coverage &&
                  !coverage.canAfford &&
                  !isPaymentInProgressOrDone && (
                    <div className="coverage-strip coverage-strip--short">
                      <span>Insufficient available balance for full tuition payment.</span>
                      <strong className="tabular">
                        Shortfall: {formatVnd(coverage.shortfall)}
                      </strong>
                    </div>
                  )}

                {completedInvoiceId === tuition.invoice.invoiceId && (
                  <p role="status" className="alert alert--success">
                    Payment succeeded.
                  </p>
                )}

                {tuition.invoice.status === 'UNPAID' && (
                  <PaymentPanel
                    key={tuition.invoice.invoiceId}
                    token={session.token}
                    invoiceId={tuition.invoice.invoiceId}
                    studentId={tuition.student.studentId}
                    onStatus={refreshPayment}
                    onSessionExpired={notifyExpired}
                    ssePaymentUpdate={activeInvoiceUpdate}
                    fallbackSync={streamMode === 'fallback'}
                  />
                )}
              </section>
            )}
          </div>

          <div className="workspace-secondary">
            {/* Compact Transactions Card */}
            <section aria-label="Transaction history" className="card history-card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Transaction history</h2>
                  <p className="card-subtitle">Tuition payments &amp; settlements</p>
                </div>
              </div>

              <div className="transactions-actions-row">
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={() => void openRecentModalHandler()}
                >
                  View
                </button>
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
