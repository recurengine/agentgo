import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readMigrations } from './migrations.js';

const dirs: string[] = [];

function schemaDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'agentgo-schema-'));
  dirs.push(dir);
  for (const [name, sql] of Object.entries(files)) {
    writeFileSync(join(dir, name), sql);
  }
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('schema migrations', () => {
  it('按编号读取全部文件，不依赖创建顺序或清单', () => {
    const dir = schemaDir({
      '0002_add_note.sql': 'ALTER TABLE t ADD COLUMN note TEXT;',
      '0001_init.sql': 'CREATE TABLE t (id INTEGER);',
    });
    const migrations = readMigrations(dir);
    expect(migrations.map(({ version, name }) => ({ version, name }))).toEqual([
      { version: 1, name: '0001_init.sql' },
      { version: 2, name: '0002_add_note.sql' },
    ]);
    expect(migrations.map(({ sql }) => sql)).toEqual([
      'CREATE TABLE t (id INTEGER);',
      'ALTER TABLE t ADD COLUMN note TEXT;',
    ]);
  });

  it('忽略隐藏文件', () => {
    const dir = schemaDir({
      '.DS_Store': 'not sql',
      '0001_init.sql': 'CREATE TABLE t (id INTEGER);',
    });
    expect(readMigrations(dir)).toHaveLength(1);
  });

  it.each([
    ['0001-bad.sql', /want NNNN_description\.sql/],
    ['001_init.sql', /want NNNN_description\.sql/],
    ['README.md', /invalid migration file/],
  ])('拒绝不合规文件 %s', (name, message) => {
    const dir = schemaDir({
      '0001_init.sql': 'CREATE TABLE t (id INTEGER);',
      [name]: 'SELECT 1;',
    });
    expect(() => readMigrations(dir)).toThrow(message);
  });

  it('要求第一份是 0001_init.sql', () => {
    const dir = schemaDir({ '0002_other.sql': 'ALTER TABLE t ADD COLUMN x INTEGER;' });
    expect(() => readMigrations(dir)).toThrow(/first migration must be 0001_init\.sql/);
  });

  it('拒绝不连续的编号', () => {
    const dir = schemaDir({
      '0001_init.sql': 'CREATE TABLE t (id INTEGER);',
      '0003_gap.sql': 'ALTER TABLE t ADD COLUMN x INTEGER;',
    });
    expect(() => readMigrations(dir)).toThrow(/has version 3, want 2/);
  });

  it('拒绝没有初始迁移的空目录', () => {
    const dir = schemaDir({});
    expect(() => readMigrations(dir)).toThrow(/no migrations/);
  });
});
