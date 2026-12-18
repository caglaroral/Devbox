"use strict";
/* devbox console — client. No build step; xterm.js from CDN.
 * A "session" = saved record (name, display, provider, start folder, command) + tmux window running claude.
 * Hosts: "local" (this machine) + remote machines over SSH; every host has its own sessions.
 * Routes: #/sessions (all hosts, grouped)  #/h/<host>/sessions  #/h/<host>/term/<name>  #/h/<host>/shell  #/hosts  #/team  #/settings
 */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const isMobile = () => matchMedia("(max-width: 820px)").matches;
const isTouch = () => matchMedia("(pointer: coarse)").matches;
document.documentElement.classList.toggle("android", /Android/i.test(navigator.userAgent));
const isTermRoute = () => S.route === "term" || S.route === "shell";

const S = {
  windows: [], session: "main", host: "", user: "", error: null,
  hostId: "local", hosts: [], login: "",
  current: null,          // session name shown in the terminal
  route: "sessions", filter: "all",
  messages: [], lastMsgId: 0, unread: 0,
  settings: null,
  byHost: {},             // host id -> last snapshot (the Sessions page lists every host)
};

// line icon in the text colour (emoji don't match the theme)
const ICON_HISTORY = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.6 8a5.4 5.4 0 1 0 1.5-3.8"/><path d="M2.4 2.6v2.6H5"/><path d="M8 5.2V8l2 1.4"/></svg>';
const ICON_FOLDER = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M1.8 4.2c0-.7.5-1.2 1.2-1.2h3l1.5 1.6H13c.7 0 1.2.5 1.2 1.2v6.3c0 .7-.5 1.2-1.2 1.2H3c-.7 0-1.2-.5-1.2-1.2z"/></svg>';
const STATUS_LABEL = { working: "Working", waiting: "Waiting for approval", idle: "Idle", shell: "Shell", dead: "Exited", stopped: "Stopped" };
{ let hosts = []; Object.defineProperty(S, "hosts", { get: () => hosts, set: (v) => { hosts = bhFilter(v || []); }, enumerable: true }); }
const cur = () => S.windows.find((w) => w.name === S.current);
const hp = (p) => `#/h/${encodeURIComponent(S.hostId)}/${p}`;
const curHost = () => S.hosts.find((h) => h.id === S.hostId);
// endpoints that act on one host get ?host=<id>
const HOST_SCOPED = /^\/(api\/(sessions|shells|windows|dirs|settings|events|upload|fs)|ws\/term)/;
function withHost(path, host = S.hostId) {
  if (!HOST_SCOPED.test(path)) return path;
  return path + (path.includes("?") ? "&" : "?") + "host=" + encodeURIComponent(host);
}

/* ------------------------------------------------------------------ api */
async function api(path, opts = {}) {
  const r = await fetch(withHost(path, opts.host || S.hostId), {
    ...opts,
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    body: opts.body && typeof opts.body !== "string" ? JSON.stringify(opts.body) : opts.body,
  });
  if (r.status === 401) { location.href = "/login"; throw new Error("login"); }
  if (!r.ok) {
    const err = new Error((await r.text()) || r.statusText);
    if (err.message.includes("locked — enter the password")) { // "ask" host: get the password, then the caller may retry
      err.locked = true;
      // only for actions (not for lists that refresh by themselves, e.g. the Files panel every 5 s)
      if ((opts.method || "GET") !== "GET" && !opts.noUnlock) unlockHost(opts.host || S.hostId, opts.onUnlock);
    }
    throw err;
  }
  return r.json();
}
const sessApi = (name, sub = "", opts = {}) => api(`/api/sessions/${encodeURIComponent(name)}${sub}`, opts);
const termHash = (host, name) => `#/h/${encodeURIComponent(host)}/term/${encodeURIComponent(name)}`;
const hostWindows = (hid) => (hid === S.hostId ? S.windows : S.byHost[hid]?.windows || []);
const findWin = (name, hid = S.hostId) => hostWindows(hid).find((x) => x.name === name);
const hostLabel = (hid) => S.hosts.find((h) => h.id === hid)?.label || (hid === "local" ? S.host : hid);

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg; t.classList.remove("hidden");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add("hidden"), 2400);
}

/* ------------------------------------------------------------------ clipboard */
async function copyText(text) {
  if (!text) { toast("Nothing selected"); return false; }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // plain http on a LAN address: Clipboard API is unavailable, fall back to execCommand.
    const ta = document.createElement("textarea");
    ta.value = text; ta.setAttribute("readonly", ""); ta.style.cssText = "position:fixed;top:-1000px;opacity:0";
    document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy"); ta.remove();
    if (!ok) { openTextDialog(text, "Could not copy — select and copy from here"); return false; }
  }
  toast(`Copied (${text.length} characters)`);
  return true;
}

async function pasteFromClipboard() {
  try {
    const text = await navigator.clipboard.readText();
    if (text) { term.paste(text); if (!isTouch()) term.focus(); return; }
  } catch { /* permission denied or insecure context */ }
  openPasteDialog("Paste", "Could not read the clipboard. Paste the text here (long-press → Paste) and tap Send.");
}

/* ------------------------------------------------------------------ terminal */
const FONT_KEY = "devbox.fontSize";
let fontSize = +(localStorage.getItem(FONT_KEY) || (isMobile() ? 11 : 13));

const term = new Terminal({
  fontFamily: 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", "DejaVu Sans Mono", monospace',
  fontSize, cursorBlink: true, allowProposedApi: true, scrollback: 2000,
  macOptionIsMeta: true, rightClickSelectsWord: false,
  theme: { // page colours (GitHub dark); the 16 ANSI colours are GNOME Terminal's default palette, so programs
           // like mc look the same as in a local GNOME terminal
    background: "#0d1117", foreground: "#e6edf3", cursor: "#2f81f7", cursorAccent: "#0d1117",
    selectionBackground: "rgba(56,139,253,0.4)",
    black: "#171421", red: "#c01c28", green: "#26a269", yellow: "#a2734c", blue: "#12488b", magenta: "#a347ba", cyan: "#2aa1b3", white: "#d0cfcc",
    brightBlack: "#5e5c64", brightRed: "#f66151", brightGreen: "#33da7a", brightYellow: "#e9ad0c", brightBlue: "#2a7bde", brightMagenta: "#c061cb", brightCyan: "#33c7de", brightWhite: "#ffffff",
  },
});
const fit = new FitAddon.FitAddon();
term.loadAddon(fit);
term.loadAddon(new WebLinksAddon.WebLinksAddon());
try { term.loadAddon(new Unicode11Addon.Unicode11Addon()); term.unicode.activeVersion = "11"; } catch {}
term.open($("#term"));
// GPU renderer: redrawing the rows on every scroll step is what made scrolling feel heavy on phones (DOM renderer).
// If the GPU context is lost (backgrounded tab, low memory) xterm falls back to the DOM renderer by itself.
try {
  const gl = new WebglAddon.WebglAddon();
  gl.onContextLoss(() => gl.dispose());
  term.loadAddon(gl);
} catch { /* no WebGL: DOM renderer */ }
// phone keyboards: no autocorrect / suggestions in the terminal. Otherwise at every space the keyboard swaps
// the word for its "corrected" version, which reaches the terminal as erase + retype. (✎ Type keeps autocorrect.)
if (term.textarea) for (const [k, v] of Object.entries({ autocorrect: "off", autocapitalize: "off", autocomplete: "off", spellcheck: "false" }))
  term.textarea.setAttribute(k, v);

// OSC 52: tmux copy-mode (set-clipboard) and many TUIs push copied text this way.
term.parser.registerOscHandler(52, (data) => {
  const b64 = data.slice(data.indexOf(";") + 1);
  if (!b64 || b64 === "?") return true;
  try { copyText(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))); } catch {}
  return true;
});

// Ctrl+C copies when text is selected (the selection is then cleared, so the next Ctrl+C is ^C again); without a
// selection it is ^C as usual. Ctrl+Shift+C / Cmd+C copy too. Ctrl+V / Ctrl+Shift+V / Cmd+V are left to the
// browser: its native paste event works on plain http too and also carries images (see the paste handler below).
term.attachCustomKeyEventHandler((e) => {
  if (e.type !== "keydown") return true;
  const k = e.key.toLowerCase();
  if (k === "c" && !e.altKey && ((e.ctrlKey && e.shiftKey) || ((e.ctrlKey || e.metaKey) && term.hasSelection()))) {
    const text = term.getSelection();
    e.preventDefault();
    copyText(text).then(() => { term.clearSelection(); if (!isTouch()) term.focus(); });
    return false;
  }
  if (k === "v" && ((e.ctrlKey && !e.altKey) || e.metaKey)) return false; // no ^V; the browser fires "paste"
  return true;
});

let restarting = 0;
let wsBuf = false, paneSize = null; // buffer terminal: the pane's size (the browser terminal follows it)
const isBuf = () => wsBuf && wsKind === "tmux";
const wantDims = () => fit.proposeDimensions() || { cols: term.cols, rows: term.rows }; // when the console said it is restarting (close code 1012)
let ws = null, wsKind = null, wsSess = null, wsWanted = false, wsRetry = 0, ctrlArmed = false;
function wsSend(obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function overlay(msg, html = false, solid = false) {
  const o = $("#termOverlay");
  if (!html) o.dataset.stopped = ""; // only showStopped() puts the stopped panel up
  o.classList.toggle("solid", solid); // nothing connected behind it: hide what the terminal showed last
  if (!msg) return o.classList.add("hidden");
  if (html) o.innerHTML = msg; else o.textContent = msg;
  o.classList.remove("hidden");
}
function closeWs() { wsWanted = false; if (ws) { ws.onclose = null; ws.close(); ws = null; } }

/* tmux runs with window-size=latest: a shared window takes the size of the client used last. When the phone
   attaches, the window shrinks and the desktop tab shows dots around a small screen until you type there.
   A focus-in report (ESC [ I) makes this tab the "latest" client again without reaching the program,
   so send it whenever this device is actually in use.
   Only real use of this device claims it (no timer): with two screens open a timer would make them fight. */
let lastClaim = 0;
function claimSize(gap = 500) {
  if (wsKind !== "tmux" || !ws || ws.readyState !== 1 || document.hidden) return;
  const now = Date.now(); if (now - lastClaim < (typeof gap === "number" ? gap : 500)) return;
  lastClaim = now;
  const d = wantDims();
  wsSend({ t: "claim", c: d.cols, r: d.rows }); // not typing: it must not end this device's own scrolling
  $("#sizeBar")?.classList.add("hidden"); // the next snapshot shows the new size
}
window.addEventListener("focus", () => claimSize());

// One program has one size: when another device was used last, say so (instead of a half-empty screen)
// and let a click/tap take the size back.
function updateSizeBar() {
  const bar = $("#sizeBar"), w = S.route === "term" ? cur() : null;
  if ($("#termWrap").classList.contains("kb")) return bar.classList.add("hidden"); // keyboard open: size is kept on purpose
  let have = w && { cols: w.width, rows: w.height }, mine = { cols: term.cols, rows: term.rows };
  if (isBuf()) { have = paneSize; mine = wantDims(); }
  const off = w?.running && have?.cols && ws && wsKind === "tmux" && (have.cols !== mine.cols || Math.abs(have.rows - mine.rows) > 1);
  bar.classList.toggle("hidden", !off);
  if (!off) return;
  const smaller = have.cols < mine.cols;
  bar.innerHTML = `Sized for ${smaller ? "a smaller" : "a bigger"} screen (<b>${have.cols}×${have.rows}</b>) — ${isTouch() ? "tap" : "click"} to fit here`;
}
$("#sizeBar").addEventListener("click", (e) => { e.stopPropagation(); claimSize(0); $("#sizeBar").classList.add("hidden"); });
$("#termWrap").addEventListener("pointerdown", () => claimSize(), true);
$("#termWrap").addEventListener("mouseenter", () => claimSize());
$("#termWrap").addEventListener("mousemove", () => claimSize(2000), { passive: true }); // back at the desk
$("#termWrap").addEventListener("wheel", () => claimSize(2000), { passive: true, capture: true });
$("#termWrap").addEventListener("touchstart", () => claimSize(), { passive: true, capture: true });
term.textarea?.addEventListener("focus", () => claimSize());

/* A socket can look open while it is dead (phone slept, laptop resumed): the terminal just freezes until the
   server's heartbeat gives up. When the tab comes back, ping it and reconnect at once if there is no answer. */
let pongTimer = null;
// how the previous socket ended, sent with the next connect so the console log shows the browser's side too
let lastDrop = null;
function checkAlive(wait = 5000) {
  if (!ws || ws.readyState !== 1 || pongTimer) return;
  const sock = ws;
  wsSend({ t: "ping" });
  pongTimer = setTimeout(() => {
    pongTimer = null;
    if (ws !== sock || document.hidden) return; // hidden: timers are throttled, check again when it is back
    lastDrop = { code: "nopong", hidden: 0, at: Date.now() };
    ws.onclose = null; try { ws.close(); } catch {}
    ws = null; wsRetry = 0;
    if (wsWanted && isTermRoute()) connect();
  }, wait);
}
/* Keepalive: VPNs / NATs drop connections that look idle, and a dead socket is only noticed on the next
   keystroke. A small ping every 20 s keeps the path warm and finds a dead socket within ~30 s. */
setInterval(() => { if (!document.hidden) checkAlive(10000); }, 20000);

function connect() {
  if (ws && ws.readyState <= 1) return;
  const shell = S.route === "shell";
  const w = cur();
  if (!shell && (!w || !w.running)) { closeWs(); showStopped(w); return; }
  wsWanted = true;
  fit.fit();
  wsBuf = !shell && bufferMode(); paneSize = null;
  term.options.scrollback = wsBuf ? bufferLines() : 2000;
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const q = new URLSearchParams({ cols: term.cols, rows: term.rows, ...(shell ? { shell: "1" } : { window: w.id }),
                                  ...(wsBuf ? { mode: "buffer", lines: bufferLines() } : {}),
                                  ...(lastDrop ? { re: lastDrop.code, re_hidden: lastDrop.hidden, re_gap: Math.round((Date.now() - lastDrop.at) / 1000) } : {}) });
  wsKind = shell ? "shell" : "tmux";
  wsSess = shell ? null : w.tmux_session;
  overlay("Connecting…");
  ws = new WebSocket(`${proto}://${location.host}${withHost(`/ws/term?${q}`)}`);
  ws.binaryType = "arraybuffer";
  ws.onopen = () => { lastDrop = null; if (restarting) { restarting = 0; checkVersion(); } wsRetry = 0; overlay(null); term.reset(); wsSend({ t: "resize", c: term.cols, r: term.rows }); lastClaim = 0; setTimeout(claimSize, 300); if (!isTouch()) term.focus(); };
  ws.onmessage = (ev) => {
    if (typeof ev.data === "string") {
      if (ev.data === "pong") { clearTimeout(pongTimer); pongTimer = null; }
      if (ev.data === "locked") { // "ask" host: the password opens the connection for this terminal
        wsWanted = false;
        overlay(`<div class="stopped-box"><b>🔒 ${esc(hostLabel(S.hostId))}</b><span>This host asks for the password at every connection.</span>
          <div><button class="btn primary" data-ov="unlock">Enter password</button></div></div>`, true, true);
        unlockHost(S.hostId, () => { if (isTermRoute()) connect(); });
        return;
      }
      const m = /^size:(\d+)x(\d+)$/.exec(ev.data);
      if (m) { paneSize = { cols: +m[1], rows: +m[2] }; term.resize(paneSize.cols, paneSize.rows); updateSizeBar(); }
      return;
    }
    term.write(new Uint8Array(ev.data));
  };
  ws.onclose = (ev) => {
    ws = null;
    if (!wsWanted) return;
    lastDrop ||= { code: ev.code, hidden: document.hidden ? 1 : 0, at: Date.now() }; // the first close, not the retries
    // 1012 = the console is restarting (deploy): sessions keep running in tmux, it is back in seconds
    if (ev.code === 1012) restarting = Date.now();
    const fast = restarting && Date.now() - restarting < 90000;
    const delay = fast ? 1000 : Math.min(500 * 2 ** wsRetry++, 5000); // short drops (VPN, Wi-Fi) come back fast
    overlay(fast ? "Console is restarting (update) — your session keeps running, reconnecting…"
                 : `Disconnected — retrying in ${Math.round(delay / 1000)} s`);
    setTimeout(() => { if (wsWanted && isTermRoute()) connect(); }, delay);
  };
}

function showStopped(w) {
  term.reset();
  $("#termOverlay").dataset.stopped = w ? w.name : "";
  // solid: nothing runs behind it, and the renderer can keep the last session's rows (red / green diff bands)
  if (!w) return overlay("Session not found", false, true);
  overlay(`<div class="stopped-box"><b>${esc(w.display)}</b><span>This session is stopped. Folder: <code>${esc(shortPath(w.cwd))}</code></span>
    <div><button class="btn primary" data-ov="resume">Resume (--continue)</button> <button class="btn" data-ov="fresh">Start fresh</button></div></div>`, true, true);
}
$("#termOverlay").addEventListener("click", async (e) => {
  const a = e.target.dataset?.ov; if (!a) return;
  if (a === "unlock") return unlockHost(S.hostId, () => { if (isTermRoute()) connect(); });
  await startSession(S.current, a === "resume");
});

function typed(d) {
  if (ctrlArmed && d.length === 1) {
    const c = d.toUpperCase().charCodeAt(0);
    if (c >= 64 && c <= 95) d = String.fromCharCode(c - 64);
    setCtrl(false);
  }
  wsSend({ t: "in", d });
}
term.onData(typed);

/* Phone keyboards (Gboard, Samsung, iOS) compose words and, at every space, put the composed word back in.
   xterm.js reads that as "the word was replaced" and sends erase + retype. On touch screens the console reads
   xterm's hidden textarea itself and sends only the real difference: letters as you type them, nothing extra
   at the space, and only the changed letters when the keyboard really corrects a word. */
const IME_KEEP = "\u200b"; // never let the field be empty: a backspace there would not reach us
function imeDiff(prev, next) {
  let p = 0;
  const n = Math.min(prev.length, next.length);
  while (p < n && prev[p] === next[p]) p++;
  return "\x7f".repeat([...prev.slice(p)].length) + next.slice(p).replace(/\r?\n/g, "\r").replaceAll(IME_KEEP, "");
}
if (isTouch() && term.textarea) {
  const ta = term.textarea, box = $("#term");
  let last = "";
  const reset = () => { ta.value = IME_KEEP; last = IME_KEEP; try { ta.setSelectionRange(1, 1); } catch {} };
  const flush = () => { const d = imeDiff(last, ta.value); last = ta.value; if (d) typed(d); };
  const mine = (e) => e.target === ta;
  reset();
  ta.addEventListener("focus", () => { if (!ta.value) reset(); });
  for (const ev of ["compositionstart", "compositionupdate", "keypress", "beforeinput"])
    box.addEventListener(ev, (e) => { if (mine(e)) e.stopImmediatePropagation(); }, true);
  box.addEventListener("compositionend", (e) => { if (!mine(e)) return; e.stopImmediatePropagation(); flush(); }, true);
  box.addEventListener("input", (e) => {
    if (!mine(e)) return;
    e.stopImmediatePropagation();
    flush();
    if (!e.isComposing && (ta.value === "" || ta.value.includes("\n") || ta.value.length > 300)) reset();
  }, true);
  box.addEventListener("keydown", (e) => {
    if (!mine(e)) return;
    const k = e.key;
    if (e.isComposing || e.keyCode === 229) { e.stopImmediatePropagation(); return; } // the input event carries it
    if (k === "Enter") { e.stopImmediatePropagation(); e.preventDefault(); typed("\r"); reset(); return; }
    if ((k === "Backspace" || (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey))) {
      e.stopImmediatePropagation(); return; // the field changes → input → diff
    }
    // Esc, Tab, arrows, Ctrl+… (keybar or a hardware keyboard): xterm handles them as usual
  }, true);
}
term.onBinary((d) => wsSend({ t: "bin", d: btoa(d) }));

// Phone keyboard: it shrinks the page (interactive-widget=resizes-content). Resizing the pane for it costs a
// round trip and a full claude redraw each time the keyboard opens or closes, so the terminal keeps its size and
// slides up instead: the last used row (the cursor, or text below it such as claude's status line) sits just above
// the keyboard; the rows above it are clipped and the empty rows below it are hidden until the keyboard closes.
// The full size is taken only while not typing (or when the box grows / turns), never mid-animation.
let fullW = 0, fullH = 0, fullTermH = 0, pinRaf = 0;
function lastUsedRow() {
  const b = term.buffer.active;
  let last = b.cursorY;
  for (let y = term.rows - 1; y > last; y--) {
    if (b.getLine(b.viewportY + y)?.translateToString(true).trim()) { last = y; break; }
  }
  return b.viewportY < b.baseY ? term.rows - 1 : last; // scrolled back: show the bottom of what is on screen
}
function pinShift() {
  const wrap = $("#termWrap"), el = $("#term");
  if (!wrap.classList.contains("kb")) return;
  const screen = el.querySelector(".xterm-screen");
  const cellH = screen ? screen.offsetHeight / term.rows : 0;
  const used = (screen ? screen.offsetTop : 0) + (lastUsedRow() + 1) * cellH + 4;
  const room = fullTermH - wrap.clientHeight;  // how far it can go down before a gap opens at the top
  el.style.bottom = -Math.max(0, Math.min(room, fullTermH - used)) + "px";
}
const pinLater = () => { if (!pinRaf && $("#termWrap").classList.contains("kb")) pinRaf = requestAnimationFrame(() => { pinRaf = 0; pinShift(); }); };
term.onWriteParsed(pinLater); term.onCursorMove(pinLater);
function keyboardPin() {
  const wrap = $("#termWrap"), el = $("#term");
  const w = wrap.clientWidth, h = wrap.clientHeight;
  if (!isTouch() || !w || !h) return false;
  const a = document.activeElement;
  const typing = !!a && (a.tagName === "TEXTAREA" || a.tagName === "INPUT") && wrap.contains(a);
  const kb = typing && w === fullW && h < fullH - 60;
  wrap.classList.toggle("kb", kb);
  if (kb) { el.style.height = fullTermH + "px"; $("#sizeBar").classList.add("hidden"); pinShift(); return true; }
  el.style.height = ""; el.style.bottom = "";
  if (!typing || w !== fullW || h >= fullH) { fullW = w; fullH = h; fullTermH = el.clientHeight; }
  return typing && w === fullW && h < fullH;  // keyboard still sliding in: no pane resize for that either
}

let resizeTimer;
new ResizeObserver(() => {
  if (keyboardPin()) { clearTimeout(resizeTimer); return; }
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (!isTermRoute()) return;
    sendSize();
    updateSizeBar();
  }, 80);
}).observe($("#termWrap"));

