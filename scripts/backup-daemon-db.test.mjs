import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const scriptPath = fileURLToPath(new URL('./backup-daemon-db.mjs', import.meta.url));
const tempDirs = [];

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'agentgo-backup-'));
  tempDirs.push(dir);
  return dir;
}

function runBackup(db, out) {
  return spawnSync(process.execPath, [scriptPath, '--db', db, '--out', out], {
    encoding: 'utf8',
  });
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('[dev-tooling/backup-daemon-db] 本地 Daemon 数据库备份', () => {
  it('把 WAL 中尚未 checkpoint 的数据写入单文件快照', () => {
    const dir = makeTempDir();
    const dbPath = join(dir, 'state.db');
    const outPath = join(dir, 'state.db.bak');

    const db = new DatabaseSync(dbPath);
    try {
      db.exec('PRAGMA journal_mode = WAL');
      db.exec('PRAGMA wal_autocheckpoint = 0');
      db.exec('CREATE TABLE note (id INTEGER PRIMARY KEY, body TEXT)');
      db.exec("INSERT INTO note (body) VALUES ('from-wal')");
      expect(existsSync(`${dbPath}-wal`)).toBe(true);

      const result = runBackup(dbPath, outPath);
      expect(result.status).toBe(0);
      expect(existsSync(`${outPath}-wal`)).toBe(false);
      expect(existsSync(`${outPath}-shm`)).toBe(false);
    } finally {
      db.close();
    }

    const backup = new DatabaseSync(outPath);
    try {
      expect(backup.prepare('SELECT body FROM note').all()).toEqual([{ body: 'from-wal' }]);
    } finally {
      backup.close();
    }
  });

  it('拒绝覆盖已存在的备份文件', () => {
    const dir = makeTempDir();
    const dbPath = join(dir, 'state.db');
    new DatabaseSync(dbPath).close();
    const outPath = join(dir, 'state.db.bak');
    writeFileSync(outPath, 'keep');

    const result = runBackup(dbPath, outPath);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('already exists');
    expect(readFileSync(outPath, 'utf8')).toBe('keep');
  });

  it('损坏的数据库回退为原样拷贝并带上 WAL/SHM', () => {
    const dir = makeTempDir();
    const dbPath = join(dir, 'state.db');
    const outPath = join(dir, 'state.db.bak');
    writeFileSync(dbPath, 'not a sqlite database');
    writeFileSync(`${dbPath}-wal`, 'wal-bytes');
    writeFileSync(`${dbPath}-shm`, 'shm-bytes');

    const result = runBackup(dbPath, outPath);

    expect(result.status).toBe(0);
    expect(result.stderr).toContain('copying raw files');
    expect(readFileSync(outPath)).toEqual(readFileSync(dbPath));
    expect(readFileSync(`${outPath}-wal`)).toEqual(readFileSync(`${dbPath}-wal`));
    expect(readFileSync(`${outPath}-shm`)).toEqual(readFileSync(`${dbPath}-shm`));
    // 快照尝试不得破坏原库旁路文件，也不得残留临时目录。
    expect(existsSync(`${dbPath}-wal`)).toBe(true);
    expect(existsSync(`${dbPath}-shm`)).toBe(true);
    expect(readdirSync(dir).filter((name) => name.startsWith('.backup-daemon-db-'))).toEqual([]);
  });

  it('源数据库不存在时失败且不生成备份', () => {
    const dir = makeTempDir();
    const dbPath = join(dir, 'state.db');
    const outPath = join(dir, 'state.db.bak');

    const result = runBackup(dbPath, outPath);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('not found');
    expect(existsSync(outPath)).toBe(false);
  });
});
