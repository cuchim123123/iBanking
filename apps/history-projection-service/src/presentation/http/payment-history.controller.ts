import { Controller, Get, Param, Query, UseFilters, UseGuards } from '@nestjs/common';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import { CurrentUser } from './decorators/current-user.decorator';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { PaymentReadUnavailableFilter } from './payment-read-unavailable.filter';
import { PaymentHistoryHandler } from '../../projection/application/queries/payment-history.handler';
import { PaymentStatusHandler } from '../../projection/application/queries/payment-status.handler';
import type {
  HistoryFilters,
  HistoryStatusFilter,
} from '../../projection/application/ports/payment-history.dao.port';
import {
  decodeHistoryCursor,
  historyLimitQuerySchema,
  historyMssvQuerySchema,
  historySearchQuerySchema,
  historySearchScopeQuerySchema,
  historyStatusQuerySchema,
  paymentIdParamSchema,
} from './dto/payment-history.dto';

@Controller('api/v1/payments')
@UseGuards(JwtAuthGuard)
@UseFilters(PaymentReadUnavailableFilter)
export class PaymentHistoryController {
  constructor(
    private readonly history: PaymentHistoryHandler,
    private readonly statuses: PaymentStatusHandler,
  ) {}

  @Get()
  async list(
    @CurrentUser() payerId: string,
    @Query('limit', new ZodValidationPipe(historyLimitQuerySchema, 'Invalid payment request'))
    size: number,
    @Query('cursor') rawCursor: string | undefined,
    @Query('mssv', new ZodValidationPipe(historyMssvQuerySchema, 'Invalid payment request'))
    mssv: string | undefined,
    @Query('status', new ZodValidationPipe(historyStatusQuerySchema, 'Invalid payment request'))
    status: HistoryStatusFilter | undefined,
    @Query('q', new ZodValidationPipe(historySearchQuerySchema, 'Invalid payment request'))
    q: string | undefined,
    @Query(
      'searchScope',
      new ZodValidationPipe(historySearchScopeQuerySchema, 'Invalid payment request'),
    )
    searchScope?: HistoryFilters['searchScope'],
  ) {
    const position = decodeHistoryCursor(rawCursor);
    const filters: HistoryFilters | undefined =
      mssv || status || q
        ? {
            ...(mssv ? { mssv } : {}),
            ...(status ? { status } : {}),
            ...(q ? { q, ...(searchScope === 'profile' ? { searchScope } : {}) } : {}),
          }
        : undefined;
    return this.history.execute(payerId, position, size, filters);
  }

  @Get(':paymentId')
  async status(
    @CurrentUser() payerId: string,
    @Param('paymentId', new ZodValidationPipe(paymentIdParamSchema, 'Invalid payment request'))
    paymentId: string,
  ) {
    const result = await this.statuses.execute(payerId, paymentId);
    if (!result) throw apiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found');
    return result;
  }
}
