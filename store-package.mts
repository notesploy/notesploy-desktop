import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Builds the manifest for the Microsoft Store package. The Store signs the package
// for free, so it is the signed Windows build. See RELEASE.md.

export interface StoreIdentity {
  identityName: string;
  publisher: string;
  publisherDisplayName: string;
}

const IDENTITY_VARIABLES = {
  identityName: 'STORE_IDENTITY_NAME',
  publisher: 'STORE_PUBLISHER',
  publisherDisplayName: 'STORE_PUBLISHER_DISPLAY_NAME',
} as const;

/** Reads the Partner Center identity. Returns null when none of it is set. */
export function readStoreIdentity(
  env: Record<string, string | undefined>,
): StoreIdentity | null {
  const names = Object.values(IDENTITY_VARIABLES);
  const missing = names.filter((name) => !env[name]);
  if (missing.length === names.length) return null;
  if (missing.length > 0) {
    throw new Error(`Store package: ${missing.join(', ')} not set.`);
  }
  return {
    identityName: env[IDENTITY_VARIABLES.identityName]!,
    publisher: env[IDENTITY_VARIABLES.publisher]!,
    publisherDisplayName: env[IDENTITY_VARIABLES.publisherDisplayName]!,
  };
}

/**
 * The Store refuses a major version of 0 and keeps the fourth number for itself, so
 * 0.9.1 becomes 1.9.1.0 and 1.0.0 becomes 2.0.0.0. Prerelease labels are dropped.
 */
export function toStoreVersion(version: string): string {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version);
  if (!match) throw new Error(`Store package: bad version "${version}".`);
  return `${Number(match[1]) + 1}.${match[2]}.${match[3]}.0`;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function fillStoreManifest(
  template: string,
  values: StoreIdentity & { version: string; architecture: string },
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    const value = (values as unknown as Record<string, string>)[key];
    if (value === undefined) {
      throw new Error(`Store package: unknown manifest value "${key}".`);
    }
    return escapeXml(value);
  });
}

/** Writes the filled manifest under `outputDirectory` and returns its path. */
export function writeStoreManifest(options: {
  templatePath: string;
  outputDirectory: string;
  identity: StoreIdentity;
  version: string;
  architecture: string;
}): string {
  const manifest = fillStoreManifest(
    readFileSync(options.templatePath, 'utf8'),
    {
      ...options.identity,
      version: toStoreVersion(options.version),
      architecture: options.architecture,
    },
  );
  mkdirSync(options.outputDirectory, { recursive: true });
  const manifestPath = path.join(options.outputDirectory, 'AppxManifest.xml');
  writeFileSync(manifestPath, manifest);
  return manifestPath;
}
