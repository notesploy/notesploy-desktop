import type { OfflineMode } from './offline/offline-mode';
import {
  KEPT_MS,
  type Capture,
  type NoteEdit,
  type OutboxItem,
} from './offline/outbox';
import {
  CHECK_LIBRARY,
  NOT_ACCEPTED,
  NOTE_GONE,
  OUT_OF_NOTES,
  type Decision,
} from './offline/sender';

// The questions about changes that need a decision, in words, and what happens with the answers.
// The review window shows them (review-window.ts). The native message box does when the window
// cannot be made (offline-dialogs.ts).

export type Choice =
  | 'mine'
  | 'other'
  | 'both'
  | 'again'
  | 'bookmark'
  | 'remove';

/** A whole text, with what it is and where it comes from. */
export interface Pane {
  label: string;
  note: string;
  text: string;
  /** What its copy button is called for somebody who cannot see where it is. */
  copyLabel: string;
}

export interface Question {
  heading: string;
  detail: string;
  /** Two of them are versions of the same note, and are compared. */
  panes: Pane[];
  buttons: { choice: Choice; label: string; busy: string }[];
  /** The button that changes nothing. */
  leave: string;
}

export interface Outcome {
  /** The question is answered and gone. Otherwise it stays, and may have changed. */
  done: boolean;
  /** What to tell the user, if there is anything to tell. */
  said?: string;
}

export interface Deck {
  /** What all of it is, as the name of the window. */
  name: string;
  /** What one of it is called, as in "Next change". */
  unit: string;
  ids(): string[];
  /** What this one is called now. Longer text of the same note gets a new id. */
  latest(id: string): string | undefined;
  /** Undefined when it has been answered or replaced meanwhile. */
  question(id: string): Promise<Question | undefined>;
  choose(id: string, choice: Choice): Promise<Outcome>;
}

const TITLE_LENGTH = 80;

export const NOT_COPIED =
  'Your text could not be copied, so nothing was changed.';
const BOTH_SAFE = 'Both versions are safe on this computer.';

function shorten(text: string, length = TITLE_LENGTH): string {
  const chars = [...text.trim().replace(/\s+/g, ' ')];
  return chars.length > length
    ? `${chars
        .slice(0, length - 1)
        .join('')
        .trimEnd()}…`
    : chars.join('');
}

/** What to call a note: its title, or how its text begins, without the signs of Markdown. */
export function nameOfNote(item: NoteEdit, title?: string): string {
  if (title !== undefined && title.trim() !== '') return shorten(title);
  for (const text of [item.text, item.otherText ?? '']) {
    for (const line of text.split('\n')) {
      const words = line.replace(
        /^[\s>#*+-]*(?:\d+[.)]\s+)?(?:\[[ xX]\]\s*)?|[*_`]+/g,
        '',
      );
      if (words.trim() !== '') return shorten(words);
    }
  }
  return 'Untitled note';
}

const startOfDay = (time: number) => new Date(time).setHours(0, 0, 0, 0);

const dayOf = (time: number, now: number) =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year:
      new Date(time).getFullYear() === new Date(now).getFullYear()
        ? undefined
        : 'numeric',
  }).format(time);

/** For example "today at 14:10" or "on 3 May at 14:10", with the clock as the system shows it. */
export function formatWhen(time: number, now: number): string {
  const clock = new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  }).format(time);
  // Rounded, because a day can have 23 or 25 hours.
  const days = Math.round((startOfDay(now) - startOfDay(time)) / 86_400_000);
  const day =
    days === 0 ? 'today' : days === 1 ? 'yesterday' : `on ${dayOf(time, now)}`;
  return `${day} at ${clock}`;
}

/** Everything a capture holds. A passage can come with the address of its page. */
export const captureText = ({ body }: Capture): string =>
  [body.pastedText, body.sourceUrl].filter(Boolean).join('\n\n');

const isLinkOnly = ({ body }: Capture) =>
  body.pastedText === undefined && Boolean(body.sourceUrl);

const minePane = (item: NoteEdit, now: number): Pane => ({
  label: 'Your version',
  note: `You wrote it here ${formatWhen(item.queuedAt, now)}`,
  text: item.text,
  copyLabel: 'Copy your version',
});

const otherPane = (item: NoteEdit): Pane => ({
  label: 'The other version',
  note: item.isOtherFromHere
    ? 'From another window of Notesploy'
    : 'From another device or a browser',
  text: item.otherText ?? '',
  copyLabel: 'Copy the other version',
});

const TRY_AGAIN = {
  choice: 'again',
  label: 'Try again',
  busy: 'One moment…',
} as const;

