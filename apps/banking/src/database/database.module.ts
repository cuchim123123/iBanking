import { Global, Module } from '@nestjs/common';
import { MongoReadService } from './mongo-read.service';
import { PrismaService } from './prisma.service';

@Global()
@Module({
  providers: [PrismaService, MongoReadService],
  exports: [PrismaService, MongoReadService],
})
export class DatabaseModule {}
