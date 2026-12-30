import type { OfflineMode } from './offline/offline-mode';
import type { NoteEdit, OutboxItem } from './offline/outbox';
import { messageFor, OFFLINE_MESSAGE } from './offline/responder';
import { NOTE_GONE } from './offline/sender';

// The two native dialogs of the offline copy: what is kept on this computer, and changes that
// need a decision. Electron-free; main.ts passes the message box in.

export interface MessageBox {
  message: string;
  detail?: string;
  buttons: string[];
  defaultId: number;
  cancelId: number;
}

export interface OfflineDialogDeps {
  offline: Pick<
    OfflineMode,
    | 'attention'
    | 'discard'
    | 'keepOther'
    | 'keepsCopy'
    | 'setKeepCopy'
    | 'status'
    | 'summary'
    | 'tryAgain'
    | 'updateNow'
    | 'useMine'
  >;
  /** Resolves to the index of the chosen button. */
  ask(box: MessageBox): Promise<number>;
  copyText(text: string): void;
  now(): number;
}

const EXCERPT_LENGTH = 280;
// How much of the common text is shown before the first difference.
const LEAD_LENGTH = 60;

const tidy = (text: string) => [...text.trim().replace(/\n{3,}/g, '\n\n')];

function cut(chars: string[], from: number): string {
  if (chars.length === 0) return '(empty)';
  const shown = chars.slice(from, from + EXCERPT_LENGTH).join('');
  const end = from + EXCERPT_LENGTH < chars.length ? '…' : '';
  return `${from > 0 ? '…' : ''}${shown}${end}`;
}

export const excerpt = (text: string): string => cut(tidy(text), 0);

/** Excerpts of two versions of a text, from shortly before the place where they part. */
export function excerptsOfBoth(
  one: string,
  other: string,
): [one: string, other: string] {
  const [a, b] = [tidy(one), tidy(other)];
  let same = 0;
  while (same < a.length && same < b.length && a[same] === b[same]) same++;
  let from = 0;
  if (same > EXCERPT_LENGTH / 2) {
    from = same - LEAD_LENGTH;
    // Start with a whole word, if there is one nearby.
    const space = a.slice(from, same).findIndex((char) => /\s/.test(char));
    if (space >= 0 && space < LEAD_LENGTH / 2) from += space + 1;
  }
  return [cut(a, from), cut(b, from)];
}

export function formatSize(bytes: number): string {
  const megabytes = bytes / (1024 * 1024);
  if (megabytes < 1) return 'less than 1 MB';
  return `${megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes)} MB`;
}

