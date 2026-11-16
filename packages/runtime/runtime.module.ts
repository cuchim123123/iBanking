import { Global, Module, type DynamicModule, type Provider } from '@nestjs/common';
import { SERVICE_CONFIG, type ServiceConfig } from './config';
import { Postgres } from './postgres';

export interface RuntimeModuleOptions {
  readonly includeDatabase?: boolean;
}

@Global()
@Module({})
export class RuntimeModule {
  static register(config: ServiceConfig, options: RuntimeModuleOptions = {}): DynamicModule {
    const includeDatabase = options.includeDatabase ?? true;
    const providers: Provider[] = [{ provide: SERVICE_CONFIG, useValue: config }];
    const exports: Array<typeof SERVICE_CONFIG | typeof Postgres> = [SERVICE_CONFIG];
    if (includeDatabase) {
      providers.push(Postgres);
      exports.push(Postgres);
    }
    return {
      module: RuntimeModule,
      providers,
      exports,
    };
  }
}
