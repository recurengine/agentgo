#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

// Exit codes are a contract with dev-desktop.sh: only EXIT_MISMATCH may trigger
// deleting the local database. Any unexpected failure falls back to EXIT_INFRA.
const EXIT_INFRA = 1;
const EXIT_MISMATCH = 2;

function parseOptions(argv) {
  const options = { db: undefined, migration: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--db') {
      options.db = argv[index + 1];
      index += 1;
    } else if (flag === '--migration') {
      options.migration = argv[index + 1];
      index += 1;
    } else {
      return null;
    }
  }
  if (options.db === undefined || options.migration === undefined) return null;
  return options;
}

const options = parseOptions(process.argv.slice(2));
if (options === null) {
  console.error(
    'usage: node scripts/check-daemon-schema.mjs --db <state.db> --migration <0001_init.sql>',
  );
  process.exit(EXIT_INFRA);
}

function failInfra(message) {
  console.error(message);
  process.exit(EXIT_INFRA);
}

function normalizeSql(value) {
  return value === null ? null : value.replace(/\s+/g, ' ').trim();
}

function closeQuietly(db) {
  try {
    db.close();
  } catch {
    // ignore close failures while reporting a different error
  }
}

// Compare the normalized CREATE statements of all user-visible schema objects.
// sqlite_* objects are SQLite internals (autoindexes, sqlite_sequence, stats) and
// _migration is the daemon's bookkeeping table, recreated on demand.
function snapshot(db) {
  const rows = db
    .prepare(
      `SELECT type, name, sql FROM sqlite_master
       WHERE sql IS NOT NULL
         AND substr(name, 1, 7) <> 'sqlite_'
         AND name <> '_migration'
       ORDER BY type, name`,
    )
    .all();
  return new Map(rows.map((row) => [`${row.type} ${row.name}`, normalizeSql(row.sql)]));
}

function main() {
  const { db: dbPath, migration } = options;
  if (!existsSync(dbPath)) {
    console.log(`daemon database not found: ${dbPath}; skipping schema check`);
    return;
  }

  let migrationSql;
  try {
    migrationSql = readFileSync(migration, 'utf8');
  } catch (error) {
    failInfra(`cannot read migration ${migration}: ${error.message}`);
  }

  const expected = new DatabaseSync(':memory:');
  let expectedObjects = null;
  try {
    expected.exec(migrationSql);
    expectedObjects = snapshot(expected);
  } catch (error) {
    closeQuietly(expected);
    failInfra(`cannot apply migration ${migration}: ${error.message}`);
  }
  closeQuietly(expected);
  if (expectedObjects === null || expectedObjects.size === 0) {
    failInfra(`migration ${migration} defines no schema objects`);
  }

  let actual;
  let actualObjects = null;
  let actualError = null;
  try {
    actual = new DatabaseSync(dbPath, { timeout: 5000 });
    actualObjects = snapshot(actual);
  } catch (error) {
    actualError = error;
  }
  if (actual !== undefined) closeQuietly(actual);

  if (actualObjects === null) {
    const primaryCode = typeof actualError.errcode === 'number' ? actualError.errcode & 0xff : null;
    if (!existsSync(dbPath)) {
      console.log(`daemon database disappeared: ${dbPath}; skipping schema check`);
      return;
    }
    if (primaryCode === 5 || primaryCode === 6) {
      failInfra(`daemon database is locked: ${dbPath}: ${actualError.message}`);
    }
    if (primaryCode === 11 || primaryCode === 26) {
      console.log(`daemon database is corrupt or unreadable: ${dbPath}: ${actualError.message}`);
      process.exit(EXIT_MISMATCH);
    }
    failInfra(`cannot read daemon database ${dbPath}: ${actualError.message}`);
  }

  const missing = [];
  const changed = [];
  const extra = [];
  for (const [key, sql] of expectedObjects) {
    if (!actualObjects.has(key)) {
      missing.push(key);
    } else if (actualObjects.get(key) !== sql) {
      changed.push(key);
    }
  }
  for (const key of actualObjects.keys()) {
    if (!expectedObjects.has(key)) extra.push(key);
  }
  if (missing.length === 0 && changed.length === 0 && extra.length === 0) return;

  console.log(
    `schema mismatch: ${missing.length} missing, ${changed.length} changed, ${extra.length} extra`,
  );
  for (const key of missing) console.log(`  missing ${key}`);
  for (const key of changed) console.log(`  changed ${key}`);
  for (const key of extra) console.log(`  extra ${key}`);
  process.exit(EXIT_MISMATCH);
}

try {
  main();
} catch (error) {
  failInfra(`schema check failed: ${error && error.stack ? error.stack : error}`);
}
