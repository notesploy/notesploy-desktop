import { describe, expect, it, vi } from 'vitest';
import {
  SETTINGS_READ_CHANNEL,
  SETTINGS_RUN_CHANNEL,
  SETTINGS_SET_CHANNEL,
  type DesktopSettings,
} from './desktop-settings';
import type { OfflineStatus } from './offline/offline-mode';
import {
  answerSettings,
  createSettingsService,
  type SettingsServiceOptions,
} from './settings-service';
import { createShortcutSetting } from './shortcut-setting';
import type { UpdateAnswer } from './updates';

const DEFAULT_KEYS = 'CommandOrControl+Alt+Shift+N';
const TAKEN = 'CommandOrControl+Shift+Space';
const OWN = 'CommandOrControl+Shift+K';

function setUp(overrides: Partial<SettingsServiceOptions> = {}) {
  const shortcut = createShortcutSetting({
    globalShortcut: {
      register: (keys) => keys !== TAKEN,
      unregister: () => {},
    },
    onTrigger: vi.fn(),
    read: () => undefined,
    write: vi.fn(),
    platform: 'win32',
  });
  const state = { copy: true, login: false, keep: true };
  const status: OfflineStatus = { offline: false, waiting: 0, attention: 0 };
  let finish: (complete: boolean) => void = () => {};
  const offline = {
    keepsCopy: () => state.copy,
    status: () => status,
    summary: () => ({
      notes: 200,
      bytes: 48_000_000,
      syncedAt: 1_000,
      canStore: state.copy,
    }),
    updateNow: vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    ),
  };
  const updates = {
    state: vi.fn((): DesktopSettings['update'] => ({
      state: 'current',
      version: null,
    })),
    check: vi.fn(async (): Promise<UpdateAnswer> => ({ state: 'current' })),
    install: vi.fn((): { ok: true } | { ok: false; message: string } => ({
      ok: true,
    })),
  };
  const loginItem = {
    isOn: () => state.login,
    set: vi.fn((on: boolean) => {
      state.login = on;
      return true;
    }),
  };
  const actions = {
    recordShortcut: vi.fn(),
    reviewChanges: vi.fn(),
    quickCapture: vi.fn(),
  };
  const onChange = vi.fn();
  const settings = createSettingsService({
    version: '0.9.0-beta.1',
    platform: 'win32',
    shortcut: () => shortcut,
    offline: () => offline,
    setKeepCopy: async (keep) => {
      state.copy = keep;
    },
    loginItem,
    keepRunning: () => state.keep,
    setKeepRunning: (keep) => {
      state.keep = keep;
    },
    updates,
    ...actions,
    onChange,
    ...overrides,
  });
  return {
    settings,
    state,
    status,
    offline,
    updates,
    loginItem,
    actions,
    onChange,
    finish: (complete: boolean) => finish(complete),
  };
}

