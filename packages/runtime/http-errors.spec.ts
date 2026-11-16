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

  it('maps database timeouts and transient connectivity outages cleanly to HTTP 503', () => {
    const filter = new ApiErrorFilter('nested');
    const timeoutRun = hostWith({ 'x-request-id': 'req-timeout-1' });
    filter.catch(
      Object.assign(new Error('canceling statement due to statement timeout'), {
        code: 'P2010',
        meta: { code: '57014' },
      }),
      timeoutRun.host,
    );
    expect(timeoutRun.getResult()).toEqual({
      statusCode: 503,
      body: {
        error: {
          code: 'DATABASE_TIMEOUT',
          message: 'Database request timed out',
          correlationId: 'req-timeout-1',
        },
      },
    });

    const outageRun = hostWith({ 'x-request-id': 'req-down-2' });
    filter.catch(
      Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
      outageRun.host,
    );
    expect(outageRun.getResult()).toEqual({
      statusCode: 503,
      body: {
        error: {
          code: 'DEPENDENCY_UNAVAILABLE',
          message: 'Database temporarily unavailable',
          correlationId: 'req-down-2',
        },
      },
    });
  });
});