function setFont(n) {
  fontSize = Math.max(8, Math.min(24, n));
  localStorage.setItem(FONT_KEY, fontSize);
  term.options.fontSize = fontSize;
  sendSize();
}
// classic: the browser terminal fits its box and tmux follows; buffer: ask for that size, the server answers
// with the pane's size ("size:") and the browser terminal takes exactly that (raw output is laid out for it)
function sendSize() {
  if (isBuf()) { const d = wantDims(); wsSend({ t: "resize", c: d.cols, r: d.rows }); return; }
  fit.fit(); wsSend({ t: "resize", c: term.cols, r: term.rows });
}
$("#fontMinus").onclick = () => setFont(fontSize - 1);
$("#fontPlus").onclick = () => setFont(fontSize + 1);

// terminal of this device (Settings → This device): "buffer" keeps the scrollback in the browser (native scrolling),
// "classic" lets a tmux client draw the screen. Plus how many lines the buffer keeps.
const MODE_KEY = "devbox.termMode", LINES_KEY = "devbox.bufferLines", LINES_DEFAULT = 10000;
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };
const bufferMode = () => store.get(MODE_KEY) !== "classic";
const bufferLines = () => Math.max(1000, Math.min(100000, +store.get(LINES_KEY) || LINES_DEFAULT));
const scrollGain = () => (localScroll() ? 1.4 : 1.8);
// buffer terminal with a normal screen: scrolling happens in the browser (no server round trip)
const localScroll = () => S.route === "shell" || (isBuf() && term.buffer.active.type === "normal");
function showTermSettings() {
  $("#bufLines").value = bufferLines(); $("#bufLinesVal").textContent = bufferLines().toLocaleString();
  $("#classicTerm").checked = !bufferMode();
}
function reconnectTerm() { if (isTermRoute()) { closeWs(); requestAnimationFrame(connect); } }
$("#bufLines").addEventListener("input", (e) => { store.set(LINES_KEY, +e.target.value); showTermSettings(); });
$("#bufLines").addEventListener("change", reconnectTerm);
$("#classicTerm").addEventListener("change", (e) => { store.set(MODE_KEY, e.target.checked ? "classic" : "buffer"); showTermSettings(); reconnectTerm(); });
showTermSettings();

/* touch: swipe = scroll, pinch = font size, short tap = keyboard */
(() => {
  const el = $("#termWrap");
  let y0 = null, acc = 0, pinch0 = null, f0 = fontSize, moved = false, tDown = 0;
  let vel = 0, t0 = 0, glideRaf = 0;
  const scrollBy = () => { // whole lines out of the accumulated finger movement
    const unit = lineH() / scrollGain(), n = Math.trunc(acc / unit);
    if (!n) return;
    moved = true; acc -= n * unit;
    if (S.route === "shell" || (isBuf() && term.buffer.active.type === "normal")) term.scrollLines(-n); // local, instant
    else wsSend({ t: "scroll", n });
  };
  const stopGlide = () => { cancelAnimationFrame(glideRaf); glideRaf = 0; };
  function glide() { // momentum after a flick, like native scrolling
    stopGlide();
    let last = performance.now();
    const step = (now) => {
      const dt = Math.min(48, now - last); last = now;
      acc += vel * dt; scrollBy();
      // local scrolling: a long, native-like glide; remote (classic / full-screen program): short, clean stop
      const local = localScroll();
      vel *= Math.pow(local ? 0.9972 : 0.993, dt);
      if (Math.abs(vel) > (local ? 0.04 : 0.12)) glideRaf = requestAnimationFrame(step); else stopGlide();
    };
    glideRaf = requestAnimationFrame(step);
  }
  const lineH = () => fontSize * 1.2;
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  el.addEventListener("touchstart", (e) => {
    if (e.target.closest(".stopped-box, #jumpBottom")) return; // their own taps: no scroll, no keyboard
    moved = false; stopGlide(); vel = 0; t0 = performance.now();
    if (e.touches.length === 2) { pinch0 = dist(e.touches); f0 = fontSize; y0 = null; }
    else if (e.touches.length === 1) {
      y0 = e.touches[0].clientY; acc = 0; tDown = performance.now();
    }
  }, { passive: true });
  el.addEventListener("touchmove", (e) => {
    if (pinch0 && e.touches.length === 2) {
      const n = Math.max(8, Math.min(24, Math.round(f0 * dist(e.touches) / pinch0)));
      if (n !== fontSize) { fontSize = n; term.options.fontSize = n; }
      e.preventDefault(); return;
    }
    if (y0 == null) return;
    const y = e.touches[0].clientY, now = performance.now();
    if (now > t0) vel = 0.8 * ((y - y0) / (now - t0)) + 0.2 * vel; // px/ms, smoothed: the flick speed
    t0 = now;
    acc += y - y0; y0 = y;
    scrollBy();
    e.preventDefault();
  }, { passive: false, capture: true });
  el.addEventListener("touchend", (e) => {
    if (e.target.closest(".stopped-box, #jumpBottom")) return; // their own taps: no scroll, no keyboard
    const pinched = !!pinch0;
    if (pinch0) { pinch0 = null; setFont(fontSize); }
    y0 = null;
    if (moved && Math.abs(vel) > 0.25 && performance.now() - t0 < 80) glide(); // flick: keep going, slowing down
    // a short tap opens the keyboard; holding without moving (a scroll that did not start) does nothing.
    // No long-press action: it got in the way of scrolling (screen text is in the ⋯ menu / key bar).
    if (!moved && !pinched && performance.now() - tDown < 450) term.focus();
  }, { passive: true });
  el.addEventListener("contextmenu", (e) => { if (isTouch()) e.preventDefault(); });
})();

/* files: paste / drop / 📎 → saved into <session folder>/.devbox/uploads on its host, path typed into the prompt */
const UPLOAD_MAX = 25 * 1024 * 1024;
const realFiles = (list) => [...(list || [])].filter(Boolean);
async function sendFiles(files) {
  if (!files.length) return;
  if (!isTermRoute() || (S.route === "term" && !cur()?.running)) return toast("Open a running session first");
  const w = S.route === "term" ? cur() : null, paths = [];
  for (const f of files) {
    if (f.size > UPLOAD_MAX) { toast(`${f.name || "file"}: larger than 25 MB`); continue; }
    toast(`Sending ${f.name || "file"} (${Math.ceil(f.size / 1024)} KB)…`);
    try {
      const q = "?" + new URLSearchParams({ ...(w ? { window: w.id } : {}), ...(f.name && f.name !== "image.png" ? { name: f.name } : {}) });
      const r = await fetch(withHost(`/api/upload${q}`), { method: "POST", body: f, headers: { "Content-Type": f.type || "application/octet-stream" } });
      if (r.status === 401) { location.href = "/login"; return; }
      if (!r.ok) throw new Error((await r.text()) || r.statusText);
      paths.push((await r.json()).path);
    } catch (e) { toast(`Upload failed: ${e.message}`); }
  }
  if (!paths.length) return;
  const quote = (p) => (/^[\w@%+=:,./~-]+$/.test(p) ? p : `'${p.replace(/'/g, "'\\''")}'`);
  term.paste(paths.map(quote).join(" ") + " "); // like dropping files on a local terminal: claude attaches them
  toast(paths.length === 1 ? `Sent: ${paths[0].split("/").slice(-3).join("/")}` : `${paths.length} files sent`);
  if (!isTouch()) term.focus();
}
$("#termWrap").addEventListener("paste", (e) => {
  const files = realFiles([...(e.clipboardData?.items || [])].filter((i) => i.kind === "file").map((i) => i.getAsFile()));
  if (!files.length) return; // plain text: xterm pastes it
  e.preventDefault(); e.stopPropagation();
  sendFiles(files);
}, true);
(() => {
  const el = $("#termWrap");
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  el.addEventListener("dragenter", (e) => { if (!hasFiles(e)) return; depth++; el.classList.add("dropping"); e.preventDefault(); });
  el.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
  el.addEventListener("dragleave", () => { if (--depth <= 0) { depth = 0; el.classList.remove("dropping"); } });
  el.addEventListener("drop", (e) => {
    depth = 0; el.classList.remove("dropping");
    if (!hasFiles(e)) return;
    e.preventDefault();
    const files = realFiles(e.dataTransfer.files);
    if (files.length) sendFiles(files);
  });
})();
const pickFiles = () => { $("#attachInput").value = ""; $("#attachInput").click(); };
$("#attachInput").addEventListener("change", (e) => sendFiles(realFiles(e.target.files)));
$("#attachBtn").onclick = pickFiles;

/* mouse wheel (desktop): same path as touch scrolling, so full-screen programs like claude get wheel events
   and anything else scrolls tmux's history (otherwise the wheel turned into arrow keys or did nothing) */
let wheelAcc = 0;
term.attachCustomWheelEventHandler?.((e) => {
  if (S.route !== "term" || wsKind !== "tmux" || e.ctrlKey || isBuf()) return true; // buffer: xterm scrolls / reports the wheel itself
  wheelAcc += e.deltaMode === 1 ? e.deltaY : e.deltaMode === 2 ? e.deltaY * term.rows : e.deltaY / (fontSize * 1.2);
  const n = Math.trunc(wheelAcc);
  if (n) { wheelAcc -= n; wsSend({ t: "scroll", n: -Math.max(-30, Math.min(30, n)) }); }
  e.preventDefault();
  return false;
});

/* "↓ Jump to bottom" when scrolled up in the terminal's own buffer (claude's full-screen mode had one) */
let newWhileUp = false;
function updateJump() {
  const b = term.buffer.active, up = isTermRoute() && b.type === "normal" && b.baseY - b.viewportY > 3;
  if (!up) newWhileUp = false;
  const btn = $("#jumpBottom");
  btn.classList.toggle("hidden", !up);
  btn.textContent = newWhileUp ? "↓ New output" : "↓ Jump to bottom";
  btn.classList.toggle("new", newWhileUp);
}
// xterm 5.5's viewport can ask to scroll by NaN lines (its row height is 0 while the terminal is hidden, e.g. on
// another page); the position then stays NaN and every later frame fails in the WebGL renderer ("reading
// 'loadCell'"). Ignore such requests (private API of the pinned xterm version; skipped if it is not there).
(() => {
  const bs = term._core?._bufferService;
  if (!bs || typeof bs.scrollLines !== "function") return;
  const scrollLines = bs.scrollLines.bind(bs);
  bs.scrollLines = (n, ...rest) => (Number.isFinite(n) ? scrollLines(n, ...rest) : undefined);
})();
term.onScroll(updateJump);
term.onWriteParsed(() => {
  const b = term.buffer.active;
  if (b.baseY - b.viewportY > 3 && !newWhileUp) { newWhileUp = true; updateJump(); }
});
$("#jumpBottom").addEventListener("pointerdown", (e) => e.preventDefault()); // keep the keyboard as it is
$("#jumpBottom").addEventListener("click", (e) => { e.stopPropagation(); term.scrollToBottom(); newWhileUp = false; updateJump(); });

/* keybar */
const KEYS = { esc: "\x1b", tab: "\t", shifttab: "\x1b[Z", up: "\x1b[A", down: "\x1b[B", right: "\x1b[C", left: "\x1b[D", enter: "\r", ctrlc: "\x03" };
function setCtrl(on) { ctrlArmed = on; $("#ctrlKey").classList.toggle("on", on); }
$("#keybar").addEventListener("pointerdown", (e) => e.preventDefault()); // keep the soft keyboard open
$("#keybar").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.mod === "ctrl") {  // armed: the next letter is sent as Ctrl+letter, so bring up the keyboard for it
    setCtrl(!ctrlArmed);
    if (ctrlArmed && document.activeElement !== term.textarea) term.focus();
    return;
  }
  const k = b.dataset.key, a = b.dataset.action;
  const local = S.route === "shell" || (isBuf() && term.buffer.active.type === "normal");
  if (k === "pgup") return local ? term.scrollPages(-1) : wsSend({ t: "scroll", page: 1 });
  if (k === "pgdn") return local ? term.scrollPages(1) : wsSend({ t: "scroll", page: -1 });
  if (k) return wsSend({ t: "in", d: KEYS[k] });
  if (a === "select") return term.hasSelection() ? copyText(term.getSelection()) : openScreenText();
  if (a === "paste") return pasteFromClipboard();
  if (a === "attach") return pickFiles();
  if (a === "manage") return openManage();
  if (a === "compose") return openPasteDialog("Type", "Comfortable typing with autocorrect and dictation. Send passes it to the terminal.", true);
});

