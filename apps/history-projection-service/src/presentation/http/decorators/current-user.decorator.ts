import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { apiError } from '@ibanking/runtime/http-errors';

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): string => {
  const request = ctx.switchToHttp().getRequest();
  const payerId = request.payerId ?? request.user?.id;
  if (!payerId) {
    throw apiError(401, 'UNAUTHENTICATED', 'Sign in to continue');
  }
  return String(payerId);
});
