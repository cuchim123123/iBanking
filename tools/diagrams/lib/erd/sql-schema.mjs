import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { ROOT, readText } from '../common.mjs';

const require = createRequire(`${ROOT}/package.json`);

/** DBML schema prefix -> database + migration directory (single source of truth for ownership). */
export const DATABASES = {
  account: { database: 'account_db', dir: 'apps/account-service/migrations' },
  payment: {
    database: 'payment_db',
    dir: 'apps/payment-service/src/payment/infrastructure/persistence/migrations',
  },
  verification: {
    database: 'verification_db',
    dir: 'apps/verification-service/src/verification/infrastructure/persistence/migrations',
  },
  ledger: {
    database: 'ledger_db',
    dir: 'apps/ledger-service/src/ledger/infrastructure/persistence/migrations',
  },
  notification: {
    database: 'notification_db',
    dir: 'apps/notification-service/src/notification/infrastructure/persistence/migrations',
  },
  reconciliation: {
    database: 'reconciliation_db',
    dir: 'apps/reconciliation-service/migrations',
  },
  tuition: { database: 'tuition-db', dir: 'apps/tuition/migrations' },
  student: { database: 'student-db', dir: 'apps/student-management/migrations' },
};

const TYPE_ALIASES = {
  int4: 'integer',
  int8: 'bigint',
  int2: 'smallint',
  bool: 'boolean',
  varchar: 'text',
  timestamptz: 'timestamptz',
};

export function normalizeType(name) {
  const lower = String(name).toLowerCase();
  return TYPE_ALIASES[lower] ?? lower;
}

export function migrationFiles(schema) {
  const dir = path.join(ROOT, DATABASES[schema].dir);
  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort()
    .map((file) => path.join(dir, file));
}

const names = (list) => (list ?? []).map((item) => item.String.sval);
const lastName = (typeName) => typeName.names.map((item) => item.String.sval).at(-1);

function emptyTable(name) {
  return {
    name,
    columns: new Map(),
    primaryKey: [],
    uniques: [],
    partialUniques: [],
    foreignKeys: [],
    uniqueConstraints: new Map(),
  };
}

function addColumn(table, def) {
  const column = {
    name: def.colname,
    type: normalizeType(lastName(def.typeName)),
    notNull: false,
  };
  table.columns.set(column.name, column);
  for (const wrapper of def.constraints ?? []) {
    applyConstraint(table, wrapper.Constraint, [column.name]);
  }
}

function generatedConstraintName(tableName, columns, suffix) {
  // The unquoted identifiers used in the migrations are ASCII. PostgreSQL reserves
  // room for both separators and the suffix, trimming the longer component first.
  const columnNames = columns.join('_');
  let tableLength = tableName.length;
  let columnLength = columnNames.length;
  while (tableLength + columnLength + suffix.length + 2 > 63) {
    if (tableLength > columnLength) tableLength--;
    else columnLength--;
  }
  return [tableName.slice(0, tableLength), columnNames.slice(0, columnLength), suffix].join('_');
}

function applyConstraint(table, constraint, ownColumns) {
  switch (constraint.contype) {
    case 'CONSTR_NOTNULL':
      for (const column of ownColumns) table.columns.get(column).notNull = true;
      break;
    case 'CONSTR_PRIMARY': {
      const keys = constraint.keys ? names(constraint.keys) : ownColumns;
      table.primaryKey = keys;
      for (const key of keys) table.columns.get(key).notNull = true;
      break;
    }
    case 'CONSTR_UNIQUE': {
      const columns = constraint.keys ? names(constraint.keys) : ownColumns;
      table.uniques.push(columns);
      const name = constraint.conname ?? generatedConstraintName(table.name, columns, 'key');
      table.uniqueConstraints.set(name, columns);
      break;
    }
    case 'CONSTR_FOREIGN': {
      const columns = constraint.fk_attrs?.length ? names(constraint.fk_attrs) : ownColumns;
      table.foreignKeys.push({
        columns,
        name: constraint.conname ?? generatedConstraintName(table.name, columns, 'fkey'),
        refTable: constraint.pktable.relname,
        refColumns: constraint.pk_attrs?.length ? names(constraint.pk_attrs) : null,
      });
      break;
    }
    default:
      break;
  }
}

