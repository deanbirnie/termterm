# termterm

An SSH client that keeps your hosts, keys and passwords in an end-to-end
encrypted vault and syncs it between your devices through a small server you
host yourself.

- **Vault** — hosts, SSH keys (generate or import), snippets and known host
  keys, encrypted on disk with your master password. **Import** on the Hosts
  page brings in your existing `~/.ssh/config` hosts, the keys they use and
  the host keys in `known_hosts` (on a phone, from pasted text).
  - **Groups**: give hosts a group name in their details and they are listed
    together; rename or ungroup a whole group with the pencil by its name.
  - **Identities** (under Keychain): a username with a key and/or password
    that several hosts share. Choose one under **Login** in a host's details;
    change the identity and every host using it follows.
  - **Export and import** (Settings): saves the whole vault (but not command
    history) to a file encrypted with a password you choose, as a backup or to
    bring into another vault. Importing adds what is not already there and
    replaces nothing.
- **Sync** — every device holds a full copy; changes merge through a sync
  server that only ever stores ciphertext. It syncs when anything changes,
  every minute, and as soon as you come back to the app. A device refuses
  anything older than what it has already seen, so a server that is rolled
  back (or restored from an old backup) cannot quietly undo your changes.
- **Terminal** — SSH sessions in tabs (xterm.js), password / key /
  keyboard-interactive login, host key verification, run snippets in a session.
  - A dropped connection (network gone, laptop asleep, server restarted)
    reconnects by itself, a few times over about a minute, and straight away
    when the network comes back. A refused host key or a failed login never
    retries, and leaving the shell (`exit`) does not reconnect.
  - **Search** the scrollback with Ctrl+Shift+F (Cmd+F on a Mac) or the
    magnifier at the top right of a terminal.
  - **Session logs**: save a session's output so far, or record from now on,
    as plain text.
  - **Per host**: a colour for its tabs and panes, a snippet to run on
    connecting, keep-alive interval and environment variables.
  - **Themes and fonts**: six colour themes and any installed monospaced font
    (Settings → Terminal).
  - **Suggestions** while typing: commands you used before on the same host,
    and your snippets. → takes the highlighted one, ↑ ↓ choose, Esc hides
    them; on a phone, tap one. The history is kept encrypted in the vault and
    syncs with it; passwords typed at prompts (which the terminal does not
    show) are never kept, nor are commands starting with a space. Turn it off
    or clear the history under Settings → Terminal.
  - On desktop, a **Terminal** button (or Ctrl+Shift+T) also opens a shell on
    your own computer, with a choice of the shells installed: PowerShell,
    Command Prompt, WSL and Git Bash on Windows; zsh, Bash, fish and others
    elsewhere.
- **Jump hosts** — a host can be reached through another saved host (ssh's
  `ProxyJump`), chained if needed: set **Jump host** in the host's details.
  Each server's host key and login are checked on their own, and each only
  sees its own key. The `~/.ssh` import brings `ProxyJump` across.
- **Port forwarding** — local (`ssh -L`), remote (`ssh -R`) and dynamic
  SOCKS proxies (`ssh -D`), saved in the vault under **Forwarding** and
  started or stopped there, with the number of open connections, on desktop
  and Android. Any of them can start by itself whenever the vault is opened.
- **Files** — browse a host over SFTP. On Android: the server's files, with
  downloads and uploads through Android's file picker. On desktop, beside this computer's files:
  **Files** in a host's details, or the folder button in a terminal. Copy
  either way with Upload / Download, by dragging between the two sides, or by
  dropping files from your file manager onto the server's side. Folders copy
  with their contents; nothing is overwritten (the copy stops and says so).
- **Panes** (desktop) — split a tab into as many terminals as fit, side by side
  or stacked, like tmux. Drag a tab onto a terminal to put it beside it, drag a
  pane's title bar to move it, drag the lines between panes to resize them.

  | Keys | Does |
  |---|---|
  | Alt+Shift+= | split the current pane to the right (a new session to the same host or shell) |
  | Alt+Shift+- | split it downwards |
  | Alt+arrow keys | move between panes |
  | Alt+Shift+Z | zoom: show the current pane alone, and back |
  | Alt+Shift+B | broadcast: what you type goes to every pane in the tab |
  | Ctrl+Shift+W | close the current pane |
  | Ctrl+Shift+T | open a terminal on this computer in a new tab |

**How to use it:** the [user guide](docs/USER-GUIDE.md) walks through every
feature, on desktop and Android.

What comes next is tracked in [docs/PLAN.md](docs/PLAN.md). Keeping
dependencies current and safe is covered by [docs/MAINTENANCE.md](docs/MAINTENANCE.md).

