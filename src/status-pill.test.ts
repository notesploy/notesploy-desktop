import { describe, expect, it } from 'vitest';
import { pillFor } from './status-pill';

const status = (offline: boolean, waiting = 0, attention = 0) =>
  pillFor({ offline, waiting, attention });

describe('pillFor', () => {
  it('shows nothing when everything is in order', () => {
    expect(status(false)).toBeUndefined();
  });

  it('says how much is waiting while offline', () => {
    expect(status(true)?.text).toBe('You’re offline');
    expect(status(true, 1)?.text).toBe('You’re offline · 1 change waiting');
    expect(status(true, 3)?.text).toBe('You’re offline · 3 changes waiting');
  });

  it('says that a decision has to wait for the connection', () => {
    expect(status(true, 2, 1)).toEqual({
      state: 'offline',
      text: 'You’re offline · 1 change needs your attention',
    });
  });

  it('asks for a sign-in when changes wait for one', () => {
    const waitingFor = (signInToSend: number) =>
      pillFor({ offline: false, waiting: 0, attention: 0, signInToSend })?.text;
    expect(waitingFor(3)).toBe('3 changes are waiting. Sign in to send them.');
    expect(waitingFor(1)).toBe('1 change is waiting. Sign in to send it.');
  });

  it('puts a decision before what sends itself', () => {
    expect(status(false, 2, 1)).toEqual({
      state: 'attention',
      text: '1 change needs your attention',
    });
    expect(status(false, 2)?.text).toBe('Sending 2 changes…');
  });
});
