import { Controller, Get } from '@nestjs/common';
import { apiError } from '@ibanking/runtime/http-errors';
import { TuitionHealthClient } from './tuition-health.client';

@Controller('health')
export class TuitionHealthController {
  constructor(private readonly university: TuitionHealthClient) {}

  @Get('tuition')
  async readiness() {
    try {
      await this.university.checkReadiness();
    } catch {
      throw apiError(503, 'DEPENDENCY_UNAVAILABLE', 'University unavailable');
    }
    return { status: 'ok' };
  }
}
