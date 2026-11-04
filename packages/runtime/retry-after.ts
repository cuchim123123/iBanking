export class RetryLater extends Error {
  constructor(readonly delayMs: number) {
    super('Partner requested delayed retry');
  }
}

export function retryAfterMs(response: Response): number | undefined {
  const value = response.headers.get('retry-after')?.trim();
  if (!value) return undefined;
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(delay) ? Math.max(0, delay) : undefined;
}

export function checkRetryAfter(response: Response): void {
  if (response.status !== 429 && response.status !== 503) return;
  const delay = retryAfterMs(response);
  if (delay !== undefined) throw new RetryLater(delay);
}
