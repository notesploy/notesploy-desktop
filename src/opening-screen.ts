import type { WebPreferences } from 'electron';
import { LOGO, MESSAGE_STYLES, TITLE_BAR_HEIGHT } from './offline-page';
import { OPENING_AFTER_MS } from './load-recovery';

// What a window shows while its first page is still on its way. It is a view of its own over the
// page, like the find bar: loaded into the window itself, it would end the request everybody is
// waiting for. Electron-free; main.ts passes the class in.

/** Counted from the start of the load, not from when this screen came up. */
export const TAKING_LONG_MS = 8_000;

const STYLES = `
  ${MESSAGE_STYLES}
  /* There is nothing here to click, so the window can be moved by all of it. */
  body { app-region: drag; }
  h1 { display: flex; align-items: center; justify-content: center; gap: 10px; }
  .spinner { color: var(--accent); }
  /* No script runs here. The line keeps its place, so nothing jumps when it appears. */
  p { min-height: 45px; visibility: hidden; animation: appear 0s ${TAKING_LONG_MS - OPENING_AFTER_MS}ms forwards; }
  @keyframes appear { to { visibility: visible; } }
`;

export function renderOpeningScreen(dark: boolean): string {
  return `<!DOCTYPE html>
<html lang="en"${dark ? ' class="dark"' : ''}>
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <meta name="referrer" content="no-referrer">
  <title>Opening Notesploy</title>
  <style>${STYLES}</style>
</head>
<body>
  <main role="status">
    ${LOGO}
    <h1><span class="spinner" aria-hidden="true"></span>Opening Notesploy…</h1>
    <p>This is taking longer than usual. We’re still trying.</p>
  </main>
</body>
</html>`;
}

export function openingScreenUrl(dark: boolean): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(renderOpeningScreen(dark))}`;
}

export interface OpeningScreenView {
  readonly webContents: {
    loadURL(url: string): Promise<void>;
    isDestroyed(): boolean;
    close(): void;
  };
  setBackgroundColor(color: string): void;
  setBounds(bounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  }): void;
}

export interface OpeningScreenDeps<V extends OpeningScreenView> {
  window: {
    readonly contentView: {
      addChildView(view: NoInfer<V>): void;
      removeChildView(view: NoInfer<V>): void;
    };
    getContentSize(): number[];
    isDestroyed(): boolean;
    on(event: 'resize' | 'closed', listener: () => void): unknown;
  };
  WebContentsView: new (options: { webPreferences: WebPreferences }) => V;
  isDark(): boolean;
  /** The colour of the empty window around it. */
  backgroundColor(): string;
  /** For what the shell's own pages have in common, such as the zoom. */
  onCreated?(contents: V['webContents']): void;
}

export interface OpeningScreen {
  show(): void;
  hide(): void;
}

export function createOpeningScreen<V extends OpeningScreenView>(
  deps: OpeningScreenDeps<V>,
): OpeningScreen {
  const { window } = deps;
  let view: V | undefined;

  // Under the title strip, so it can never cover the buttons of the window.
  function place(): void {
    const [width, height] = window.getContentSize();
    view?.setBounds({
      x: 0,
      y: TITLE_BAR_HEIGHT,
      width,
      height: Math.max(0, height - TITLE_BAR_HEIGHT),
    });
  }

  function hide(): void {
    const old = view;
    view = undefined;
    if (!old) return;
    if (!window.isDestroyed()) window.contentView.removeChildView(old);
    // It is needed once, if at all. Electron does not close the webContents of a view by itself.
    if (!old.webContents.isDestroyed()) old.webContents.close();
  }

  window.on('resize', place);
  window.on('closed', hide);

  return {
    show() {
      if (view || window.isDestroyed()) return;
      const created = new deps.WebContentsView({
        webPreferences: {
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          nodeIntegrationInSubFrames: false,
          webSecurity: true,
          webviewTag: false,
          javascript: false,
          devTools: false,
          // The page below gets the keys as soon as it is there.
          focusOnNavigation: false,
        },
      });
      view = created;
      deps.onCreated?.(created.webContents);
      created.setBackgroundColor(deps.backgroundColor());
      place();
      window.contentView.addChildView(created);
      created.webContents.loadURL(openingScreenUrl(deps.isDark())).catch(() => {
        // The page came, or the window was closed, before this was needed.
      });
    },
    hide,
  };
}
