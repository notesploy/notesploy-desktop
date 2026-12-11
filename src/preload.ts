import { contextBridge, ipcRenderer } from 'electron';
import type { SourceFetchResult, SourceKind } from './fetch-source';

contextBridge.exposeInMainWorld('notesployDesktop', {
  isDesktop: true,
  platform: process.platform,
  // Fetches a blocked public page or PDF from this machine. The main process checks the
  // sender, the allowlist and private addresses again; the arguments are checked here first.
  fetchPublicSource: (
    url: string,
    kind: SourceKind,
  ): Promise<SourceFetchResult> => {
    if (typeof url !== 'string' || (kind !== 'page' && kind !== 'pdf')) {
      return Promise.resolve({ ok: false, error: 'NOT_ALLOWED' });
    }
    return ipcRenderer.invoke('notesploy:fetch-source', url, kind);
  },
});

// Report the page's light/dark theme to the main process so the window's caption
// buttons match. ipcRenderer stays inside the preload and is never exposed to the page.
window.addEventListener('DOMContentLoaded', () => {
  const root = document.documentElement;
  let last: string | undefined;
  const report = () => {
    const theme = root.classList.contains('dark') ? 'dark' : 'light';
    if (theme === last) return;
    last = theme;
    ipcRenderer.send('notesploy:theme', theme);
  };
  report();
  new MutationObserver(report).observe(root, {
    attributes: true,
    attributeFilter: ['class'],
  });
});
