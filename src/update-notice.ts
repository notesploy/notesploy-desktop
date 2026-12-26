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
  /** Its page on GitHub. Built here, so an answer from the network never chooses what is opened. */
  url: string;
}

/**
 * The newest release that the user has to install by hand, if there is one. `releases` is what
 * GitHub answered. Someone on a finished version is not offered an alpha.
 */
export function findNewVersion(
  releases: unknown,
  currentVersion: string,
  platform: NodeJS.Platform,
): NewVersion | undefined {
  const current = parseVersion(currentVersion);
  if (!current || !Array.isArray(releases)) return undefined;
  let newest = current;
  let tag: string | undefined;
  for (const release of releases) {
    const { tag_name, draft, prerelease } = (release ?? {}) as {
      tag_name?: unknown;
      draft?: unknown;
      prerelease?: unknown;
    };
    if (typeof tag_name !== 'string' || draft !== false) continue;
    const version = parseVersion(tag_name);
    if (!version || compare(version, newest) <= 0) continue;
    const isFinished = prerelease === false && version.labels.length === 0;
    if (!isFinished && current.labels.length === 0) continue;
    newest = version;
    // macOS installs updates by itself only once the app is signed (RELEASE.md).
    tag = isFinished && platform === 'win32' ? undefined : tag_name;
  }
  return tag === undefined
    ? undefined
    : {
        version: tag.replace(/^v/i, ''),
        url: `https://github.com/${UPDATE_REPO}/releases/tag/${tag}`,
      };
}

export interface UpdateNoticeOptions {
  isPackaged: boolean;
  isStoreInstall: boolean;
  platform: NodeJS.Platform;
  currentVersion: string;
  /** GitHub's list of releases, as parsed JSON. Rejects when there is no answer. */
  readReleases(): Promise<unknown>;
  /** The version the user was last told about, also before a restart. */
  lastAnnounced(): string | undefined;
  setAnnounced(version: string): void;
  /** Undefined when the version is no longer offered. `isNews` is true once for each version. */
  onChange(found: NewVersion | undefined, isNews: boolean): void;
  setTimeout(callback: () => void, ms: number): unknown;
}

/** Starts the checks. Returns false for installs that need none. */
export function startUpdateNotice(options: UpdateNoticeOptions): boolean {
  // The Microsoft Store updates its own installs.
  if (!options.isPackaged || options.isStoreInstall) return false;
  let found: NewVersion | undefined;

  async function check(): Promise<void> {
    let releases: unknown;
    try {
      releases = await options.readReleases();
    } catch {
      // No connection, or GitHub is busy. The next check is soon enough.
      return;
    }
    const newest = findNewVersion(
      releases,
      options.currentVersion,
      options.platform,
    );
    if (newest?.version === found?.version) return;
    found = newest;
    const isNews =
      newest !== undefined && newest.version !== options.lastAnnounced();
    if (isNews) options.setAnnounced(newest.version);
    options.onChange(newest, isNews);
  }

  const checkIn = (ms: number) =>
    options.setTimeout(() => {
      void check().finally(() => checkIn(CHECK_EVERY_MS));
    }, ms);
  checkIn(FIRST_CHECK_MS);
  return true;
}
