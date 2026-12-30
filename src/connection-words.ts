// What people read when a connection is missing. The same two questions everywhere: is it their
// network or Notesploy, and when is the next try.

/** `false` from the system is certain, `true` only means that there is some network. */
export function connectionProblem(networkUp: boolean | undefined): string {
  return networkUp === true ? 'Can’t reach Notesploy' : 'You’re offline';
}

const count = (value: number, unit: string) =>
  `${value} ${unit}${value === 1 ? '' : 's'}`;

/** For example 'in 30 seconds' or 'in 2 minutes'. */
export function inTime(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  return seconds < 100
    ? `in ${count(seconds, 'second')}`
    : `in ${count(Math.round(seconds / 60), 'minute')}`;
}

/** Without a time, or once it has come, a try is going on. */
export function nextTry(at: number | undefined, now: number): string {
  return at !== undefined && at > now
    ? `Next try ${inTime(at - now)}.`
    : 'Trying now…';
}
