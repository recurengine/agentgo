import {
  clampMediaScale,
  clampMediaTranslation,
  focalOffset,
  pinchScale,
} from '../media-zoom.js';

describe('media zoom helpers', () => {
  it('缩放限制在 1x–4x', () => {
    expect(clampMediaScale(0.5)).toBe(1);
    expect(clampMediaScale(2.5)).toBe(2.5);
    expect(clampMediaScale(9)).toBe(4);
    expect(clampMediaScale(Number.NaN)).toBe(1);
  });

  it('平移随缩放限制在边界内', () => {
    expect(clampMediaTranslation(500, 1, 300)).toBe(0);
    expect(clampMediaTranslation(500, 2, 300)).toBe(150);
    expect(clampMediaTranslation(-500, 2, 300)).toBe(-150);
    expect(clampMediaTranslation(80, 2, 300)).toBe(80);
  });

  it('捏合比例按两指距离变化并限制范围', () => {
    expect(pinchScale(1, 100, 200)).toBe(2);
    expect(pinchScale(3, 100, 200)).toBe(4);
    expect(pinchScale(2, 100, 10)).toBe(1);
    expect(pinchScale(1, 0, 200)).toBe(1);
  });

  it('缩放时保持焦点下的内容位置不变', () => {
    expect(focalOffset(100, 0, 1, 2)).toBe(-100);
    expect(focalOffset(100, 50, 1, 2)).toBe(0);
    expect(focalOffset(-60, 0, 2, 4)).toBe(60);
  });
});
