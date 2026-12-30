import type { OfflineMode } from './offline/offline-mode';
import { messageFor, OFFLINE_MESSAGE } from './offline/responder';
import {
  createChangesDeck,
  createKeptDeck,
  type ChangesDeckDeps,
  type Deck,
} from './review-deck';

// The native dialogs of the offline copy: what is kept on this computer, what has not been sent,
// and the question before a sign-out. Changes that need a decision have a window of their own
// (review-window.ts); only when it cannot be made are they asked about here. Electron-free; main.ts
// passes the message box in.

export interface MessageBox {
  message: string;
  detail?: string;
  buttons: string[];
  defaultId: number;
  cancelId: number;
}

export interface OfflineDialogDeps {
  offline: ChangesDeckDeps['offline'] &
    Pick<
      OfflineMode,
      | 'keepsCopy'
      | 'kept'
      | 'reconnect'
      | 'setKeepCopy'
      | 'signingOut'
      | 'summary'
      | 'tryNow'
      | 'updateNow'
    >;
  /** Resolves to the index of the chosen button. */
  ask(box: MessageBox): Promise<number>;
  /** Shows the review window. Resolves to false when there is none. */
  showDeck(deck: Deck): Promise<boolean>;
  /** Rejects when the clipboard does not take it. */
  copyText(text: string): Promise<void>;
  /** Whether the main window is the one in use. */
  isFocused(): boolean;
  notify(title: string, body: string): void;
  now(): number;
}

// How long somebody waits for an answer before they are told how it is.
const CONNECT_WITHIN_MS = 8_000;
const SEND_WITHIN_MS = 20_000;
const SEND_BEFORE_SIGN_OUT_MS = 3_000;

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

