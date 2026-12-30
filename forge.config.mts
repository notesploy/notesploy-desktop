import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { MakerZIP } from '@electron-forge/maker-zip';
import { MakerDMG } from '@electron-forge/maker-dmg';
import { MakerDeb } from '@electron-forge/maker-deb';
import { MakerRpm } from '@electron-forge/maker-rpm';
import { MakerMSIX } from '@electron-forge/maker-msix';
import { PublisherGitHub } from '@electron-forge/publisher-github';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';
import packageJson from './package.json' with { type: 'json' };
import { readStoreIdentity, writeStoreManifest } from './store-package.mts';

const iconsDirectory = fileURLToPath(
  new URL('./assets/icons', import.meta.url),
);
const appIcon = path.join(iconsDirectory, 'notesploy');

// The Windows installer's icon is fetched from GitHub by Squirrel when the app is
// updated. Keep this pointed at the icon on the default branch.
const windowsIconUrl =
  'https://raw.githubusercontent.com/notesploy/notesploy-desktop/main/assets/icons/notesploy.ico';

// Signing is opt-in. Builds without these variables stay unsigned, which is
// the current beta state. See RELEASE.md for the setup steps.
const appleId = process.env.APPLE_ID;
const applePassword = process.env.APPLE_APP_SPECIFIC_PASSWORD;
const appleTeamId = process.env.APPLE_TEAM_ID;
const appleApiKey = process.env.APPLE_API_KEY;
const appleApiKeyId = process.env.APPLE_API_KEY_ID;
const appleApiIssuer = process.env.APPLE_API_ISSUER;

// A failed signature stops the build. The packager's default is to warn and ship
// the app unsigned.
const macSigning =
  appleId && applePassword && appleTeamId
    ? {
        osxSign: { continueOnError: false },
        osxNotarize: {
          appleId,
          appleIdPassword: applePassword,
          teamId: appleTeamId,
        },
      }
    : appleApiKey && appleApiKeyId && appleApiIssuer
      ? {
          osxSign: { continueOnError: false },
          osxNotarize: {
            tool: 'notarytool' as const,
            appleApiKey,
            appleApiKeyId,
            appleApiIssuer,
          },
        }
      : {};

// Windows code signing (for example Azure Trusted Signing) is passed to Squirrel
// as a signtool parameter string when WINDOWS_SIGN_PARAMS is set.
const windowsSigning = process.env.WINDOWS_SIGN_PARAMS
  ? { signWithParams: process.env.WINDOWS_SIGN_PARAMS }
  : {};

// The Microsoft Store package. Microsoft signs it after certification, so it leaves
// here unsigned and is never attached to a GitHub release. Built only when the
// Partner Center identity is set.
const storeIdentity = readStoreIdentity(process.env);
const storeMakers = storeIdentity
  ? [
      new MakerMSIX((architecture) => ({
        appManifest: writeStoreManifest({
          templatePath: fileURLToPath(
            new URL('./assets/store/AppxManifest.xml', import.meta.url),
          ),
          outputDirectory: fileURLToPath(
            new URL(`./out/store/${architecture}`, import.meta.url),
          ),
          identity: storeIdentity,
          version: packageJson.version,
          architecture,
        }),
        packageAssets: fileURLToPath(
          new URL('./assets/store/images', import.meta.url),
        ),
        windowsKitVersion: '10.0.26100.0',
        sign: false,
      })),
    ]
  : [];

const linuxOptions = {
  bin: 'Notesploy',
  icon: `${appIcon}.png`,
  productName: 'Notesploy',
  genericName: 'Notes',
  description: 'Notesploy desktop app for saving and organizing notes',
  categories: ['Office', 'Utility'] as ('Office' | 'Utility')[],
  mimeType: ['x-scheme-handler/notesploy-desktop'],
};

const config: ForgeConfig = {
  packagerConfig: {
    asar: true,
    icon: appIcon,
    extraResource: iconsDirectory,
    appBundleId: 'com.notesploy.desktop',
    appCategoryType: 'public.app-category.productivity',
    appCopyright: 'Copyright © 2026 Notesploy',
    protocols: [{ name: 'Notesploy', schemes: ['notesploy-desktop'] }],
    win32metadata: {
      CompanyName: 'Notesploy',
      ProductName: 'Notesploy',
    },
    ...macSigning,
  },
  rebuildConfig: {},
  makers: [
    new MakerSquirrel({
      name: 'Notesploy',
      title: 'Notesploy',
      setupExe: 'Notesploy-Setup.exe',
      setupIcon: `${appIcon}.ico`,
      iconUrl: windowsIconUrl,
      ...windowsSigning,
    }),
    ...storeMakers,
    // ZIP is the macOS update payload that update.electronjs.org serves.
    new MakerZIP({}, ['darwin']),
    new MakerDMG({ icon: `${appIcon}.icns`, format: 'ULFO' }, ['darwin']),
    new MakerRpm({ options: linuxOptions }),
    new MakerDeb({ options: linuxOptions }),
  ],
  publishers: [
    // `npm run publish` creates a draft release. A person checks the assets and
    // publishes it. Prereleases are not served to auto-updates.
    new PublisherGitHub({
      repository: { owner: 'notesploy', name: 'notesploy-desktop' },
      prerelease: true,
      draft: true,
    }),
  ],
  plugins: [
    new VitePlugin({
      // `build` can specify multiple entry builds, which can be Main process, Preload scripts, Worker process, etc.
      // If you are familiar with Vite configuration, it will look really familiar.
      build: [
        {
          // `entry` is just an alias for `build.lib.entry` in the corresponding file of `config`.
          entry: 'src/main.ts',
          config: 'vite.main.config.mts',
          target: 'main',
        },
        {
          entry: 'src/preload.ts',
          config: 'vite.preload.config.mts',
          target: 'preload',
        },
        {
          // Written next to main.cjs as find-bar-preload.cjs, after its file name. So is the next.
          entry: 'src/find-bar-preload.ts',
          config: 'vite.preload.config.mts',
          target: 'preload',
        },
        {
          entry: 'src/shortcut-window-preload.ts',
          config: 'vite.preload.config.mts',
          target: 'preload',
        },
        {
          entry: 'src/review-preload.ts',
          config: 'vite.preload.config.mts',
          target: 'preload',
        },
      ],
      renderer: [],
    }),
    // Fuses are used to enable/disable various Electron functionality
    // at package time, before code signing the application
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
      [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
    }),
  ],
};

export default config;