describe('createSettingsService', () => {
  it('reads every value', () => {
    const { settings } = setUp();
    expect(settings.read()).toEqual({
      version: '0.9.0-beta.1',
      shortcut: {
        choice: DEFAULT_KEYS,
        label: 'Ctrl+Alt+Shift+N',
        works: true,
        choices: [
          { id: DEFAULT_KEYS, label: 'Ctrl+Alt+Shift+N' },
          { id: 'CommandOrControl+Alt+Shift+S', label: 'Ctrl+Alt+Shift+S' },
          { id: TAKEN, label: 'Ctrl+Shift+Space' },
          { id: 'CommandOrControl+Shift+F9', label: 'Ctrl+Shift+F9' },
          { id: 'off', label: 'Off' },
        ],
      },
      startAtLogin: false,
      keepRunning: true,
      offlineCopy: {
        on: true,
        available: true,
        notes: 200,
        bytes: 48_000_000,
        syncedAt: 1_000,
        updating: false,
        waiting: 0,
        attention: 0,
      },
      update: { state: 'current', version: null },
    });
  });

  it('has nothing to say before the app has started', async () => {
    const { settings, onChange } = setUp({ shortcut: () => undefined });
    expect(settings.read()).toBeNull();
    expect(await settings.run('quick-capture')).toMatchObject({ ok: false });
    settings.changed();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('offers nothing that this install cannot do', async () => {
    const { settings } = setUp({
      loginItem: undefined,
      keepRunning: () => null,
    });
    expect(settings.read()).toMatchObject({
      startAtLogin: null,
      keepRunning: null,
    });
    for (const name of ['startAtLogin', 'keepRunning']) {
      expect(await settings.set({ name, value: true })).toMatchObject({
        ok: false,
      });
    }
  });

  it('changes each setting and answers with the new values', async () => {
    const { settings, onChange } = setUp();
    settings.changed();
    onChange.mockClear();
    expect(await settings.set({ name: 'shortcut', value: OWN })).toMatchObject({
      ok: true,
      settings: {
        shortcut: { choice: OWN, label: 'Ctrl+Shift+K', works: true },
      },
    });
    for (const [name, value, expected] of [
      ['startAtLogin', true, { startAtLogin: true }],
      ['keepRunning', false, { keepRunning: false }],
      ['offlineCopy', false, { offlineCopy: { on: false, available: false } }],
    ] as const) {
      expect(await settings.set({ name, value })).toMatchObject({
        ok: true,
        settings: expected,
      });
    }
    expect(onChange).toHaveBeenCalledTimes(4);
    expect(onChange).toHaveBeenLastCalledWith(settings.read());
  });

  it('says when another app has the keys, and which ones still work', async () => {
    const { settings, onChange } = setUp();
    settings.changed();
    onChange.mockClear();
    expect(await settings.set({ name: 'shortcut', value: TAKEN })).toEqual({
      ok: false,
      message:
        'Another app already uses Ctrl+Shift+Space. The quick capture shortcut is still Ctrl+Alt+Shift+N.',
    });
    expect(settings.read()?.shortcut.choice).toBe(DEFAULT_KEYS);
    expect(onChange).not.toHaveBeenCalled();
    // Keys that every app needs are never taken.
    expect(
      await settings.set({ name: 'shortcut', value: 'CommandOrControl+C' }),
    ).toEqual({
      ok: false,
      message: 'Many apps use these keys themselves. Add Shift.',
    });
    expect(
      await settings.set({ name: 'shortcut', value: 'off' }),
    ).toMatchObject({ ok: true, settings: { shortcut: { label: 'Off' } } });
  });

  it('says when the computer did not take the login item', async () => {
    const { settings, loginItem } = setUp();
    loginItem.set.mockReturnValue(false);
    expect(
      await settings.set({ name: 'startAtLogin', value: true }),
    ).toMatchObject({ ok: false, message: expect.stringContaining('Startup') });
  });

  it('refuses what is not on the list, and survives an error', async () => {
    const { settings, actions } = setUp({
      setKeepCopy: async () => {
        throw new Error('EBUSY');
      },
    });
    for (const change of [null, 'shortcut', { name: 'version', value: 'x' }]) {
      expect(await settings.set(change)).toMatchObject({ ok: false });
    }
    expect(
      await settings.set({ name: 'offlineCopy', value: false }),
    ).toMatchObject({ ok: false });
    expect(await settings.run('quit')).toMatchObject({ ok: false });
    expect(actions.quickCapture).not.toHaveBeenCalled();
  });

  it('starts the things that have a window of their own', async () => {
    const { settings, actions } = setUp();
    for (const action of ['choose-shortcut', 'review-changes', 'quick-capture'])
      expect(await settings.run(action)).toMatchObject({ ok: true });
    expect(actions.recordShortcut).toHaveBeenCalledTimes(1);
    expect(actions.reviewChanges).toHaveBeenCalledTimes(1);
    expect(actions.quickCapture).toHaveBeenCalledTimes(1);
  });

  it('shows that the copy is being updated, and answers when it is done', async () => {
    const { settings, offline, onChange, finish } = setUp();
    const first = settings.run('update-offline-copy');
    const second = settings.run('update-offline-copy');
    expect(offline.updateNow).toHaveBeenCalledTimes(1);
    expect(onChange.mock.lastCall?.[0].offlineCopy.updating).toBe(true);
    finish(true);
    expect(await first).toMatchObject({
      ok: true,
      settings: { offlineCopy: { updating: false } },
    });
    expect(await second).toMatchObject({ ok: true });
    expect(onChange.mock.lastCall?.[0].offlineCopy.updating).toBe(false);
  });

  it('tells once that the update has ended, however often it was asked for', async () => {
    const onCopyUpdated = vi.fn();
    const { settings, finish } = setUp({ onCopyUpdated });
    const all = [
      settings.run('update-offline-copy'),
      settings.run('update-offline-copy'),
    ];
    finish(false);
    await Promise.all(all);
    expect(onCopyUpdated).toHaveBeenCalledExactlyOnceWith(false);
  });

  it.each([
    [false, 'You’re offline, and'],
    [true, 'Can’t reach Notesploy right now, and'],
  ])(
    'does not delete the only notes within reach (network up: %s)',
    async (networkUp, said) => {
      const { settings, state, status } = setUp();
      Object.assign(status, { offline: true, networkUp });
      const change = { name: 'offlineCopy', value: false };
      expect(await settings.set(change)).toEqual({
        ok: false,
        message: expect.stringContaining(said),
      });
      expect(state.copy).toBe(true);
      status.offline = false;
      expect(await settings.set(change)).toMatchObject({ ok: true });
      expect(state.copy).toBe(false);
    },
  );

  it('says why the copy was not updated', async () => {
    const { settings, state, status, finish } = setUp();
    const update = async () => {
      const reply = settings.run('update-offline-copy');
      finish(false);
      const answer = await reply;
      return answer.ok ? '' : answer.message;
    };
    expect(await update()).toContain('try again by itself');
    Object.assign(status, { offline: true, networkUp: false });
    expect(await update()).toContain('You’re offline');
    status.networkUp = true;
    expect(await update()).toContain('Can’t reach Notesploy');
    state.copy = false;
    expect(await settings.run('update-offline-copy')).toMatchObject({
      ok: false,
      message: expect.stringContaining('turned off'),
    });
  });

  it('checks for updates and installs them', async () => {
    const { settings, updates } = setUp();
    expect(await settings.run('check-for-updates')).toMatchObject({ ok: true });
    updates.check.mockResolvedValue({ state: 'unknown' });
    expect(await settings.run('check-for-updates')).toMatchObject({
      ok: false,
      message: expect.stringContaining('connection'),
    });
    expect(await settings.run('install-update')).toMatchObject({ ok: true });
    const newest = {
      ok: false as const,
      message: 'You have the newest version.',
    };
    updates.install.mockReturnValue(newest);
    expect(await settings.run('install-update')).toEqual(newest);
  });

  it('tells about a change once', () => {
    const { settings, status, onChange } = setUp();
    settings.changed();
    settings.changed();
    expect(onChange).toHaveBeenCalledTimes(1);
    status.waiting = 1;
    settings.changed();
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});

describe('answerSettings', () => {
  it('answers only the pages of the app', async () => {
    const { settings, actions, state } = setUp();
    const handlers = new Map<
      string,
      (event: { own: boolean }, value: unknown) => unknown
    >();
    answerSettings<{ own: boolean }>({
      ipcMain: {
        handle: (channel, listener) => handlers.set(channel, listener),
      },
      isFromApp: (event) => event.own,
      settings,
    });
    const send = (own: boolean, channel: string, value?: unknown) =>
      handlers.get(channel)?.({ own }, value);
    expect(send(false, SETTINGS_READ_CHANNEL)).toBeNull();
    const change = { name: 'keepRunning', value: false };
    expect(await send(false, SETTINGS_SET_CHANNEL, change)).toMatchObject({
      ok: false,
    });
    expect(
      await send(false, SETTINGS_RUN_CHANNEL, 'quick-capture'),
    ).toMatchObject({ ok: false });
    expect(state.keep).toBe(true);
    expect(actions.quickCapture).not.toHaveBeenCalled();

    expect(send(true, SETTINGS_READ_CHANNEL)).toEqual(settings.read());
    expect(await send(true, SETTINGS_SET_CHANNEL, change)).toMatchObject({
      ok: true,
    });
    await send(true, SETTINGS_RUN_CHANNEL, 'quick-capture');
    expect(state.keep).toBe(false);
    expect(actions.quickCapture).toHaveBeenCalledTimes(1);
  });
});
