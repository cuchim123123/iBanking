import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { SERVICE_CONFIG, type ServiceConfig } from './config';
import { apiError } from './http-errors';
import { validPartnerToken } from './partner-identity';

interface AdminHttpRequest {
  headers?: { authorization?: string };
}

/**
 * Guards own-service `/admin` endpoints using the configured `ADMIN_API_TOKEN` bearer secret.
 */
@Injectable()
export class AdminAuthGuard implements CanActivate {
  constructor(@Inject(SERVICE_CONFIG) private readonly config: ServiceConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const token = this.config.ADMIN_API_TOKEN;
    if (!token) {
      throw apiError(403, 'ADMIN_DISABLED', 'Admin endpoints are disabled');
    }
    const request = context.switchToHttp().getRequest<AdminHttpRequest>();
    if (!validPartnerToken(request.headers?.authorization, token)) {
      throw apiError(401, 'UNAUTHENTICATED', 'Valid admin credentials required');
    }
    return true;
  }
}
