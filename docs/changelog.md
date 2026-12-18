# Changelog

## v0.10.1
- The "session is stopped" panel covers the terminal fully: the last screen (red / green diff lines) no longer
  shows through it (v0.9.8 did this only for the lock panel).
- Files panel: the list column is resizable: drag its right edge (double-click: default width); the width is
  kept in the browser.

## v0.10.0
- Files panel: **HTML pages open rendered** (sandboxed frame, with their css / js / pictures); **Edit** shows the
  source, **Open** shows the page in a new tab. The page cannot reach the console's cookie or API.

## v0.9.9
- File browser: **..** (up one folder) lists the parent right away; it waited for the 5 s refresh before.

## v0.9.8
- The lock panel of an "ask" host covers the terminal fully: the last screen of another session (e.g. red / green
  diff lines) no longer shows through it.

## v0.9.7
- "Ask" hosts: after **Cancel** on the password dialog it no longer comes back by itself every few seconds (live
  updates reconnected the terminal); it opens again only from **Enter password** or by opening a session.

## v0.9.6
- Hosts can be **saved in this browser only**: address and password encrypted with a PIN in localStorage; the
  console keeps nothing about them on disk and other browsers don't list them. The PIN is asked once per visit,
  after that the host reconnects by itself.
- The delete prompt says that saved session definitions are deleted too (since v0.9.5).

## v0.9.5
- Deleting a host also deletes its session records (`boxes/<host>/`); re-adding it starts clean. Folders left
  by hosts deleted earlier are removed at startup.

## v0.9.4
- Phone key bar in **two rows**: special keys on top (Esc, ⏎ Enter, Tab, Ctrl, ^C, ⇧Tab, ⋯, then Select, Paste, 📎,
  ✎ Type sideways), arrows and PgUp / PgDn below, all in view.
- Android: no empty band under the key bar (Firefox reported the system navigation bar as a safe-area inset).

## v0.9.3
- Phone keyboard: the terminal slides up to the **last used row** (the prompt and claude's status line), not to
  the bottom of the screen, so a half-empty screen no longer leaves blank rows between the prompt and the keyboard.
  The "Sized for a bigger screen" note no longer shows while the keyboard is open.
- Key bar: **⏎ Enter** moved next to Esc (it was off screen on a phone); **Ctrl** brings up the keyboard when it is
  closed (for the letter that follows).
- Fix: on a phone, opening another session could leave the terminal throwing errors on every frame (xterm computed
  a NaN scroll position while the terminal page was hidden); such scroll requests are now ignored.

## v0.9.2
- Phone: opening / closing the keyboard is instant. The terminal no longer resizes the session for it (a round
  trip and a full claude redraw each time); it keeps its size and shows its bottom rows above the keyboard.

## v0.9.1
- Fix: after a deploy the browser could keep running the previous `app.js` for hours (static files had no
  `Cache-Control`, so browsers reused them without asking). The page now loads `app.js` / `app.css` with the
  build in the URL, and static files are always revalidated.

## v0.9.0
- "Ask" hosts: a shell (or session) can be **closed without the password** while the host is locked: it leaves
  the list at once and ends on the host at the next unlock (the password dialog on close was a dead end).
- Terminal connection over VPN / flaky networks: the browser pings every 20 s while in view (keeps the path warm,
  finds a dead socket in ~30 s), the server waits 30 s for a pong instead of 15 s (short stalls no longer cut
  the connection), reconnects retry after 0.5–5 s instead of up to 15 s.
- Log: `term.close` says why (`why=no-pong` = the server's heartbeat gave up, otherwise the error type), and
  `term.open` after a drop carries the browser's side (`re=` close code it saw, `re_hidden=` tab hidden then,
  `re_gap=` seconds until back).

## v0.8.9
- "Ask" hosts stay connected **while the console page is in view** (browsing the tree, other pages): they close
  when the tab is hidden (another tab, minimised, phone screen off) or closed; an open terminal of such a host
  closes then too and asks for the password on return.

## v0.8.8
- Sidebar tree without the ⇄ / ⌂ host icons (they stay on the Hosts and Sessions pages).

## v0.8.7
- **Reorder hosts by drag and drop** in the sidebar tree (a host moves with its sessions): the ⠿ grip, or the
  host row with a mouse. The order is kept on the server and also used on the Hosts and Sessions pages.

## v0.8.6
- Shell editor: "Folder" is now **Start folder**.

## v0.8.5
- **Edit for shells** (✎ on the card, ⋯ → Edit…): a name, and the folder (restarts the shell there).

## v0.8.4
- Fix: Enter in the password dialog pressed Cancel (the first button), so the shell / session never opened.

## v0.8.3
- "Ask" hosts: no Unlock / Lock buttons — the password is asked only when a session or shell is opened; tmux
  (and claude for a claude session) are checked then, with a clear error if missing. A locked host is not shown
  as an error. Adding one stays on the Hosts page.

## v0.8.2
- "Ask" hosts: the password is asked **each time a session or shell is opened**. The connection lives while a
  terminal of that host is open and closes 3 s after the last one (60 s after an Unlock without a terminal);
  the last known sessions stay listed while locked.
- Host editor: "Don't save the password" is now **Add the console's key to authorized_keys**.

## v0.8.1
- A host with "ask for the password at every connection" can be added without a password: it is saved locked
  and the password is entered at the first connection (🔒 Unlock).
- Files button also for tmux windows opened outside the console (external), starting in the pane's folder.

## v0.8.0
- **Ask for the password at every connection** (new host authentication): no key on the host, nothing saved;
  the password opens one shared SSH connection, the host shows 🔒 Unlock when it has to be reopened; Lock button;
  switching a key host can remove the console key from `authorized_keys`.
- API errors from unreachable hosts are 502 with the reason (not 500).

## v0.7.17 (not deployed separately)
- Host editor: explicit choice **Don't save the password** (default: used once to install the console key) /
  **Save the password in Vault**, instead of a single "store" checkbox.

## v0.7.16
- Phone: no long-press action on the terminal (it opened the screen text and got in the way of scrolling);
  only a short tap opens the keyboard.

## v0.7.15
- Desktop terminal header without Copy / Paste / Text (Ctrl+C / Ctrl+V; screen text is in the ⋯ menu).
  Phones keep Copy / Paste in the ⋯ menu and key bar.

## v0.7.14
- **Ctrl+C copies** the selected text (without a selection it is still the interrupt); Ctrl+V pastes.

## v0.7.13
- Terminal ANSI colours = GNOME Terminal's default palette (mc and other programs look like they do locally).

## v0.7.12
- Fix: the host editor opened on *Manual*, so saving a host with a stored password or key (even just a
  new label) deleted that credential. It now opens on the current method, and switching to Manual asks first.

## v0.7.11
- Phone ⋯ menu: buttons stay inside the dialog (equal columns; Copy / Paste / Attach and A− / A+ rows);
  "Restart (new conversation)" is now **New conversation**.

## v0.7.10
- Phone: tapping **↓ Jump to bottom** no longer opens the keyboard.

## v0.7.9
- Name shown as **Devbox** (sidebar, browser tab; the tab shows `<session> · Devbox` in a terminal).

## v0.7.8
- ☰ menu icon stretched horizontally (button frame as before v0.7.7).

## v0.7.7
- Wider ☰ menu button on phones.

## v0.7.6
- **↓ Jump to bottom** in the terminal when scrolled up in the buffer (**↓ New output** when something new
  arrived meanwhile) — claude's full-screen mode used to show one.
- Documentation in `docs/`.

## v0.7.5
- Back to the v0.7.2 behaviour: reverts v0.7.3 and v0.7.4 (code identical to v0.7.2 apart from the version).

## v0.7.4 (reverted)
- Handoff panel ("Live on your other device — Continue here") on the device without the window size.

## v0.7.3 (reverted)
- The device without the window size fitted it by changing the font size; `size:WxH:own` ownership flag.

## v0.7.2
- Fix: the Resume / Start buttons in the terminal's "stopped" panel got no clicks (xterm's own layers sat
  above the panel). The stopped panel also replaces a stale "Connecting…" / "Session not found".

