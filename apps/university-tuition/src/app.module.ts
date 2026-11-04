import { Module, type DynamicModule } from '@nestjs/common';
import type { ServiceConfig } from '../../../packages/runtime/config';
import { HealthController } from '../../../packages/runtime/health.controller';
import { RuntimeModule } from '../../../packages/runtime/runtime.module';
import { TuitionModule } from './tuition/tuition.module';

@Module({ imports: [TuitionModule], controllers: [HealthController] })
export class UniversityAppModule {
  static register(config: ServiceConfig): DynamicModule {
    return { module: UniversityAppModule, imports: [RuntimeModule.register(config)] };
  }
}
