import { Global, Module, type DynamicModule } from '@nestjs/common';
import { SERVICE_CONFIG, type ServiceConfig } from './config';
import { Postgres } from './postgres';

@Global()
@Module({})
export class RuntimeModule {
  static register(config: ServiceConfig): DynamicModule {
    return {
      module: RuntimeModule,
      providers: [{ provide: SERVICE_CONFIG, useValue: config }, Postgres],
      exports: [SERVICE_CONFIG, Postgres],
    };
  }
}
