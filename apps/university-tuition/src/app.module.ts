import { Module, type DynamicModule } from '@nestjs/common';
import type { ServiceConfig } from '@ibanking/runtime/config';
import { HealthController } from '@ibanking/runtime/health.controller';
import { RuntimeModule } from '@ibanking/runtime/runtime.module';
import { DatabaseModule } from './database/database.module';
import { TuitionModule } from './tuition/tuition.module';

@Module({ imports: [TuitionModule, DatabaseModule], controllers: [HealthController] })
export class UniversityAppModule {
  static register(config: ServiceConfig): DynamicModule {
    return { module: UniversityAppModule, imports: [RuntimeModule.register(config)] };
  }
}
