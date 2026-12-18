// Browser smoke test: desktop + mobile screenshots, JS errors.
const { chromium } = require("playwright-core");
const fs = require("fs");
// Env (set by tests/test_browser.py): DEVBOX_URL, DEVBOX_COOKIE, CHROME (optional), OUT
const U = process.env.DEVBOX_URL;
const cookie = process.env.DEVBOX_COOKIE;
const launchOpts = process.env.CHROME ? { executablePath: process.env.CHROME } : {};
const OUT = process.env.OUT || __dirname + "/shots";
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const browser = await chromium.launch(launchOpts);
  const errors = [];
  async function ctx(opts) {
    const c = await browser.newContext(opts);
    await c.addCookies([{ name: "devbox_auth", value: cookie, url: U }]);
    const p = await c.newPage();
    p.on("pageerror", (e) => errors.push(`${opts.tag}: pageerror ${e.message} @ ${(e.stack || "").split("\n").slice(1, 4).join(" < ").trim()}`));
    p.on("console", (m) => { if (m.type() === "error") errors.push(`${opts.tag}: console ${m.text()}`); });
    return p;
  }
  const shot = async (p, name) => { await p.waitForTimeout(700); await p.screenshot({ path: `${OUT}/${name}.png` }); };

  // ---- desktop
  const d = await ctx({ viewport: { width: 1280, height: 800 }, tag: "desktop" });
  await d.goto(U + "/#/h/local/sessions"); await d.waitForTimeout(1500);
  await shot(d, "d1-sessions");
  await d.click('#hostList li.sess[data-name="joseph"]'); await d.waitForTimeout(1500);
  await shot(d, "d2-term");
  await d.click('#hostList li.sess[data-host="gpu-box"][data-name="trainer"]'); await d.waitForTimeout(2500);
  await shot(d, "d3-remote-term");
  await d.click("#newSessionBtn"); await d.waitForTimeout(800);
  await d.fill("#fCwd", "proj"); await shot(d, "d4-editor");
  await d.keyboard.press("Escape");
  await d.hover('#hostList li.host-row[data-host="gpu-box"]'); await d.click('[data-hedit="gpu-box"]'); await shot(d, "d5-host-editor");
  await d.keyboard.press("Escape");
  // close dialog -> hide -> bring back from the hidden list
  await d.goto(U + "/#/h/local/sessions"); await d.waitForTimeout(1200);
  await d.click('.card[data-name="waiter"] [data-act="close"]'); await shot(d, "d8-close-dialog");
  await d.click('#closeDlg [data-cl="hide"]'); await d.waitForTimeout(800);
  const visible = await d.locator('#hostList li.sess[data-name="waiter"]').count();
  const more = await d.locator('#hostList li.more').count();
  await d.click('#hostList li.more'); await d.waitForTimeout(600); await shot(d, "d9-hidden-list");
  await d.click('.card[data-name="waiter"] [data-act="unhide"]'); await d.waitForTimeout(800);
  const back = await d.locator('#hostList li.sess[data-name="waiter"]').count();
  console.log(`hide flow: in tree after hide=${visible}, "gizli" link=${more}, back after unhide=${back}`);
  // file browser: into a folder and back up with "..", both without waiting for the 5 s refresh
  await d.evaluate(() => openFiles("joseph", "local")); await d.waitForTimeout(1500);
  await d.click('#fxList li[data-isdir] .nm[title="sub"]'); await d.waitForTimeout(1000);
  const inSub = await d.evaluate(() => fx.dir.endsWith("/sub") && !document.querySelector('#fxList .nm[title="sub"]'));
  await d.click("#fxList li[data-up]"); await d.waitForTimeout(1000);
  const backUp = await d.evaluate(() => !fx.dir.endsWith("/sub") && !!document.querySelector('#fxList .nm[title="sub"]'));
  console.log(`file browser: into sub=${inSub} back up within 1 s=${backUp}`);
  if (!inSub || !backUp) errors.push(`file browser: into=${inSub} up=${backUp}`);
  // HTML preview: the page renders in a sandboxed frame, with its css from the folder above, scripts running
  await d.evaluate(() => openFiles("joseph", "local", joinPath(fx.root, "sub/page.html"))); await d.waitForTimeout(2500);
  const pf = d.frames().find((f) => f.url().includes("/preview/"));
  const prev = pf ? await pf.evaluate(() => ({ t: document.getElementById("out")?.textContent,
                                               c: getComputedStyle(document.getElementById("out")).color })) : null;
  console.log("html preview:", JSON.stringify(prev));
  if (!prev || prev.t !== "js ran, cookie=[blocked]" || prev.c !== "rgb(255, 0, 0)") errors.push(`html preview: ${JSON.stringify(prev)}`);
  await shot(d, "d9b-html-preview");
  // the list column can be dragged wider, and keeps its width after a reload
  const side0 = await d.evaluate(() => document.querySelector(".fx-side").getBoundingClientRect().width);
  const g = await d.locator("#fxGrip").boundingBox();
  await d.mouse.move(g.x + g.width / 2, g.y + 200); await d.mouse.down();
  await d.mouse.move(g.x + 200, g.y + 200, { steps: 5 }); await d.mouse.up();
  const side1 = await d.evaluate(() => document.querySelector(".fx-side").getBoundingClientRect().width);
  await d.reload(); await d.waitForTimeout(1500);
  const side2 = await d.evaluate(() => document.querySelector(".fx-side").getBoundingClientRect().width);
  console.log(`files list width: ${side0} -> dragged ${side1} -> after reload ${side2}`);
  if (!(side1 > side0 + 150) || Math.abs(side2 - side1) > 2) errors.push(`files list resize: ${side0} ${side1} ${side2}`);
  await d.evaluate(() => localStorage.removeItem("devbox.fxSide"));
  // the stopped panel hides the terminal behind it (the last screen showed through as red / green bands)
  const stoppedSolid = await d.evaluate(() => { showStopped({ name: "x", display: "X", cwd: "/" });
    const ok = document.querySelector("#termOverlay").classList.contains("solid"); overlay(null); return ok; });
  if (!stoppedSolid) errors.push("stopped panel is see-through");
  await d.goto(U + "/#/hosts"); await d.waitForTimeout(1000); await shot(d, "d10-hosts");
  const hostCards = await d.locator("#hostCards .host-card").count();
  console.log("hosts page cards:", hostCards);
  if (hostCards < 2) errors.push(`hosts page shows ${hostCards} cards, expected local + gpu-box`);
  await d.click('#hostCards [data-hid="gpu-box"] [data-ha="edit"]'); await d.waitForTimeout(500); await shot(d, "d11-hosts-edit");
  if (!(await d.locator("#app.host-open").count())) errors.push("edit on the hosts page did not open the host editor");
  await d.keyboard.press("Escape");
  // browser host: address + password saved in this browser (PIN-encrypted), listed only here, PIN after a reload
  await d.goto(U + "/#/hosts"); await d.waitForTimeout(600);
  await d.evaluate(() => openHostEditor()); await d.waitForTimeout(300);
  await d.fill("#hLabel", "Pocket"); await d.fill("#hHostname", "fakehost"); await d.fill("#hUser", "dev2");
  await d.click('#hAuth [data-a="password"]'); await d.fill("#hPassword", "secret"); await d.check("#hPwBrowser");
  await d.click("#hSave");
  await d.waitForSelector("#pinDlg[open]"); await shot(d, "d12-pin-new");
  await d.fill("#pin1", "2468"); await d.fill("#pin2", "2468"); await d.click("#pinOk");
  await d.waitForFunction(() => S.hosts.some((h) => h.browser && !h.locked), null, { timeout: 20000 }).catch(() => {});
  const bh = await d.evaluate(() => ({ h: S.hosts.find((h) => h.browser), raw: localStorage.getItem("devbox.browserHosts") || "" }));
  const bid = bh.h?.id;
  console.log("browser host:", bid, "locked:", bh.h?.locked, "stored:", bh.raw.length, "bytes");
  if (!bid || bh.h.locked) errors.push(`browser host was not added / connected: ${JSON.stringify(bh.h)}`);
  if (!bh.raw || /fakehost|secret|dev2/.test(bh.raw)) errors.push("browser host: address or password readable in localStorage");
  const other = await ctx({ viewport: { width: 1280, height: 800 }, tag: "other-browser" });
  await other.goto(U + "/#/hosts"); await other.waitForTimeout(1500);
  const seen = await other.evaluate((id) => S.hosts.some((h) => h.id === id), bid);
  await other.close();
  if (seen) errors.push("browser host is listed in another browser");
  if (bid) {
    await d.evaluate((id) => fetch(`/api/hosts/${id}/lock`, { method: "POST" }), bid);
    await d.reload(); await d.waitForTimeout(1500);
    d.evaluate((id) => unlockHost(id), bid);
    await d.waitForSelector("#pinDlg[open]");
    const repeat = await d.isVisible("#pin2");
    await d.fill("#pin1", "1111"); await d.click("#pinOk"); await d.waitForTimeout(1500);
    const stillOpen = await d.isVisible("#pinDlg");
    await d.fill("#pin1", "2468"); await d.click("#pinOk");
    await d.waitForFunction((id) => S.hosts.some((h) => h.id === id && !h.locked), bid, { timeout: 20000 }).catch(() => {});
    const unlocked = await d.evaluate((id) => S.hosts.some((h) => h.id === id && !h.locked), bid);
    console.log(`browser host after reload: repeat field=${repeat} wrong PIN keeps the dialog=${stillOpen} unlocked=${unlocked}`);
    if (repeat || !stillOpen || !unlocked) errors.push("browser host: PIN after reload did not unlock it");
    await d.evaluate((id) => openHostEditor(id), bid); await d.waitForTimeout(500);
    const filled = await d.inputValue("#hHostname");
    d.once("dialog", (dl) => dl.accept());
    await d.click("#hDelete"); await d.waitForTimeout(800);
    const left = await d.evaluate(() => JSON.parse(localStorage.getItem("devbox.browserHosts")).hosts.length);
    const gone = await d.evaluate((id) => !S.hosts.some((h) => h.id === id), bid);
    console.log(`browser host editor address=${filled} after delete: in browser=${left} listed=${!gone}`);
    if (filled !== "fakehost" || left || !gone) errors.push("browser host: edit / delete failed");
  }
  // "ask" host, locked: Cancel on the password dialog leaves it closed (the live updates must not reopen it);
  // "Enter password" on the terminal opens it again
  await d.evaluate(async () => {
    const j = (m, u, b) => fetch(u, { method: m, headers: { "Content-Type": "application/json" }, body: b && JSON.stringify(b) });
    await j("POST", "/api/hosts", { label: "Lockbox", hostname: "fakehost", username: "dev3", auth: "ask", password: "secret" });
    await j("POST", "/api/sessions?host=lockbox", { name: "lk1", cwd: "~", command: "sleep 600" });
    await j("POST", "/api/hosts/lockbox/lock");
  });
  await d.goto(U + "/#/h/lockbox/term/lk1"); await d.reload();
  await d.waitForSelector("#unlockDlg[open]", { timeout: 10000 }).catch(() => {});
  const asked = await d.isVisible("#unlockDlg");
  if (!(await d.evaluate(() => document.querySelector("#termOverlay").classList.contains("solid"))))
    errors.push("ask host locked: the terminal's last screen shows through the lock panel");
  await d.click("#unlockCancel"); await d.waitForTimeout(6000);
  const reopened = await d.isVisible("#unlockDlg");
  await d.click('#termOverlay [data-ov="unlock"]').catch(() => {}); await d.waitForTimeout(500);
  const byButton = await d.isVisible("#unlockDlg");
  if (byButton) await d.click("#unlockCancel");
  console.log(`ask host locked: asked=${asked} reopened by itself after Cancel=${reopened} opened by the button=${byButton}`);
  if (!asked || reopened || !byButton) errors.push("ask host: password dialog after Cancel misbehaves");
  await d.goto(U + "/#/h/local/sessions"); await d.waitForTimeout(500);
  await d.evaluate(() => fetch("/api/hosts/lockbox", { method: "DELETE" }));
  await d.goto(U + "/#/settings"); await d.waitForTimeout(800); await shot(d, "d6-settings");
  await d.goto(U + "/#/team"); await d.waitForTimeout(800); await shot(d, "d7-team");

  // ---- mobile (iPhone-ish)
  const m = await ctx({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, tag: "mobile" });
  const resizes = [];
  m.on("websocket", (w) => w.on("framesent", (f) => { if (String(f.payload).includes('"resize"')) resizes.push(f.payload); }));
  await m.goto(U + "/#/h/local/sessions"); await m.waitForTimeout(1500);
  await shot(m, "m1-sessions");
  await m.click(".view.active [data-menu]"); await shot(m, "m2-drawer-tree");
  await m.click('#hostList li.sess[data-host="gpu-box"][data-name="trainer"]'); await m.waitForTimeout(2500);
  await shot(m, "m3-term");
  // phone keyboard: the page shrinks but the pane is not resized; the terminal slides up so the cursor row
  // sits just above the keyboard (a short screen: its top stays in view, no empty rows below the prompt)
  async function keyboard(tag) {
    resizes.length = 0;
    await m.focus("#term textarea"); await m.waitForTimeout(300);
    await m.setViewportSize({ width: 390, height: 500 }); await m.waitForTimeout(700);
    const r = await m.evaluate(() => {
      const w = document.querySelector("#termWrap").getBoundingClientRect();
      const c = document.querySelector("#term textarea").getBoundingClientRect();
      const t = document.querySelector("#term").getBoundingClientRect();
      return { pinned: document.querySelector("#termWrap").classList.contains("kb"), below: Math.round(w.bottom - c.bottom),
               above: Math.round(c.top - w.top), topGap: Math.round(t.top - w.top),
               bar: !document.querySelector("#sizeBar").classList.contains("hidden") };
    });
    await shot(m, `m3-keyboard-${tag}`);
    const sent = resizes.length;
    await m.setViewportSize({ width: 390, height: 844 }); await m.waitForTimeout(700);
    const unpinned = await m.evaluate(() => !document.querySelector("#termWrap").classList.contains("kb"));
    console.log(`keyboard ${tag}:`, JSON.stringify(r), "resizes while open:", sent, "unpinned after:", unpinned);
    if (!r.pinned || r.below < 0 || r.above < 0 || r.topGap > 0) errors.push(`keyboard ${tag}: cursor not in view ${JSON.stringify(r)}`);
    if (r.bar) errors.push(`keyboard ${tag}: size warning shown while the keyboard is open`);
    if (sent) errors.push(`keyboard ${tag}: pane resized ${sent}x while the keyboard was open`);
    if (!unpinned) errors.push(`keyboard ${tag}: still pinned after it closed`);
    return r;
  }
  await m.waitForSelector("#termOverlay.hidden", { state: "attached", timeout: 15000 }); await m.waitForTimeout(1000);
  const full = await keyboard("full");  // 'trainer' fills its screen: the cursor is on the last row
  if (full.below > 60) errors.push(`keyboard full: ${full.below}px of empty space under the cursor`);
  await m.goto(U + "/#/h/local/sessions"); await m.waitForTimeout(1000);
  await m.click(".view.active [data-menu]"); await m.waitForTimeout(300);
  await m.click('#hostList li.sess[data-host="local"][data-name="joseph"]'); await m.waitForTimeout(2000);
  await m.waitForSelector("#termOverlay.hidden", { state: "attached", timeout: 15000 }); await m.waitForTimeout(500);
  await keyboard("short");              // 'joseph' printed one line: the top of the screen stays in view
  await m.goto(U + "/#/h/local/sessions"); await m.waitForTimeout(1000);
  await m.click(".view.active [data-menu]"); await m.waitForTimeout(300);
  await m.click('#hostList li.sess[data-host="gpu-box"][data-name="trainer"]'); await m.waitForTimeout(2000);
  // key bar: two rows; the arrows and paging keys all fit on the second one, Esc / Enter / Ctrl show on the first
  const kbar = await m.evaluate(() => {
    const vis = (sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return r.width > 0 && r.right <= innerWidth + 1; };
    return { rows: document.querySelectorAll("#keybar .krow").length,
             nav: [...document.querySelectorAll("#keybar .krow.nav button")].every((b) => { const r = b.getBoundingClientRect(); return r.width >= 40 && r.right <= innerWidth + 1; }),
             top: ["esc", "enter"].every((k) => vis(`#keybar [data-key="${k}"]`)) && vis("#ctrlKey") };
  });
  console.log("key bar:", JSON.stringify(kbar));
  if (kbar.rows !== 2 || !kbar.nav || !kbar.top) errors.push(`key bar layout ${JSON.stringify(kbar)}`);
  // Ctrl on the key bar with the keyboard closed: it brings the keyboard up for the letter that follows
  await m.evaluate(() => document.activeElement?.blur());
  await m.click("#ctrlKey");
  const ctrlKb = await m.evaluate(() => document.activeElement === document.querySelector("#term textarea"));
  await m.click("#ctrlKey");  // disarm
  console.log("ctrl opens the keyboard:", ctrlKb);
  if (!ctrlKb) errors.push("Ctrl on the key bar did not bring up the keyboard");
  await m.click('#keybar [data-action="manage"]'); await shot(m, "m4-manage");
  await m.keyboard.press("Escape");
  await m.goto(U + "/#/h/local/sessions"); await m.waitForTimeout(1200);
  await m.click("#newSessionBtn2"); await m.waitForTimeout(800); await shot(m, "m5-editor");
  await m.click("#edClose");
  await m.click(".view.active [data-menu]"); await m.waitForTimeout(300);
  await m.click("#newHostBtn"); await shot(m, "m6-host-editor");
  // horizontal overflow check on each main view
  const overflow = [];
  for (const route of ["#/h/local/sessions", "#/hosts", "#/team", "#/settings"]) {
    await m.goto(U + "/" + route); await m.waitForTimeout(700);
    const w = await m.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
    if (w[0] > w[1]) overflow.push(`${route}: ${w[0]} > ${w[1]}`);
  }
  for (const route of ["#/h/local/sessions", "#/hosts", "#/team", "#/settings"]) {
    await d.goto(U + "/" + route); await d.waitForTimeout(500);
    const tr = await d.evaluate(() => (document.body.innerText.match(/[^\n]*[çğıöşüÇĞİÖŞÜ][^\n]*/g) || []).slice(0, 3));
    if (tr.length) errors.push(`${route}: non-English text: ${tr.join(" | ")}`);
  }
  console.log("overflow:", overflow.length ? overflow : "none");
  console.log("errors:", errors.length ? errors : "none");
  await browser.close();
  const fail = [...overflow, ...errors];
  if (visible !== 0 || more < 1 || back !== 1) fail.push(`hide flow: after hide=${visible} gizli-link=${more} after unhide=${back}`);
  if (fail.length) { console.error("FAIL", fail); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
