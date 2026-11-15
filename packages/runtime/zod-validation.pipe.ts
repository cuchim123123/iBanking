import { Injectable, PipeTransform } from '@nestjs/common';
import { z, type ZodType } from 'zod';
import { apiError } from './http-errors';

export function pageLimitQuerySchema(defaultLimit: number, maxLimit = 100) {
  return z.union([
    z.undefined().transform(() => defaultLimit),
    z
      .string()
      .regex(/^[1-9][0-9]{0,2}$/)
      .transform(Number)
      .pipe(z.number().int().min(1).max(maxLimit)),
  ]);
}

@Injectable()
export class ZodValidationPipe<T = unknown> implements PipeTransform<unknown, T> {
  constructor(
    private readonly schema: ZodType<T>,
    private readonly errorMessage: string = 'Validation failed',
  ) {}

  transform(value: unknown): T {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw apiError(400, 'VALIDATION_ERROR', this.errorMessage);
    }
    return result.data;
  }
}
