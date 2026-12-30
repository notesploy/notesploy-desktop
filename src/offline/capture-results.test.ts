import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCaptureResults, RESULT_WITHIN_MS } from './capture-results';
import type { Capture } from './outbox';

function setup() {
  const items = new Map<string, Capture>();
  const onChange = vi.fn();
  const outbox = {
    get: (id: string) => items.get(id),
    remove: vi.fn(async (id: string) => {
      items.delete(id);
      results.changed();
    }),
  };
  const results = createCaptureResults({ outbox, onChange });
  return {
    outbox,
    results,
    onChange,
    items,
    put(id: string, change: Partial<Capture> = {}) {
      items.set(id, {
        id,
        owner: 'anna',
        kind: 'capture',
        mode: 'note',
        body: {},
        queuedAt: 0,
        state: 'waiting',
        ...change,
      });
      results.changed();
    },
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('createCaptureResults', () => {
  it('tells which note a capture became', async () => {
    const { results, outbox, put, onChange } = setup();
    const result = results.follow('a', () => true);
    // Something else in the outbox changes before this one is in there.
    results.changed();
    put('a');
    expect(results.isFollowed('a')).toBe(true);
    results.saved('a', 'thread-1');
    await outbox.remove('a');
    expect(await result).toEqual({ state: 'saved', threadId: 'thread-1' });
    expect(results.isFollowed('a')).toBe(false);
    expect(onChange).toHaveBeenCalledOnce();
  });

  it('gives the text back to an open form when it is refused', async () => {
    const { results, put, items } = setup();
    const result = results.follow('a', () => true);
    put('a');
    put('a', { state: 'refused', reason: 'No.' });
    // The pass ends while the item is still being taken out.
    results.passEnded(['a']);
    expect(await result).toEqual({ state: 'refused', reason: 'No.' });
    expect(items.has('a')).toBe(false);
  });

  it('keeps a refused capture for later when its form is gone', async () => {
    const { results, put, items } = setup();
    const result = results.follow('a', () => false);
    put('a');
    put('a', { state: 'refused', reason: 'No.' });
    expect(await result).toEqual({ state: 'refused', reason: 'No.' });
    expect(items.has('a')).toBe(true);
    expect(results.isFollowed('a')).toBe(false);
  });

  it('says that it waits as soon as that is certain', async () => {
    const { results, put } = setup();
    const postponed = results.follow('a', () => true);
    put('a');
    put('a', { notBefore: 60_000 });
    expect(await postponed).toEqual({ state: 'waiting' });

    const stopped = results.follow('b', () => true);
    put('b');
    results.passEnded(['b']);
    expect(await stopped).toEqual({ state: 'waiting' });
  });

  it('does not wait for a slow server for long', async () => {
    const { results, put } = setup();
    const done = vi.fn();
    void results.follow('a', () => true).then(done);
    put('a');
    await vi.advanceTimersByTimeAsync(RESULT_WITHIN_MS - 1);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledWith({ state: 'waiting' });
  });

  it('forgets a capture that could not be stored', async () => {
    const { results } = setup();
    const done = vi.fn();
    void results.follow('a', () => true).then(done);
    results.drop('a');
    await vi.advanceTimersByTimeAsync(RESULT_WITHIN_MS);
    expect(results.ids()).toEqual([]);
    expect(done).not.toHaveBeenCalled();
  });
});
