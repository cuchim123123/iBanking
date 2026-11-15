import { Controller, Get } from '@nestjs/common';
import { apiError } from '@ibanking/runtime/http-errors';
import { UniversityHealthClient } from './university-health.client';

@Controller('health')
export class UniversityHealthController {
  constructor(private readonly university: UniversityHealthClient) {}

  @Get('university')
  async readiness() {
    try {
      await this.university.checkReadiness();
    } catch {
      throw apiError(503, 'DEPENDENCY_UNAVAILABLE', 'University unavailable');
    }
    return { status: 'ok' };
  }
}
