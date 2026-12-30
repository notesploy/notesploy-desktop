import { describe, expect, it } from 'vitest';
import { connectionProblem, inTime, nextTry } from './connection-words';

describe('connectionProblem', () => {
  it('blames the network only when the system is sure that there is none', () => {
    expect(connectionProblem(false)).toBe('You’re offline');
    expect(connectionProblem(true)).toBe('Can’t reach Notesploy');
    // Nobody has said that there is a network.
    expect(connectionProblem(undefined)).toBe('You’re offline');
  });
});

describe('inTime', () => {
  it.each([
    [0, 'in 1 second'],
    [900, 'in 1 second'],
    [30_000, 'in 30 seconds'],
    [90_000, 'in 90 seconds'],
    [120_000, 'in 2 minutes'],
    [60 * 60_000, 'in 60 minutes'],
  ])('writes %i ms as %s', (ms, expected) => {
    expect(inTime(ms)).toBe(expected);
  });
});

describe('nextTry', () => {
  it('counts down, and says when a try is going on', () => {
    expect(nextTry(31_000, 1_000)).toBe('Next try in 30 seconds.');
    expect(nextTry(1_000, 1_000)).toBe('Trying now…');
    expect(nextTry(undefined, 1_000)).toBe('Trying now…');
  });
});