## Screenshots

<img src="docs/screenshots/desktop-terminal.png" alt="The desktop app with two SSH sessions open in tabs, one showing command output and the snippets menu">

<table>
  <tr>
    <td width="33%"><img src="docs/screenshots/desktop-hosts.png" alt="Hosts, with one open in the details panel"></td>
    <td width="33%"><img src="docs/screenshots/desktop-keychain.png" alt="The keychain, showing a key's public half and fingerprint"></td>
    <td width="33%"><img src="docs/screenshots/desktop-lock.png" alt="The lock screen offering Windows Hello or the master password"></td>
  </tr>
  <tr>
    <td align="center">Hosts and their details</td>
    <td align="center">Keychain</td>
    <td align="center">Unlock with Windows Hello or the master password</td>
  </tr>
</table>

On Android:

<table>
  <tr>
    <td width="25%"><img src="docs/screenshots/mobile-hosts.png" alt="The host list on a phone"></td>
    <td width="25%"><img src="docs/screenshots/mobile-host.png" alt="A host's details on a phone"></td>
    <td width="25%"><img src="docs/screenshots/mobile-terminal.png" alt="An SSH session on a phone, with the extra key row"></td>
    <td width="25%"><img src="docs/screenshots/mobile-settings.png" alt="Settings on a phone: auto-lock, fingerprint unlock and terminal appearance"></td>
  </tr>
  <tr>
    <td align="center">Hosts</td>
    <td align="center">Host details</td>
    <td align="center">Terminal, with Esc, Tab, Ctrl and arrow keys</td>
    <td align="center">Settings</td>
  </tr>
</table>

The screenshots use a made-up demo vault. To take them again after interface
changes, run `npm run screenshots` in `apps/desktop` (under `xvfb-run -a` on
Linux without a display) and in `apps/mobile` (with `CHROME_PATH` set to a
Chromium-based browser).

## Layout

| Path | What |
|---|---|
| `packages/core` | Vault crypto, item model and sync client (portable TypeScript) |
| `packages/app` | App logic shared by every client: the vault service and the contract between the interface and the platform |
| `packages/ui` | The React interface, shared by desktop and mobile |
| `apps/desktop` | Electron desktop app |
| `apps/mobile` | Android app: the shared interface in a Capacitor shell, with a native SSH plugin |
| `apps/server` | Sync server: Node 22, built-in SQLite, no runtime dependencies |

## Getting started

Requires Node 22.18 or newer; building the Android app needs Node 24 (Capacitor 9).

```bash
npm install
```

```bash
npm run dev
```

Other commands:

```bash
npm test
```

```bash
npm run typecheck
```

```bash
npm run e2e
```

`npm run e2e` builds the desktop app and drives two instances of it against a
throwaway SSH server and sync server. On Linux without a display, run it as
`xvfb-run -a npm run e2e`.

## Installing the app

