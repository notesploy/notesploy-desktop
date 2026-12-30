import { UPDATE_REPO } from './updater';

// Electron-free notice of a new version that does not install itself. The auto-updater
// (updater.ts) is only offered published versions that are not prereleases, and works on Windows
// alone for now. Everybody else would never hear of a new version.

export const RELEASES_URL = `https://api.github.com/repos/${UPDATE_REPO}/releases?per_page=20`;
// Out of the way of the app's own start.
export const FIRST_CHECK_MS = 30_000;
// GitHub answers 60 such questions an hour for each address, which a whole office may share.
export const CHECK_EVERY_MS = 6 * 60 * 60_000;

const VERSION =
  /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-([0-9a-z-]+(?:\.[0-9a-z-]+)*))?$/i;

interface Version {
  numbers: number[];
  /** What follows the dash: ['alpha', '3']. Empty for a finished version. */
  labels: string[];
}

function parseVersion(text: string): Version | undefined {
  const match = VERSION.exec(text);
  if (!match) return undefined;
  const [, major, minor, patch, labels] = match;
  return {
    numbers: [major, minor, patch].map(Number),
    labels: labels?.split('.') ?? [],
  };
}

function compareLabels(a: string, b: string): number {
  const isNumber = (label: string) => /^\d+$/.test(label);
  if (isNumber(a) && isNumber(b)) return Number(a) - Number(b);
  // Numbers come before words.
  if (isNumber(a) !== isNumber(b)) return isNumber(a) ? -1 : 1;
  return a === b ? 0 : a < b ? -1 : 1;
}

/** Above zero when `a` is newer, by the rules of semver.org. */
function compare(a: Version, b: Version): number {
  for (const [index, number] of a.numbers.entries()) {
    if (number !== b.numbers[index]) return number - b.numbers[index];
  }
  // 1.0.0 is newer than 1.0.0-alpha.
  if (a.labels.length === 0 || b.labels.length === 0) {
    return b.labels.length - a.labels.length;
  }
  for (const [index, label] of a.labels.entries()) {
    if (index >= b.labels.length) return 1;
    const difference = compareLabels(label, b.labels[index]);
    if (difference !== 0) return difference;
  }
  return a.labels.length - b.labels.length;
}

export interface NewVersion {
  version: string;
  /** Built here, so an answer from the network never chooses what is opened. */
  url: string;
  /** The address is the file for this computer, not the page that lists all of them. */
  isFile: boolean;
}

export interface NewestVersion extends NewVersion {
  /** The auto-updater takes care of it (updater.ts). */
  installsItself: boolean;
}

/** The installer for this computer, as forge.config.mts names it. Undefined where there are several. */
function installerName(
  version: string,
  platform: NodeJS.Platform,
  arch: string | undefined,
): string | undefined {
  if (platform === 'win32') return 'Notesploy-Setup.exe';
  return platform === 'darwin' && arch !== undefined
    ? `Notesploy-${version}-${arch}.dmg`
    : undefined;
}

function hasFile(assets: unknown, name: string): boolean {
  return (
    Array.isArray(assets) &&
    assets.some(
      (asset: { name?: unknown; state?: unknown } | null) =>
        asset?.name === name && asset.state === 'uploaded',
    )
  );
}

/**
 * The newest release after the version that runs, if there is one. `releases` is what GitHub
 * answered. Someone on a finished version is not offered an alpha.
 */
export function findNewestVersion(
  releases: unknown,
  currentVersion: string,
  platform: NodeJS.Platform,
  arch?: string,
): NewestVersion | undefined {
  const current = parseVersion(currentVersion);
  if (!current || !Array.isArray(releases)) return undefined;
  let newest = current;
  let found: { tag: string; assets: unknown; isFinished: boolean } | undefined;
  for (const release of releases) {
    const { tag_name, draft, prerelease, assets } = (release ?? {}) as {
      tag_name?: unknown;
      draft?: unknown;
      prerelease?: unknown;
      assets?: unknown;
    };
    if (typeof tag_name !== 'string' || draft !== false) continue;
    const version = parseVersion(tag_name);
    if (!version || compare(version, newest) <= 0) continue;
    const isFinished = prerelease === false && version.labels.length === 0;
    if (!isFinished && current.labels.length === 0) continue;
    newest = version;
    found = { tag: tag_name, assets, isFinished };
  }
  if (!found) return undefined;
  const { tag, assets, isFinished } = found;
  const version = tag.replace(/^v/i, '');
  const file = installerName(version, platform, arch);
  const isFile = file !== undefined && hasFile(assets, file);
  const base = `https://github.com/${UPDATE_REPO}/releases`;
  return {
    version,
    url: isFile ? `${base}/download/${tag}/${file}` : `${base}/tag/${tag}`,
    isFile,
    // macOS installs updates by itself only once the app is signed (RELEASE.md).
    installsItself: isFinished && platform === 'win32',
  };
}

export interface UpdateNoticeOptions {
  isPackaged: boolean;
  isStoreInstall: boolean;
  platform: NodeJS.Platform;
  /** Which of the macOS files is the right one. */
  arch?: string;
  currentVersion: string;
  /** GitHub's list of releases, as parsed JSON. Rejects when there is no answer. */
  readReleases(): Promise<unknown>;
  /** The version the user was last told about, also before a restart. */
  lastAnnounced(): string | undefined;
  setAnnounced(version: string): void;
  /**
   * Undefined when the version is no longer offered. `isNews` is true once for each version, and
   * not when the user has just asked.
   */
  onChange(found: NewVersion | undefined, isNews: boolean): void;
  setTimeout(callback: () => void, ms: number): unknown;
}

export interface UpdateNotice {
  /** Starts the checks. Returns false for installs that need none. */
  start(): boolean;
  /** Looks now, because the user asked. Rejects when there is no answer. */
  checkNow(): Promise<NewestVersion | undefined>;
}

export function createUpdateNotice(options: UpdateNoticeOptions): UpdateNotice {
  let found: NewVersion | undefined;

  async function look(isAsked: boolean): Promise<NewestVersion | undefined> {
    const newest = findNewestVersion(
      await options.readReleases(),
      options.currentVersion,
      options.platform,
      options.arch,
    );
    const offered = newest?.installsItself ? undefined : newest;
    if (offered?.version === found?.version) return newest;
    found = offered;
    const isUnknown =
      offered !== undefined && offered.version !== options.lastAnnounced();
    if (isUnknown) options.setAnnounced(offered.version);
    options.onChange(offered, isUnknown && !isAsked);
    return newest;
  }

  const checkIn = (ms: number) =>
    options.setTimeout(() => {
      void look(false)
        // No connection, or GitHub is busy. The next check is soon enough.
        .catch(() => {})
        .finally(() => checkIn(CHECK_EVERY_MS));
    }, ms);

  return {
    start() {
      // The Microsoft Store updates its own installs.
      if (!options.isPackaged || options.isStoreInstall) return false;
      checkIn(FIRST_CHECK_MS);
      return true;
    },
    checkNow: () => look(true),
  };
}
