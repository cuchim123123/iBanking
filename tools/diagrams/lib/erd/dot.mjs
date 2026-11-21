/**
 * Graphviz DOT generation for ERD views.
 *
 * Every column row exposes two HTML-table ports (`<column>_w` on the left cell, `<column>_e` on the
 * right cell). Connectors are attached to those ports, so a relationship always terminates on the
 * exact FK / referenced-key row instead of an arbitrary point on the table boundary.
 */

const PALETTE = {
  bank: { header: '#1d4ed8', soft: '#eff6ff' },
  account: { header: '#1d4ed8', soft: '#eff6ff' },
  payment: { header: '#1e40af', soft: '#eff6ff' },
  verification: { header: '#0369a1', soft: '#f0f9ff' },
  ledger: { header: '#0f766e', soft: '#f0fdfa' },
  notification: { header: '#4338ca', soft: '#eef2ff' },
  reconciliation: { header: '#334155', soft: '#f8fafc' },
  tuition: { header: '#0f766e', soft: '#f0fdfa' },
  student: { header: '#6d28d9', soft: '#f5f3ff' },
  stub: { header: '#64748b', soft: '#f8fafc' },
};

const BADGE_COLORS = { PK: '#b45309', FK: '#1d4ed8', UQ: '#047857', LR: '#c2410c' };
const FONT = 'Arial';

/** Crow's-foot symbols (nearest the table first), Graphviz arrow shapes. */
export const ARROW_SHAPES = {
  parent: { 1: 'teetee', '0..1': 'teeodot' },
  child: { '0..*': 'crowodot', '0..1': 'teeodot' },
};

const esc = (text) =>
  String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export const nodeId = (tableId) => tableId.replace(/\./g, '__');

function badgeHtml(badges) {
  if (badges.length === 0) return '&#160;';
  return badges
    .map((badge) => `<FONT COLOR="${BADGE_COLORS[badge]}" POINT-SIZE="9"><B>${badge}</B></FONT>`)
    .join(' ');
}

function footerRows(table, shownColumns, columnsHidden) {
  const lines = [];
  if (table.primaryKey.length > 1) lines.push(`PK (${table.primaryKey.join(', ')})`);
  for (const columns of table.uniques) {
    if (columns.length > 1) lines.push(`UQ (${columns.join(', ')})`);
  }
  for (const partial of table.partialUniques) {
    const condition = (partial.note ?? '').replace(/^partial:\s*/i, '');
    lines.push(`UQ (${partial.columns.join(', ')}) ${condition}`.trim());
  }
  if (columnsHidden > 0) {
    lines.push(
      `+ ${columnsHidden} more column${columnsHidden === 1 ? '' : 's'} (see canonical ERD)`,
    );
  }
  return lines
    .map(
      (line) =>
        `<TR><TD COLSPAN="4" ALIGN="LEFT" CELLPADDING="3" BGCOLOR="#f1f5f9"><FONT POINT-SIZE="9" COLOR="#475569">${esc(line)}</FONT></TD></TR>`,
    )
    .join('\n      ');
}

/**
 * @param {object} table DBML table model
 * @param {{ columns: string[], stub: boolean, foreignKeyColumns: Set<string>, logicalColumns: Set<string> }} options
 */
export function tableLabel(table, options) {
  const palette = options.stub ? PALETTE.stub : PALETTE[table.schema];
  const shown = table.columns.filter((column) => options.columns.includes(column.name));
  const hidden = table.columns.length - shown.length;
  const rows = shown
    .map((column, index) => {
      const badges = [];
      if (table.primaryKey.includes(column.name)) badges.push('PK');
      if (options.foreignKeyColumns.has(column.name)) badges.push('FK');
      if (
        !table.primaryKey.includes(column.name) &&
        table.uniques.some((set) => set.length === 1 && set[0] === column.name)
      ) {
        badges.push('UQ');
      }
      if (options.logicalColumns.has(column.name)) badges.push('LR');
      const band = index % 2 === 0 ? '#ffffff' : palette.soft;
      const nullable = column.notNull
        ? '&#160;'
        : '<FONT POINT-SIZE="9" COLOR="#94a3b8">NULL</FONT>';
      return (
        `<TR>` +
        `<TD PORT="${column.name}_w" ALIGN="LEFT" CELLPADDING="4" BGCOLOR="${band}" WIDTH="44">${badgeHtml(badges)}</TD>` +
        `<TD ALIGN="LEFT" CELLPADDING="4" BGCOLOR="${band}"><FONT POINT-SIZE="12">${esc(column.name)}</FONT></TD>` +
        `<TD ALIGN="LEFT" CELLPADDING="4" BGCOLOR="${band}"><FONT POINT-SIZE="11" COLOR="#64748b">${esc(column.type)}</FONT></TD>` +
        `<TD PORT="${column.name}_e" ALIGN="RIGHT" CELLPADDING="4" BGCOLOR="${band}">${nullable}</TD>` +
        `</TR>`
      );
    })
    .join('\n      ');
  const title = options.stub ? `<I>${esc(table.name)}</I>` : `<B>${esc(table.name)}</B>`;
  return `<
    <TABLE BORDER="1" COLOR="#94a3b8" CELLBORDER="0" CELLSPACING="0" CELLPADDING="0"${options.stub ? ' STYLE="dashed"' : ''}>
      <TR><TD COLSPAN="4" BGCOLOR="${palette.header}" CELLPADDING="6"><FONT COLOR="white" POINT-SIZE="13">${title}</FONT></TD></TR>
      ${rows}
      ${footerRows(table, shown, hidden)}
    </TABLE>
  >`;
}

