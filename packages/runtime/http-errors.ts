import { ArgumentsHost, Catch, HttpException, Logger, type ExceptionFilter } from '@nestjs/common';
import { uuidv7 } from '@ibanking/contracts';
import {
  getDatabaseErrorCode,
  isDatabaseTimeoutError,
  isTransientDatabaseError,
} from './db-errors';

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
  return uuidv7();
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

    const dbCode = getDatabaseErrorCode(error);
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
    } else if (dbCode === 'P0F01') {
      status = 403;
      code = 'FIXTURE_ONLY';
      message = 'This operation requires a disposable fixture database';
    } else if (dbCode === 'P0F02') {
      status = 409;
      code = 'FINANCIAL_RECORD_PROTECTED';
      message = 'The operation would modify protected financial records';
    } else if (isDatabaseTimeoutError(error)) {
      status = 503;
      code = 'DATABASE_TIMEOUT';
      message = 'Database request timed out';
      Logger.warn(
        `Database timeout (${correlationId}, code=${getDatabaseErrorCode(error) ?? 'timeout'})`,
        'HTTP',
      );
    } else if (isTransientDatabaseError(error)) {
      status = 503;
      code = 'DEPENDENCY_UNAVAILABLE';
      message = 'Database temporarily unavailable';
      Logger.warn(
        `Database unavailable (${correlationId}, code=${getDatabaseErrorCode(error) ?? 'unknown'})`,
        'HTTP',
      );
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
