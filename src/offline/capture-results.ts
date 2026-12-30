import type { Outbox } from './outbox';

// What became of a capture while its window is still open. Every capture goes through the outbox;
// this watches it there, so the window can say "saved" only once that is true, and can give the
// text back when the server does not take it.

export type CaptureResult =
  /** The server has it, as this note. */
  | { state: 'saved'; threadId?: string }
  /** It is safe on this computer and is sent later. */
  | { state: 'waiting' }
  /** It is not saved, and will not be. */
  | { state: 'refused'; reason: string };

/** What quick capture can show: the shell's own form, the sign-in page, or the share page. */
export type CaptureAccess = 'form' | 'sign-in' | 'page';

/** Longer than that, nobody should have to look at "Saving…". */
export const RESULT_WITHIN_MS = 10_000;

interface Followed {
  /** Whether the window still holds the text. */
  isOpen(): boolean;
  resolve(result: CaptureResult): void;
  timer: ReturnType<typeof setTimeout>;
  isStored: boolean;
  isRefused: boolean;
  threadId?: string;
}

export interface CaptureResultsOptions {
  outbox: Pick<Outbox, 'get' | 'remove'>;
  /** A capture is counted with the others again, or is gone. */
  onChange(): void;
}

export function createCaptureResults({
  outbox,
  onChange,
}: CaptureResultsOptions) {
  const followed = new Map<string, Followed>();

  function finish(id: string, result: CaptureResult): void {
    const capture = followed.get(id);
    if (!capture) return;
    clearTimeout(capture.timer);
    followed.delete(id);
    capture.resolve(result);
    onChange();
  }

  async function refuse(
    id: string,
    capture: Followed,
    reason: string,
  ): Promise<void> {
    capture.isRefused = true;
    // The form still has the text, and says why. Kept here too, it would come up a second time.
    if (capture.isOpen()) await outbox.remove(id).catch(() => {});
    finish(id, { state: 'refused', reason });
  }

  function giveUp(id: string): void {
    if (!followed.get(id)?.isRefused) finish(id, { state: 'waiting' });
  }

  return {
    /** Call before the capture is put into the outbox, so that it is never counted there. */
    follow(id: string, isOpen: () => boolean): Promise<CaptureResult> {
      return new Promise((resolve) => {
        followed.set(id, {
          isOpen,
          resolve,
          timer: setTimeout(() => giveUp(id), RESULT_WITHIN_MS),
          isStored: false,
          isRefused: false,
        });
      });
    },

    /** It could not be stored. */
    drop(id: string): void {
      clearTimeout(followed.get(id)?.timer);
      followed.delete(id);
    },

    /** The window tells what becomes of these, so nothing else has to. */
    isFollowed: (id: string): boolean => followed.has(id),
    ids: (): string[] => [...followed.keys()],

    /** The server has saved it as this note. Call before it leaves the outbox. */
    saved(id: string, threadId: string): void {
      const capture = followed.get(id);
      if (capture) capture.threadId = threadId;
    },

    /** Something in the outbox has changed. */
    changed(): void {
      for (const [id, capture] of followed) {
        if (capture.isRefused) continue;
        const item = outbox.get(id);
        if (item) capture.isStored = true;
        if (!item) {
          const { isStored, threadId } = capture;
          if (isStored) finish(id, { state: 'saved', threadId });
        } else if (item.state !== 'waiting') {
          void refuse(id, capture, item.reason ?? '');
        } else if (item.notBefore !== undefined) {
          // The server has trouble with it. The next try is minutes away.
          giveUp(id);
        }
      }
    },

    /** A pass that was to send these is over. What is still there waits for a later one. */
    passEnded(ids: readonly string[]): void {
      for (const id of ids) giveUp(id);
    },
  };
}

export type CaptureResults = ReturnType<typeof createCaptureResults>;
