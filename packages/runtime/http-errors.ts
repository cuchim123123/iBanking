import { randomUUID } from 'node:crypto';
import { ArgumentsHost, Catch, HttpException, Logger, type ExceptionFilter } from '@nestjs/common';

export function apiError(status: number, code: string, message: string): HttpException {
  return new HttpException({ code, message }, status);
}

interface ErrorResponse {
  status(status: number): ErrorResponse;
  json(body: unknown): void;
}

interface HttpErrorRequest {
  headers?: Record<string, string | string[] | undefined>;
}

function resolveCorrelationId(request: HttpErrorRequest | undefined): string {
  const raw = request?.headers?.['x-request-id'];
  const candidate = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = candidate?.trim();
  if (trimmed && trimmed.length <= 128 && /^[\x21-\x7e]+$/.test(trimmed)) {
    return trimmed;
  }
  return randomUUID();
}

const DOMAIN_ERROR_NAMES = new Set([
  'DomainInvariantViolation',
  'TuitionLookupDomainViolation',
  'CustomerDomainViolation',
]);

@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  constructor(private readonly shape: 'nested' | 'flat' = 'nested') {}

  catch(error: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const correlationId = resolveCorrelationId(http.getRequest<HttpErrorRequest>());
    let status = 500;
    let code = 'INTERNAL_ERROR';
    let message = 'An internal error occurred';

    if (error instanceof HttpException) {
      status = error.getStatus();
      const details = error.getResponse();
      code = 'HTTP_' + status;
      message = error.message;
      if (
        typeof details === 'object' &&
        details !== null &&
        'code' in details &&
        typeof details.code === 'string'
      ) {
        code = details.code;
      }
      if (
        typeof details === 'object' &&
        details !== null &&
        'message' in details &&
        typeof details.message === 'string'
      ) {
        message = details.message;
      }
    } else if (error instanceof Error && DOMAIN_ERROR_NAMES.has(error.name)) {
      status = 422;
      code = 'DOMAIN_INVARIANT_VIOLATION';
      message = error.message;
    } else {
      Logger.error(
        `Unhandled request failure (${correlationId}): ${error instanceof Error ? error.stack : String(error)}`,
        'HTTP',
      );
    }

    const details = { code, message, correlationId };
    const body = this.shape === 'flat' ? details : { error: details };
    http.getResponse<ErrorResponse>().status(status).json(body);
  }
}
