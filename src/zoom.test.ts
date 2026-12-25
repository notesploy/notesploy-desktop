import { describe, expect, it } from 'vitest';
import { MAX_ZOOM_LEVEL, MIN_ZOOM_LEVEL, nextZoomLevel } from './zoom';

const percent = (level: number) => Math.round(1.2 ** level * 100);

describe('nextZoomLevel', () => {
  it('moves half a level at a time', () => {
    expect(nextZoomLevel(0, 'in')).toBe(0.5);
    expect(nextZoomLevel(0.5, 'in')).toBe(1);
    expect(nextZoomLevel(0, 'out')).toBe(-0.5);
    expect(nextZoomLevel(0.5, 'out')).toBe(0);
  });

  it('stops at about 50% and 300%', () => {
    expect(percent(MIN_ZOOM_LEVEL)).toBe(48);
    expect(percent(MAX_ZOOM_LEVEL)).toBe(299);
    expect(nextZoomLevel(MAX_ZOOM_LEVEL, 'in')).toBe(MAX_ZOOM_LEVEL);
    expect(nextZoomLevel(MAX_ZOOM_LEVEL - 0.2, 'in')).toBe(MAX_ZOOM_LEVEL);
    expect(nextZoomLevel(MIN_ZOOM_LEVEL, 'out')).toBe(MIN_ZOOM_LEVEL);
    expect(nextZoomLevel(MIN_ZOOM_LEVEL + 0.2, 'out')).toBe(MIN_ZOOM_LEVEL);
  });

  it('never moves the wrong way from beyond a limit', () => {
    expect(nextZoomLevel(8, 'in')).toBe(8);
    expect(nextZoomLevel(8, 'out')).toBe(7.5);
    expect(nextZoomLevel(-7, 'out')).toBe(-7);
    expect(nextZoomLevel(-7, 'in')).toBe(-6.5);
  });
});
