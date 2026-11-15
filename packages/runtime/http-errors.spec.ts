import type { ArgumentsHost } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { ApiErrorFilter, apiError } from './http-errors';

function hostWith(requestHeaders: Record<string, string | string[] | undefined>) {
  let statusCode = 0;
  let body: unknown;
  const response = {
    status(code: number) {
      statusCode = code;
      return response;
    },
    json(payload: unknown) {
      body = payload;
    },
  };

  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ headers: requestHeaders }),
      getResponse: () => response,
    }),
  } as unknown as ArgumentsHost;

  return { host, getResult: () => ({ statusCode, body }) };
}

describe('ApiErrorFilter correlation ID propagation', () => {
  it('reuses valid inbound X-Request-ID from gateway headers', () => {
    const filter = new ApiErrorFilter('nested');
    const { host, getResult } = hostWith({ 'x-request-id': 'req-edge-12345' });

    filter.catch(apiError(503, 'DEPENDENCY_UNAVAILABLE', 'University unavailable'), host);

    expect(getResult()).toEqual({
      statusCode: 503,
      body: {
        error: {
          code: 'DEPENDENCY_UNAVAILABLE',
          message: 'University unavailable',
          correlationId: 'req-edge-12345',
        },
      },
    });
  });

  it('generates a UUID correlationId when X-Request-ID is missing or malformed', () => {
    const filter = new ApiErrorFilter('flat');
    const { host, getResult } = hostWith({ 'x-request-id': 'bad header\nvalue' });

    filter.catch(apiError(401, 'UNAUTHENTICATED', 'Sign in'), host);
    const result = getResult();

    expect(result.statusCode).toBe(401);
    expect((result.body as { correlationId: string }).correlationId).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('maps domain invariant violation errors across bounded contexts to HTTP 422 instead of 500', () => {
    for (const name of [
      'DomainInvariantViolation',
      'TuitionLookupDomainViolation',
      'CustomerDomainViolation',
    ]) {
      const filter = new ApiErrorFilter('nested');
      const { host, getResult } = hostWith({});
      const error = new Error('Invariant violated');
      error.name = name;

      filter.catch(error, host);

      expect(getResult()).toMatchObject({
        statusCode: 422,
        body: {
          error: {
            code: 'DOMAIN_INVARIANT_VIOLATION',
            message: 'Invariant violated',
          },
        },
      });
    }
  });
});
