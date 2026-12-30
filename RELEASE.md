# Releasing Notesploy Desktop

Installers and auto-updates are published to public GitHub Releases of
`notesploy/notesploy-desktop`. The packaged app checks
`https://update.electronjs.org` once an hour for new releases on Windows and
macOS. Linux packages are updated by installing a newer package.

## Runbook

1. Run `npm run lint`, `npm run typecheck` and `npm test` on `main`. GitHub
   does not run them. Make sure the changelog has an entry for the version.
2. Bump `version` in `package.json` (for example `0.9.0` to `0.9.1`). Commit and
   merge the change to `main`.
3. Create and push the tag. The tag must be `v` followed by the package
   version, for example `v0.9.1`:

   ```bash
   git tag v0.9.1
   git push origin v0.9.1
   ```

4. The CI `Release desktop` jobs run on Ubuntu, Windows, and macOS, one after
   another. No tests run first. The tag guard stops the release if the tag and
   `package.json` disagree. Each job then runs `npm run publish`, which adds the installers to a **draft** release.
5. Open the draft release on GitHub and check the assets:
   - `Notesploy-Setup.exe` and the Squirrel `RELEASES` and `.nupkg` files (Windows)
   - a `.zip` and a `.dmg` (macOS)
   - a `.deb` and a `.rpm` (Linux)

   Do not rename them. The app offers `Notesploy-Setup.exe` and
   `Notesploy-<version>-<arch>.dmg` as a direct download, and opens the release
   page when it does not find that exact name.

6. Edit the release notes if needed, then click **Publish release**. Only
   published, non-prerelease releases are served to auto-updates.
7. Install the previous beta and confirm that it finds the new version within
   about an hour, or restart it to check right away.

Do not publish a release from a branch other than `main`.

## Public repository requirement

`update.electronjs.org` reads public GitHub Releases. The repository
`notesploy/notesploy-desktop` must be **public** for auto-updates to work.
Installers can also be downloaded from the public release page. Making the
repository public exposes its source code, so confirm this is intended before
changing the visibility.

## Code signing

Installers on GitHub are unsigned until the steps below are completed. CI and
forge read the secrets listed here, and an empty value keeps the build unsigned.
Signed git commits or tags do not change this: Windows and macOS only check the
signature inside the app.

### macOS (Apple notarization)

Auto-updates on macOS only work once the app is signed and notarized.

1. Join the Apple Developer Program and create a **Developer ID Application**
   certificate.
2. Export the certificate and private key as a `.p12` file, then base64 encode
   it into the repository secret `MACOS_CERTIFICATE`. Store the password in
   `MACOS_CERTIFICATE_PASSWORD`. The release job must import the certificate
   into a temporary keychain before `npm run publish`. This import step is not
   in `ci.yml` yet.
3. Create an app-specific password at appleid.apple.com and set the secrets
   `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID`.
   Alternatively, create an App Store Connect API key and set
   `APPLE_API_KEY` (path to the `.p8` file), `APPLE_API_KEY_ID`, and
   `APPLE_API_ISSUER`. `forge.config.mts` uses the notarytool path when the
   API key variables are present.
4. Confirm the signed build with `codesign --verify --deep --strict` and
   `spctl --assess --type execute` before publishing.

Until this is done, macOS builds open with a Gatekeeper warning and auto-updates
do not apply. Windows and Linux are not affected by this step.

### Windows (Microsoft Store, free)

Microsoft signs Store packages itself, so this build needs no certificate and
shows no SmartScreen warning. Azure Artifact Signing (formerly Trusted Signing)
is not offered in our region.

One-time setup:

1. Open a **Company** account at storedeveloper.microsoft.com. It is free. The
   Store requires a company account for apps that take payments, and an
   individual account cannot be changed into one later.
2. Reserve the name Notesploy in Partner Center.
3. Copy the three values from **Product management > Product identity** into
   repository variables (they are public, not secrets):

   | Partner Center                          | Variable                       |
   | --------------------------------------- | ------------------------------ |
   | Package/Identity/Name                   | `STORE_IDENTITY_NAME`          |
   | Package/Identity/Publisher              | `STORE_PUBLISHER`              |
   | Package/Properties/PublisherDisplayName | `STORE_PUBLISHER_DISPLAY_NAME` |

For each Store release:

1. Raise `version` in `package.json`. The Store refuses a major version of 0, so
   the package gets the major version plus one: `0.9.1` is sent as `1.9.1.0`.
   Prerelease labels are dropped, so `0.9.1-alpha.1` and `0.9.1` are the same
   version to the Store.
2. Run the Release workflow on `main` with **Package release artifacts** ticked,
   or set the three variables on a Windows computer and run
   `npm run make:store`.
3. Upload the `.msix` from `msix/x64` to Partner Center. It is unsigned on
   purpose and does not install outside the Store.

The Store updates its own installs, so the app turns off its GitHub update check
there.

### Windows installer from GitHub

`Notesploy-Setup.exe` stays unsigned, so SmartScreen may warn. To sign it, buy a
code signing certificate and set the secret `WINDOWS_SIGN_PARAMS` to its signtool
parameters, for example `/sha1 <thumbprint> /fd sha256 /tr <timestamp URL> /td sha256`.
The release job must load the certificate first. A failed signature stops the
build.

## Local packaging

```bash
npm ci
npm run make
```

Installers are written to `out/make/`. `npm run publish` needs a `GITHUB_TOKEN`
with `contents: write` and uploads to a draft release, so run it in CI, not on
a laptop.
