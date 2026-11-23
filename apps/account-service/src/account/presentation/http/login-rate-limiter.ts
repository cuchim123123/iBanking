import { Injectable } from '@nestjs/common';

export interface LoginRateLimitRequest {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
}

const LOGIN_WINDOW_MS = 60_000;
const LOGIN_MAX_ATTEMPTS = 10;
const MAX_RATE_LIMIT_KEYS = 2_000;

@Injectable()
export class LoginRateLimiter {
  private readonly loginAttempts = new Map<string, number[]>();

  /**
   * Checks and records a login attempt; returns true when within budget, false when throttled.
   */
  consumeAttempt(username: string, req?: LoginRateLimitRequest, now = Date.now()): boolean {
    for (const key of this.buildKeys(username, req)) {
      const timestamps = (this.loginAttempts.get(key) ?? []).filter(
        (ts) => now - ts < LOGIN_WINDOW_MS,
      );
      if (timestamps.length >= LOGIN_MAX_ATTEMPTS) {
        this.loginAttempts.set(key, timestamps);
        return false;
      }
      timestamps.push(now);
      if (!this.loginAttempts.has(key) && this.loginAttempts.size >= MAX_RATE_LIMIT_KEYS) {
        const oldestKey = this.loginAttempts.keys().next().value;
        if (oldestKey !== undefined) {
          this.loginAttempts.delete(oldestKey);
        }
      }
      this.loginAttempts.set(key, timestamps);
    }
    return true;
  }

  clearAttempts(username: string, req?: LoginRateLimitRequest): void {
    for (const key of this.buildKeys(username, req)) {
      this.loginAttempts.delete(key);
    }
  }

  private resolveClientIp(req?: LoginRateLimitRequest): string {
    const forwarded = req?.headers?.['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
      return forwarded.split(',')[0]!.trim();
    }
    return req?.ip ?? 'unknown';
  }

  private buildKeys(username: string, req?: LoginRateLimitRequest): string[] {
    const normalizedUser = username.trim().toLowerCase();
    const clientIp = this.resolveClientIp(req);
    return [`user:${normalizedUser}`, `ip-user:${clientIp}:${normalizedUser}`];
  }
}