/* selection view / paste dialogs */
let textLines = 300;
function openTextDialog(text, title = "Screen text") {
  $("#textDlg h2").textContent = title;
  const ta = $("#textArea"); ta.value = text;
  if (!$("#textDlg").open) $("#textDlg").showModal();
  ta.blur(); // no soft keyboard; a readonly textarea still allows native selection handles
  requestAnimationFrame(() => (ta.scrollTop = ta.scrollHeight));
}
function xtermBufferText(maxLines) {
  const b = term.buffer.active, out = [];
  for (let i = Math.max(0, b.length - maxLines); i < b.length; i++) {
    const line = b.getLine(i); if (!line) continue;
    if (line.isWrapped && out.length) out[out.length - 1] += line.translateToString(true);
    else out.push(line.translateToString(true));
  }
  return out.join("\n").replace(/\s+$/, "") + "\n";
}
async function openScreenText(more = false) {
  textLines = more ? Math.min(textLines * 4, isBuf() ? bufferLines() : 5000) : 300;
  try {
    const w = cur();
    let text;
    if (S.route === "shell" || isBuf()) text = xtermBufferText(textLines); // the browser has the whole buffer
    else if (w?.running) text = (await api(`/api/windows/${encodeURIComponent(w.id)}/capture?lines=${textLines}`)).text;
    else return;
    openTextDialog(text);
  } catch (e) { toast(e.message); }
}
const taSelection = () => { const ta = $("#textArea"); return ta.value.slice(ta.selectionStart, ta.selectionEnd); };
$("#textClose").onclick = () => $("#textDlg").close();
$("#textCopyAll").onclick = () => copyText($("#textArea").value);
$("#textCopySel").onclick = () => { const t = taSelection() || String(getSelection() || ""); t ? copyText(t) : toast("Select some text first"); };
$("#textPasteSel").onclick = () => {
  const t = taSelection() || String(getSelection() || "");
  if (!t) return toast("Select some text first");
  term.paste(t); $("#textDlg").close(); toast("Typed into the terminal");
};
$("#textMore").onclick = () => openScreenText(true);
$$(".text-actions .btn").forEach((b) => b.addEventListener("pointerdown", (e) => e.preventDefault())); // keep selection

function openPasteDialog(title, hint, enter = false) {
  $("#pasteTitle").textContent = title; $("#pasteHint").textContent = hint;
  $("#pasteArea").value = ""; $("#pasteEnter").checked = enter;
  $("#pasteDlg").showModal(); $("#pasteArea").focus();
}
$("#pasteDlg").addEventListener("close", () => {
  if ($("#pasteDlg").returnValue !== "ok") return;
  const text = $("#pasteArea").value;
  if (text) term.paste(text);
  if ($("#pasteEnter").checked) setTimeout(() => wsSend({ t: "in", d: "\r" }), 120);
  if (!isTouch()) term.focus();
});
$("#pasteArea").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $("#pasteDlg").close("ok"); }
});

/* ------------------------------------------------------------------ session actions */
function applySnapshot(snap) {
  if (snap.host_id) S.byHost[snap.host_id] = snap;
  if (snap.host_id && snap.host_id !== S.hostId) { renderCards(); renderSidebar(); return; }
  Object.assign(S, { windows: snap.windows, session: snap.session, host: snap.host, user: snap.user || S.user,
    login: snap.login || snap.user, error: snap.error });
  renderAll();
  // the session we look at was started/stopped elsewhere: (re)connect or show the stopped panel
  if (S.route === "term") {
    const w = cur();
    // the window we look at is gone (e.g. `exit` in a shell): leave instead of showing another tmux window.
    // Only once it was seen: a late snapshot from before the window existed must not count.
    if (w) applySnapshot.seen = `${S.hostId}/${S.current}`;
    else if (S.current && applySnapshot.seen === `${S.hostId}/${S.current}`) {
      applySnapshot.seen = null; closeWs(); toast(`${S.current} closed`); go("#/sessions"); return;
    }
    // a locked "ask" host: the password is asked when the user acts (opens it, "Enter password"), not by itself
    if (w?.running && (!ws || wsKind !== "tmux")) { if (!curHost()?.locked) { overlay(null); connect(); } }
    else if (w && !w.running && (ws || $("#termOverlay").dataset.stopped !== w.name)) { closeWs(); showStopped(w); } // (also replaces "Connecting…"/"not found")
  }
}

async function startSession(name, resume = true, host = S.hostId) {
  try {
    applySnapshot(await sessApi(name, "/start", { method: "POST", body: { resume }, host }));
    toast(resume ? "Resuming (--continue)" : "Started");
    go(termHash(host, name));
  } catch (e) { toast(e.message); }
}
async function stopSession(name, confirmed = false, host = S.hostId) {
  if (!confirmed && !confirm(`Stop "${name}"? claude exits, the saved session stays; you can resume it later.`)) return false;
  try { applySnapshot(await sessApi(name, "/stop", { method: "POST", host })); toast("Stopped"); return true; } catch (e) { toast(e.message); return false; }
}
async function deleteSession(name, confirmed = false, host = S.hostId) {
  if (!confirmed && !confirm(`Delete "${name}"? It is stopped if running and the saved session is deleted. (The project folder is not touched.)`)) return false;
  try {
    applySnapshot(await sessApi(name, "", { method: "DELETE", host })); toast("Deleted");
    if (S.current === name && S.route === "term" && host === S.hostId) go("#/sessions");
    return true;
  } catch (e) { toast(e.message); return false; }
}
function openSession(name, host = S.hostId) {
  if (host === S.hostId && !findWin(name, host)) return;
  go(termHash(host, name));
}

// restart claude of a saved session: resume=true → its own conversation, false → a new one
async function restartSession(name, resume = true, host = S.hostId) {
  try {
    applySnapshot(await sessApi(name, "/restart", { method: "POST", body: { resume }, host }));
    toast(resume ? "Resumed" : "New conversation started");
    if (S.route !== "term" || S.current !== name) go(termHash(host, name));
  } catch (e) { toast(e.message); }
}

/* claude conversations of a session (transcripts in its folder): resume one, fork one, delete one */
let cv = { name: null, host: null };
async function openConversations(name, host = S.hostId) {
  cv = { name, host };
  const w = findWin(name, host);
  $("#cvTitle").textContent = `Conversations · ${w?.display || name}`;
  $("#cvInfo").textContent = "Loading…"; $("#cvList").innerHTML = "";
  if (!$("#convDlg").open) $("#convDlg").showModal();
  try {
    const r = await sessApi(name, "/conversations", { host });
    if (cv.name !== name) return;
    $("#cvInfo").textContent = `Claude conversations in ${shortPath(r.cwd)} on ${hostLabel(host)}, newest first.` +
      (r.claude ? " Resume switches this session to that conversation (claude restarts); Fork continues it as a new one." :
        " This session does not run plain `claude`, so it can only list them.");
    const kb = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`);
    $("#cvList").innerHTML = r.conversations.map((c) => {
      const cur = c.id === r.current;
      return `<li class="${cur ? "cur" : ""}" data-cid="${esc(c.id)}">
        <div class="cv-main"><b>${esc(c.title || c.prompt || "(no prompt)")}</b>
          ${c.title && c.prompt ? `<span class="muted small">${esc(c.prompt)}</span>` : ""}
          <span class="cv-meta">${cur ? "● current · " : ""}${esc(ago(c.mtime))} · ${kb(c.size)} · ${esc(c.id.slice(0, 8))}</span></div>
        <div class="cv-act">${r.claude ? `${cur && r.running ? "" : `<button class="btn primary" data-cv="resume">Resume</button>`}
          <button class="btn" data-cv="fork" title="Continue as a new conversation (the original stays as it is)">Fork</button>` : ""}
          ${cur && r.running ? "" : `<button class="btn danger" data-cv="delete">Delete</button>`}</div>
      </li>`;
    }).join("") || `<li class="muted">No conversations in this folder yet.</li>`;
  } catch (e) { $("#cvInfo").textContent = e.message; }
}
$("#cvClose").onclick = () => $("#convDlg").close();
$("#cvList").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-cv]"); if (!b) return;
  const cid = b.closest("[data-cid]").dataset.cid, a = b.dataset.cv, { name, host } = cv;
  const w = findWin(name, host);
  if (a === "delete" && !confirm("Delete this conversation's transcript? This cannot be undone.")) return;
  if (a !== "delete" && w?.running && !confirm("claude in this session restarts in that conversation. Continue?")) return;
  b.disabled = true;
  try {
    applySnapshot(await api(`/api/sessions/${encodeURIComponent(name)}/conversations/${cid}`, { method: "POST", body: { action: a }, host }));
    if (a === "delete") { toast("Deleted"); openConversations(name, host); return; }
    $("#convDlg").close(); toast(a === "fork" ? "Forked — new conversation" : "Resumed");
    go(termHash(host, name));
  } catch (err) { toast(err.message); b.disabled = false; }
});

// "Shell": a login shell in tmux on that host (not saved). Listed with the sessions, so you can come back to it.
async function openShell(host = S.hostId) {
  try {
    const r = await api("/api/shells", { method: "POST", body: {}, host, onUnlock: () => openShell(host) });
    applySnapshot(r);
    go(termHash(host, r.name));
  } catch (e) { if (!e.locked) toast(e.message); }
}

async function hideSession(name, hidden = true, host = S.hostId) {
  try {
    applySnapshot(await sessApi(name, "/hide", { method: "POST", body: { hidden }, host }));
    toast(hidden ? "Removed from view — still running on the machine" : "Brought back");
    return true;
  } catch (e) { toast(e.message); return false; }
}

/* "Close…": ask whether to really end it or only remove it from the view */
let clName = null, clHost = null;
function closeAsk(name, host = S.hostId) {
  const w = findWin(name, host); if (!w) return;
  if (w.shell) { // nothing to keep: a shell is not saved
    if (confirm(`Close ${w.display}? The shell and anything running in it end.`)) deleteSession(name, true, host);
    return;
  }
  clName = name; clHost = host;
  $("#clTitle").textContent = `Close ${w.display}`;
  $("#clInfo").textContent = w.running
    ? `${w.external ? "tmux window opened outside the console" : "Running session"} · ${hostLabel(host)} · ${shortPath(w.cwd)}`
    : `Stopped session · ${hostLabel(host)}`;
  const stop = $('#closeDlg [data-cl="stop"]'), del = $('#closeDlg [data-cl="delete"]'), hide = $('#closeDlg [data-cl="hide"]');
  stop.classList.toggle("hidden", !w.running);
  del.classList.toggle("hidden", !!w.external);
  hide.classList.toggle("hidden", !!w.hidden);
  $("#clStopT").textContent = w.external ? "Close window" : "Stop";
  $("#clStopD").textContent = w.external
    ? "The tmux window and the program in it are terminated (kill-window)."
    : 'claude and its tmux window close; the session card stays. "Resume" continues the same conversation where it left off.';
  $("#closeDlg").showModal();
}
$("#closeDlg").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-cl]"); if (!b) return;
  const a = b.dataset.cl, name = clName, host = clHost;
  $("#closeDlg").close();
  if (a === "cancel" || !name) return;
  let ok = false;
  if (a === "hide") ok = await hideSession(name, true, host);
  if (a === "stop") ok = await stopSession(name, true, host);
  if (a === "delete") ok = await deleteSession(name, true, host);
  if (ok) closeEditor();
  const here = S.current === name && S.route === "term" && host === S.hostId;
  if (ok && here) go("#/sessions");
});

/* manage dialog (inside a terminal) */
function openManage() {
  const w = cur(); if (!w || S.route !== "term") return;
  $("#mgTitle").textContent = `${w.display} (${w.name})`;
  $("#mgSend").value = "";
  $$("#manageDlg [data-mg]").forEach((b) => {
    const needsRun = ["interrupt", "send", "text", "copy", "paste", "attach"].includes(b.dataset.mg);
    b.disabled = (needsRun && !w.running) || (w.external && ["edit", "restart", "resume", "convs"].includes(b.dataset.mg))
      || (w.shell && ["restart", "resume", "convs"].includes(b.dataset.mg))
      || (b.dataset.mg === "convs" && !w.saved);
  });
  $("#manageDlg").showModal();
}
async function winAction(body) { return api(`/api/windows/${encodeURIComponent(cur().id)}/action`, { method: "POST", body }); }
$("#manageBtn").onclick = openManage;
$("#manageDlg").addEventListener("click", async (e) => {
  const a = e.target.dataset?.mg; if (!a) return;
  const dlg = $("#manageDlg"), w = cur();
  try {
    if (a === "close") dlg.close();
    if (a === "interrupt") { await winAction({ action: "interrupt" }); toast("Ctrl‑C sent"); }
    if (a === "edit") { dlg.close(); w.shell ? openShellEditor(w.name, S.hostId) : openEditor(w.name, S.hostId); }
    if (a === "restart" || a === "resume") {
      if (w.running && !confirm(a === "restart" ? "Restart claude with a new conversation in the same folder?" : "Restart claude in this session's conversation?")) return;
      dlg.close(); await restartSession(w.name, a === "resume");
    }
    if (a === "convs") { dlg.close(); openConversations(w.name); }
    if (a === "files") { dlg.close(); openFiles(w.name); }
    if (a === "copy") { dlg.close(); term.hasSelection() ? copyText(term.getSelection()) : openScreenText(); }
    if (a === "paste") { dlg.close(); pasteFromClipboard(); }
    if (a === "attach") { dlg.close(); pickFiles(); }
    if (a === "fontminus") setFont(fontSize - 1);
    if (a === "fontplus") setFont(fontSize + 1);
    if (a === "text") { dlg.close(); openScreenText(); }
    if (a === "closeask") { dlg.close(); closeAsk(w.name); }
    if (a === "send" && $("#mgSend").value) {
      await winAction({ action: "send", text: $("#mgSend").value, enter: true }); $("#mgSend").value = ""; toast("Sent");
    }
  } catch (err) { toast(err.message); }
});
$("#mgSend").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $('[data-mg="send"]').click(); } });

/* ------------------------------------------------------------------ session editor (create / update / delete) */
let edName = null;           // null = creating
let edHost = "local";        // host the session lives on (chosen in the editor when creating)
let edDirs = null;           // folder suggestions of edHost
let edSettings = null;       // settings of edHost (default command)

async function ensureSettings() { if (!S.settings) { try { S.settings = await api("/api/settings"); } catch {} } return S.settings; }

function renderHostSelect() {
  const list = S.hosts.length ? S.hosts : [{ id: "local", label: S.host, remote: false }];
  $("#fHost").innerHTML = list.map((h) =>
    `<option value="${esc(h.id)}">${h.remote ? "⇄" : "⌂"} ${esc(h.label)}${h.error ? " — not connected" : ""}</option>`).join("");
  $("#fHost").value = edHost;
}
function nextFreeName(hid) {
  const used = new Set(hostWindows(hid).map((x) => x.name));
  let n = 1; while (used.has(`claude-${n}`)) n++;
  return `claude-${n}`;
}
// folder suggestions + default command come from the chosen host
async function loadEditorHost(fillDefaults) {
  const hid = edHost;
  $("#dirPick").innerHTML = `<div class="muted small">Loading folders on ${esc(hostLabel(hid))}…</div>`;
  const [st, d] = await Promise.all([
    api("/api/settings", { host: hid }).catch(() => null),
    api("/api/dirs", { host: hid }).catch(() => ({ recent: [], dirs: [], root: "" })),
  ]);
  if (hid !== edHost) return; // host changed again meanwhile
  edSettings = st; edDirs = d;
  if (fillDefaults) {
    $("#fCmd").value = st?.new_window_command ?? "claude";
    $("#fCwd").value = d.recent[0] ? shortPath(d.recent[0]) : (d.root || "");
  }
  renderDirPick();
}

async function openEditor(name = null, host = S.hostId) {
  edName = name; edHost = host; edDirs = null;
  const w = name ? findWin(name, host) : null;
  $("#edTitle").textContent = w ? (w.saved ? "Edit session" : "Save session") : "New session";
  renderHostSelect();
  $("#fHost").disabled = !!w; // an existing session cannot move to another machine
  if (w) {
    $("#fDisplay").value = w.display === w.name ? "" : w.display;
    $("#fName").value = w.name; $("#fProvider").value = w.provider || "";
    $("#fCwd").value = shortPath(w.cwd || ""); $("#fCmd").value = w.command ?? "";
    $("#fAutostart").checked = !!w.autostart;
  } else {
    $("#fDisplay").value = ""; $("#fName").value = nextFreeName(host); $("#fProvider").value = "";
    $("#fCmd").value = "claude"; $("#fAutostart").checked = false; $("#fCwd").value = "";
  }
  $("#edDelete").classList.toggle("hidden", !w);
  $("#edSaveStart").textContent = !w ? "Create and start" : w.running ? "Save" : "Save and start";
  $("#edSave").classList.toggle("hidden", !!w?.running);
  $("#edSave").textContent = w ? "Save" : "Save only";
  $("#app").classList.add("editor-open"); $("#editor").setAttribute("aria-hidden", "false");
  if (!isTouch()) (w ? $("#fDisplay") : $("#fCwd")).focus();
  await loadEditorHost(!w);
}
function closeEditor() { $("#app").classList.remove("editor-open"); $("#editor").setAttribute("aria-hidden", "true"); }
$("#edClose").onclick = closeEditor;
$("#fHost").addEventListener("change", () => {
  const auto = /^claude-\d+$/.test($("#fName").value);
  edHost = $("#fHost").value;
  if (auto) $("#fName").value = nextFreeName(edHost);
  loadEditorHost(true);
});

function renderDirPick() {
  const d = edDirs || { recent: [], dirs: [] };
  const q = $("#fCwd").value.trim().toLowerCase();
  const recent = d.recent.map((p) => ({ p, r: true }));
  const pool = [...recent, ...d.dirs.filter((p) => !d.recent.includes(p)).map((p) => ({ p }))];
  const exact = (p) => shortPath(p).toLowerCase() === q || p.toLowerCase() === q;
  const list = (q ? pool.filter(({ p }) => p.toLowerCase().includes(q.replace(/^~/, "")) && !exact(p)) : pool).slice(0, 8);
  $("#dirPick").innerHTML = list.map(({ p, r }) => {
    const sp = shortPath(p), cut = sp.lastIndexOf("/");
    return `<button type="button" data-dir="${esc(p)}"><span class="ico">${r ? "↺" : "▸"}</span><span class="dp-parent">${esc(sp.slice(0, cut + 1))}</span><b>${esc(sp.slice(cut + 1))}</b></button>`;
  }).join("") || (q ? `<div class="muted small">No matching folder — you can type a full path.</div>` : "");
}
$("#fCwd").addEventListener("input", renderDirPick);
$("#dirPick").addEventListener("click", (e) => {
  const b = e.target.closest("[data-dir]"); if (!b) return;
  $("#fCwd").value = shortPath(b.dataset.dir); renderDirPick();
  const name = b.dataset.dir.split("/").pop();
  if (!edName && !$("#fDisplay").value) $("#fDisplay").value = name; // a sensible default label
});
$("#cmdChips").addEventListener("click", (e) => { const b = e.target.closest("[data-cmd]"); if (b) $("#fCmd").value = b.dataset.cmd; });

$("#sessForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const start = e.submitter?.value === "start";
  const body = {
    display: $("#fDisplay").value.trim(), provider: $("#fProvider").value.trim(),
    cwd: $("#fCwd").value.trim(), command: $("#fCmd").value.trim(), autostart: $("#fAutostart").checked,
  };
  const name = $("#fName").value.trim(), host = edHost;
  try {
    if (!edName) {
      const snap = await api("/api/sessions", { method: "POST", body: { ...body, name, start }, host });
      applySnapshot(snap); closeEditor();
      toast(start ? `Session opened on ${hostLabel(host)} — claude started` : `Saved on ${hostLabel(host)}`);
      if (start) openSession(name, host);
    } else {
      const was = findWin(edName, host);
      const snap = await sessApi(edName, "", { method: "PATCH", body: { ...body, new_name: name }, host });
      if (S.current === edName && host === S.hostId) { S.current = name; if (S.route === "term") history.replaceState(null, "", termHash(host, name)); }
      applySnapshot(snap);
      closeEditor(); toast("Saved");
      if (start && was && !was.running) await startSession(name, true, host);
    }
  } catch (err) { toast(err.message); }
});
$("#edDelete").onclick = () => closeAsk(edName, edHost);

/* ------------------------------------------------------------------ hosts (local + remote machines) */
function switchHost(hid) {
  if (hid === S.hostId) return;
  closeWs();
  S.hostId = hid; S.windows = S.byHost[hid]?.windows || []; S.current = null; S.settings = null; S.error = null;
  const h = curHost(); S.host = h?.label || hid;
  term.reset();
  startEvents();
  api("/api/windows").then(applySnapshot).catch((e) => toast(e.message));
}

function hostDot(h) {
  if (h.locked) return "h-wait";
  if (h.error) return "h-err";
  return h.last_ok ? "h-ok" : "h-wait";
}
function hostSessions(h) {
  // the selected host has fresher data (its own snapshot stream); others come from the host summaries
  if (h.id === S.hostId) return S.windows.map((w) => ({ name: w.name, display: w.display, status: w.status, running: w.running, cwd: w.cwd, hidden: w.hidden, shell: w.shell, external: w.external }));
  return h.sessions || [];
}
function renderHosts() {
  renderHostCards();
  if ($("#hostList").classList.contains("reordering")) return; // a drag is in progress: redrawn when it ends
  const list = S.hosts.length ? S.hosts : [{ id: "local", label: S.host, remote: false }];
  setHTML($("#hostList"), list.map((h) => {
    const all = hostSessions(h);
    const sess = all.filter((x) => !x.hidden), nHidden = all.length - sess.length;
    const busy = all.filter((x) => x.status === "working").length;
    return `<li class="host-row ${h.id === S.hostId ? "cur" : ""}" data-host="${esc(h.id)}" title="${esc(h.error || `${h.username || ""}@${h.hostname || ""}`)}">
      <span class="grip" data-grip title="Drag to reorder">⠿</span><span class="nm">${esc(h.label)}</span>
      <span class="dot ${hostDot(h)}" title="${h.error ? "not connected" : "connected"}"></span><span class="tag" title="working / total">${busy ? `<b class="busy">${busy}</b>/` : ""}${sess.length}</span>
      ${h.remote ? `<button class="icon-btn edit" data-hedit="${esc(h.id)}" title="Edit host">✎</button>` : ""}
    </li>` + (sess.length ? sess.map((x) => `
    <li class="sess s-${x.status} ${x.running ? "" : "off"} ${S.route === "term" && h.id === S.hostId && x.name === S.current ? "active" : ""}"
        data-host="${esc(h.id)}" data-name="${esc(x.name)}" title="${esc(STATUS_LABEL[x.status] || x.status)}${x.cwd ? " · " + esc(shortPath(x.cwd)) : ""}">
      <span class="dot"></span>${x.shell ? '<span class="sh">$</span>' : ""}<span class="nm">${esc(x.display)}</span>
      <button class="icon-btn tfiles" data-tfiles title="Files of this session">${ICON_FOLDER}</button>
      <button class="icon-btn tclose" data-tclose title="Close / hide…">✕</button>
    </li>`).join("") : `<li class="empty-sess">${h.error ? "cannot connect" : "no sessions"}</li>`)
      + (nHidden ? `<li class="more" data-host="${esc(h.id)}" data-hidden="1">+${nHidden} hidden (running)</li>` : "");
  }).join(""));
}
/* drag a host (with its sessions) to reorder the tree: the grip ⠿ (any pointer) or the host row itself (mouse).
   Pointer events, so it works on phones too; the order is saved on the server (same on every device). */
(() => {
  const list = $("#hostList");
  let drag = null, justDragged = false;
  const groups = () => { // [{id, els}] in the current DOM order
    const out = [];
    for (const li of list.children) {
      if (li.classList.contains("host-row")) out.push({ id: li.dataset.host, els: [li] });
      else if (out.length) out[out.length - 1].els.push(li);
    }
    return out;
  };
  list.addEventListener("pointerdown", (e) => {
    const row = e.target.closest("li.host-row");
    if (!row || e.button > 0 || e.target.closest("button")) return;
    const grip = !!e.target.closest("[data-grip]");
    if (!grip && e.pointerType !== "mouse") return; // touch: only the grip (the rest of the tree scrolls)
    drag = { id: row.dataset.host, y0: e.clientY, on: false, pid: e.pointerId, grip };
    if (grip) e.preventDefault();
  });
  list.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.pid) return;
    if (!drag.on) {
      if (Math.abs(e.clientY - drag.y0) < 6) return;
      drag.on = true;
      list.setPointerCapture(e.pointerId);
      list.classList.add("reordering");
      for (const g of groups()) if (g.id === drag.id) g.els.forEach((el) => el.classList.add("dragging"));
      drag.mark = document.createElement("li"); drag.mark.className = "drop-mark";
    }
    e.preventDefault();
    // insert point: before the first other group whose middle is below the pointer
    const gs = groups().filter((g) => g.id !== drag.id);
    let before = null;
    for (const g of gs) {
      const a = g.els[0].getBoundingClientRect(), b = g.els[g.els.length - 1].getBoundingClientRect();
      if (e.clientY < (a.top + b.bottom) / 2) { before = g; break; }
    }
    drag.before = before ? before.id : null;
    if (before) list.insertBefore(drag.mark, before.els[0]); else list.appendChild(drag.mark);
  });
  const end = async (e) => {
    if (!drag || e.pointerId !== drag.pid) return;
    const d = drag; drag = null;
    if (!d.on) return;
    justDragged = true; setTimeout(() => { justDragged = false; }, 0);
    list.classList.remove("reordering");
    d.mark?.remove();
    const ids = S.hosts.map((h) => h.id).filter((id) => id !== d.id);
    const at = d.before ? ids.indexOf(d.before) : ids.length;
    ids.splice(at < 0 ? ids.length : at, 0, d.id);
    const byId = Object.fromEntries(S.hosts.map((h) => [h.id, h]));
    S.hosts = ids.map((id) => byId[id]).filter(Boolean);
    renderHosts(); if (S.route === "sessions") renderCards();
    try { S.hosts = (await api("/api/hosts/order", { method: "PUT", body: { order: ids } })).hosts; renderHosts(); }
    catch (err) { toast(err.message); }
  };
  list.addEventListener("pointerup", end);
  list.addEventListener("pointercancel", end);
  // a drag that ends over a row must not also "click" it
  list.addEventListener("click", (e) => { if (justDragged) { e.stopPropagation(); e.preventDefault(); } }, true);
})();
$("#hostList").addEventListener("click", async (e) => {
  const ed = e.target.closest("[data-hedit]");
  if (ed) { e.stopPropagation(); return openHostEditor(ed.dataset.hedit); }
  const fb = e.target.closest("[data-tfiles]");
  if (fb) { // folder on a tree item: the session's Files panel
    e.stopPropagation();
    const li = fb.closest("[data-name]");
    return openFiles(li.dataset.name, li.dataset.host);
  }
  const x = e.target.closest("[data-tclose]");
  if (x) { // ✕ on a tree item: the same "close or only hide?" dialog as on the cards
    e.stopPropagation();
    const li = x.closest("[data-name]"), host = li.dataset.host, name = li.dataset.name;
    if (!findWin(name, host)) { // another host's full list may not be loaded yet
      try { applySnapshot(await api("/api/windows", { host })); } catch (err) { return toast(err.message); }
    }
    return closeAsk(name, host);
  }
  const li = e.target.closest("[data-host]"); if (!li) return;
  const h = encodeURIComponent(li.dataset.host);
  if (li.dataset.hidden) { setFilter("hidden"); return go(`#/h/${h}/sessions`); }
  go(li.dataset.name ? `#/h/${h}/term/${encodeURIComponent(li.dataset.name)}` : `#/h/${h}/sessions`);
});
$("#newHostBtn").onclick = () => openHostEditor();
$("#addHostBtn").onclick = () => openHostEditor();

