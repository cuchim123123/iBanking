import { useEffect, useState } from 'react';

/**
 * Computes whole remaining seconds until an ISO timestamp relative to `nowMs`.
 */
export function calculateRemainingSeconds(expiresAtIso: string | undefined, nowMs: number): number {
  if (!expiresAtIso) return 0;
  const expiresMs = Date.parse(expiresAtIso);
  if (Number.isNaN(expiresMs)) return 0;
  return Math.max(0, Math.ceil((expiresMs - nowMs) / 1000));
}

/**
 * Formats a non-negative second count as `mm:ss`.
 */
export function formatCountdown(remainingSeconds: number): string {
  const clamped = Math.max(0, Math.floor(remainingSeconds));
  const minutes = Math.floor(clamped / 60);
  const seconds = clamped % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Live 1-second countdown timer bound to an OTP expiration ISO timestamp.
 */
export function useCountdown(
  expiresAtIso: string | undefined,
  active = true,
): { remainingSeconds: number; isExpired: boolean; formatted: string } {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const remainingSeconds = calculateRemainingSeconds(expiresAtIso, nowMs);
  const isTicking = active && Boolean(expiresAtIso) && remainingSeconds > 0;

  useEffect(() => {
    setNowMs(Date.now());
  }, [expiresAtIso, active]);

  useEffect(() => {
    if (!isTicking) return;
    const intervalId = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(intervalId);
  }, [isTicking]);

  return {
    remainingSeconds,
    isExpired: remainingSeconds === 0,
    formatted: formatCountdown(remainingSeconds),
  };
}
