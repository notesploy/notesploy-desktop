import { describe, expect, it, vi } from 'vitest';
import {
  createZoom,
  MAX_SHELL_ZOOM_LEVEL,
  MAX_ZOOM_LEVEL,
  MIN_ZOOM_LEVEL,
  nextZoomLevel,
  parseZoomStep,
  ZOOM_SHOWN_CHANNEL,
  zoomPercent,
  type ZoomContents,
} from './zoom';

describe('nextZoomLevel', () => {
  it('moves half a level at a time', () => {
    expect(nextZoomLevel(0, 'in')).toBe(0.5);
    expect(nextZoomLevel(0.5, 'in')).toBe(1);
    expect(nextZoomLevel(0, 'out')).toBe(-0.5);
    expect(nextZoomLevel(0.5, 'out')).toBe(0);
  });

  it('stops at about 50% and 300%', () => {
    expect(zoomPercent(MIN_ZOOM_LEVEL)).toBe(48);
    expect(zoomPercent(MAX_ZOOM_LEVEL)).toBe(299);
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

  it('stops at 100% when a step would cross it', () => {
    expect(nextZoomLevel(0.3, 'out')).toBe(0);
    expect(nextZoomLevel(-0.2, 'in')).toBe(0);
    expect(nextZoomLevel(0.3, 'in')).toBe(0.8);
  });
});

describe('zoomPercent', () => {
  it('gives the number people know from a browser', () => {
    expect([0, 0.5, -0.5, 1].map(zoomPercent)).toEqual([100, 110, 91, 120]);
    expect(zoomPercent(MAX_SHELL_ZOOM_LEVEL)).toBe(200);
  });
});

describe('parseZoomStep', () => {
  it('accepts the three buttons and nothing else', () => {
    expect(['in', 'out', 'reset'].map(parseZoomStep)).toEqual([
      'in',
      'out',
      'reset',
    ]);
    for (const value of [undefined, null, 1, '', 'IN', { step: 'in' }]) {
      expect(parseZoomStep(value)).toBeUndefined();
    }
  });
});

describe('createZoom', () => {
  const APP = 'https://app.notesploy.com/library';
  const SHELL = 'data:text/html,offline';

  function setup(stored?: string) {
    const file = { text: stored };
    const zoom = createZoom({
      read: () => {
        if (file.text === undefined) throw new Error('ENOENT');
        return file.text;
      },
      write: (text) => (file.text = text),
    });
    // As Chromium does it: a level for each address, or one of its own for an isolated page.
    const levels = new Map<string, number>();
    const open = (url: string) => {
      let own: number | undefined;
      let address = url;
      const page = {
        getURL: () => address,
        getZoomLevel: () => own ?? levels.get(address) ?? 0,
        setZoomLevel: vi.fn((level: number) => {
          if (own === undefined) levels.set(address, level);
          else own = level;
        }),
        setZoomMode: vi.fn((mode: 'default' | 'isolated') => {
          own = mode === 'isolated' ? (own ?? 0) : undefined;
        }),
        send: vi.fn(),
        show(to: string) {
          address = to;
          zoom.pageShown(page);
        },
      } satisfies ZoomContents & { show(to: string): void };
      zoom.pageShown(page);
      return page;
    };
    return { zoom, file, levels, open };
  }

  it('changes the level, stores it and says what it is now', () => {
    const { zoom, file, open } = setup();
    const page = open(APP);
    zoom.step(page, 'in');
    expect(page.getZoomLevel()).toBe(0.5);
    expect(file.text).toBe('0.5');
    expect(page.send).toHaveBeenLastCalledWith(ZOOM_SHOWN_CHANNEL, {
      percent: 110,
      lower: false,
    });
    zoom.step(page, 'out');
    zoom.step(page, 'out', true);
    expect(page.send).toHaveBeenLastCalledWith(ZOOM_SHOWN_CHANNEL, {
      percent: 91,
      lower: true,
    });
    zoom.step(page, 'reset');
    expect(page.getZoomLevel()).toBe(0);
    expect(file.text).toBe('0');
  });

  it('tells others how large to be', () => {
    const { zoom, open } = setup();
    expect(zoom.factor()).toBe(1);
    zoom.step(open(APP), 'in');
    expect(zoom.factor()).toBeCloseTo(1.095, 3);
  });

  it('says the level at a limit, too, where nothing moves any more', () => {
    const { zoom, open } = setup();
    const page = open(APP);
    page.setZoomLevel(MAX_ZOOM_LEVEL);
    zoom.step(page, 'in');
    expect(page.send).toHaveBeenLastCalledWith(ZOOM_SHOWN_CHANNEL, {
      percent: 299,
      lower: false,
    });
  });

  it('opens the shell’s own pages at the level the person reads at', () => {
    const { file, open } = setup('2.5');
    const page = open(SHELL);
    expect(page.getZoomLevel()).toBe(2.5);
    expect(file.text).toBe('2.5');
  });

  it('but at no more than 200%', () => {
    const { file, open } = setup('5');
    expect(open(SHELL).getZoomLevel()).toBe(MAX_SHELL_ZOOM_LEVEL);
    expect(file.text).toBe('5');
  });

  it('never lets Chromium store a level under the text of such a page', () => {
    const { zoom, levels, open } = setup('1');
    const page = open(SHELL);
    zoom.step(page, 'in');
    expect(page.getZoomLevel()).toBe(1.5);
    expect([...levels.keys()]).toEqual([]);
  });

  it('keeps the level of the app apart from what is done on such a page', () => {
    const { zoom, file, open } = setup();
    const page = open(APP);
    zoom.step(page, 'in');
    page.show(SHELL);
    zoom.step(page, 'in');
    zoom.step(page, 'in');
    page.show(APP);
    expect(page.getZoomLevel()).toBe(0.5);
    expect(file.text).toBe('0.5');
  });

  it.each(['', 'NaN', 'wide', '1e9', '-40'])(
    'reads at 100% when %j is stored',
    (stored) => {
      expect(setup(stored).open(SHELL).getZoomLevel()).toBe(0);
    },
  );
});
