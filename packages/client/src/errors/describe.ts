import { ConnectError } from '@connectrpc/connect';
import { serverError } from './details.js';
import { parseWorkspaceUnavailable } from '@agentgo/core/projects';
import { RelayRequestError } from '../relay/errors.js';
import { connectCodeName } from '../relay/error-code.js';

/** User-facing error categories shared by every mobile screen. */
export type ErrorKind =
  | 'connection'
  | 'desktop'
  | 'timeout'
  | 'auth'
  | 'pairing'
  | 'permission'
  | 'notFound'
  | 'workspace'
  | 'server'
  | 'validation'
  | 'unknown';

export interface ErrorInfo {
  kind: ErrorKind;
  /** One-line readable summary. Never starts with a `[code]` prefix or raw exception. */
  title: string;
  /** Optional actionable hint shown under the title. */
  hint?: string;
  /** Raw diagnostic text (Connect code prefix stripped) shown in the details section. */
  detail?: string;
  /** Connect code or daemon error code shown in the details section. */
  code?: string;
  retryable: boolean;
}

export interface DescribeErrorContext {
  /** Server base URL; its host is added to the diagnostic details. */
  serverUrl?: string;
}

const CJK = /[㐀-鿿]/;

const NETWORK_PATTERNS: readonly RegExp[] = [
  /fetch failed/i,
  /failed to fetch/i,
  /network request failed/i,
  /connectexception/i,
  /failed to connect/i,
  /econnrefused/i,
  /econnreset/i,
  /enotfound/i,
  /enetunreach/i,
  /network is unreachable/i,
  /unable to resolve host/i,
  /socket hang up/i,
  /connection (?:refused|reset|closed|aborted)/i,
  /relay not connected/i,
  /relay disconnected/i,
  /relay closed/i,
  /relay connect failed/i,
  /relay send failed/i,
];

const TIMEOUT_PATTERNS: readonly RegExp[] = [
  /timeout/i,
  /timed out/i,
  /deadline exceeded/i,
];

const PAIRING_PATTERNS: readonly RegExp[] = [
  /pairing revoked/i,
  /配对已失效/,
  /配对失效/,
  /重新扫码/,
];

const AUTH_PATTERNS: readonly RegExp[] = [
  /relay authentication required/i,
  /sign-in expired/i,
];

const DESKTOP_PATTERNS: readonly RegExp[] = [
  /desktop offline/i,
  /computer offline/i,
  /电脑端未连接/,
];

const NOT_FOUND_PATTERNS: readonly RegExp[] = [/not found/i];

const SERVER_PATTERNS: readonly RegExp[] = [/internal error/i];

const CODE_PREFIX = /^\[([a-z][a-z0-9_]*)\]\s*/i;

export interface ErrorLabels {
  language: string;
  titles: Record<Exclude<ErrorKind, 'validation'>, string>;
  hints: Partial<Record<ErrorKind, string>>;
  validation: {
    invalidArgument: string;
    failedPrecondition: string;
    fallback: string;
    canceled: string;
    rawUnavailable: string;
  };
  detail: { server: string; code: string };
}

const RETRYABLE: Record<ErrorKind, boolean> = {
  connection: true,
  desktop: true,
  timeout: true,
  auth: false,
  pairing: false,
  permission: false,
  notFound: false,
  workspace: false,
  server: true,
  validation: false,
  unknown: true,
};

export function isErrorInfo(value: unknown): value is ErrorInfo {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<ErrorInfo>;
  return (
    typeof candidate.kind === 'string' &&
    typeof candidate.title === 'string' &&
    typeof candidate.retryable === 'boolean'
  );
}

/**
 * Normalize a caught value into a user-readable error description while
 * keeping the raw diagnostic text available for the details section.
 */
