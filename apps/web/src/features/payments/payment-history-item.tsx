import type { PaymentTimelineResponse } from '@ibanking/contracts/events';
import type { HistoryEntry } from '../../api/banking';
import { CopyButton } from '../../components/copy-button';
import { StatusBadge, type BadgeTone } from '../../components/status-badge';
import { formatVnd } from '../../lib/format';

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

export function PaymentHistoryItem({
  entry,
  expanded,
  pending,
  timeline,
  error,
  onToggle,
}: {
  entry: HistoryEntry;
  expanded: boolean;
  pending: boolean;
  timeline: PaymentTimelineResponse | null;
  error: string;
  onToggle(): void;
}) {
  const badge = paymentBadge(entry.status);
  const hasRename =
    Boolean(entry.studentCurrentName) &&
    Boolean(entry.studentName) &&
    entry.studentCurrentName !== entry.studentName;
  const displayStudentName = entry.studentName ?? entry.studentCurrentName ?? null;

  return (
    <li className="ledger-item">
      <div className="ledger-item__top">
        <div className="ledger-item__left">
          <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
          <time dateTime={entry.postedAt} className="ledger-item__date">
            {new Date(entry.postedAt).toLocaleString()}
          </time>
        </div>
        <strong className="ledger-item__amount">
          {(!entry.status || entry.status === 'SUCCEEDED') && '-'}
          {formatVnd(BigInt(entry.amountVnd))}
        </strong>
      </div>

      {(entry.mssv || displayStudentName || entry.faculty || entry.enrollmentStatus) && (
        <div className="ledger-consolidation">
          {entry.mssv && <span className="code-pill mono">{entry.mssv}</span>}
          {displayStudentName && <strong>{displayStudentName}</strong>}
          {hasRename && (
            <span className="ledger-rename-note">Current profile: {entry.studentCurrentName}</span>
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
            disabled={pending}
            onClick={onToggle}
          >
            {expanded ? 'Hide timeline' : 'View timeline'}
          </button>
        </div>
        {expanded && timeline && (
          <ol className="ledger-timeline" aria-label={`Timeline for payment ${entry.paymentId}`}>
            {(timeline.mssv || timeline.tuitionStatus || timeline.enrichmentSource) && (
              <li className="ledger-timeline__summary">
                {timeline.mssv && <span className="mono">MSSV {timeline.mssv}</span>}
                {timeline.studentName && <span>Beneficiary: {timeline.studentName}</span>}
                {timeline.faculty && <span>Faculty: {timeline.faculty}</span>}
                {timeline.tuitionStatus && <span>Tuition: {timeline.tuitionStatus}</span>}
                {timeline.enrichmentSource && <span>Source: {timeline.enrichmentSource}</span>}
              </li>
            )}
            {timeline.steps.map((step, index) => (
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
        {expanded && error && (
          <p role="alert" className="alert alert--error">
            {error}
          </p>
        )}
      </div>
    </li>
  );
}
