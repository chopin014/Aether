# Aether desktop releases

Aether releases target Linux x64 (AppImage and `.deb`) and Windows x64 (NSIS installer).
All three formats support automatic and manual updates inside Aether. Release builds exclude `.tar.gz` packages
because that format requires users to replace the application manually.
`element-desktop` and `element-web` are internal workspace names used by the build system.
The app ID is `io.github.chopin014.aether`, executable `aether`, and sign-in protocol `im.aetherspace.desktop:`.
Aether uses its own application profile and independently versioned packages.

## Development build

Build shared-components and the production renderer, copy `apps/desktop/config.desktop.json` to
`apps/web/webapp/config.json`, then archive the renderer and build the native application:

```sh
pnpm --filter @element-hq/web-shared-components build
pnpm exec nx run element-web:build
cp apps/desktop/config.desktop.json apps/web/webapp/config.json
mkdir -p apps/desktop/webapp
cp -a apps/web/webapp/. apps/desktop/webapp/
pnpm --dir apps/desktop exec tsc
pnpm --dir apps/desktop exec node scripts/copy-res.ts
pnpm --dir apps/desktop run asar-webapp
pnpm --dir apps/desktop run build:aether --linux --x64
# On Windows, use --win --x64 instead of --linux --x64.
```

`build:aether` uses `--publish never`: the build does not upload anything, while its explicit public GitHub provider
still embeds the update feed and creates local update metadata. `VERSION` overrides the package version for local
builds; otherwise `apps/desktop/package.json` supplies it. The desktop packaging supplies the GitHub update feed. The renderer config does not set a legacy update URL,
telemetry, or crash upload endpoint.

## Prepare a release

Push a new semantic version tag to build all release artifacts and prepare a draft:

```sh
git tag v0.1.0
git push origin v0.1.0
```