function conflictQuestion(
  item: NoteEdit,
  title: string,
  now: number,
): Question {
  return {
    heading: `“${title}” was changed in two places`,
    detail:
      'Choose what stays in the note. A version you don’t keep can still be copied for 30 days, under Offline copy…',
    panes: [minePane(item, now), otherPane(item)],
    buttons: [
      { choice: 'mine', label: 'Keep mine', busy: 'Saving your version…' },
      {
        choice: 'other',
        label: 'Keep the other',
        busy: 'Checking the other version…',
      },
      { choice: 'both', label: 'Keep both', busy: 'Saving both versions…' },
    ],
    leave: 'Decide later',
  };
}

function refusedEditQuestion(
  item: NoteEdit,
  title: string,
  now: number,
): Question {
  const isGone = item.reason === NOTE_GONE;
  return {
    heading: isGone
      ? `“${title}” is no longer in your Library`
      : `Your change to “${title}” was not saved`,
    detail: isGone
      ? 'The note was deleted somewhere else. What you wrote is safe on this computer.'
      : 'Notesploy did not accept it. Try again, or copy your text and save it another way.',
    panes: [
      minePane(item, now),
      ...(item.otherText === undefined ? [] : [otherPane(item)]),
    ],
    buttons: [
      ...(isGone ? [] : [TRY_AGAIN]),
      {
        choice: 'remove',
        label: 'Copy my text and remove it here',
        busy: 'One moment…',
      },
    ],
    leave: 'Decide later',
  };
}

function captureQuestion(item: Capture, now: number): Question {
  const { reason } = item;
  const isLink = isLinkOnly(item);
  const isUsedUp = reason === OUT_OF_NOTES;
  const [heading, detail] = isUsedUp
    ? [
        'You have used all your notes for this month',
        isLink
          ? 'You can keep the link as a bookmark now, or save it as a note next month or after an upgrade.'
          : 'Your text is safe on this computer. You can save it as a note next month or after an upgrade.',
      ]
    : reason === NOT_ACCEPTED
      ? [
          'Notesploy did not accept this',
          'Copy it, then try saving it from the Library.',
        ]
      : reason === CHECK_LIBRARY
        ? [
            'This may already be saved',
            'Check your Library before you save it again.',
          ]
        : ['This was not saved', reason ?? 'It is safe on this computer.'];
  return {
    heading,
    detail,
    panes: [
      {
        label: isLink ? 'The link' : 'The text',
        note: `You saved it here ${formatWhen(item.queuedAt, now)}`,
        text: captureText(item),
        copyLabel: isLink ? 'Copy the link' : 'Copy the text',
      },
    ],
    buttons: [
      ...(isUsedUp && isLink
        ? [
            {
              choice: 'bookmark',
              label: 'Save as bookmark',
              busy: 'Saving the link…',
            } as const,
          ]
        : []),
      // Refused again until there is room, so it is not the first thing on offer.
      isUsedUp ? { ...TRY_AGAIN, label: 'Try as a note again' } : TRY_AGAIN,
      { choice: 'remove', label: 'Copy and remove', busy: 'One moment…' },
    ],
    leave: 'Decide later',
  };
}

export function questionFor(
  item: OutboxItem,
  title: string | undefined,
  now: number,
): Question {
  if (item.kind === 'capture') return captureQuestion(item, now);
  const name = nameOfNote(item, title);
  return item.state === 'conflict'
    ? conflictQuestion(item, name, now)
    : refusedEditQuestion(item, name, now);
}

type Saving = 'mine' | 'other' | 'both';

const DONE: Record<Saving, string> = {
  mine: 'Your version is in the note now. The other one can still be copied for 30 days, under Offline copy…',
  other:
    'The other version stays in the note. Yours can still be copied for 30 days, under Offline copy…',
  both: 'Both versions are in the note now, one below the other.',
};

function outcomeOf(
  decision: Decision,
  choice: Saving,
  isNetworkDown: boolean,
): Outcome {
  switch (decision) {
    case 'done':
      return { done: true, said: DONE[choice] };
    case 'changed':
      return {
        done: false,
        said: 'There is a newer version now. Please have another look.',
      };
    case 'gone':
      // The question itself says so now.
      return { done: false };
    case 'unreachable': {
      const why = isNetworkDown
        ? 'You’re offline.'
        : 'Notesploy can’t be reached right now.';
      const when = isNetworkDown ? 'when you’re online' : 'in a few minutes';
      return {
        done: false,
        said:
          choice === 'other'
            ? `${why} Notesploy could not check the other version, so nothing was changed. Try again ${when}.`
            : `${why} ${BOTH_SAFE} Try again ${when}.`,
      };
    }
    case 'refused':
      return {
        done: false,
        said: `Notesploy did not accept ${choice === 'mine' ? 'your version' : 'this text'}. ${BOTH_SAFE}`,
      };
    case 'too-long':
      return {
        done: false,
        said: 'Together the two versions are longer than a note can be. Copy one of them, then keep the other.',
      };
    case 'sign-in':
      return {
        done: false,
        said: `Sign in to Notesploy again first. ${BOTH_SAFE}`,
      };
    case 'later':
      return {
        done: false,
        said: `Notesploy could not finish this. ${BOTH_SAFE} Try again in a few minutes.`,
      };
  }
}

