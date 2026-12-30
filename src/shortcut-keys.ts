// Which keys can be the quick capture shortcut, and how they are written. Used by the main process
// and by the small window that records them, so both always agree. Electron-free.
//
// The shortcut works in every app, so a combination is taken away from all of them. That rules out
// the ones people type or edit with.

/** The parts an accelerator is made of here, in the order they are stored. */
const PATTERN =
  /^(?:(CommandOrControl)\+)?(?:(Control)\+)?(?:(Alt)\+)?(?:(Shift)\+)?([A-Z]|[0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Space)$/;

// Used everywhere for paste, redo and reload, or by Notesploy itself.
const NEEDED = new Set(
  ['V', 'Z', 'R', 'O'].map((key) => `CommandOrControl+Shift+${key}`),
);
// Screenshots and signing out.
const NEEDED_ON_MAC = new Set(
  ['3', '4', '5', 'Q'].map((key) => `CommandOrControl+Shift+${key}`),
);

export type KeysCheck = { ok: true } | { ok: false; message: string };

const refuse = (message: string): KeysCheck => ({ ok: false, message });

/** Whether these keys can be the shortcut. If not, the message says what to change. */
export function checkShortcut(
  accelerator: string,
  platform: NodeJS.Platform,
): KeysCheck {
  const isMac = platform === 'darwin';
  const match = PATTERN.exec(accelerator);
  // Elsewhere, Control and CommandOrControl are the same key.
  if (!match || (match[2] !== undefined && !isMac)) {
    return refuse('Use a letter, a number, Space or a function key.');
  }
  const [, main, control, alt, shift, key] = match;
  const isFunctionKey = /^F\d+$/.test(key);
  if (!main && !control && !alt) {
    return refuse(isMac ? 'Add Cmd, Option or Ctrl.' : 'Add Ctrl or Alt.');
  }
  if (alt && !isFunctionKey) {
    if (isMac && !main && !control) {
      return refuse('This types a character. Add Cmd.');
    }
    // Ctrl+Alt is AltGr on many keyboards.
    if (!isMac && main && !shift) {
      return refuse('This types a character on some keyboards. Add Shift.');
    }
  }
  const modifiers = [main, control, alt, shift].filter(Boolean).length;
  const isRarelyUsed = isFunctionKey && Number(key.slice(1)) >= 6;
  if (modifiers < 2 && !isRarelyUsed) {
    return refuse('Many apps use these keys themselves. Add Shift.');
  }
  if (NEEDED.has(accelerator) || (isMac && NEEDED_ON_MAC.has(accelerator))) {
    return refuse('Many apps use these keys themselves. Try others.');
  }
  return { ok: true };
}

/** An accelerator as it is written on the keyboard, for example 'Ctrl+Alt+Shift+N'. */
export function keysLabel(
  accelerator: string,
  platform: NodeJS.Platform,
): string {
  const isMac = platform === 'darwin';
  const names: Record<string, string> = {
    CommandOrControl: isMac ? 'Cmd' : 'Ctrl',
    CmdOrCtrl: isMac ? 'Cmd' : 'Ctrl',
    Control: 'Ctrl',
    Alt: isMac ? 'Option' : 'Alt',
    '=': 'Plus',
    '-': 'Minus',
  };
  return accelerator
    .split('+')
    .map((part) => names[part] ?? part)
    .join('+');
}

export interface PressedKeys {
  /**
   * The key itself, whatever character it makes together with the others. Letters and numbers
   * follow the keyboard layout, as they do in an accelerator.
   */
  keyCode: number;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

// Shift, Ctrl, Alt, the Windows or Cmd keys, and AltGr.
const MODIFIER_CODES = new Set([16, 17, 18, 91, 92, 93, 224, 225]);

function keyName(code: number): string | undefined {
  // The codes of letters and numbers are those of their capital characters.
  if ((code >= 65 && code <= 90) || (code >= 48 && code <= 57)) {
    return String.fromCharCode(code);
  }
  if (code >= 112 && code <= 135) return `F${code - 111}`;
  return code === 32 ? 'Space' : undefined;
}

export interface ReadKeys {
  /** What is held down so far, for example 'Ctrl+Shift+…'. */
  label: string;
  /** Set once a whole combination was pressed that can be the shortcut. */
  accelerator?: string;
  /** Why this combination cannot be the shortcut. */
  message?: string;
}

/** Reads what was pressed in the window that records the shortcut. */
export function readKeys(
  pressed: PressedKeys,
  platform: NodeJS.Platform,
): ReadKeys {
  const isMac = platform === 'darwin';
  const isMain = isMac ? pressed.metaKey : pressed.ctrlKey;
  const modifiers = [
    ...(isMain ? ['CommandOrControl'] : []),
    ...(isMac && pressed.ctrlKey ? ['Control'] : []),
    ...(pressed.altKey ? ['Alt'] : []),
    ...(pressed.shiftKey ? ['Shift'] : []),
  ];
  const label = (key: string) =>
    keysLabel([...modifiers, key].join('+'), platform);
  if (MODIFIER_CODES.has(pressed.keyCode)) return { label: label('…') };
  const key = keyName(pressed.keyCode);
  if (!isMac && pressed.metaKey) {
    return {
      label: label(key ?? '…'),
      message:
        platform === 'win32'
          ? 'Windows keeps the Windows key for itself. Use Ctrl or Alt.'
          : 'Use Ctrl or Alt instead of the Super key.',
    };
  }
  const accelerator = [...modifiers, key ?? ''].join('+');
  const check = checkShortcut(accelerator, platform);
  if (!check.ok) return { label: label(key ?? '…'), message: check.message };
  return { label: label(key!), accelerator };
}
