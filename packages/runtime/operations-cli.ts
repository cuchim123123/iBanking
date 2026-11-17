import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { ServiceConfig } from './config';
import { Postgres } from './postgres';
import { RuntimeModule } from './runtime.module';
import { WorkOperations, type RedrivenWorkContext } from './work-operations';

const actor = z.string().trim().min(1).max(100);
const commands = z.union([
  z.tuple([z.literal('status')]),
  z.tuple([z.literal('redrive'), z.uuid(), actor, z.string().trim().min(1).max(500)]),
  z.tuple([
    z.literal('reconcile'),
    actor,
    z
      .string()
      .regex(/^[A-Za-z0-9_-]+$/)
      .max(512)
      .optional(),
  ]),
]);

export interface BankingOperations {
  status(): Promise<object>;
  reconcile(actor: string, cursor: string | null): Promise<object>;
  onRedrive?(client: PoolClient, context: RedrivenWorkContext): Promise<void>;
}

export async function runOperations(
  config: ServiceConfig,
  table: 'outbox' | 'work',
  banking?: (db: Postgres) => BankingOperations,
): Promise<void> {
  const parsed = commands.safeParse(process.argv.slice(2));
  if (!parsed.success || (parsed.data[0] === 'reconcile' && !banking)) {
    console.error(
      'Use status, redrive <work-id> <actor> <reason>' +
        (banking ? ', or reconcile <actor> [cursor]' : ''),
    );
    process.exitCode = 1;
    return;
  }
  const app = await NestFactory.createApplicationContext(RuntimeModule.register(config), {
    logger: ['warn', 'error'],
    abortOnError: false,
  });
  try {
    const db = app.get(Postgres);
    const work = new WorkOperations(db, table);
    const operations = banking?.(db);
    const [command, first, second, third] = parsed.data;
    if (command === 'status') {
      console.log(
        JSON.stringify({ stalled: await work.stalled(), ...(await operations?.status()) }),
      );
    } else if (command === 'redrive') {
      const onRedrive = operations?.onRedrive
        ? (client: PoolClient, context: RedrivenWorkContext) =>
            operations.onRedrive!(client, context)
        : undefined;
      if (await work.redrive(first, second, third, onRedrive)) {
        console.log(JSON.stringify({ workId: first, rescheduled: true }));
      } else {
        console.error('Work is absent or no longer stalled');
        process.exitCode = 1;
      }
    } else if (operations) {
      console.log(JSON.stringify(await operations.reconcile(first, second ?? null)));
    }
  } finally {
    await app.close();
  }
}
