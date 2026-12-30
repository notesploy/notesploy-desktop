import path from 'node:path';
import type { Session } from 'electron';
import { isAllowedOrigin } from './security';

// Electron-free core of the download policy. main.ts wires it to session.defaultSession, the
// Notification class and shell.showItemInFolder.

export interface DownloadNotification {
  title: string;
  body: string;
  onClick?(): void;
}

export interface DownloadHandlerOptions {
  session: Pick<Session, 'on'>;
  appOrigin: string;
  downloadsPath: string;
  showNotification(notification: DownloadNotification): void;
  showItemInFolder(fullPath: string): void;
}

/**
 * A download may start from a link on the app origin, or from a blob: or data: URL that the app
 * page itself created. Anything else (a foreign page, a foreign link, a file: URL) is refused.
 * pageUrl is null for downloads started by the main process, which have no page.
 */
export function isAllowedDownload(
  itemUrl: string,
  pageUrl: string | null,
  appOrigin: string,
): boolean {
  if (pageUrl !== null && !isAllowedOrigin(pageUrl, appOrigin)) return false;
  if (itemUrl.startsWith('blob:')) {
    // A blob URL carries the origin of the page that created it.
    return pageUrl !== null && isAllowedOrigin(itemUrl.slice(5), appOrigin);
  }
  if (itemUrl.startsWith('data:')) return pageUrl !== null;
  return isAllowedOrigin(itemUrl, appOrigin);
}

/**
 * Save As for every accepted download: the save dialog opens at the Downloads folder with the
 * suggested name. When the download ends, the user gets a notification. Clicking a completed
 * download's notification shows the file in its folder. Cancelled downloads stay quiet.
 */
export function attachDownloadHandler(options: DownloadHandlerOptions): void {
  options.session.on('will-download', (event, item, webContents) => {
    const pageUrl = webContents ? webContents.getURL() : null;
    if (!isAllowedDownload(item.getURL(), pageUrl, options.appOrigin)) {
      event.preventDefault();
      item.cancel();
      return;
    }

    const suggested = path.basename(item.getFilename()) || 'download';
    item.setSaveDialogOptions({
      defaultPath: path.join(options.downloadsPath, suggested),
    });

    item.once('done', (_doneEvent, state) => {
      if (state === 'completed') {
        const savePath = item.getSavePath();
        options.showNotification({
          title: 'Download complete',
          body: path.basename(savePath) || suggested,
          onClick: () => options.showItemInFolder(savePath),
        });
      } else if (state === 'interrupted') {
        options.showNotification({
          title: 'Download didn’t finish',
          body: `${suggested}. Check your connection, then download it again.`,
        });
      }
    });
  });
}
