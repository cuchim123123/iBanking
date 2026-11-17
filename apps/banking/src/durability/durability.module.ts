import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { DURABILITY_INSPECTOR_PORT } from './application/ports/durability-inspector.port';
import { PostgresDurabilityInspectorAdapter } from './infrastructure/postgres-durability-inspector.adapter';
import { DurabilityController } from './presentation/http/durability.controller';

@Module({
  imports: [DatabaseModule],
  controllers: [DurabilityController],
  providers: [
    PostgresDurabilityInspectorAdapter,
    {
      provide: DURABILITY_INSPECTOR_PORT,
      useExisting: PostgresDurabilityInspectorAdapter,
    },
  ],
})
export class DurabilityModule {}