export function describeError(
  caught: unknown,
  context: DescribeErrorContext,
  labels: ErrorLabels,
): ErrorInfo {
  if (isErrorInfo(caught)) return caught;

  const parsed = parseCaught(caught);
  const message = parsed.message.trim();
  const code = parsed.businessCode === undefined ? parsed.code : String(parsed.businessCode);
  const workspace = parseWorkspaceUnavailable(message);
  if (workspace !== undefined) {
    const detail = buildDetail(message, code, context, labels);
    const hint = labels.hints.workspace;
    return {
      kind: 'workspace',
      title: labels.titles.workspace.replace('{path}', () => workspace.path),
      ...(hint === undefined ? {} : { hint }),
      ...(detail === undefined ? {} : { detail }),
      ...(code === undefined ? {} : { code }),
      retryable: false,
    };
  }
  const businessKind = kindFromBusinessCode(parsed.businessCode);
  if (businessKind === 'validation') {
    return validation(labels.validation.invalidArgument, code, context, true, labels);
  }
  if (businessKind !== undefined) {
    return technical(businessKind, message, code, context, labels);
  }
  const codeKind = kindFromCode(parsed.code);

  if (codeKind === 'auth') return technical('auth', message, code, context, labels);
  if (codeKind === 'permission') {
    return technical('permission', message, code, context, labels);
  }
  if (codeKind === 'notFound') return technical('notFound', message, code, context, labels);
  if (codeKind === 'timeout') return technical('timeout', message, code, context, labels);
  if (codeKind === 'connection') {
    return technical('connection', message, code, context, labels);
  }
  if (codeKind === 'server') return technical('server', message, code, context, labels);

  // Business messages already written for users (Chinese) stay verbatim.
  if (matches(PAIRING_PATTERNS, message)) {
    return technical('pairing', message, code, context, labels);
  }
  if (matches(AUTH_PATTERNS, message)) {
    return technical('auth', message, code, context, labels);
  }
  if (matches(DESKTOP_PATTERNS, message)) {
    return technical('desktop', message, code, context, labels);
  }
  if (CJK.test(message) && !matches(NETWORK_PATTERNS, message)) {
    if (labels.language === 'en') {
      const detail = buildDetail(message, code, context, labels);
      return {
        kind: 'validation',
        title: labels.validation.rawUnavailable,
        ...(detail === undefined ? {} : { detail }),
        ...(code === undefined ? {} : { code }),
        retryable: false,
      };
    }
    return validation(message, code, context, false, labels);
  }
  if (matches(TIMEOUT_PATTERNS, message)) {
    return technical('timeout', message, code, context, labels);
  }
  if (matches(NETWORK_PATTERNS, message)) {
    return technical('connection', message, code, context, labels);
  }
  if (matches(NOT_FOUND_PATTERNS, message)) {
    return technical('notFound', message, code, context, labels);
  }
  if (matches(SERVER_PATTERNS, message)) {
    return technical('server', message, code, context, labels);
  }

  // InvalidArgument/FailedPrecondition without a user-facing message.
  if (code === 'canceled') {
    return validation(labels.validation.canceled, code, context, true, labels);
  }
  if (codeKind === 'validation') {
    return validation(validationTitle(code, labels), code, context, true, labels);
  }

  return technical('unknown', message, code, context, labels);
}

/** True when the error represents a lost network/relay connection. */
export function isConnectionError(caught: unknown, labels: ErrorLabels): boolean {
  return describeError(caught, {}, labels).kind === 'connection';
}

function technical(
  kind: Exclude<ErrorKind, 'validation'>,
  message: string,
  code: string | undefined,
  context: DescribeErrorContext,
  labels: ErrorLabels,
): ErrorInfo {
  const hint = labels.hints[kind];
  const detail = buildDetail(message, code, context, labels);
  return {
    kind,
    title: labels.titles[kind],
    ...(hint === undefined ? {} : { hint }),
    ...(detail === undefined ? {} : { detail }),
    ...(code === undefined ? {} : { code }),
    retryable: RETRYABLE[kind],
  };
}

function validation(
  title: string,
  code: string | undefined,
  context: DescribeErrorContext,
  includeDetail: boolean,
  labels: ErrorLabels,
): ErrorInfo {
  const detail = includeDetail ? buildDetail('', code, context, labels) : undefined;
  return {
    kind: 'validation',
    title,
    ...(detail === undefined ? {} : { detail }),
    ...(code === undefined ? {} : { code }),
    retryable: false,
  };
}

function validationTitle(code: string | undefined, labels: ErrorLabels): string {
  if (code === 'invalid_argument') return labels.validation.invalidArgument;
  if (code === 'failed_precondition') return labels.validation.failedPrecondition;
  return labels.validation.fallback;
}

interface ParsedCaught {
  message: string;
  code?: string;
  businessCode?: number;
}

