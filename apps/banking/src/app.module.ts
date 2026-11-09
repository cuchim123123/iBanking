import { Module, type DynamicModule } from '@nestjs/common';
import type { BankingConfig } from '@ibanking/runtime/config';
import { HealthController } from '@ibanking/runtime/health.controller';
import { RuntimeModule } from '@ibanking/runtime/runtime.module';
import { CustomersModule } from './customers/customers.module';
import { DatabaseModule } from './database/database.module';
import { UniversityHealthClient } from './health/university-health.client';
import { UniversityHealthController } from './health/university-health.controller';
import { PaymentsModule } from './payments/payments.module';
import { TuitionLookupModule } from './tuition-lookup/tuition-lookup.module';

@Module({
  imports: [CustomersModule, TuitionLookupModule, PaymentsModule, DatabaseModule],
  controllers: [HealthController, UniversityHealthController],
  providers: [UniversityHealthClient],
})
export class BankingAppModule {
  static register(config: BankingConfig): DynamicModule {
    return { module: BankingAppModule, imports: [RuntimeModule.register(config)] };
  }
}
