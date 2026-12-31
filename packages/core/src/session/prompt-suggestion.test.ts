import { describe, expect, it } from 'vitest';
import {
  normalizePromptSuggestion,
  parsePromptSuggestionPayload,
} from './prompt-suggestion.js';

describe('prompt suggestion payload', () => {
  it('normalizes whitespace and trims a suggestion', () => {
    expect(normalizePromptSuggestion('  Run   the\ntests  ')).toBe('Run the tests');
  });

  it('drops empty, non-string and oversized suggestions', () => {
    expect(normalizePromptSuggestion('   ')).toBeNull();
    expect(normalizePromptSuggestion(42)).toBeNull();
    expect(normalizePromptSuggestion('x'.repeat(201))).toBeNull();
  });

  it('parses a live event payload and rejects malformed payloads', () => {
    expect(
      parsePromptSuggestionPayload(JSON.stringify({ turnId: 't1', suggestion: 'Fix it' })),
    ).toEqual({ turnId: 't1', suggestion: 'Fix it' });
    expect(parsePromptSuggestionPayload('not json')).toBeNull();
    expect(parsePromptSuggestionPayload(JSON.stringify({ turnId: '', suggestion: 'x' }))).toBeNull();
    expect(parsePromptSuggestionPayload(JSON.stringify({ turnId: 't1' }))).toBeNull();
  });
});
