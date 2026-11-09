import { Injectable, PipeTransform } from '@nestjs/common';
import type { ZodType } from 'zod';
import { apiError } from './http-errors';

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
