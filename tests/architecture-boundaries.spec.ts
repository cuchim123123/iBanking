import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  architectureViolations,
  buildSourceGraph,
  readRepositoryGraph,
} from './support/architecture-fitness';

const repoRoot = path.resolve(__dirname, '..');

function checkFixture(
  sources: Record<string, string>,
  resolve: Record<string, string> = {},
): string[] {
  const root = path.resolve(repoRoot, 'tests/architecture-fixture');
  const graph = buildSourceGraph(
    root,
    Object.keys(sources).map((file) => path.join(root, file)),
    (specifier, importer) => {
      if (resolve[specifier]) return path.join(root, resolve[specifier]);
      if (specifier.startsWith('.')) return path.resolve(path.dirname(importer), specifier + '.ts');
      return undefined;
    },
    (file) => sources[path.relative(root, file).replaceAll('\\', '/')],
  );
  return architectureViolations(graph);
}

describe('Architecture fitness', () => {
  it('rejects new violations and requires removal of retired baseline entries', () => {
    const graph = readRepositoryGraph(repoRoot);
    const paths = [...graph.keys()];
    expect(paths.some((file) => file.includes('/application/commands/'))).toBe(true);
    expect(paths.some((file) => file.includes('/domain/'))).toBe(true);

    const baseline: string[] = JSON.parse(
      fs.readFileSync(path.join(__dirname, 'support/architecture-baseline.json'), 'utf8'),
    );
    expect(baseline).toEqual([...new Set(baseline)].sort());
    const current = architectureViolations(graph);
    const known = new Set(baseline);
    const observed = new Set(current);
    expect(
      {
        added: current.filter((line) => !known.has(line)),
        resolved: baseline.filter((line) => !observed.has(line)),
      },
      'Resolve added violations. Remove resolved entries from the baseline.',
    ).toEqual({ added: [], resolved: [] });
  }, 45_000);

  it('detects a dependency on infrastructure hidden behind aliased transitive exports', () => {
    expect(
      checkFixture(
        {
          'apps/bank/src/payment/domain/payment.ts': "import { amount } from '@fixture/shared';",
          'packages/shared/index.ts': "export * from './amount';",
          'packages/shared/amount.ts': "export type Amount = import('pg').QueryResult;",
        },
        { '@fixture/shared': 'packages/shared/index.ts' },
      ),
    ).toContain(
      'inward-dependencies :: apps/bank/src/payment/domain/payment.ts -> packages/shared/index.ts -> packages/shared/amount.ts -> pg',
    );
  });

  it('detects aliased cross-context dependencies and dynamic infrastructure imports', () => {
    const violations = checkFixture(
      {
        'apps/bank/src/payment/application/check.ts':
          "export const read = () => import('@fixture/store');",
        'apps/bank/src/payment/infrastructure/store.ts':
          "import type { Ledger } from '@fixture/ledger';",
        'apps/ledger/src/domain/journal.ts': 'export type Ledger = { readonly id: string };',
      },
      {
        '@fixture/store': 'apps/bank/src/payment/infrastructure/store.ts',
        '@fixture/ledger': 'apps/ledger/src/domain/journal.ts',
      },
    );
    expect(violations).toEqual([
      'bounded-context :: apps/bank/src/payment/infrastructure/store.ts -> apps/ledger/src/domain/journal.ts',
      'inward-dependencies :: apps/bank/src/payment/application/check.ts -> apps/bank/src/payment/infrastructure/store.ts',
    ]);
  });

  it('flags a missing command form, extra entry point and command-side query port', () => {
    const command = 'apps/bank/src/payment/application/commands/post/post.handler.ts';
    const query = 'apps/bank/src/payment/application/queries/get/get.handler.ts';
    const violations = checkFixture({
      [command]: 'export class PostHandler { run() {} }',
      [query]:
        "import type { PaymentRepositoryPort as Reader } from '../../ports/payments'; export class GetHandler { execute() {} }",
    });
    expect(violations).toEqual([
      'command-pair :: ' + command + ' needs ' + command.replace('.handler.ts', '.command.ts'),
      'handler-execute :: ' + command + ' :: PostHandler',
      'handler-extra-entry :: ' + command + ' :: run',
      'query-write-port :: ' + query + ' :: PaymentRepositoryPort',
    ]);
  });

  it('permits a paired command and a query using an inward read port', () => {
    expect(
      checkFixture({
        'apps/bank/src/payment/application/commands/post/post.command.ts':
          'export class PostCommand {}',
        'apps/bank/src/payment/application/commands/post/post.handler.ts':
          "import type { PostCommand } from './post.command'; export class PostHandler { execute(command: PostCommand) { return command } }",
        'apps/bank/src/payment/application/queries/get/get.handler.ts':
          "import type { PaymentReadPort } from '../../ports/payment-read.port'; export class GetHandler { execute() {} }",
        'apps/bank/src/payment/application/ports/payment-read.port.ts':
          'export interface PaymentReadPort {}',
      }),
    ).toEqual([]);
  });

  it('detects environment and time access while ignoring comments and string examples', () => {
    expect(
      checkFixture({
        'apps/bank/src/payment/domain/payment.ts': [
          '// process.env and Date.now are prohibited',
          'export const documentation = "process.env as any new Date()";',
          'export const currency = process["env"].CURRENCY;',
          'export const createdAt = new Date();',
          'export const unchecked = currency as any;',
        ].join('\n'),
      }),
    ).toEqual([
      'deterministic-domain :: new Date() :: apps/bank/src/payment/domain/payment.ts',
      'environment-bootstrap :: apps/bank/src/payment/domain/payment.ts',
      'unsafe-any-cast :: apps/bank/src/payment/domain/payment.ts',
    ]);
  });
});
