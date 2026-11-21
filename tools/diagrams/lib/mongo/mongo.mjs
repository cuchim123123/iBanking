import path from 'node:path';
import { DIAGRAMS_DIR, ROOT, finalizeSvg, readText } from '../common.mjs';
import { renderGraphviz } from '../erd/erd.mjs';

export const MONGO_MODEL_FILE = path.join(DIAGRAMS_DIR, '02-mongodb-model.json');
const MONGO_SERVICE_FILE = path.join(
  ROOT,
  'apps/history-projection-service/src/projection/infrastructure/persistence/mongo-read.service.ts',
);

const FONT = 'Arial';
const BADGE_COLORS = {
  PK: '#b45309',
  IDX: '#047857',
  EMB: '#1d4ed8',
  ARR: '#6d28d9',
};

const esc = (text) =>
  String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const escMultiline = (text) => esc(text).replace(/\n/g, '<BR ALIGN="LEFT"/>');

export function loadMongoModel() {
  return JSON.parse(readText(MONGO_MODEL_FILE));
}

/** Validates 02-mongodb-model.json against history-projection-service's mongo-read.service.ts. */
export function validateMongoModel(model) {
  const problems = [];
  const source = readText(MONGO_SERVICE_FILE);

  const constBlock =
    /export const MONGO_COLLECTIONS = \{([\s\S]*?)\} as const/.exec(source)?.[1] ?? '';
  const codeCollections = [...constBlock.matchAll(/:\s*'([^']+)'/g)].map((m) => m[1]);
  const modelCollections = model.collections.map((c) => c.name);

  for (const name of codeCollections) {
    if (!modelCollections.includes(name)) {
      problems.push(`Mongo model is missing collection "${name}" from mongo-read.service.ts`);
    }
  }
  for (const name of modelCollections) {
    if (!codeCollections.includes(name)) {
      problems.push(`Mongo model declares unknown collection "${name}" not in MONGO_COLLECTIONS`);
    }
  }

  for (const col of model.collections) {
    for (const idx of col.indexes) {
      const idxName = idx.split(/\s+/)[0];
      if (!source.includes(`'${idxName}'`)) {
        problems.push(
          `Mongo collection ${col.name} lists index ${idxName} not found in mongo-read.service.ts`,
        );
      }
    }
    for (const field of col.fields) {
      if (!new RegExp(`\\b${field.name}\\b`).test(source)) {
        problems.push(
          `Mongo collection ${col.name} lists field ${field.name} not found in mongo-read.service.ts`,
        );
      }
    }
  }

  const byName = new Map(model.collections.map((c) => [c.name, c]));
  for (const link of model.links) {
    const srcCol = byName.get(link.fromCollection);
    const dstCol = byName.get(link.toCollection);
    if (!srcCol) problems.push(`Mongo link ${link.id}: unknown source ${link.fromCollection}`);
    if (!dstCol) problems.push(`Mongo link ${link.id}: unknown target ${link.toCollection}`);
    if (srcCol && !srcCol.fields.some((f) => f.name === link.fromField)) {
      problems.push(`Mongo link ${link.id}: ${link.fromCollection} has no field ${link.fromField}`);
    }
    if (dstCol && !dstCol.fields.some((f) => f.name === link.toField)) {
      problems.push(`Mongo link ${link.id}: ${link.toCollection} has no field ${link.toField}`);
    }
  }
  return problems;
}

function collectionTable(col) {
  const isPrimary = col.name === 'payment_history_cases';
  const headerColor = isPrimary ? '#0f766e' : '#1e3a5f';
  const softBg = isPrimary ? '#f0fdfa' : '#f8fafc';
  const rows = col.fields
    .map((field, index) => {
      const bg = index % 2 === 0 ? '#ffffff' : softBg;
      const badge = field.badge
        ? `<FONT COLOR="${BADGE_COLORS[field.badge] ?? '#475569'}" POINT-SIZE="9"><B>${esc(field.badge)}</B></FONT>`
        : '&#160;';
      return (
        `<TR>` +
        `<TD PORT="${field.name}_w" ALIGN="LEFT" CELLPADDING="4" BGCOLOR="${bg}" WIDTH="36">${badge}</TD>` +
        `<TD ALIGN="LEFT" CELLPADDING="4" BGCOLOR="${bg}" VALIGN="TOP"><FONT POINT-SIZE="12">${esc(field.name)}</FONT></TD>` +
        `<TD PORT="${field.name}_e" ALIGN="LEFT" CELLPADDING="4" BGCOLOR="${bg}"><FONT POINT-SIZE="10" COLOR="#475569">${escMultiline(field.type)}</FONT></TD>` +
        `</TR>`
      );
    })
    .join('\n      ');
  const idxFooter = col.indexes
    .map(
      (idx) =>
        `<TR><TD COLSPAN="3" ALIGN="LEFT" CELLPADDING="3" BGCOLOR="#f1f5f9"><FONT POINT-SIZE="9" COLOR="#475569">IDX: ${esc(idx)}</FONT></TD></TR>`,
    )
    .join('\n      ');
  const topicFooter = `<TR><TD COLSPAN="3" ALIGN="LEFT" CELLPADDING="3" BGCOLOR="#eef2ff"><FONT POINT-SIZE="9" COLOR="#3730a3">CDC: ${esc(col.sourceTopics.join(' · '))}</FONT></TD></TR>`;
  return `<
    <TABLE BORDER="1" COLOR="#94a3b8" CELLBORDER="0" CELLSPACING="0" CELLPADDING="0">
      <TR><TD COLSPAN="3" BGCOLOR="${headerColor}" CELLPADDING="6"><FONT COLOR="white" POINT-SIZE="13"><B>${esc(col.name)}</B></FONT></TD></TR>
      <TR><TD COLSPAN="3" BGCOLOR="#e2e8f0" CELLPADDING="4" ALIGN="LEFT"><FONT POINT-SIZE="10" COLOR="#1e293b">${esc(col.role)}</FONT></TD></TR>
      ${rows}
      ${idxFooter}
      ${topicFooter}
    </TABLE>
  >`;
}

