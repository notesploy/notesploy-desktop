import { describe, expect, it } from 'vitest';
import { createSignInRetryTarget, isSignInRetryUrl } from './retry-target';

const ORIGIN = 'https://app.notesploy.com';
const RETRY = `${ORIGIN}/login?desktop_sign_in=retry`;

describe('isSignInRetryUrl', () => {
  it('recognises the login retry page', () => {
    expect(isSignInRetryUrl(RETRY)).toBe(true);
  });

  it.each([
    `${ORIGIN}/login`,
    `${ORIGIN}/login?desktop_sign_in=other`,
    `${ORIGIN}/?desktop_sign_in=retry-later`,
    'not a URL',
  ])('rejects %s', (url) => {
    expect(isSignInRetryUrl(url)).toBe(false);
  });
});

describe('createSignInRetryTarget', () => {
  it('has no target until a retry page is loaded', () => {
    expect(createSignInRetryTarget().current()).toBeUndefined();
  });

  it('keeps the retry page while it is the current navigation', () => {
    const target = createSignInRetryTarget();
    target.remember(RETRY);
    expect(target.current()).toBe(RETRY);
  });

  it('forgets the retry page once it loads on the app origin', () => {
    const target = createSignInRetryTarget();
    target.remember(RETRY);
    target.pageLoaded(RETRY, ORIGIN);
    expect(target.current()).toBeUndefined();
  });

  it('keeps the retry page when the offline page finishes loading', () => {
    const target = createSignInRetryTarget();
    target.remember(RETRY);
    target.pageLoaded('data:text/html,offline', ORIGIN);
    expect(target.current()).toBe(RETRY);
  });

  it('is replaced by any other page the window loads', () => {
    const target = createSignInRetryTarget();
    target.remember(RETRY);
    target.remember(`${ORIGIN}/`);
    expect(target.current()).toBeUndefined();
  });
});
