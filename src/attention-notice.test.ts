import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAttentionNotice, noticeFor } from './attention-notice';
import type { Capture, NoteEdit, OutboxItem } from './offline/outbox';

const MINUTE = 60_000;

let items: OutboxItem[];
let focused: boolean;
let notify: ReturnType<typeof vi.fn<(title: string, body: string) => void>>;
let notice: ReturnType<typeof createAttentionNotice>;

const conflict = (noteId = 'n', setAsideAt = Date.now()): NoteEdit => ({
  kind: 'note',
  id: `${noteId}:${setAsideAt}`,
  owner: 'ada',
  queuedAt: setAsideAt,
  state: 'conflict',
  setAsideAt,
  threadId: 't',
  noteId,
  baseRevision: 1,
  attempted: [],
  text: 'Mine',
});

const capture = (body: Capture['body'] = { sourceUrl: 'x' }): Capture => ({
  kind: 'capture',
  id: 'c',
  owner: 'ada',
  queuedAt: Date.now(),
  state: 'refused',
  setAsideAt: Date.now(),
  reason: 'You have used all your notes for this month.',
  mode: 'note',
  body,
});

/** What the outbox does when it changes. */
function set(...next: OutboxItem[]) {
  items = next;
  notice.changed();
}

beforeEach(() => {
  vi.useFakeTimers();
  items = [];
  focused = false;
  notify = vi.fn();
  notice = createAttentionNotice({
    attention: () => items,
    isFocused: () => focused,
    notify,
    now: () => Date.now(),
  });
});
afterEach(() => vi.useRealTimers());

describe('a change that needs a decision', () => {
  it('is announced once', () => {
    set(capture());
    notice.changed();
    vi.advanceTimersByTime(MINUTE);
    notice.changed();
    vi.advanceTimersByTime(MINUTE);
    expect(notify).toHaveBeenCalledExactlyOnceWith(
      'A saved link needs your attention',
      'You have used all your notes for this month.',
    );
  });

  it('is announced together with others that come back at the same time', () => {
    set(conflict('a'));
    vi.advanceTimersByTime(500);
    set(conflict('a'), conflict('b'), capture());
    vi.advanceTimersByTime(MINUTE);
    expect(notify).toHaveBeenCalledExactlyOnceWith(
      '3 changes need your attention',
      'Click to look at them.',
    );
  });

  it('is not announced to somebody who sees the status', () => {
    focused = true;
    set(conflict());
    vi.advanceTimersByTime(MINUTE);
    focused = false;
    notice.changed();
    vi.advanceTimersByTime(MINUTE);
    expect(notify).not.toHaveBeenCalled();
  });

  it('is no news when it is there at the start, or settled at once', () => {
    set(conflict('old', Date.now() - MINUTE));
    vi.advanceTimersByTime(MINUTE);
    set(conflict());
    items = [];
    vi.advanceTimersByTime(MINUTE);
    expect(notify).not.toHaveBeenCalled();
  });

  it('is no news when only the text of the note got longer', () => {
    set(conflict());
    vi.advanceTimersByTime(MINUTE);
    set(conflict());
    vi.advanceTimersByTime(MINUTE);
    expect(notify).toHaveBeenCalledOnce();
    // Another time, it is another conflict.
    vi.advanceTimersByTime(60 * MINUTE);
    set(conflict());
    vi.advanceTimersByTime(MINUTE);
    expect(notify).toHaveBeenCalledTimes(2);
  });
});

describe('noticeFor', () => {
  it('says what it is about', () => {
    expect(noticeFor([conflict()])).toEqual([
      'A note has two versions',
      'It was also changed somewhere else. Click to choose.',
    ]);
    const reason = 'This note is no longer in your Library.';
    expect(noticeFor([{ ...conflict(), state: 'refused', reason }])).toEqual([
      'A note needs your attention',
      reason,
    ]);
    expect(noticeFor([capture({ pastedText: 'x' })])[0]).toBe(
      'A saved text needs your attention',
    );
  });
});
