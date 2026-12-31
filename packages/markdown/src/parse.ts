import MarkdownIt from 'markdown-it';
import type {
  MarkdownBlock,
  MarkdownInline,
  MarkdownList,
  MarkdownTable,
} from './types.js';

type Token = ReturnType<InstanceType<typeof MarkdownIt>['parse']>[number];

const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: false,
});

/** Only these URL schemes may become clickable external links. */
export function isSafeHref(href: string): boolean {
  const value = href.trim();
  return /^(https?:|mailto:)/i.test(value);
}

/**
 * Absolute POSIX paths, file:// URLs, and workspace-relative paths are local
 * file references. They are never opened by the OS; renderers resolve them
 * inside the session workspace. External links, protocol-relative URLs,
 * anchors, query-only links, and other URL schemes are not local references.
 */
export function isLocalFileHref(href: string): boolean {
  const value = href.trim();
  if (value.length === 0) return false;
  if (/^file:\/\//i.test(value)) return true;
  if (value.startsWith('/')) return !value.startsWith('//');
  if (value.startsWith('#') || value.startsWith('?')) return false;
  if (value.includes('\\') || value.includes('\0')) return false;
  return !/^[a-z][a-z0-9+.-]*:/i.test(value);
}

// markdown-it blocks file: by default; keep its other rules (relative image
// sources included) and additionally allow local file references.
const defaultValidateLink = md.validateLink.bind(md);
md.validateLink = (url: string): boolean =>
  isLocalFileHref(url) || defaultValidateLink(url);

function attr(token: Token, name: string): string | undefined {
  const value = token.attrGet(name);
  return value === null || value === undefined ? undefined : String(value);
}

function inlineText(nodes: readonly MarkdownInline[]): string {
  let text = '';
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
      case 'code':
        text += node.text;
        break;
      case 'strong':
      case 'em':
      case 'strike':
      case 'link':
        text += inlineText(node.children);
        break;
      case 'image':
        text += node.alt;
        break;
      case 'break':
        text += '\n';
        break;
    }
  }
  return text;
}

function collectUntil(
  tokens: readonly Token[],
  start: number,
  openType: string,
  closeType: string,
): { children: MarkdownInline[]; next: number } {
  let index = start;
  let depth = 0;
  const inner: Token[] = [];
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === undefined) break;
    if (token.type === openType) depth += 1;
    if (token.type === closeType) {
      if (depth === 0) {
        return { children: parseInline(inner), next: index + 1 };
      }
      depth -= 1;
    }
    inner.push(token);
    index += 1;
  }
  return { children: parseInline(inner), next: index };
}

function parseInline(tokens: readonly Token[] | null | undefined): MarkdownInline[] {
  if (tokens === null || tokens === undefined) return [];
  const nodes: MarkdownInline[] = [];
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === undefined) break;
    switch (token.type) {
      case 'text':
        if (token.content.length > 0) nodes.push({ type: 'text', text: token.content });
        index += 1;
        break;
      case 'code_inline':
        nodes.push({ type: 'code', text: token.content });
        index += 1;
        break;
      case 'softbreak':
        nodes.push({ type: 'text', text: ' ' });
        index += 1;
        break;
      case 'hardbreak':
        nodes.push({ type: 'break' });
        index += 1;
        break;
      case 'strong_open': {
        const parsed = collectUntil(tokens, index + 1, 'strong_open', 'strong_close');
        nodes.push({ type: 'strong', children: parsed.children });
        index = parsed.next;
        break;
      }
      case 'em_open': {
        const parsed = collectUntil(tokens, index + 1, 'em_open', 'em_close');
        nodes.push({ type: 'em', children: parsed.children });
        index = parsed.next;
        break;
      }
      case 's_open': {
        const parsed = collectUntil(tokens, index + 1, 's_open', 's_close');
        nodes.push({ type: 'strike', children: parsed.children });
        index = parsed.next;
        break;
      }
      case 'link_open': {
        const href = attr(token, 'href') ?? '';
        const parsed = collectUntil(tokens, index + 1, 'link_open', 'link_close');
        if (isSafeHref(href)) {
          nodes.push({ type: 'link', href, children: parsed.children });
        } else if (isLocalFileHref(href)) {
          nodes.push({ type: 'link', href, local: true, children: parsed.children });
        } else {
          nodes.push(...parsed.children);
        }
        index = parsed.next;
        break;
      }
      case 'image': {
        const src = attr(token, 'src') ?? '';
        const alt = inlineText(parseInline(token.children)).trim();
        nodes.push({ type: 'image', src, alt: alt.length > 0 ? alt : src });
        index += 1;
        break;
      }
      case 'html_inline':
        nodes.push({ type: 'text', text: token.content });
        index += 1;
        break;
      default:
        if (token.content.length > 0) nodes.push({ type: 'text', text: token.content });
        index += 1;
        break;
    }
  }
  return nodes;
}

function headingDepth(tag: string): 1 | 2 | 3 | 4 | 5 | 6 {
  const value = Number(tag.slice(1));
  if (value >= 1 && value <= 6) return value as 1 | 2 | 3 | 4 | 5 | 6;
  return 1;
}