/**
 * Replays every migration of one database with the real PostgreSQL parser (libpg-query) and
 * returns the resulting physical schema: tables, columns, PK, unique constraints/indexes and FKs.
 * @param {keyof typeof DATABASES} schema
 */
export async function loadSqlSchema(schema) {
  const { loadModule, parseSync } = require('libpg-query');
  await loadModule();
  const tables = new Map();

  for (const file of migrationFiles(schema)) {
    const { stmts } = parseSync(readText(file));
    for (const { stmt } of stmts) {
      if (stmt.CreateStmt) {
        const create = stmt.CreateStmt;
        const table = emptyTable(create.relation.relname);
        tables.set(table.name, table);
        for (const element of create.tableElts ?? []) {
          if (element.ColumnDef) addColumn(table, element.ColumnDef);
        }
        for (const element of create.tableElts ?? []) {
          if (element.Constraint) applyConstraint(table, element.Constraint, []);
        }
      } else if (stmt.AlterTableStmt) {
        const alter = stmt.AlterTableStmt;
        const table = tables.get(alter.relation.relname);
        if (!table) throw new Error(`${file}: ALTER of unknown table ${alter.relation.relname}`);
        for (const { AlterTableCmd: cmd } of alter.cmds) {
          if (cmd.subtype === 'AT_AddColumn') {
            if (!table.columns.has(cmd.def.ColumnDef.colname)) addColumn(table, cmd.def.ColumnDef);
          } else if (cmd.subtype === 'AT_DropNotNull') {
            table.columns.get(cmd.name).notNull = false;
          } else if (cmd.subtype === 'AT_DropConstraint') {
            const columns = table.uniqueConstraints.get(cmd.name);
            if (columns) {
              table.uniques = table.uniques.filter((keys) => keys !== columns);
              table.uniqueConstraints.delete(cmd.name);
            }
            table.foreignKeys = table.foreignKeys.filter((fk) => fk.name !== cmd.name);
          } else if (cmd.subtype === 'AT_AddConstraint') {
            applyConstraint(table, cmd.def.Constraint, []);
          } else if (cmd.subtype === 'AT_DropColumn') {
            if (cmd.name) table.columns.delete(cmd.name);
          }
        }
      } else if (stmt.IndexStmt) {
        const index = stmt.IndexStmt;
        if (!index.unique) continue;
        const table = tables.get(index.relation.relname);
        if (!table) continue;
        const columns = index.indexParams.map((param) => param.IndexElem.name);
        if (index.whereClause) {
          table.partialUniques.push({ columns, name: index.idxname });
        } else {
          table.uniques.push(columns);
        }
      } else if (stmt.DropStmt) {
        const drop = stmt.DropStmt;
        if (drop.removeType === 'OBJECT_TABLE') {
          for (const obj of drop.objects ?? []) {
            const items = obj.List?.items ?? [];
            const nameNode = items[items.length - 1];
            const tableName = nameNode?.String?.sval;
            if (tableName) tables.delete(tableName);
          }
        } else if (drop.removeType === 'OBJECT_INDEX') {
          for (const obj of drop.objects ?? []) {
            const items = obj.List?.items ?? [];
            const idxName = items[items.length - 1]?.String?.sval;
            if (!idxName) continue;
            for (const table of tables.values()) {
              table.partialUniques = table.partialUniques.filter((pu) => pu.name !== idxName);
            }
          }
        }
      }
    }
  }

  // Resolve `REFERENCES parent` shorthand to the parent's primary key.
  for (const table of tables.values()) {
    for (const fk of table.foreignKeys) {
      fk.refColumns ??= tables.get(fk.refTable).primaryKey;
    }
  }
  return tables;
}
