import { idParam } from './ids.js';
import type { EventEnvelope, EventRowKind } from '@agentgo/core/events';
import type { StatementSync } from 'node:sqlite';
import type { DaemonDatabase } from './database.js';

export interface AppendEventInput {
  sessionId: string;
  turnId?: string;
  type: string;
  payload: unknown;
  createdAt: number;
}

/** One Agent transcript JSONL line, stored as-is. */
export interface TranscriptLineEntry {
  type: string;
  uuid?: string;
  timestamp?: string;
  [key: string]: unknown;
}

export interface AppendLineInput {
  sessionId: string;
  turnId?: string;
  /** Native provider session id; empty string for Daemon-synthesized lines. */
  nativeSessionId: string;
  /** Omitted/empty string means the main transcript. */
  subpath?: string;
  provider: string;
  entry: TranscriptLineEntry;
  createdAt: number;
}

interface EventRow {
  seq: number;
  session_id: string;
  row_kind: EventRowKind;
  type: string;
  turn_id: string | null;
  uuid: string | null;
  parent_uuid: string | null;
  timestamp: string | null;
  native_session_id: string;
  subpath: string;
  is_sidechain: number;
  provider: string;
  payload_json: string;
  created_at: number;
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function toEnvelope(row: EventRow): EventEnvelope {
  return {
    seq: row.seq,
    sessionId: String(row.session_id),
    ...(row.turn_id === null ? {} : { turnId: String(row.turn_id) }),
    type: row.type,
    payload: JSON.parse(row.payload_json) as unknown,
    createdAt: row.created_at,
    rowKind: row.row_kind,
    ...(row.uuid === null ? {} : { uuid: row.uuid }),
    ...(row.parent_uuid === null ? {} : { parentUuid: row.parent_uuid }),
    ...(row.timestamp === null ? {} : { timestamp: row.timestamp }),
    ...(row.native_session_id === '' ? {} : { nativeSessionId: row.native_session_id }),
    ...(row.subpath === '' ? {} : { subpath: row.subpath }),
    ...(row.is_sidechain === 0 ? {} : { isSidechain: true }),
    ...(row.provider === '' ? {} : { provider: row.provider }),
  };
}

/**
 * Keep a contiguous prefix (from oldest, for forward pagination) or suffix
 * (from newest, for reverse pagination) within a payload byte budget.
 */
function capEventRowsByBytes(
  rows: readonly EventRow[],
  maxBytes: number | undefined,
  fromNewest: boolean,
): EventRow[] {
  if (
    maxBytes === undefined ||
    !Number.isFinite(maxBytes) ||
    maxBytes <= 0 ||
    rows.length === 0
  ) {
    return [...rows];
  }
  const budget = Math.floor(maxBytes);
  const ordered = fromNewest ? [...rows].reverse() : rows;
  const selected: EventRow[] = [];
  let bytes = 0;
  for (const row of ordered) {
    const rowBytes = Buffer.byteLength(row.payload_json, 'utf8');
    if (selected.length > 0 && bytes + rowBytes > budget) break;
    selected.push(row);
    bytes += rowBytes;
    if (selected.length === 1 && rowBytes > budget) break;
  }
  return fromNewest ? selected.reverse() : selected;
}

export class EventRepository {
  private readonly insertDaemon: StatementSync;
  private readonly insertLine: StatementSync;