function parseList(
  tokens: readonly Token[],
  start: number,
  ordered: boolean,
): { list: MarkdownList; next: number } {
  const closeType = ordered ? 'ordered_list_close' : 'bullet_list_close';
  const open = tokens[start];
  const startValue =
    ordered && open !== undefined ? Number(attr(open, 'start') ?? '1') : undefined;
  const items: MarkdownBlock[][] = [];
  let index = start + 1;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === undefined || token.type === closeType) break;
    if (token.type !== 'list_item_open') {
      index += 1;
      continue;
    }
    index += 1;
    const parsed = parseBlocks(tokens, index, new Set(['list_item_close']));
    items.push(parsed.blocks);
    index = parsed.index;
    if (tokens[index]?.type === 'list_item_close') index += 1;
  }
  if (tokens[index]?.type === closeType) index += 1;
  return {
    list: {
      type: 'list',
      ordered,
      ...(startValue === undefined || !Number.isFinite(startValue) ? {} : { start: startValue }),
      items,
    },
    next: index,
  };
}

function parseTable(
  tokens: readonly Token[],
  start: number,
): { table: MarkdownTable; next: number } {
  let header: MarkdownInline[][] = [];
  const rows: MarkdownInline[][][] = [];
  let currentRow: MarkdownInline[][] | undefined;
  let inHeader = false;
  let index = start + 1;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === undefined || token.type === 'table_close') break;
    if (token.type === 'thead_open') inHeader = true;
    else if (token.type === 'thead_close') inHeader = false;
    else if (token.type === 'tr_open') currentRow = [];
    else if (token.type === 'inline' && currentRow !== undefined) {
      currentRow.push(parseInline(token.children));
    } else if (token.type === 'tr_close' && currentRow !== undefined) {
      if (inHeader) header = currentRow;
      else rows.push(currentRow);
      currentRow = undefined;
    }
    index += 1;
  }
  if (tokens[index]?.type === 'table_close') index += 1;
  return { table: { type: 'table', header, rows }, next: index };
}

function parseBlocks(
  tokens: readonly Token[],
  start: number,
  stop: ReadonlySet<string>,
): { blocks: MarkdownBlock[]; index: number } {
  const blocks: MarkdownBlock[] = [];
  let index = start;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === undefined || stop.has(token.type)) break;
    switch (token.type) {
      case 'heading_open': {
        const inline = tokens[index + 1];
        blocks.push({
          type: 'heading',
          depth: headingDepth(token.tag),
          children: inline?.type === 'inline' ? parseInline(inline.children) : [],
        });
        index += 3;
        break;
      }
      case 'paragraph_open': {
        const inline = tokens[index + 1];
        blocks.push({
          type: 'paragraph',
          children: inline?.type === 'inline' ? parseInline(inline.children) : [],
        });
        index += 3;
        break;
      }
      case 'fence': {
        blocks.push({
          type: 'codeBlock',
          ...(token.info.trim().length === 0
            ? {}
            : { language: token.info.trim().split(/\s+/)[0] ?? '' }),
          text: token.content.replace(/\n$/, ''),
        });
        index += 1;
        break;
      }
      case 'code_block': {
        blocks.push({ type: 'codeBlock', text: token.content.replace(/\n$/, '') });
        index += 1;
        break;
      }
      case 'hr': {
        blocks.push({ type: 'hr' });
        index += 1;
        break;
      }
      case 'bullet_list_open':
      case 'ordered_list_open': {
        const parsed = parseList(tokens, index, token.type === 'ordered_list_open');
        blocks.push(parsed.list);
        index = parsed.next;
        break;
      }
      case 'blockquote_open': {
        const parsed = parseBlocks(tokens, index + 1, new Set(['blockquote_close']));
        blocks.push({ type: 'blockquote', children: parsed.blocks });
        index = parsed.index;
        if (tokens[index]?.type === 'blockquote_close') index += 1;
        break;
      }
      case 'table_open': {
        const parsed = parseTable(tokens, index);
        blocks.push(parsed.table);
        index = parsed.next;
        break;
      }
      case 'html_block': {
        blocks.push({
          type: 'paragraph',
          children: [{ type: 'text', text: token.content.replace(/\n$/, '') }],
        });
        index += 1;
        break;
      }
      case 'inline': {
        blocks.push({ type: 'paragraph', children: parseInline(token.children) });
        index += 1;
        break;
      }
      default:
        index += 1;
        break;
    }
  }
  return { blocks, index };
}

/** Parse Markdown into a safe, platform-neutral block AST. */
export function parseMarkdown(text: string): MarkdownBlock[] {
  if (text.length === 0) return [];
  return parseBlocks(md.parse(text, {}), 0, new Set()).blocks;
}

export type {
  MarkdownBlock,
  MarkdownBlockquote,
  MarkdownBreak,
  MarkdownCode,
  MarkdownCodeBlock,
  MarkdownEm,
  MarkdownHeading,
  MarkdownImage,
  MarkdownInline,
  MarkdownLink,
  MarkdownList,
  MarkdownParagraph,
  MarkdownRule,
  MarkdownStrike,
  MarkdownStrong,
  MarkdownTable,
  MarkdownText,
} from './types.js';
