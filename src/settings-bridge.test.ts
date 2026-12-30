import { describe, expect, it, vi } from 'vitest';
import {
  SETTINGS_CHANGED_CHANNEL,
  SETTINGS_READ_CHANNEL,
  SETTINGS_RUN_CHANNEL,
  SETTINGS_SET_CHANNEL,
  type DesktopSettings,
} from './desktop-settings';
import {
  createSettingsBridge,
  parseDesktopAction,
  parseSettingChange,
} from './settings-bridge';

describe('parseSettingChange', () => {
  it.each([
    { name: 'shortcut', value: 'CommandOrControl+Shift+K' },
    { name: 'startAtLogin', value: true },
    { name: 'keepRunning', value: false },
    { name: 'offlineCopy', value: true },
  ])('accepts %o', (change) => {
    expect(parseSettingChange(change)).toEqual(change);
  });

  it.each([
    undefined,
    null,
    'shortcut',
    [],
    ['shortcut', 'off'],
    {},
    { name: 'shortcut' },
    { name: 'shortcut', value: 1 },
    { name: 'shortcut', value: 'x'.repeat(65) },
    { name: 'startAtLogin', value: 'true' },
    { name: 'keepRunning', value: 1 },
    { name: 'offlineCopy', value: null },
    { name: 'offlineCopy', value: true, path: 'C:\\' },
    { name: 'version', value: '1.0.0' },
    { name: 'constructor', value: true },
  ])('refuses %o', (change) => {
    expect(parseSettingChange(change)).toBeUndefined();
  });
});

describe('parseDesktopAction', () => {
  it('knows the actions on the list and no others', () => {
    expect(parseDesktopAction('review-changes')).toBe('review-changes');
    for (const value of ['quit', '', undefined, ['quick-capture'], {}]) {
      expect(parseDesktopAction(value)).toBeUndefined();
    }
  });
});

describe('createSettingsBridge', () => {
  function setUp() {
    const listeners = new Map<string, Set<(...args: never[]) => void>>();
    const ipc = {
      invoke: vi.fn(async (channel: string, _value?: unknown) => channel),
      on: (channel: string, listener: (...args: never[]) => void) => {
        const all = listeners.get(channel) ?? new Set();
        listeners.set(channel, all.add(listener));
      },
      removeListener: (channel: string, listener: (...args: never[]) => void) =>
        void listeners.get(channel)?.delete(listener),
    };
    const send = (settings: Partial<DesktopSettings>) => {
      for (const listener of listeners.get(SETTINGS_CHANGED_CHANNEL) ?? []) {
        listener({ sender: 'secret' } as never, settings as never);
      }
    };
    return { bridge: createSettingsBridge(ipc), ipc, send };
  }

  it('asks the main process and passes only what it has checked', async () => {
    const { bridge, ipc } = setUp();
    expect(await bridge.read()).toBe(SETTINGS_READ_CHANNEL);
    const change = { name: 'keepRunning', value: false } as const;
    expect(await bridge.set(change)).toBe(SETTINGS_SET_CHANNEL);
    expect(ipc.invoke).toHaveBeenLastCalledWith(SETTINGS_SET_CHANNEL, change);
    expect(await bridge.run('quick-capture')).toBe(SETTINGS_RUN_CHANNEL);
    ipc.invoke.mockClear();
    expect(await bridge.run('quit' as never)).toMatchObject({ ok: false });
    expect(await bridge.set({ name: 'x' } as never)).toMatchObject({
      ok: false,
    });
    expect(ipc.invoke).not.toHaveBeenCalled();
  });

  it('hands on new values, without the event, until it is stopped', () => {
    const { bridge, send } = setUp();
    const listener = vi.fn();
    const stop = bridge.onChange(listener);
    send({ version: '1.0.0' });
    expect(listener).toHaveBeenCalledExactlyOnceWith({ version: '1.0.0' });
    stop();
    send({ version: '1.0.1' });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(() => bridge.onChange('nothing' as never)()).not.toThrow();
  });
});
