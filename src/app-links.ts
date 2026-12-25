import { isWorkspacePath } from './last-page';
import { isAllowedOrigin } from './security';

/**
 * Where a link that asks for a new window (target=_blank, Ctrl or middle click) leads inside the
 * app, or undefined when it belongs in the system browser.
 */
export function inAppPath(url: string, appOrigin: string): string | undefined {
  const parsed = URL.parse(url);
  if (parsed === null || !isAllowedOrigin(url, appOrigin)) return undefined;
  if (!isWorkspacePath(parsed.pathname)) return undefined;
  // "Open Notesploy in your browser" on the security page. Connecting a Google or Apple account
  // only works there.
  if (
    parsed.pathname.toLowerCase() === '/settings' &&
    parsed.searchParams.getAll('section').includes('security')
  ) {
    return undefined;
  }
  return parsed.pathname + parsed.search + parsed.hash;
}
