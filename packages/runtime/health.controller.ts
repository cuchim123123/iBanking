import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { Postgres } from './postgres';

@Controller('health')
export class HealthController {
  constructor(private readonly db: Postgres) {}

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready() {
    try {
      await this.db.ping();
    } catch {
      throw new ServiceUnavailableException('Database unavailable');
    }
    return { status: 'ok' };
  }
}
