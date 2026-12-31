import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AgentMark } from './shell/labels.js';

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

function renderMark(agentId: string): HTMLElement {
  const { container } = render(<AgentMark agentId={agentId} />);
  const mark = container.querySelector('.agent-mark');
  expect(mark).not.toBeNull();
  return mark as HTMLElement;
}

describe('[desktop-chat/session-list-agent-mark] 会话列表 Agent 品牌标记', () => {
  it.each([
    ['claude', '#D97757', 'claudecode'],
    ['codex', '#7C5CFF', 'codex'],
    ['deepseek', '#4D6BFE', 'deepseek'],
    ['gemini', '#3186FF', 'geminicli'],
    ['kimi', '#1783FF', 'kimi'],
    ['qwen', '#615CED', 'qwen'],
    ['opencode', '#0F9D8A', 'opencode'],
  ])('%s 使用品牌实底色 %s', (agentId, color, brandKey) => {
    const mark = renderMark(agentId);
    expect(mark.style.getPropertyValue('--agent')).toBe(color);
    expect(mark.classList.contains('is-fallback')).toBe(false);
    expect(mark.getAttribute('data-brand')).toBe(brandKey);
    expect(mark.getAttribute('title')).toBe(agentId);
    expect(mark.querySelector('svg.brand-ic')).not.toBeNull();
    expect(mark.textContent).toBe('');
  });

  it('品牌实底样式为品牌色背景、白色字形与加深描边', () => {
    const block = ruleBlock('.agent-mark');
    expect(declaration(block, 'color')).toBe('#ffffff');
    expect(declaration(block, 'background')).toBe('var(--agent)');
    expect(declaration(block, 'border')).toBe(
      '1px solid color-mix(in srgb, #000000 12%, var(--agent))',
    );
    expect(declaration(block, 'width')).toBe('28px');
    expect(declaration(block, 'height')).toBe('28px');
    expect(declaration(block, 'border-radius')).toBe('8px');
  });
});

describe('[desktop-chat/session-list-agent-mark-fallback] 未知 Agent 中性回退', () => {
  it('保留中性字母回退，不套用品牌实底', () => {
    const mark = renderMark('fake-agent');
    expect(mark.classList.contains('is-fallback')).toBe(true);
    expect(mark.style.getPropertyValue('--agent')).toBe('var(--text-2)');
    expect(mark.getAttribute('data-brand')).toBeNull();
    expect(mark.textContent).toBe('FA');
    expect(mark.querySelector('svg')).toBeNull();

    const block = ruleBlock('.agent-mark.is-fallback');
    expect(declaration(block, 'color')).toBe('var(--agent)');
    expect(declaration(block, 'background')).toBe(
      'color-mix(in srgb, var(--agent) 13%, transparent)',
    );
    expect(declaration(block, 'border-color')).toBe(
      'color-mix(in srgb, var(--agent) 24%, transparent)',
    );
    expect(declaration(block, 'box-shadow')).toBe('none');
  });
});
