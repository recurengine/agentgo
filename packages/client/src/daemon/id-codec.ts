import { Code, ConnectError } from '@connectrpc/connect';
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
    if (typeof value === 'string') {
      try {
        const parsed = BigInt(value);
        if (parsed < 0n || parsed > 9_223_372_036_854_775_807n) throw new RangeError();
        return parsed;
      } catch {
        throw new ConnectError('invalid entity id', Code.InvalidArgument);
      }
    }
    return value;
  }
  if (value === 0n) return undefined;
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

function withEntityIdCodec<T extends object>(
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

export type ResponseShape<T> = T extends bigint | string | number | boolean | Uint8Array | null | undefined
  ? T
  : T extends readonly (infer Item)[]
    ? ResponseShape<Item>[]
    : T extends object
      ? {
          [K in keyof T]: K extends '$typeName' | '$unknown'
            ? T[K]
            : K extends NumericIdKey
              ? T[K] extends bigint | undefined
                ? string | Extract<T[K], undefined>
                : T[K]
              : ResponseShape<T[K]>;
        }
      : T;

type ClientResult<T> = T extends Promise<infer R>
  ? Promise<ResponseShape<R>>
  : T extends AsyncIterable<infer R>
    ? AsyncIterable<ResponseShape<R>>
    : ResponseShape<T>;
type ClientArguments<T extends unknown[]> = T extends [infer First, ...infer Rest]
  ? [RequestShape<First>, ...Rest]
  : T;

/** Generated client whose ID fields are decimal strings in application code. */
export type DomainClient<S> = {
  [K in keyof S]: S[K] extends (...args: infer A) => infer R
    ? (...args: ClientArguments<A>) => ClientResult<R>
    : S[K];
};

export function withDomainIds<S extends object>(
  definition: { methods: readonly unknown[] },
  client: S,
): DomainClient<S> {
  const methods = new Map(
    (definition.methods as readonly MethodDescriptor[]).map((method) => [method.localName, method]),
  );
  const wrapped: Record<string, unknown> = {};
  for (const [name, call] of Object.entries(client)) {
    const method = methods.get(name);
    if (method === undefined || typeof call !== 'function') {
      wrapped[name] = call;
      continue;
    }
    wrapped[name] = (request: unknown, ...rest: unknown[]) => {
      const wireRequest = convertMessage(method.input, request, true);
      const result = (call as (...args: unknown[]) => unknown)(wireRequest, ...rest);
      if (result instanceof Promise) {
        return result.then((response) => convertMessage(method.output, response, false));
      }
      if (isAsyncIterable(result)) {
        return (async function* () {
          for await (const item of result) {
            yield convertMessage(method.output, item, false);
          }
        })();
      }
      return result;
    };
  }
  return wrapped as DomainClient<S>;
}
