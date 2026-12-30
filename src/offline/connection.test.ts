import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createConnection,
  PATIENT_PROBE_MS,
  QUICK_PROBE_MS,
} from './connection';

const SECOND = 1_000;

function setup({ random = 0.5 } = {}) {
  const started = Date.now();
  const network = { reachable: false };
  const changes: boolean[] = [];
  /** When each probe was made, in seconds from the start. */
  const probes: number[] = [];
  const probe = vi.fn(async (_limitMs: number, _signal: AbortSignal) => {
    probes.push(Math.round((Date.now() - started) / 100) / 10);
    return network.reachable;
  });
  const onChange = vi.fn((online: boolean) => {
    changes.push(online);
  });
  const onRetryPlanned = vi.fn();
  const connection = createConnection({
    probe,
    onChange,
    onRetryPlanned,
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    random: () => random,
    now: () => Date.now(),
  });
  return {
    connection,
    network,
    changes,
    probes,
    probe,
    onChange,
    onRetryPlanned,
  };
}

const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * SECOND);

describe('createConnection', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('goes offline on one failed request and back only on a real answer', async () => {
    const { connection, network, changes, probes } = setup();
    connection.lost();
    expect(connection.isOnline()).toBe(false);
    // One dropped request is not proof: the first probe decides.
    expect(connection.isConfirmedOffline()).toBe(false);
    await pass(0);
    expect(connection.isConfirmedOffline()).toBe(true);
    expect(probes).toEqual([0]);

    network.reachable = true;
    expect(connection.isOnline()).toBe(false);
    await pass(3);
    expect(connection.isOnline()).toBe(true);
    expect(connection.isConfirmedOffline()).toBe(false);
    expect(changes).toEqual([false, true]);
  });

  it('reports one loss, however many requests fail together', async () => {
    const { connection, changes, probe } = setup();
    connection.lost();
    connection.lost();
    await pass(0);
    connection.lost();
    expect(changes).toEqual([false]);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('asks less and less often, but at least once a minute', async () => {
    const { connection, probes } = setup();
    connection.lost();
    await pass(300);
    expect(probes).toEqual([0, 3, 9, 21, 45, 93, 153, 213, 273]);
  });

  it.each([
    [0, 2.4],
    [1, 3.6],
  ])('spreads the first retry (random %d: %d s)', async (random, expected) => {
    const { connection, probes } = setup({ random });
    connection.lost();
    await pass(5);
    expect(probes).toEqual([0, expected]);
  });

  it('says when it will ask again', async () => {
    const { connection, network, probe, onRetryPlanned } = setup();
    expect(connection.nextTryAt()).toBeUndefined();
    connection.lost();
    // Asking right now.
    expect(connection.nextTryAt()).toBeUndefined();
    await pass(0);
    expect(onRetryPlanned).toHaveBeenCalledTimes(1);
    expect(connection.nextTryAt()).toBe(Date.now() + 3 * SECOND);
    probe.mockImplementationOnce(() => new Promise(() => {}));
    await pass(3);
    expect(connection.nextTryAt()).toBeUndefined();
    network.reachable = true;
    await connection.hint();
    expect(connection.isOnline()).toBe(true);
    expect(connection.nextTryAt()).toBeUndefined();
  });

  it('counts a probe that fails like one without an answer', async () => {
    const { connection, network, probe } = setup();
    probe.mockRejectedValueOnce(new Error('timeout'));
    connection.lost();
    await pass(0);
    expect(connection.isConfirmedOffline()).toBe(true);
    network.reachable = true;
    await pass(3);
    expect(connection.isOnline()).toBe(true);
  });

  it('shares a slow probe between everyone who asks meanwhile', async () => {
    const { connection, network, changes, probe } = setup();
    connection.lost();
    await pass(0);
    let answer = (_reached: boolean) => {};
    probe.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const asked = [connection.check(), connection.check()];
    // The planned retry comes due while the probe is still on its way.
    await pass(10);
    expect(probe).toHaveBeenCalledTimes(2);

    network.reachable = true;
    answer(true);
    await Promise.all(asked);
    expect(changes).toEqual([false, true]);
    // The planned retry has nothing left to do.
    await pass(600);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not flicker on a network that lets only the probe through', async () => {
    const { connection, network, onChange, probes } = setup();
    network.reachable = true;
    // Coming back starts a request that fails at once, inside the callback itself.
    let losses = 0;
    onChange.mockImplementation((online) => {
      if (online && ++losses < 50) connection.lost();
    });
    connection.lost();
    await pass(200);
    expect(probes).toEqual([0, 3, 9, 21, 45, 93, 153]);
    // It is waiting for the next try, not stuck.
    expect(connection.isOnline()).toBe(false);
    expect(vi.getTimerCount()).toBe(1);

    onChange.mockImplementation(() => {});
    await pass(60);
    expect(connection.isOnline()).toBe(true);
  });

  it('starts over with short waits after a steady minute', async () => {
    const { connection, network, probes } = setup();
    connection.lost();
    await pass(93);
    network.reachable = true;
    await pass(60);
    expect(connection.isOnline()).toBe(true);

    await pass(60);
    network.reachable = false;
    probes.length = 0;
    connection.lost();
    await pass(9);
    expect(probes).toEqual([213, 216, 222]);
  });

  it('is quick to decide, and patient once it is offline', async () => {
    const { connection, probe } = setup();
    connection.lost();
    await pass(10);
    expect(probe.mock.calls.map(([limit]) => limit)).toEqual([
      QUICK_PROBE_MS,
      PATIENT_PROBE_MS,
      PATIENT_PROBE_MS,
    ]);
  });

  describe('when there is reason to believe that the network is back', () => {
    it('asks at once, and often again if that was too early', async () => {
      const { connection, probes } = setup();
      connection.lost();
      await pass(100);
      probes.length = 0;
      await connection.hint();
      await pass(10);
      expect(probes).toEqual([100, 103, 109]);
    });

    it('does not wait for a question that hangs in the old network', async () => {
      const { connection, network, probe, changes } = setup();
      connection.lost();
      await pass(0);
      let signal: AbortSignal | undefined;
      probe.mockImplementationOnce((_limit, given) => {
        signal = given;
        return new Promise((_resolve, reject) =>
          given.addEventListener('abort', () => reject(new Error('aborted'))),
        );
      });
      const waiting = connection.check();
      network.reachable = true;
      await connection.hint();
      expect(signal?.aborted).toBe(true);
      expect(connection.isOnline()).toBe(true);
      await waiting;
      await pass(600);
      expect(changes).toEqual([false, true]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('does nothing while online', async () => {
      const { connection, probe } = setup();
      await connection.hint();
      expect(probe).not.toHaveBeenCalled();
    });
  });

  describe('in doubt', () => {
    it('stays online when Notesploy answers', async () => {
      const { connection, network, changes } = setup();
      network.reachable = true;
      await connection.doubt();
      expect(connection.isOnline()).toBe(true);
      expect(changes).toEqual([]);
    });

    it('goes offline when it does not, after asking once for everyone', async () => {
      const { connection, changes } = setup();
      const asked = [connection.doubt(), connection.doubt()];
      expect(connection.isOnline()).toBe(true);
      await Promise.all(asked);
      expect(changes).toEqual([false]);
      expect(connection.isOnline()).toBe(false);
    });
  });

  it('learns how slow the network is, and forgets it again', async () => {
    const { connection, network, probe } = setup();
    network.reachable = true;
    const answerAfter = (seconds: number) =>
      probe.mockImplementationOnce(async () => {
        await new Promise((done) => setTimeout(done, seconds * SECOND));
        return true;
      });
    const limits = async (seconds: number) => {
      answerAfter(seconds);
      const asked = connection.doubt();
      await pass(seconds);
      await asked;
      return probe.mock.lastCall![0];
    };
    expect(await limits(5)).toBe(QUICK_PROBE_MS);
    expect(await limits(9)).toBe(10 * SECOND);
    expect(await limits(15)).toBe(18 * SECOND);
    // Never longer than the patient one.
    expect(await limits(1)).toBe(PATIENT_PROBE_MS);
    expect(await limits(1)).toBe(QUICK_PROBE_MS);
  });

  it('asks nothing while it is online', async () => {
    const { connection, probe } = setup();
    await connection.check();
    await pass(600);
    expect(probe).not.toHaveBeenCalled();
  });

  it('stays stopped when a probe was still running', async () => {
    const { connection } = setup();
    connection.lost();
    connection.stop();
    await pass(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