function edgeId(prefix, index) {
  return `${prefix}-${String(index).padStart(2, '0')}`;
}

/**
 * Build the DOT source and the list of connectors the SVG must contain.
 * @returns {{ dot: string, connectors: object[] }}
 */
export function buildDot(view, ctx) {
  const { model, foreignKeys, logicalReferences } = ctx;
  const connectors = [];
  const shownTables = new Set([...view.tables, ...(view.stubs ?? [])]);

  const physical = foreignKeys.filter(
    (fk) => shownTables.has(fk.child.table) && shownTables.has(fk.parent.table),
  );
  const logical = (view.logical ?? []).map((id) => {
    const found = logicalReferences.find((entry) => entry.id === id);
    if (!found) throw new Error(`view ${view.id}: unknown logical reference ${id}`);
    return found;
  });

  const splitRef = (ref) => {
    const parts = ref.split('.');
    return { table: parts.slice(0, -1).join('.'), column: parts.at(-1) };
  };

  // Columns each table must expose (connector endpoints), keyed by table id.
  const required = new Map();
  const need = (tableId, column) => {
    if (!required.has(tableId)) required.set(tableId, new Set());
    required.get(tableId).add(column);
  };
  for (const fk of physical) {
    fk.child.columns.forEach((column) => need(fk.child.table, column));
    fk.parent.columns.forEach((column) => need(fk.parent.table, column));
  }
  for (const entry of logical) {
    const from = splitRef(entry.from);
    const to = splitRef(entry.to);
    need(from.table, from.column);
    need(to.table, to.column);
  }

  const fkColumnsByTable = new Map();
  for (const fk of foreignKeys) {
    const set = fkColumnsByTable.get(fk.child.table) ?? new Set();
    fk.child.columns.forEach((column) => set.add(column));
    fkColumnsByTable.set(fk.child.table, set);
  }
  const lrColumnsByTable = new Map();
  for (const entry of logicalReferences) {
    const from = splitRef(entry.from);
    const set = lrColumnsByTable.get(from.table) ?? new Set();
    set.add(from.column);
    lrColumnsByTable.set(from.table, set);
  }

  const lines = [];
  lines.push('digraph ERD {');
  lines.push(
    `  graph [rankdir=LR, splines=spline, pad="0.3", nodesep="${view.nodesep ?? 0.35}", ranksep="${view.ranksep ?? 1.0}", bgcolor="white", fontname="${FONT}", fontsize=20, labelloc=t, labeljust=l, newrank=true, label=<<B>${esc(view.title)}</B><BR ALIGN="LEFT"/><FONT POINT-SIZE="12" COLOR="#475569">${esc(view.subtitle)}</FONT><BR ALIGN="LEFT"/><BR ALIGN="LEFT"/>>];`,
  );
  lines.push(`  node [shape=plain, fontname="${FONT}"];`);
  lines.push(`  edge [fontname="${FONT}", fontsize=10, color="#334155", penwidth=1.3];`);

  const emitNode = (tableId, stub) => {
    const table = model.tables.get(tableId);
    let columns;
    if (view.columns?.[tableId]) columns = view.columns[tableId];
    else if (stub) {
      columns = table.columns
        .map((column) => column.name)
        .filter((name) => required.get(tableId)?.has(name));
    } else columns = table.columns.map((column) => column.name);
    // Always keep table column order stable.
    columns = table.columns.map((column) => column.name).filter((name) => columns.includes(name));
    for (const name of required.get(tableId) ?? []) {
      if (!columns.includes(name)) {
        throw new Error(
          `view ${view.id}: ${tableId}.${name} is a connector endpoint but not shown`,
        );
      }
    }
    return `    ${nodeId(tableId)} [label=${tableLabel(table, {
      columns,
      stub,
      foreignKeyColumns: fkColumnsByTable.get(tableId) ?? new Set(),
      logicalColumns: lrColumnsByTable.get(tableId) ?? new Set(),
    })}];`;
  };

  const emitted = new Set();
  const emit = (tableId, stub) => {
    if (emitted.has(tableId)) return;
    emitted.add(tableId);
    lines.push(emitNode(tableId, stub));
  };

  // Optional clusters (one per database) used by the cross-context view.
  if (view.clusters) {
    for (const cluster of view.clusters) {
      lines.push(`  subgraph cluster_${cluster.id} {`);
      lines.push(
        `    label=<<B>${esc(cluster.label)}</B>>; labeljust=l; fontname="${FONT}"; fontsize=13; style="rounded,filled"; color="#cbd5e1"; fillcolor="${cluster.fill ?? '#f8fafc'}"; margin=14;`,
      );
      for (const tableId of cluster.tables) emit(tableId, false);
      lines.push('  }');
    }
  }

  const standalone = new Set(view.standalone ?? []);
  if (standalone.size > 0) {
    lines.push('  subgraph cluster_standalone {');
    lines.push(
      `    label=<<I>Standalone tables: no physical foreign keys</I>>; labeljust=l; fontname="${FONT}"; fontsize=11; fontcolor="#64748b"; style="rounded,dashed"; color="#cbd5e1"; margin=12;`,
    );
    const chain = [...standalone];
    for (const tableId of chain) emit(tableId, false);
    chain.slice(1).forEach((tableId, index) => {
      lines.push(
        `    ${nodeId(chain[index])} -> ${nodeId(tableId)} [style=invis, constraint=true];`,
      );
    });
    lines.push('  }');
  }

  for (const tableId of view.tables) emit(tableId, false);
  for (const tableId of view.stubs ?? []) emit(tableId, true);

  let index = 0;
  for (const fk of physical) {
    fk.child.columns.forEach((childColumn, position) => {
      const parentColumn = fk.parent.columns[position];
      const id = edgeId('fk', ++index);
      connectors.push({
        id,
        kind: 'physical',
        child: { table: fk.child.table, column: childColumn },
        parent: { table: fk.parent.table, column: parentColumn },
        parentMultiplicity: fk.parentMultiplicity,
        childMultiplicity: fk.childMultiplicity,
        composite: fk.composite,
        fk: fk.id,
      });
      lines.push(
        `  ${nodeId(fk.parent.table)}:"${parentColumn}_e":e -> ${nodeId(fk.child.table)}:"${childColumn}_w":w ` +
          `[id="${id}", dir=both, arrowtail=${ARROW_SHAPES.parent[fk.parentMultiplicity]}, arrowhead=${ARROW_SHAPES.child[fk.childMultiplicity]}, arrowsize=1.1, ` +
          `tooltip="${esc(`${fk.child.table}.${childColumn} -> ${fk.parent.table}.${parentColumn}`)}"` +
          `${fk.composite ? ', color="#6d28d9"' : ''}];`,
      );
    });
  }

  for (const entry of logical) {
    const from = splitRef(entry.from);
    const to = splitRef(entry.to);
    const id = edgeId('lr', ++index);
    connectors.push({
      id,
      kind: 'logical',
      child: { table: from.table, column: from.column },
      parent: { table: to.table, column: to.column },
      logical: entry.id,
    });
    const label =
      view.edgeLabels && entry.label ? `, label="${esc(entry.label)}", fontcolor="#9a3412"` : '';
    lines.push(
      `  ${nodeId(to.table)}:"${to.column}_e":e -> ${nodeId(from.table)}:"${from.column}_w":w ` +
        `[id="${id}", dir=back, arrowtail=vee, arrowsize=1.1, style=dashed, color="#c2410c", penwidth=1.4${label}, ` +
        `tooltip="${esc(`${entry.from} ~> ${entry.to} (logical, no FK)`)}"];`,
    );
  }

  lines.push('}');
  return { dot: lines.join('\n'), connectors };
}
