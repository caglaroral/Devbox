# User guide

## Layout

The sidebar has, from the top: **Hosts**, **Sessions**, **Team**, **Settings**, then the **Hosts & Sessions** tree.
The tree lists every host with its sessions and shells. Drag a host (the ⠿ grip, or the row with a mouse) to change the order; its sessions move with it and the
order is the same on every device and on the Hosts / Sessions pages. Hovering an item (always on touch screens) shows two
buttons on its right: a folder (the session's **Files**) and **✕** (close / hide, see below). The bottom-left
corner shows the console version and build commit, e.g. `devbox v0.7.6 · 3f2c1ab`.

## Hosts

- **local** is the machine the console runs on (in the Docker install it is reached over SSH like any other).
- Remote hosts are added on the Hosts page. Authentication:
  - **Add the console's key to authorized_keys** (default): the password is used once to add the console's SSH key to the host's
    `~/.ssh/authorized_keys`; later connections use the key. The password is kept nowhere.
  - **Ask for the password at every connection**: no key on the host and nothing saved anywhere (can be added
    without a password). Opening a session or shell asks for the password; the connection stays open while the
    console page is in view (browse freely) and closes when the tab is hidden (another tab, minimised, phone screen
    off) or closed — then the next session / shell asks again. tmux (and claude
    for a claude session) are checked at that moment; if missing, the session/shell is not opened and the error
    says what is missing. While locked the last known sessions stay listed; closing a shell / deleting a
    session then needs no password (it leaves the list and ends on the host at the next unlock). Switching a key host to this mode
    can also remove the console's key from the host's `authorized_keys`.
  - **Save in this browser only**: the address, user and password stay in that browser's localStorage, encrypted
    with a PIN (scrypt + XChaCha20-Poly1305 from @noble, loaded from jsdelivr; WebCrypto is unavailable on plain
    http). The PIN is set with the first such host and asked once per visit; "Forgot PIN" removes those hosts.
    The console gets only id + label to list the host (locked) and the address + password when it connects,
    and keeps them in memory: no `hosts.json` entry, session records in the runtime tmpfs (gone after a
    console restart; the tmux sessions on the host keep running), the address scrubbed from the log, and its SSH host key saved
    under a hashed name. It behaves like "ask" otherwise (closes when the page is hidden), but reconnects without
    typing anything while the PIN is known. Other browsers / devices don't list it — add it there too. To move a
    host between the console and a browser, delete it and add it again.
  - **Password, saved in Vault**: only for hosts that don't allow key login.
  - **Private key** (pasted, kept in Vault) or **Manual** (you add the console's public key yourself).
- Each host card shows reachability, OS, tmux and claude versions, and buttons for **Shell**, **Test**,
  **Sessions**, **Edit**, **Delete**. Deleting a host also deletes its saved session definitions (the tmux
  sessions on the host keep running).

## Sessions

The Sessions page lists **all hosts' sessions, grouped by host**. Each group header has **Shell** and
**+ New session** for that host. Filters (All / Running / Stopped / Hidden), search, **Start all** and refresh
work across all hosts.

A *session* is a saved record (display name, tmux name, folder, command) plus a tmux window running it —
normally `claude`. **+ New session** lets you choose the host; folder suggestions and the default command come
from that host.

Card buttons: folder (**Files**), history (**Conversations**), **✎** edit, **✕** close; **Connect**, or
**Start** / **Resume** when stopped.

### Closing a session (✕)

| Option | What happens |
|---|---|
| Only remove from view | Nothing stops; it moves to the *Hidden* list. |
| Stop | claude and its tmux window close; the card stays. **Resume** continues the same conversation. |
| Delete | claude exits and the card is deleted. Its claude conversations stay in the folder; a new session there can resume them from **Conversations**. The project folder is not touched. |

### Shells

**Shell** opens a login shell in tmux on that host (`shell-1`, `shell-2`, …). Shells are listed with a `$` in the
tree, are not saved (no record, no autostart), and you can come back to them from any device. `exit` (or ✕)
closes them and they disappear from the list. **✎** gives a shell a name and a start folder (changing it restarts the shell there).

## Claude conversations

Every saved claude session keeps **its own** conversation:

- A new session (or **New conversation** in the ⋯ menu) starts claude with a fresh `--session-id`.
- **Resume** runs `claude --resume <that id>` — two sessions in the same folder never pick up each other's
  conversation.
- `/clear` and claude's own `/resume` are followed (a SessionStart hook reports the conversation claude is in).

**Conversations** (history button on the card, or ⋯ → *Conversations…* in the terminal) lists the folder's
conversations, newest first, with title or first prompt, age and size, the current one marked:

- **Resume** — switch the session to that conversation (claude restarts in the same window; open terminals stay
  attached).
- **Fork** — continue it as a new conversation; the original stays as it is.
- **Delete** — remove its transcript (not allowed for the conversation a running session is in).

Sessions whose command is not plain `claude` (custom flags) are left alone and can only list conversations.

## Files (per session)

Opened from the folder button (card or tree), **Files** in the terminal header, ⋯ → *Files*, or by clicking a
file path printed in the terminal.

- **Folder** — browse from the session's working folder (breadcrumbs, ⌂ back to it, filter, show dotfiles).
- **Recent** — files changed in the last 24 h under the session folder (`.git`, `node_modules`, venvs and
  caches skipped). The quickest way to see what claude just produced.
- Images, PDFs, video and audio are shown inline (**Open** in a new tab, **Download**).
- Text and code open in a code editor (CodeMirror) with syntax highlighting; **Save** or Ctrl+S.
  If the file changed on disk after you opened it (for example claude edited it), saving asks before
  overwriting; an open file you have not edited reloads by itself when it changes.
- Markdown opens rendered (images next to it are shown); **Edit** shows the source.
- HTML pages open rendered too, with their css / js / pictures from the session folder (`../css/x.css` works);
  **Edit** shows the source, **Open** shows the page in a new tab. The page runs sandboxed, as a separate origin:
  it cannot read the console's cookie or call its API, and dotfiles (`.env`, `.git`) are never served to it.
  A preview link works for 4 h after its last use; links starting with `/` point at the console, not the folder.
- Lists refresh every 5 s.
- The list column is resizable: drag its right edge; double-click puts it back.

claude started by the console is told (through `--append-system-prompt`) to print the absolute path of files
you should look at on their own line, so they can be clicked.

## Sending files to a session (📎 Attach)

- **Ctrl+V** a screenshot onto the terminal, **drag and drop** files onto it, or **📎 Attach** (on a phone this
  opens the file / gallery / camera picker).
- Any file type up to 25 MB. It is saved on the session's host in
  `<session folder>/.devbox/uploads/<time>-<original name>` (pasted screenshots: `img-…png`), its path is typed
  into the prompt (not sent) so you can write your message around it.
- `.devbox/` is added to the repository's `.git/info/exclude` (the project's `.gitignore` is not touched).
- Uploads older than 7 days are deleted on the next upload.

## The terminal

- **Buffer terminal** (default): the browser keeps the conversation in its own scrollback buffer, so scrolling
  is local and smooth (GPU rendering via WebGL). Scroll up as far as the buffer goes; **↓ Jump to bottom**
  (or **↓ New output** when something new arrived) brings you back; typing also jumps to the bottom.
- **Classic terminal** (Settings → This device): a tmux client draws the screen; scrolling goes through tmux.
  Use it if something looks wrong in buffer mode.
- One program draws for one size: when two devices show the same session, the one you used last sets the size;
  the other shows *"Sized for a smaller/bigger screen — click/tap to fit here"*. Touching, clicking or typing on
  a device takes the size.
- **Copy / paste with the keyboard**: select text with the mouse, **Ctrl+C** copies it (without a selection
  Ctrl+C is the normal interrupt); **Ctrl+V** pastes. Programs that use the mouse (mc, claude) need
  **Shift**+drag to select.
- Header: **📎 Attach**, **Files**, **A−/A+**, **⋯**. On a phone these (plus Copy / Paste) are in the **⋯** menu.
- **⋯** menu: Send Ctrl‑C, Edit…, Conversations…, Files, Screen text, New conversation, Resume,
  Close…, and a field to send a prompt or slash command.

### Phone

- Tap the terminal for the keyboard. The key bar has two rows: Esc, ⏎ Enter, Tab, Ctrl (opens the keyboard too),
  ^C, ⇧Tab, ⋯, Select, Paste, 📎, ✎ Type on top (swipe it sideways for the rest); arrows and PgUp/PgDn below.
- Swipe to scroll, flick for momentum, pinch to change the font size; a short tap opens the keyboard (holding does
  nothing). Selectable screen text: **Select** on the key bar or ⋯ → *Screen text*.
- The phone keyboard's autocorrect does not cause erase-and-retype at spaces (the console sends only the real
  difference). **✎ Type** opens a normal text box (autocorrect, dictation) and sends it at once.
- Opening or closing the keyboard is instant: the terminal keeps its size and slides up so its last used row
  (the prompt, claude's status line) sits just above the keyboard (rows above are hidden meanwhile); the session
  is not resized or redrawn.

## Settings

- **This device** (stored in this browser only): terminal buffer size (1,000–100,000 lines, default 10,000) and
  the **Classic terminal** switch.
- API keys / environment variables for sessions (kept in the secret store, never shown again).
- New session defaults (command, projects root used for folder suggestions).
- Team board access, secret store, console SSH key.
- **Event log**: terminal connects/disconnects (who closed it, after how long, from which device), host
  reachability, sessions, conversations, uploads, file saves, logins and console restarts. Kept 7 days;
  **Clear log** deletes it.

## Updates

When the console is redeployed, open terminals show *"Console is restarting (update) — your session keeps
running"* and reconnect within seconds (sessions keep running in tmux). If the version changed, a bar offers
**Reload** so the page runs the new code.
