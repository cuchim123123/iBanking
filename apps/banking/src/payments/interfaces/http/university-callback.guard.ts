import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { SERVICE_CONFIG, type BankingConfig } from '@ibanking/runtime/config';
import { apiError } from '@ibanking/runtime/http-errors';
import { validPartnerToken } from '@ibanking/runtime/partner-identity';

interface PartnerRequest {
  headers?: { authorization?: string };
}

@Injectable()
export class UniversityCallbackGuard implements CanActivate {
  constructor(@Inject(SERVICE_CONFIG) private readonly config: BankingConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<PartnerRequest>();
    if (!validPartnerToken(request.headers?.authorization, this.config.UNIVERSITY_CALLBACK_TOKEN)) {
      throw apiError(401, 'UNAUTHENTICATED', 'University credentials required');
    }
    return true;
  }
}
