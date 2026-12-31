import { describe, expect, it } from 'vitest';

import { AGENT_BRAND_SPECS, BRAND_GLYPHS, PROVIDER_BRAND_SPECS } from './glyphs.generated.js';
import { AGENT_MARK_FALLBACK_COLOR, agentBrand, agentMarkColor, providerBrand } from './index.js';
import type { BrandGlyph } from './types.js';

const glyphs: Readonly<Record<string, BrandGlyph | undefined>> = BRAND_GLYPHS;

describe('brand glyph data', () => {
  it('every agent and provider spec points at a complete 24x24 glyph', () => {
    for (const spec of [
      ...Object.values(AGENT_BRAND_SPECS),
      ...Object.values(PROVIDER_BRAND_SPECS),
    ]) {
      const glyph = glyphs[spec.glyph];
      expect(glyph, `missing glyph ${spec.glyph}`).toBeDefined();
      expect(glyph?.viewBox).toBe('0 0 24 24');
      expect(glyph?.paths.length).toBeGreaterThan(0);
      for (const path of glyph?.paths ?? []) {
        expect(path.d.length).toBeGreaterThan(0);
      }
    }
  });
});

describe('agentBrand', () => {
  it('maps known agents to official marks', () => {
    expect(agentBrand('claude')).toMatchObject({
      key: 'claudecode',
      color: '#D97757',
      viewBox: '0 0 24 24',
    });
    expect(agentBrand('codex')?.key).toBe('codex');
    expect(agentBrand('gemini')?.key).toBe('geminicli');
    expect(agentBrand('qwen')?.key).toBe('qwen');
    expect(agentBrand('kimi')?.key).toBe('kimi');
    expect(agentBrand('deepseek')?.key).toBe('deepseek');
  });

  it('keeps the monogram fallback for unknown agents', () => {
    expect(agentBrand('fake-agent')).toBeNull();
  });

  it('uses the theme foreground for black/white marks', () => {
    expect(agentBrand('opencode')?.color).toBeNull();
  });
});

describe('agentMarkColor', () => {
  it('uses official brand colors for branded agents', () => {
    expect(agentMarkColor('claude')).toBe('#D97757');
    expect(agentMarkColor('codex')).toBe('#7C5CFF');
    expect(agentMarkColor('deepseek')).toBe('#4D6BFE');
    expect(agentMarkColor('gemini')).toBe('#3186FF');
    expect(agentMarkColor('kimi')).toBe('#1783FF');
    expect(agentMarkColor('qwen')).toBe('#615CED');
  });

  it('falls back to teal for OpenCode', () => {
    expect(agentMarkColor('opencode')).toBe(AGENT_MARK_FALLBACK_COLOR);
    expect(AGENT_MARK_FALLBACK_COLOR).toBe('#0F9D8A');
  });

  it('returns null for unknown agents so they keep the monogram fallback', () => {
    expect(agentMarkColor('fake-agent')).toBeNull();
  });
});

describe('providerBrand', () => {
  it('maps a provider preset to its official mark', () => {
    expect(providerBrand({ presetId: 'deepseek' })).toMatchObject({
      key: 'deepseek',
      color: '#4D6BFE',
    });
    expect(providerBrand({ presetId: 'glm' })?.key).toBe('zhipu');
    expect(providerBrand({ presetId: 'volcengine-doubao' })?.key).toBe('doubao');
  });

  it('maps plan variants to their family mark and keeps monochrome marks thematic', () => {
    expect(providerBrand({ presetId: 'kimi-coding' })).toMatchObject({
      key: 'kimi',
      color: '#1783FF',
    });
    expect(providerBrand({ presetId: 'qwen-coding-plan' })?.key).toBe('qwen');
    expect(providerBrand({ presetId: 'qwen-token-plan' })?.key).toBe('qwen');
    expect(providerBrand({ presetId: 'minimax-payg' })?.key).toBe('minimax');
    expect(providerBrand({ presetId: 'baidu-qianfan-coding-plan' })?.key).toBe('baidu');
    expect(providerBrand({ presetId: 'baidu-qianfan-token-plan' })?.key).toBe('baidu');
    expect(providerBrand({ presetId: 'volcengine-agent-plan' })?.key).toBe('doubao');
    expect(providerBrand({ presetId: 'volcengine-coding-plan' })?.key).toBe('doubao');
    expect(providerBrand({ presetId: 'stepfun-step-plan' })?.key).toBe('stepfun');
    expect(providerBrand({ presetId: 'tencent-token-plan' })?.key).toBe('tencentcloud');
    expect(providerBrand({ presetId: 'tencent-token-plan-enterprise-pro-intl' })?.key).toBe(
      'tencentcloud',
    );
    expect(providerBrand({ presetId: 'github-copilot' })?.color).toBeNull();
  });

  it('falls back to the built-in provider id', () => {
    expect(providerBrand({ presetId: '', providerId: 'gemini' })?.key).toBe('gemini');
    expect(providerBrand({ providerId: 'anthropic' })?.key).toBe('anthropic');
  });

  it('prefers the preset id when both are present', () => {
    expect(providerBrand({ presetId: 'openai', providerId: 'deepseek' })?.key).toBe('openai');
  });

  it('returns null when no official mark exists', () => {
    expect(providerBrand({ presetId: 'packycode', providerId: 'custom-uuid' })).toBeNull();
    expect(providerBrand({})).toBeNull();
  });
});