## v0.7.1
- WebGL terminal renderer; longer, native-like glide when scrolling locally.

## v0.7.0
- **Buffer terminal**: tmux control mode streams raw output, the browser keeps the scrollback; history replayed
  on connect; exact input via `send-keys -H`; pane size from the server.
- claude runs with `CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1` (inline renderer).
- Settings → This device: terminal buffer size and Classic terminal switch (replace the scroll speed).
- Files button next to ✕ in the sidebar tree.

## v0.6.x — mobile and files
- 0.6.8 touch scroll speed setting (replaced in 0.7.0).
- 0.6.7 own handling of phone keyboard input (no erase + retype at spaces); scroll gain.
- 0.6.6 autocorrect off in the terminal; shorter glide.
- 0.6.5 wheel events straight into the tmux client (no command per swipe step); touch momentum.
- 0.6.4 full-screen programs (claude) get wheel events instead of copy-mode (`[0/0]`).
- 0.6.3 size claims are not typing (fix for 0.6.2 breaking phone scrolling).
- 0.6.2 typing leaves copy-mode left behind by another device.
- 0.6.1 Files: normal filter box; card icons grouped on the right.
- 0.6.0 **Files panel** per session (browse, recent, view, edit with CodeMirror, markdown preview); clickable
  file paths in the terminal; `--append-system-prompt` hint for claude.

## v0.5.x — conversations and polish
- 0.5.5 restart-aware terminals (close code 1012, fast reconnect) and "updated — reload" bar.
- 0.5.4 sidebar menu as buttons (a browser setting underlined links).
- 0.5.3 theme-matching history icon; plain sidebar counts.
- 0.5.2 ✕ on tree items; clearer close dialog; "Hosts & Sessions".
- 0.5.1 claude found in `~/.local/bin`; instantly failing commands stay visible.
- 0.5.0 **claude conversations per session** (pinned ids, SessionStart hook, Conversations dialog with
  Resume / Fork / Delete); size bar; mobile ⋯ menu.

## v0.4.0
- Shells live in tmux and are listed in the tree; one "Shell" name for local and remote hosts.

## v0.3.x
- 0.3.1 attach any file type; console SSH key restored at startup; log times in local time.
- 0.3.0 event log; dead-socket detection; reclaim the terminal size on real use.

## v0.2.0
- Sessions grouped by host, host picker for new sessions, image upload, version display.
