import { describe, expect, it, vi } from 'vitest';
import { LOOK_AGAIN_MS, lookForTray } from './tray-support';

function setUp(...answers: (string | undefined)[]) {
  const run = vi.fn(async (_command: string, _args: readonly string[]) => {
    const answer = answers.shift();
    if (answer === undefined) throw new Error('ENOENT');
    return answer;
  });
  const onAnswer = vi.fn();
  const waits: number[] = [];
  const look = (platform: NodeJS.Platform = 'linux') =>
    lookForTray(
      {
        platform,
        run,
        setTimeout: (callback, ms) => {
          waits.push(ms);
          callback();
        },
      },
      onAnswer,
    );
  return { run, onAnswer, waits, look };
}

describe('lookForTray', () => {
  it.each(['win32', 'darwin'] as const)('asks nobody on %s', (platform) => {
    const { run, onAnswer, look } = setUp();
    // Without waiting: the tray icon is made right away.
    void look(platform);
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(true, true);
    expect(run).not.toHaveBeenCalled();
  });

  it('asks the session bus on Linux', async () => {
    const { run, onAnswer, look } = setUp('(true,)\n');
    await look();
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(true, true);
    expect(run.mock.calls[0][0]).toBe('gdbus');
    expect(run.mock.calls[0][1]).toContain('org.kde.StatusNotifierWatcher');
  });

  it('uses the other tool when the first one is missing', async () => {
    const reply = 'method return time=1.2\n   boolean true\n';
    const { run, onAnswer, look } = setUp(undefined, reply);
    await look();
    expect(run.mock.calls.map(([command]) => command)).toEqual([
      'gdbus',
      'dbus-send',
    ]);
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(true, true);
  });

  it('takes no answer for no tray, after a few more tries', async () => {
    const { onAnswer, waits, look } = setUp('(false,)');
    await look();
    expect(waits).toEqual(LOOK_AGAIN_MS);
    expect(onAnswer).toHaveBeenCalledTimes(LOOK_AGAIN_MS.length + 1);
    expect(onAnswer).toHaveBeenNthCalledWith(1, false, false);
    expect(onAnswer).toHaveBeenLastCalledWith(false, true);
  });

  it('finds a tray that comes a little later', async () => {
    const { onAnswer, look } = setUp('(false,)', '(true,)');
    await look();
    expect(onAnswer.mock.calls).toEqual([
      [false, false],
      [true, true],
    ]);
  });
});