  constructor(private readonly db: DaemonDatabase) {
    this.insertDaemon = db.prepare(
      `INSERT INTO event
        (session_id, row_kind, type, turn_id, native_session_id, subpath, payload_json, created_at)
       VALUES (?, 'daemon', ?, ?, '', '', ?, ?)`,
    );
    this.insertLine = db.prepare(
      `INSERT OR IGNORE INTO event
        (session_id, row_kind, type, turn_id, uuid, parent_uuid, timestamp,
         native_session_id, subpath, is_sidechain, provider, payload_json, created_at)
       VALUES (?, 'line', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
  }

  appendDaemonEvent(input: AppendEventInput): EventEnvelope {
    const payloadJson = JSON.stringify(input.payload);
    const result = this.insertDaemon.run(
      idParam(input.sessionId),
      input.type,
      input.turnId === undefined ? null : idParam(input.turnId),
      payloadJson,
      input.createdAt,
    );
    return {
      seq: Number(result.lastInsertRowid),
      sessionId: input.sessionId,
      ...(input.turnId === undefined ? {} : { turnId: input.turnId }),
      type: input.type,
      payload: JSON.parse(payloadJson) as unknown,
      createdAt: input.createdAt,
      rowKind: 'daemon',
    };
  }

  /**
   * Append transcript lines in order. Rows with a uuid are idempotent per
   * (session, native session, subpath); duplicates are skipped. Returns only
   * the envelopes that were actually inserted, in seq order.
   */
  appendLines(inputs: readonly AppendLineInput[]): EventEnvelope[] {
    if (inputs.length === 0) return [];
    const insert = this.insertLine;
    const inserted: EventEnvelope[] = [];
    this.db.exec('BEGIN');
    try {
      for (const input of inputs) {
        const uuid = stringValue(input.entry.uuid);
        const nativeSessionId = input.nativeSessionId;
        const subpath = input.subpath ?? '';
        const parentUuid = stringValue(input.entry.parentUuid);
        const timestamp = stringValue(input.entry.timestamp);
        const isSidechain = input.entry.isSidechain === true ? 1 : 0;
        const payloadJson = JSON.stringify(input.entry);
        const result = insert.run(
          idParam(input.sessionId),
          input.entry.type,
          input.turnId === undefined ? null : idParam(input.turnId),
          uuid,
          parentUuid,
          timestamp,
          nativeSessionId,
          subpath,
          isSidechain,
          input.provider,
          payloadJson,
          input.createdAt,
        );
        if (Number(result.changes) === 0) continue;
        inserted.push({
          seq: Number(result.lastInsertRowid),
          sessionId: input.sessionId,
          ...(input.turnId === undefined ? {} : { turnId: input.turnId }),
          type: input.entry.type,
          payload: JSON.parse(payloadJson) as unknown,
          createdAt: input.createdAt,
          rowKind: 'line',
          ...(uuid === null ? {} : { uuid }),
          ...(parentUuid === null ? {} : { parentUuid }),
          ...(timestamp === null ? {} : { timestamp }),
          ...(nativeSessionId === '' ? {} : { nativeSessionId }),
          ...(subpath === '' ? {} : { subpath }),
          ...(isSidechain === 0 ? {} : { isSidechain: true }),
          ...(input.provider === '' ? {} : { provider: input.provider }),
        });
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return inserted;
  }

  /**
   * Read events after a cursor. When `maxBytes` is set, stop before the first
   * event that would push the page over budget; always return at least one
   * event so callers can advance without stalling on a multi-MB event.
   */
  readAfter(
    sessionId: string,
    cursor: number,
    limit?: number,
    maxBytes?: number,
  ): EventEnvelope[] {
    let rows: EventRow[];
    if (limit !== undefined && Number.isFinite(limit) && limit > 0) {
      rows = this.db
        .prepare(
          'SELECT * FROM event WHERE session_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?',
        )
        .all(sessionId, cursor, Math.floor(limit)) as unknown as EventRow[];
    } else {
      rows = this.db
        .prepare('SELECT * FROM event WHERE session_id = ? AND seq > ? ORDER BY seq ASC')
        .all(sessionId, cursor) as unknown as EventRow[];
    }
    return capEventRowsByBytes(rows, maxBytes, false).map(toEnvelope);
  }

  /** Durable plan-approval facts for one session or the whole store. */
  listPlanApprovalEvents(sessionId?: string): EventEnvelope[] {
    const types = ['plan.approval.requested', 'plan.approval.resolved'];
    const rows =
      sessionId === undefined
        ? (this.db
            .prepare(
              `SELECT * FROM event
               WHERE row_kind = 'daemon' AND type IN (?, ?)
               ORDER BY seq ASC`,
            )
            .all(...types) as unknown as EventRow[])
        : (this.db
            .prepare(
              `SELECT * FROM event
               WHERE row_kind = 'daemon' AND session_id = ? AND type IN (?, ?)
               ORDER BY seq ASC`,
            )
            .all(sessionId, ...types) as unknown as EventRow[]);
    return rows.map(toEnvelope);
  }

  /**
   * Read the newest events before a cursor. A byte budget keeps the suffix
   * closest to the cursor so reverse pagination stays contiguous; a single
   * oversized event is still returned alone to guarantee cursor progress.
   */
  readBefore(
    sessionId: string,
    cursor: number,
    limit: number,
    maxBytes?: number,
  ): EventEnvelope[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM (
           SELECT * FROM event WHERE session_id = ? AND seq < ?
           ORDER BY seq DESC LIMIT ?
         ) ORDER BY seq ASC`,
      )
      .all(sessionId, cursor, Math.floor(limit)) as unknown as EventRow[];
    return capEventRowsByBytes(rows, maxBytes, true).map(toEnvelope);
  }

