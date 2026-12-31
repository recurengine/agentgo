/**
 * Daemon application code carries entity ids as decimal strings. The wire
 * protocol uses int64, which protobuf-es represents as bigint. Convert only
 * identity fields at the RPC boundary so handlers and stores stay lossless and
 * independent of the wire integer representation.
 */
const NUMERIC_ID_FIELDS = new Set([
  'sessionId',
  'turnId',
  'permissionId',
  'projectId',
  'registeredProjectId',
  'importedSessionId',
]);

const NUMERIC_ENTITY_MESSAGES = new Set(['daemon.Session', 'daemon.Turn', 'daemon.Project']);

interface FieldDescriptor {
  localName: string;
  fieldKind: string;
  message?: MessageDescriptor;
  listKind?: string;
}

interface MessageDescriptor {
  typeName: string;
  fields: readonly FieldDescriptor[];
}

interface MethodDescriptor {
  localName: string;
  methodKind?: string;
  input: MessageDescriptor;
  output: MessageDescriptor;
}

function isNumericId(message: MessageDescriptor, field: FieldDescriptor): boolean {
  return (
    NUMERIC_ID_FIELDS.has(field.localName) ||
    (field.localName === 'id' && NUMERIC_ENTITY_MESSAGES.has(message.typeName))
  );
}

function convertId(value: unknown, toWire: boolean): unknown {
  if (value === undefined) return undefined;
  if (toWire) {
    if (value === '') return undefined;
    if (typeof value === 'string') return BigInt(value);
    return value;
  }
  if (typeof value === 'bigint') return value.toString();
  return value;
}

function convertMessage(
  descriptor: MessageDescriptor,
  value: unknown,
  toWire: boolean,
): unknown {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => convertMessage(descriptor, item, toWire));
  const record = value as Record<string, unknown>;
  let result = record;
  for (const field of descriptor.fields) {
    if (!(field.localName in record)) continue;
    const current = record[field.localName];
    let next: unknown;
    if (isNumericId(descriptor, field)) {
      next = Array.isArray(current)
        ? current.map((item) => convertId(item, toWire))
        : convertId(current, toWire);
    } else if (field.message !== undefined) {
      next = Array.isArray(current)
        ? current.map((item) => convertMessage(field.message!, item, toWire))
        : convertMessage(field.message, current, toWire);
    } else {
      continue;
    }
    if (next !== current) {
      if (result === record) result = { ...record };
      if (next === undefined) delete result[field.localName];
      else result[field.localName] = next;
    }
  }
  return result;
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function'
  );
}

function convertResult(descriptor: MessageDescriptor, result: unknown, toWire: boolean): unknown {
  if (isAsyncIterable(result)) {
    return (async function* () {
      for await (const item of result) yield convertMessage(descriptor, item, toWire);
    })();
  }
  return convertMessage(descriptor, result, toWire);
}

export function withEntityIdCodec<T extends object>(
  definition: { methods: readonly unknown[] },
  implementation: T,
): T {
  const methods = new Map(
    (definition.methods as readonly MethodDescriptor[]).map((method) => [method.localName, method]),
  );
  const wrapped: Record<string, unknown> = {};
  for (const [name, handler] of Object.entries(implementation)) {
    const method = methods.get(name);
    if (method === undefined || typeof handler !== 'function') {
      wrapped[name] = handler;
      continue;
    }
    if (method.methodKind === 'server_streaming') {
      wrapped[name] = (request: unknown, ...rest: unknown[]) => {
        const domainRequest = convertMessage(method.input, request, false);
        const result = (handler as (...args: unknown[]) => unknown)(domainRequest, ...rest);
        return convertResult(method.output, result, true);
      };
      continue;
    }
    wrapped[name] = async (request: unknown, ...rest: unknown[]) => {
      const domainRequest = convertMessage(method.input, request, false);
      const result = await (handler as (...args: unknown[]) => unknown)(domainRequest, ...rest);
      return convertResult(method.output, result, true);
    };
  }
  return wrapped as T;
}

type NumericIdKey =
  | 'id'
  | 'sessionId'
  | 'turnId'
  | 'permissionId'
  | 'projectId'
  | 'registeredProjectId'
  | 'importedSessionId';

type RequestShape<T> = {
  [K in keyof T]: K extends NumericIdKey
    ? T[K] extends bigint | undefined
      ? string | Extract<T[K], undefined>
      : T[K]
    : T[K];
};

type DomainArguments<T extends unknown[]> = T extends [infer First, ...infer Rest]
  ? [RequestShape<First>, ...Rest]
  : T;

/** Service implementation whose numeric transport fields are decimal strings. */
export type DomainServiceImpl<S> = {
  [K in keyof S]: S[K] extends (...args: infer A) => unknown
    ? (...args: DomainArguments<A>) => unknown
    : S[K];
};