/* hosts page: list + CRUD for machines (the side panel #hostEditor does create/update) */
function renderHostCards() {
  $("#hostCount").textContent = S.hosts.length || 1;
  if (S.route !== "hosts") return;
  const list = S.hosts.length ? S.hosts : [{ id: "local", label: S.host, remote: false }];
  setHTML($("#hostCards"), list.map((h) => {
    const all = hostSessions(h), i = h.info || {};
    const busy = all.filter((x) => x.status === "working").length, running = all.filter((x) => x.running).length;
    const addr = h.remote ? hostAddr(h) : `${h.username || S.user || ""}@${h.hostname || "localhost"}`;
    const AUTH = { "custom-key": "pasted private key", "password": "password (Vault)", "console-key": "console key", "ask": h.browser ? "saved in this browser" : "password each connection", "local": "local" };
    const miss = h.remote ? [!i.tmux && "tmux", !i.claude && "claude"].filter(Boolean) : [];
    return `<div class="card host-card" data-hid="${esc(h.id)}">
      <div class="card-head">
        <span class="tile">${h.remote ? "⇄" : "⌂"}<span class="dot ${hostDot(h)}" title="${h.error ? "not connected" : "connected"}"></span></span>
        <div class="card-title"><b>${esc(h.label)}</b><span class="muted small"><code>${esc(addr)}</code></span></div>
        ${h.remote ? `<button class="icon-btn" data-ha="edit" title="Edit host">✎</button>` : ""}
      </div>
      ${h.error ? `<div class="card-path danger-text">${esc(h.error)}</div>` : ""}
      <div class="card-path">${[i.os, i.tmux, i.claude && "claude " + i.claude.split(" ")[0]].filter(Boolean).map(esc).join(" · ") || (h.remote ? "not probed yet" : "this machine")}
        ${miss.length ? ` · <span class="danger-text">missing: ${miss.join(", ")}</span>` : ""}</div>
      <div class="card-foot">
        <span><span class="lbl">${all.length}</span> session${all.length === 1 ? "" : "s"} · <span class="lbl">${running}</span> running${busy ? ` · <b class="busy">${busy}</b> working` : ""}</span>
        ${h.remote ? `<span class="pill" title="${h.browser ? "address and password are kept in this browser, encrypted with a PIN; the console has nothing about this host on disk" : h.auth === "ask" ? "the password is asked when a session or shell is opened" : ""}">${h.auth === "ask" ? "🔒 " : ""}${esc(AUTH[h.auth] || h.auth || "")}</span>` : ""}
        <span class="grow"></span>
        ${h.remote ? `<button class="btn danger" data-ha="delete">Delete</button><button class="btn" data-ha="test">Test</button>` : ""}

        <button class="btn" data-ha="shell" title="Login shell on this host in tmux — not saved; come back to it any time, exit closes it">Shell</button>
        <button class="btn primary" data-ha="sessions">Sessions</button>
      </div>
    </div>`;
  }).join(""));
}
$("#hostCards").addEventListener("click", async (e) => {
  const card = e.target.closest("[data-hid]"); if (!card) return;
  const id = card.dataset.hid, a = e.target.closest("[data-ha]")?.dataset.ha || "sessions";
  const enc = encodeURIComponent(id);
  if (a === "edit") return openHostEditor(id);
  if (a === "unlock") return unlockHost(id);
  if (a === "lock") {
    try { S.hosts = (await api(`/api/hosts/${enc}/lock`, { method: "POST" })).hosts; toast("Locked"); renderHosts(); renderHostCards(); }
    catch (err) { toast(err.message); }
    return;
  }
  if (a === "shell") return openShell(id);
  if (a === "sessions") return go(`#/h/${enc}/sessions`);
  if (a === "test") {
    const b = e.target.closest("button"); b.disabled = true; b.textContent = "Testing…";
    try {
      const info = await api(`/api/hosts/${enc}/test`, { method: "POST" });
      toast(info.ok ? "Connection OK" : "Connected, but the command failed");
    } catch (err) { toast(`Connection failed: ${err.message}`); }
    try { S.hosts = (await api("/api/hosts")).hosts; } catch {}
    b.disabled = false; b.textContent = "Test"; renderHosts(); renderHostCards();
  }
  if (a === "delete") {
    const h = S.hosts.find((x) => x.id === id);
    if (!confirm(removeText(h))) return;
    try {
      S.hosts = (await api(`/api/hosts/${enc}`, { method: "DELETE" })).hosts; bhForget(id); toast("Removed");
      if (S.hostId === id) switchHost("local");
      renderHosts(); renderHostCards();
    } catch (err) { toast(err.message); }
  }
});

/* "ask" hosts: the password opens the connection and is not kept */
/* shells: a name (tmux window option) and the folder (restarts the shell there) */
function openShellEditor(name, host = S.hostId) {
  const w = findWin(name, host); if (!w) return;
  const dlg = $("#shellDlg"); dlg.dataset.name = name; dlg.dataset.host = host;
  $("#shName").value = w.label || ""; $("#shName").placeholder = `Shell ${name.slice(6)}`;
  $("#shCwd").value = w.path || w.cwd || "";
  dlg.showModal(); if (!isTouch()) $("#shName").focus();
}
$("#shCancel").onclick = () => $("#shellDlg").close();
$("#shellForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const dlg = $("#shellDlg"), name = dlg.dataset.name, host = dlg.dataset.host, w = findWin(name, host);
  const body = { display: $("#shName").value.trim() };
  const cwd = $("#shCwd").value.trim();
  if (cwd && cwd !== (w?.path || w?.cwd)) {
    const busy = w && !/^(-?(ba|z|fi|da|k|tc)?sh)$/.test(w.cmd || "");
    if (busy && !confirm(`"${w.cmd}" is running in this shell. Restart the shell in ${cwd}? It will be closed.`)) return;
    body.cwd = cwd;
  }
  try {
    applySnapshot(await api(`/api/shells/${encodeURIComponent(name)}`, { method: "PATCH", body, host }));
    dlg.close(); toast("Saved");
  } catch (err) { toast(err.message); }
});

let unlockAfter = null;
$("#unlockCancel").onclick = () => { unlockAfter = null; $("#unlockPw").value = ""; $("#unlockDlg").close(); };
function unlockHost(hid, after = null) {
  if (S.hosts.find((x) => x.id === hid)?.browser) return bhUnlock(hid).then((ok) => ok && after && after());
  const dlg0 = $("#unlockDlg");
  if (dlg0.open) { if (after) unlockAfter = after; return; }
  unlockAfter = after;
  const h = S.hosts.find((x) => x.id === hid);
  $("#unlockTitle").textContent = `🔒 ${h?.label || hid}`;
  $("#unlockInfo").textContent = `Password for ${h ? `${h.username}@${h.hostname}` : hid}. It is not saved; the connection stays open while a terminal of this host is open, and the password is asked again next time.`;
  $("#unlockPw").value = "";
  const dlg = $("#unlockDlg"); dlg.dataset.hid = hid; dlg.showModal(); $("#unlockPw").focus();
}
$("#unlockForm").addEventListener("submit", async (e) => {
  // Enter in the password field submits with the default button, which must be Connect (Cancel is type=button)
  const dlg = $("#unlockDlg");
  e.preventDefault();
  const pw = $("#unlockPw").value; if (!pw) return;
  const btn = $("#unlockOk"); btn.disabled = true; btn.textContent = "Connecting…";
  try {
    S.hosts = (await api(`/api/hosts/${encodeURIComponent(dlg.dataset.hid)}/unlock`, { method: "POST", body: JSON.stringify({ password: pw }) })).hosts;
    $("#unlockPw").value = ""; dlg.close(); toast("Connected");
    renderHosts(); renderHostCards(); if (S.route === "sessions") renderCards();
    holdAsk();
    const after = unlockAfter; unlockAfter = null; if (after) after();
  } catch (err) { toast(err.message); $("#unlockPw").select(); }
  finally { btn.disabled = false; btn.textContent = "Connect"; }
});