export function renderMongoModel(model) {
  const lines = [
    'digraph MongoReadModel {',
    `  graph [rankdir=LR, splines=spline, pad="0.3", nodesep="0.32", ranksep="0.9", bgcolor="white", fontname="${FONT}", fontsize=20, labelloc=t, labeljust=l, label=<<B>${esc(model.title)}</B><BR ALIGN="LEFT"/><FONT POINT-SIZE="12" COLOR="#475569">${esc(model.subtitle)}</FONT><BR ALIGN="LEFT"/><BR ALIGN="LEFT"/>>];`,
    `  node [shape=plain, fontname="${FONT}"];`,
    `  edge [fontname="${FONT}", fontsize=10, color="#0f766e", penwidth=1.4];`,
    `  subgraph cluster_rs0 {`,
    `    label=<<B>${esc(model.deployment)}</B>>; labeljust=l; fontname="${FONT}"; fontsize=13; style="rounded,filled"; color="#cbd5e1"; fillcolor="#f8fafc"; margin=14;`,
  ];
  for (const col of model.collections) {
    lines.push(`    ${col.name} [label=${collectionTable(col)}];`);
  }
  lines.push('  }');

  for (const link of model.links) {
    lines.push(
      `  ${link.fromCollection}:"${link.fromField}_e":e -> ${link.toCollection}:"${link.toField}_w":w ` +
        `[id="${link.id}", style=dashed, arrowhead=vee, label="${esc(link.label)}", fontcolor="#0f766e", tooltip="${esc(link.label)}"];`,
    );
  }
  lines.push('}');

  const raw = renderGraphviz(lines.join('\n'));
  const m = /viewBox="([\d.-]+) ([\d.-]+) ([\d.]+) ([\d.]+)"/.exec(raw);
  const [, minX, minY, w, h] = m.map(Number);
  const pad = 18;
  const legendY = minY + h + 18;
  const legendSvg =
    `<g class="legend" transform="translate(${minX + pad} ${legendY})" font-family="Arial, Helvetica, sans-serif" font-size="11" fill="#334155">` +
    `<line x1="0" y1="-12" x2="${w - pad * 2}" y2="-12" stroke="#cbd5e1" stroke-width="1"/>` +
    `<text x="0" y="4" font-weight="bold">Fields</text>` +
    `<text x="64" y="4" font-size="10" font-weight="bold" fill="#b45309">PK</text><text x="84" y="4">document _id</text>` +
    `<text x="180" y="4" font-size="10" font-weight="bold" fill="#047857">IDX</text><text x="204" y="4">indexed field</text>` +
    `<text x="294" y="4" font-size="10" font-weight="bold" fill="#1d4ed8">EMB</text><text x="322" y="4">embedded subdocument</text>` +
    `<text x="466" y="4" font-size="10" font-weight="bold" fill="#6d28d9">ARR</text><text x="494" y="4">array field</text>` +
    `<line x1="575" y1="0" x2="625" y2="0" stroke="#0f766e" stroke-width="1.4" stroke-dasharray="5 3"/>` +
    `<text x="633" y="4">projection enrichment / rs0 transaction link</text>` +
    `</g>`;
  const totalH = h + 38;
  const withLegend = raw
    .replace(m[0], `viewBox="${minX} ${minY} ${w} ${totalH}"`)
    .replace(/<\/svg>\s*$/, `${legendSvg}</svg>`);
  return finalizeSvg(withLegend, '02-mongodb-read-model');
}
