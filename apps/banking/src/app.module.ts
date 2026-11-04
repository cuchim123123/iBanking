import { Module, type DynamicModule } from '@nestjs/common';
import type { BankingConfig } from '../../../packages/runtime/config';
import { HealthController } from '../../../packages/runtime/health.controller';
import { RuntimeModule } from '../../../packages/runtime/runtime.module';
import { CustomersModule } from './customers/customers.module';
import { UniversityHealthClient } from './health/university-health.client';
import { UniversityHealthController } from './health/university-health.controller';
import { PaymentsModule } from './payments/payments.module';
import { TuitionLookupModule } from './tuition-lookup/tuition-lookup.module';

@Module({
  imports: [CustomersModule, TuitionLookupModule, PaymentsModule],
  controllers: [HealthController, UniversityHealthController],
  providers: [UniversityHealthClient],
})
export class BankingAppModule {
  static register(config: BankingConfig): DynamicModule {
    return { module: BankingAppModule, imports: [RuntimeModule.register(config)] };
  }
}
