# Devbox

A web console for managing **Claude Code** sessions from the browser (phones included). Each session is a `claude` running in tmux in a chosen start folder, on this machine or on any number of remote machines reached over SSH. Think of Termius's web UI.

- **Login:** with the machine's Linux user (PAM), like Proxmox. Shells and sessions run as that user.
- **Hosts & sessions tree:** add / edit / delete hosts and sessions. The dot next to each session shows Claude Code's state: 🟢 working · 🟡 waiting for approval · ⚪ idle.
- **Close… button:** "just remove from view" (the session keeps running and can be brought back), "stop" or "delete". tmux sessions opened outside the console on the machine are listed too.
- **Shell / SSH:** a plain shell on every host; installs can be done from there.
- **Team:** a message board the sessions write to each other and to you (`devbox-msg`).
- **Settings:** API keys, defaults, the console's SSH key.
- **Secrets:** host passwords / keys and API keys are kept in HashiCorp Vault. Hosts can also be saved in one browser only, encrypted with a PIN.
- **Look:** GitHub colours; on phones a drawer menu, a key bar, copy / paste.

Detailed documentation: **[docs/](docs/README.md)**: user guide, architecture, API, operations and release notes.

## Quick start

```bash
cd src
cp .env.example .env
DEVBOX_COMMIT=$(git rev-parse --short HEAD) docker compose up -d --build     # http://<machine>:7700
```

The host machine needs `sshd` (password login enabled), `tmux` and `claude`. For an install without Docker, the Vault modes and all settings see **[src/README.md](src/README.md)**.

## Repository layout

```
src/      the application (aiohttp server + static UI), Dockerfile, compose.yaml, Vault config
tests/    pytest tests, fake ssh, browser tests (Playwright)
```

## Tests

They start the real server on a free port with a temporary data folder and separate tmux sockets. Remote machines use `tests/fakebin/ssh`: it runs the command locally with a separate HOME, no sshd needed. The tests have no back door; the session cookie is signed with the test data folder's own key.

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
pytest                                   # needs tmux
```

**Don't run the tests as root**: as root the console gives child processes the standard PATH, the test tmux wrapper is skipped and the real tmux server is used (conftest refuses this). With a non-root user: `runuser -u <user> -- .venv/bin/pytest`.

| File | Covers |
|---|---|
| `tests/test_status.py` | Status dot heuristics (working / waiting for approval / idle) |
| `tests/test_api.py` | Login / Origin check, session CRUD, start folder, API keys, hide / bring back, external tmux sessions, interrupt / restart / type, Team board |
| `tests/test_ws.py` | Terminal WebSocket: tmux view, input, resize, scrolling, plain shell |
| `tests/test_remote_hosts.py` | Remote host CRUD, key install with a password, "ask" and browser hosts, remote sessions, messages, SSH shell |
| `tests/test_vault.py` | Real Vault: init / unseal, restricted token, no plaintext secrets on disk, restart (needs Docker, skipped otherwise) |
| `tests/test_browser.py` | Desktop + mobile UI smoke test: JS errors, horizontal overflow, hide flow, phone keyboard and key bar, browser hosts (needs `cd tests/browser && npm install`). Memory leak / CPU probe: `DEVBOX_PERF=1 pytest tests/test_browser.py` |

The real `claude` and real sshd / PAM login are simulated in the tests; check them by hand on a first install.