function parseCaught(caught: unknown): ParsedCaught {
  if (caught instanceof RelayRequestError) {
    return {
      message: caught.message,
      ...(caught.businessCode === undefined ? {} : { businessCode: caught.businessCode }),
    };
  }
  if (caught instanceof ConnectError) {
    const business = serverError(caught);
    return {
      message:
        caught.rawMessage.length === 0 || /^fetch failed$/i.test(caught.rawMessage)
          ? causeMessage(caught.cause) ?? caught.rawMessage
          : caught.rawMessage,
      code: connectCodeName(caught.code),
      ...(business === undefined ? {} : { businessCode: business.code }),
    };
  }
  if (typeof caught === 'string') return parseCodePrefix(caught);
  if (caught instanceof Error) {
    const parsed = parseCodePrefix(caught.message);
    if (parsed.code !== undefined) return parsed;
    const cause = caught.cause;
    if (cause instanceof Error && cause.message.length > 0) {
      if (parsed.message.length === 0 || /^fetch failed$/i.test(parsed.message)) {
        return {
          message:
            parsed.message.length === 0
              ? cause.message
              : `${parsed.message}: ${cause.message}`,
        };
      }
    }
    return parsed;
  }
  if (
    typeof caught === 'object' &&
    caught !== null &&
    typeof (caught as { message?: unknown }).message === 'string'
  ) {
    return parseCodePrefix((caught as { message: string }).message);
  }
  return { message: caught === undefined || caught === null ? '' : String(caught) };
}

function parseCodePrefix(message: string): ParsedCaught {
  const match = CODE_PREFIX.exec(message);
  if (match === null) return { message };
  const code = match[1]?.toLowerCase();
  return {
    message: message.slice(match[0].length),
    ...(code === undefined ? {} : { code }),
  };
}

function causeMessage(cause: unknown): string | undefined {
  return cause instanceof Error && cause.message.length > 0
    ? cause.message
    : undefined;
}

function kindFromBusinessCode(code: number | undefined): ErrorKind | undefined {
  switch (code) {
    case 11001:
    case 11104:
    case 11105:
      return 'auth';
    case 11002:
    case 13002:
      return 'permission';
    case 11004:
    case 12004:
    case 12009:
    case 13001:
    case 13003:
    case 21002:
      return 'notFound';
    case 11003:
    case 12002:
    case 12003:
    case 12005:
    case 12006:
    case 12007:
    case 12008:
    case 13005:
    case 13006:
    case 21001:
    case 21003:
      return 'validation';
    case 13004:
      return 'pairing';
    case 11101:
    case 11102:
    case 11103:
    case 12001:
    case 15001:
    case 21004:
      return 'server';
    default:
      return undefined;
  }
}

function kindFromCode(code: string | undefined): ErrorKind | undefined {
  switch (code) {
    case 'unauthenticated':
      return 'auth';
    case 'permission_denied':
      return 'permission';
    case 'not_found':
      return 'notFound';
    case 'deadline_exceeded':
      return 'timeout';
    case 'unavailable':
      return 'connection';
    case 'internal':
    case 'data_loss':
      return 'server';
    case 'invalid_argument':
      return 'validation';
    case 'failed_precondition':
      return 'validation';
    case 'canceled':
      return 'validation';
    default:
      return undefined;
  }
}

function matches(patterns: readonly RegExp[], message: string): boolean {
  return message.length > 0 && patterns.some((pattern) => pattern.test(message));
}

function buildDetail(
  message: string,
  code: string | undefined,
  context: DescribeErrorContext,
  labels: ErrorLabels,
): string | undefined {
  const lines: string[] = [];
  const server = serverHost(context.serverUrl);
  if (server !== undefined) {
    lines.push(interpolate(labels.detail.server, server));
  }
  if (code !== undefined && code.length > 0) {
    lines.push(interpolate(labels.detail.code, code));
  }
  const cleaned = cleanMessage(message);
  if (cleaned.length > 0) lines.push(cleaned);
  return lines.length === 0 ? undefined : lines.join('\n');
}

function interpolate(template: string, value: string): string {
  return template.replace('{value}', value);
}

function cleanMessage(message: string): string {
  return message.replace(/^fetch failed:\s*/i, '').trim();
}

function serverHost(serverUrl: string | undefined): string | undefined {
  if (serverUrl === undefined || serverUrl.length === 0) return undefined;
  try {
    return new URL(serverUrl).host;
  } catch {
    return serverUrl.replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, '') || undefined;
  }
}