let hEditing = null, hAuth = "password";
function syncPwMode() {
  const h = hEditing && S.hosts.find((x) => x.id === hEditing);
  $("#hRemoveKeyRow").classList.toggle("hidden", !($("#hPwAsk").checked && h && h.auth === "console-key"));
  $("#hPassword").placeholder = $("#hPwAsk").checked ? "optional — or enter it when connecting"
    : $("#hPwBrowser").checked ? (h ? "empty: keep the saved one" : "saved in this browser, encrypted")
    : $("#hStorePw").checked ? "saved in Vault" : "used only once";
}
$$('[name="hPwMode"]').forEach((r) => r.addEventListener("change", syncPwMode));
function setAuthPane(a) {
  hAuth = a;
  $$("#hAuth button").forEach((b) => b.classList.toggle("on", b.dataset.a === a));
  $$("#hostForm [data-pane]").forEach((p) => p.classList.toggle("hidden", p.dataset.pane !== a));
}
$("#hAuth").addEventListener("click", (e) => { const b = e.target.closest("[data-a]"); if (b) setAuthPane(b.dataset.a); });

async function openHostEditor(hid = null) {
  hEditing = hid;
  const h = hid ? S.hosts.find((x) => x.id === hid) : null;
  $("#hTitle").textContent = h ? "Edit host" : "Add remote host";
  $("#hLabel").value = h?.label || ""; $("#hHostname").value = h?.hostname || "";
  $("#hPort").value = h?.port || 22; $("#hUser").value = h?.username || "";
  $("#hPassword").value = ""; $("#hKey").value = ""; $("#hStorePw").checked = h?.auth === "password"; $("#hPwAsk").checked = h?.auth === "ask";
  $("#hPwOnce").checked = !["password", "ask"].includes(h?.auth);
  $("#hPwBrowser").checked = !!h?.browser; if (h?.browser) $("#hPwAsk").checked = false;
  // a browser host stays one (and a console host can't become one): delete and add it again to switch
  $$('[name="hPwMode"]').forEach((r) => { r.disabled = !!h && (r.id === "hPwBrowser") !== !!h.browser; });
  $$("#hAuth button").forEach((b) => { b.disabled = !!h?.browser && b.dataset.a !== "password"; });
  syncPwMode();
  // open on the host's current method: an untouched Password / Private key pane sends nothing (keeps it as it is);
  // "Manual" (drop stored credentials) only applies when it is the current method or explicitly chosen
  setAuthPane(!h ? "password" : ["password", "ask"].includes(h.auth) ? "password" : h.auth === "custom-key" ? "key" : "manual");
  const AUTH_LABEL = { "custom-key": "pasted private key", "password": "password stored in Vault", "console-key": "console key", "ask": "password asked at every connection" };
  $("#hAuthNow").textContent = h?.browser ? "Saved in this browser (encrypted with your PIN). To keep it in the console instead, delete it and add it again."
    : h ? `Currently: ${AUTH_LABEL[h.auth] || h.auth}. Enter a password or a new key to change it.` : "";
  $("#hDelete").classList.toggle("hidden", !h);
  $("#hTest").classList.toggle("hidden", !h);
  $("#hShell").classList.toggle("hidden", !h);
  $("#hSave").textContent = h ? "Save" : "Save and connect";
  renderHostInfo(h);
  if (h?.browser) {  // its address is in this browser, encrypted
    const rec = await bhRecord(hid);
    if (!rec) return;
    $("#hHostname").value = rec.hostname; $("#hPort").value = rec.port || 22; $("#hUser").value = rec.username;
  }
  $("#app").classList.add("host-open"); $("#hostEditor").setAttribute("aria-hidden", "false");
  try { $("#hPub").textContent = (await api("/api/ssh-key")).public_key; } catch {}
  if (!isTouch()) (h ? $("#hLabel") : $("#hHostname")).focus();
}
function closeHostEditor() { $("#app").classList.remove("host-open"); $("#hostEditor").setAttribute("aria-hidden", "true"); }
$("#hClose").onclick = closeHostEditor;
$("#hCopyPub").onclick = () => copyText($("#hPub").textContent);

function renderHostInfo(h, info = h?.info) {
  $("#hInfoBox").classList.toggle("hidden", !info && !h?.error);
  const row = (k, v, bad) => `<dt>${k}</dt><dd class="${bad ? "bad" : ""}">${esc(v)}</dd>`;
  $("#hInfo").innerHTML = (h?.error ? row("Status", h.error, true) : "") + (info ? [
    row("Hostname", info.host || "?"), row("System", info.os || "?"),
    row("tmux", info.tmux || "not installed", !info.tmux), row("claude", info.claude || "not installed / not in PATH", !info.claude),
  ].join("") : "");
}

$("#hostForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = { label: $("#hLabel").value.trim(), hostname: $("#hHostname").value.trim(),
                 port: +$("#hPort").value || 22, username: $("#hUser").value.trim() };
  const curH = hEditing && S.hosts.find((x) => x.id === hEditing);
  if (hAuth === "password" && !$("#hPassword").value && ["password", "ask"].includes(curH?.auth) && $("#hPwOnce").checked)
    return toast("Enter the password once to switch this host to the console key");
  if (hAuth === "password" && $("#hPwBrowser").checked) return bhSaveHost(body, $("#hPassword").value);
  if (hAuth === "password" && $("#hPwAsk").checked) {
    body.auth = "ask";
    if ($("#hPassword").value) body.password = $("#hPassword").value;
    if (curH && curH.auth !== "ask" && !$("#hRemoveKeyRow").classList.contains("hidden") && $("#hRemoveKey").checked) body.remove_key = true;
  } else
  if (hAuth === "password" && $("#hPassword").value) { body.password = $("#hPassword").value; body.store_password = $("#hStorePw").checked; }
  if (hAuth === "manual") {
    const cur = hEditing && S.hosts.find((x) => x.id === hEditing);
    if (cur && cur.auth !== "console-key" && !confirm("Switch to the console key? The stored " +
        (cur.auth === "password" ? "password" : "private key") + " is deleted; the console key must already be in authorized_keys on the host.")) return;
    body.auth = "manual";
  }
  if (hAuth === "key" && $("#hKey").value.trim()) body.private_key = $("#hKey").value.trim();
  if (!hEditing && hAuth === "password" && !body.password && body.auth !== "ask") return toast("Enter a password (or choose Manual / Private key, or \"Ask for the password at every connection\")");
  const btn = $("#hSave"); btn.disabled = true; btn.textContent = "Connecting…";
  try {
    if (hEditing) {
      S.hosts = (await api(`/api/hosts/${encodeURIComponent(hEditing)}`, { method: "PATCH", body })).hosts;
      toast("Saved"); closeHostEditor();
      if (hEditing === S.hostId) { const id = S.hostId; S.hostId = ""; switchHost(id); }
    } else {
      const r = await api("/api/hosts", { method: "POST", body });
      S.hosts = r.hosts; closeHostEditor();
      const i = r.host.info || {};
      if (r.host.auth === "ask") { toast(`Added: ${r.host.label} — the password is asked when a session or shell is opened`); renderHostCards(); }
      else {
        toast(`Connected: ${r.host.label}` + (!i.tmux || !i.claude ? " — something is not installed" : ""));
        go(`#/h/${encodeURIComponent(r.host.id)}/sessions`);
      }
    }
    renderHosts();
  } catch (err) { toast(err.message); }
  btn.disabled = false; btn.textContent = hEditing ? "Save" : "Save and connect";
});
$("#hTest").onclick = async () => {
  const b = $("#hTest"); b.disabled = true; b.textContent = "Testing…";
  try {
    const info = await api(`/api/hosts/${encodeURIComponent(hEditing)}/test`, { method: "POST" });
    renderHostInfo(null, info); toast(info.ok ? "Connection OK" : "Connected, but the command failed");
    S.hosts = (await api("/api/hosts")).hosts; renderHosts();
  } catch (err) { renderHostInfo({ error: err.message }); toast("Connection failed"); }
  b.disabled = false; b.textContent = "Test connection";
};
$("#hShell").onclick = () => { const id = hEditing; closeHostEditor(); openShell(id); };
$("#hDelete").onclick = async () => {
  const h = S.hosts.find((x) => x.id === hEditing);
  if (!confirm(removeText(h))) return;
  try {
    S.hosts = (await api(`/api/hosts/${encodeURIComponent(hEditing)}`, { method: "DELETE" })).hosts;
    bhForget(hEditing); closeHostEditor(); toast("Removed");
    if (S.hostId === hEditing) go("#/h/local/sessions"); else renderHosts();
  } catch (err) { toast(err.message); }
};

/* ------------------------------------------------------------------ browser hosts
   Address + password kept in this browser's localStorage, encrypted with a PIN (scrypt -> XChaCha20-Poly1305 from
   @noble: WebCrypto is off on plain http). The console gets {id, label} to list the host (locked) and the address
   + password only when it connects; it keeps them in memory, never on disk. Other browsers don't list the host. */
const BH_STORE = "devbox.browserHosts";
let bhKeyBytes = null;          // derived from the PIN; this page only
let nobleP = null;
const noble = () => (nobleP ||= Promise.all([
  import("https://cdn.jsdelivr.net/npm/@noble/hashes@2.4.0/scrypt.js/+esm"),
  import("https://cdn.jsdelivr.net/npm/@noble/ciphers@2.4.0/chacha.js/+esm"),
]).then(([h, c]) => ({ scrypt: h.scryptAsync, aead: c.xchacha20poly1305 })).catch((e) => { nobleP = null; throw e; }));
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
function bhStore() { try { return JSON.parse(localStorage.getItem(BH_STORE)) || null; } catch { return null; } }
function bhPut(st) { try { st ? localStorage.setItem(BH_STORE, JSON.stringify(st)) : localStorage.removeItem(BH_STORE); } catch {} }
const bhIds = () => new Set((bhStore()?.hosts || []).map((x) => x.id));
async function bhSeal(obj, key = bhKeyBytes) {
  const { aead } = await noble(), n = crypto.getRandomValues(new Uint8Array(24));
  return { n: b64(n), c: b64(aead(key, n).encrypt(new TextEncoder().encode(JSON.stringify(obj)))) };
}
async function bhOpen(box, key = bhKeyBytes) {
  const { aead } = await noble();
  return JSON.parse(new TextDecoder().decode(aead(key, unb64(box.n)).decrypt(unb64(box.c))));
}
function bhFilter(list) {
  const mine = bhIds();
  if ([...mine].some((id) => !list.some((h) => h.id === id))) setTimeout(bhAttach);
  return list.filter((h) => !h.browser || mine.has(h.id));
}
let bhAttachAt = 0;
async function bhAttach(force = false) {
  const hosts = (bhStore()?.hosts || []).map(({ id, label }) => ({ id, label }));
  if (!hosts.length || (!force && Date.now() - bhAttachAt < 5000)) return;
  bhAttachAt = Date.now();
  try {
    const r = await api("/api/hosts/attach", { method: "POST", body: { hosts } });
    if (r.conflicts.length) toast(`Browser hosts not listed (the id is taken): ${r.conflicts.join(", ")}`);
    S.hosts = r.hosts; renderHosts(); renderHostCards(); if (S.route === "sessions") renderCards();
  } catch {}
}
function bhForget(id) {
  const st = bhStore(); if (!st) return;
  st.hosts = st.hosts.filter((x) => x.id !== id); bhPut(st);
}
const removeText = (h) => `Remove "${h?.label}"?\ntmux sessions on the remote host keep running; their saved definitions in this console are deleted.` +
  (h?.browser ? "\nIts address and password are deleted from this browser." : "");
// the PIN: asked once per page load; the first one sets it
let pinWait = null;
function bhKey() {
  if (bhKeyBytes) return Promise.resolve(bhKeyBytes);
  if (pinWait) return pinWait.p;
  const fresh = !bhStore();
  $("#pinTitle").textContent = fresh ? "Set a PIN for this browser" : "PIN";
  $("#pinInfo").textContent = fresh
    ? "Hosts saved in this browser are encrypted with this PIN. It is asked once each time the console is opened; it can't be recovered (forgetting it means adding those hosts again)."
    : "Unlocks the hosts saved in this browser.";
  $("#pin2Row").classList.toggle("hidden", !fresh); $("#pinForget").classList.toggle("hidden", fresh);
  $("#pin1").value = ""; $("#pin2").value = "";
  let done; const p = new Promise((res) => { done = res; });
  pinWait = { p, done };
  $("#pinDlg").showModal(); $("#pin1").focus();
  return p;
}
function pinClose(key) { const w = pinWait; pinWait = null; $("#pinDlg").close(); w?.done(key); }
$("#pinCancel").onclick = () => pinClose(null);
$("#pinDlg").addEventListener("cancel", (e) => { e.preventDefault(); pinClose(null); });
$("#pinForget").onclick = async () => {
  if (!confirm("Forget the PIN? Every host saved in this browser is removed (add them again with a new PIN).")) return;
  for (const id of bhIds()) await api(`/api/hosts/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
  bhPut(null);
  try { S.hosts = (await api("/api/hosts")).hosts; } catch {}
  renderHosts(); renderHostCards(); pinClose(null); toast("Browser hosts removed");
};
$("#pinForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const pin = $("#pin1").value, st = bhStore();
  if (pin.length < 4) return toast("At least 4 characters");
  if (!st && pin !== $("#pin2").value) return toast("The two PINs differ");
  const btn = $("#pinOk"); btn.disabled = true; btn.textContent = "Checking…";
  try {
    const { scrypt } = await noble();
    const salt = st ? unb64(st.salt) : crypto.getRandomValues(new Uint8Array(16));
    const key = await scrypt(new TextEncoder().encode(pin), salt, { N: 2 ** 15, r: 8, p: 1, dkLen: 32 });
    if (st) {
      try { await bhOpen(st.check, key); } catch { toast("Wrong PIN"); $("#pin1").select(); return; }
    } else bhPut({ v: 1, salt: b64(salt), check: await bhSeal("devbox", key), hosts: [] });
    bhKeyBytes = key; pinClose(key);
  } catch (err) { toast(`Encryption library could not load: ${err.message}`); }
  finally { btn.disabled = false; btn.textContent = "OK"; }
});
async function bhRecord(id) {
  const box = bhStore()?.hosts.find((x) => x.id === id);
  if (!box) { toast("This host is not saved in this browser"); return null; }
  if (!(await bhKey())) return null;
  try { return await bhOpen(box); } catch { toast("Could not decrypt this host"); return null; }
}
const bhBusy = {};
function bhUnlock(id) {
  return (bhBusy[id] ||= (async () => {
    const rec = await bhRecord(id);
    if (!rec) return false;
    try {
      S.hosts = (await api(`/api/hosts/${encodeURIComponent(id)}/unlock`, { method: "POST", body: rec })).hosts;
      renderHosts(); renderHostCards(); if (S.route === "sessions") renderCards();
      holdAsk();
      return true;
    } catch (err) { toast(err.message); return false; }
  })().finally(() => { delete bhBusy[id]; }));
}
async function bhSaveHost(body, pw) {
  if (!body.hostname || !body.username) return toast("Host and user are required");
  if (!(await bhKey())) return;
  const st = bhStore(), old = hEditing ? st.hosts.find((x) => x.id === hEditing) : null;
  const prev = old ? await bhRecord(old.id) : null;
  if (old && !prev) return;
  if (!pw && !prev) return toast("Enter the password");
  const rec = { hostname: body.hostname, port: body.port || 22, username: body.username, password: pw || prev.password };
  const label = body.label || body.hostname;
  let id = old?.id;
  if (!id) {  // random tail: another browser may hold a host with the same name
    const base = label.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "host";
    id = `${base}-${Math.random().toString(36).slice(2, 6)}`;
  }
  st.hosts = [...st.hosts.filter((x) => x.id !== id), { id, label, ...(await bhSeal(rec)) }]; bhPut(st);
  const btn = $("#hSave"); btn.disabled = true; btn.textContent = "Connecting…";
  try {
    await api("/api/hosts/attach", { method: "POST", body: { hosts: [{ id, label }] } });
    const changed = !prev || ["hostname", "port", "username", "password"].some((k) => rec[k] !== prev[k]);
    S.hosts = changed ? (await api(`/api/hosts/${encodeURIComponent(id)}/unlock`, { method: "POST", body: rec })).hosts
                      : (await api("/api/hosts")).hosts;
    closeHostEditor(); renderHosts(); renderHostCards(); holdAsk();
    if (old) toast("Saved");
    else { toast(`Connected: ${label} — saved in this browser`); go(`#/h/${encodeURIComponent(id)}/sessions`); }
  } catch (err) {  // back to what was there
    const st2 = bhStore(); st2.hosts = st2.hosts.filter((x) => x.id !== id); if (old) st2.hosts.push(old); bhPut(st2);
    if (!old) api(`/api/hosts/${encodeURIComponent(id)}`, { method: "DELETE" }).then((r) => { S.hosts = r.hosts; renderHosts(); }).catch(() => {});
    toast(err.message);
  } finally { btn.disabled = false; btn.textContent = old ? "Save" : "Save and connect"; }
}
const hostAddr = (h) => h.browser && !h.hostname ? "saved in this browser 🔒"
  : `${h.username}@${h.hostname}${h.port && h.port !== 22 ? ":" + h.port : ""}`;

/* ------------------------------------------------------------------ routing */
function go(hash) { if (location.hash !== hash) location.hash = hash; else route(); }