export interface ChangesDeckDeps {
  offline: Pick<
    OfflineMode,
    | 'attention'
    | 'giveUp'
    | 'keepBoth'
    | 'keepOther'
    | 'saveAsBookmark'
    | 'status'
    | 'titleOf'
    | 'tryAgain'
    | 'useMine'
  >;
  /** Rejects when the clipboard does not take it. */
  copyText(text: string): Promise<void>;
  now(): number;
}

/** The changes that need a decision. Make a new one each time they are looked at. */
export function createChangesDeck({
  offline,
  copyText,
  now,
}: ChangesDeckDeps): Deck {
  // What went to the clipboard from here. The next text joins it instead of replacing it.
  const copied: string[] = [];
  // Which note the changes belong to that have been looked at.
  const notes = new Map<string, string>();
  const find = (id: string) =>
    offline.attention().find((item) => item.id === id);

  /** What happens now, unless there is no connection to do it with. */
  function laterOr(said: string): string {
    const { offline: isOffline, networkUp } = offline.status();
    if (!isOffline) return said;
    return `It waits on this computer and is sent when ${networkUp === true ? 'Notesploy can be reached' : 'you’re online'}.`;
  }

  async function remove(item: OutboxItem): Promise<Outcome> {
    const text = item.kind === 'note' ? item.text : captureText(item);
    try {
      await copyText([...copied, text].join('\n\n'));
    } catch {
      return { done: false, said: NOT_COPIED };
    }
    copied.push(text);
    const hasOther = item.kind === 'note' && item.otherText !== undefined;
    await offline.giveUp(item.id, hasOther ? 'both' : 'mine');
    return {
      done: true,
      said:
        copied.length > 1
          ? `${copied.length} texts are on the clipboard, one below the other.`
          : 'The text is on the clipboard.',
    };
  }

  async function choose(id: string, choice: Choice): Promise<Outcome> {
    const item = find(id);
    if (!item) return { done: false };
    switch (choice) {
      case 'mine':
      case 'other':
      case 'both': {
        const decision = await (choice === 'mine'
          ? offline.useMine(id)
          : choice === 'other'
            ? offline.keepOther(id)
            : offline.keepBoth(id));
        const isNetworkDown = offline.status().networkUp === false;
        return outcomeOf(decision, choice, isNetworkDown);
      }
      case 'again':
        await offline.tryAgain(id);
        return { done: true, said: laterOr('It is being sent again.') };
      case 'bookmark':
        await offline.saveAsBookmark(id);
        return {
          done: true,
          said: laterOr('The link is being saved as a bookmark.'),
        };
      case 'remove':
        return remove(item);
    }
  }

  return {
    name: 'Changes that need your attention',
    unit: 'change',
    ids: () => offline.attention().map(({ id }) => id),
    latest(id) {
      if (find(id)) return id;
      return offline
        .attention()
        .find((item) => item.kind === 'note' && item.noteId === notes.get(id))
        ?.id;
    },
    async question(id) {
      const item = find(id);
      if (!item) return undefined;
      if (item.kind === 'note') notes.set(id, item.noteId);
      return questionFor(item, await offline.titleOf(item), now());
    },
    choose,
  };
}

/** What the user decided against in the last 30 days. It can only be read and copied. */
export function createKeptDeck({
  offline,
  now,
}: {
  offline: Pick<OfflineMode, 'kept' | 'titleOf'>;
  now(): number;
}): Deck {
  return {
    name: 'Versions not kept',
    unit: 'version',
    ids: () => offline.kept().map(({ id }) => id),
    latest: (id) => offline.kept().find((item) => item.id === id)?.id,
    async question(id) {
      const item = offline.kept().find((kept) => kept.id === id);
      if (!item) return undefined;
      const keptAt = item.keptAt ?? now();
      const until = dayOf(keptAt + KEPT_MS, now());
      const common = {
        detail: `You decided against this ${formatWhen(keptAt, now())}. It can be copied until ${until}.`,
        buttons: [],
        leave: 'Close',
      };
      if (item.kind === 'capture') {
        const [pane] = captureQuestion(item, now()).panes;
        return {
          ...common,
          heading: isLinkOnly(item)
            ? 'A link you removed'
            : 'A text you removed',
          panes: [pane],
        };
      }
      const { gaveUp = 'mine' } = item;
      return {
        ...common,
        heading: `“${nameOfNote(item, await offline.titleOf(item))}”`,
        panes: [
          ...(gaveUp === 'other' ? [] : [minePane(item, now())]),
          ...(gaveUp === 'mine' ? [] : [otherPane(item)]),
        ],
      };
    },
    choose: async () => ({ done: false }),
  };
}
