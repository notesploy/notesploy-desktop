import { contextBridge, ipcRenderer } from 'electron';
import { version } from '../package.json';
import type { SourceFetchResult, SourceKind } from './fetch-source';
import type {
  BrowserSignInProvider,
  BrowserSignInStartResult,
} from './browser-sign-in';
import {
  SIGN_IN_PROGRESS_CHANNEL,
  type SignInProgress,
} from './browser-sign-in-ipc';
import {
  CAPTURE_CHANNEL,
  CAPTURE_FINISH_CHANNEL,
  CAPTURE_SHOW_CHANNEL,
  CAPTURE_TYPED_CHANNEL,
  connectCaptureForm,
  type CaptureReply,
  type CaptureShow,
} from './capture-page';
import { LEAVE_AGAIN_CHANNEL, rememberLeaving } from './leave-again';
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
  SIGN_OUT_CHANNEL,
  STORED_NOTE_CHANNEL,
  type SavedNote,
} from './page-bridge';
import { createSettingsBridge } from './settings-bridge';
import { createStatusPill } from './status-pill';
import { ZOOM_CHANNEL, ZOOM_SHOWN_CHANNEL, type ZoomShown } from './zoom';
import { createZoomBubble } from './zoom-bubble';

contextBridge.exposeInMainWorld('notesployDesktop', {
  isDesktop: true,
  platform: process.platform,
  version,
  // What the Settings page shows and changes of this app. The main process checks the sender and
  // every value again.
  settings: createSettingsBridge(ipcRenderer),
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
  // Calls back once the browser has done its part of a sign-in. The app loads its next page when
  // the rest is done. Returns a function that stops the calls.
  onSignInProgress: (
    listener: (state: SignInProgress) => void,
  ): (() => void) => {
    if (typeof listener !== 'function') return () => {};
    const report = () => listener('signing-in');
    ipcRenderer.on(SIGN_IN_PROGRESS_CHANNEL, report);
    return () => {
      ipcRenderer.removeListener(SIGN_IN_PROGRESS_CHANNEL, report);
    };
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
      notify: (title: string, body: string, path?: string): void =>
        ipcRenderer.send(NOTIFICATION_CHANNEL, { title, body, path }),
      signOut: (): Promise<string | undefined> =>
        ipcRenderer.invoke(SIGN_OUT_CHANNEL),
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

const bubble = createZoomBubble((step) => ipcRenderer.send(ZOOM_CHANNEL, step));
ipcRenderer.on(ZOOM_SHOWN_CHANNEL, (_event, shown: ZoomShown) =>
  bubble.show(shown),
);

const leaveAgain = rememberLeaving(
  window.navigation,
  window.location,
  Date.now,
);
ipcRenderer.on(LEAVE_AGAIN_CHANNEL, () => leaveAgain());

// Report the page's light/dark theme to the main process so the window's caption
// buttons match. ipcRenderer stays inside the preload and is never exposed to the page.
window.addEventListener('DOMContentLoaded', () => {
  connectCaptureForm({
    save: (value): Promise<CaptureReply> =>
      ipcRenderer.invoke(CAPTURE_CHANNEL, value),
    typed: (hasOwnText) => ipcRenderer.send(CAPTURE_TYPED_CHANNEL, hasOwnText),
    finish: (action) => ipcRenderer.send(CAPTURE_FINISH_CHANNEL, action),
    onShow: (listener) =>
      ipcRenderer.on(CAPTURE_SHOW_CHANNEL, (_event, show: CaptureShow) =>
        listener(show),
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
