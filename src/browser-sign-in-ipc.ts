import { isAllowedOrigin } from './security';
import type {
  BrowserSignInProvider,
  BrowserSignInStartResult,
} from './browser-sign-in';

// Electron-free core of the browser sign-in IPC handlers: sender check and argument validation.
// main.ts wires it to ipcMain.

export const START_BROWSER_SIGN_IN_CHANNEL = 'notesploy:start-browser-sign-in';
export const CANCEL_BROWSER_SIGN_IN_CHANNEL =
  'notesploy:cancel-browser-sign-in';

// To the pages: the browser has done its part.
export const SIGN_IN_PROGRESS_CHANNEL = 'notesploy:sign-in-progress';
export type SignInProgress = 'signing-in';

export interface BrowserSignInEventLike {
  senderFrame: { url: string; parent: unknown } | null;
}

export interface BrowserSignInIpcOptions {
  appOrigin: string;
  start(provider: BrowserSignInProvider): Promise<BrowserSignInStartResult>;
  cancel(): void;
}

/** True only for the top-level frame of the Notesploy origin. */
function isTrustedSender(
  event: BrowserSignInEventLike,
  appOrigin: string,
): boolean {
  // `parent === null` rather than comparing to `sender.mainFrame`, as in fetch-source-ipc.ts.
  return (
    event.senderFrame !== null &&
    event.senderFrame.parent === null &&
    isAllowedOrigin(event.senderFrame.url, appOrigin)
  );
}

export function createBrowserSignInIpc(options: BrowserSignInIpcOptions) {
  return {
    async start(
      event: BrowserSignInEventLike,
      provider: unknown,
    ): Promise<BrowserSignInStartResult> {
      if (!isTrustedSender(event, options.appOrigin)) {
        return { ok: false, error: 'NOT_ALLOWED' };
      }
      if (provider !== 'google' && provider !== 'apple') {
        return { ok: false, error: 'NOT_ALLOWED' };
      }
      return options.start(provider);
    },

    cancel(event: BrowserSignInEventLike): void {
      if (!isTrustedSender(event, options.appOrigin)) return;
      options.cancel();
    },
  };
}
