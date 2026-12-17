import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  createActiveNotifications,
  MAX_ACTIVE_NOTIFICATIONS,
  type NotificationLike,
} from './notifications';

// Stands in for electron's Notification: emits close, click and failed on demand.
class FakeNotification extends EventEmitter implements NotificationLike {}

describe('createActiveNotifications', () => {
  it('holds a notification until it closes', () => {
    const active = createActiveNotifications<FakeNotification>();
    const note = new FakeNotification();
    active.hold(note);
    expect(active.has(note)).toBe(true);
    note.emit('close');
    expect(active.has(note)).toBe(false);
    expect(active.size()).toBe(0);
  });

  it('releases a notification when it is clicked and runs the click handler', () => {
    const active = createActiveNotifications<FakeNotification>();
    const note = new FakeNotification();
    const onClick = vi.fn();
    active.hold(note, onClick);
    note.emit('click');
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(active.has(note)).toBe(false);
  });

  it('releases a notification whose delivery failed, where close may never fire', () => {
    const active = createActiveNotifications<FakeNotification>();
    const note = new FakeNotification();
    active.hold(note);
    note.emit('failed');
    expect(active.has(note)).toBe(false);
  });

  it('caps the number held and drops the oldest first', () => {
    const active = createActiveNotifications<FakeNotification>(3);
    const notes = Array.from({ length: 5 }, () => new FakeNotification());
    for (const note of notes) active.hold(note);
    expect(active.size()).toBe(3);
    expect(active.has(notes[0])).toBe(false);
    expect(active.has(notes[1])).toBe(false);
    expect(active.has(notes[2])).toBe(true);
    expect(active.has(notes[4])).toBe(true);
  });

  it('uses a default cap of MAX_ACTIVE_NOTIFICATIONS', () => {
    const active = createActiveNotifications<FakeNotification>();
    for (let i = 0; i < MAX_ACTIVE_NOTIFICATIONS + 10; i++) {
      active.hold(new FakeNotification());
    }
    expect(active.size()).toBe(MAX_ACTIVE_NOTIFICATIONS);
  });

  it('keeps the others when one notification is released', () => {
    const active = createActiveNotifications<FakeNotification>();
    const first = new FakeNotification();
    const second = new FakeNotification();
    active.hold(first);
    active.hold(second);
    first.emit('close');
    expect(active.has(second)).toBe(true);
    expect(active.size()).toBe(1);
  });
});
