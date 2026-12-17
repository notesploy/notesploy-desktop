import { describe, expect, it } from 'vitest';
import {
  offlinePageUrl,
  renderOfflinePage,
  toScriptString,
} from './offline-page';

const APP = 'https://app.notesploy.com/';

describe('renderOfflinePage', () => {
  it('has the calm copy and a Try again button', () => {
    const html = renderOfflinePage({ appUrl: APP });
    expect(html).toContain('Notesploy can’t reach the internet right now');
    expect(html).toContain('We’ll reconnect as soon as you’re back online.');
    expect(html).toContain('Try again');
    expect(html.toLowerCase()).not.toContain('fail');
  });

  it('loads nothing from the network and keeps the page offline-safe', () => {
    const html = renderOfflinePage({ appUrl: APP });
    expect(html).not.toMatch(/<(link|img|iframe|script)[^>]*\ssrc=/i);
    expect(html).not.toMatch(/<link[^>]+href=/i);
    expect(html).toContain("default-src 'none'");
  });

  it('navigates to the app on Try again, online and a timed retry', () => {
    const html = renderOfflinePage({ appUrl: APP });
    expect(html).toContain(
      "getElementById('retry').addEventListener('click', goToApp)",
    );
    expect(html).toContain("addEventListener('online', goToApp)");
    expect(html).toContain('window.location.href = appUrl;');
    expect(html).toContain(`setTimeout(goToApp, 15000)`);
  });

  it('backs off the timed retry by view count, capped at 2 minutes', () => {
    expect(renderOfflinePage({ appUrl: APP, attempt: 0 })).toContain(
      'setTimeout(goToApp, 15000)',
    );
    expect(renderOfflinePage({ appUrl: APP, attempt: 1 })).toContain(
      'setTimeout(goToApp, 30000)',
    );
    expect(renderOfflinePage({ appUrl: APP, attempt: 2 })).toContain(
      'setTimeout(goToApp, 60000)',
    );
    expect(renderOfflinePage({ appUrl: APP, attempt: 9 })).toContain(
      'setTimeout(goToApp, 120000)',
    );
  });

  it('reserves 40px at the top as a drag region', () => {
    const html = renderOfflinePage({ appUrl: APP });
    expect(html).toContain('padding-top: 40px');
    expect(html).toMatch(
      /\.drag \{[^}]*height: 40px;[^}]*-webkit-app-region: drag/s,
    );
  });

  it('forces the theme with a class, or follows the system when unset', () => {
    expect(renderOfflinePage({ appUrl: APP, dark: true })).toContain(
      '<html lang="en" class="dark">',
    );
    expect(renderOfflinePage({ appUrl: APP, dark: false })).toContain(
      '<html lang="en" class="light">',
    );
    const system = renderOfflinePage({ appUrl: APP });
    expect(system).toContain('<html lang="en">');
    expect(system).toContain('@media (prefers-color-scheme: dark)');
  });

  it('keeps a hostile app URL inside the script string', () => {
    const hostile =
      'https://app.notesploy.com/</script><script>alert(1)</script>';
    const html = renderOfflinePage({ appUrl: hostile });
    expect(html.match(/<script>/g)).toHaveLength(1);
    expect(html).not.toContain('</script><script>alert');
    expect(html).toContain('\\u003c/script\\u003e');
  });
});

describe('toScriptString', () => {
  it('encodes characters that could break out of a script element', () => {
    expect(toScriptString('a</b>&\u2028')).toBe(
      '"a\\u003c/b\\u003e\\u0026\\u2028"',
    );
  });

  it('round-trips through JSON.parse', () => {
    const value = 'https://app.notesploy.com/?q="x"&y=<z>';
    expect(JSON.parse(toScriptString(value))).toBe(value);
  });
});

describe('offlinePageUrl', () => {
  it('builds a data: URL that decodes back to the page', () => {
    const options = { appUrl: APP, dark: true, attempt: 1 };
    const url = offlinePageUrl(options);
    expect(url.startsWith('data:text/html;charset=utf-8,')).toBe(true);
    const body = decodeURIComponent(
      url.slice('data:text/html;charset=utf-8,'.length),
    );
    expect(body).toBe(renderOfflinePage(options));
  });
});
