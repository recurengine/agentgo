import {
  describeError as describeErrorShared,
  isConnectionError as isConnectionErrorShared,
  type DescribeErrorContext,
  type ErrorInfo,
  type ErrorLabels,
} from '@agentgo/client/errors';
import type { Language, Messages } from '@agentgo/i18n';

export type { DescribeErrorContext, ErrorInfo, ErrorKind, ErrorLabels } from '@agentgo/client/errors';
export { isErrorInfo } from '@agentgo/client/errors';

export interface ErrorLabelsInput {
  language: Language;
  titles: ErrorLabels['titles'];
  hints: ErrorLabels['hints'];
  validation: ErrorLabels['validation'];
  detail: ErrorLabels['detail'];
}

export function errorLabels(m: Messages, language: Language): ErrorLabelsInput {
  return {
    language,
    titles: m.errors.titles,
    hints: m.errors.hints,
    validation: m.errors.validation,
    detail: m.errors.detail,
  };
}

/** Callers must pass labels for the active language; there is no implicit default. */
export function describeError(
  caught: unknown,
  context: DescribeErrorContext,
  labels: ErrorLabels,
): ErrorInfo {
  return describeErrorShared(caught, context, labels);
}

export function isConnectionError(caught: unknown, labels: ErrorLabels): boolean {
  return isConnectionErrorShared(caught, labels);
}
