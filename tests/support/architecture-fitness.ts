import fs from 'node:fs';
import path from 'node:path';
import { isBuiltin } from 'node:module';
import ts from 'typescript';

type SourceGraph = ReadonlyMap<string, SourceModule>;

interface Dependency {
  readonly specifier: string;
  readonly target?: string;
}

interface SourceModule {
  readonly ast: ts.SourceFile;
  readonly dependencies: readonly Dependency[];
}

const sourceExtension = /\.(?:[mc]?ts|tsx|[mc]?js|jsx)$/;
const testFile = /\.(?:spec|test)\.[^.]+$/;
const appPath = /^apps\/([^/]+)\//;
const layerPath = /\/(domain|application|infrastructure|presentation|interfaces|database)\//;
const outboundPackages =
  /^(?:@nestjs\/|@prisma\/|@grpc\/|@confluentinc\/|@ibanking\/runtime(?:\/|$)|pg(?:\/|$)|ioredis(?:\/|$)|mongodb(?:\/|$)|nodemailer(?:\/|$)|jsonwebtoken(?:\/|$)|kafkajs(?:\/|$)|zod(?:\/|$))/;
const presentationPersistence =
  /^(?:pg|ioredis|mongodb|kafkajs)(?:\/|$)|^(?:@prisma\/|@confluentinc\/|@ibanking\/runtime\/(?:postgres|redis|kafka)(?:\/|$))/;
const environmentBootstraps = new Set([
  'packages/runtime/config.ts',
  'apps/web/vite.config.mts',
  'apps/university-web/vite.config.mts',
]);