  lastSeq(sessionId: string): number {
    const row = this.db
      .prepare('SELECT MAX(seq) AS seq FROM event WHERE session_id = ?')
      .get(sessionId) as { seq: number | null } | undefined;
    return row?.seq ?? 0;
  }

  firstSeq(sessionId: string): number {
    const row = this.db
      .prepare('SELECT MIN(seq) AS seq FROM event WHERE session_id = ?')
      .get(sessionId) as { seq: number | null } | undefined;
    return row?.seq ?? 0;
  }

  lastSeqFor(sessionIds: readonly string[]): Map<string, number> {
    const result = new Map<string, number>();
    if (sessionIds.length === 0) return result;
    const placeholders = sessionIds.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT session_id, MAX(seq) AS seq FROM event
         WHERE session_id IN (${placeholders})
         GROUP BY session_id`,
      )
      .all(...sessionIds) as unknown as Array<{
      session_id: string | number;
      seq: number | null;
    }>;
    for (const row of rows) result.set(String(row.session_id), row.seq ?? 0);
    return result;
  }

  lastLineUuid(sessionId: string, subpath = ''): string | null {
    const row = this.db
      .prepare(
        `SELECT uuid FROM event
         WHERE row_kind = 'line' AND session_id = ? AND subpath = ? AND uuid IS NOT NULL
         ORDER BY seq DESC LIMIT 1`,
      )
      .get(sessionId, subpath) as { uuid: string } | undefined;
    return row?.uuid ?? null;
  }

  hasLineTypeForTurn(sessionId: string, turnId: string, type: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 AS present FROM event
         WHERE row_kind = 'line' AND session_id = ? AND turn_id = ? AND type = ? LIMIT 1`,
      )
      .get(sessionId, turnId, type);
    return row !== undefined;
  }

  /** Whether any durable event (line or daemon) references this turn. */
  hasTurnEvents(sessionId: string, turnId: string): boolean {
    const row = this.db
      .prepare(
        'SELECT 1 AS present FROM event WHERE session_id = ? AND turn_id = ? LIMIT 1',
      )
      .get(sessionId, turnId);
    return row !== undefined;
  }

  /** Whether the main transcript already contains a line with this uuid. */
  hasLineUuid(sessionId: string, uuid: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 AS present FROM event
         WHERE row_kind = 'line' AND session_id = ?
           AND native_session_id = '' AND subpath = '' AND uuid = ?
         LIMIT 1`,
      )
      .get(sessionId, uuid);
    return row !== undefined;
  }

  all(): EventEnvelope[] {
    const rows = this.db.prepare('SELECT * FROM event ORDER BY seq ASC').all() as unknown as EventRow[];
    return rows.map(toEnvelope);
  }

  deleteForSession(sessionId: string): void {
    this.db.prepare('DELETE FROM event WHERE session_id = ?').run(sessionId);
  }

  private readBySeq(seq: number): EventEnvelope {
    const row = this.db.prepare('SELECT * FROM event WHERE seq = ?').get(seq) as unknown as EventRow;
    return toEnvelope(row);
  }
}
