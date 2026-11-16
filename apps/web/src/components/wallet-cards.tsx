import { computeWalletSummary, formatVnd } from '../lib/format';
import { StatusBadge } from './status-badge';

export function WalletCards({
  postedBalanceVnd,
  availableBalanceVnd,
}: {
  postedBalanceVnd: string;
  availableBalanceVnd: string;
}) {
  const summary = computeWalletSummary({ postedBalanceVnd, availableBalanceVnd });

  return (
    <div className="wallet-grid">
      <div className="wallet-card wallet-card--primary">
        <div className="wallet-card__top">
          <p className="wallet-card__reading">
            Available balance:{' '}
            <strong className="wallet-card__amount">{formatVnd(summary.available)}</strong>
          </p>
          <StatusBadge tone="info">Spendable</StatusBadge>
        </div>
        <p className="wallet-card__caption">Ready for immediate tuition holds and settlement</p>
      </div>

      <div className="wallet-card">
        <div className="wallet-card__top">
          <p className="wallet-card__reading">
            Posted balance:{' '}
            <strong className="wallet-card__amount">{formatVnd(summary.posted)}</strong>
          </p>
          <StatusBadge tone="neutral">Ledger</StatusBadge>
        </div>
        <p className="wallet-card__caption">Authoritative settled account balance</p>
      </div>

      <div className={`wallet-card${summary.hasHold ? ' wallet-card--held' : ''}`}>
        <div className="wallet-card__top">
          <p className="wallet-card__reading">
            Held funds: <strong className="wallet-card__amount">{formatVnd(summary.held)}</strong>
          </p>
          <StatusBadge tone={summary.hasHold ? 'warning' : 'neutral'} pulse={summary.hasHold}>
            {summary.hasHold ? 'Reserved' : 'Clear'}
          </StatusBadge>
        </div>
        <p className="wallet-card__caption">
          {summary.hasHold
            ? 'Reserved awaiting University settlement finality'
            : 'No funds currently locked in pending settlement'}
        </p>
      </div>
    </div>
  );
}
