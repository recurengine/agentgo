import { describe, expect, it } from 'vitest';
import { compareVersions, isNewerVersion, parseSemver } from './index.js';

describe('version comparison', () => {
  it('parses and compares semver', () => {
    expect(parseSemver('v1.2.3-beta.1')).toEqual([1, 2, 3]);
    expect(parseSemver('1.2')).toBeNull();
    expect(compareVersions('1.10.0', '1.9.9')).toBe(1);
    expect(compareVersions('2.0.0', '2.0.0')).toBe(0);
    expect(compareVersions('0.9.0', '1.0.0')).toBe(-1);
    expect(compareVersions('bad', '1.0.0')).toBeNull();
    expect(isNewerVersion('1.2.0', '1.1.9')).toBe(true);
    expect(isNewerVersion('1.1.0', '1.1.0')).toBe(false);
    expect(isNewerVersion('bad', '1.1.0')).toBe(false);
  });
});
