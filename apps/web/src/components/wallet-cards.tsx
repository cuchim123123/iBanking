import { computeWalletSummary, formatVnd } from '../lib/format';

export function WalletCards({
  postedBalanceVnd,
  availableBalanceVnd,
  onOpenDetails,
}: {
  postedBalanceVnd: string;
  availableBalanceVnd: string;
  onOpenDetails?: () => void;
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
          <div
            className="wallet-card__actions"
            style={{ display: 'flex', gap: '8px', alignItems: 'center', flexShrink: 0 }}
          >
            {onOpenDetails && (
              <button type="button" className="btn btn--secondary btn--sm" onClick={onOpenDetails}>
                Details
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
