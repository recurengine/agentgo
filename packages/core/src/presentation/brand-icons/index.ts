import { AGENT_BRAND_SPECS, BRAND_GLYPHS, PROVIDER_BRAND_SPECS } from './glyphs.generated.js';
import type { BrandGlyph, BrandIcon, BrandSpec } from './types.js';

export type { BrandGlyph, BrandGlyphPath, BrandIcon, BrandSpec } from './types.js';

const GLYPHS: Readonly<Record<string, BrandGlyph>> = BRAND_GLYPHS;
const AGENTS: Readonly<Record<string, BrandSpec>> = AGENT_BRAND_SPECS;
const PROVIDERS: Readonly<Record<string, BrandSpec>> = PROVIDER_BRAND_SPECS;

function resolve(spec: BrandSpec | undefined): BrandIcon | null {
  if (spec === undefined) return null;
  const glyph = GLYPHS[spec.glyph];
  if (glyph === undefined) return null;
  return {
    key: spec.glyph,
    viewBox: glyph.viewBox,
    paths: glyph.paths,
    color: spec.color,
  };
}

/** Official mark for a known Agent ID; `null` keeps the monogram fallback. */
export function agentBrand(agentId: string): BrandIcon | null {
  return resolve(AGENTS[agentId]);
}

/** Solid-tile fallback for branded agents whose official mark is black/white. */
export const AGENT_MARK_FALLBACK_COLOR = '#0F9D8A';

/**
 * Background color for a solid Agent mark: the official brand color, or the
 * fallback for branded agents without one. Unknown agents return `null` so
 * callers keep the neutral monogram fallback.
 */
export function agentMarkColor(agentId: string): string | null {
  const brand = agentBrand(agentId);
  if (brand === null) return null;
  return brand.color ?? AGENT_MARK_FALLBACK_COLOR;
}

/**
 * Official mark for a model provider. `presetId` is the stable brand key for
 * providers created from a preset; built-in providers fall back to their
 * provider ID. Custom providers without either get the monogram fallback.
 */
export function providerBrand(input: {
  presetId?: string | undefined;
  providerId?: string | undefined;
}): BrandIcon | null {
  const presetId = input.presetId;
  if (presetId !== undefined && presetId.length > 0) {
    const preset = resolve(PROVIDERS[presetId]);
    if (preset !== null) return preset;
  }
  const providerId = input.providerId;
  if (providerId !== undefined && providerId.length > 0) {
    return resolve(PROVIDERS[providerId]);
  }
  return null;
}
