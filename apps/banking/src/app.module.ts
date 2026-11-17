import { Module, type DynamicModule } from '@nestjs/common';
import type { BankingConfig } from '@ibanking/runtime/config';
import { HealthController } from '@ibanking/runtime/health.controller';
import { RuntimeModule } from '@ibanking/runtime/runtime.module';
import { CustomersModule } from './customers/customers.module';
import { DatabaseModule } from './database/database.module';
import { DurabilityModule } from './durability/durability.module';
import { EventsModule } from './events/events.module';
import { TuitionHealthClient } from './health/tuition-health.client';
import { TuitionHealthController } from './health/tuition-health.controller';
import { PaymentsModule } from './payments/payments.module';
import { TuitionLookupModule } from './tuition-lookup/tuition-lookup.module';

@Module({
  imports: [
    CustomersModule,
    TuitionLookupModule,
    PaymentsModule,
    EventsModule,
    DatabaseModule,
    DurabilityModule,
  ],
  controllers: [HealthController, TuitionHealthController],
  providers: [TuitionHealthClient],
})
export class BankingAppModule {
  static register(config: BankingConfig): DynamicModule {
    return { module: BankingAppModule, imports: [RuntimeModule.register(config)] };
  }
}
