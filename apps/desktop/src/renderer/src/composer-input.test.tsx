import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(
  resolve(process.cwd(), 'apps/desktop/src/renderer/src/styles.css'),
  'utf8',
);

function ruleBlock(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = css.indexOf('}', start);
  return css.slice(start, end + 1);
}

function declaration(block: string, name: string): string | undefined {
  return new RegExp(`(?:^|[;{\\s])${name}:\\s*([^;]+);`).exec(block)?.[1]?.trim();
}

describe('[desktop-chat/composer-input-grow-to-ten-lines] 输入框随内容增高至 10 行封顶', () => {
  const block = ruleBlock('.composer-input');

  it('启用内容自适应高度', () => {
    expect(declaration(block, 'field-sizing')).toBe('content');
  });

  it('最大高度为 10 行行高加上下内边距且最小高度保持单行', () => {
    expect(declaration(block, 'font-size')).toBe('15px');
    expect(declaration(block, 'line-height')).toBe('1.6');
    expect(declaration(block, 'padding')).toBe('8px 2px 6px');
    expect(declaration(block, 'min-height')).toBe('44px');
    expect(declaration(block, 'max-height')).toBe('calc(1.6em * 10 + 14px)');
  });
});
