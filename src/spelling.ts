import type { MenuItemConstructorOptions } from 'electron';

// The languages the spell checker uses, for the right-click menu of a text field. Windows and
// Linux only: macOS finds out the language by itself and has its own setting.

/** The parts of Electron's Session used here. It remembers the choice. */
export interface SpellingSession {
  readonly availableSpellCheckerLanguages: string[];
  getSpellCheckerLanguages(): string[];
  setSpellCheckerLanguages(languages: string[]): void;
}

const baseOf = (code: string) => code.toLowerCase().split('-')[0];

/**
 * The languages this person is likely to write in: the ones in use and the ones of the system. A
 * dialect without a dictionary of its own brings all dialects of its language.
 */
export function likelyLanguages(
  available: readonly string[],
  enabled: readonly string[],
  system: readonly string[],
): string[] {
  const likely = new Set(enabled.filter((code) => available.includes(code)));
  for (const code of system) {
    const exact = available.find(
      (one) => one.toLowerCase() === code.toLowerCase(),
    );
    const matches = exact
      ? [exact]
      : available.filter((one) => baseOf(one) === baseOf(code));
    for (const match of matches) likely.add(match);
  }
  return [...likely];
}

function nameOf(code: string): string {
  try {
    const names = new Intl.DisplayNames(['en'], { type: 'language' });
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

/** The items of the “Spelling” menu, or none where there is nothing to choose. */
export function spellingLanguageItems(
  platform: string,
  session: SpellingSession,
  systemLanguages: readonly string[],
): MenuItemConstructorOptions[] {
  if (platform === 'darwin') return [];
  const available = session.availableSpellCheckerLanguages;
  if (available.length === 0) return [];
  const enabled = session.getSpellCheckerLanguages();

  const item = (
    code: string,
  ): MenuItemConstructorOptions & { label: string } => {
    const isOn = enabled.includes(code);
    return {
      label: nameOf(code),
      type: 'checkbox',
      checked: isOn,
      // Without any language, nothing would say why there are no more red lines.
      enabled: !isOn || enabled.length > 1,
      click: () =>
        session.setSpellCheckerLanguages(
          isOn ? enabled.filter((one) => one !== code) : [...enabled, code],
        ),
    };
  };
  const byName = (codes: readonly string[]) =>
    codes.map(item).sort((one, other) => one.label.localeCompare(other.label));

  const likely = likelyLanguages(available, enabled, systemLanguages);
  const others = available.filter((code) => !likely.includes(code));
  return [
    ...byName(likely),
    ...(likely.length > 0 && others.length > 0
      ? [{ type: 'separator' as const }]
      : []),
    ...(others.length > 0
      ? [{ label: 'Other languages', submenu: byName(others) }]
      : []),
  ];
}