function walk(node: ts.Node, visit: (current: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

function dependenciesOf(ast: ts.SourceFile): string[] {
  const dependencies: string[] = [];
  walk(ast, (node) => {
    let specifier: ts.Node | undefined;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      specifier = node.moduleSpecifier;
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      specifier = node.moduleReference.expression;
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      specifier = node.argument.literal;
    } else if (ts.isCallExpression(node)) {
      const { expression } = node;
      const usesRequire = ts.isIdentifier(expression) && expression.text === 'require';
      const resolvesRequire =
        ts.isPropertyAccessExpression(expression) &&
        expression.name.text === 'resolve' &&
        ts.isIdentifier(expression.expression) &&
        expression.expression.text === 'require';
      if (usesRequire || resolvesRequire || expression.kind === ts.SyntaxKind.ImportKeyword) {
        specifier = node.arguments[0];
      }
    }
    if (specifier && ts.isStringLiteralLike(specifier)) dependencies.push(specifier.text);
  });
  return dependencies;
}

export function buildSourceGraph(
  root: string,
  filenames: readonly string[],
  resolve: (specifier: string, importer: string) => string | undefined,
  readSource: (filename: string) => string,
): SourceGraph {
  const relative = (filename: string) => path.relative(root, filename).replaceAll('\\', '/');
  const graph = new Map<string, SourceModule>();

  for (const filename of filenames) {
    const ast = ts.createSourceFile(filename, readSource(filename), ts.ScriptTarget.Latest, true);
    const dependencies = dependenciesOf(ast).map((specifier) => {
      const target = resolve(specifier, filename);
      return { specifier, target: target && relative(target) };
    });
    graph.set(relative(filename), { ast, dependencies });
  }

  return graph;
}

export function readRepositoryGraph(root: string): SourceGraph {
  const configPath = path.join(root, 'tsconfig.base.json');
  const { config, error } = ts.readConfigFile(configPath, ts.sys.readFile);
  if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
  const { options, errors } = ts.convertCompilerOptionsFromJson(config.compilerOptions, root);
  if (errors.length > 0) {
    throw new Error(
      errors
        .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
        .join('\n'),
    );
  }
  const cache = ts.createModuleResolutionCache(
    root,
    (file) => (ts.sys.useCaseSensitiveFileNames ? file : file.toLowerCase()),
    options,
  );
  const filenames = ['apps', 'packages'].flatMap((directory) =>
    ts.sys
      .readDirectory(
        path.join(root, directory),
        undefined,
        ['**/node_modules/**', '**/dist/**'],
        ['**/*'],
      )
      .filter((filename) => sourceExtension.test(filename) && !filename.endsWith('.d.ts')),
  );
  return buildSourceGraph(
    root,
    filenames,
    (specifier, importer) =>
      ts.resolveModuleName(specifier, importer, options, ts.sys, cache).resolvedModule
        ?.resolvedFileName,
    (filename) => fs.readFileSync(filename, 'utf8'),
  );
}

function boundaryViolation(
  source: string,
  from: string,
  { specifier, target }: Dependency,
): string | undefined {
  const sourceApp = appPath.exec(source)?.[1];
  const targetApp = target && appPath.exec(target)?.[1];
  if (targetApp && targetApp !== sourceApp) return 'bounded-context';

  const layer = layerPath.exec(source)?.[1];
  const targetLayer = target && layerPath.exec(target)?.[1];
  const internalLayer = layer === 'domain' || layer === 'application';
  const runtime = target?.startsWith('packages/runtime/');
  const contract =
    target?.startsWith('packages/contracts/') || /^@ibanking\/contracts(?:\/|$)/.test(specifier);
  if (internalLayer) {
    if (outboundPackages.test(specifier) || runtime || isBuiltin(specifier)) {
      return 'inward-dependencies';
    }
    // Transport contracts are bound at adapters. Application can consume dependency-free
    // integration DTOs during migration. Domain consumes its own values.
    if (layer === 'domain' && contract) return 'domain-wire-contract';
    if (target === 'packages/contracts/grpc.ts' || specifier === '@ibanking/contracts/grpc') {
      return 'application-grpc-contract';
    }
    if (targetApp && targetApp === sourceApp) {
      const allowed =
        layer === 'domain'
          ? targetLayer === 'domain'
          : targetLayer === 'domain' || targetLayer === 'application';
      if (!allowed) return 'inward-dependencies';
    }
  }
  if (layer === 'presentation' || layer === 'interfaces') {
    const directRuntimePersistence =
      from === source && target && /^packages\/runtime\/(?:postgres|redis|kafka)\.ts$/.test(target);
    const wiring = target?.endsWith('.module.ts') || target?.endsWith('/main.ts');
    if (
      from === source &&
      (directRuntimePersistence ||
        wiring ||
        targetLayer === 'infrastructure' ||
        targetLayer === 'database' ||
        presentationPersistence.test(specifier))
    ) {
      return 'inbound-adapter-persistence';
    }
    if (
      target &&
      /\/(?:transactions\/|[^/]*unit-of-work[^/]*\.ts$)/.test(target) &&
      targetLayer === 'application' &&
      from === source
    ) {
      return 'inbound-adapter-unit-of-work';
    }
  }
  return undefined;
}

function propertyName(node: ts.Node): string | undefined {
  return ts.isIdentifier(node) || ts.isStringLiteralLike(node) ? node.text : undefined;
}

function sourceViolations(file: string, ast: ts.SourceFile): string[] {
  const violations: string[] = [];
  const layer = layerPath.exec(file)?.[1];
  walk(ast, (node) => {
    if (
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      !environmentBootstraps.has(file) &&
      node.expression.getText(ast) === 'process'
    ) {
      const name = ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression;
      if (propertyName(name) === 'env') violations.push('environment-bootstrap');
    }
    if (
      (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) &&
      node.type.kind === ts.SyntaxKind.AnyKeyword
    ) {
      violations.push('unsafe-any-cast');
    }
    if (file.includes('/domain/')) {
      const systemClock =
        (ts.isCallExpression(node) &&
          ['Date.now', 'Math.random', 'performance.now', 'crypto.randomUUID'].includes(
            node.expression.getText(ast),
          )) ||
        (ts.isNewExpression(node) &&
          node.expression.getText(ast) === 'Date' &&
          !node.arguments?.length);
      if (systemClock) violations.push('deterministic-domain :: ' + node.getText(ast));
    }
    if (layer === 'presentation' || layer === 'interfaces') {
      if (ts.isImportSpecifier(node)) {
        const imported = (node.propertyName ?? node.name).text;
        if (
          /^(?:Postgres|PrismaService|Redis|UnitOfWork|computeInboxPayloadHash)$/.test(imported)
        ) {
          violations.push('inbound-adapter-internals :: ' + imported);
        }
      }
    }
  });
  return violations.map((rule) => rule + ' :: ' + file);
}

function hasModifier(node: ts.HasModifiers, kind: ts.SyntaxKind): boolean {
  return ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) ?? false;
}

