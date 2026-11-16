const vndFormatter = new Intl.NumberFormat('vi-VN', {
  style: 'currency',
  currency: 'VND',
});

/**
 * Formats integer VND balances/amounts using canonical vi-VN currency grouping without floating point arithmetic.
 */
export function formatVnd(amount: string | bigint): string {
  return vndFormatter.format(typeof amount === 'bigint' ? amount : BigInt(amount));
}

export type WalletSummary = {
  posted: bigint;
  available: bigint;
  held: bigint;
  hasHold: boolean;
};

/**
 * Derives posted, available, and dynamically held/reserved funds from Banking wallet balances.
 */
export function computeWalletSummary(balance: {
  postedBalanceVnd: string;
  availableBalanceVnd: string;
}): WalletSummary {
  const posted = BigInt(balance.postedBalanceVnd);
  const available = BigInt(balance.availableBalanceVnd);
  const held = posted >= available ? posted - available : 0n;
  return {
    posted,
    available,
    held,
    hasHold: held > 0n,
  };
}

/**
 * Computes client-side balance coverage for an unpaid tuition invoice before OTP initiation.
 */
export function evaluateTuitionCoverage(
  availableBalanceVnd: string,
  invoiceAmountVnd: string,
): { canAfford: boolean; shortfall: bigint; remainingAfter: bigint } {
  const available = BigInt(availableBalanceVnd);
  const amount = BigInt(invoiceAmountVnd);
  if (available >= amount) {
    return { canAfford: true, shortfall: 0n, remainingAfter: available - amount };
  }
  return { canAfford: false, shortfall: amount - available, remainingAfter: 0n };
}

/**
 * Extracts compact uppercase initials (up to 2 characters) for an account avatar badge.
 */
export function avatarInitials(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'IB';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}
