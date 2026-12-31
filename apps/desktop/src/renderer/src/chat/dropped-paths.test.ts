import { describe, expect, it } from 'vitest';
import { formatDroppedFilePath, formatDroppedPaths } from '../lib/dropped-paths.js';

describe('[desktop-chat/composer-file-path-format] 拖入路径格式化', () => {
  it('普通路径原样返回', () => {
    expect(formatDroppedFilePath('/Users/a/notes.md')).toBe('/Users/a/notes.md');
    expect(formatDroppedFilePath('  /Users/a/notes.md  ')).toBe('/Users/a/notes.md');
  });

  it('含空白字符的路径用反引号包裹', () => {
    expect(formatDroppedFilePath('/Users/a/My Notes.md')).toBe(
      '`/Users/a/My Notes.md`',
    );
    expect(formatDroppedFilePath('/Users/a/中文 文件.pdf')).toBe(
      '`/Users/a/中文 文件.pdf`',
    );
  });

  it('含反引号的路径保持原样', () => {
    expect(formatDroppedFilePath('/Users/a/odd`name.md')).toBe(
      '/Users/a/odd`name.md',
    );
  });

  it('多文件按顺序逐行拼接并过滤空路径', () => {
    expect(
      formatDroppedPaths([
        '/Users/a/My Notes.md',
        '',
        '/Users/a/plan.pdf',
      ]),
    ).toBe('`/Users/a/My Notes.md`\n/Users/a/plan.pdf');
    expect(formatDroppedPaths([])).toBe('');
  });
});
