import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { SERVICE_CONFIG, type StudentConfig } from '@ibanking/runtime/config';
import { apiError } from '@ibanking/runtime/http-errors';
import { validPartnerToken } from '@ibanking/runtime/partner-identity';

interface PartnerHttpRequest {
  headers?: { authorization?: string };
}

@Injectable()
export class PartnerAuthGuard implements CanActivate {
  constructor(@Inject(SERVICE_CONFIG) private readonly config: StudentConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<PartnerHttpRequest>();
    if (!validPartnerToken(request.headers?.authorization, this.config.BANK_PARTNER_TOKEN)) {
      throw apiError(401, 'UNAUTHENTICATED', 'Partner credentials required');
    }
    return true;
  }
}
