import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  CHECK_EVERY_MS,
  createUpdateNotice,
  findNewestVersion,
  FIRST_CHECK_MS,
  type UpdateNoticeOptions,
} from './update-notice';

const release = (tag_name: string, more: object = {}) => ({
  tag_name,
  draft: false,
  prerelease: tag_name.includes('-'),
  html_url: 'https://evil.example/',
  ...more,
});
const RELEASES = 'https://github.com/notesploy/notesploy-desktop/releases';
const page = (tag: string) => `${RELEASES}/tag/${tag}`;

/** What has to be installed by hand. */
function findNewVersion(...args: Parameters<typeof findNewestVersion>) {
  const newest = findNewestVersion(...args);
  return newest?.installsItself ? undefined : newest;
}

describe('findNewestVersion', () => {
  it('offers a newer alpha to someone on an alpha', () => {
    const releases = ['v0.9.0-alpha.2', 'v0.9.0-alpha.3', 'v0.9.0-alpha.1'];
    expect(
      findNewVersion(
        releases.map((tag) => release(tag)),
        '0.9.0-alpha.2',
        'win32',
      ),
    ).toMatchObject({
      version: '0.9.0-alpha.3',
      url: page('v0.9.0-alpha.3'),
      isFile: false,
    });
  });

  it('leads to the file for this computer when the release has it', () => {
    const tag = 'v0.9.0-beta.1';
    const assets = [
      'RELEASES',
      'Notesploy-Setup.exe',
      'Notesploy-0.9.0-beta.1-arm64.dmg',
      'notesploy_0.9.0.beta.1_amd64.deb',
    ].map((name) => ({
      name,
      state: 'uploaded',
      browser_download_url: 'https://evil.example/',
    }));
    const offered = (
      platform: NodeJS.Platform,
      arch: string,
      files: unknown = assets,
    ) => {
      const releases = [release(tag, { assets: files })];
      const found = findNewVersion(releases, '0.9.0-alpha.4', platform, arch);
      return [found?.isFile, found?.url.replace(`${RELEASES}/`, '')];
    };
    expect(offered('win32', 'x64')).toEqual([
      true,
      `download/${tag}/Notesploy-Setup.exe`,
    ]);
    expect(offered('darwin', 'arm64')).toEqual([
      true,
      `download/${tag}/Notesploy-0.9.0-beta.1-arm64.dmg`,
    ]);
    // There is no file for these, or more than one.
    const releasePage = [false, `tag/${tag}`];
    expect(offered('darwin', 'x64')).toEqual(releasePage);
    expect(offered('linux', 'x64')).toEqual(releasePage);
    for (const files of [
      [],
      'Notesploy-Setup.exe',
      [null, { name: 'Notesploy-Setup.exe', state: 'starter' }],
    ]) {
      expect(offered('win32', 'x64', files)).toEqual(releasePage);
    }
  });

  it('expects the file names that the build gives them', () => {
    const config = readFileSync('forge.config.mts', 'utf8');
    expect(config).toContain("setupExe: 'Notesploy-Setup.exe'");
    // With a name of its own, the file would have no version in it.
    expect(config).toMatch(/new MakerDMG\(\{ icon: [^,]+, format: 'ULFO' \}/);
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
    expect(findNewestVersion(finished, '0.9.0-alpha.3', 'win32')).toMatchObject(
      { version: '0.9.0', installsItself: true },
    );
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

describe('createUpdateNotice', () => {
  it.each([{ isPackaged: false }, { isStoreInstall: true }])(
    'does not check with %o',
    (overrides) => {
      const { options, timers } = setUp(overrides);
      expect(createUpdateNotice(options).start()).toBe(false);
      expect(timers).toHaveLength(0);
    },
  );

  it('announces a version once and goes on checking', async () => {
    const { options, readReleases, onChange, next } = setUp();
    expect(createUpdateNotice(options).start()).toBe(true);
    readReleases.mockResolvedValue([release('v0.9.0-alpha.4')]);
    expect(await next()).toBe(FIRST_CHECK_MS);
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        version: '0.9.0-alpha.4',
        url: page('v0.9.0-alpha.4'),
      }),
      true,
    );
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
    createUpdateNotice(options).start();
    await next();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.lastCall?.[1]).toBe(false);
  });

  it('takes the offer back when the release is gone, but not when offline', async () => {
    const { options, readReleases, onChange, next } = setUp();
    readReleases.mockResolvedValue([release('v0.9.0-alpha.4')]);
    createUpdateNotice(options).start();
    await next();
    readReleases.mockRejectedValueOnce(new TypeError('offline'));
    await next();
    expect(onChange).toHaveBeenCalledTimes(1);
    readReleases.mockResolvedValue([]);
    await next();
    expect(onChange).toHaveBeenLastCalledWith(undefined, false);
  });

  it('answers at once when the user asks, without announcing it as well', async () => {
    const { options, readReleases, onChange, next } = setUp();
    const notice = createUpdateNotice(options);
    notice.start();
    expect(await notice.checkNow()).toBeUndefined();
    expect(onChange).not.toHaveBeenCalled();
    readReleases.mockResolvedValue([release('v0.9.0-alpha.4')]);
    expect(await notice.checkNow()).toMatchObject({ version: '0.9.0-alpha.4' });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.lastCall?.[1]).toBe(false);
    // Nor later.
    await next();
    expect(onChange).toHaveBeenCalledTimes(1);
    readReleases.mockRejectedValueOnce(new TypeError('offline'));
    await expect(notice.checkNow()).rejects.toThrow('offline');
  });
});
