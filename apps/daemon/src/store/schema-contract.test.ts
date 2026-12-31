import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve('apps/daemon/schema/0001_init.sql'), 'utf8');
const tables = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(\n([\s\S]*?)\n\);/g)].map(
  ([, name, body], index) => ({ name, body, comment: sql.slice(0, index).trimEnd().split('\n').at(-1) }),
);

describe('daemon schema contract', () => {
  it('documents every table and column', () => {
    for (const table of tables) {
      for (const line of (table.body ?? '').split('\n')) {
        if (!/^[a-z_]+ (INTEGER|TEXT) /.test(line.trim())) continue;
        expect(line, `${table.name} column lacks a comment`).toContain('--');
      }
    }
  });

  it('puts timestamps immediately after the primary key', () => {
    for (const table of tables) {
      const columns = (table.body ?? '')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => /^[a-z_]+ (INTEGER|TEXT) /.test(line))
        .map((line) => line.split(/\s+/)[0]);
      if (columns.includes('created_at')) {
        expect(columns.indexOf('created_at'), table.name).toBe(1);
      }
      if (columns.includes('updated_at')) {
        expect(columns.indexOf('updated_at'), table.name).toBe(
          columns.includes('created_at') ? 2 : 1,
        );
      }
    }
  });

  it('keeps millisecond units out of time column names', () => {
    for (const table of tables) {
      const columns = (table.body ?? '')
        .split('\n')
        .map((line) => line.trim().split(/\s+/)[0] ?? '')
        .filter((column) => /^[a-z_]+$/.test(column));
      expect(columns.filter((column) => column.endsWith('_ms')), table.name).toEqual([]);
    }
  });

  it('uses integer primary keys for entity tables', () => {
    const entityTables = [
      'session',
      'turn',
      'usage',
      'native_context',
      'native_transfer',
      'native_transcript_cursor',
      'permission',
      'provider',
      'model_request',
      'project',
    ];
    for (const name of entityTables) {
      expect(sql, name).toMatch(new RegExp(`CREATE TABLE IF NOT EXISTS ${name} \\(\\n  id INTEGER PRIMARY KEY AUTOINCREMENT,`));
    }
  });
});
