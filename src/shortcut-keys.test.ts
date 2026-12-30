import { describe, expect, it } from 'vitest';
import {
  checkShortcut,
  keysLabel,
  readKeys,
  type PressedKeys,
} from './shortcut-keys';
import { SHORTCUT_CHOICES, SHORTCUT_OFF } from './shortcut-setting';

const PLATFORMS = ['win32', 'darwin', 'linux'] as const;

function press(code: string | number, keys = ''): PressedKeys {
  return {
    keyCode: typeof code === 'number' ? code : code.charCodeAt(0),
    ctrlKey: keys.includes('ctrl'),
    altKey: keys.includes('alt'),
    shiftKey: keys.includes('shift'),
    metaKey: keys.includes('meta'),
  };
}

describe('checkShortcut', () => {
  it.each(PLATFORMS)('accepts every combination on the list on %s', (os) => {
    for (const choice of SHORTCUT_CHOICES) {
      if (choice === SHORTCUT_OFF) continue;
      expect(checkShortcut(choice, os)).toEqual({ ok: true });
    }
  });

  it.each([
    ['CommandOrControl+Shift+K', 'win32'],
    ['CommandOrControl+Alt+Shift+7', 'win32'],
    ['CommandOrControl+Alt+F2', 'linux'],
    ['Alt+Shift+N', 'win32'],
    ['CommandOrControl+F9', 'win32'],
    ['Alt+F12', 'linux'],
    ['CommandOrControl+Alt+N', 'darwin'],
    ['CommandOrControl+Control+N', 'darwin'],
  ] as const)('accepts %s on %s', (keys, os) => {
    expect(checkShortcut(keys, os)).toEqual({ ok: true });
  });

  it.each([
    // Typing and editing everywhere would stop working.
    ['N', 'win32', 'Add Ctrl or Alt.'],
    ['Shift+N', 'linux', 'Add Ctrl or Alt.'],
    ['Shift+F9', 'darwin', 'Add Cmd, Option or Ctrl.'],
    [
      'CommandOrControl+Alt+N',
      'win32',
      'This types a character on some keyboards. Add Shift.',
    ],
    ['Alt+Shift+N', 'darwin', 'This types a character. Add Cmd.'],
    [
      'CommandOrControl+C',
      'win32',
      'Many apps use these keys themselves. Add Shift.',
    ],
    ['Alt+F4', 'win32', 'Many apps use these keys themselves. Add Shift.'],
    [
      'CommandOrControl+Space',
      'darwin',
      'Many apps use these keys themselves. Add Shift.',
    ],
    [
      'CommandOrControl+Shift+V',
      'linux',
      'Many apps use these keys themselves. Try others.',
    ],
    [
      'CommandOrControl+Shift+4',
      'darwin',
      'Many apps use these keys themselves. Try others.',
    ],
  ] as const)('refuses %s on %s', (keys, os, message) => {
    expect(checkShortcut(keys, os)).toEqual({ ok: false, message });
  });

  it.each([
    '',
    'off',
    'CommandOrControl+Shift+',
    'CommandOrControl+Shift+Left',
    'CommandOrControl+Shift+Escape',
    'Shift+CommandOrControl+K',
    'CommandOrControl+Shift+K+L',
    'CommandOrControl+Shift+k',
    'CommandOrControl+Shift+F25',
    'Super+Shift+K',
    'CommandOrControl+Control+K',
    'CommandOrControl+Shift+K\n',
  ])('refuses %j, which is no combination it knows', (keys) => {
    expect(checkShortcut(keys, 'win32').ok).toBe(false);
  });
});

describe('readKeys', () => {
  it('shows what is held down before the last key comes', () => {
    expect(readKeys(press(17, 'ctrl'), 'win32')).toEqual({ label: 'Ctrl+…' });
    expect(readKeys(press(16, 'ctrl shift'), 'win32')).toEqual({
      label: 'Ctrl+Shift+…',
    });
    expect(readKeys(press(93, 'meta alt'), 'darwin')).toEqual({
      label: 'Cmd+Option+…',
    });
  });

  it('gives the keys on the list the same name as the list does', () => {
    expect(readKeys(press('N', 'ctrl alt shift'), 'win32').accelerator).toBe(
      SHORTCUT_CHOICES[0],
    );
    expect(readKeys(press('N', 'meta alt shift'), 'darwin').accelerator).toBe(
      SHORTCUT_CHOICES[0],
    );
    expect(readKeys(press(32, 'ctrl shift'), 'linux').accelerator).toBe(
      'CommandOrControl+Shift+Space',
    );
    expect(readKeys(press(120, 'ctrl shift'), 'linux').accelerator).toBe(
      'CommandOrControl+Shift+F9',
    );
  });

  it('tells Ctrl and Cmd apart on the Mac', () => {
    expect(readKeys(press('K', 'meta ctrl'), 'darwin')).toEqual({
      label: 'Cmd+Ctrl+K',
      accelerator: 'CommandOrControl+Control+K',
    });
  });

  it('says why a combination cannot be used', () => {
    expect(readKeys(press('N', 'ctrl alt'), 'win32')).toEqual({
      label: 'Ctrl+Alt+N',
      message: 'This types a character on some keyboards. Add Shift.',
    });
    // An arrow.
    expect(readKeys(press(37, 'ctrl shift'), 'win32')).toEqual({
      label: 'Ctrl+Shift+…',
      message: 'Use a letter, a number, Space or a function key.',
    });
    expect(readKeys(press('N', 'meta shift'), 'win32').message).toContain(
      'Windows key',
    );
  });
});

describe('keysLabel', () => {
  it.each([
    ['CmdOrCtrl+Shift+O', 'win32', 'Ctrl+Shift+O'],
    ['CmdOrCtrl+=', 'linux', 'Ctrl+Plus'],
    ['CmdOrCtrl+-', 'darwin', 'Cmd+Minus'],
    ['Alt+Left', 'win32', 'Alt+Left'],
    ['CommandOrControl+Control+K', 'darwin', 'Cmd+Ctrl+K'],
  ] as const)('writes %s on %s as %s', (keys, os, label) => {
    expect(keysLabel(keys, os)).toBe(label);
  });
});