/** For example "8 minutes" or "2 hours", never less than a minute. */
export function formatWait(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return minutes === 1 ? 'a minute' : `${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  return hours === 1 ? 'an hour' : `${hours} hours`;
}

const changes = (count: number) =>
  `${count} ${count === 1 ? 'change' : 'changes'}`;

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

  /** Whether the user chose the second button. The first one changes nothing. */
  async function confirm(
    message: string,
    detail: string,
    [stay, go]: [stay: string, go: string],
  ): Promise<boolean> {
    const buttons = [stay, go];
    const box = { message, detail, buttons, defaultId: 0, cancelId: 0 };
    return (await ask(box)) === 1;
  }

  /** The review window without the window. A box cannot show the whole texts, but it can ask. */
  async function reviewInBoxes(deck: Deck): Promise<void> {
    const ids = deck.ids();
    let said = '';
    for (const [index, first] of ids.entries()) {
      const isLast = index === ids.length - 1;
      for (;;) {
        const id = deck.latest(first);
        const question = id && (await deck.question(id));
        if (!id || !question) break;
        const { heading, detail, panes, buttons, leave } = question;
        const [one, other] = panes;
        const texts = other
          ? excerptsOfBoth(one.text, other.text)
          : [excerpt(one.text)];
        const isCut = panes.some(({ text }, at) => text.trim() !== texts[at]);
        // Something that can only be read can at least be copied.
        const copies = buttons.length === 0 ? panes : [];
        const answers = [
          ...buttons.map(({ label }) => label),
          ...copies.map(({ copyLabel }) => copyLabel),
          ...(isLast ? [] : ['Next']),
        ];
        const choice = await ask({
          message: heading,
          detail: [
            ...(said ? [said] : []),
            `${ids.length > 1 ? `${index + 1} of ${ids.length}. ` : ''}${detail}`,
            ...panes.map(
              ({ label, note }, at) => `${label} (${note}):\n${texts[at]}`,
            ),
            ...(other && isCut ? ['Only the first difference is shown.'] : []),
          ].join('\n\n'),
          buttons: [leave, ...answers],
          defaultId: 0,
          cancelId: 0,
        });
        said = '';
        if (choice === 0) return;
        const button = buttons[choice - 1];
        const copy = copies[choice - 1];
        if (copy) {
          const isCopied = await deps.copyText(copy.text).then(
            () => true,
            () => false,
          );
          said = `${copy.label} ${isCopied ? 'is on the clipboard' : 'could not be copied'}.`;
          continue;
        }
        if (!button) break;
        const outcome = await deck.choose(id, button.choice);
        said = outcome.said ?? '';
        if (outcome.done) break;
      }
    }
    if (said) await tell(said);
  }

  async function showDeck(deck: Deck): Promise<void> {
    if (!(await deps.showDeck(deck))) await reviewInBoxes(deck);
  }

  const reviewChanges = () => showDeck(createChangesDeck(deps));

  const unsent = () => {
    const { waiting, attention } = offline.status();
    return waiting + attention;
  };

  /** After "when". A network without Notesploy at the other end is not the user's to mend. */
  const connectedAgain = () =>
    offline.status().networkUp === true
      ? 'Notesploy can be reached'
      : 'you’re connected';

  /** What to know about changes that need a decision, while there is no connection. */
  function attentionOffline(): string[] {
    const all = offline.attention();
    if (all.length === 0) return [];
    const connected = connectedAgain();
    return [
      all.some((item) => item.state === 'conflict')
        ? `You can choose between the two versions when ${connected}. Both are safe on this computer.`
        : `${changes(all.length)} ${all.length === 1 ? 'needs' : 'need'} your attention when ${connected}. Your text is safe on this computer.`,
    ];
  }

  /** The user clicked "You’re offline": what works now, and a way to try again. */
  async function showOffline(): Promise<void> {
    const { waiting, networkUp } = offline.status();
    const { notes } = offline.summary();
    const isUp = networkUp === true;
    const connected = connectedAgain();
    const lines = [
      notes > 0
        ? `You can read and edit ${notes === 1 ? '1 note' : `${notes} notes`}.`
        : 'There is no offline copy of your notes on this computer.',
      ...(waiting > 0
        ? [
            `${changes(waiting)} ${waiting === 1 ? 'is waiting and is' : 'are waiting and are'} sent when ${connected}.`,
          ]
        : []),
    ];
    let message = isUp ? 'Can’t reach Notesploy' : 'You’re offline';
    let detail = [lines.join(' '), ...attentionOffline()].join('\n\n');
    while (await confirm(message, detail, ['OK', 'Try to connect'])) {
      if (await offline.reconnect(CONNECT_WITHIN_MS)) {
        if (offline.status().attention > 0) await reviewChanges();
        return;
      }
      message =
        offline.status().networkUp === true
          ? 'Notesploy still can’t be reached'
          : 'You’re still offline';
      detail = 'Notesploy goes on trying by itself.';
    }
  }

  function tellToSignIn(count: number): Promise<void> {
    const isOne = count === 1;
    return tell(
      `${changes(count)} ${isOne ? 'has' : 'have'} not been sent yet`,
      `${isOne ? 'It is' : 'They are'} safe and encrypted on this computer. Sign in to the same account to send ${isOne ? 'it' : 'them'}.`,
    );
  }

  /** The server had a problem with something, and the next try is a while away. */
  async function showPaused(): Promise<void> {
    for (;;) {
      const { waiting, nextTryAt } = offline.status();
      if (waiting === 0 || nextTryAt === undefined) return;
      const isOne = waiting === 1;
      const isWanted = await confirm(
        `${changes(waiting)} could not be sent yet`,
        `Notesploy had a problem. Your ${isOne ? 'change is' : 'changes are'} safe on this computer. Next try in ${formatWait(nextTryAt - deps.now())}.`,
        ['OK', 'Try now'],
      );
      if (!isWanted) return;
      if (await offline.tryNow(SEND_WITHIN_MS)) {
        if (offline.status().attention > 0) return reviewChanges();
        return tell(
          isOne ? 'Your change has been sent' : 'Your changes have been sent',
        );
      }
      const { signInToSend = 0 } = offline.status();
      if (signInToSend > 0) return tellToSignIn(signInToSend);
    }
  }

  function waitingLines(): string[] {
    const { waiting, attention, offline: isOffline } = offline.status();
    const lines: string[] = [];
    if (waiting > 0) {
      lines.push(
        `${changes(waiting)} ${waiting === 1 ? 'is' : 'are'} waiting to be sent. That happens while Notesploy runs${isOffline ? ' and is connected' : ''}.`,
      );
    }
    if (isOffline) lines.push(...attentionOffline());
    else if (attention > 0) {
      lines.push(
        `${changes(attention)} ${attention === 1 ? 'needs' : 'need'} your attention.`,
      );
    }
    return lines;
  }

  /** Something to do for each button of the general dialog. */
  async function choose(
    message: string,
    paragraphs: string[],
    actions: Record<string, (() => Promise<void>) | false>,
  ): Promise<void> {
    const { attention, offline: isOffline } = offline.status();
    const all = Object.entries({
      ...actions,
      'Versions not kept…':
        offline.kept().length > 0 &&
        (() => showDeck(createKeptDeck({ offline, now: deps.now }))),
      [`Review ${changes(attention)}…`]:
        attention > 0 && !isOffline && reviewChanges,
    }).filter(([, action]) => action !== false);
    const choice = await ask({
      message,
      detail: paragraphs.join('\n\n'),
      buttons: ['Done', ...all.map(([label]) => label)],
      defaultId: 0,
      cancelId: 0,
    });
    const action = all[choice - 1]?.[1];
    if (action) await action();
  }

  async function deleteCopy(): Promise<void> {
    const isSure = await confirm(
      'Delete the offline copy?',
      'You will not be able to open your notes without a connection. Changes that are not sent yet are kept.',
      ['Cancel', 'Delete'],
    );
    if (isSure) await offline.setKeepCopy(false);
  }

  const lastUpdated = (syncedAt: number) =>
    `last updated ${formatAge(deps.now() - syncedAt)}.`;

  // Set while the dialog closes to bring the copy up to date.
  let updateChosen = false;

  async function showCopy(): Promise<void> {
    if (!offline.keepsCopy()) {
      return choose(
        'The offline copy is turned off',
        [
          'Turn it on to read and edit your notes without a connection. The copy is encrypted and is deleted when you sign out.',
          ...waitingLines(),
        ],
        { 'Turn on': () => offline.setKeepCopy(true) },
      );
    }

    const { notes, bytes, syncedAt, canStore } = offline.summary();
    if (!canStore) {
      return choose(
        'There is no offline copy yet',
        [
          'Notesploy keeps one after you sign in, if this computer can store it encrypted.',
          ...waitingLines(),
        ],
        {},
      );
    }
    const { updating, offline: isOffline } = offline.status();
    return choose(
      `${notes} ${notes === 1 ? 'note is' : 'notes are'} available offline`,
      [
        'These are your newest notes and older ones you opened on this computer. Search, Ask, audio, video and flashcard reviews need a connection.',
        `The copy uses ${formatSize(bytes)} on this computer. It is encrypted and is deleted when you sign out.`,
        updating
          ? 'It is being updated now.'
          : syncedAt === undefined
            ? 'It is still being made.'
            : `It was ${lastUpdated(syncedAt)}`,
        ...waitingLines(),
      ],
      {
        'Update now':
          !updating &&
          (async () => {
            updateChosen = true;
          }),
        // Not while these notes are the only ones within reach.
        'Delete offline copy…': !isOffline && deleteCopy,
      },
    );
  }

  /** Brings the copy up to date. It can take minutes, so nobody is interrupted with the result. */
  async function update(): Promise<void> {
    const report = async (message: string, detail: string) => {
      if (deps.isFocused() && !open) await once(() => tell(message, detail));
      else deps.notify(message, detail);
    };
    if (offline.status().offline) {
      if (!(await offline.reconnect(CONNECT_WITHIN_MS))) {
        const { syncedAt } = offline.summary();
        return report(
          offline.status().networkUp === true
            ? 'The offline copy can’t be updated while Notesploy can’t be reached'
            : 'The offline copy can’t be updated while you’re offline',
          syncedAt === undefined
            ? `That happens by itself when ${connectedAgain()}.`
            : `It was ${lastUpdated(syncedAt)}`,
        );
      }
    }
    await report(...updateResult(await offline.updateNow()));
  }

  function updateResult(isUpdated: boolean): [message: string, detail: string] {
    if (!isUpdated) {
      return [
        'The offline copy could not be fully updated',
        'Notesploy will try again by itself.',
      ];
    }
    const { notes } = offline.summary();
    return [
      'The offline copy is up to date',
      `${notes} ${notes === 1 ? 'note is' : 'notes are'} ready to read offline.`,
    ];
  }

  /** The other dialogs must not have to wait for an update. */
  async function show(dialog: () => Promise<void>): Promise<void> {
    await once(dialog);
    if (!updateChosen) return;
    updateChosen = false;
    await update();
  }

  /** What the status in the page is about at the moment. */
  function reviewDialog(): () => Promise<void> {
    const status = offline.status();
    const { signInToSend = 0 } = status;
    if (signInToSend > 0) return () => tellToSignIn(signInToSend);
    if (status.offline) return showOffline;
    if (status.attention > 0) return reviewChanges;
    if (status.nextTryAt !== undefined) return showPaused;
    return showCopy;
  }

  async function askBeforeSignOut(): Promise<boolean> {
    if (offline.status().waiting > 0 && !offline.status().offline) {
      await offline.tryNow(SEND_BEFORE_SIGN_OUT_MS);
    }
    const count = unsent();
    const isOne = count === 1;
    return (
      count === 0 ||
      (await confirm(
        `${changes(count)} ${isOne ? 'has' : 'have'} not been sent yet`,
        `${isOne ? 'It stays' : 'They stay'} encrypted on this computer and ${isOne ? 'is' : 'are'} only sent when you sign in to this account here again.`,
        ['Stay signed in', 'Sign out anyway'],
      ))
    );
  }

  let signOutQuestion: Promise<boolean> | undefined;

  return {
    showCopy: () => show(showCopy),
    /** Opens the changes that need a decision, or whatever else there is to say. */
    review: () => show(() => reviewDialog()()),
    /** Also for a button outside these dialogs. Resolves when the result has been reported. */
    update,
    /** An update that was started on the Settings page has ended, and nobody is looking at it. */
    copyUpdated: (isUpdated: boolean) =>
      deps.notify(...updateResult(isUpdated)),
    /** The page asked for something that needs a connection. */
    needsConnection: () =>
      once(() => tell(messageFor(OFFLINE_MESSAGE, offline.status().networkUp))),
    /**
     * The user chose to sign out. Resolves to whether that may go on. Another dialog may be open:
     * this one has to be answered all the same.
     */
    async maySignOut(): Promise<boolean> {
      signOutQuestion ??= askBeforeSignOut().finally(() => {
        signOutQuestion = undefined;
      });
      const isAllowed = await signOutQuestion;
      if (isAllowed) offline.signingOut();
      return isAllowed;
    },
  };
}