function route() {
  let parts = location.hash.replace(/^#\/?/, "").split("/");
  const hostScoped = parts[0] === "h";
  if (hostScoped) {
    const hid = decodeURIComponent(parts[1] || "local");
    if (hid !== S.hostId) switchHost(hid);
    parts = parts.slice(2);
  }
  const [page, arg] = parts;
  const focusHost = hostScoped && page === "sessions" ? S.hostId : null;
  const r = ["sessions", "hosts", "team", "settings", "term", "shell", "files"].includes(page) ? page : "sessions";
  // leaving the Files panel with unsaved edits: ask, and stay if the answer is no
  if (S.route === "files" && r !== "files" && fx.dirty && !confirm("You have unsaved changes in the Files panel. Leave anyway?")) {
    history.replaceState(null, "", route.filesHash); return;
  }
  if (r === "files") route.filesHash = location.hash;
  const wantKind = r === "shell" ? "shell" : r === "term" ? "tmux" : null;
  if (ws && wantKind !== wsKind) closeWs();
  if (r === "term") {
    const name = decodeURIComponent(arg || "");
    if (S.windows.length && !S.windows.find((w) => w.name === name)) { go("#/sessions"); return; }
    if (!S.windows.length) { S.current = name; S.route = "term"; }
    const switching = S.current !== name;
    S.current = name;
    const w = cur();
    if (switching && w?.running && ws && ws.readyState === 1 && w.tmux_session === wsSess) { wsSend({ t: "select", w: w.id }); if (!isTouch()) term.focus(); }
    else if (switching && ws) closeWs();
  }
  S.route = r;
  if (!isTermRoute()) document.title = "Devbox";
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${r === "shell" ? "term" : r}`));
  $$("nav [data-nav]").forEach((a) => a.classList.toggle("active", a.dataset.nav === r));
  $("#app").classList.remove("menu-open");
  if (isTermRoute()) requestAnimationFrame(() => { fit.fit(); if (!ws) connect(); });
  else closeWs();
  if (r === "team") { S.unread = 0; renderUnread(); renderBoard(true); }
  if (r === "settings") { loadSettings(); loadLogs(); }
  if (r === "files") {
    const dec = (x) => (x ? decodeURIComponent(x) : null);
    fxRoute(dec(arg), dec(parts[2]), dec(parts[3]));
  }
  if (r === "sessions") loadOtherHosts();
  renderAll();
  if (focusHost) requestAnimationFrame(() => document.getElementById(`grp-${focusHost}`)?.scrollIntoView({ block: "start" }));
}
window.addEventListener("hashchange", route);

/* ------------------------------------------------------------------ rendering */
function ago(ts) {
  if (!ts) return "";
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}
// replace innerHTML only when it really changed: periodic refreshes must not eat taps/clicks
function setHTML(el, html) { if (el._html !== html) { el.innerHTML = html; el._html = html; } }
const shortPath = (p) => (p || "").replace(/^\/home\/[^/]+(?=\/|$)/, "~").replace(/^\/root(?=\/|$)/, "~");
const initials = (s) => (s || "?").replace(/\(.*?\)/g, "").trim().split(/[\s._-]+/).map((x) => x[0]).join("").slice(0, 2).toUpperCase() || "?";

function renderAll() {
  if (document.hidden) { renderAll.pending = true; return; }
  renderSidebar(); renderHead(); renderCards(); renderTargets(); renderHostCards();
}

function renderSidebar() {
  const running = S.windows.filter((w) => w.running);
  $("#sessionCount").textContent = (S.hosts.length ? S.hosts : [{ id: S.hostId }])
    .reduce((n, h) => n + hostSessions(h).filter((x) => !x.hidden).length, 0);
  $("#whoUser").textContent = S.user || "";
  const nh = S.hosts.length || 1;
  $("#whoHost").textContent = `${nh} host${nh === 1 ? "" : "s"} · ${running.length} running here`;
  renderHosts();
  $("#avatar").textContent = (S.user || "?")[0].toUpperCase();
}

function renderHead() {
  updateSizeBar();
  $("#manageBtn").classList.toggle("hidden", S.route === "shell");
  if (S.route === "shell") {
    $("#tDisplay").textContent = `Shell · ${S.host}`; $("#tName").textContent = `${S.login}@${S.host}`;
    $("#tStatus").className = "status s-shell"; $("#tStatus").innerHTML = `<span class="dot"></span>login shell (outside tmux)`;
    $("#tProvider").textContent = ""; $("#tPath").textContent = "";
    document.title = `Shell · ${S.host} · Devbox`;
    return;
  }
  const w = cur(); if (!w) return;
  $("#tDisplay").textContent = w.display;
  $("#tName").textContent = w.name;
  $("#tStatus").className = `status s-${w.status}`;
  $("#tStatus").innerHTML = `<span class="dot"></span>${esc(STATUS_LABEL[w.status] || w.status)}`;
  $("#tProvider").textContent = w.provider || "";
  $("#tPath").textContent = w.title ? `${shortPath(w.cwd)}: ${w.title}` : shortPath(w.cwd);
  if (S.route === "term") document.title = w.display.toLowerCase() === "devbox" ? "Devbox" : `${w.display} · Devbox`;
}

/* Sessions page: every host's sessions, grouped by host. The selected host is live (SSE);
   the others are refreshed by loadOtherHosts() while this page is open. */
let othersBusy = false;
async function loadOtherHosts(refresh = false) {
  if (othersBusy) return;
  othersBusy = true;
  try {
    await Promise.all(S.hosts.filter((h) => h.id !== S.hostId).map((h) =>
      api(`/api/windows${refresh ? "?refresh=1" : ""}`, { host: h.id })
        .then((snap) => { S.byHost[h.id] = snap; })
        .catch((e) => { S.byHost[h.id] = { host_id: h.id, windows: S.byHost[h.id]?.windows || [], error: e.message }; })));
  } finally { othersBusy = false; }
  renderCards(); renderSidebar();
}

function cardHTML(w, hid) {
  return `
    <div class="card s-${w.status} ${w.running ? "" : "off"} ${w.hidden ? "hidden-card" : ""}" data-host="${esc(hid)}" data-name="${esc(w.name)}">
      <div class="card-head">
        <span class="tile ${w.shell ? "tile-shell" : ""}">${w.shell ? "$" : esc(initials(w.display))}<span class="dot" title="${esc(STATUS_LABEL[w.status] || w.status)}"></span></span>
        <div class="card-title"><b>${esc(w.display)}</b><span class="muted small"><code>${esc(w.name)}</code>${w.shell ? " · shell, not saved" : w.saved || w.external ? "" : " · unsaved"}</span></div>
        <button class="icon-btn" data-act="files" title="Files of this session">${ICON_FOLDER}</button>
        ${w.saved && !w.shell ? `<button class="icon-btn" data-act="convs" title="Claude conversations">${ICON_HISTORY}</button>` : ""}
        ${w.external ? "" : `<button class="icon-btn" data-act="edit" title="${w.shell ? "Rename / folder" : "Edit"}">✎</button>`}
        <button class="icon-btn" data-act="close" title="Close / hide">✕</button>
      </div>
      <div class="card-path" title="${esc(w.cwd)}">▭ ${esc(shortPath(w.cwd) || "—")}</div>
      ${w.running ? `<pre>${esc((w.preview || []).join("\n"))}</pre>` : ""}
      <div class="card-foot">
        ${w.external ? `<span class="pill ext" title="tmux session opened outside the console: ${esc(w.tmux_session)}">external · ${esc(w.tmux_session)}</span>` : ""}
        ${w.hidden ? `<button class="btn" data-act="unhide">Bring back</button>` : ""}
        ${w.provider ? `<span class="pill">✦ ${esc(w.provider)}</span>` : ""}
        <code class="cmd">${esc(w.command || w.cmd || "")}</code>
        ${w.autostart ? '<span class="pill" title="Starts automatically">auto</span>' : ""}
        <span class="grow"></span>
        <span class="muted">${ago(w.last_change)}</span>
        ${w.running
          ? (w.status === "dead" ? `<button class="btn" data-act="restart">Restart</button>` : "") + `<button class="btn primary" data-act="open">Connect</button>`
          : `<button class="btn" data-act="fresh" title="New conversation">Start</button><button class="btn primary" data-act="resume" title="claude --continue">Resume</button>`}
      </div>
    </div>`;
}

function groupHead(h, wins) {
  const i = h.info || {};
  const miss = h.remote ? [!i.tmux && "tmux", !i.claude && "claude"].filter(Boolean) : [];
  const err = h.id === S.hostId ? S.error || h.error : S.byHost[h.id]?.error || h.error;
  const addr = h.remote ? hostAddr(h) : "this machine";
  const running = wins.filter((w) => w.running).length;
  return `<div class="grp-head ${err || miss.length ? "warn" : ""}" data-host="${esc(h.id)}">
      <span class="hico">${h.remote ? "⇄" : "⌂"}</span><b>${esc(h.label)}</b>
      <span class="dot ${hostDot(h)}" title="${err ? "not connected" : "connected"}"></span>
      <code class="muted small hide-mobile">${esc(addr)}</code>
      <span class="muted small">${wins.length} · ${running} running</span>
      ${err ? `<span class="danger-text small">${esc(err)}</span>` : ""}
      ${miss.length ? `<span class="small">⚠ Missing: <b>${miss.join(", ")}</b></span>` : ""}
      <span class="grow"></span>
      <button class="btn" data-ga="shell" title="Login shell on this host in tmux — not saved; come back to it any time, exit closes it">Shell</button>
      <button class="btn" data-ga="new">＋ New<span class="hide-mobile"> session</span></button>
    </div>`;
}

function renderCards() {
  $("#errorBox").classList.add("hidden");
  const q = $("#sessFilter").value.trim().toLowerCase();
  const hosts = S.hosts.length ? S.hosts : [{ id: S.hostId, label: S.host, remote: S.hostId !== "local" }];
  const every = hosts.flatMap((h) => hostWindows(h.id));
  const nHidden = every.filter((w) => w.hidden).length;
  $("#hiddenSeg").textContent = nHidden ? `Hidden (${nHidden})` : "Hidden";
  $("#startAllBtn").classList.toggle("hidden", !every.some((w) => !w.running && !w.hidden));
  const match = (w) =>
    (S.filter === "hidden" ? w.hidden : !w.hidden && (S.filter === "all" || (S.filter === "running") === !!w.running)) &&
    (!q || [w.display, w.name, w.cwd, w.provider, w.command].join(" ").toLowerCase().includes(q));
  const narrowed = q || S.filter !== "all";
  let shown = 0;
  const groups = hosts.map((h) => {
    const wins = hostWindows(h.id), list = wins.filter(match);
    shown += list.length;
    if (narrowed && !list.length) return "";
    const body = list.length ? `<div class="cards">${list.map((w) => cardHTML(w, h.id)).join("")}</div>`
      : `<div class="grp-empty muted small">${S.byHost[h.id] || h.id === S.hostId ? "No sessions on this host." : "Loading…"}
          <button class="btn" data-ga="new">＋ New session here</button></div>`;
    return `<section class="grp" id="grp-${esc(h.id)}" data-host="${esc(h.id)}">${groupHead(h, wins.filter((w) => !w.hidden))}${body}</section>`;
  }).join("");
  setHTML($("#cards"), narrowed && !shown ? `<div class="empty">No matching session.</div>` : groups);
}

function renderTargets() {
  const tgt = (w) => (S.hostId === "local" ? w.name : `${w.name}@${S.hostId}`);
  const opts = S.windows.map((w) => `<option value="${esc(tgt(w))}">${esc(w.display)} (${esc(tgt(w))})</option>`).join("");
  const sets = [[$("#msgTo"), `<option value="all">Herkes</option>${opts}`],
                [$("#teamFilter"), `<option value="">All</option><option value="user">${esc(S.user || "User")}</option>${opts}`]];
  for (const [sel, html] of sets) {
    if (sel.dataset.html === html) continue;
    const v = sel.value; sel.innerHTML = html; sel.dataset.html = html;
    sel.value = [...sel.options].some((o) => o.value === v) ? v : sel.options[0].value;
  }
}

$("#cards").addEventListener("click", async (e) => {
  const ga = e.target.closest("[data-ga]");
  if (ga) {
    const hid = ga.closest("[data-host]").dataset.host;
    if (ga.dataset.ga === "new") return openEditor(null, hid);
    if (ga.dataset.ga === "shell") return openShell(hid);
    if (ga.dataset.ga === "unlock") return unlockHost(hid);
    return;
  }
  const card = e.target.closest(".card"); if (!card) return;
  const act = e.target.closest("[data-act]")?.dataset.act;
  const name = card.dataset.name, host = card.dataset.host, w = findWin(name, host);
  if (act === "edit") return findWin(name, host)?.shell ? openShellEditor(name, host) : openEditor(name, host);
  if (act === "close") return closeAsk(name, host);
  if (act === "unhide") return hideSession(name, false, host);
  if (act === "resume") return startSession(name, true, host);
  if (act === "fresh") return startSession(name, false, host);
  if (act === "restart") {
    if (w.saved) return restartSession(name, true, host);
    try { await api(`/api/windows/${encodeURIComponent(w.id)}/action`, { method: "POST", body: { action: "respawn", command: w.command || "claude" }, host }); toast("Restarted"); }
    catch (err) { toast(err.message); }
    return;
  }
  if (act === "convs") return openConversations(name, host);
  if (act === "files") return openFiles(name, host);
  if (act === "open" || w?.running) return openSession(name, host);
  openEditor(name, host); // a stopped card: show its details
});
$("#sessFilter").addEventListener("input", renderCards);
function setFilter(f) {
  S.filter = f; $$("#sessView button").forEach((x) => x.classList.toggle("on", x.dataset.f === f)); renderCards();
}
$("#sessView").addEventListener("click", (e) => { const b = e.target.closest("[data-f]"); if (b) setFilter(b.dataset.f); });
$("#refreshBtn").onclick = async () => {
  try { applySnapshot(await api("/api/windows?refresh=1")); } catch (e) { toast(e.message); }
  await loadOtherHosts(true); toast("Refreshed");
};
$("#startAllBtn").onclick = async () => {
  const stopped = (S.hosts.length ? S.hosts : [{ id: S.hostId }]).flatMap((h) =>
    hostWindows(h.id).filter((w) => !w.running && !w.hidden).map((w) => ({ name: w.name, host: h.id })));
  for (const w of stopped) {
    try { applySnapshot(await sessApi(w.name, "/start", { method: "POST", body: { resume: true }, host: w.host })); }
    catch (e) { toast(`${w.name}@${hostLabel(w.host)}: ${e.message}`); }
  }
  toast(`${stopped.length} sessions started`);
};
$("#newSessionBtn").onclick = () => openEditor();
$("#newSessionBtn2").onclick = () => openEditor();

$("nav").addEventListener("click", (e) => { const b = e.target.closest("[data-nav]"); if (b) go(`#/${b.dataset.nav}`); });

/* ------------------------------------------------------------------ team */
function fmtText(t) { return esc(t).replace(/`([^`\n]+)`/g, "<code>$1</code>"); }
function fmtTime(ts) {
  const d = new Date(ts * 1000), today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : d.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
}
function nameOf(n) {
  if (n === "user") return S.user || "User";
  const [name, host = "local"] = n.split("@");
  const w = host === S.hostId ? S.windows.find((x) => x.name === name) : null;
  const h = host !== "local" ? S.hosts.find((x) => x.id === host) : null;
  return (w ? w.display : name) + (h ? ` @${h.label}` : "");
}

function renderBoard(scroll) {
  const f = $("#teamFilter").value;
  const list = S.messages.filter((m) => !f || m.from === f || m.to === f || (m.to === "all" && f !== "user"));
  const b = $("#board");
  const atBottom = b.scrollHeight - b.scrollTop - b.clientHeight < 60;
  b.innerHTML = list.length ? list.map((m) => `
    <div class="msg ${m.from === "user" ? "mine" : ""}">
      <div class="msg-head"><b>${esc(nameOf(m.from))}</b><span class="to">→ ${esc(m.to === "all" ? "herkes" : nameOf(m.to))}</span>
        <span>${fmtTime(m.ts)}</span>${m.delivered?.length ? `<span class="dlv" title="delivered with send-keys">✓ ${esc(m.delivered.join(", "))}</span>` : ""}</div>
      <div class="msg-body">${fmtText(m.text)}</div>
    </div>`).join("") : `<div class="empty">No messages yet.<br><span class="small">Sessions post with <code>devbox-msg post "…"</code> and read with <code>devbox-msg read</code>.</span></div>`;
  if (scroll || atBottom) b.scrollTop = b.scrollHeight;
}
function renderUnread() { $("#unread").textContent = S.unread; $("#unread").classList.toggle("hidden", !S.unread); }
function addMessage(m) {
  if (m.id <= S.lastMsgId) return;
  S.messages.push(m); S.lastMsgId = m.id;
  if (S.route === "team") renderBoard(); else if (m.from !== "user") { S.unread++; renderUnread(); }
}
async function loadMessages() {
  const { messages } = await api(`/api/messages?limit=500`);
  S.messages = messages; S.lastMsgId = messages.at(-1)?.id || 0;
  if (S.route === "team") renderBoard(true);
}
$("#teamFilter").onchange = () => renderBoard(true);
$("#composer").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("#msgText").value.trim(); if (!text) return;
  try {
    const m = await api("/api/messages", { method: "POST", body: { from: "user", to: $("#msgTo").value, text, deliver: $("#msgDeliver").checked } });
    $("#msgText").value = ""; addMessage(m); renderBoard(true);
  } catch (err) { toast(err.message); }
});
$("#msgText").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) $("#composer").requestSubmit(); });

/* ------------------------------------------------------------------ settings */
async function loadSettings() {
  const s = S.settings = await api("/api/settings");
  $("#envRows").innerHTML = s.env.map((e) => `<tr><td><code>${esc(e.name)}</code></td><td class="muted"><code>${esc(e.masked)}</code></td>
      <td><button class="btn" data-edit="${esc(e.name)}">Change</button> <button class="btn danger" data-del="${esc(e.name)}">Delete</button></td></tr>`).join("")
    || `<tr><td class="muted">No variables defined.</td></tr>`;
  $("#newCmdDefault").value = s.new_window_command || "";
  $("#projectsRoot").value = s.projects_root || "";
  $("#pubUrl").textContent = s.public_url;
  $("#apiToken").textContent = s.token;
  $("#tmuxInfo").textContent = `${s.user} · ${s.host} · session ${s.session}`;
  $("#rootHost").textContent = s.host;
  $("#pubKey").textContent = s.public_key || "";
  const st = s.secrets || {};
  $("#storeInfo").textContent = st.kind === "vault" ? `HashiCorp Vault · ${st.location} · ${st.mount}/ (${st.mode === "managed" ? "managed by the console" : "external"})` : `file (0600) · ${st.location}`;
  $("#msgInstall").textContent = `mkdir -p ~/.local/bin && curl -fsS ${s.public_url}/devbox-msg -o ~/.local/bin/devbox-msg && chmod +x ~/.local/bin/devbox-msg`;
}
async function loadLogs() {
  try {
    const r = await api("/api/logs?lines=400");
    const el = $("#logText");
    el.textContent = r.lines.length ? r.lines.join("\n") : "No events yet.";
    $("#logInfo").textContent = `Terminal connects/disconnects (who closed it, after how long, from which device), host reachability, sessions, uploads, logins and console restarts. ` +
      `${r.files} day file${r.files === 1 ? "" : "s"} · ${Math.ceil(r.bytes / 1024)} KB · kept ${r.days} days, then deleted automatically.`;
    el.scrollTop = el.scrollHeight;
  } catch (e) { $("#logText").textContent = e.message; }
}
$("#logRefresh").onclick = loadLogs;
$("#logClear").onclick = async () => {
  if (!confirm("Delete the whole event log?")) return;
  try { await api("/api/logs", { method: "DELETE" }); toast("Log cleared"); loadLogs(); } catch (e) { toast(e.message); }
};
$("#saveDefaults").onclick = async () => {
  try {
    await api("/api/settings", { method: "PUT", body: { new_window_command: $("#newCmdDefault").value.trim(), projects_root: $("#projectsRoot").value.trim() } });
    S.settings = null; toast("Saved");
  } catch (err) { toast(err.message); }
};
$("#envForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api("/api/env", { method: "PUT", body: { name: $("#envName").value.trim(), value: $("#envValue").value } });
    $("#envName").value = ""; $("#envValue").value = ""; toast("Saved — applies to new/restarted sessions"); loadSettings();
  } catch (err) { toast(err.message); }
});
$("#envRows").addEventListener("click", async (e) => {
  if (e.target.dataset.edit) { $("#envName").value = e.target.dataset.edit; $("#envValue").focus(); }
  if (e.target.dataset.del && confirm(`Delete ${e.target.dataset.del}?`)) {
    try { await api("/api/env", { method: "PUT", body: { name: e.target.dataset.del, delete: true } }); loadSettings(); } catch (err) { toast(err.message); }
  }
});
$("#copyPubKey").onclick = () => copyText($("#pubKey").textContent);
$("#apiToken").onclick = (e) => e.target.classList.toggle("blur");
$("#logoutBtn").onclick = async () => { await api("/api/logout", { method: "POST" }); location.href = "/login"; };

/* ------------------------------------------------------------------ files panel (one per session) */
// Route: #/h/<host>/files/<session>/<dir>/<file>  (dir and file URI-encoded, file optional)
const CDN = "https://cdnjs.cloudflare.com/ajax/libs/";
const CM = CDN + "codemirror/5.65.16/";
const loaded = {};
const loadJS = (src) => (loaded[src] ||= new Promise((ok, bad) => {
  const s = document.createElement("script");
  s.src = src; s.onload = ok; s.onerror = () => { delete loaded[src]; bad(new Error(`could not load ${src}`)); };
  document.head.appendChild(s);
}));
function loadCSS(href) {
  if (document.querySelector(`link[href="${href}"]`)) return;
  const l = document.createElement("link"); l.rel = "stylesheet"; l.href = href; document.head.appendChild(l);
}
async function loadAll(files) { for (const f of files) await loadJS(f); } // in order: modes depend on each other

const L = (files, mode) => ({ files: files.map((f) => `${CM}${f}.min.js`), mode });
const JS = ["mode/javascript/javascript"], XML = ["mode/xml/xml"], CLIKE = ["mode/clike/clike"];
const JSX = [...XML, ...JS, "mode/jsx/jsx"], SIMPLE = ["addon/mode/simple"];
const LANG = {
  js: L(JS, "javascript"), mjs: L(JS, "javascript"), cjs: L(JS, "javascript"), json: L(JS, "application/json"),
  ts: L(JS, "text/typescript"), jsx: L(JSX, "jsx"), tsx: L(JSX, { name: "jsx", base: { name: "javascript", typescript: true } }),
  py: L(["mode/python/python"], "python"), sh: L(["mode/shell/shell"], "shell"), bash: L(["mode/shell/shell"], "shell"),
  zsh: L(["mode/shell/shell"], "shell"), env: L(["mode/shell/shell"], "shell"),
  md: L(["addon/mode/overlay", ...XML, "mode/markdown/markdown", "mode/gfm/gfm"], "gfm"),
  yml: L(["mode/yaml/yaml"], "yaml"), yaml: L(["mode/yaml/yaml"], "yaml"),
  css: L(["mode/css/css"], "css"), scss: L(["mode/css/css"], "text/x-scss"),
  html: L([...XML, ...JS, "mode/css/css", "mode/htmlmixed/htmlmixed"], "htmlmixed"), htm: L([...XML, ...JS, "mode/css/css", "mode/htmlmixed/htmlmixed"], "htmlmixed"),
  xml: L(XML, "xml"), svg: L(XML, "xml"), go: L(["mode/go/go"], "go"), rs: L([...SIMPLE, "mode/rust/rust"], "rust"),
  sql: L(["mode/sql/sql"], "text/x-sql"), toml: L(["mode/toml/toml"], "toml"), rb: L(["mode/ruby/ruby"], "ruby"),
  c: L(CLIKE, "text/x-csrc"), h: L(CLIKE, "text/x-csrc"), cpp: L(CLIKE, "text/x-c++src"), cc: L(CLIKE, "text/x-c++src"),
  hpp: L(CLIKE, "text/x-c++src"), java: L(CLIKE, "text/x-java"), cs: L(CLIKE, "text/x-csharp"), kt: L(CLIKE, "text/x-kotlin"),
  ini: L(["mode/properties/properties"], "properties"), cfg: L(["mode/properties/properties"], "properties"),
  conf: L(["mode/properties/properties"], "properties"), dockerfile: L([...SIMPLE, "mode/dockerfile/dockerfile"], "dockerfile"),
};
const IMG = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico"]);
const HTML = new Set(["html", "htm"]);
const VIDEO = new Set(["mp4", "webm"]), AUDIO = new Set(["mp3", "wav", "ogg"]);
const extOf = (p) => { const n = p.split("/").pop(); return n.toLowerCase() === "dockerfile" ? "dockerfile" : (n.includes(".") ? n.split(".").pop().toLowerCase() : ""); };
const joinPath = (dir, name) => normPath((dir.endsWith("/") ? dir : dir + "/") + name);
function normPath(p) {
  const out = [];
  for (const part of p.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop(); else out.push(part);
  }
  return (p.startsWith("~") ? "" : "/") + out.join("/");
}
const parentOf = (p) => (p === "/" ? "/" : p.replace(/\/[^/]+\/?$/, "") || "/");
const fsUrl = (path, extra = "") => withHost(`/api/fs/read?path=${encodeURIComponent(path)}${extra}`);
const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.ceil(n / 1024)} KB` : `${n} B`);
const fxHash = (host, name, dir, file) =>
  `#/h/${encodeURIComponent(host)}/files/${encodeURIComponent(name)}/${encodeURIComponent(dir)}${file ? "/" + encodeURIComponent(file) : ""}`;

const fx = { name: null, host: null, root: null, dir: null, file: null, entries: [], tab: "browse",
             version: null, cm: null, dirty: false, md: false, timer: null };

// the session's folder: where its pane is now (claude's working dir), else where it started
function sessionDir(name, host = S.hostId) {
  const w = findWin(name, host);
  return w?.path || w?.cwd || "~";
}
function openFiles(name, host = S.hostId, file = null) {
  const dir = file ? parentOf(file) : sessionDir(name, host);
  go(fxHash(host, name, dir, file));
}

function fxRoute(name, dir, file) {
  const same = fx.name === name && fx.host === S.hostId;
  if (!same) Object.assign(fx, { name, host: S.hostId, root: sessionDir(name), entries: [], file: null, tab: "browse" });
  $("#fxTitle").textContent = `· ${findWin(name)?.display || name} · ${S.host}`;
  const newDir = dir || fx.dir || fx.root;
  if (newDir !== fx.dir || !same) { fx.dir = newDir; fxList(); }
  if (file && file !== fx.file) fxOpen(file);
  else if (!file && fx.file && !same) fxCloseFile();
  $("#fx").classList.toggle("show-main", !!file);
  clearInterval(fx.timer);
  fx.timer = setInterval(() => { if (S.route === "files" && !document.hidden) fxList(true); }, 5000);
}

async function fxList(quiet = false) {
  const tab = fx.tab, dir = fx.dir;
  if (!quiet) $("#fxList").innerHTML = `<li class="muted small">Loading…</li>`;
  try {
    const r = tab === "recent"
      ? await api(`/api/fs/recent?path=${encodeURIComponent(fx.root)}&minutes=1440`)
      : await api(`/api/fs/list?path=${encodeURIComponent(dir)}`);
    if (tab !== fx.tab || (tab === "browse" && dir !== fx.dir)) return; // moved on meanwhile
    if (tab === "browse" && r.path !== fx.dir) fx.dir = r.path; // "~" → real path
    fx.entries = r.entries; fx.truncated = r.truncated;
    fxRender();
    fxWatchOpenFile();
  } catch (e) { if (!quiet) $("#fxList").innerHTML = `<li class="danger-text small">${esc(e.message)}</li>`; }
}

function fxIcon(e) {
  if (e.type === "dir" || e.target === "dir") return "▸";
  const x = extOf(e.name);
  return IMG.has(x) ? "▣" : x === "pdf" ? "▤" : LANG[x] ? "‹›" : "·";
}
function fxRender() {
  // breadcrumbs
  const parts = fx.dir.split("/").filter(Boolean);
  $("#fxCrumbs").innerHTML = fx.tab === "recent"
    ? `<span class="muted small">Changed in the last 24 h under <code>${esc(shortPath(fx.root))}</code></span>`
    : `<button data-dir="/">/</button>` + parts.map((p, i) =>
        `<button data-dir="${esc("/" + parts.slice(0, i + 1).join("/"))}">${esc(p)}</button>`).join("<span>/</span>") +
      (fx.dir !== fx.root ? ` <button class="fx-home" data-dir="${esc(fx.root)}" title="Session folder">⌂</button>` : "");
  const q = $("#fxFilter").value.trim().toLowerCase(), hidden = $("#fxHidden").checked;
  let list = fx.entries.filter((e) => (hidden || !e.name.split("/").pop().startsWith(".")) && (!q || e.name.toLowerCase().includes(q)));
  if (fx.tab === "browse") list.sort((a, b) => ((b.type === "dir" || b.target === "dir") - (a.type === "dir" || a.target === "dir")) || a.name.localeCompare(b.name));
  const open = fx.file;
  setHTML($("#fxList"), (fx.tab === "browse" && fx.dir !== "/" ? `<li data-up="1"><span class="ico">↰</span><span class="nm">..</span></li>` : "") +
    list.map((e) => {
      const path = fx.tab === "recent" ? joinPath(fx.root, e.name) : joinPath(fx.dir, e.name);
      const isDir = e.type === "dir" || e.target === "dir";
      return `<li class="${path === open ? "active" : ""}" data-path="${esc(path)}" ${isDir ? 'data-isdir="1"' : ""}>
        <span class="ico">${fxIcon(e)}</span><span class="nm" title="${esc(e.name)}">${esc(e.name)}</span>
        <span class="fx-sz">${isDir ? "" : kb(e.size)}</span><span class="fx-t">${esc(ago(e.mtime))}</span></li>`;
    }).join("") + (fx.truncated ? `<li class="muted small">… more entries than shown</li>` : "") ||
    `<li class="muted small">${fx.tab === "recent" ? "Nothing changed in the last 24 hours." : "Empty folder."}</li>`);
}

function fxCloseFile() {
  fx.file = null; fx.version = null; fx.cm = null; fx.dirty = false;
  $("#fxName").textContent = ""; $("#fxMeta").textContent = "";
  ["#fxMd", "#fxReload", "#fxSave", "#fxNewTab", "#fxDownload"].forEach((s) => $(s).classList.add("hidden"));
  $("#fxBody").innerHTML = `<div class="empty">Pick a file on the left.</div>`;
}
const fxLeaveOk = () => !fx.dirty || confirm("You have unsaved changes in this file. Discard them?");

async function fxOpen(path) {
  fx.file = path; fx.dirty = false; fx.cm = null; fx.md = false;
  const name = path.split("/").pop(), x = extOf(path), url = fsUrl(path), body = $("#fxBody");
  $("#fxName").textContent = name; $("#fxMeta").textContent = shortPath(parentOf(path));
  $("#fxSave").classList.add("hidden"); $("#fxMd").classList.add("hidden"); $("#fxReload").classList.add("hidden");
  $("#fxNewTab").classList.remove("hidden"); $("#fxDownload").classList.remove("hidden");
  fxRender();
  if (IMG.has(x)) { body.innerHTML = `<div class="fx-media"><img src="${esc(url)}" alt="${esc(name)}"></div>`; return fxStat(path); }
  if (x === "pdf") { body.innerHTML = `<iframe class="fx-pdf" src="${esc(url)}" title="${esc(name)}"></iframe>`; return fxStat(path); }
  if (VIDEO.has(x)) { body.innerHTML = `<div class="fx-media"><video src="${esc(url)}" controls></video></div>`; return fxStat(path); }
  if (AUDIO.has(x)) { body.innerHTML = `<div class="fx-media"><audio src="${esc(url)}" controls></audio></div>`; return fxStat(path); }
  body.innerHTML = `<div class="empty">Loading…</div>`;
  try {
    const r = await fetch(url);
    if (r.status === 401) { location.href = "/login"; return; }
    if (!r.ok) throw new Error((await r.text()) || r.statusText);
    if (fx.file !== path) return;
    fx.version = r.headers.get("X-Version");
    fxMeta(fx.version);
    if (!(r.headers.get("Content-Type") || "").startsWith("text/")) {
      body.innerHTML = `<div class="empty">Binary file — no preview.<br><br><button class="btn" data-fx="download">Download</button></div>`;
      return;
    }
    const text = await r.text();
    if (fx.file !== path) return;
    await fxEditor(text, x);
    if (x === "md" || HTML.has(x)) fxMarkdown(true); // reports / pages read better rendered; "Edit" shows the source
  } catch (e) { if (fx.file === path) body.innerHTML = `<div class="empty danger-text">${esc(e.message)}</div>`; }
}
function fxMeta(version) {
  const [size, mtime] = (version || "").split(" ").map(Number);
  $("#fxMeta").textContent = `${shortPath(parentOf(fx.file))}${size >= 0 && version ? ` · ${kb(size)} · ${ago(mtime)}` : ""}`;
}
async function fxStat(path) { // media: size/time from the listing when it is there
  const e = fx.entries.find((x) => joinPath(fx.tab === "recent" ? fx.root : fx.dir, x.name) === path);
  if (e) fxMeta(`${e.size} ${e.mtime}`);
}

async function fxEditor(text, x) {
  const body = $("#fxBody");
  try {
    loadCSS(`${CM}codemirror.min.css`);
    await loadAll([`${CM}codemirror.min.js`, `${CM}addon/edit/matchbrackets.min.js`, `${CM}addon/edit/closebrackets.min.js`,
                   ...(LANG[x]?.files || [])]);
  } catch (e) { // no CDN: still show the text
    body.innerHTML = `<pre class="fx-pre">${esc(text)}</pre>`; toast(e.message); return;
  }
  body.innerHTML = "";
  const big = text.length > 2_000_000;
  fx.cm = CodeMirror(body, {
    value: text, mode: big ? null : LANG[x]?.mode || null, theme: "devbox", lineNumbers: true, readOnly: big,
    matchBrackets: true, autoCloseBrackets: true, lineWrapping: isMobile() || x === "md" || x === "txt",
    indentUnit: ["py", "go", "rs", "java", "c", "cpp", "cs"].includes(x) ? 4 : 2, tabSize: 4,
    extraKeys: { "Ctrl-S": () => fxSave(), "Cmd-S": () => fxSave() },
  });
  fx.cm.on("change", () => { if (!fx.dirty) { fx.dirty = true; fxButtons(); } });
  fxButtons();
  if (big) toast("Large file: opened read-only");
  requestAnimationFrame(() => fx.cm?.refresh());
}
function fxButtons() {
  $("#fxSave").classList.toggle("hidden", !fx.cm || fx.md);
  $("#fxSave").disabled = !fx.dirty;
  $("#fxSave").textContent = fx.dirty ? "Save" : "Saved";
  $("#fxReload").classList.toggle("hidden", !fx.cm);
  const x = extOf(fx.file || "");
  $("#fxMd").classList.toggle("hidden", (x !== "md" && !HTML.has(x)) || !fx.cm);
  $("#fxMd").textContent = fx.md ? "Edit" : "Preview";
  $("#fxName").textContent = (fx.file || "").split("/").pop() + (fx.dirty ? " •" : "");
}

// a preview URL for an HTML file: the page runs sandboxed (no access to the console), with the files of
// the session's folder (css, js, pictures) next to it; the URL works for a few hours
async function fxPreviewUrl(path) {
  const base = fx.root && fx.root !== "~" && path.startsWith(fx.root.replace(/\/?$/, "/")) ? fx.root : parentOf(path);
  const r = await api("/api/fs/preview", { method: "POST", host: fx.host, body: { path, base } });
  return r.url;
}

async function fxMarkdown(on) {
  fx.md = on;
  const body = $("#fxBody"), path = fx.file;
  body.querySelectorAll(".fx-md, .fx-html").forEach((el) => el.remove());
  body.querySelector(".CodeMirror")?.classList.toggle("hidden", on);
  fxButtons();
  if (!on) { requestAnimationFrame(() => fx.cm?.refresh()); return; }
  if (HTML.has(extOf(path))) {
    if (fx.dirty) toast("Preview shows the saved file: Save to see your edits");
    try {
      const url = await fxPreviewUrl(path);
      if (fx.file !== path || !fx.md) return;
      const f = document.createElement("iframe");
      f.className = "fx-html"; f.title = path.split("/").pop(); f.src = url;
      f.setAttribute("sandbox", "allow-scripts allow-forms allow-popups allow-modals allow-downloads");
      body.appendChild(f);
    } catch (e) { toast(e.message); fxMarkdown(false); }
    return;
  }
  try { await loadAll([`${CDN}marked/12.0.2/marked.min.js`, `${CDN}dompurify/3.1.6/purify.min.js`]); }
  catch (e) { toast(e.message); return fxMarkdown(false); }
  const div = document.createElement("div");
  div.className = "fx-md";
  div.innerHTML = DOMPurify.sanitize(marked.parse(fx.cm.getValue()));
  const base = parentOf(fx.file);
  div.querySelectorAll("img[src]").forEach((img) => { // pictures next to the report
    const src = img.getAttribute("src");
    if (!/^(https?:|data:)/.test(src)) img.src = fsUrl(src.startsWith("/") ? src : joinPath(base, src));
  });
  div.querySelectorAll("a[href]").forEach((a) => { a.target = "_blank"; a.rel = "noopener"; });
  body.appendChild(div);
}

async function fxSave(force = false) {
  if (!fx.cm || !fx.file || (!fx.dirty && !force)) return;
  const path = fx.file, btn = $("#fxSave");
  btn.disabled = true; btn.textContent = "Saving…";
  try {
    const r = await fetch(withHost(`/api/fs/write?path=${encodeURIComponent(path)}${force ? "&force=1" : ""}`), {
      method: "PUT", body: fx.cm.getValue(), headers: { "X-Version": fx.version || "", "Content-Type": "text/plain; charset=utf-8" } });
    if (r.status === 409) {
      if (confirm("This file changed on disk after you opened it (claude may have edited it).\n\nOK = overwrite it with your version\nCancel = keep editing (use Reload to see the disk version)")) return fxSave(true);
      fxButtons(); return;
    }
    if (!r.ok) throw new Error((await r.text()) || r.statusText);
    fx.version = (await r.json()).version; fx.dirty = false;
    fxMeta(fx.version); toast("Saved");
  } catch (e) { toast(`Save failed: ${e.message}`); }
  fxButtons();
}

// the open file changed on disk (claude edited it): reload it, unless you have unsaved edits
function fxWatchOpenFile() {
  if (!fx.file || !fx.cm || fx.tab !== "browse" || parentOf(fx.file) !== fx.dir) return;
  const e = fx.entries.find((x) => joinPath(fx.dir, x.name) === fx.file);
  if (!e || !fx.version || `${e.size} ${e.mtime}` === fx.version) return;
  if (fx.dirty) { $("#fxMeta").textContent = "⚠ changed on disk — Reload to see it (your edits are not saved)"; return; }
  const pos = fx.cm.getScrollInfo();
  fxOpen(fx.file).then(() => fx.cm?.scrollTo(pos.left, pos.top));
}

$("#fxList").addEventListener("click", (e) => {
  const li = e.target.closest("li"); if (!li) return;
  // (fx.dir changes in fxRoute: setting it here first made fxRoute skip the listing until the 5 s refresh)
  if (li.dataset.up) return go(fxHash(fx.host, fx.name, parentOf(fx.dir), null));
  const path = li.dataset.path; if (!path) return;
  if (li.dataset.isdir) { $("#fxFilter").value = ""; if (fx.tab === "recent") fxTab("browse"); return go(fxHash(fx.host, fx.name, path, null)); }
  if (path === fx.file) return $("#fx").classList.add("show-main");
  if (!fxLeaveOk()) return;
  fx.dirty = false;
  go(fxHash(fx.host, fx.name, fx.tab === "recent" ? fx.dir : fx.dir, path));
});
$("#fxCrumbs").addEventListener("click", (e) => {
  const b = e.target.closest("[data-dir]"); if (!b) return;
  go(fxHash(fx.host, fx.name, b.dataset.dir, fx.file));
});
function fxTab(t) {
  fx.tab = t; $$("#fxTabs button").forEach((b) => b.classList.toggle("on", b.dataset.t === t)); fxList();
}
$("#fxTabs").addEventListener("click", (e) => { const b = e.target.closest("[data-t]"); if (b) fxTab(b.dataset.t); });
$("#fxFilter").addEventListener("input", fxRender);
$("#fxHidden").addEventListener("change", fxRender);
$("#fxRefresh").onclick = () => fxList();
$("#fxSave").onclick = () => fxSave();
$("#fxReload").onclick = () => { if (fx.file && fxLeaveOk()) { fx.dirty = false; fxOpen(fx.file); } };
$("#fxMd").onclick = () => fxMarkdown(!fx.md);
$("#fxNewTab").onclick = async () => {
  if (!fx.file) return;
  if (!HTML.has(extOf(fx.file))) return window.open(fsUrl(fx.file), "_blank", "noopener");
  try { window.open(await fxPreviewUrl(fx.file), "_blank", "noopener"); } catch (e) { toast(e.message); }
};
$("#fxDownload").onclick = () => fx.file && (location.href = fsUrl(fx.file, "&download=1"));
$("#fxBody").addEventListener("click", (e) => { if (e.target.closest('[data-fx="download"]')) $("#fxDownload").click(); });
// the list column's width: drag its right edge (double-click: back to the default); kept in this browser
(() => {
  const fxEl = $("#fx"), grip = $("#fxGrip"), KEY = "devbox.fxSide";
  const set = (px) => {
    if (!px) { fxEl.style.removeProperty("--fx-side"); return; }
    // (the panel may be hidden at page load, width 0: only clamp to the room left when it is on screen)
    const max = fxEl.clientWidth ? Math.max(240, fxEl.clientWidth - 280) : 2000;
    fxEl.style.setProperty("--fx-side", `${Math.round(Math.min(Math.max(px, 180), max))}px`);
  };
  try { set(+localStorage.getItem(KEY) || 0); } catch {}
  grip.addEventListener("pointerdown", (e) => {
    e.preventDefault(); grip.setPointerCapture(e.pointerId); fxEl.classList.add("resizing");
    const x0 = fxEl.getBoundingClientRect().left;
    const move = (ev) => set(ev.clientX - x0);
    const up = () => {
      grip.removeEventListener("pointermove", move); fxEl.classList.remove("resizing"); fx.cm?.refresh();
      try { localStorage.setItem(KEY, parseInt(fxEl.style.getPropertyValue("--fx-side")) || ""); } catch {}
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up, { once: true });
    grip.addEventListener("pointercancel", up, { once: true });
  });
  grip.addEventListener("dblclick", () => { set(0); try { localStorage.removeItem(KEY); } catch {} fx.cm?.refresh(); });
})();
$("#fxBack").onclick = () => { $("#fx").classList.remove("show-main"); };
$("#fxTerm").onclick = () => { if (fxLeaveOk()) { fx.dirty = false; go(termHash(fx.host, fx.name)); } };
$("#filesBtn").onclick = () => S.current && openFiles(S.current);
window.addEventListener("beforeunload", (e) => { if (fx.dirty) { e.preventDefault(); e.returnValue = ""; } });

/* file paths printed in the terminal (e.g. by claude) are links: open them in the Files panel */
const LINK_EXT = "png|jpe?g|gif|webp|svg|bmp|pdf|mp4|webm|mp3|wav|md|txt|log|csv|tsv|json|ya?ml|toml|ini|cfg|conf|html?|css|scss|" +
  "js|mjs|cjs|jsx|ts|tsx|py|ipynb|sh|bash|go|rs|rb|java|kt|c|h|cc|cpp|hpp|cs|sql|xml|env|lock|diff|patch";
const PATH_RE = new RegExp(`(?<![\\w/.~-])((?:~|\\.{1,2})?/?(?:[\\w.@%+-]+/)*[\\w.@%+-]+\\.(?:${LINK_EXT}))(?![\\w/])`, "gi");
term.registerLinkProvider({
  provideLinks(y, cb) {
    if (S.route !== "term") return cb(undefined);
    const line = term.buffer.active.getLine(y - 1);
    if (!line) return cb(undefined);
    const text = line.translateToString(true), links = [];
    for (const m of text.matchAll(PATH_RE)) {
      const raw = m[1];
      if (/^\.\.?$/.test(raw) || (!raw.includes("/") && !/^[\w.-]+\.\w+$/.test(raw))) continue;
      const start = m.index + m[0].indexOf(raw);
      links.push({
        range: { start: { x: start + 1, y }, end: { x: start + raw.length, y } }, text: raw,
        decorations: { underline: true, pointerCursor: true },
        activate: () => {
          const w = cur(); if (!w) return;
          const base = w.path || w.cwd || "~";
          const abs = raw.startsWith("/") || raw.startsWith("~") ? normPath(raw) : joinPath(base, raw);
          openFiles(w.name, S.hostId, abs.startsWith("~") ? raw.replace(/\/+$/, "") : abs);
        },
      });
    }
    cb(links.length ? links : undefined);
  },
});

/* ------------------------------------------------------------------ palette (Ctrl K) */
let palItems = [], palSel = 0;
function openPalette() { $("#paletteInput").value = ""; palSel = 0; renderPalette(); $("#palette").showModal(); $("#paletteInput").focus(); }
function renderPalette() {
  const q = $("#paletteInput").value.toLowerCase();
  const all = [
    ...(S.hosts.length ? S.hosts : [{ id: S.hostId }]).flatMap((h) => hostWindows(h.id).map((w) => ({
      label: w.display + (w.hidden ? " (hidden)" : ""), dot: w.status, run: () => openSession(w.name, h.id),
      k: `${w.name}${S.hosts.length > 1 ? " @" + hostLabel(h.id) : ""} · ${STATUS_LABEL[w.status] || ""} · ${shortPath(w.cwd)}` }))),
    ...(S.hosts.length ? S.hosts : [{ id: S.hostId, label: S.host }]).map((h) => ({ label: `New shell on ${h.label}`, k: "command", run: () => openShell(h.id) })),
    ...S.hosts.filter((h) => h.id !== S.hostId).map((h) => ({ label: `Host: ${h.label}`, k: hostAddr(h), run: () => go(`#/h/${encodeURIComponent(h.id)}/sessions`) })),
    { label: "Add remote host…", k: "command", run: () => openHostEditor() },
    { label: "New session…", k: "command", run: () => openEditor() },
    { label: "Sessions", k: "page", run: () => go("#/sessions") },
    { label: "Hosts", k: "page", run: () => go("#/hosts") },
    { label: "Team", k: "page", run: () => go("#/team") },
    { label: "Settings", k: "page", run: () => go("#/settings") },
  ];
  palItems = all.filter((i) => (i.label + " " + i.k).toLowerCase().includes(q));
  palSel = Math.min(palSel, Math.max(0, palItems.length - 1));
  $("#paletteList").innerHTML = palItems.map((i, n) => `<li class="${n === palSel ? "sel" : ""} ${i.dot ? "s-" + i.dot : ""}" data-n="${n}">
    ${i.dot ? '<span class="dot"></span>' : '<span class="ico">›</span>'}<span>${esc(i.label)}</span><span class="k">${esc(i.k)}</span></li>`).join("");
}
function runPalette(n) { const i = palItems[n]; $("#palette").close(); if (i) i.run(); }
$("#openPalette").onclick = openPalette;
$("#paletteInput").addEventListener("input", () => { palSel = 0; renderPalette(); });
$("#paletteInput").addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown") { palSel = Math.min(palSel + 1, palItems.length - 1); renderPalette(); e.preventDefault(); }
  if (e.key === "ArrowUp") { palSel = Math.max(palSel - 1, 0); renderPalette(); e.preventDefault(); }
  if (e.key === "Enter") { runPalette(palSel); e.preventDefault(); }
});
$("#paletteList").addEventListener("click", (e) => { const li = e.target.closest("li"); if (li) runPalette(+li.dataset.n); });
$("#palette").addEventListener("click", (e) => { if (e.target === $("#palette")) $("#palette").close(); });
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); e.stopPropagation(); openPalette(); }
  if (e.key === "Escape" && $("#app").classList.contains("editor-open")) closeEditor();
  if (e.key === "Escape" && $("#app").classList.contains("host-open")) closeHostEditor();
}, true);

