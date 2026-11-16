import fs from 'node:fs';
import path from 'node:path';
import {
  DIAGRAMS_DIR,
  MANIFEST_PATH,
  PREVIEWS_DIR,
  rel,
  sha256,
  sha256Text,
  svgSize,
  writeText,
} from './lib/common.mjs';
import { connectorReport, loadErdContext, renderErdViews } from './lib/erd/erd.mjs';
import { renderMermaid, mermaidVersion } from './lib/mermaid.mjs';
import { loadMongoModel, renderMongoModel, validateMongoModel } from './lib/mongo/mongo.mjs';
import { PLANTUML, graphvizVersion, renderPlantUml } from './lib/plantuml.mjs';

function failOn(problems, heading) {
  if (problems.length === 0) return;
  console.error(`${heading} (${problems.length}):`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

async function main() {
  const onlyArg = process.argv.find((a) => a.startsWith('--only='));
  const only = onlyArg ? new Set(onlyArg.slice(7).split(',')) : null;

  fs.mkdirSync(PREVIEWS_DIR, { recursive: true });
  const rendered = new Map(); // filename -> { svg, sources }

  // 1. ERDs (DBML verified against SQL migrations + Graphviz port-to-port rendering)
  if (!only || only.has('erd')) {
    const erdCtx = await loadErdContext();
    failOn(erdCtx.problems, 'ERD source validation failed');
    const erdOut = renderErdViews(erdCtx);
    failOn(erdOut.problems, 'Rendered ERD geometry verification failed');

    for (const [id, svg] of erdOut.svgs) {
      rendered.set(`${id}.svg`, {
        svg,
        sources: ['docs/diagrams/02-erd.dbml', 'docs/diagrams/erd-views.json'],
      });
    }
    writeText(
      path.join(DIAGRAMS_DIR, 'erd-connectors.md'),
      connectorReport(erdCtx, erdOut.connectors),
    );
  }

  // 2. MongoDB Read Model
  if (!only || only.has('mongo')) {
    const mongoModel = loadMongoModel();
    failOn(validateMongoModel(mongoModel), 'MongoDB read model validation failed');
    const mongoSvg = renderMongoModel(mongoModel);
    rendered.set('02-mongodb-read-model.svg', {
      svg: mongoSvg,
      sources: ['docs/diagrams/02-mongodb-model.json'],
    });
  }

  // 3. PlantUML Use Case diagram(s)
  if (!only || only.has('puml')) {
    const pumlFiles = fs
      .readdirSync(DIAGRAMS_DIR)
      .filter((f) => f.endsWith('.puml'))
      .sort()
      .map((f) => ({ id: f.replace(/\.puml$/, ''), file: path.join(DIAGRAMS_DIR, f) }));
    const pumlOut = await renderPlantUml(pumlFiles);
    for (const [id, svg] of pumlOut) {
      rendered.set(`${id}.svg`, { svg, sources: [`docs/diagrams/${id}.puml`] });
    }
  }

  // 4. Mermaid architecture, component, state, and sequence diagrams
  if (!only || only.has('mmd')) {
    const mmdFiles = fs
      .readdirSync(DIAGRAMS_DIR)
      .filter((f) => f.endsWith('.mmd'))
      .sort()
      .map((f) => ({ id: f.replace(/\.mmd$/, ''), file: path.join(DIAGRAMS_DIR, f) }));
    const mmdOut = await renderMermaid(mmdFiles);
    for (const [id, svg] of mmdOut) {
      rendered.set(`${id}.svg`, {
        svg,
        sources: [`docs/diagrams/${id}.mmd`, 'docs/diagrams/mermaid-config.json'],
      });
    }
  }

  const prevManifest = fs.existsSync(MANIFEST_PATH)
    ? JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'))
    : { diagrams: {} };

  const diagramsManifest = only ? { ...(prevManifest.diagrams ?? {}) } : {};
  for (const [filename, { svg, sources }] of [...rendered.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    const outFile = path.join(PREVIEWS_DIR, filename);
    writeText(outFile, svg);
    const { width, height } = svgSize(svg);
    const sourceHashes = Object.fromEntries(
      sources.map((src) => [src, sha256Text(path.join(DIAGRAMS_DIR, '..', '..', src))]),
    );
    diagramsManifest[filename] = {
      sources: sourceHashes,
      svgSha256: sha256(fs.readFileSync(outFile)),
      width,
      height,
    };
    console.log(`Generated ${rel(outFile)} (${width}x${height})`);
  }

  const manifest = {
    tooling: {
      plantuml: PLANTUML.version,
      graphviz: graphvizVersion(),
      mermaid: mermaidVersion(),
    },
    diagrams: Object.fromEntries(
      Object.entries(diagramsManifest).sort(([a], [b]) => a.localeCompare(b)),
    ),
  };
  writeText(MANIFEST_PATH, JSON.stringify(manifest, null, 2));
  console.log(`Wrote ${rel(MANIFEST_PATH)} (${rendered.size} rendered)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
