// Electron-free holder for notifications that are still on screen. Electron's Notification is
// garbage collected if nothing refers to it, and then its click handler never runs. The holder keeps
// each one until it closes, is clicked or fails, and caps how many it keeps.

export interface NotificationLike {
  once(event: 'close' | 'click' | 'failed', listener: () => void): unknown;
}

export const MAX_ACTIVE_NOTIFICATIONS = 50;

export function createActiveNotifications<N extends NotificationLike>(
  maxSize: number = MAX_ACTIVE_NOTIFICATIONS,
) {
  const active = new Set<N>();

  function release(notification: N): void {
    active.delete(notification);
  }

  return {
    // Holds the notification and wires its events. A click also runs onClick.
    hold(notification: N, onClick?: () => void): void {
      if (active.size >= maxSize) {
        // Sets keep insertion order, so the first entry is the oldest.
        const oldest = active.values().next().value;
        if (oldest) release(oldest);
      }
      active.add(notification);
      notification.once('close', () => release(notification));
      notification.once('failed', () => release(notification));
      notification.once('click', () => {
        release(notification);
        onClick?.();
      });
    },
    size: () => active.size,
    has: (notification: N) => active.has(notification),
  };
}
