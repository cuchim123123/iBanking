import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { SERVICE_CONFIG, type ServiceConfig } from '@ibanking/runtime/config';
import { apiError } from '@ibanking/runtime/http-errors';
import { validPartnerToken } from '@ibanking/runtime/partner-identity';

interface PartnerHttpRequest {
  headers?: { authorization?: string };
  params?: { bankId?: string };
}

@Injectable()
export class PartnerAuthGuard implements CanActivate {
  constructor(@Inject(SERVICE_CONFIG) private readonly config: ServiceConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<PartnerHttpRequest>();
    if (!validPartnerToken(request.headers?.authorization, this.config.BANK_PARTNER_TOKEN)) {
      throw apiError(401, 'UNAUTHENTICATED', 'Banking partner credentials required');
    }
    const bankId = request.params?.bankId;
    if (bankId !== undefined && bankId !== this.config.PARTNER_BANK_ID) {
      throw apiError(403, 'FORBIDDEN', 'Unknown Banking partner');
    }
    return true;
  }
}