The tag determines the package version. Tags may include a semantic version prerelease identifier, such as
`v0.2.0-rc.1`. The [Aether desktop workflow](https://github.com/chopin014/Aether/actions/workflows/aether-desktop.yaml)
runs desktop typechecks and unit tests, builds the renderer, then packages Linux and Windows x64 installers. It checks
the installers, update metadata, and each metadata SHA-512 checksum before uploading anything to a GitHub release.
Only after both platform builds and the final combined asset check pass does it create or update a draft release.

You can also run **Aether desktop builds** from the Actions page. Leave the version blank to use the version in
`apps/desktop/package.json`, or enter a semantic version to package a different version. Manual runs upload workflow
artifacts by default. Select **Create a draft GitHub release** from **main** to create a draft after the same checks
pass. Release tags must point to a commit on main. A manual draft targets the selected main commit and uses the
corresponding `v<version>` tag. Use a new version when making a release; `v0.1.0-dev.1` was already published.

## Review and publish

Open the draft at [Aether Releases](https://github.com/chopin014/Aether/releases) and review the title, generated
notes, prerelease setting, and assets. A prerelease version is marked as a GitHub prerelease automatically. Publish the
draft when it is ready. Drafts are not visible to the updater; users receive a release only after it is published.

Keep all uploaded installer files, Windows `.blockmap` files, and `latest.yml` / `latest-linux.yml` metadata attached
to the release. The workflow checks that the metadata version matches the package, that it references the expected
NSIS installer, AppImage and `.deb`, and that each `files[].sha512` checksum matches its installer. Do not hand-edit
the generated metadata or remove assets that it references. `latest-linux.yml` lists both Linux packages; each
installed format downloads its own file from it.

## Update behavior and platform support

Stable and prerelease builds embed the public `latest` feed for `chopin014/Aether`. GitHub marks prerelease releases
separately, while the desktop updater checks stable releases only. Prerelease builds are for manual download and
testing; they do not opt users into preview updates. Stable releases publish `latest.yml` for Windows and
`latest-linux.yml` for Linux.

On Linux the updater follows how the running app was installed. An AppImage replaces its own file in the folder it is
in, so updates stay where the user put it. If that folder is not writable, the updates settings say so and suggest
moving the AppImage. The `.deb` installs to `/opt/Aether` with a system launcher, and its updates install with
`dpkg` after a password prompt. Because of that prompt, a `.deb` update installs only when the user restarts for it,
not on quit. electron-builder can leave the `.deb`'s `package-type` file in an AppImage, so a running AppImage always
uses the AppImage updater.

An AppImage registers itself with the desktop on every launch. It writes `~/.local/share/applications/aether.desktop`
and its icon, so the app appears in the menu and the taskbar shows its icon. Linux builds register the sign-in
handler directly with GIO or, if that fails, `xdg-mime`. This lets browsers return sign-in links before the desktop
indexes the launcher. Rewriting the launcher keeps it pointing at the AppImage after an update renames the file. A working
launcher made by `install-aether-appimage.ts` is left unchanged. The `.deb` build writes the same file, so that the menu
starts the small program that shows the last screen at once instead of the app itself. The desktop ignores the file once
the package is removed. If that program cannot be put in place, the `.deb` build removes a launcher an AppImage wrote,
because that copy would hide the system launcher.

The first updater-enabled build must be installed manually by users who already have an older Aether build. After that
one upgrade, the app can find published stable releases through GitHub. Windows installers install per-user to avoid
administrator prompts during updates. Windows builds are intentionally unsigned because Aether has no signing
identity configured. Windows may show its standard publisher or SmartScreen warning when downloading or running an
installer.

The Windows packaging job silently installs the built NSIS installer, checks the installed app version and update
configuration, opens the app window, then runs the same installer again and verifies that an isolated user-profile
marker survives and the app opens again. This checks the per-user install and reinstall path. It does not exercise
electron-updater downloading and applying a different version or verify interactive sign-in.

## Voice feedback

Original Aether two-note WAV cues are generated with `node apps/web/scripts/generate-aether-sounds.ts`.
The frequencies and envelope are source-controlled; no Discord sound recordings are bundled.
Mute/unmute and deafen/undeafen cues play after successful controls, and join/leave follow real connection changes.
Sounds use the selected audio output, have a device setting under Voice → Sounds, and do not block transport actions.

## Voice participants

The channel list uses `CallStore`/Element Call's MatrixRTC participant map, even when the local user has not joined.
Each user appears once across multiple devices. Membership and profile updates refresh the rows, which open real Matrix profiles.
MatrixRTC room state does not expose remote users' speaking/microphone state to non-participants; those indicators must only be
added when an authoritative media signal is available. Do not fabricate speaking rings or mute badges.

## Validation performed

The Linux x64 application was packaged with its own executable, app ID, protocol, icons and embedded renderer.
The packaged native smoke test signs in to a disposable Matrix server, creates a Space and text/voice rooms,
sends and receives real messages, opens the member list and checks settings at the reference viewport.
Playwright runs against a separate copy with its inspection fuse enabled; the distribution copy retains its
production fuse settings. The Windows x64 NSIS installer is intentionally unsigned. For `0.1.0-dev.1`, the
[desktop workflow](https://github.com/chopin014/Aether/actions/runs/39852786892) passed its renderer, Windows installer
and Linux AppImage/deb/tar.gz jobs. The packaged native smoke test passed in 33.3 seconds, and the legacy-key audio
regression passed in 50.3 seconds after failing against the previous renderer with zero decoded audio energy.
Interactive Windows installation and update runtime testing are still pending.

The two-person MatrixRTC test verifies audio transport, microphone/deafen controls, call continuity while
reading a text room, live sidebar members, and participant visibility while the local user is disconnected.
Unit tests cover sound preferences/output routing, rejected controls, membership changes, profiles and cleanup.
The landing page publishes only `site/` to `gh-pages`; research captures remain outside the public repository.
Inherited upstream automation is disabled on the Aether repository. Aether release builds run for `v<semver>` tag
pushes, and manual workflow runs remain available for test builds and reviewed drafts.

## Existing Element Call clients

The pinned SDK's strict membership-ID matching discarded valid media keys from existing Element Call clients.
Those clients send a per-join UUID in encrypted key messages while publishing a legacy `user:device` membership ID.
This caused one-way audio: incoming RTP packets increased, but no audio samples decoded.

`patches/matrix-js-sdk@44.0.0.patch` permits that mismatch only for the same user and device with exactly one
backend identity equal to its legacy membership ID. Modern and mixed backends still require exact session IDs.
Encrypted key transport, key rotation, membership gating and encryption remain enabled. No keys are logged or exported.
Regression tests cover different users/devices, modern IDs, rotation and keys arriving before membership.
The two-client voice test reproduces the legacy UUID format and checks nonzero decoded audio energy and live playback,
including after undeafening, rather than relying on incoming packet counts alone.

On the local Arch Linux machine Aether is installed per-user under `~/.local/opt/aether`, with an application-menu
entry and an `aether://` handler. It does not require a Debian package or administrator privileges.
