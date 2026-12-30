import { describe, expect, it, vi } from 'vitest';
import { QUICK_CAPTURE_ACCELERATOR } from './quick-capture';
import {
  createShortcutSetting,
  SHORTCUT_CHOICES,
  shortcutChoices,
  SHORTCUT_OFF,
  shortcutLabel,
} from './shortcut-setting';

const [, OTHER, THIRD] = SHORTCUT_CHOICES;
const OWN = 'CommandOrControl+Shift+K';

function setUp({ stored, taken = [] }: { stored?: string; taken?: string[] }) {
  const held = new Set<string>();
  const ownedByOthers = new Set(taken);
  const write = vi.fn();
  const setting = createShortcutSetting({
    globalShortcut: {
      register: (keys) => {
        if (ownedByOthers.has(keys) || held.has(keys)) return false;
        held.add(keys);
        return true;
      },
      unregister: (keys) => void held.delete(keys),
    },
    onTrigger: vi.fn(),
    read: () => stored,
    write,
    platform: 'win32',
  });
  return { setting, held, ownedByOthers, write };
}

describe('createShortcutSetting', () => {
  it.each([undefined, '', 'CommandOrControl+C'])(
    'uses the default when %s is stored',
    (stored) => {
      const { setting, held } = setUp({ stored });
      expect(setting.choice()).toBe(QUICK_CAPTURE_ACCELERATOR);
      expect(setting.isWorking()).toBe(true);
      expect([...held]).toEqual([QUICK_CAPTURE_ACCELERATOR]);
    },
  );

  it('uses the stored keys', () => {
    const { setting, held } = setUp({ stored: OTHER });
    expect(setting.choice()).toBe(OTHER);
    expect([...held]).toEqual([OTHER]);
  });

  it('changes the keys, gives the old ones back and remembers the choice', () => {
    const { setting, held, write } = setUp({});
    expect(setting.choose(OTHER)).toBe(true);
    expect([...held]).toEqual([OTHER]);
    expect(setting.choice()).toBe(OTHER);
    expect(write).toHaveBeenCalledExactlyOnceWith(OTHER);
  });

  it('keeps the old keys when another app has the new ones', () => {
    const { setting, held, write } = setUp({ taken: [OTHER] });
    expect(setting.choose(OTHER)).toBe(false);
    expect([...held]).toEqual([QUICK_CAPTURE_ACCELERATOR]);
    expect(setting.choice()).toBe(QUICK_CAPTURE_ACCELERATOR);
    expect(setting.isWorking()).toBe(true);
    expect(write).not.toHaveBeenCalled();
  });

  it('says when the keys do not work, and takes others or the same ones later', () => {
    const taken = [QUICK_CAPTURE_ACCELERATOR];
    const { setting, held, ownedByOthers } = setUp({ taken });
    expect(setting.isWorking()).toBe(false);
    expect(setting.choose(QUICK_CAPTURE_ACCELERATOR)).toBe(false);
    ownedByOthers.clear();
    expect(setting.choose(QUICK_CAPTURE_ACCELERATOR)).toBe(true);
    expect(setting.isWorking()).toBe(true);
    expect(setting.choose(THIRD)).toBe(true);
    expect([...held]).toEqual([THIRD]);
  });

  it('can be switched off and on again', () => {
    const { setting, held } = setUp({});
    expect(setting.choose(SHORTCUT_OFF)).toBe(true);
    expect(held.size).toBe(0);
    expect(setting.isWorking()).toBe(true);
    expect(setting.choose(QUICK_CAPTURE_ACCELERATOR)).toBe(true);
    expect([...held]).toEqual([QUICK_CAPTURE_ACCELERATOR]);
  });

  it('stays off after a restart', () => {
    const { setting, held } = setUp({ stored: SHORTCUT_OFF });
    expect(setting.choice()).toBe(SHORTCUT_OFF);
    expect(held.size).toBe(0);
  });

  it('takes any safe keys, also after a restart', () => {
    const { setting, held, write } = setUp({});
    expect(setting.choose(OWN)).toBe(true);
    expect([...held]).toEqual([OWN]);
    expect(write).toHaveBeenCalledExactlyOnceWith(OWN);
    expect(setUp({ stored: OWN }).setting.choice()).toBe(OWN);
  });

  it('knows which keys are free without changing anything', () => {
    const { setting, held, write } = setUp({ taken: [OTHER] });
    expect(setting.isFree(OWN)).toBe(true);
    expect(setting.isFree(OTHER)).toBe(false);
    expect(setting.isFree('CommandOrControl+C')).toBe(false);
    // Its own.
    expect(setting.isFree(QUICK_CAPTURE_ACCELERATOR)).toBe(true);
    expect([...held]).toEqual([QUICK_CAPTURE_ACCELERATOR]);
    expect(write).not.toHaveBeenCalled();
  });

  it('lets go of the keys while new ones are recorded', () => {
    const { setting, held } = setUp({});
    setting.pause();
    expect(held.size).toBe(0);
    expect(setting.isWorking()).toBe(true);
    expect(setting.isFree(QUICK_CAPTURE_ACCELERATOR)).toBe(true);
    expect(held.size).toBe(0);
    setting.resume();
    expect([...held]).toEqual([QUICK_CAPTURE_ACCELERATOR]);
  });

  it.each([OWN, QUICK_CAPTURE_ACCELERATOR])(
    'holds %s when it is chosen during the pause',
    (keys) => {
      const { setting, held } = setUp({});
      setting.pause();
      expect(setting.choose(keys)).toBe(true);
      setting.resume();
      expect([...held]).toEqual([keys]);
      expect(setting.isWorking()).toBe(true);
    },
  );

  it('says so when another app took the keys during the pause', () => {
    const { setting, ownedByOthers } = setUp({});
    setting.pause();
    ownedByOthers.add(QUICK_CAPTURE_ACCELERATOR);
    setting.resume();
    expect(setting.isWorking()).toBe(false);
  });

  it('refuses keys that other apps need and lets go of its own at the end', () => {
    const { setting, held } = setUp({});
    expect(setting.choose('CommandOrControl+C')).toBe(false);
    setting.unregister();
    expect(held.size).toBe(0);
  });
});

describe('shortcutChoices', () => {
  it('adds the keys the user recorded', () => {
    expect(shortcutChoices(SHORTCUT_OFF)).toEqual(SHORTCUT_CHOICES);
    expect(shortcutChoices(OWN)).toEqual([OWN, ...SHORTCUT_CHOICES]);
  });
});

describe('shortcutLabel', () => {
  it.each([
    [QUICK_CAPTURE_ACCELERATOR, 'win32', 'Ctrl+Alt+Shift+N'],
    [QUICK_CAPTURE_ACCELERATOR, 'darwin', 'Cmd+Option+Shift+N'],
    ['CommandOrControl+Shift+Space', 'linux', 'Ctrl+Shift+Space'],
    [SHORTCUT_OFF, 'win32', 'Off'],
  ] as const)('writes %s on %s as %s', (choice, platform, label) => {
    expect(shortcutLabel(choice, platform)).toBe(label);
  });
});
