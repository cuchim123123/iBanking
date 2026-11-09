import { randomUUID } from 'node:crypto';
import { ArgumentsHost, Catch, HttpException, Logger, type ExceptionFilter } from '@nestjs/common';

export function apiError(status: number, code: string, message: string): HttpException {
  return new HttpException({ code, message }, status);
}

interface ErrorResponse {
  status(status: number): ErrorResponse;
  json(body: unknown): void;
}

@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  constructor(private readonly shape: 'nested' | 'flat' = 'nested') {}

  catch(error: unknown, host: ArgumentsHost): void {
    const correlationId = randomUUID();
    let status = 500;
    let code = 'INTERNAL_ERROR';
    let message = 'An internal error occurred';

    if (error instanceof HttpException) {
      status = error.getStatus();
      const details = error.getResponse();
      code = 'HTTP_' + status;
      message = error.message;
      if (typeof details === 'object' && details !== null && 'code' in details && typeof details.code === 'string') {
        code = details.code;
      }
      if (typeof details === 'object' && details !== null && 'message' in details && typeof details.message === 'string') {
        message = details.message;
      }
    } else if (error instanceof Error && error.name === 'DomainInvariantViolation') {
      status = 422;
      code = 'DOMAIN_INVARIANT_VIOLATION';
      message = error.message;
    } else {
      Logger.error(`Unhandled request failure (${correlationId}): ${error instanceof Error ? error.stack : String(error)}`, 'HTTP');
    }

    const details = { code, message, correlationId };
    const body = this.shape === 'flat' ? details : { error: details };
    host.switchToHttp().getResponse<ErrorResponse>().status(status).json(body);
  }
}
