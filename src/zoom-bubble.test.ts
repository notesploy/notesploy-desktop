import { describe, expect, it } from 'vitest';
import { bubblePlace } from './zoom-bubble';

describe('bubblePlace', () => {
  it('stays below the title strip, and below the find bar while that is open', () => {
    const usual = bubblePlace({ percent: 100, lower: false });
    const lower = bubblePlace({ percent: 100, lower: true });
    expect(usual.top).toBeGreaterThan(40);
    expect(lower.top).toBeGreaterThanOrEqual(100);
  });

  it('is as large on screen at every zoom', () => {
    for (const percent of [48, 100, 110, 299]) {
      const { zoom } = bubblePlace({ percent, lower: false });
      expect(zoom * percent).toBeCloseTo(100);
    }
  });
});
