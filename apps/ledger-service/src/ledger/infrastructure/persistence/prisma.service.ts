import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { PrismaClient } from '@prisma/client-ledger';
import { SERVICE_CONFIG, type LedgerConfig } from '@ibanking/runtime/config';
import {
  buildPrismaClientOptions,
  type PrismaClientOptionsShape,
} from '@ibanking/runtime/postgres';

@Injectable()
export class LedgerPrismaService
  extends PrismaClient<PrismaClientOptionsShape>
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(LedgerPrismaService.name);

  constructor(
    @Inject(SERVICE_CONFIG)
    config: LedgerConfig,
  ) {
    super(buildPrismaClientOptions(config));
    this.$on('warn', (event) => {
      this.logger.warn(`Prisma warn (${event.target}): ${event.message}`);
    });
    this.$on('error', (event) => {
      this.logger.error(`Prisma error (${event.target}): ${event.message}`);
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