/* ------------------------------------------------------------------ mobile drawer */
$$("[data-menu]").forEach((b) => (b.onclick = () => $("#app").classList.add("menu-open")));
$("#closeSidebar").onclick = () => $("#app").classList.remove("menu-open");
$("#scrim").onclick = () => { $("#app").classList.remove("menu-open"); closeEditor(); closeHostEditor(); };
(() => { // swipe from the left edge opens the drawer
  let x0 = null;
  document.addEventListener("touchstart", (e) => { const x = e.touches[0].clientX; x0 = x < 18 ? x : null; }, { passive: true });
  document.addEventListener("touchend", (e) => {
    if (x0 != null && e.changedTouches[0].clientX - x0 > 60) $("#app").classList.add("menu-open"); x0 = null;
  }, { passive: true });
})();

/* ------------------------------------------------------------------ version: offer a reload after an update */
let loadedVersion = null;
async function checkVersion() {
  try {
    const w = await api("/api/whoami"), v = `v${w.version}${w.commit ? " · " + w.commit : ""}`;
    if (!loadedVersion) {
      loadedVersion = v;
      $("#version").textContent = `devbox ${v}`;
      $("#version").title = "Console version · git commit of this build";
    } else if (v !== loadedVersion) { // the page still runs the old code
      $("#updateText").textContent = `devbox was updated to ${v}.`;
      $("#updateBar").classList.remove("hidden");
    }
  } catch {}
}
$("#updateReload").onclick = () => location.reload();
$("#updateLater").onclick = () => $("#updateBar").classList.add("hidden");

