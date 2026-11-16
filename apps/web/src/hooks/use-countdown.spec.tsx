import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { calculateRemainingSeconds, formatCountdown, useCountdown } from './use-countdown';

function CountdownProbe({ expiresAt, active = true }: { expiresAt?: string; active?: boolean }) {
  const { formatted, isExpired } = useCountdown(expiresAt, active);
  return (
    <output data-testid="countdown">
      {isExpired ? `EXPIRED:${formatted}` : `ACTIVE:${formatted}`}
    </output>
  );
}

describe('useCountdown hook and helpers', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('calculates bounded seconds and formats mm:ss', () => {
    const now = Date.parse('2026-11-15T10:00:00.000Z');
    expect(calculateRemainingSeconds('2026-11-15T10:05:00.000Z', now)).toBe(300);
    expect(calculateRemainingSeconds('2026-11-15T09:59:59.000Z', now)).toBe(0);
    expect(calculateRemainingSeconds('invalid-date', now)).toBe(0);
    expect(calculateRemainingSeconds(undefined, now)).toBe(0);

    expect(formatCountdown(300)).toBe('05:00');
    expect(formatCountdown(65)).toBe('01:05');
    expect(formatCountdown(-4)).toBe('00:00');
  });

  it('ticks down every second and flips to expired cleanly at zero', () => {
    vi.useFakeTimers();
    const base = new Date('2026-11-15T10:00:00.000Z');
    vi.setSystemTime(base);

    render(<CountdownProbe expiresAt="2026-11-15T10:00:02.000Z" />);
    expect(screen.getByTestId('countdown')).toHaveTextContent('ACTIVE:00:02');

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId('countdown')).toHaveTextContent('ACTIVE:00:01');

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId('countdown')).toHaveTextContent('EXPIRED:00:00');
  });
});
