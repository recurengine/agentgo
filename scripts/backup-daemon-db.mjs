#!/usr/bin/env node
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Back up the local daemon SQLite database before dev-desktop.sh resets it.
// Prefers a self-contained VACUUM INTO snapshot (includes uncheckpointed WAL
// content); falls back to raw file copies when the database cannot be read.

const SIDECAR_SUFFIXES = ['-wal', '-shm'];

function parseOptions(argv) {
  const options = { db: undefined, out: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--db') {
      options.db = argv[index + 1];
      index += 1;
    } else if (flag === '--out') {
      options.out = argv[index + 1];
      index += 1;
    } else {
      return null;
    }
  }
  if (options.db === undefined || options.out === undefined) return null;
  return options;
}

const options = parseOptions(process.argv.slice(2));
if (options === null) {
  console.error('usage: node scripts/backup-daemon-db.mjs --db <state.db> --out <backup path>');
  process.exit(1);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function removeQuietly(path) {
  try {
    rmSync(path, { force: true });
  } catch {
    // ignore cleanup failures while reporting a different error
  }
}

function snapshot(dbPath, outPath) {
  const db = new DatabaseSync(dbPath, { timeout: 5000 });
  try {
    db.exec(`VACUUM INTO '${outPath.replace(/'/g, "''")}'`);
  } finally {
    try {
      db.close();
    } catch {
      // ignore close failures while reporting a different error
    }
  }
}

// Snapshot a staged copy, never the original: opening a corrupt database makes
// SQLite discard its -wal/-shm files, which would lose data before the
// raw-copy fallback.
function backup(dbPath, outPath) {
  const stagingDir = mkdtempSync(join(dirname(outPath), '.backup-daemon-db-'));
  try {
    const stagedDb = join(stagingDir, 'state.db');
    copyFileSync(dbPath, stagedDb);
    for (const suffix of SIDECAR_SUFFIXES) {
      if (existsSync(`${dbPath}${suffix}`))
        copyFileSync(`${dbPath}${suffix}`, `${stagedDb}${suffix}`);
    }
    try {
      snapshot(stagedDb, outPath);
      return;
    } catch (error) {
      removeQuietly(outPath);
      console.error(
        `warning: cannot snapshot daemon database (${error.message}); copying raw files instead`,
      );
    }
    copyFileSync(dbPath, outPath);
    for (const suffix of SIDECAR_SUFFIXES) {
      if (existsSync(`${dbPath}${suffix}`))
        copyFileSync(`${dbPath}${suffix}`, `${outPath}${suffix}`);
    }
  } catch (error) {
    for (const suffix of ['', ...SIDECAR_SUFFIXES]) removeQuietly(`${outPath}${suffix}`);
    throw error;
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
  }
}

const dbPath = resolve(options.db);
const outPath = resolve(options.out);

if (!existsSync(dbPath)) fail(`daemon database not found: ${dbPath}`);
if (existsSync(outPath)) fail(`backup path already exists: ${outPath}`);

try {
  backup(dbPath, outPath);
} catch (error) {
  fail(`cannot back up daemon database ${dbPath}: ${error.message}`);
}
