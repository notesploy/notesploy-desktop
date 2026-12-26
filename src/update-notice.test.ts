import { describe, expect, it, vi } from 'vitest';
import {
  CHECK_EVERY_MS,
  findNewVersion,
  FIRST_CHECK_MS,
  startUpdateNotice,
  type UpdateNoticeOptions,
} from './update-notice';

const release = (tag_name: string, more: object = {}) => ({
  tag_name,
  draft: false,
  prerelease: tag_name.includes('-'),
  html_url: 'https://evil.example/',
  ...more,
});
const page = (tag: string) =>
  `https://github.com/notesploy/notesploy-desktop/releases/tag/${tag}`;

describe('findNewVersion', () => {
  it('offers a newer alpha to someone on an alpha', () => {
    const releases = ['v0.9.0-alpha.2', 'v0.9.0-alpha.3', 'v0.9.0-alpha.1'];
    expect(
      findNewVersion(
        releases.map((tag) => release(tag)),
        '0.9.0-alpha.2',
        'win32',
      ),
    ).toEqual({ version: '0.9.0-alpha.3', url: page('v0.9.0-alpha.3') });
  });

  it.each([
    ['0.9.0-alpha.9', 'v0.9.0-alpha.10'],
    ['0.9.0-alpha.3', 'v0.9.0-beta.1'],
    ['0.9.0-alpha', 'v0.9.0-alpha.1'],
    ['0.9.0-1', 'v0.9.0-alpha'],
    ['0.9.0-alpha.3', 'v0.9.0'],
    ['0.9.9', 'v0.10.0'],
  ])('knows that %s is older than %s', (current, tag) => {
    expect(findNewVersion([release(tag)], current, 'linux')?.version).toBe(
      tag.slice(1),
    );
    const other = tag.slice(1);
    expect(
      findNewVersion([release(`v${current}`)], other, 'linux'),
    ).toBeUndefined();
    expect(findNewVersion([release(tag)], other, 'linux')).toBeUndefined();
  });

  it('does not offer an alpha to someone on a finished version', () => {
    const releases = [release('v1.1.0-alpha.1'), release('v1.0.1')];
    expect(findNewVersion(releases, '1.0.0', 'linux')?.version).toBe('1.0.1');
    // Marked as a prerelease on GitHub, whatever its name says.
    const marked = [release('v1.0.1', { prerelease: true })];
    expect(findNewVersion(marked, '1.0.0', 'linux')).toBeUndefined();
  });

  it('leaves finished versions on Windows to the auto-updater', () => {
    const finished = [release('v0.9.0'), release('v0.9.0-alpha.4')];
    expect(findNewVersion(finished, '0.9.0-alpha.3', 'win32')).toBeUndefined();
    expect(findNewVersion(finished, '0.9.0-alpha.3', 'darwin')?.version).toBe(
      '0.9.0',
    );
    const later = [...finished, release('v0.10.0-alpha.1')];
    expect(findNewVersion(later, '0.9.0-alpha.3', 'win32')?.version).toBe(
      '0.10.0-alpha.1',
    );
  });

  it('ignores drafts, odd names and answers that are not a list', () => {
    const releases = [
      release('v9.0.0', { draft: true }),
      release('v9.0.0/../../evil'),
      release('nightly'),
      { tag_name: 9 },
      null,
    ];
    expect(findNewVersion(releases, '0.9.0-alpha.3', 'linux')).toBeUndefined();
    const refused = { message: 'API rate limit exceeded' };
    expect(findNewVersion(refused, '0.9.0', 'linux')).toBeUndefined();
    expect(findNewVersion([release('v9.0.0')], 'x', 'linux')).toBeUndefined();
  });
});

function setUp(overrides: Partial<UpdateNoticeOptions> = {}) {
  let announced: string | undefined;
  const timers: { run: () => void; ms: number }[] = [];
  const readReleases = vi.fn(async (): Promise<unknown> => []);
  const onChange = vi.fn<UpdateNoticeOptions['onChange']>();
  const options: UpdateNoticeOptions = {
    isPackaged: true,
    isStoreInstall: false,
    platform: 'win32',
    currentVersion: '0.9.0-alpha.3',
    readReleases,
    lastAnnounced: () => announced,
    setAnnounced: (version: string) => {
      announced = version;
    },
    onChange,
    setTimeout: (run, ms) => timers.push({ run, ms }),
    ...overrides,
  };
  return {
    options,
    readReleases,
    onChange,
    timers,
    /** Runs the timer that is set and waits until the next one is. */
    async next() {
      const timer = timers.shift();
      timer?.run();
      await vi.waitFor(() => expect(timers).toHaveLength(1));
      return timer?.ms;
    },
  };
}

describe('startUpdateNotice', () => {
  it.each([{ isPackaged: false }, { isStoreInstall: true }])(
    'does not check with %o',
    (overrides) => {
      const { options, timers } = setUp(overrides);
      expect(startUpdateNotice(options)).toBe(false);
      expect(timers).toHaveLength(0);
    },
  );

  it('announces a version once and goes on checking', async () => {
    const { options, readReleases, onChange, next } = setUp();
    expect(startUpdateNotice(options)).toBe(true);
    readReleases.mockResolvedValue([release('v0.9.0-alpha.4')]);
    const four = { version: '0.9.0-alpha.4', url: page('v0.9.0-alpha.4') };
    expect(await next()).toBe(FIRST_CHECK_MS);
    expect(onChange).toHaveBeenLastCalledWith(four, true);
    expect(await next()).toBe(CHECK_EVERY_MS);
    expect(onChange).toHaveBeenCalledTimes(1);
    readReleases.mockResolvedValue([release('v0.9.0-alpha.5')]);
    await next();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange.mock.lastCall?.[1]).toBe(true);
  });

  it('after a restart, still offers a version but does not announce it again', async () => {
    const { options, readReleases, onChange, next } = setUp({
      lastAnnounced: () => '0.9.0-alpha.4',
    });
    readReleases.mockResolvedValue([release('v0.9.0-alpha.4')]);
    startUpdateNotice(options);
    await next();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.lastCall?.[1]).toBe(false);
  });

  it('takes the offer back when the release is gone, but not when offline', async () => {
    const { options, readReleases, onChange, next } = setUp();
    readReleases.mockResolvedValue([release('v0.9.0-alpha.4')]);
    startUpdateNotice(options);
    await next();
    readReleases.mockRejectedValueOnce(new TypeError('offline'));
    await next();
    expect(onChange).toHaveBeenCalledTimes(1);
    readReleases.mockResolvedValue([]);
    await next();
    expect(onChange).toHaveBeenLastCalledWith(undefined, false);
  });
});
