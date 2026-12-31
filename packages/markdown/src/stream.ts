import { parseMarkdown } from './parse.js';
import type { MarkdownBlock } from './types.js';

export interface MarkdownStreamOptions {
  /** Maximum characters scanned for a stable block boundary per update. */
  maxScanChars?: number;
  /** Maximum uncommitted tail parsed and rendered live. */
  maxTailChars?: number;
}

export interface MarkdownStreamState {
  text: string;
  streaming: boolean;
  committedLength: number;
  /** Stable blocks parsed from the committed prefix. */
  blocks: MarkdownBlock[];
  /** Blocks to render: committed blocks plus the parsed live tail. */
  displayBlocks: MarkdownBlock[];
  /** Tail that is too large to parse live; render as plain pre-wrap text. */
  pendingText: string;
}

const DEFAULT_MAX_SCAN_CHARS = 64 * 1024;
const DEFAULT_MAX_TAIL_CHARS = 64 * 1024;

function continuesPreviousBlock(line: string): boolean {
  // A blank line followed by a list item, quote, table row/delimiter or
  // indented code line can still belong to the block before it.
  return /^(?: {0,3}(?:[-*+]|\d{1,9}[.)])\s+| {0,3}>| {0,3}\|| {4,}|\t)/.test(line);
}

/**
 * Finds the end of the last blank-line-separated block boundary outside a
 * fenced code block whose following line starts a new block. Returns the
 * offset in `tail` where the next block begins, or -1.
 */
export function findStableBoundary(tail: string, maxScanChars = DEFAULT_MAX_SCAN_CHARS): number {
  let pos = 0;
  let boundary = -1;
  let fence: { char: string; length: number } | null = null;
  const limit = Math.min(tail.length, maxScanChars);
  while (pos < limit) {
    const newline = tail.indexOf('\n', pos);
    const end = newline === -1 ? tail.length : newline;
    const line = tail.slice(pos, end);
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence !== null) {
      if (
        fenceMatch !== null &&
        fenceMatch[1] !== undefined &&
        fenceMatch[1][0] === fence.char &&
        fenceMatch[1].length >= fence.length &&
        line.trim() === fenceMatch[1]
      ) {
        fence = null;
      }
    } else if (fenceMatch !== null && fenceMatch[1] !== undefined) {
      fence = { char: fenceMatch[1][0] ?? '`', length: fenceMatch[1].length };
    } else if (line.trim().length === 0) {
      let nextPos = end + 1;
      while (nextPos < tail.length) {
        const nextNewline = tail.indexOf('\n', nextPos);
        const nextEnd = nextNewline === -1 ? tail.length : nextNewline;
        const nextLine = tail.slice(nextPos, nextEnd);
        if (nextLine.trim().length > 0) {
          if (nextPos <= limit && !continuesPreviousBlock(nextLine)) {
            boundary = nextPos;
          }
          break;
        }
        nextPos = nextEnd + 1;
      }
    }
    pos = end + 1;
  }
  return boundary;
}

function fullParse(text: string, streaming: boolean): MarkdownStreamState {
  const blocks = parseMarkdown(text);
  return {
    text,
    streaming,
    committedLength: text.length,
    blocks,
    displayBlocks: blocks,
    pendingText: '',
  };
}

/**
 * Incrementally parses streaming assistant text.
 *
 * The final state (streaming=false) always equals `parseMarkdown(text)`.
 * While streaming, stable blocks are parsed once and cached by object
 * identity; only the uncommitted tail is re-parsed. When the tail grows
 * beyond `maxTailChars` before a stable boundary appears, it is returned as
 * `pendingText` so callers can render it as plain pre-wrap text.
 */
export function updateMarkdown(
  previous: MarkdownStreamState | null,
  text: string,
  streaming: boolean,
  options: MarkdownStreamOptions = {},
): MarkdownStreamState {
  if (!streaming) {
    if (previous !== null && !previous.streaming && previous.text === text) return previous;
    return fullParse(text, false);
  }
  if (previous === null || !previous.streaming || !text.startsWith(previous.text)) {
    if (text.length === 0) return fullParse(text, true);
    const initial: MarkdownStreamState = {
      text: '',
      streaming: true,
      committedLength: 0,
      blocks: [],
      displayBlocks: [],
      pendingText: '',
    };
    return updateMarkdown(initial, text, true, options);
  }
  if (previous.text === text) return previous;

  const maxScanChars = options.maxScanChars ?? DEFAULT_MAX_SCAN_CHARS;
  const maxTailChars = options.maxTailChars ?? DEFAULT_MAX_TAIL_CHARS;

  let committedLength = previous.committedLength;
  let blocks = previous.blocks;
  let tail = text.slice(committedLength);
  const boundary = findStableBoundary(tail, maxScanChars);
  if (boundary > 0) {
    const segment = tail.slice(0, boundary);
    if (segment.trim().length > 0) {
      blocks = [...blocks, ...parseMarkdown(segment)];
    }
    committedLength += boundary;
    tail = text.slice(committedLength);
  }

  let displayBlocks = blocks;
  let pendingText = '';
  if (tail.length > 0) {
    if (tail.length <= maxTailChars) {
      displayBlocks = [...blocks, ...parseMarkdown(tail)];
    } else {
      pendingText = tail;
    }
  }
  return {
    text,
    streaming: true,
    committedLength,
    blocks,
    displayBlocks,
    pendingText,
  };
}
