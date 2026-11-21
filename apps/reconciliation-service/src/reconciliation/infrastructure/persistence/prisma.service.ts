import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client-reconciliation';
import { buildPrismaClientOptions } from '@ibanking/runtime/postgres';

@Injectable()
export class ReconciliationPrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(options: { databaseUrl: string; poolMax?: number; timeoutMs?: number }) {
    super(
      buildPrismaClientOptions({
        DATABASE_URL: options.databaseUrl,
        DATABASE_TIMEOUT_MS: options.timeoutMs ?? 5000,
        PRISMA_POOL_MAX: options.poolMax,
      }),
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
