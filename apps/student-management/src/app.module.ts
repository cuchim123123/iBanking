import { Module, type DynamicModule } from '@nestjs/common';
import type { StudentConfig } from '@ibanking/runtime/config';
import { HealthController } from '@ibanking/runtime/health.controller';
import { RuntimeModule } from '@ibanking/runtime/runtime.module';
import { DatabaseModule } from './database/database.module';
import { StudentsModule } from './students/students.module';

@Module({
  imports: [StudentsModule, DatabaseModule],
  controllers: [HealthController],
})
export class StudentAppModule {
  static register(config: StudentConfig): DynamicModule {
    return {
      module: StudentAppModule,
      imports: [RuntimeModule.register(config)],
    };
  }
}
