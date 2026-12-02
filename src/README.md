# devbox console

A web console for managing **Claude Code** (`claude`) sessions running in tmux, on this machine and on any number of remote machines, from the browser (phones included). Similar to Termius's web UI: the **Hosts & sessions** tree on the left shows the machines and their sessions. The dot next to each session shows Claude Code's current state.

| Dot | Meaning |
|---|---|
| 🟢 pulsing | Claude Code is working (`esc to interrupt`, `✻ … (3m 19s · ↓ tokens)`) |
| 🟡 | Waiting for approval (`Do you want to proceed?`, `❯ 1. Yes`) |
| ⚪ grey | Idle |
| ○ hollow | Stopped (saved but not running) |
| 🔴 | claude exited (the window is open, *Restart* brings it back) |

## Concepts

- **Host:** "this machine" or a remote machine reached over SSH. Added, edited and deleted with a name, IP / host name, port, user and credentials.
- **Session:** a `claude` running on a host, inside the tmux session named `main`, in the chosen **start folder**. Saved as a record: display name, tmux name, provider label, folder, command, autostart.
  - *Create:* a tmux window opens and `claude` starts in that folder.
  - *Continue:* `claude --continue` resumes the last conversation in that folder.
  - The *Close…* button asks:
    - **Just remove from view:** keeps running; brought back from the "Hidden" list.
    - **Stop:** claude exits, the record stays.
    - **Delete:** exits and the record is deleted.
- **External sessions:** *all* tmux sessions on the machine are scanned. Windows opened outside the console (e.g. `tmux new -s test`) are listed as "external"; they can be watched, hidden or closed.
- **Shell / SSH:** opens a plain login shell on the selected host, outside tmux. Missing installs (tmux, claude) can be done from there.
- **Team:** a shared message board for the sessions on all of the user's hosts. Sessions use `devbox-msg post "…"` / `devbox-msg read`. A remote session's address is `name@host-id`. With "Also type it into the session" the message is typed into the window with `send-keys`.
- **Settings:** API keys (given to sessions as environment variables), new-session defaults, the secret store, the console's SSH public key.

The terminal reaches xterm.js through the console's own PTY ⇄ WebSocket bridge (no ttyd). Every browser tab attaches to tmux as a separate *grouped session*, so each tab can show a different window; the temporary view is removed when the tab closes.

Copy / paste and more:
- **Desktop:** Ctrl+Shift+C copies, Ctrl+V pastes; copying from tmux copy-mode works through OSC 52.
- **Sending files (📎 Attach):** any file type (image, PDF, log, CSV…, up to 25 MB). Paste into the terminal with Ctrl+V (screenshots), drag the file onto the terminal, or use 📎 (on phones: files / gallery / camera). The file is saved in the session's folder under `.devbox/uploads/` as `<time>-<file name>` (kept out of git, deleted after 7 days) and its path is typed into the prompt.
- **Event log:** Settings → Event log: terminal connects / drops, host reachability, sessions, uploads, logins. Daily files under `<data>/users/<user>/logs/`, deleted after 7 days (`DEVBOX_LOG_DAYS`).
- **Phone:** a **long press** on the terminal opens the screen text with native selection handles (Copy selection / Type into terminal). The key bar at the bottom has two rows: Esc, ⏎ Enter, Tab, Ctrl, ^C, ⇧Tab, ⋯, Select, Paste, 📎 and ✎ Type (for dictation / autocorrect) on top, arrows and PgUp / PgDn below. Scrolling drives tmux copy-mode; two fingers change the font size.

## Install: Docker Compose (recommended)

```bash
cd src
cp .env.example .env        # DEVBOX_PUBLIC_URL, DEVBOX_LOCAL_LABEL …
DEVBOX_COMMIT=$(git rev-parse --short HEAD) docker compose up -d --build
```

`DEVBOX_COMMIT` is optional; when given it shows in the version line at the bottom left (`devbox v0.2.0 · a05572c`) and in `/api/whoami`. The version number is in `devbox_console/__init__.py`.

