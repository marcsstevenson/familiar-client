# Auto-Update Plan

11 Dec 2026 · Companion to the [Development Plan](Development%20Plan.md) and [docs/releasing.md](../docs/releasing.md)

## Summary

Marc asked for Familiar to update itself when a new GitHub release of `marcsstevenson/familiar-client` comes out. This is a plan, not the build.

The key decisions proposed are:

- **Use Tauri's own updater plugin.** `tauri-plugin-updater` checks a small JSON manifest (`latest.json`), downloads the new build, checks its signature against a public key compiled into the app, and installs it. It is maintained by the Tauri team, works the same on all three platforms, and needs no server: the manifest and the builds are GitHub release assets.
- **Ship an installer on Windows instead of a bare zip.** The updater installs Tauri bundles (an NSIS installer on Windows, a `.app` on macOS, an AppImage on Linux), not loose `.exe` files. So the Release workflow starts building a per-user NSIS installer that puts `familiar.exe`, `famd.exe` and `fam.exe` in one folder, adds that folder to the user's PATH, and needs no admin rights. The zips stay on the release for people who want them.
- **One update covers all three programs.** famd and fam ride inside the app bundle (Tauri's `externalBin`), so an update replaces them together and the three can never drift apart. Before installing, the app stops famd cleanly with `daemon.stop` (the same call the config watcher already uses), and starts the new famd when it reopens.
- **Ask once, then get out of the way.** By default the app checks on start and every six hours, downloads in the background, and shows a quiet bar: "Familiar 0.6.0 is ready. Restart now · Later · What's new". Restarting takes a few seconds and reopens where you were. A setting turns on fully silent updates (install when the app is next closed) or turns updates off.
- **Signing the update is required; signing the code is a separate, optional step.** Every update is signed with a Tauri (minisign) key held in an Actions secret, and the app refuses anything that doesn't match. That is what stops a tampered download. Windows code signing only affects the SmartScreen warning on the very first manual install, because files the app downloads itself are not marked as coming from the internet. Microsoft's Artifact Signing service isn't open to individuals in New Zealand, so the proposal is to start unsigned and apply to the free SignPath Foundation programme for open source projects.
- **Stable and beta channels.** Stable reads the manifest of the latest full release. Beta also gets pre-releases. Both are plain files on GitHub, so no website changes are needed.
- **Rollback is "install the previous release", guarded by the store schema.** Each release keeps its own signed manifest, so going back one version is the same install path. A store migrated by a newer famd can't be opened by an older one, so famd keeps a copy of the database from before each migration, and rollback across a migration restores that copy.

## What happens today

- The Release workflow (`.github/workflows/release.yml`) builds `familiar`, `famd` and `fam` with plain `cargo build`, zips them per platform, and publishes a GitHub release with `SHA256SUMS.txt`. `bundle.active` is `false` in `crates/gui/tauri.conf.json`, so there is no installer.
- There have been two releases: `0.1` (22 Nov) and `v0.5.0` (26 Nov). The first tag didn't match the crate version.
- Nothing in the app knows about releases. Marc runs builds from `C:\Users\marcs\.cargo\bin` (on PATH), and each new build is installed by hand.
- The app finds famd next to its own exe, otherwise on PATH (`crates/gui/src/daemon.rs`, `famd_path`), and starts it detached so it outlives the app. famd reports its version in `daemon.status`, but nothing compares it with the app's.
- The store refuses a database newer than the migrations it knows (`crates/store/src/migrate.rs`), so an older famd can't open a store a newer famd has migrated.

## Options considered

| | Tauri updater plugin | Our own updater over the zips | Notify only |
| --- | --- | --- | --- |
| What it does | Checks a signed manifest, downloads, verifies, runs the installer, restarts | Downloads the zip, checks a signature, swaps the files next to the exe (Windows allows renaming a running exe), restarts | Shows "0.6.0 is out" with a link to the release page |
| Code we own | Small: a check loop, the bar, stopping famd | A downloader, a signature check, a file swap with recovery when it fails halfway, per-platform restart | Tiny |
| Release changes | Build installers, sign them, write `latest.json` | Sign the zips | None |
| Risk | Well-trodden; used by most Tauri apps | Every edge (half-swapped folder, antivirus holding a file) is ours to find | None, but nothing is automatic |

**Recommendation: the Tauri updater.** A home-made file swap is exactly the kind of code that works on the developer's machine and fails on the first antivirus scan. The notify-only build is still worth doing first, because it is a day's work and stays useful for the zip and `cargo install` layouts, which can't self-update.

## How it works

### The release

1. The workflow builds famd and fam first, copies them into `crates/gui/binaries/` with Tauri's target-triple names (`famd-x86_64-pc-windows-msvc.exe` and so on), then runs `cargo tauri build` for the app with `TAURI_SIGNING_PRIVATE_KEY` set.
2. `tauri.conf.json` gets `bundle.active: true`, `createUpdaterArtifacts: true`, `externalBin: ["binaries/famd", "binaries/fam"]` and per-platform targets: `nsis` on Windows, `app` on macOS, `appimage` on Linux.
3. Tauri writes each bundle plus a `.sig` file. A short script in the release job assembles `latest.json`:

   ```json
   {
     "version": "0.6.0",
     "notes": "first lines of the release notes",
     "pub_date": "2026-12-20T03:00:00Z",
     "platforms": {
       "windows-x86_64": { "url": "https://github.com/.../releases/download/v0.6.0/Familiar_0.6.0_x64-setup.exe", "signature": "<contents of the .sig>" },
       "darwin-aarch64": { "url": ".../Familiar_aarch64.app.tar.gz", "signature": "..." },
       "linux-x86_64":   { "url": ".../Familiar_0.6.0_amd64.AppImage", "signature": "..." }
     }
   }
   ```

4. The release gets the installers, `latest.json`, the existing zips and `SHA256SUMS.txt`.
5. A new first step fails the workflow when the tag isn't `v` plus the workspace version, so the app's own version always matches the release it came from (the `0.1` tag would have been caught).

### Where the app looks

| Channel | Endpoint |
| --- | --- |
| Stable | `https://github.com/marcsstevenson/familiar-client/releases/latest/download/latest.json` |
| Beta | `https://github.com/marcsstevenson/familiar-client/releases/download/channels/beta.json` |

GitHub's `releases/latest` skips pre-releases, so stable needs nothing else. For beta, the workflow keeps one permanent release tagged `channels` whose `beta.json` asset it overwrites on every release, stable or pre-release, so beta users always get whichever is newest. A pre-release is made by running the workflow with a tag like `v0.6.0-beta.1`; the workflow marks it as a pre-release because of the hyphen.

The check sends nothing but the request itself: no account names, no counts, no ID. GitHub sees the IP address, as it does for any download.

### In the app

- **When it checks:** 30 seconds after start (so it never slows opening), then every six hours, and from Help, Check for updates.
- **Download:** in the background with a size limit; nothing is shown until it's ready. A failed check or download is logged and tried again at the next check, never shown as an error.
- **The bar:** a one-line bar above the message list, in the style of the existing sync bar: "Familiar 0.6.0 is ready. Restart now · Later · What's new". Later hides it until the next start. What's new opens the release page.
- **Restart now:**
  1. The app saves window state and any open compose windows' drafts (they already autosave; this just flushes).
  2. It calls `daemon.stop` and waits for the store lock to be released, reusing `stop_famd` from `config_watch.rs`.
  3. It hands over to the installer. On Windows Tauri closes the app and runs the NSIS installer in passive mode (a small progress window, no questions); on macOS and Linux it replaces the bundle in place.
  4. The new app opens, finds no famd running, and starts the new one from its own folder.
- **Silent mode** does the same at the moment the app is closed instead of when the user clicks.
- **Version check on famd:** when the app connects to a famd that it didn't start, it compares `daemon.status`'s version with its own. If they differ, it stops that famd and starts the one next to itself. This covers an old famd left running from `.cargo\bin` or from before an update.

### fam processes that are still running

Windows can't overwrite a running exe. The app stops famd itself, but `fam` may be running too, most often as `fam mcp serve` for Claude Code or `fam watch` for hooks. Killing those would break a session the user didn't ask to end. Instead, an NSIS pre-install hook renames a locked `fam.exe` to `fam.exe.old` (Windows allows renaming a running exe) and installs the new one beside it; the next start of the app deletes any `.old` files. The running `fam` keeps working until it exits, and every new `fam` command gets the new version.

### Settings

```toml
[updates]
mode = "notify"     # "notify" (default), "auto" (install on close), "off"
channel = "stable"  # or "beta"
```

The same choices appear in the app's settings. Builds made with `cargo build` (no updater key compiled in, or not running from an installed bundle) don't check at all, so development builds never try to replace themselves.

### CLI parity

Familiar keeps the CLI and the app at parity through the command registry. Two read-only commands are proposed:

- `fam update check` prints the current version, the channel and the newest available version as JSON.
- `fam version` gains the channel and whether this is an installed build.

Installing stays in the app, and is not open to agents or MCP: an agent asking Familiar to replace its own programs is not something the permission model should allow, and the app is the one place that can stop and restart famd cleanly.

### Moving from today's layout

Marc's PC runs the programs from `C:\Users\marcs\.cargo\bin`. After the first installer, the programs live in `%LOCALAPPDATA%\Programs\Familiar\` (NSIS per-user default) and that folder goes on the user's PATH ahead of `.cargo\bin`. The Claude Code MCP registration that points at `target\release\fam.exe` keeps working until it's pointed at the installed `fam`. Config and data stay where they are (`%USERPROFILE%\.familiar`), so nothing re-syncs. The thread that builds this does the switch on Marc's PC and removes the old copies from `.cargo\bin` with his OK.

## Rollback

There are two kinds of "go back":

1. **The update didn't install.** The NSIS installer and the macOS/Linux bundle swap either finish or leave the old version in place, so the app simply opens as before and logs the failure. Nothing to build.
2. **The new version is broken and I want the old one.** Each release keeps its own `latest.json`, so Help, Install previous version points the updater at `releases/download/<previous tag>/latest.json` with Tauri's `version_comparator` set to allow a lower version. Downloading the old installer from the releases page does the same by hand.

The catch is the store. If the newer famd ran a migration, the older famd refuses the store. Proposed: before running migrations, famd copies the database with SQLite's `VACUUM INTO` to `store.pre-v<N>.db` and keeps only the latest copy. Rollback across a migration then restores that copy, losing only what synced since the update, which the next sync fetches again. At Marc's size the database is several hundred MB (695 MB at 500,000 messages in the WP 0.5 benchmark), so the copy takes seconds and is made only when a release actually changes the schema. The release notes say when a release migrates the store.

The simpler alternative is no copy: rollback across a migration deletes the store and re-syncs from the server. That loses local-only state (snoozes, follow-ups, contact favourites, junk report rules, AI spam results), so the copy is recommended.

## Code signing

Two different things get called signing:

| | Update signature | Windows code signing |
| --- | --- | --- |
| What it proves | The download is the one the release workflow built | The exe was published by a named, verified publisher |
| Who checks | Familiar itself, against a key compiled in | Windows SmartScreen and Defender |
| Needed for updates? | Yes, Tauri refuses to install without it | No |
| Cost | Free | See below |

**Update signature.** `cargo tauri signer generate` makes the key pair once. The private key and its password go in Actions secrets (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`); the public key goes in `tauri.conf.json`. **If the private key is lost, installed copies can never update again** except by a manual install, so a second copy goes in Marc's password manager. Tauri also accepts the public key at runtime, which leaves room to rotate it later.

**Windows code signing.** Without it, the first manual install shows SmartScreen's "Windows protected your PC" (More info, Run anyway), as today. Updates downloaded by the app itself carry no Mark of the Web, so SmartScreen doesn't step in on them. Choices:

- **Microsoft Artifact Signing** (formerly Trusted Signing): cheapest commercial option, but public-trust certificates are only offered to organisations in the US, Canada, the EU and the UK and to individuals in the US and Canada, and individual onboarding was reported paused in March 2026. Not available to Marc in New Zealand as things stand.
- **SignPath Foundation**: free code signing for open source projects with an OSI licence, a public repository and free downloads. Familiar qualifies (MIT or Apache-2.0, public). It needs a "Code signing policy" section on the website, MFA on GitHub and SignPath, and each release is approved in SignPath before it's signed. It has a GitHub Action.
- **A certificate of our own** (Certum open source, Sectigo and others): yearly fee, and since 2023 the key must live on a hardware token or a cloud HSM, which is awkward in CI.

Recommended: ship the updater unsigned, then apply to SignPath once there are a couple of installer releases (they look for an existing release history). macOS signing and notarisation need a paid Apple developer account; macOS stays unsigned until someone other than Marc uses it there, and an app-downloaded update isn't quarantined, so updates still work.

## Testing

- **Unit tests:** manifest parsing for our channel logic, the famd version-mismatch decision, the `.old` cleanup, the migration copy and restore (against a temp store).
- **Workflow:** a dry-run job on a branch builds the bundles and `latest.json` without publishing, and checks each `.sig` verifies against the public key with `minisign -V`.
- **End to end on Windows:** install `v0.6.0-beta.1` from the installer, publish `v0.6.0-beta.2`, and check the app offers it, stops famd, installs, reopens, and famd reports the new version, with a `fam mcp serve` running throughout. Then roll back to beta.1. Done through a Remote Control session on Marc's PC without touching his keyboard or mouse; the restart is triggered from the CLI or CDP.
- **Failure cases:** a manifest with a bad signature is refused; a 404 on the manifest is silent; pulling the network mid-download leaves the old version running.

## Work packages

| WP | What | Depends on | Size |
| --- | --- | --- | --- |
| U.1 | **Notify only.** App and `fam update check` read the GitHub releases API, compare versions, and show "0.6.0 is out" with a link. Works for every layout, including zips and `cargo install`. Tag-matches-version check in the workflow. | none | Small |
| U.2 | **Installers in the release.** `externalBin` for famd and fam, per-user NSIS with PATH hook and the `.old` rename hook, macOS `.app`, Linux AppImage. Zips kept. | none | Medium |
| U.3 | **Update signing and manifest.** Key pair, secrets, `createUpdaterArtifacts`, `latest.json` and the `channels` release with `beta.json`, dry-run job. | U.2 | Small |
| U.4 | **Updater in the app.** Plugin, check loop, background download, the bar, Restart now, silent mode, `[updates]` config, famd stop before install and version-mismatch restart, `.old` cleanup. Replaces U.1's link with the real install where the build is updatable. | U.1, U.3 | Medium |
| U.5 | **Rollback.** famd copies the store before migrating; Install previous version; restore of the copy when the older famd finds a newer schema. Higher risk (store), so a PR with Codex review. | U.4 | Medium |
| U.6 | **Move Marc's PC over.** First installer install, PATH order, MCP registration, remove the `.cargo\bin` copies, then the end-to-end test above with two beta releases. | U.4 | Small |
| U.7 | **Windows code signing.** Code signing policy page on familiarclient.com, SignPath application, signing step in the workflow. | U.2, Marc's approval to apply | Small, plus waiting |

U.1 and U.2 can run in parallel threads. U.2, U.3 and U.4 change the release workflow and the app's start-up, so they go through PRs; U.1 is low risk.

## Open questions for Marc

1. **Default behaviour.** Notify with Restart now (recommended), or install silently when the app is closed?
2. **Install location.** Per-user under `%LOCALAPPDATA%\Programs\Familiar` with no admin prompt (recommended), or Program Files?
3. **Windows code signing.** Start unsigned and apply to SignPath Foundation later (recommended), apply now, or pay for a certificate?
4. **Rollback across a store migration.** Keep a database copy before each migration (recommended), or accept a full re-sync and the loss of local-only state?
5. **Beta channel.** Do you want pre-releases at all? If so, should your own PC be on beta, so new builds reach you first?
6. **macOS and Linux.** Ship their updater bundles from the start (little extra work, same workflow), or Windows only until someone uses the others?
7. **Signing key backup.** OK to keep the update signing key in your password manager as well as in GitHub secrets?

## Sources

- [Tauri updater plugin](https://v2.tauri.app/plugin/updater/): manifest format, endpoints, signing keys, Windows install modes, downgrades via `version_comparator`.
- [Tauri issue #15134](https://github.com/tauri-apps/tauri/issues/15134): stale `externalBin` sidecar seen on reinstall; U.2 checks the installed famd's version after each update for this reason.
- [Artifact Signing pricing](https://azure.microsoft.com/pricing/details/artifact-signing/) and [Microsoft Q&A on individual eligibility](https://learn.microsoft.com/en-us/answers/questions/5810735/cant-create-a-new-trusted-signing-individual-ident).
- [SignPath Foundation](https://signpath.org/) and its [terms](https://signpath.org/terms).
