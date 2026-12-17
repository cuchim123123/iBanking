import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { SERVICE_CONFIG, type ReconciliationConfig } from '@ibanking/runtime/config';
import { apiError } from '@ibanking/runtime/http-errors';
import { validPartnerToken } from '@ibanking/runtime/partner-identity';

@Injectable()
export class ReconciliationOperatorGuard implements CanActivate {
  constructor(@Inject(SERVICE_CONFIG) private readonly config: ReconciliationConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const operatorToken = this.config.RECONCILIATION_OPERATOR_TOKEN;
    if (!operatorToken || operatorToken === this.config.ADMIN_API_TOKEN) {
      throw apiError(
        403,
        'PAYMENT_REDRIVE_DISABLED',
        'A separate Payment recovery credential is required',
      );
    }
    const { headers } = context.switchToHttp().getRequest<{ headers?: Record<string, unknown> }>();
    const token = headers?.['x-operator-token'];
    if (typeof token !== 'string' || !validPartnerToken('Bearer ' + token, operatorToken)) {
      throw apiError(401, 'UNAUTHENTICATED', 'Valid Payment recovery operator credential required');
    }
    return true;
  }
}
