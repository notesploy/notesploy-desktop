import { describe, expect, it, vi } from 'vitest';
import { buildAppMenuTemplate } from './menus';
import { shortcutLines } from './shortcut-list';

const CHOICE = 'CommandOrControl+Alt+Shift+N';

function lines(
  platform: NodeJS.Platform,
  quickCapture = { choice: CHOICE, works: true },
) {
  const menu = buildAppMenuTemplate({
    platform,
    isPackaged: true,
    appName: 'Notesploy',
    onPrint: vi.fn(),
    onQuickCapture: vi.fn(),
    onOfflineCopy: vi.fn(),
    onOpenSettings: vi.fn(),
    onBack: vi.fn(),
    onForward: vi.fn(),
    onReload: vi.fn(),
    onFind: vi.fn(),
    onFindNext: vi.fn(),
    onFindPrevious: vi.fn(),
    onZoom: vi.fn(),
    onOpenLink: vi.fn(),
    onKeyboardShortcuts: vi.fn(),
    onSendFeedback: vi.fn(),
  });
  return shortcutLines({ platform, menu, quickCapture });
}

describe('shortcutLines', () => {
  it('lists the keys of the menu that Windows does not show', () => {
    const list = lines('win32');
    expect(list[0]).toBe('Quick capture from any app: Ctrl+Alt+Shift+N');
    for (const line of [
      'Quick capture: Ctrl+N',
      'Offline copy: Ctrl+Shift+O',
      'Settings: Ctrl+,',
      'Print: Ctrl+P',
      'Back: Alt+Left',
      'Find in page: Ctrl+F',
      'Reload: Ctrl+R or F5',
      'Force reload: Ctrl+Shift+R',
      'Find next: Ctrl+G or F3',
      'Find previous: Ctrl+Shift+G or Shift+F3',
      'Actual size: Ctrl+0',
      'Open a link in a new window: Ctrl+click',
      'Full screen: F11',
      'Close the window: Ctrl+W',
    ]) {
      expect(list).toContain(line);
    }
    expect(list.join('\n')).not.toContain('Quit');
  });

  it('names nothing twice', () => {
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      const labels = lines(platform).map((line) => line.split(': ')[0]);
      expect(new Set(labels).size).toBe(labels.length);
    }
  });

  it('uses the keys of the system', () => {
    expect(lines('darwin')).toEqual(
      expect.arrayContaining([
        'Quick capture from any app: Cmd+Option+Shift+N',
        'Settings: Cmd+,',
        'Quit Notesploy: Cmd+Q',
        'Reload: Cmd+R',
        'Find next: Cmd+G',
        'Open a link in a new window: Cmd+click',
      ]),
    );
    expect(lines('linux')).toContain('Quit Notesploy: Ctrl+Q');
  });

  it('says when the quick capture shortcut is off or taken', () => {
    expect(lines('win32', { choice: 'off', works: true })[0]).toBe(
      'Quick capture from any app: off',
    );
    expect(lines('win32', { choice: CHOICE, works: false })[0]).toContain(
      'another app has these keys',
    );
  });
});
