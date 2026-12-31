/**
 * Entity identifiers are positive 64-bit integers owned by one Daemon.
 * Application code carries them as canonical decimal strings so JSON, routes
 * and caches stay lossless; SQLite and protobuf use their native integer form.
 */
export type EntityId = string;

const ENTITY_ID_PATTERN = /^[1-9][0-9]*$/;
const MAX_INT64 = 9_223_372_036_854_775_807n;

export function isEntityId(value: string): value is EntityId {
  if (!ENTITY_ID_PATTERN.test(value)) return false;
  return BigInt(value) <= MAX_INT64;
}

export function requireEntityId(value: string): EntityId {
  if (!isEntityId(value)) throw new TypeError(`invalid entity id: ${JSON.stringify(value)}`);
  return value;
}

export function idParam(value: EntityId): bigint {
  return BigInt(requireEntityId(value));
}

/** SQLite returns rowids as numbers; convert without letting them round-trip as strings first. */
export function rowEntityId(value: number | bigint): EntityId {
  return value.toString();
}

