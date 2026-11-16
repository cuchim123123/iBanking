import type { ReactNode } from 'react';

export type BadgeTone = 'neutral' | 'info' | 'warning' | 'success' | 'danger';

export function StatusBadge({
  tone = 'neutral',
  pulse = false,
  children,
}: {
  tone?: BadgeTone;
  pulse?: boolean;
  children: ReactNode;
}) {
  return (
    <span className={`status-badge status-badge--${tone}${pulse ? ' status-badge--pulse' : ''}`}>
      <span className="status-badge__dot" aria-hidden="true" />
      {children}
    </span>
  );
}
