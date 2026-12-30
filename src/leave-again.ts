// A page with unsaved text refuses to be left while the text is being saved (unsaved-guard.ts).
// When it went away by itself, as after a click on a link, only the page knows where to. So the
// preload keeps that in mind for a moment, and does it again when the main process says so.

export const LEAVE_AGAIN_CHANNEL = 'notesploy:leave-again';

const REMEMBERED_MS = 10_000;

/** The parts of the browser's NavigateEvent used here. */
export interface PageNavigateEvent {
  readonly navigationType: 'push' | 'replace' | 'reload' | 'traverse';
  readonly destination: {
    readonly url: string;
    readonly key: string;
    readonly sameDocument: boolean;
  };
  readonly formData: unknown;
  readonly downloadRequest: string | null;
}

export interface PageNavigation {
  addEventListener(
    type: 'navigate',
    listener: (event: PageNavigateEvent) => void,
  ): void;
  traverseTo(key: string): unknown;
}

export interface PageLocation {
  assign(url: string): void;
  replace(url: string): void;
  reload(): void;
}

/** Returns the function that repeats what the page did last. */
export function rememberLeaving(
  navigation: PageNavigation,
  location: PageLocation,
  now: () => number,
): () => void {
  let last: { event: PageNavigateEvent; at: number } | undefined;
  navigation.addEventListener('navigate', (event) => {
    if (event.downloadRequest !== null) return;
    // Another page inside the web app: the user has gone on. What a form sends is not repeated.
    const isOver = event.destination.sameDocument || event.formData !== null;
    last = isOver ? undefined : { event, at: now() };
  });
  return () => {
    if (!last || now() - last.at > REMEMBERED_MS) return;
    const { navigationType, destination } = last.event;
    last = undefined;
    if (navigationType === 'reload') location.reload();
    else if (navigationType === 'traverse') {
      navigation.traverseTo(destination.key);
    } else if (navigationType === 'replace') location.replace(destination.url);
    else location.assign(destination.url);
  };
}
