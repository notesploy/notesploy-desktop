import type { OutboxItem } from './offline/outbox';

// Tells people about a change that needs a decision while they are not looking at the main window.
// There, the status at the top says so.

// Several changes that come back together make one notification.
const COLLECT_MS = 1_500;
// Longer text of the same note is a new item. That is no news.
const SAME_NOTE_MS = 10 * 60_000;

export interface AttentionNoticeDeps {
  attention(): readonly OutboxItem[];
  /** Whether the user is looking at the status anyway. */
  isFocused(): boolean;
  notify(title: string, body: string): void;
  now(): number;
}

export function noticeFor(
  items: readonly OutboxItem[],
): [title: string, body: string] {
  const [item] = items;
  if (items.length > 1) {
    return [
      `${items.length} changes need your attention`,
      'Click to look at them.',
    ];
  }
  if (item.kind === 'note') {
    return item.state === 'conflict'
      ? [
          'A note has two versions',
          'It was also changed somewhere else. Click to choose.',
        ]
      : ['A note needs your attention', item.reason ?? 'Click to look at it.'];
  }
  return [
    item.body.pastedText === undefined
      ? 'A saved link needs your attention'
      : 'A saved text needs your attention',
    item.reason ?? 'Click to look at it.',
  ];
}

export function createAttentionNotice(deps: AttentionNoticeDeps) {
  // What was set aside before this start has been announced then.
  const startedAt = deps.now();
  const told = new Map<string, number>();
  let timer: NodeJS.Timeout | undefined;

  const keyOf = (item: OutboxItem) =>
    item.kind === 'note' ? item.noteId : item.id;

  const news = () =>
    deps.attention().filter((item) => {
      const { setAsideAt = 0 } = item;
      const before = told.get(keyOf(item)) ?? -Infinity;
      return setAsideAt >= startedAt && setAsideAt - before > SAME_NOTE_MS;
    });

  return {
    /** The changes may be other ones now. */
    changed(): void {
      if (timer !== undefined || news().length === 0) return;
      timer = setTimeout(() => {
        timer = undefined;
        const items = news();
        for (const item of items) told.set(keyOf(item), item.setAsideAt ?? 0);
        if (items.length > 0 && !deps.isFocused()) {
          deps.notify(...noticeFor(items));
        }
      }, COLLECT_MS);
    },
  };
}
