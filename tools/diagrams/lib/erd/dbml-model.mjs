import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { DIAGRAMS_DIR, ROOT, readText } from '../common.mjs';
import { normalizeType } from './sql-schema.mjs';

const require = createRequire(`${ROOT}/package.json`);

export const DBML_FILE = path.join(DIAGRAMS_DIR, '02-erd.dbml');
export const VIEWS_FILE = path.join(DIAGRAMS_DIR, 'erd-views.json');

const key = (schema, table) => `${schema}.${table}`;

/**
 * Parses the canonical DBML into a presentation model.
 *
 * Conventions enforced here (and re-verified against the SQL migrations by validate.mjs):
 *  - Every `ref` is a *physical* foreign key inside one database. Logical, non-FK references
 *    live in erd-views.json and are never expressed as DBML refs.
 *  - The child (FK holder) of a ref is the `*` endpoint; for 1:1 refs it is the table that declares
 *    the inline ref, or the first endpoint of a top-level `Ref:`.
 */
export function loadDbmlModel() {
  const { Parser } = require('@dbml/core');
  const database = Parser.parseDBMLToJSONv2(readText(DBML_FILE));

  const tables = new Map();
  const inline = new Set();
  for (const table of database.tables) {
    const model = {
      schema: table.schemaName,
      name: table.name,
      id: key(table.schemaName, table.name),
      note: table.note?.value ?? null,
      columns: [],
      primaryKey: [],
      uniques: [],
      partialUniques: [],
    };
    for (const field of table.fields) {
      model.columns.push({
        name: field.name,
        type: normalizeType(field.type.type_name),
        notNull: Boolean(field.not_null || field.pk),
        note: field.note?.value ?? null,
      });
      if (field.pk) model.primaryKey.push(field.name);
      if (field.unique) model.uniques.push([field.name]);
      for (const ref of field.inline_refs ?? []) {
        inline.add(
          `${model.id}.${field.name}->${key(ref.schemaName, ref.tableName)}.${ref.fieldNames.join(',')}`,
        );
      }
    }
    for (const index of table.indexes ?? []) {
      const columns = index.columns.map((column) => column.value);
      if (index.pk) {
        model.primaryKey = columns;
        for (const column of columns) {
          model.columns.find((candidate) => candidate.name === column).notNull = true;
        }
      } else if (index.unique) {
        const entry = { columns, name: index.name ?? null, note: index.note?.value ?? null };
        if (/^partial\b/i.test(entry.note ?? '')) model.partialUniques.push(entry);
        else model.uniques.push(columns);
      }
    }
    tables.set(model.id, model);
  }

  const refs = [];
  for (const ref of database.refs) {
    const [a, b] = ref.endpoints;
    const ends = [a, b].map((end) => ({
      schema: end.schemaName,
      table: end.tableName,
      id: key(end.schemaName, end.tableName),
      columns: end.fieldNames,
      relation: end.relation,
    }));
    const keyOf = (child, parent) =>
      `${child.id}.${child.columns.join(',')}->${parent.id}.${parent.columns.join(',')}`;
    let child;
    let parent;
    if (inline.has(keyOf(ends[0], ends[1]))) [child, parent] = ends;
    else if (inline.has(keyOf(ends[1], ends[0]))) [child, parent] = [ends[1], ends[0]];
    else if (ends[0].relation !== ends[1].relation) {
      [child, parent] = ends[0].relation === '*' ? [ends[0], ends[1]] : [ends[1], ends[0]];
    } else [child, parent] = ends;
    refs.push({
      child: { table: child.id, columns: child.columns },
      parent: { table: parent.id, columns: parent.columns },
    });
  }

  const notes = Object.fromEntries((database.notes ?? []).map((note) => [note.name, note.content]));
  return { tables, refs, notes };
}

export function loadViews() {
  return JSON.parse(fs.readFileSync(VIEWS_FILE, 'utf8'));
}
