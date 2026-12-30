import { EventEmitter } from 'node:events';
import type { WebPreferences } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import {
  createOpeningScreen,
  openingScreenUrl,
  renderOpeningScreen,
} from './opening-screen';

class FakeView {
  static made: FakeView[] = [];
  webContents = {
    loadURL: vi.fn(async (_url: string) => {}),
    isDestroyed: vi.fn(() => false),
    close: vi.fn(),
  };
  setBackgroundColor = vi.fn();
  setBounds = vi.fn();
  constructor(public options: { webPreferences: WebPreferences }) {
    FakeView.made.push(this);
  }
}

class FakeWindow extends EventEmitter {
  size = [1280, 840];
  destroyed = false;
  views: FakeView[] = [];
  contentView = {
    addChildView: (view: FakeView) => void this.views.push(view),
    removeChildView: (view: FakeView) => {
      this.views = this.views.filter((one) => one !== view);
    },
  };
  getContentSize = () => this.size;
  isDestroyed = () => this.destroyed;
}

function setup(onCreated?: (contents: FakeView['webContents']) => void) {
  FakeView.made = [];
  const window = new FakeWindow();
  const screen = createOpeningScreen({
    window,
    WebContentsView: FakeView,
    isDark: () => true,
    backgroundColor: () => '#141019',
    onCreated,
  });
  return { window, screen };
}

describe('renderOpeningScreen', () => {
  it('says what is going on, and later that it takes long', () => {
    const html = renderOpeningScreen(false);
    expect(html).toContain('Opening Notesploy…');
    expect(html).toContain('This is taking longer than usual.');
    // Shown 1.5 s after the start of the load, so this comes after 8 s.
    expect(html).toContain('animation: appear 0s 6500ms forwards');
    expect(html).toContain('<svg class="logo"');
  });

  it('runs no script and loads nothing', () => {
    const html = renderOpeningScreen(true);
    expect(html).toContain('class="dark"');
    expect(html).not.toMatch(/<(link|img|iframe|script)/i);
    expect(html).toContain("default-src 'none'");
  });
});

describe('createOpeningScreen', () => {
  it('lies over the page and leaves the title strip free', () => {
    const { window, screen } = setup();
    screen.show();
    screen.show();
    expect(window.views).toHaveLength(1);
    const [view] = window.views;
    expect(view.setBounds).toHaveBeenLastCalledWith({
      x: 0,
      y: 40,
      width: 1280,
      height: 800,
    });
    expect(view.webContents.loadURL).toHaveBeenCalledWith(
      openingScreenUrl(true),
    );
    window.size = [900, 600];
    window.emit('resize');
    expect(view.setBounds).toHaveBeenLastCalledWith({
      x: 0,
      y: 40,
      width: 900,
      height: 560,
    });
  });

  it('has no rights and does not take the keys from the page', () => {
    const onCreated = vi.fn();
    const { screen } = setup(onCreated);
    screen.show();
    expect(FakeView.made[0].options.webPreferences).toMatchObject({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
      focusOnNavigation: false,
    });
    // Before anything is loaded, so that the zoom is right from the start.
    const [{ webContents }] = FakeView.made;
    expect(onCreated).toHaveBeenCalledExactlyOnceWith(webContents);
  });

  it('goes away completely, and can come back after a crash', () => {
    const { window, screen } = setup();
    screen.hide();
    screen.show();
    const [view] = window.views;
    screen.hide();
    screen.hide();
    expect(window.views).toHaveLength(0);
    expect(view.webContents.close).toHaveBeenCalledTimes(1);
    screen.show();
    expect(window.views).toHaveLength(1);
  });

  it('is closed with its window', () => {
    const { window, screen } = setup();
    screen.show();
    const [view] = FakeView.made;
    window.destroyed = true;
    window.emit('closed');
    expect(view.webContents.close).toHaveBeenCalledTimes(1);
    screen.show();
    expect(FakeView.made).toHaveLength(1);
  });
});
