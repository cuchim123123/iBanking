import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { UniversityHealthClient } from './university-health.client';

@Controller('health')
export class UniversityHealthController {
  constructor(private readonly university: UniversityHealthClient) {}

  @Get('university')
  async readiness() {
    try {
      await this.university.checkReadiness();
    } catch {
      throw new ServiceUnavailableException('University unavailable');
    }
    return { status: 'ok' };
  }
}
