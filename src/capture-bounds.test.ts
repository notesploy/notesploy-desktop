import { describe, expect, it } from 'vitest';
import {
  captureBounds,
  contentKind,
  isOn,
  isResized,
  parseSize,
} from './capture-bounds';

const screen = { x: 0, y: 0, width: 1920, height: 1040 };
const second = { x: 1920, y: -200, width: 2560, height: 1400 };

describe('captureBounds', () => {
  it('opens in the upper middle of the screen in use', () => {
    expect(captureBounds({ workArea: screen, kind: 'short', zoom: 1 })).toEqual(
      { x: 700, y: 208, width: 520, height: 320 },
    );
    expect(captureBounds({ workArea: second, kind: 'long', zoom: 1 })).toEqual({
      x: 2940,
      y: 80,
      width: 520,
      height: 560,
    });
  });

  it('is larger for somebody who reads larger', () => {
    const bounds = captureBounds({ workArea: screen, kind: 'short', zoom: 2 });
    expect(bounds).toMatchObject({ width: 1040, height: 640 });
  });

  it('keeps the size the user has given the form, but not for a web page', () => {
    const chosen = { width: 700, height: 300 };
    const size = (kind: 'short' | 'long' | 'page') =>
      captureBounds({ workArea: screen, kind, chosen, zoom: 1 });
    expect(size('short')).toMatchObject(chosen);
    expect(size('long')).toMatchObject(chosen);
    expect(size('page')).toMatchObject({ width: 560, height: 720 });
  });

  it('always fits on the screen', () => {
    const small = { x: 100, y: 50, width: 800, height: 500 };
    expect(captureBounds({ workArea: small, kind: 'page', zoom: 2 })).toEqual(
      small,
    );
    const low = captureBounds({ workArea: small, kind: 'short', zoom: 1.4 });
    expect(low.y + low.height).toBeLessThanOrEqual(550);
  });
});

describe('contentKind', () => {
  it('gives a longer text more room', () => {
    expect(contentKind('')).toBe('short');
    expect(contentKind('https://example.com/a')).toBe('short');
    expect(contentKind('word '.repeat(80))).toBe('long');
    expect(contentKind('a\nb\nc\nd\ne\nf\ng')).toBe('long');
  });
});

describe('isOn', () => {
  it('goes by the middle of the window', () => {
    const window = { x: 1700, y: 100, width: 500, height: 300 };
    expect(isOn(screen, window)).toBe(false);
    expect(isOn(second, window)).toBe(true);
  });
});

describe('isResized', () => {
  it('does not mistake rounding on another screen for a choice', () => {
    const size = { width: 520, height: 320 };
    expect(isResized(size, { width: 521, height: 318 })).toBe(false);
    expect(isResized(size, { width: 520, height: 400 })).toBe(true);
  });
});

describe('parseSize', () => {
  it('reads what was stored, and nothing else', () => {
    const size = { width: 600, height: 400 };
    expect(parseSize(JSON.stringify(size))).toEqual(size);
    for (const raw of [
      undefined,
      '',
      'null',
      '[]',
      '{"width":600}',
      '{"width":"600","height":400}',
      '{"width":-1,"height":400}',
    ]) {
      expect(parseSize(raw)).toBeUndefined();
    }
  });
});
