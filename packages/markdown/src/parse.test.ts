import { describe, expect, it } from 'vitest';
import { isLocalFileHref, isSafeHref, parseMarkdown } from './index.js';
import type { MarkdownBlock, MarkdownHeading, MarkdownInline, MarkdownList } from './index.js';

function firstBlock(text: string): MarkdownBlock {
  const block = parseMarkdown(text)[0];
  if (block === undefined) throw new Error('expected a block');
  return block;
}

function inlineOf(block: MarkdownBlock): MarkdownInline[] {
  if (block.type !== 'paragraph') throw new Error(`expected paragraph, got ${block.type}`);
  return block.children;
}

describe('parseMarkdown', () => {
  it('解析标题、段落与行内格式', () => {
    const blocks = parseMarkdown('## Title\n\nHello **bold** and *em* with `code` [link](https://example.com)');
    const heading = blocks[0] as MarkdownHeading | undefined;
    expect(heading).toMatchObject({ type: 'heading', depth: 2 });
    const paragraph = blocks[1];
    expect(paragraph?.type).toBe('paragraph');
    const inline = inlineOf(paragraph as MarkdownBlock);
    expect(inline).toEqual(
      expect.arrayContaining([
        { type: 'strong', children: [{ type: 'text', text: 'bold' }] },
        { type: 'em', children: [{ type: 'text', text: 'em' }] },
        { type: 'code', text: 'code' },
        {
          type: 'link',
          href: 'https://example.com',
          children: [{ type: 'text', text: 'link' }],
        },
      ]),
    );
  });

  it('解析嵌套列表', () => {
    const block = firstBlock('- one\n  - nested\n- two');
    const list = block as MarkdownList;
    expect(list.type).toBe('list');
    expect(list.ordered).toBe(false);
    expect(list.items).toHaveLength(2);
    const nested = list.items[0]?.find((item) => item.type === 'list');
    expect(nested).toMatchObject({ type: 'list', ordered: false });
  });

  it('解析有序列表起始值', () => {
    const block = firstBlock('3. three\n4. four');
    expect(block).toMatchObject({ type: 'list', ordered: true, start: 3 });
  });

  it('解析代码块与语言', () => {
    const block = firstBlock('```ts\nconst a = 1;\n```');
    expect(block).toMatchObject({ type: 'codeBlock', language: 'ts', text: 'const a = 1;' });
  });

  it('未闭合 fence 仍输出代码块', () => {
    const block = firstBlock('```\nstill code');
    expect(block).toMatchObject({ type: 'codeBlock', text: 'still code' });
  });

  it('解析引用块', () => {
    const block = firstBlock('> quoted\n> more');
    expect(block.type).toBe('blockquote');
    if (block.type !== 'blockquote') return;
    expect(block.children[0]).toMatchObject({ type: 'paragraph' });
  });

  it('解析表格', () => {
    const block = firstBlock('| a | b |\n| - | - |\n| 1 | 2 |');
    expect(block.type).toBe('table');
    if (block.type !== 'table') return;
    expect(block.header).toHaveLength(2);
    expect(block.rows).toHaveLength(1);
  });

  it('原始 HTML 保持为文本，不生成可执行节点', () => {
    const block = firstBlock('<script>alert(1)</script>');
    const inline = inlineOf(block);
    expect(inline.map((node) => (node.type === 'text' ? node.text : node.type))).toEqual([
      '<script>alert(1)</script>',
    ]);
  });

  it('危险协议链接降级为文本', () => {
    const block = firstBlock('[click](javascript:alert(1))');
    expect(inlineOf(block).some((node) => node.type === 'link')).toBe(false);
  });

  it('图片输出 alt 与 src，不加载远程资源', () => {
    const block = firstBlock('![diagram](https://example.com/a.png)');
    expect(inlineOf(block)).toEqual([
      { type: 'image', src: 'https://example.com/a.png', alt: 'diagram' },
    ]);
  });

  it('硬换行生成 break', () => {
    const block = firstBlock('line one  \nline two');
    expect(inlineOf(block).some((node) => node.type === 'break')).toBe(true);
  });
});

describe('isSafeHref', () => {
  it('只允许 http/https/mailto', () => {
    expect(isSafeHref('https://example.com')).toBe(true);
    expect(isSafeHref('HTTP://example.com')).toBe(true);
    expect(isSafeHref('mailto:a@example.com')).toBe(true);
    expect(isSafeHref('javascript:alert(1)')).toBe(false);
    expect(isSafeHref('data:text/html,hello')).toBe(false);
    expect(isSafeHref('/relative')).toBe(false);
  });
});

describe('local file links', () => {
  it('[chat-local-file-links/local-link] keeps absolute and file:// links as local', () => {
    for (const href of ['/Users/a/proj/out/video.mp4', 'file:///Users/a/proj/out/video.mp4']) {
      const inline = inlineOf(firstBlock(`[打开成片](${href})`));
      expect(inline[0]).toMatchObject({ type: 'link', href, local: true });
    }
    expect(isLocalFileHref('/Users/a/x')).toBe(true);
    expect(isLocalFileHref('file:///Users/a/x')).toBe(true);
    expect(isLocalFileHref('https://example.com')).toBe(false);
    expect(isLocalFileHref('//example.com/x')).toBe(false);
  });

  it('[chat-local-file-links/relative-link] keeps workspace-relative links as local', () => {
    for (const href of ['videos/out.mp4', './videos/out.mp4', '../outside.mp4']) {
      const inline = inlineOf(firstBlock(`[打开成片](${href})`));
      expect(inline[0]).toMatchObject({ type: 'link', href, local: true });
      expect(isLocalFileHref(href)).toBe(true);
    }
    const chinese = inlineOf(
      firstBlock('[打开成片](videos/阿切尔比/阿切尔比-退役特辑.mp4)'),
    );
    expect(chinese[0]).toMatchObject({ type: 'link', local: true });
    expect(isLocalFileHref('#section')).toBe(false);
    expect(isLocalFileHref('?raw=1')).toBe(false);
    expect(isLocalFileHref('javascript:alert(1)')).toBe(false);
  });

  it('[chat-local-file-links/unsafe-link] keeps javascript links as plain text', () => {
    const inline = inlineOf(firstBlock('[click](javascript:alert(1))'));
    expect(inline.some((node) => node.type === 'link')).toBe(false);
  });
});
