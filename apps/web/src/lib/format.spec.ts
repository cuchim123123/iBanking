import { describe, expect, it } from 'vitest';
import { avatarInitials, computeWalletSummary, evaluateTuitionCoverage, formatVnd } from './format';

describe('Web formatting and wallet helpers', () => {
  it('formats VND integer strings and bigints accurately', () => {
    expect(formatVnd('800000')).toMatch(/800\.000/);
    expect(formatVnd(12500000n)).toMatch(/12\.500\.000/);
  });

  it('computes held/reserved funds cleanly when posted exceeds available balance', () => {
    expect(
      computeWalletSummary({ postedBalanceVnd: '1000000', availableBalanceVnd: '200000' }),
    ).toEqual({
      posted: 1000000n,
      available: 200000n,
      held: 800000n,
      hasHold: true,
    });

    expect(
      computeWalletSummary({ postedBalanceVnd: '200000', availableBalanceVnd: '200000' }),
    ).toEqual({
      posted: 200000n,
      available: 200000n,
      held: 0n,
      hasHold: false,
    });
  });

  it('evaluates client-side tuition coverage and shortfall without floating-point math', () => {
    expect(evaluateTuitionCoverage('1000000', '800000')).toEqual({
      canAfford: true,
      shortfall: 0n,
      remainingAfter: 200000n,
    });

    expect(evaluateTuitionCoverage('500000', '800000')).toEqual({
      canAfford: false,
      shortfall: 300000n,
      remainingAfter: 0n,
    });
  });

  it('derives compact uppercase initials for profile avatars', () => {
    expect(avatarInitials('Demo Payer')).toBe('DP');
    expect(avatarInitials('Nguyen Van An')).toBe('NA');
    expect(avatarInitials('Demo')).toBe('DE');
    expect(avatarInitials('   ')).toBe('IB');
  });
});