export function formatAge(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

function captureText(item: Extract<OutboxItem, { kind: 'capture' }>): string {
  return item.body.pastedText ?? item.body.sourceUrl ?? '';
}

export function createOfflineDialogs(deps: OfflineDialogDeps) {
  const { offline, ask } = deps;
  // One at a time: the menu, the tray and the page can all ask for them.
  let open = false;

  async function once(run: () => Promise<void>): Promise<void> {
    if (open) return;
    open = true;
    try {
      await run();
    } finally {
      open = false;
    }
  }

  async function tell(message: string, detail?: string): Promise<void> {
    await ask({ message, detail, buttons: ['OK'], defaultId: 0, cancelId: 0 });
  }

  /** The user's text goes to the clipboard first, in case that was the wrong button. */
  async function giveUp(item: NoteEdit): Promise<void> {
    deps.copyText(item.text);
    await offline.discard(item.id);
    await tell('Your version is on the clipboard.');
  }

  async function reviewConflict(item: NoteEdit): Promise<void> {
    let shown = item;
    for (;;) {
      const [mine, other] = excerptsOfBoth(shown.text, shown.otherText ?? '');
      const choice = await ask({
        message:
          shown === item
            ? (item.reason ?? 'This note was also changed somewhere else.')
            : 'The other version has changed again. Please have another look.',
        detail: [`Your version:\n${mine}`, `The other version:\n${other}`].join(
          '\n\n',
        ),
        buttons: ['Decide later', 'Use my version', 'Keep the other version'],
        defaultId: 0,
        cancelId: 0,
      });
      if (choice === 2) {
        if (await offline.keepOther(shown.id)) {
          deps.copyText(shown.text);
          return tell('Your version is on the clipboard.');
        }
        return tell(
          'The other version could not be checked now.',
          'Both versions are still kept. Try again when you’re online.',
        );
      }
      if (choice !== 1) return;
      if (await offline.useMine(shown.id)) {
        deps.copyText(shown.otherText ?? '');
        return tell('The other version is on the clipboard.');
      }
      const now = offline
        .attention()
        .find((candidate) => candidate.id === item.id);
      if (now?.kind !== 'note') return;
      if (now.otherText === shown.otherText) {
        return tell(
          'Your version could not be saved now.',
          'It is still kept on this computer. Try again when you’re online.',
        );
      }
      shown = now;
    }
  }

  async function reviewRefused(item: NoteEdit): Promise<void> {
    const again = item.reason === NOTE_GONE ? [] : ['Try again'];
    const buttons = ['Decide later', 'Copy my text and remove it here'];
    const choice = await ask({
      message: item.reason ?? 'This change was not saved.',
      detail: `Your version:\n${excerpt(item.text)}`,
      buttons: [...buttons, ...again],
      defaultId: 0,
      cancelId: 0,
    });
    if (choice === 1) await giveUp(item);
    if (choice === 2) await offline.tryAgain(item.id);
  }

  async function reviewCapture(
    item: Extract<OutboxItem, { kind: 'capture' }>,
  ): Promise<void> {
    const choice = await ask({
      message: item.reason ?? 'This was not saved.',
      detail: excerpt(captureText(item)),
      buttons: ['Decide later', 'Try again', 'Remove'],
      defaultId: 0,
      cancelId: 0,
    });
    if (choice === 1) await offline.tryAgain(item.id);
    if (choice === 2) {
      deps.copyText(captureText(item));
      await offline.discard(item.id);
    }
  }

  async function review(): Promise<void> {
    for (const item of offline.attention()) {
      if (item.kind === 'capture') await reviewCapture(item);
      else if (item.state === 'conflict') await reviewConflict(item);
      else await reviewRefused(item);
    }
  }

  function waitingLine(): string[] {
    const { waiting, attention } = offline.status();
    const lines: string[] = [];
    if (waiting > 0) {
      lines.push(
        waiting === 1
          ? '1 change is waiting to be sent. It is sent while Notesploy is running.'
          : `${waiting} changes are waiting to be sent. They are sent while Notesploy is running.`,
      );
    }
    if (attention > 0) {
      lines.push(
        `${attention} ${attention === 1 ? 'change needs' : 'changes need'} your attention.`,
      );
    }
    return lines;
  }

  // Set while the dialog closes to bring the copy up to date.
  let updateChosen = false;

  async function showCopy(): Promise<void> {
    const attention = offline.status().attention > 0 ? ['Review changes'] : [];
    if (!offline.keepsCopy()) {
      const buttons = ['Done', 'Turn on', ...attention];
      const choice = await ask({
        message: 'The offline copy is turned off',
        detail: [
          'Turn it on to read and edit your notes without a connection. The copy is encrypted and is deleted when you sign out.',
          ...waitingLine(),
        ].join('\n\n'),
        buttons,
        defaultId: 0,
        cancelId: 0,
      });
      if (choice === 1) await offline.setKeepCopy(true);
      if (choice === 2) await review();
      return;
    }

    const { notes, bytes, syncedAt, canStore } = offline.summary();
    if (!canStore) {
      await tell(
        'There is no offline copy yet',
        [
          'Notesploy keeps one after you sign in, if this computer can store it encrypted.',
          ...waitingLine(),
        ].join('\n\n'),
      );
      return;
    }
    const choice = await ask({
      message: `${notes} ${notes === 1 ? 'note is' : 'notes are'} available offline`,
      detail: [
        `The copy uses ${formatSize(bytes)} on this computer. It is encrypted and is deleted when you sign out.`,
        syncedAt === undefined
          ? 'It is still being made.'
          : `Last updated ${formatAge(deps.now() - syncedAt)}.`,
        ...waitingLine(),
      ].join('\n\n'),
      buttons: ['Done', 'Update now', 'Turn off and delete', ...attention],
      defaultId: 0,
      cancelId: 0,
    });
    if (choice === 1) updateChosen = true;
    if (choice === 2) await offline.setKeepCopy(false);
    if (choice === 3) await review();
  }

  /** An update can take minutes. The other dialogs must not have to wait for it. */
  async function show(dialog: () => Promise<void>): Promise<void> {
    await once(dialog);
    if (!updateChosen) return;
    updateChosen = false;
    const updated = await offline.updateNow();
    await once(() =>
      tell(
        updated
          ? 'The offline copy is up to date.'
          : 'The offline copy could not be fully updated.',
        updated ? undefined : 'Notesploy will try again by itself.',
      ),
    );
  }

  return {
    showCopy: () => show(showCopy),
    /** Opens the changes that need a decision, or the general dialog when there are none. */
    review: () => show(offline.status().attention > 0 ? review : showCopy),
    /** The page asked for something that needs a connection. */
    needsConnection: () =>
      once(() => tell(messageFor(OFFLINE_MESSAGE, offline.status().networkUp))),
  };
}
