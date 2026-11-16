import { DATABASES, loadSqlSchema } from './sql-schema.mjs';

const setKey = (columns) => [...columns].sort().join(',');
const listKey = (columns) => columns.join(',');

/**
 * Cross-checks the editable ERD sources against the executable truth (the SQL migrations).
 * Returns the verified physical foreign keys (with derived cardinalities) and any problems.
 *
 * @returns {Promise<{ problems: string[], foreignKeys: object[], sql: Map<string, Map<string, object>> }>}
 */
export async function validateErd(model, views) {
  const problems = [];
  const sqlBySchema = new Map();
  for (const schema of Object.keys(DATABASES)) {
    sqlBySchema.set(schema, await loadSqlSchema(schema));
  }

  // ---- tables / columns / keys -------------------------------------------------------------
  for (const [schema, sqlTables] of sqlBySchema) {
    const dbmlTables = [...model.tables.values()].filter((table) => table.schema === schema);
    const dbmlNames = new Set(dbmlTables.map((table) => table.name));
    for (const name of sqlTables.keys()) {
      if (!dbmlNames.has(name))
        problems.push(`DBML is missing table ${schema}.${name} (exists in SQL)`);
    }
    for (const table of dbmlTables) {
      const sql = sqlTables.get(table.name);
      if (!sql) {
        problems.push(`DBML table ${table.id} does not exist in the ${schema} migrations`);
        continue;
      }
      const dbmlColumns = new Map(table.columns.map((column) => [column.name, column]));
      for (const name of sql.columns.keys()) {
        if (!dbmlColumns.has(name)) problems.push(`${table.id}: DBML is missing column "${name}"`);
      }
      for (const [name, column] of dbmlColumns) {
        const actual = sql.columns.get(name);
        if (!actual) {
          problems.push(`${table.id}: DBML column "${name}" does not exist in SQL`);
          continue;
        }
        if (actual.type !== column.type) {
          problems.push(
            `${table.id}.${name}: type ${column.type} in DBML but ${actual.type} in SQL`,
          );
        }
        if (actual.notNull !== column.notNull) {
          problems.push(
            `${table.id}.${name}: ${column.notNull ? 'NOT NULL' : 'nullable'} in DBML but ${actual.notNull ? 'NOT NULL' : 'nullable'} in SQL`,
          );
        }
      }
      if (setKey(sql.primaryKey) !== setKey(table.primaryKey)) {
        problems.push(
          `${table.id}: primary key (${table.primaryKey.join(', ')}) in DBML but (${sql.primaryKey.join(', ')}) in SQL`,
        );
      }
      const sqlUnique = new Set(sql.uniques.map(setKey));
      const dbmlUnique = new Set(table.uniques.map(setKey));
      for (const key of sqlUnique) {
        if (!dbmlUnique.has(key)) problems.push(`${table.id}: DBML is missing UNIQUE (${key})`);
      }
      for (const key of dbmlUnique) {
        if (!sqlUnique.has(key))
          problems.push(`${table.id}: DBML declares UNIQUE (${key}) absent in SQL`);
      }
      const sqlPartial = new Set(sql.partialUniques.map((entry) => setKey(entry.columns)));
      const dbmlPartial = new Set(table.partialUniques.map((entry) => setKey(entry.columns)));
      for (const key of sqlPartial) {
        if (!dbmlPartial.has(key)) {
          problems.push(`${table.id}: DBML is missing partial unique index (${key})`);
        }
      }
      for (const key of dbmlPartial) {
        if (!sqlPartial.has(key)) {
          problems.push(`${table.id}: DBML declares partial unique index (${key}) absent in SQL`);
        }
      }
    }
  }

  // ---- physical foreign keys ---------------------------------------------------------------
  const sqlFks = new Map();
  for (const [schema, sqlTables] of sqlBySchema) {
    for (const table of sqlTables.values()) {
      for (const fk of table.foreignKeys) {
        const id = `${schema}.${table.name}(${listKey(fk.columns)})->${schema}.${fk.refTable}(${listKey(fk.refColumns)})`;
        sqlFks.set(id, { schema, table, fk });
      }
    }
  }
  const dbmlFks = new Map();
  for (const ref of model.refs) {
    const id = `${ref.child.table}(${listKey(ref.child.columns)})->${ref.parent.table}(${listKey(ref.parent.columns)})`;
    if (ref.child.table.split('.')[0] !== ref.parent.table.split('.')[0]) {
      problems.push(`DBML ref ${id} crosses databases; cross-database FKs must never be modelled`);
    }
    dbmlFks.set(id, ref);
  }
  for (const id of sqlFks.keys()) {
    if (!dbmlFks.has(id)) problems.push(`FK in SQL but not in DBML (or reversed): ${id}`);
  }
  for (const id of dbmlFks.keys()) {
    if (!sqlFks.has(id)) problems.push(`FK in DBML but not in SQL (or reversed): ${id}`);
  }

  const foreignKeys = [];
  for (const [id, { schema, table, fk }] of sqlFks) {
    if (!dbmlFks.has(id)) continue;
    const parentNullable = fk.columns.some((column) => !table.columns.get(column).notNull);
    const uniqueSets = [table.primaryKey, ...table.uniques].filter((set) => set.length > 0);
    const childUnique = uniqueSets.some((set) =>
      set.every((column) => fk.columns.includes(column)),
    );
    foreignKeys.push({
      id,
      child: { table: `${schema}.${table.name}`, columns: fk.columns },
      parent: { table: `${schema}.${fk.refTable}`, columns: fk.refColumns },
      parentMultiplicity: parentNullable ? '0..1' : '1',
      childMultiplicity: childUnique ? '0..1' : '0..*',
      composite: fk.columns.length > 1,
    });
  }
  foreignKeys.sort((a, b) => a.id.localeCompare(b.id));

  // ---- logical (non-FK) references and views ------------------------------------------------
  const column = (ref) => {
    const parts = ref.split('.');
    const name = parts.pop();
    const table = model.tables.get(parts.join('.'));
    return { table, column: table?.columns.find((candidate) => candidate.name === name), name };
  };
  const physicalChildColumns = new Set(
    foreignKeys.flatMap((fk) => fk.child.columns.map((name) => `${fk.child.table}.${name}`)),
  );
  for (const logical of views.logicalReferences) {
    const from = column(logical.from);
    const to = column(logical.to);
    if (!from.column) problems.push(`logical ${logical.id}: unknown column ${logical.from}`);
    if (!to.column) problems.push(`logical ${logical.id}: unknown column ${logical.to}`);
    if (!from.column || !to.column) continue;
    if (physicalChildColumns.has(logical.from)) {
      problems.push(`logical ${logical.id}: ${logical.from} is already a physical FK`);
    }
    const crossDatabase = from.table.schema !== to.table.schema;
    if (logical.scope === 'cross-context' && !crossDatabase) {
      problems.push(
        `logical ${logical.id}: scope cross-context but both columns are in one database`,
      );
    }
    if (logical.scope === 'same-database' && crossDatabase) {
      problems.push(
        `logical ${logical.id}: scope same-database but the columns are in different databases`,
      );
    }
    if (from.column.type !== to.column.type) {
      problems.push(
        `logical ${logical.id}: type mismatch ${from.column.type} vs ${to.column.type}`,
      );
    }
  }

  const shownAsFull = new Set();
  for (const view of views.views) {
    for (const id of [...view.tables, ...(view.stubs ?? [])]) {
      if (!model.tables.has(id)) problems.push(`view ${view.id}: unknown table ${id}`);
    }
    for (const id of view.tables) shownAsFull.add(id);
    for (const [id, columns] of Object.entries(view.columns ?? {})) {
      const table = model.tables.get(id);
      for (const name of columns) {
        if (!table?.columns.some((candidate) => candidate.name === name)) {
          problems.push(`view ${view.id}: ${id} has no column "${name}"`);
        }
      }
    }
  }
  for (const id of model.tables.keys()) {
    const partial = views.views.some((view) => view.columns?.[id]);
    if (!shownAsFull.has(id)) problems.push(`table ${id} is not shown by any ERD view`);
    else if (!views.views.some((view) => view.tables.includes(id) && !view.columns?.[id])) {
      if (partial) problems.push(`table ${id} is only shown with a column subset`);
    }
  }

  return { problems, foreignKeys, sql: sqlBySchema };
}