function handlerViolations(file: string, source: SourceModule, graph: SourceGraph): string[] {
  const violations: string[] = [];
  const command = file.includes('/application/commands/');
  const query = file.includes('/application/queries/');
  if (!command && !query) return violations;

  if (command) {
    const stem = file.split('/').at(-1)?.split('.')[0];
    const directory = file.split('/').at(-2);
    if (file.endsWith('.handler.ts') || file.endsWith('.command.ts')) {
      const counterpart = file.endsWith('.handler.ts')
        ? file.replace(/\.handler\.ts$/, '.command.ts')
        : file.replace(/\.command\.ts$/, '.handler.ts');
      if (!graph.has(counterpart))
        violations.push('command-pair :: ' + file + ' needs ' + counterpart);
      if (stem !== directory) violations.push('command-folder :: ' + file);
      if (
        file.endsWith('.handler.ts') &&
        graph.has(counterpart) &&
        !source.dependencies.some((edge) => edge.target === counterpart)
      ) {
        violations.push('handler-command-contract :: ' + file + ' must consume ' + counterpart);
      }
    }
  }

  if (file.endsWith('.handler.ts') || (query && file.endsWith('.queries.ts'))) {
    const classes = source.ast.statements
      .filter(ts.isClassDeclaration)
      .filter(
        (node) =>
          hasModifier(node, ts.SyntaxKind.ExportKeyword) &&
          /(?:Handler|Queries)$/.test(node.name?.text ?? ''),
      );
    if (classes.length !== 1) violations.push('one-handler-per-file :: ' + file);
    for (const declaration of classes) {
      const methods = declaration.members
        .filter(ts.isMethodDeclaration)
        .filter(
          (method) =>
            !hasModifier(method, ts.SyntaxKind.PrivateKeyword) &&
            !hasModifier(method, ts.SyntaxKind.ProtectedKeyword),
        )
        .map((method) => method.name.getText(source.ast));
      if (!methods.includes('execute'))
        violations.push('handler-execute :: ' + file + ' :: ' + declaration.name?.text);
      for (const method of methods) {
        if (method !== 'execute')
          violations.push('handler-extra-entry :: ' + file + ' :: ' + method);
      }
    }
  }

  if (query) {
    for (const statement of source.ast.statements) {
      if (!ts.isImportDeclaration(statement)) continue;
      const bindings = statement.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      for (const entry of bindings.elements) {
        const name = (entry.propertyName ?? entry.name).text;
        if (/(?:Repository(?:Port)?|UnitOfWork(?:Port)?)$/.test(name)) {
          violations.push('query-write-port :: ' + file + ' :: ' + name);
        }
      }
    }
    for (const edge of source.dependencies) {
      if (edge.target?.includes('/application/commands/')) {
        violations.push('query-command-dependency :: ' + file + ' -> ' + edge.target);
      }
    }
  }
  return violations;
}

function importViolations(source: string, graph: SourceGraph): string[] {
  const violations: string[] = [];
  const module = graph.get(source);
  if (!module) return violations;

  function follow(
    from: string,
    edge: Dependency,
    route: readonly string[],
    visited: Set<string>,
    reported: Set<string>,
  ): void {
    const reason = boundaryViolation(source, from, edge);
    const hop = edge.target && graph.has(edge.target) ? edge.target : edge.specifier;
    if (reason) {
      const key = reason + ' :: ' + hop;
      if (!reported.has(key)) {
        reported.add(key);
        violations.push(reason + ' :: ' + [...route, hop].join(' -> '));
      }
      return;
    }
    if (!edge.target || visited.has(edge.target)) return;
    // App-owned modules are checked at their own dependency edges. Continue through
    // shared modules to surface dependencies concealed by package exports.
    if (appPath.test(edge.target) && layerPath.test(edge.target)) return;
    const target = graph.get(edge.target);
    if (!target) return;
    visited.add(edge.target);
    for (const dependency of target.dependencies) {
      follow(edge.target, dependency, [...route, edge.target], visited, reported);
    }
  }

  for (const edge of module.dependencies) {
    follow(source, edge, [source], new Set([source]), new Set());
  }
  return violations;
}

export function architectureViolations(graph: SourceGraph): string[] {
  const violations: string[] = [];
  for (const [file, source] of graph) {
    if (file.startsWith('apps/') && (file.endsWith('.store.ts') || file.includes('/interfaces/'))) {
      violations.push('legacy-path :: ' + file);
    }
    violations.push(...sourceViolations(file, source.ast));
    if (!testFile.test(file)) {
      violations.push(...importViolations(file, graph), ...handlerViolations(file, source, graph));
    }
  }
  return [...new Set(violations)].sort();
}