/* ------------------------------------------------------------------ live events */
let es = null;
function startEvents() {
  if (es) es.close();
  es = new EventSource(withHost("/api/events"));
  es.onopen = () => checkVersion(); // also after the console came back from a restart
  es.addEventListener("windows", (e) => applySnapshot(JSON.parse(e.data)));
  es.addEventListener("hosts", (e) => { S.hosts = JSON.parse(e.data); renderHosts(); renderHostCards(); if (S.route === "sessions") renderCards(); });
  es.addEventListener("message", (e) => addMessage(JSON.parse(e.data)));
}
/* "ask" hosts stay connected while this page is in view; hiding the tab (other tab, minimised, phone screen off)
   or closing it lets them close, and an open terminal of such a host is closed too (password again on return). */
const PAGE_ID = Math.random().toString(36).slice(2, 12);
let askResume = false;
function holdAsk() {
  if (document.visibilityState !== "visible") return;
  const hosts = S.hosts.filter((h) => h.auth === "ask" && !h.locked).map((h) => h.id);
  if (hosts.length) fetch("/api/hosts/hold", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ page: PAGE_ID, hosts }) }).catch(() => {});
}
function releaseAsk() {
  if (!S.hosts.some((h) => h.auth === "ask")) return;
  navigator.sendBeacon?.("/api/hosts/hold", new Blob([JSON.stringify({ page: PAGE_ID, release: true })], { type: "application/json" }));
}
setInterval(holdAsk, 15000);
window.addEventListener("pagehide", releaseAsk);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") {
    releaseAsk();
    if (ws && isTermRoute() && S.hosts.find((h) => h.id === S.hostId)?.auth === "ask") { closeWs(); askResume = true; }
    return;
  }
  holdAsk();
  if (askResume) { askResume = false; if (isTermRoute() && !ws) return connect(); }
  if (renderAll.pending) { renderAll.pending = false; renderAll(); }
  if (isTermRoute() && !ws) { if (!curHost()?.locked) connect(); }
  else { checkAlive(); claimSize(); }
});
window.addEventListener("online", () => { wsRetry = 0; if (isTermRoute()) (ws ? checkAlive() : !curHost()?.locked && connect()); });

(async function init() {
  const m = location.hash.match(/^#\/h\/([^/]+)/);
  if (m) S.hostId = decodeURIComponent(m[1]);
  try { S.hosts = (await api("/api/hosts")).hosts; } catch {}
  checkVersion();
  if (!S.hosts.some((h) => h.id === S.hostId)) S.hostId = "local";
  try { applySnapshot(await api("/api/windows")); } catch {}
  ensureSettings();
  loadMessages().catch(() => {});
  if (!location.hash) {
    const first = S.windows.find((w) => w.running);
    location.hash = first ? hp(`term/${encodeURIComponent(first.name)}`) : "#/sessions";
  }
  route();
  startEvents();
  setInterval(() => S.route === "sessions" && !document.hidden && renderCards(), 30000);
  setInterval(() => S.route === "sessions" && !document.hidden && loadOtherHosts(), 5000);
})();