The host machine needs:
- `sshd` running with **password login enabled**. The login screen has the host's sshd (that is, PAM) check the user name / password, like the "Linux PAM" login of Proxmox.
- `tmux` and `claude` installed for every user.

The container manages "this machine" over SSH too, through `host.docker.internal:22`, as the logged-in user. On the first login the console's key is added to that user's `~/.ssh/authorized_keys`. The password is not stored.

Put a TLS reverse proxy (or Tailscale) in front of it. Browser APIs such as clipboard copy need HTTPS; fallbacks work over HTTP as well.

### Secrets: HashiCorp Vault

The `vault` service in the compose file (KV v2, `devbox/` mount) keeps:
- API keys / environment variables
- each user's console SSH private key
- private keys pasted for hosts
- **host passwords, when chosen** ("Save the password in Vault" in the host form; for machines that don't allow key login)

Private keys are written to a 0600 file in tmpfs (`/run/devbox`, RAM) only at connection time.

- **Managed mode (default):** the console initialises Vault on first start (1 key share). It writes the unseal key and the root token to `vault-init.json` (0600) in the `console-data` volume. On every start it unseals Vault and creates a token for itself that can only read and write the `devbox/` path.
  > ⚠️ Since the unseal key sits on the same machine, this mode protects the secrets on disk with Vault's encryption, but someone with access to the `console-data` volume can open Vault. Back up `vault-init.json`, and if you like, take the root token out of it and keep it somewhere else.
- **External Vault:** set `VAULT_ADDR` + `VAULT_TOKEN` (+ `VAULT_MOUNT`) in `compose.yaml`. No init / unseal is done then. The token needs create / read / update / delete on `<mount>/data/*` and `<mount>/metadata/*`.
- Without `VAULT_ADDR` the secrets are kept in 0600 JSON files under `DATA/secrets/`.

## Install: directly (without Docker, PAM)

```bash
pip install -r requirements.txt
./run.sh                    # single user: only the user running it can log in
```

For several users run it as root as a systemd service with `devbox-console.service`. PAM checks the password of whoever logs in; tmux, claude and shell processes start with that user's uid.

## Environment variables

| Variable | Default | |
|---|---|---|
| `DEVBOX_AUTH` | `pam` (`ssh` in the Docker image) | `pam`: in-process PAM, local processes · `ssh`: login through the host's sshd, everything over SSH |
| `DEVBOX_LOCAL_SSH` | `host.docker.internal:22` | "this machine" in `ssh` mode |
| `DEVBOX_LOCAL_LABEL` | hostname | Name shown in the tree |
| `DEVBOX_HOST` / `DEVBOX_PORT` | `127.0.0.1` / `7700` | Listen address |
| `DEVBOX_PUBLIC_URL` | `http://HOST:PORT` | Address the sessions post to the board with (must be reachable from remote machines) |
| `DEVBOX_USERS` | (all) | Users allowed to log in, comma separated |
| `DEVBOX_ALLOW_ROOT` | `0` | root login |
| `DEVBOX_TMUX_SESSION` | `main` | tmux session that holds the sessions |
| `DEVBOX_POLL` | `4` | Status polling interval (s) |
| `DEVBOX_PROJECTS` | `~` | Root of the folder suggestions (changed per host in Settings) |
| `DEVBOX_DEFAULT_CMD` | `claude` | Command of new sessions |
| `DEVBOX_DATA` | `~/.local/share/devbox-console` (root: `/var/lib/devbox-console`, Docker: `/data`) | |
| `VAULT_ADDR` / `VAULT_TOKEN` / `VAULT_MOUNT` | — / — / `devbox` | See Vault |

## Files

```
src/
  devbox_console/app.py          server: auth, host / session CRUD, tmux / SSH, PTY⇄WebSocket, SSE
  devbox_console/secretstore.py  Vault KV v2 / file store
  devbox_console/pam.py          libpam (ctypes)
  devbox_console/static/         index.html, app.js, app.css, login.html (xterm.js from a CDN)
  devbox-msg                     Team board CLI (for sessions; also downloadable from /devbox-msg)
  Dockerfile, compose.yaml, vault/vault.hcl, .env.example
  run.sh, devbox-console.service install without Docker
```
