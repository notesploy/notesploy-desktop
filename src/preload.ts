import { contextBridge, ipcRenderer } from 'electron';
import type { SourceFetchResult, SourceKind } from './fetch-source';
import type {
  BrowserSignInProvider,
  BrowserSignInStartResult,
} from './browser-sign-in';
import {
  CAPTURE_CHANNEL,
  CAPTURE_NOTICE_CHANNEL,
  CAPTURE_TYPED_CHANNEL,
  connectCaptureForm,
  type CaptureReply,
} from './capture-page';
import type { OfflineStatus } from './offline/offline-mode';
import {
  connectOfflinePage,
  OFFLINE_RETRY_CHANNEL,
  type RetryAnswer,
} from './offline-page';
import type { OpenNote } from './offline/open-notes';
import {
  CONNECTION_LOST_CHANNEL,
  installPageBridge,
  KEEP_OPEN_NOTES_CHANNEL,
  NETWORK_CHANNEL,
  NOTE_SAVED_CHANNEL,
  NOTIFICATION_CHANNEL,
  OFFLINE_STATUS_CHANNEL,
  REFRESH_PAGE_CHANNEL,
  REVIEW_CHANGES_CHANNEL,
  SAVE_REFUSED_CHANNEL,
  STORED_NOTE_CHANNEL,
  type SavedNote,
} from './page-bridge';
import { createStatusPill } from './status-pill';

contextBridge.exposeInMainWorld('notesployDesktop', {
  isDesktop: true,
  platform: process.platform,
  // Fetches a blocked public page or PDF from this machine. The main process checks the
  // sender, public-URL rules and private addresses again; the arguments are checked here first.
  fetchPublicSource: (
    url: string,
    kind: SourceKind,
  ): Promise<SourceFetchResult> => {
    if (typeof url !== 'string' || (kind !== 'page' && kind !== 'pdf')) {
      return Promise.resolve({ ok: false, error: 'NOT_ALLOWED' });
    }
    return ipcRenderer.invoke('notesploy:fetch-source', url, kind);
  },
  // Opens Google or Apple sign-in in the system browser. The main process checks the sender too.
  startBrowserSignIn: (
    provider: BrowserSignInProvider,
  ): Promise<BrowserSignInStartResult> => {
    if (provider !== 'google' && provider !== 'apple') {
      return Promise.resolve({ ok: false, error: 'NOT_ALLOWED' });
    }
    return ipcRenderer.invoke('notesploy:start-browser-sign-in', provider);
  },
  // Abandons the sign-in in progress, if any.
  cancelBrowserSignIn: (): void => {
    ipcRenderer.send('notesploy:cancel-browser-sign-in');
  },
});

// The main process checks the sender of every message below.
contextBridge.executeInMainWorld({
  func: installPageBridge,
  args: [
    {
      requestFailed: (inDoubt: boolean): Promise<boolean> =>
        ipcRenderer.invoke(CONNECTION_LOST_CHANNEL, inDoubt),
      storedNote: (address: string): Promise<string | undefined> =>
        ipcRenderer.invoke(STORED_NOTE_CHANNEL, address),
      refresh: (): void => ipcRenderer.send(REFRESH_PAGE_CHANNEL),
      saveRefused: (): Promise<boolean> =>
        ipcRenderer.invoke(SAVE_REFUSED_CHANNEL),
      keepOpenNotes: (
        page: string,
        notes: OpenNote[],
      ): Promise<string | undefined> =>
        ipcRenderer.invoke(KEEP_OPEN_NOTES_CHANNEL, page, notes),
      noteSaved: (saved: SavedNote): void =>
        ipcRenderer.send(NOTE_SAVED_CHANNEL, saved),
      notify: (title: string, body: string): void =>
        ipcRenderer.send(NOTIFICATION_CHANNEL, { title, body }),
    },
  ],
});

// The page hears about the network before the main process does.
window.addEventListener('online', () =>
  ipcRenderer.send(NETWORK_CHANNEL, true),
);
window.addEventListener('offline', () =>
  ipcRenderer.send(NETWORK_CHANNEL, false),
);

const pill = createStatusPill(() => ipcRenderer.send(REVIEW_CHANGES_CHANNEL));
ipcRenderer.on(OFFLINE_STATUS_CHANNEL, (_event, status: OfflineStatus) =>
  pill.update(status),
);

// Report the page's light/dark theme to the main process so the window's caption
// buttons match. ipcRenderer stays inside the preload and is never exposed to the page.
window.addEventListener('DOMContentLoaded', () => {
  connectCaptureForm({
    save: (value): Promise<CaptureReply> =>
      ipcRenderer.invoke(CAPTURE_CHANNEL, value),
    typed: (hasOwnText) => ipcRenderer.send(CAPTURE_TYPED_CHANNEL, hasOwnText),
    onNotice: (show) =>
      ipcRenderer.on(CAPTURE_NOTICE_CHANNEL, (_event, message: string) =>
        show(message),
      ),
  });
  connectOfflinePage({
    retry: (): Promise<RetryAnswer | undefined> =>
      ipcRenderer.invoke(OFFLINE_RETRY_CHANNEL),
  });
  const root = document.documentElement;
  let last: string | undefined;
  const report = () => {
    const theme = root.classList.contains('dark') ? 'dark' : 'light';
    if (theme === last) return;
    last = theme;
    ipcRenderer.send('notesploy:theme', theme);
    pill.refresh();
  };
  report();
  new MutationObserver(report).observe(root, {
    attributes: true,
    attributeFilter: ['class'],
  });
});
