/** Visual-line clipping and long user-prompt truncation. Pure, environment-neutral. */

export interface VisualClipOptions {
  maxLines: number;
  /** Estimated terminal columns. Defaults to 80. */
  columns?: number;
  /** Character cap; defaults to `maxLines * columns * 4`. */
  maxChars?: number;
  /** Keep the start (head) or end (tail) of the text. Defaults to `head`. */
  mode?: 'head' | 'tail';
}

export interface VisualClipResult {
  lines: string[];
  hiddenLineCount: number;
  totalLineCount: number;
}

export interface UserPromptView {
  head: string;
  tail?: string;
  hiddenLines?: number;
  hiddenBytes?: number;
  truncated: boolean;
}

const USER_PROMPT_MAX = 10_000;
const USER_PROMPT_EDGE = 2_500;

function isZeroWidth(codePoint: number): boolean {
  return (
    (codePoint >= 0x0300 && codePoint <= 0x036f) ||
    (codePoint >= 0x1ab0 && codePoint <= 0x1aff) ||
    (codePoint >= 0x1dc0 && codePoint <= 0x1dff) ||
    (codePoint >= 0x20d0 && codePoint <= 0x20ff) ||
    (codePoint >= 0xfe00 && codePoint <= 0xfe0f) ||
    (codePoint >= 0xe0100 && codePoint <= 0xe01ef) ||
    codePoint === 0x200b ||
    codePoint === 0x200c ||
    codePoint === 0x200d ||
    codePoint === 0x2060 ||
    codePoint === 0xfeff
  );
}

function isWide(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x1f300 && codePoint <= 0x1faff) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  );
}

function codePointWidth(codePoint: number): number {
  if (isZeroWidth(codePoint)) return 0;
  return isWide(codePoint) ? 2 : 1;
}

function charWidth(char: string): number {
  return codePointWidth(char.codePointAt(0) ?? 0);
}

/** Approximate display width in terminal columns (CJK/full-width/emoji = 2). */
export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) width += charWidth(char);
  return width;
}

interface VisualLineRange {
  start: number;
  end: number;
}

/**
 * Scan visual lines without materializing the whole wrapped array. Returns the
 * first/last `maxLines` ranges plus the total width-based line count.
 */
function scanVisualLines(
  text: string,
  columns: number,
  maxLines: number,
  mode: 'head' | 'tail',
): { ranges: VisualLineRange[]; total: number } {
  const head: VisualLineRange[] = [];
  const tail: VisualLineRange[] = [];
  let total = 0;
  let lineStart = 0;
  let width = 0;
  let index = 0;
  const push = (end: number): void => {
    total += 1;
    const range = { start: lineStart, end };
    if (mode === 'tail') {
      if (tail.length >= maxLines) tail.shift();
      tail.push(range);
    } else if (head.length < maxLines) {
      head.push(range);
    }
  };
  while (index < text.length) {
    const codePoint = text.codePointAt(index) ?? 0;
    if (codePoint === 10) {
      push(index);
      index += 1;
      lineStart = index;
      width = 0;
      continue;
    }
    const next = codePointWidth(codePoint);
    if (width > 0 && width + next > columns) {
      push(index);
      lineStart = index;
      width = 0;
    }
    width += next;
    index += codePoint > 0xffff ? 2 : 1;
  }
  push(text.length);
  return { ranges: mode === 'tail' ? tail : head, total };
}

function sliceByWidth(text: string, width: number): string {
  let used = 0;
  let out = '';
  for (const char of text) {
    const next = charWidth(char);
    if (used + next > width) break;
    out += char;
    used += next;
  }
  return out;
}

/**
 * Split text into estimated visual lines and keep the first or last `maxLines`.
 * Hidden lines are counted after wrapping, matching Claude Code's terminal model.
 */
export function clipVisualLines(text: string, options: VisualClipOptions): VisualClipResult {
  const columns = Math.max(1, Math.floor(options.columns ?? 80));
  const maxLines = Math.max(1, Math.floor(options.maxLines));
  if (text.length === 0) {
    return { lines: [], hiddenLineCount: 0, totalLineCount: 0 };
  }
  const mode = options.mode ?? 'head';
  const scanned = scanVisualLines(text, columns, maxLines, mode);
  const totalLineCount = scanned.total;
  let lines = scanned.ranges.map((range) => text.slice(range.start, range.end));
  let hiddenLineCount = Math.max(0, totalLineCount - lines.length);
  const maxChars = Math.max(1, Math.floor(options.maxChars ?? maxLines * columns * 4));
  let charCount = lines.reduce((sum, line) => sum + line.length, 0);
  if (charCount > maxChars) {
    while (lines.length > 1 && charCount > maxChars) {
      const removed = mode === 'tail' ? lines.shift() : lines.pop();
      charCount -= removed?.length ?? 0;
      hiddenLineCount += 1;
    }
    if (charCount > maxChars) {
      const line = lines[0] ?? '';
      const keep = Math.max(0, maxChars - 1);
      lines = [`${sliceByWidth(line, keep)}…`];
    }
  }
  return { lines, hiddenLineCount, totalLineCount };
}

/** UTF-8 byte length without relying on TextEncoder/Buffer. */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0;
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
  }
  return bytes;
}

/**
 * Truncate user prompts above 10,000 characters to first/last 2,500 chars.
 * The middle is intentionally not recoverable, matching Claude Code.
 */
export function userPromptView(text: string): UserPromptView {
  if (text.length <= USER_PROMPT_MAX) return { head: text, truncated: false };
  const middle = text.slice(USER_PROMPT_EDGE, -USER_PROMPT_EDGE);
  return {
    head: text.slice(0, USER_PROMPT_EDGE),
    tail: text.slice(-USER_PROMPT_EDGE),
    hiddenLines: middle.split('\n').length,
    hiddenBytes: utf8ByteLength(middle),
    truncated: true,
  };
}
