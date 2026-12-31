/** Wire helpers shared by the relay codecs. */

/** Convert a domain number to a proto int64 value. */
export function int64(value: number): bigint {
  return BigInt(value);
}

/** Convert a proto int64 value back to a domain number with a safety check. */
export function number64(value: bigint): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`relay int64 out of safe range: ${value.toString()}`);
  }
  return parsed;
}
