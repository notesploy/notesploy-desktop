import type { MenuItemConstructorOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { likelyLanguages, spellingLanguageItems } from './spelling';

const AVAILABLE = ['de', 'en-GB', 'en-US', 'fr', 'pt-BR', 'pt-PT'];

function session(enabled: string[]) {
  const it = {
    availableSpellCheckerLanguages: AVAILABLE,
    enabled,
    getSpellCheckerLanguages: () => it.enabled,
    setSpellCheckerLanguages: vi.fn((languages: string[]) => {
      it.enabled = languages;
    }),
  };
  return it;
}

const labels = (items: MenuItemConstructorOptions[]) =>
  items.map((item) => item.label ?? item.type);

describe('likelyLanguages', () => {
  it.each([
    [['en-US'], ['en-US'], ['en-US']],
    [['en-US'], ['de-DE', 'en-US'], ['en-US', 'de']],
    // No dictionary for these dialects, so the person picks the closest one.
    [[], ['en-LK'], ['en-GB', 'en-US']],
    [[], ['pt-AO', 'si-LK'], ['pt-BR', 'pt-PT']],
    [['nl'], ['PT-br'], ['pt-BR']],
  ])('in use %j, system %j', (enabled, system, expected) => {
    expect(likelyLanguages(AVAILABLE, enabled, system)).toEqual(expected);
  });
});

describe('spellingLanguageItems', () => {
  it('has the likely languages first and all others in a menu of their own', () => {
    const items = spellingLanguageItems('win32', session(['en-US']), ['de-AT']);
    expect(labels(items)).toEqual([
      'American English',
      'German',
      'separator',
      'Other languages',
    ]);
    const [, , , others] = items;
    expect(labels(others.submenu as MenuItemConstructorOptions[])).toEqual([
      'Brazilian Portuguese',
      'British English',
      'European Portuguese',
      'French',
    ]);
  });

  it('adds a language and takes it away again', () => {
    const app = session(['en-US']);
    const press = (label: string) => {
      const items = spellingLanguageItems('linux', app, ['de']);
      const item = items.find((one) => one.label === label);
      const click = item?.click as (() => void) | undefined;
      click?.();
    };
    press('German');
    expect(app.enabled).toEqual(['en-US', 'de']);
    press('American English');
    expect(app.enabled).toEqual(['de']);
  });

  it('does not let the last one be taken away', () => {
    const [english, german] = spellingLanguageItems(
      'win32',
      session(['en-US']),
      ['de'],
    );
    expect(english).toMatchObject({ checked: true, enabled: false });
    expect(german).toMatchObject({ checked: false, enabled: true });
  });

  it('is empty on macOS and where there are no dictionaries', () => {
    expect(spellingLanguageItems('darwin', session(['de']), ['de'])).toEqual(
      [],
    );
    const none = { ...session([]), availableSpellCheckerLanguages: [] };
    expect(spellingLanguageItems('linux', none, ['de'])).toEqual([]);
  });
});
