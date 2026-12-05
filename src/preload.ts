import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('notesployDesktop', {
  isDesktop: true,
  platform: process.platform,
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
