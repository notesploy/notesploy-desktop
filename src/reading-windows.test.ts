import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRefreshOthers,
  isSamePage,
  MAX_READING_WINDOWS,
  placeBeside,
  REFRESH_OTHERS_MS,
} from './reading-windows';
import type { Rect } from './window-state';

const SCREEN: Rect = { x: 0, y: 0, width: 1920, height: 1040 };
const rect = (x: number, y: number, width = 1280, height = 800): Rect => ({
  x,
  y,
  width,
  height,
});

describe('placeBeside', () => {
  it('is as large as the window it came from, and a little to the side', () => {
    expect(placeBeside(rect(100, 80), [], SCREEN)).toEqual(rect(132, 112));
  });

  it('leaves every window in sight, up to the limit', () => {
    for (const opener of [
      rect(100, 80),
      rect(640, 240),
      rect(0, 0),
      rect(0, 0, 1920, 1040),
      rect(-8, -8, 1936, 1056),
    ]) {
      const taken: Rect[] = [];
      for (let count = 0; count < MAX_READING_WINDOWS; count++) {
        const place = placeBeside(opener, taken, SCREEN);
        expect(place.x).toBeGreaterThanOrEqual(0);
        expect(place.y).toBeGreaterThanOrEqual(0);
        expect(place.x + place.width).toBeLessThanOrEqual(1920);
        expect(place.y + place.height).toBeLessThanOrEqual(1040);
        // On a small screen there is only room for a few.
        if (count < 2) {
          for (const other of [opener, ...taken]) {
            expect([place.x, place.y]).not.toEqual([other.x, other.y]);
          }
        }
        taken.push(place);
      }
    }
  });

  it('stays on the screen of the window it came from', () => {
    const left: Rect = { x: -1600, y: 100, width: 1600, height: 860 };
    const place = placeBeside(rect(-1500, 120), [], left);
    expect(place).toEqual(rect(-1468, 152, 1280, 796));
  });
});

describe('isSamePage', () => {
  it('does not look at the place on the page', () => {
    const note = 'https://app.notesploy.com/threads/1';
    expect(isSamePage(note, `${note}#part-2`)).toBe(true);
    expect(isSamePage(note, `${note}?passage=2`)).toBe(false);
    expect(isSamePage(note, 'https://app.notesploy.com/threads/2')).toBe(false);
  });
});

describe('createRefreshOthers', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup(count = 3) {
    const [main, second, third] = ['main', 'second', 'third'].map((name) => ({
      name,
    }));
    const open = [main, second, third].slice(0, count);
    const state = { focused: main };
    const refresh = vi.fn();
    const others = createRefreshOthers<{ name: string }>({
      windows: () => open,
      isFocused: (window) => window === state.focused,
      refresh,
      now: () => Date.now(),
      setTimeout,
      clearTimeout: (timer) => clearTimeout(timer as NodeJS.Timeout),
    });
    const refreshed = () => {
      const names = refresh.mock.calls.map(([window]) => window.name);
      refresh.mockClear();
      return names;
    };
    return { main, second, third, open, state, others, refreshed };
  }

  it('refreshes the other windows once, after the typing pauses', () => {
    const { main, others, refreshed } = setup();
    for (let saves = 0; saves < 5; saves++) {
      others.changed(main);
      vi.advanceTimersByTime(REFRESH_OTHERS_MS - 100);
    }
    expect(refreshed()).toEqual([]);
    vi.advanceTimersByTime(100);
    expect(refreshed()).toEqual(['second', 'third']);
    vi.advanceTimersByTime(60_000);
    expect(refreshed()).toEqual([]);
  });

  it('does not let the user wait who turns to one of them', () => {
    const { main, second, others, refreshed } = setup();
    others.focused(second);
    expect(refreshed()).toEqual([]);
    others.changed(main);
    others.focused(second);
    expect(refreshed()).toEqual(['second']);
    vi.advanceTimersByTime(REFRESH_OTHERS_MS);
    expect(refreshed()).toEqual(['third']);
  });

  it('does nothing while there is only one window', () => {
    const { main, others, refreshed } = setup(1);
    others.changed(main);
    others.changed();
    vi.advanceTimersByTime(REFRESH_OTHERS_MS);
    expect(refreshed()).toEqual([]);
  });

  it('refreshes all when it is not known which window it was', () => {
    const { others, refreshed } = setup();
    others.changed();
    vi.advanceTimersByTime(REFRESH_OTHERS_MS);
    expect(refreshed()).toEqual(['main', 'second', 'third']);
  });

  it('is not kept busy by what a page does when it is refreshed', () => {
    const { main, second, others, refreshed } = setup(2);
    others.changed(main);
    vi.advanceTimersByTime(REFRESH_OTHERS_MS);
    expect(refreshed()).toEqual(['second']);
    others.changed(second);
    vi.advanceTimersByTime(REFRESH_OTHERS_MS);
    expect(refreshed()).toEqual([]);
    // But the user is never ignored.
    others.changed(main);
    vi.advanceTimersByTime(REFRESH_OTHERS_MS);
    expect(refreshed()).toEqual(['second']);
  });

  it('forgets a window that was closed meanwhile', () => {
    const { main, open, others, refreshed } = setup();
    others.changed(main);
    open.pop();
    vi.advanceTimersByTime(REFRESH_OTHERS_MS);
    expect(refreshed()).toEqual(['second']);
  });
});
