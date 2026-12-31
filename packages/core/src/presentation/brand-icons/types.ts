/** Official agent / model-provider brand marks shared by desktop and mobile. */

export interface BrandGlyphPath {
  /** SVG path data in a 24×24 viewBox. */
  d: string;
  fillRule?: 'evenodd' | 'nonzero';
  clipRule?: 'evenodd' | 'nonzero';
  opacity?: number;
  fillOpacity?: number;
}

export interface BrandGlyph {
  viewBox: string;
  paths: readonly BrandGlyphPath[];
}

export interface BrandSpec {
  /** Key in `BRAND_GLYPHS`. */
  glyph: string;
  /** Official brand color; `null` means the theme foreground color. */
  color: string | null;
}

export interface BrandIcon extends BrandGlyph {
  /** Glyph key, e.g. `claudecode`. */
  key: string;
  /** Official brand color; `null` means the theme foreground color. */
  color: string | null;
}