Download the latest version from the repository's
[Releases](https://github.com/deanbirnie/termterm/releases/latest) page:

- **Windows:** `termterm-<version>-setup.exe`. The installer is not
  code-signed yet, so Windows SmartScreen shows a warning the first time:
  choose **More info → Run anyway**. A `-portable.exe` that runs without
  installing is there too.
- **Linux:** `termterm-<version>-x86_64.AppImage`.
- **Android:** `termterm-<version>.apk` (see [Android app](#android-app)).

Installed copies update themselves. Shortly after the app starts (unless that
is turned off under **Settings → About**), it checks for a newer release. If
there is one, a **New update** card lists what changed since your version,
with **Update** and **Not now**. Update downloads the new installer, showing
progress in the top bar, then offers **Restart to update**. Not now hides the
card for that version; the **Update** button in the top bar stays. You can
also check by hand under **Settings → About**, which shows the version you
are running. The portable build and builds run from source do not
self-update.

To build installers yourself (Node 22.18+): `npm install`, then `npm run dist`.
The files land in `apps/desktop/release/`.

## Android app

`apps/mobile` is the Android app: the same interface in a native shell, with
SSH provided by a native plugin. It needs **Android 8.0 or newer** (since 0.15;
earlier releases ran on Android 7). It does vault, sync and terminal sessions
(password, key and keyboard-interactive logins, host key verification), with an
extra key row for Esc, Tab, Ctrl and the arrows.

- **Fingerprint or face unlock:** turn it on under Settings. The vault key is
  then kept in the phone's secure hardware and released only by a biometric
  check. The master password always still works, and is asked for again if a
  new fingerprint is added to the phone.
- **Sessions keep running in the background:** while a session is open the
  app shows a notification ("1 SSH session open"), which is what lets Android
  keep the connection alive when you switch apps or turn the screen off. The
  first time, Android asks whether termterm may show notifications.

**Installing:** download `termterm-<version>.apk` from the
[Releases](https://github.com/deanbirnie/termterm/releases/latest) page and
open it on the phone. Android asks once to allow installs from your browser
or file manager. A newer version installs over an older one and keeps the
vault.

**Updating:** the app checks for a newer release when it starts and shows the
same **New update** card as the desktop app. **Update** downloads the APK
inside the app, then **Install update** in the top bar hands it to Android's
installer, which asks you to confirm. The first time, Android asks whether
termterm may install apps: allow it, come back and tap **Install update**
again. Only a release signed with the same key can replace the app, and the
app checks the download is a newer termterm before offering it.

The app accepts a plain `http://` sync server address, for a server on your
home network, and warns when you enter one. Use `https://` for anything
reachable from outside.

### Android signing key

Android only installs an update over an existing app when both are signed
with the same key, so releases need one fixed signing key. It is kept in
repository secrets, never in the repository. **Until it is set up, releases
are published without an APK.** Set it up once:

1. Create a keystore (any machine with Docker; choose your own password in
   both places):

```bash
docker run --rm -v "$PWD":/out eclipse-temurin:21-jdk keytool -genkeypair -keystore /out/termterm-release.jks -alias termterm -keyalg RSA -keysize 4096 -validity 10000 -storepass 'CHOOSE-A-PASSWORD' -keypass 'CHOOSE-A-PASSWORD' -dname "CN=termterm"
```

2. Print it as one line of text:

```bash
base64 -w0 termterm-release.jks
```

3. In the repository on GitHub, open **Settings → Secrets and variables →
   Actions → New repository secret** and add four secrets:

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | the output of step 2 |
| `ANDROID_KEYSTORE_PASSWORD` | the password you chose |
| `ANDROID_KEY_ALIAS` | `termterm` |
| `ANDROID_KEY_PASSWORD` | the same password |

4. Keep `termterm-release.jks` and its password somewhere safe (a password
   manager). **If they are lost, no future version can install over the ones
   already on your phones**: you would have to uninstall and reinstall.

Builds on pull requests and `main` still produce a debug APK as the
`termterm-android-debug` artifact. That one is signed with a throwaway key,
so it is a separate app (`dev.termterm.app.debug`, version shown as
`…-debug`) that installs next to the release version instead of over it. Two
debug builds from different CI runs still cannot replace each other: uninstall
the old one first.

If a release APK says it cannot be installed, the phone most likely has a
debug build from before this change, which used the release's app ID.
Uninstall it (sign in to sync again afterwards; the vault comes back from the
server), then install the release.

### Working on it

```bash
npm run dev:mobile
```

opens the interface in a browser, where phone emulation in the developer tools
is enough for interface work (SSH needs the real app). The SSH core is plain
Java and has its own test, which needs only a JDK and Node:

```bash
npm run test:ssh -w @termterm/mobile
```

Building the APK needs JDK 21 and the Android SDK:

```bash
npm run apk -w @termterm/mobile
```

## Running the sync server

The server is published as a Docker image for amd64 and arm64:

```bash
docker pull ghcr.io/deanbirnie/termterm-server:latest
```

| Tag | What it tracks |
|---|---|
| `latest` | the newest stable release |
| `0.2`, `0.2.0` | a release line, or one exact release |
| `edge` | the current `main` branch |

From a checkout, `docker compose up -d` starts it on `127.0.0.1:8787` with its
database in a named volume, and `docker compose pull && docker compose up -d`
updates it. Put a reverse proxy that terminates TLS in front of it (Traefik,
Caddy, nginx) and use that `https://` address in the app. On Dokploy, create a
Compose service pointing at this repository and `docker-compose.yml`, then add
a domain for port 8787. `GET /v1/health` reports the running version.

The image name is `termterm-server` (not `termterm`). The server has no web
page of its own: to check it is up, open `http://<host>:8787/v1/health`.

Running the container directly, for example from Unraid's Docker tab:

```bash
docker run -d --name termterm-sync --restart unless-stopped -p 8787:8787 -e PUID=99 -e PGID=100 -v /mnt/user/appdata/termterm-sync:/data ghcr.io/deanbirnie/termterm-server:latest
```

The container takes ownership of the mounted `/data` folder for `PUID:PGID`
and then runs as that user, so a folder Docker created as root works without
any manual `chown`. `99:100` is Unraid's `nobody:users`; leave both out to use
`1000:1000`.

Without Docker, for local testing:

```bash
npm run server
```

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `HOST` | `8787` / `0.0.0.0` | Listen address |
| `TERMTERM_DB` | `./data/termterm.db` | SQLite database path |
| `TERMTERM_ALLOW_REGISTRATION` | `true` | Set to `false` once your account exists |
| `TERMTERM_TRUST_PROXY` | `false` | Use `X-Forwarded-For` for login throttling; enable only behind your own proxy |
| `PUID` / `PGID` | `1000` / `1000` | Docker only: the user and group the server runs as, and that will own the files in `/data` |

Then in the app: **Sync → Create account and sync** on the first device, and
**I already have one** on the start screen of every other device.

Once your account exists, set `TERMTERM_ALLOW_REGISTRATION` to `false`,
especially if the server is reachable from the internet; otherwise anyone who
finds the address can create accounts on it.

### Backups

The server's database (`termterm.db` in the data volume) holds every
account: usernames, login hashes and the encrypted vault items. Back it up
while the server runs; there is no need to stop it:

```bash
docker exec termterm-sync node --disable-warning=ExperimentalWarning backup.ts
```

This writes a consistent copy to `backups/termterm-<date and time>.db` in the
data volume, checks it, and prints how many accounts and items it holds. Give
a path as the last argument to put it somewhere else inside the container.
Copy the backups off the machine (for example with your usual file backup, or
`docker cp`), and keep them private: the items are ciphertext, but the login
hashes are worth protecting.

To restore:

1. Stop the container.
2. In the data volume, move `termterm.db`, and any `termterm.db-wal` and
   `termterm.db-shm` next to it, out of the way.
3. Copy the backup in as `termterm.db`.
4. Start the container.

Devices keep working afterwards. A device that synced after the backup was
taken notices that the server is behind what it has seen, and sends its newer
copies back, so recent changes are not lost as long as one device still has
them. The app shows a notice about it on the Sync page.

CI checks this on every server change: it backs up a running container,
restores into a new one, and signs in to find the data
(`.github/scripts/check-backup-restore.sh`).

Each account can see what it stores under **Sync → Stored on server**.
Operators can list it per account with the command under "Removing an
account" below.

### Removing an account

Users can delete their own account in the app: **Sync → Delete account**, with
the master password. It removes the account's stored items and signs out
every device; each device keeps its copy of the vault.

As the server's operator, you can also do it by hand. List the accounts:

```bash
docker exec termterm-sync node --disable-warning=ExperimentalWarning -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('/data/termterm.db');console.table(db.prepare('SELECT u.username, (SELECT COUNT(*) FROM items i WHERE i.user_id = u.id) AS items, (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id) AS devices FROM users u ORDER BY u.id').all())"
```

and delete one, with its stored items and device sign-ins, by putting its
username at the end (there is no undo):

```bash
docker exec termterm-sync node --disable-warning=ExperimentalWarning -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('/data/termterm.db');db.exec('PRAGMA foreign_keys = ON');const r=db.prepare('DELETE FROM users WHERE username = ?').run(process.argv[1]);console.log('accounts deleted:',r.changes)" USERNAME
```

Replace `termterm-sync` with your container's name. Devices keep their own
full copy of the vault, so an account deleted by mistake can be recreated from
any of them: turn sync off there and create the account again.

## Releasing

One version number covers the app, the GitHub release and the server image.
It comes from the release itself, not from `package.json` (whose `0.1.0` is
only what source builds report).

The usual way is a label. Merge pull requests as they are ready; they release
nothing on their own. When one of them should ship everything merged so far,
give it a release label, before or after merging it:

| Label | Version change | For |
|---|---|---|
| `release: patch` | 0.3.0 → 0.3.1 | fixes |
| `release: minor` | 0.3.0 → 0.4.0 | new features |
| `release: major` | 0.3.0 → 1.0.0 | breaking changes |

Once that pull request is merged and labelled,
`.github/workflows/release-on-merge.yml` counts on from the latest release and
publishes its merge commit. A second label on the same pull request does not
release it again.

To choose the version yourself, open **Actions → Release → Run workflow** and
enter a version such as `0.2.0`. Pushing a tag does the same:

```bash
git tag v0.2.0
```

```bash
git push origin v0.2.0
```

The workflow runs every test (unit, desktop and mobile end-to-end, and the
Android SSH core), checks that the APK is signed by the release key with the
right version, and checks that every file and the update metadata agree before
anything is published. In order, it:

1. builds the Windows installer, the Linux AppImage and the signed Android APK, all stamped with that version;
2. pushes `ghcr.io/deanbirnie/termterm-server` tagged `0.2.0`, `0.2` and `latest`;
3. creates the GitHub release `v0.2.0` with the installers and the update
   metadata the in-app updater reads.

Use [semantic versioning](https://semver.org): anything else, such as `01.2.0`
or `1.2`, is refused before anything is built. A version with a suffix, such as
`0.3.0-beta.1`, is published as a pre-release: it gets its own image tag but
does not move `latest`, and installed apps are not offered it.

The first time the image is published, GitHub creates the package as private.
To pull it without logging in, open the package on your GitHub profile →
**Package settings → Change visibility → Public**.

## Storage cleanup

`.github/workflows/cleanup.yml` runs weekly and after every release, and
removes what is no longer needed:

| What | Kept |
|---|---|
| GitHub releases, with all their files (installers, APK) | the newest 3, and always the one marked latest; git tags are kept |
| Server image versions | `latest`, `edge` and the newest 3 tagged versions; untagged leftovers are removed |
| CI build artifacts | the newest 3 of each kind, and at most 7 days; release staging copies for 1 day |
| Workflow runs and logs | 30 days |
| Dependency caches | those used in the last 7 days; none for closed pull requests |

The numbers are in the `env` block at the top of that file. To preview a run
without deleting anything, start it from **Actions → Cleanup → Run workflow**
with **dry run** ticked.

## Security model

- The master password never leaves the device and is never stored.
  Argon2id (64 MiB, 3 passes) turns it into a master key, from which two
  independent keys are derived with HKDF: one wraps the random 256-bit vault
  key, the other authenticates to the sync server (which hashes it again with
  scrypt before storing it).
- Every item is encrypted separately with XChaCha20-Poly1305 under the vault
  key, bound to its item id. The server and the vault file on disk contain
  only ciphertext: no labels, addresses, usernames or item types.
- In the desktop app, secrets live only in the Electron main process. The UI
  runs in a sandboxed renderer with a strict CSP and receives redacted data
  (for example "a password is saved", never the password). Private keys cannot
  be read back out through the UI.
- Server host keys are trusted on first use and stored in the vault, so a
  changed key is flagged on all your devices. Credentials are not sent until
  the host key is accepted.
- Keys in an SSH agent (Bitwarden, 1Password, OpenSSH's own; desktop):
  only the public key (and any certificate) is stored in the vault; the
  agent on the computer signs each login and may ask the user to approve it.
  termterm never sees those private keys. With agent forwarding on, a
  server's sign requests for them are passed to the agent, so its approval
  prompt still appears.
- Shared vaults: each sync server account has an X25519 key pair. Its
  private key is on the server sealed with the account's own key; its public
  key can be fetched by anyone signed in there, to add the account to a
  vault. A shared vault's key is sealed to each member's public key, so the
  server still sees only ciphertext. Admins compare a member's key
  fingerprint before adding them, so a dishonest server cannot slip in its
  own key. The server enforces the roles: members cannot change a shared
  vault, except for their own items (the host keys they trust, their own
  key). Removing a member replaces the vault key and re-encrypts everything.
  The server does learn which accounts share a vault, and their usernames.

- The vault locks itself after 15 minutes without input (configurable) and
  when the computer sleeps or its screen is locked. Open SSH sessions keep
  running behind the lock screen.
- On Windows with Windows Hello set up, the vault can be unlocked with
  Windows Hello (face, fingerprint or PIN) instead of the master password
  (Settings → "Unlock with Windows Hello"). The vault key is then encrypted
  with a key derived from a Windows Hello signature, whose private key stays
  in the computer's security chip, so the file on disk is useless without
  Windows Hello and the user. The master password always still works.
  Windows Hello does not replace the master password, which is still needed
  for new devices and sync and cannot be recovered; to keep it from being
  forgotten, the lock screen asks for it if it has not been used on that
  device for 14 days.
- Elsewhere, the vault key can optionally be kept in the operating system's
  credential store (DPAPI, Keychain, or the desktop keyring) so the app opens
  unlocked. Locking the vault removes that stored key until the password is
  next entered.
- The Sync page lists the devices signed in to your account and can sign any
  of them out. Device names are encrypted too.
- Changing the master password re-wraps the vault key and signs your other
  devices out of sync until they enter the new password.

- On Android the vault and the interface run in one process, so the
  desktop's separation between them does not exist there. The app loads no
  remote content, and SSH runs in a native plugin.

Known limits, also listed in the plan: a forgotten master password cannot be
recovered, and a malicious sync server could withhold updates or serve an older
copy of an item (it cannot read or forge one).
