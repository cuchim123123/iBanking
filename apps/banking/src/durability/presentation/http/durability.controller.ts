import { Body, Controller, Get, HttpCode, Inject, Post, Query, UseGuards } from '@nestjs/common';
import { normalizedUuidSchema } from '@ibanking/contracts';
import { AdminAuthGuard } from '@ibanking/runtime/admin-auth.guard';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import { z } from 'zod';
import {
  DURABILITY_DATASETS,
  DURABILITY_INSPECTOR_PORT,
  type DurabilityInspectorPort,
} from '../../application/ports/durability-inspector.port';

export const inspectDurabilityQuerySchema = z.object({
  dataset: z.enum(DURABILITY_DATASETS),
  paymentId: normalizedUuidSchema.optional(),
});

export const redriveWorkBodySchema = z.strictObject({
  workId: normalizedUuidSchema,
  reason: z.string().trim().min(1).max(300).default('Manual operator re-drive via Durability Lab'),
});

export const replayCallbackBodySchema = z.strictObject({
  paymentId: normalizedUuidSchema,
  mode: z.enum(['duplicate', 'tampered']),
});

export const crashBarrierBodySchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('hold'),
    target: z.enum(['journal_entries', 'holds']).default('journal_entries'),
    durationSeconds: z.coerce.number().int().min(5).max(25).default(20),
  }),
  z.strictObject({
    action: z.literal('release'),
  }),
]);

export type InspectDurabilityQueryDto = z.infer<typeof inspectDurabilityQuerySchema>;
export type RedriveWorkBodyDto = z.infer<typeof redriveWorkBodySchema>;
export type ReplayCallbackBodyDto = z.infer<typeof replayCallbackBodySchema>;
export type CrashBarrierBodyDto = z.infer<typeof crashBarrierBodySchema>;

@Controller('api/admin/v1/durability')
@UseGuards(AdminAuthGuard)
export class DurabilityController {
  constructor(
    @Inject(DURABILITY_INSPECTOR_PORT)
    private readonly inspector: DurabilityInspectorPort,
  ) {}

  @Get('inspect')
  async inspect(
    @Query(
      new ZodValidationPipe(inspectDurabilityQuerySchema, 'Invalid durability query parameters'),
    )
    query: InspectDurabilityQueryDto,
  ) {
    return this.inspector.inspect(query.dataset, query.paymentId);
  }

  @Post('redrive')
  @HttpCode(200)
  async redrive(
    @Body(new ZodValidationPipe(redriveWorkBodySchema, 'Invalid work re-drive request'))
    body: RedriveWorkBodyDto,
  ) {
    const result = await this.inspector.redriveWork(body.workId, body.reason);
    if (!result.rescheduled) {
      throw apiError(409, 'WORK_NOT_STALLED', 'Work item is absent or no longer in STALLED status');
    }
    return result;
  }

  @Post('replay-callback')
  @HttpCode(200)
  async replayCallback(
    @Body(new ZodValidationPipe(replayCallbackBodySchema, 'Invalid callback replay request'))
    body: ReplayCallbackBodyDto,
  ) {
    return this.inspector.replayCallback(body.paymentId, body.mode);
  }

  @Get('barrier')
  getBarrier() {
    return this.inspector.getBarrierStatus();
  }

  @Post('barrier')
  @HttpCode(200)
  async updateBarrier(
    @Body(new ZodValidationPipe(crashBarrierBodySchema, 'Invalid crash barrier request'))
    body: CrashBarrierBodyDto,
  ) {
    if (body.action === 'release') {
      return this.inspector.releaseBarrier();
    }
    return this.inspector.holdBarrier(body.target, body.durationSeconds);
  }
}
