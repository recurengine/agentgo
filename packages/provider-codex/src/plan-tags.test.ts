import { describe, expect, it } from 'vitest';
import { extractProposedPlans, ProposedPlanStreamFilter } from './plan-tags.js';

describe('extractProposedPlans', () => {
  it('removes a plan-only message and returns its text', () => {
    expect(extractProposedPlans('<proposed_plan>\n# Plan\n- step\n</proposed_plan>')).toEqual({
      text: '',
      plans: ['\n# Plan\n- step\n'],
    });
  });

  it('keeps the prose around the plan block', () => {
    expect(
      extractProposedPlans('before\n<proposed_plan># Plan</proposed_plan>\nafter'),
    ).toEqual({ text: 'before\n\nafter', plans: ['# Plan'] });
  });

  it('drops an unclosed plan block instead of rendering its tags', () => {
    expect(extractProposedPlans('intro <proposed_plan>draft')).toEqual({
      text: 'intro ',
      plans: [],
    });
  });
});

describe('ProposedPlanStreamFilter', () => {
  it('suppresses a plan block split across chunks', () => {
    const filter = new ProposedPlanStreamFilter();
    const chunks = ['<prop', 'osed_plan>', '# Pl', 'an', '</propo', 'sed_plan>'];
    const visible = chunks.map((chunk) => filter.push(chunk)).join('');
    expect(visible).toBe('');
    expect(filter.flush()).toBe('');
  });

  it('keeps prose before and after the block', () => {
    const filter = new ProposedPlanStreamFilter();
    let visible = '';
    visible += filter.push('intro <prop');
    visible += filter.push('osed_plan>plan</proposed_plan> outro');
    expect(visible).toBe('intro  outro');
  });

  it('flushes a partial tag that never completes', () => {
    const filter = new ProposedPlanStreamFilter();
    expect(filter.push('text <pro')).toBe('text ');
    expect(filter.flush()).toBe('<pro');
  });
});
