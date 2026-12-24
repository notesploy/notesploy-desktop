import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  fillStoreManifest,
  readStoreIdentity,
  toStoreVersion,
} from './store-package.mts';
import { PROTOCOL } from './src/deep-link';

const env = {
  STORE_IDENTITY_NAME: '12345Notesploy.Notesploy',
  STORE_PUBLISHER: 'CN=00000000-0000-0000-0000-000000000000',
  STORE_PUBLISHER_DISPLAY_NAME: 'Notes & Ploy',
};

describe('readStoreIdentity', () => {
  it('is off when nothing is set', () => {
    expect(readStoreIdentity({ STORE_PUBLISHER: '' })).toBeNull();
  });

  it('refuses a half-filled identity', () => {
    expect(() =>
      readStoreIdentity({ ...env, STORE_PUBLISHER: undefined }),
    ).toThrow('STORE_PUBLISHER not set');
  });
});

describe('toStoreVersion', () => {
  it.each([
    ['0.9.0-alpha.1', '1.9.0.0'],
    ['0.9.1', '1.9.1.0'],
    ['1.0.0', '2.0.0.0'],
  ])('maps %s to %s', (version, expected) => {
    expect(toStoreVersion(version)).toBe(expected);
  });

  it('refuses anything that is not a version', () => {
    expect(() => toStoreVersion('latest')).toThrow('bad version');
  });
});

describe('fillStoreManifest', () => {
  const template = readFileSync('assets/store/AppxManifest.xml', 'utf8');
  const manifest = fillStoreManifest(template, {
    ...readStoreIdentity(env)!,
    version: '1.9.0.0',
    architecture: 'x64',
  });

  it('fills every value and escapes it', () => {
    expect(manifest).not.toContain('{{');
    expect(manifest).toContain('Name="12345Notesploy.Notesploy"');
    expect(manifest).toContain('Notes &amp; Ploy');
  });

  it('registers the link that finishes browser sign-in', () => {
    expect(manifest).toContain(`<uap:Protocol Name="${PROTOCOL}">`);
  });
});
