import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(__dirname, '..');

function collectFiles(dir: string, predicate: (filePath: string) => boolean): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      results.push(...collectFiles(full, predicate));
    } else if (entry.isFile() && predicate(full)) {
      results.push(full);
    }
  }
  return results;
}

function extractModuleSpecifiers(source: string): string[] {
  const matches: string[] = [];
  const staticImportExport =
    /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  const dynamicImport = /import\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const match of source.matchAll(staticImportExport)) {
    matches.push(match[1]);
  }
  for (const match of source.matchAll(dynamicImport)) {
    matches.push(match[1]);
  }
  return matches;
}

function rel(filePath: string): string {
  return path.relative(repoRoot, filePath).replaceAll('\\', '/');
}

describe('Clean / Hexagonal Architecture fitness boundaries', () => {
  const serviceRoots = [
    path.join(repoRoot, 'apps/account-service/src'),
    path.join(repoRoot, 'apps/payment-service/src'),
    path.join(repoRoot, 'apps/ledger-service/src'),
    path.join(repoRoot, 'apps/verification-service/src'),
    path.join(repoRoot, 'apps/notification-service/src'),
    path.join(repoRoot, 'apps/history-projection-service/src'),
    path.join(repoRoot, 'apps/reconciliation-service/src'),
    path.join(repoRoot, 'apps/tuition/src'),
    path.join(repoRoot, 'apps/student-management/src'),
  ];

  it('keeps domain layers free of frameworks, persistence drivers, and outer layers', () => {
    const domainFiles = serviceRoots.flatMap((root) =>
      collectFiles(
        root,
        (file) =>
          file.endsWith('.ts') && !file.endsWith('.spec.ts') && rel(file).includes('/domain/'),
      ),
    );

    expect(domainFiles.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const file of domainFiles) {
      const specs = extractModuleSpecifiers(fs.readFileSync(file, 'utf8'));
      for (const spec of specs) {
        if (
          spec.startsWith('@nestjs/') ||
          spec.startsWith('@prisma/') ||
          spec === 'pg' ||
          spec === 'ioredis' ||
          spec === 'mongodb' ||
          spec === 'nodemailer' ||
          spec === 'jsonwebtoken' ||
          spec.startsWith('@ibanking/runtime') ||
          /(?:^|\/)(application|infrastructure|presentation|interfaces|database)(?:\/|$)/.test(spec)
        ) {
          violations.push(`${rel(file)} -> ${spec}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('keeps application layers isolated from frameworks, DB drivers, infrastructure, and presentation', () => {
    const appFiles = serviceRoots.flatMap((root) =>
      collectFiles(
        root,
        (file) =>
          file.endsWith('.ts') && !file.endsWith('.spec.ts') && rel(file).includes('/application/'),
      ),
    );

    expect(appFiles.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const file of appFiles) {
      const specs = extractModuleSpecifiers(fs.readFileSync(file, 'utf8'));
      for (const spec of specs) {
        if (
          spec.startsWith('@nestjs/') ||
          spec.startsWith('@prisma/') ||
          spec === 'pg' ||
          spec === 'ioredis' ||
          spec.startsWith('@ibanking/runtime/redis') ||
          spec === 'mongodb' ||
          spec === 'nodemailer' ||
          spec === 'jsonwebtoken' ||
          /(?:^|\/)(infrastructure|presentation|interfaces|database)(?:\/|$)/.test(spec)
        ) {
          violations.push(`${rel(file)} -> ${spec}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('enforces bounded context isolation across all active microservices', () => {
    const contexts = [
      { name: 'account-service', root: path.join(repoRoot, 'apps/account-service/src') },
      { name: 'payment-service', root: path.join(repoRoot, 'apps/payment-service/src') },
      { name: 'ledger-service', root: path.join(repoRoot, 'apps/ledger-service/src') },
      { name: 'verification-service', root: path.join(repoRoot, 'apps/verification-service/src') },
      { name: 'notification-service', root: path.join(repoRoot, 'apps/notification-service/src') },
      {
        name: 'history-projection-service',
        root: path.join(repoRoot, 'apps/history-projection-service/src'),
      },
      {
        name: 'reconciliation-service',
        root: path.join(repoRoot, 'apps/reconciliation-service/src'),
      },
      { name: 'tuition', root: path.join(repoRoot, 'apps/tuition/src') },
      { name: 'student-management', root: path.join(repoRoot, 'apps/student-management/src') },
    ];

    const violations: string[] = [];
    for (const ctx of contexts) {
      const files = collectFiles(ctx.root, (file) => file.endsWith('.ts'));
      const peers = contexts.filter((peer) => peer.name !== ctx.name);
      for (const file of files) {
        for (const spec of extractModuleSpecifiers(fs.readFileSync(file, 'utf8'))) {
          for (const peer of peers) {
            if (spec.includes(`apps/${peer.name}`) || spec.includes(`/${peer.name}/src`)) {
              violations.push(`${rel(file)} -> ${spec}`);
            }
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('forbids direct process.env access and as-any casts outside allowed bootstrap files', () => {
    const sourceFiles = [
      ...collectFiles(path.join(repoRoot, 'apps'), (file) => /\.(ts|tsx)$/.test(file)),
      ...collectFiles(path.join(repoRoot, 'packages'), (file) => file.endsWith('.ts')),
    ];

    const envAllowed = new Set(['packages/runtime/config.ts', 'apps/web/vite.config.mts']);
    const violations: string[] = [];

    for (const file of sourceFiles) {
      const relativePath = rel(file);
      const content = fs.readFileSync(file, 'utf8');
      if (!envAllowed.has(relativePath) && /\bprocess\.env\b/.test(content)) {
        violations.push(`process.env in ${relativePath}`);
      }
      if (/\bas\s+any\b/.test(content)) {
        violations.push(`as any in ${relativePath}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('ensures no legacy *.store.ts shims or interfaces/ folders remain in apps/', () => {
    const legacyFiles = collectFiles(
      path.join(repoRoot, 'apps'),
      (file) => file.endsWith('.store.ts') || rel(file).includes('/interfaces/'),
    );
    expect(legacyFiles.map(rel)).toEqual([]);
  });

  it('prevents presentation adapters from importing UnitOfWork, persistence adapters, or inbox hashing directly', () => {
    const presentationFiles = collectFiles(
      path.join(repoRoot, 'apps'),
      (file) =>
        file.endsWith('.ts') && !file.endsWith('.spec.ts') && rel(file).includes('/presentation/'),
    );
    const violations: string[] = [];
    const forbiddenImport =
      /from\s+['"][^'"]*(?:infrastructure\/|UnitOfWork|@ibanking\/runtime\/(?:postgres|redis)|ioredis|computeInboxPayloadHash)/;
    const forbiddenIdentifier =
      /\b(?:UnitOfWork|computeInboxPayloadHash|PrismaService|Postgres|Redis)\b/;

    for (const file of presentationFiles) {
      const content = fs.readFileSync(file, 'utf8');
      if (forbiddenImport.test(content) || forbiddenIdentifier.test(content)) {
        violations.push(rel(file));
      }
    }
    expect(violations).toEqual([]);
  });
});
