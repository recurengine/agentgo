import { redactContext } from './redact.js';
import type { LogRecord } from './types.js';

const MAX_MESSAGE_LENGTH = 1_000;

export function formatLogLine(record: LogRecord): string {
  const timestamp = new Date(record.timestamp).toISOString();
  const level = record.level.toUpperCase().padEnd(5);
  const message =
    record.message.length > MAX_MESSAGE_LENGTH
      ? `${record.message.slice(0, MAX_MESSAGE_LENGTH)}…`
      : record.message;
  let context = '';
  if (record.context !== undefined && Object.keys(record.context).length > 0) {
    try {
      context = ` ${JSON.stringify(redactContext(record.context))}`;
    } catch {
      context = ' {"context":"[unserializable]"}';
    }
  }
  return `${timestamp} ${level} ${record.namespace} ${message}${context}`;
}
