import type { Language, Messages } from '@agentgo/i18n';
import {
  describeError,
  isConnectionError,
  isErrorInfo,
  type DescribeErrorContext,
  type ErrorInfo,
  type ErrorLabels,
} from '@agentgo/client/errors';

export type { DescribeErrorContext, ErrorInfo, ErrorLabels } from '@agentgo/client/errors';
export { isErrorInfo };

/** Labels used by the shared error classifier, with desktop-specific hints. */
export function desktopErrorLabels(t: Messages, language: Language): ErrorLabels {
  return {
    language,
    titles: {
      ...t.errors.titles,
      desktop: t.desktop.errors.localServiceUnavailable,
    },
    hints: {
      ...t.errors.hints,
      ...t.desktop.errors.errorHints,
    },
    validation: t.errors.validation,
    detail: t.errors.detail,
  };
}

/** Error carrying copy that is already localized for the active language. */
export class LocalizedError extends Error {}

/** Throw a localized copy string without it being reclassified by error surfaces. */
export function localizedError(title: string): LocalizedError {
  return new LocalizedError(title);
}

/** Wrap a copy string that is already localized for the current language. */
export function localizedErrorInfo(title: string): ErrorInfo {
  return { kind: 'validation', title, retryable: false };
}

/**
 * Normalize a caught desktop error into a readable summary + diagnostic detail.
 * Localized copy must be wrapped with `localizedError`/`localizedErrorInfo`;
 * it is never recognized by matching the message table.
 */
export function describeDesktopError(
  caught: unknown,
  t: Messages,
  language: Language,
  context: DescribeErrorContext = {},
): ErrorInfo {
  if (caught instanceof LocalizedError) return localizedErrorInfo(caught.message);
  return describeError(caught, context, desktopErrorLabels(t, language));
}

/**
 * Turn a caught value into an error-surface value: localized errors keep their
 * copy verbatim, other errors keep their message for classification, and
 * non-errors fall back to the given localized copy.
 */
export function displayError(caught: unknown, fallback: string): string | ErrorInfo {
  if (caught instanceof LocalizedError) return localizedErrorInfo(caught.message);
  if (caught instanceof Error) return caught.message;
  return localizedErrorInfo(fallback);
}

export function isDesktopConnectionError(
  caught: unknown,
  t: Messages,
  language: Language,
): boolean {
  if (typeof caught === 'string') return isConnectionError(caught, desktopErrorLabels(t, language));
  return describeDesktopError(caught, t, language).kind === 'connection';
}
