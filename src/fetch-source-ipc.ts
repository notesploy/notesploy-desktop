import type { SourceFetchResult, SourceKind } from './fetch-source';
import { isAllowedOrigin } from './security';

// Electron-free core of the `notesploy:fetch-source` IPC handler: sender check, argument
// validation and the concurrency / rate cap. main.ts wires it to ipcMain.

export const SOURCE_MAX_CONCURRENT = 2;
export const SOURCE_MAX_PER_MINUTE = 10;
const WINDOW_MS = 60_000;

export interface FetchSourceEventLike {
  senderFrame: { url: string; parent: unknown } | null;
}

export interface FetchSourceHandlerOptions {
  appOrigin: string;
  run(url: string, kind: SourceKind): Promise<SourceFetchResult>;
  now?: () => number;
  maxConcurrent?: number;
  maxPerMinute?: number;
}

export function createFetchSourceHandler(options: FetchSourceHandlerOptions) {
  const now = options.now ?? Date.now;
  const maxConcurrent = options.maxConcurrent ?? SOURCE_MAX_CONCURRENT;
  const maxPerMinute = options.maxPerMinute ?? SOURCE_MAX_PER_MINUTE;
  let inFlight = 0;
  let starts: number[] = [];

  return async (
    event: FetchSourceEventLike,
    url: unknown,
    kind: unknown,
  ): Promise<SourceFetchResult> => {
    const notAllowed: SourceFetchResult = { ok: false, error: 'NOT_ALLOWED' };
    // Top-level frame only. `parent === null` rather than comparing to `sender.mainFrame`, so the
    // check does not depend on Electron handing out the same WebFrameMain wrapper object.
    if (
      !event.senderFrame ||
      event.senderFrame.parent !== null ||
      !isAllowedOrigin(event.senderFrame.url, options.appOrigin)
    ) {
      return notAllowed;
    }
    if (typeof url !== 'string' || (kind !== 'page' && kind !== 'pdf')) {
      return notAllowed;
    }

    const current = now();
    starts = starts.filter((started) => current - started < WINDOW_MS);
    if (inFlight >= maxConcurrent || starts.length >= maxPerMinute) {
      return { ok: false, error: 'BUSY' };
    }
    inFlight += 1;
    starts.push(current);
    try {
      return await options.run(url, kind);
    } finally {
      inFlight -= 1;
    }
  };
}
