import fs from 'node:fs';
import path from 'node:path';
import {
  DIAGRAMS_DIR,
  MANIFEST_PATH,
  PREVIEWS_DIR,
  ROOT,
  SIZE_BUDGET,
  parseSvgStrict,
  readText,
  sha256File,
  sha256Text,
  svgSize,
} from './lib/common.mjs';
import { loadErdContext } from './lib/erd/erd.mjs';
import { buildDot } from './lib/erd/dot.mjs';
import { verifyErdSvg } from './lib/erd/verify-svg.mjs';
import { loadMongoModel, validateMongoModel } from './lib/mongo/mongo.mjs';

async function main() {
  const problems = [];
  const warnings = [];

  // 1. Validate DBML against live PostgreSQL migrations & verify rendered ERD connector geometry
  const erdCtx = await loadErdContext();
  problems.push(...erdCtx.problems);

  for (const view of erdCtx.views.views) {
    const svgPath = path.join(PREVIEWS_DIR, `${view.id}.svg`);
    if (!fs.existsSync(svgPath)) {
      problems.push(`Missing rendered ERD preview ${view.id}.svg`);
      continue;
    }
    const svg = readText(svgPath);
    const { connectors } = buildDot(view, erdCtx);
    const verification = verifyErdSvg(svg, connectors, view.id);
    problems.push(...verification.problems);
  }

  // 2. Validate MongoDB read model against mongo-read.service.ts
  const mongoModel = loadMongoModel();
  problems.push(...validateMongoModel(mongoModel));

  // 3. Validate PlantUML semantic hygiene on use case diagrams
  const useCaseFiles = fs
    .readdirSync(DIAGRAMS_DIR)
    .filter((f) => f.endsWith('.puml') && f.includes('use-case'))
    .sort();
  if (useCaseFiles.length === 0) {
    problems.push('No PlantUML use case diagrams found under docs/diagrams');
  }
  for (const useCaseFile of useCaseFiles) {
    const useCaseSrc = readText(path.join(DIAGRAMS_DIR, useCaseFile));
    if (/\bencrypted\b|\bAES-GCM\b|\bPrisma\b|\botp_outbox\b/i.test(useCaseSrc)) {
      problems.push(`${useCaseFile} mixes implementation details into user-goal use cases`);
    }
  }

  // 4. Validate every rendered preview SVG and manifest freshness
  if (!fs.existsSync(MANIFEST_PATH)) {
    problems.push('Missing docs/diagrams/previews/manifest.json; run pnpm diagrams:build');
  } else {
    const manifest = JSON.parse(readText(MANIFEST_PATH));
    const expectedFiles = new Set([
      ...erdCtx.views.views.map((v) => `${v.id}.svg`),
      '02-mongodb-read-model.svg',
      ...fs
        .readdirSync(DIAGRAMS_DIR)
        .filter((f) => f.endsWith('.puml') || f.endsWith('.mmd'))
        .map((f) => f.replace(/\.(puml|mmd)$/, '.svg')),
    ]);

    for (const file of expectedFiles) {
      const svgPath = path.join(PREVIEWS_DIR, file);
      if (!fs.existsSync(svgPath)) {
        problems.push(`Missing preview SVG: ${file}`);
        continue;
      }
      const svg = readText(svgPath);
      try {
        parseSvgStrict(svg, file);
      } catch (err) {
        problems.push(err.message);
        continue;
      }
      if (!svg.includes('data-diagram-background="true"')) {
        problems.push(`${file}: missing opaque white background rect`);
      }
      const { width, height } = svgSize(svg);
      const isAppendix = file === '02-physical-erd.svg';
      if (!isAppendix && (width > SIZE_BUDGET.maxWidth || height > SIZE_BUDGET.maxHeight)) {
        warnings.push(
          `${file}: canvas ${width}x${height} exceeds readable budget (${SIZE_BUDGET.maxWidth}x${SIZE_BUDGET.maxHeight})`,
        );
      }

      const entry = manifest.diagrams?.[file];
      if (!entry) {
        problems.push(`manifest.json is missing entry for ${file}`);
        continue;
      }
      if (entry.svgSha256 !== sha256File(svgPath)) {
        problems.push(
          `${file}: preview modified without updating manifest.json (run pnpm diagrams:build)`,
        );
      }
      for (const [srcRel, expectedHash] of Object.entries(entry.sources ?? {})) {
        const fullSrc = path.join(ROOT, srcRel);
        if (!fs.existsSync(fullSrc) || sha256Text(fullSrc) !== expectedHash) {
          problems.push(
            `${file}: source ${srcRel} changed since last build (run pnpm diagrams:build)`,
          );
        }
      }
    }

    for (const existing of fs.readdirSync(PREVIEWS_DIR).filter((f) => f.endsWith('.svg'))) {
      if (!expectedFiles.has(existing)) {
        problems.push(`Orphan SVG preview exists with no source view: ${existing}`);
      }
    }
  }

  for (const w of warnings) console.warn(`WARN: ${w}`);
  if (problems.length > 0) {
    console.error(`Diagram validation failed (${problems.length} issue(s)):`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log('All diagram sources, ERDs, MongoDB model, and rendered SVG previews verified.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
