/** Safe, platform-neutral Markdown AST shared by desktop and mobile. */
export interface MarkdownText {
  type: 'text';
  text: string;
}

export interface MarkdownStrong {
  type: 'strong';
  children: MarkdownInline[];
}

export interface MarkdownEm {
  type: 'em';
  children: MarkdownInline[];
}

export interface MarkdownStrike {
  type: 'strike';
  children: MarkdownInline[];
}

export interface MarkdownCode {
  type: 'code';
  text: string;
}

export interface MarkdownLink {
  type: 'link';
  href: string;
  /** Absolute path, file:// link, or workspace-relative path; rendered as an in-app preview entry. */
  local?: boolean;
  children: MarkdownInline[];
}

export interface MarkdownImage {
  type: 'image';
  src: string;
  alt: string;
}

export interface MarkdownBreak {
  type: 'break';
}

export type MarkdownInline =
  | MarkdownText
  | MarkdownStrong
  | MarkdownEm
  | MarkdownStrike
  | MarkdownCode
  | MarkdownLink
  | MarkdownImage
  | MarkdownBreak;

export interface MarkdownParagraph {
  type: 'paragraph';
  children: MarkdownInline[];
}

export interface MarkdownHeading {
  type: 'heading';
  depth: 1 | 2 | 3 | 4 | 5 | 6;
  children: MarkdownInline[];
}

export interface MarkdownCodeBlock {
  type: 'codeBlock';
  language?: string;
  text: string;
}

export interface MarkdownBlockquote {
  type: 'blockquote';
  children: MarkdownBlock[];
}

export interface MarkdownList {
  type: 'list';
  ordered: boolean;
  start?: number;
  items: MarkdownBlock[][];
}

export interface MarkdownTable {
  type: 'table';
  header: MarkdownInline[][];
  rows: MarkdownInline[][][];
}

export interface MarkdownRule {
  type: 'hr';
}

export type MarkdownBlock =
  | MarkdownParagraph
  | MarkdownHeading
  | MarkdownCodeBlock
  | MarkdownBlockquote
  | MarkdownList
  | MarkdownTable
  | MarkdownRule;
