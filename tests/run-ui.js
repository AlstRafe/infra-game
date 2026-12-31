#!/usr/bin/env node
/* The game in a real browser (Playwright + Chromium), as a visitor uses it, in all four languages:
 * (1) no script error and no console error on any screen: every page and address (also broken or
 *     odd ones), every mission played to the end with hints, the terminal's keys (Tab, ↑, Ctrl+R,
 *     Ctrl+C), the editor, the command search, the solution and reset buttons, every drill level and
 *     mock exam answered, a progress file exported and a broken one imported, and a stored progress
 *     that is broken or of the wrong shape,
 * (2) under ko / en-GB / zh-TW no Japanese is left on the screen: text, title / aria-label /
 *     placeholder / alt, the tab's title and the head's description and link-preview texts
 *     (kana in any of them; kanji too under ko and en-GB, where it can only be Japanese).
 * Needs `npx playwright install chromium` once. CI runs it in its own job.
 * Usage: node tests/run-ui.js [lang…] [--quick] [-v]   (--quick: a few missions and drills only) */
"use strict";
// the functions given to page.evaluate() run in the page
/* global document, window, location, NodeFilter, KeyboardEvent, ClipboardEvent, DataTransfer, IG */
const fs = require("fs");
const http = require("http");
const path = require("path");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");
const args = process.argv.slice(2);
const verbose = args.includes("-v");
const quick = args.includes("--quick");
const langs = args.filter((a) => !a.startsWith("-"));
const LANGS = langs.length ? langs : ["ja", "ko", "en-GB", "zh-TW"];

// A static server for the repository (the game needs nothing else)
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".png": "image/png",
};
// A stand-in for the Home Page server's /_corelab/ (sync codes, solution numbers: homepage/corelab.py)
const synced = new Map();
const cleared = [];
function corelabApi(req, res, url) {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const body = raw ? JSON.parse(raw) : {};
    const send = (status, data) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (url === "/_corelab/runs") {
      if (req.method === "POST") cleared.push(body);
      const mine = cleared.filter(
        (r) => r.mission === (body.mission || new URL(req.url, "http://x").searchParams.get("mission")),
      );
      if (req.method === "POST") return send(200, { ok: true });
      if (!mine.length) return send(200, { n: 0 });
      const q = { p25: 3, median: 5, p75: 8 };
      return send(200, {
        n: mine.length,
        lines: q,
        seconds: q,
        commands: [
          ["ls", 100],
          ["cat", 50],
        ],
        routes: [{ route: ["ls", "cat"], n: 2 }],
      });
    }
    if (body.op === "new") {
      const code = "ABCDEFGHJKM" + "NPQRS"[synced.size % 5];
      synced.set(code, body.data);
      return send(200, { code });
    }
    if (!synced.has(body.code)) return send(404, { error: "missing" });
    if (body.op === "get") return send(200, { data: synced.get(body.code) });
    if (body.op === "put") synced.set(body.code, body.data);
    if (body.op === "drop") synced.delete(body.code);
    return send(200, { ok: true });
  });
}
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (url.startsWith("/_corelab/")) return corelabApi(req, res, url);
  const file = path.join(root, url.endsWith("/") ? url + "index.html" : url);
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404);
    return res.end();
  }
  res.writeHead(200, { "Content-Type": (TYPES[path.extname(file)] || "application/octet-stream") + "; charset=utf-8" });
  fs.createReadStream(file).pipe(res);
});

// What a visitor reads on the page that is still Japanese (the language menu and the description name
// the languages in their own words). Only what is shown: a hidden screen is checked when it is opened.
function leftJapanese(kanjiToo) {
  const re = kanjiToo ? /[ぁ-ゖァ-ヺ㐀-䶿一-鿿]/ : /[ぁ-ゖァ-ヺ]/;
  const own = (s) => s.replace(/日本語|中文/g, "");
  const out = [];
  const where = (el) => {
    const id = el.closest("[id]");
    return id ? `#${id.id} ` : "";
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    const t = n.nodeValue.trim();
    // a changelog line may quote another language's word ('政策' in Chinese): the release notes are checked by run-changes.js
    if (!el || !t || el.closest("script,style,template,.lang,#changesBody") || !el.checkVisibility()) continue;
    if (re.test(own(t))) out.push(where(el) + t.slice(0, 120));
  }
  for (const el of document.querySelectorAll("[title],[aria-label],[placeholder],[alt]")) {
    if (el.closest(".lang") || !el.checkVisibility()) continue;
    for (const a of ["title", "aria-label", "placeholder", "alt"]) {
      const v = el.getAttribute(a);
      if (v && re.test(own(v))) out.push(`${where(el)}@${a}: ${v.slice(0, 120)}`);
    }
  }
  if (re.test(own(document.title))) out.push(`<title>: ${document.title}`);
  for (const m of document.head.querySelectorAll("meta[content]"))
    if (re.test(own(m.content))) out.push(`<meta ${m.name || m.getAttribute("property")}>: ${m.content.slice(0, 100)}`);
  return out;
}

const BROKEN_STORE = [
  "{",
  "null",
  "[]",
  '"x"',
  '{"missions":null,"drills":null,"exams":null,"badges":null}',
  '{"missions":[],"drills":"x","exams":5,"badges":{"a":1},"xp":"12"}',
  '{"missions":{"basics-01":null,"basics-02":{"stars":"x","best":null}},"xp":-5}',
  '{"drills":{"linux:1":null,"linux:2":7},"exams":{"lfcs":"x"},"xp":1e999}',
  '{"__proto__":{"stars":3},"badges":["nope",null,3],"seenIntro":"yes"}',
];
const ODD_HASHES = [
  "#/share/zzz",
  "#/share/z%E0",
  "#/make/nope",
  "#/ref/c/%E0%A4%A",
  "#/ref?q=%E0%A4%A",
  "#/ref/t/%",
  "#/ref/c/__proto__",
  "#/ref/t/constructor",
  "#/learn/__proto__",
  "#/learn/toString",
  "#/learn/nope",
  "#/play/__proto__",
  "#/play/nope",
  "#/drill/constructor/1",
  "#/drill/linux/constructor",
  "#/drill/linux/999",
  "#/drill/linux/%23nope",
  "#/drill/nope/1",
  "#/exam/constructor",
  "#/exam/nope",
  "#/exam/nope/timed",
  "#/roadmap/nope",
  "#/roadmap/__proto__",
  "#/search?q=%E0%A4%A",
  "#/q/nope",
  "#/q/__proto__:1:0",
  "#/nope",
];

(async () => {
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const BASE = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  let failed = 0;
  const report = (name, list, detail) => {
    const uniq = [...new Set(list)];
    if (uniq.length) failed++;
    console.log(`${uniq.length ? "FAIL" : "PASS"}  ${name.padEnd(18)} ${detail}`);
    for (const p of uniq.slice(0, verbose ? 1e9 : 20)) console.log("      " + p);
    if (!verbose && uniq.length > 20) console.log(`      … ${uniq.length - 20} more (-v)`);
  };

  for (const lang of LANGS) {
    console.log(`\n${lang}`);
    const errors = [];
    const leaks = new Map(); // text → the screen it was first seen on
    let where = "";
    let t0 = Date.now();
    const stamp = (part) => {
      if (verbose) console.log(`      (${part}: ${((Date.now() - t0) / 1000).toFixed(0)} s)`);
      t0 = Date.now();
    };
    async function newPage(init, viewport = { width: 1366, height: 860 }, hasTouch = false) {
      const ctx = await browser.newContext({ viewport, hasTouch, acceptDownloads: true });
      await ctx.addCookies([{ name: "lang", value: lang, url: BASE }]);
      if (init) await ctx.addInitScript(init);
      const page = await ctx.newPage();
      page.on("pageerror", (e) => errors.push(`${where}: ${e.message}`));
      page.on("console", (m) => {
        if (m.type() === "error") errors.push(`${where}: console: ${m.text().slice(0, 160)}`);
      });
      page.on("dialog", (d) => d.accept());
      return page;
    }
    const settle = (page, ms = 80) => page.waitForTimeout(ms);
    async function look(page, label) {
      where = label;
      await settle(page);
      if (lang === "ja") return;
      for (const t of await page.evaluate(leftJapanese, lang !== "zh-TW")) if (!leaks.has(t)) leaks.set(t, label);
    }
    async function go(page, hash, label = hash) {
      where = label;
      await page.evaluate((h) => (location.hash = h), hash);
      await settle(page, 120);
      await look(page, label);
    }
    async function type(page, text, key = "Enter") {
      await page.fill("#termInput", text);
      await page.press("#termInput", key);
    }

    // 0. the first screen is written in the page (tools/desk.js) as the scripts draw it. Other engines get one more script
    // that writes there (home-page tests/ui/engine.js), so only here
    if (!process.env.ENGINE) {
      const old = await require("../tools/desk.js").stale(browser, BASE, [lang]);
      report(
        "first screen",
        old.map((file) => `${file} is not what the scripts draw: npm run desk`),
        "as written in the page",
      );
    }

    const page = await newPage();
    where = "load";
    await page.goto(BASE + "#/");
    await page.waitForFunction(
      () => window.IG && IG.missions && document.querySelector("#main").textContent.length > 50,
    );
    const info = await page.evaluate(() => ({
      missions: IG.missions.map((m) => m.id),
      tracks: IG.drillTopics(),
      drills: IG.drillTopics().flatMap((t) => IG.drillUnits(t).map((u) => `${t}/${u.n || "%23" + u.id}`)),
      exams: IG.certs.map((c) => c.id),
      ref: IG.cmdref.entries
        .map((e) => "c/" + encodeURIComponent(e.name))
        .concat(IG.cmdref.tasks.map((t) => "t/" + t.id)),
    }));
    const pick = (list, n) => (quick ? list.filter((x, i) => i % Math.ceil(list.length / n) === 0) : list);

    // 1. the pages
    await look(page, "#/");
    for (const sel of ["#themeBtn", "#howtoBtn"]) {
      await page.click(sel).catch(() => {});
      await look(page, `#/ ${sel}`);
      await page.keyboard.press("Escape");
    }
    await page.click("#searchBtn").catch(() => {});
    await page.keyboard.type("disk");
    await look(page, "search modal");
    await page.keyboard.press("Escape");
    for (const h of [
      "#/learn",
      "#/today",
      "#/roadmap/cka",
      "#/roadmap/rhcsa",
      "#/roadmap/saa-c03",
      "#/search?q=SELinux",
      "#/search?q=zzqqzz",
      "#/search",
      "#/changes",
      "#/ref",
      "#/ref?q=disk",
      "#/ref?q=zzqqzz",
      ...ODD_HASHES,
    ])
      await go(page, h);
    // a link to what is not here leads to the list it belongs to, and says so
    for (const h of ["#/play/nope", "#/drill/nope/1", "#/q/nope", "#/exam/nope", "#/roadmap/nope"]) {
      await page.evaluate(() => document.getElementById("toast").classList.remove("show"));
      await go(page, h);
      if (!(await page.$("#toast.show"))) errors.push(`${h}: leads elsewhere without a word`);
    }
    // an address that only leads to another screen is not one of the steps of the browser's Back: nobody could get past it
    for (const h of ["#/play/no-such", "#/drill/linux/none", "#/exam/none", "#/review"]) {
      await go(page, "#/ref/c/kubectl");
      await page.evaluate((hash) => (location.hash = hash), h);
      await page.waitForFunction((hash) => location.hash !== hash, h, { timeout: 3000 });
      await page.goBack();
      await page.waitForTimeout(50);
      const back = await page.evaluate(() => location.hash);
      if (back !== "#/ref/c/kubectl") errors.push(`${h}: Back leads to ${back}`);
    }
    // a link to another site opens a new tab: in place of the page there is no way back in the PC app's window
    for (const h of ["#/changes", "#/roadmap/cka", "#/ref/c/kubectl"]) {
      await go(page, h);
      const same = await page.$$eval("a[href^='http']", (links) =>
        links
          .filter((/** @type {HTMLAnchorElement} */ a) => a.origin !== location.origin && a.target !== "_blank")
          .map((a) => a.outerHTML.slice(0, 120)),
      );
      if (same.length) errors.push(`${h}: another site in place of the page: ${same[0]}`);
    }
    // a narrow window on a PC: the cursor in a field takes no button away (only a phone's own keyboard does)
    const narrow = await newPage();
    await narrow.setViewportSize({ width: 700, height: 700 });
    await narrow.goto(BASE + "#/play/" + info.missions[0]);
    await narrow.waitForSelector("#viewMission:not([hidden])");
    const buttons = () =>
      narrow.$$eval(
        "#termUndo, #termMax, #termClear, .topnav a",
        (all) => all.filter((e) => e.getClientRects().length).length,
      );
    const shown = await buttons();
    await narrow.focus("#termInput");
    if (!shown || (await buttons()) !== shown)
      errors.push(`narrow window: ${shown} buttons, fewer while a command is typed`);
    await narrow.context().close();
    // the skills check: every question answered, then a mission it recommends opens (nothing is locked)
    await go(page, "#/survey");
    await page.click("#surveyBody .sv-main");
    for (let n = 0; await page.$(".sv-ask"); n++) {
      await look(page, `#/survey question ${n + 1}`);
      await page.click(`.sv-option:nth-child(${(n % 4) + 1})`);
      // "pick up to 2" waits for the button; one choice moves on by itself
      const many = await page.$(".sv-ask:has([aria-pressed=true]) .sv-main");
      if (many) await many.click();
    }
    await look(page, "#/survey result");
    const next = await page.evaluate((known) => {
      const { result } = JSON.parse(localStorage.getItem("survey"))["/infra"];
      const play = /#\/play\/([\w-]+)/;
      const all = [];
      JSON.stringify(window.SURVEY, (k, v) => (k === "href" && play.test(v) && all.push(play.exec(v)[1]), v)); // all it can name
      return {
        play: [...result.gaps, ...result.next].map((x) => (play.exec(x.href) || [])[1]).find(Boolean),
        unknown: all.filter((id) => !known.includes(id)),
      };
    }, info.missions);
    for (const id of next.unknown) errors.push(`survey: no such mission ${id}`);
    const kept = await page.evaluate(() => localStorage.getItem("survey"));
    const fresh = await newPage(`localStorage.setItem("survey", ${JSON.stringify(kept)})`); // nothing cleared
    where = "a recommended mission";
    await fresh.goto(BASE + "#/play/" + next.play);
    await fresh.waitForSelector("#viewMission:not([hidden])", { timeout: 5000 });
    await fresh.context().close();
    for (const t of info.tracks) {
      await go(page, "#/learn/" + t);
      await page.evaluate(() => document.querySelectorAll("details").forEach((d) => (d.open = true)));
      await look(page, `#/learn/${t} opened`);
    }
    // (one entry page is like the next: every 10th; their texts are checked by run-i18n.js)
    for (const r of info.ref.filter((x, i) => i % (quick ? 40 : 10) === 0)) await go(page, "#/ref/" + r);
    stamp("pages");

    // own missions (#/make): an empty form, a mission made, shared as a link, opened from it and played;
    // a sync code made and used (the stand-in server above)
    await go(page, "#/make");
    await go(page, "#/make/new");
    await page.click('[data-go="save"]');
    await look(page, "#/make/new problems");
    await page.fill('[name="title"]', "Test mission");
    await page.fill('[name="otitle"]', "List files");
    await page.fill('[name="otext"]', "ls");
    await page.click('[data-add="file"]');
    await page.fill('[name="fpath"]', "/home/operator/hello.txt");
    await page.fill('[name="ftext"]', "hello");
    await page.click('[data-add="obj"]');
    await page.selectOption('[data-i="1"] [name="okind"]', "file");
    await page.fill('[data-i="1"] [name="otitle"]', "Read it");
    await page.fill('[data-i="1"] [name="otarget"]', "/home/operator/hello.txt");
    await look(page, "#/make editor filled");
    await page.click('[data-go="share"]');
    await page.waitForFunction(() => /#\/share\//.test(document.querySelector(".make-link input").value));
    await look(page, "#/make shared");
    const shared = await page.$eval(".make-link input", (i) => i.value);
    await go(page, "#/make");
    await go(page, shared.slice(shared.indexOf("#")), "#/share/…");
    await page.waitForSelector(".make-share [data-add]");
    await look(page, "#/share page");
    await page.click(".make-share [data-add]");
    await page.waitForSelector("#viewMission:not([hidden])");
    await type(page, "ls");
    await page.waitForSelector("#resultModal:not([hidden])", { timeout: 5000 });
    await look(page, "own mission cleared");
    await page.click("#rNext");
    await go(page, "#/");
    await page.click("#openSync");
    // under the site list (js/core/first.js) its accounts do the same, and who is signed in needs no code
    for (const [state, code] of [
      ["accounts", true],
      ["signed-in", false],
    ]) {
      await page.evaluate((name) => document.documentElement.classList.add(name), state);
      await look(page, `sync dialog, ${state}`);
      if ((await page.isVisible("#syncNew")) !== code) errors.push(`sync dialog, ${state}: the code's part is wrong`);
      if ((await page.locator("#syncModal a[href='../account']:visible").count()) !== 1)
        errors.push(`sync dialog, ${state}: not one way to the account`);
    }
    await page.evaluate(() => document.documentElement.classList.remove("accounts", "signed-in"));
    await look(page, "sync dialog");
    await page.click("#syncNew");
    await page.waitForFunction(() => document.querySelector("#syncCode").textContent.length > 0);
    await look(page, "sync code made");
    await page.click("#syncNow");
    await settle(page, 200);
    await page.click("#syncDrop");
    await settle(page, 200);
    await page.fill("#syncJoin", "nope");
    await page.press("#syncJoin", "Enter");
    await look(page, "sync bad code");
    await page.keyboard.press("Escape");
    stamp("own missions");

    // the desk: another incident chosen, its first command typed there starts the mission with it; a shift is
    // taken, an incident fixed in it, its report written, and the shift ended
    await go(page, "#/");
    await page.click("#alertList li:nth-child(2) [data-alert]");
    await look(page, "#/ second incident");
    await page.click("#alertList li:nth-child(1) [data-alert]");
    await page.fill("#incInput", "ls runbook");
    await page.press("#incInput", "Enter");
    await page.waitForSelector("#viewMission:not([hidden])");
    await settle(page, 600);
    const begun = await page.evaluate(() => document.querySelector("#termOut").textContent);
    if (!begun.includes("oncall.md")) errors.push("the first command of the desk did not run");
    await go(page, "#/shift");
    for (const box of await page.$$("#shiftBody input[name=track]:not([value=basics])"))
      await box.evaluate((/** @type {HTMLInputElement} */ e) => (e.checked = false));
    // (every mission is open here and a shift rings a random one: always the first, which needs no waiting)
    await page.evaluate(() => {
      const real = Math.random;
      Math.random = () => 0;
      /** @type {HTMLButtonElement} */ (document.querySelector("#shiftBody button[type=submit]")).click();
      Math.random = real;
    });
    await page.waitForSelector("#viewMission:not([hidden])");
    await settle(page, 700);
    await look(page, "shift: an incident");
    const rung = await page.evaluate(() => IG.mission(location.hash.split("/").pop()).solution.map(String));
    for (const line of rung) await type(page, line);
    await page.waitForSelector("#rNext", { state: "visible", timeout: 5000 });
    await page.click("#rReport summary");
    await page.fill("#rReportBody textarea", "x");
    await page.click("[data-rep=check]");
    await page.click(".rep-check input");
    await look(page, "shift: the report");
    await page.keyboard.press("Escape");
    await go(page, "#/shift");
    await page.click("#shiftEnd");
    await look(page, "shift: the results");
    // 2. the missions, played to the end, with the terminal's keys and the editor
    const last = () => page.locator("#termOut .out").last().innerText();
    for (const id of pick(info.missions, 5)) {
      await go(page, "#/play/" + id);
      const hint = await page.$(".hint-btn");
      if (hint) {
        await hint.click();
        await look(page, `${id} hint`);
      }
      await type(page, "ls /e", "Tab");
      await type(page, "ku", "Tab");
      await page.fill("#termInput", "");
      // the arrows that choose a word in a Japanese input method leave the line alone (by number only: Safari)
      for (const own of [{ isComposing: true }, { keyCode: 229 }]) {
        const typed = await page.evaluate((how) => {
          const input = /** @type {HTMLInputElement} */ (document.getElementById("termInput"));
          input.value = "echo にほん";
          const key = new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true, ...how });
          const left = input.dispatchEvent(key) ? input.value : "taken";
          input.value = "";
          return left;
        }, own);
        if (typed !== "echo にほん") errors.push(`the terminal takes an arrow of the input method: ${typed}`);
      }
      // lines from the clipboard are typed one after another, the last waits for Enter; ↑ brings several lines back
      const paste = (text) =>
        page.evaluate((t) => {
          const input = /** @type {HTMLInputElement} */ (document.getElementById("termInput"));
          const clipboardData = new DataTransfer();
          clipboardData.setData("text/plain", t);
          const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
          Object.defineProperty(event, "clipboardData", { value: clipboardData }); // Firefox takes none as an option
          input.dispatchEvent(event);
          return input.value;
        }, text);
      const waits = await paste("cat > /tmp/two <<X\na!\n\nb\nX\ncat /tmp/two");
      await page.press("#termInput", "Enter");
      if (waits !== "cat /tmp/two" || (await last()) !== "a!\n\nb")
        errors.push(`pasted lines: ${waits}, ${await last()}`);
      await paste("echo 'one\ntwo'\n");
      await page.press("#termInput", "ArrowUp");
      const back = await page.inputValue("#termInput");
      await page.press("#termInput", "Enter");
      if (back !== "echo 'one↵two'" || (await last()) !== "one\ntwo")
        errors.push(`several lines by ↑: ${back}, ${await last()}`);
      await page.press("#termInput", "ArrowUp");
      await page.press("#termInput", "Control+r");
      await page.keyboard.type("l");
      await look(page, `${id} Ctrl+R`);
      await page.press("#termInput", "Control+c");
      await type(page, "zzz");
      await type(page, "help");
      await type(page, "echo 'unterminated");
      await type(page, "'");
      const steps = await page.evaluate((id) => {
        const s = IG.mission(id).solution || [];
        return s.map((x) => (typeof x === "function" ? null : x));
      }, id);
      for (const s of steps) if (s) await type(page, s);
      await settle(page, 900);
      await look(page, `${id} played`);
      await page.keyboard.press("Escape");
    }
    // LIVE VIEW: the map and the monitor (alerts, panels, a PromQL query and a bad one, the hover), bigger
    for (const id of ["basics-11", "k8s-02", "docker-04"]) {
      await go(page, "#/play/" + id);
      await page.click('.dc-views [data-view="map"]');
      await look(page, `${id} map`);
      await page.click('.dc-views [data-view="monitor"]');
      await look(page, `${id} monitor`);
    }
    await page.click("#dcGrow");
    await page.fill(".mon-q input", "sum by (instance) (node_load1)");
    await page.press(".mon-q input", "Enter");
    await look(page, "PromQL");
    await page.hover(".mon-chart", { position: { x: 120, y: 40 } });
    await look(page, "monitor hover");
    await page.fill(".mon-q input", "up{");
    await page.press(".mon-q input", "Enter");
    await look(page, "PromQL error");
    await page.click("#dcGrow");
    await page.click('.dc-views [data-view="racks"]');
    await go(page, "#/play/basics-01");
    await type(page, "vi /tmp/x.txt");
    await settle(page, 200);
    await look(page, "editor");
    // vi keys: insert, back to NORMAL, delete a line, undo, search, an ex command
    for (const k of ["i", "a", "b", "c", "Enter", "d", "Escape", "d", "d", "u", "/"]) await page.keyboard.press(k);
    await page.keyboard.type("abc");
    await page.keyboard.press("Enter");
    await look(page, "vi keys");
    await page.click("#editorCancel").catch(() => {});
    await type(page, "nano /tmp/y.txt");
    await settle(page, 200);
    await page.keyboard.type("line one");
    for (const k of ["Control+k", "Control+u", "Control+g", "Control+x"]) await page.keyboard.press(k);
    await look(page, "nano");
    await page.click("#editorCancel").catch(() => {});
    // commands that wait: a password is not shown and not kept, a script goes on when its editor is closed, and a
    // question with a time limit is over by itself
    await go(page, "#/play/sandbox");
    const lines = () => page.locator("#termOut").innerText();
    await type(page, "sudo passwd operator");
    const silent = await page.getAttribute("#termInput", "placeholder");
    for (const k of ["Secret-Word-9", "Secret-Word-9"]) await type(page, k);
    await page.press("#termInput", "ArrowUp");
    const brought = await page.inputValue("#termInput");
    const told = await lines();
    if (!silent || told.includes("Secret-Word") || !told.includes("password updated") || /Secret/.test(brought))
      errors.push(`sudo passwd: ${silent}, ${brought}, ${told.slice(-200)}`);
    await type(page, "export EDITOR=vi; vi /tmp/w.txt; wc -l < /tmp/w.txt; echo over");
    await settle(page, 200);
    await look(page, "a script's editor");
    if ((await lines()).includes("over\n") || (await page.isHidden("#editorModal")))
      errors.push("a script's editor: the script did not wait");
    for (const k of ["i", "a", "Enter", "b", "Escape"]) await page.keyboard.press(k);
    await page.click("#editorSave");
    if (!(await last()).startsWith("2")) errors.push(`a script's editor: ${await last()}`);
    await type(page, "read -t 1 -p 'Go on? ' yes; echo code $?");
    await page.fill("#termInput", "half an ans");
    await page.waitForFunction(() => document.getElementById("termOut").innerText.includes("code 142"));
    if ((await page.inputValue("#termInput")) !== "half an ans")
      errors.push("a question that is over took what was typed");
    await page.fill("#termInput", "");
    await look(page, "commands that wait");
    await go(page, "#/play/basics-01");
    // the staged hints up to the answer, and 巻き戻し
    for (let k = 0; k < 4; k++) {
      await page.click("[data-hint='0'], [data-answer='0']").catch(() => {});
      await settle(page, 50);
    }
    await look(page, "hints and answer");
    await type(page, "ls");
    await page.click("#termUndo").catch(() => {});
    await look(page, "rewind");
    await page.click("#showSolution").catch(() => {});
    await look(page, "solution");
    await page.keyboard.press("Escape");
    await page.click("#resetMission").catch(() => {});
    await look(page, "mission reset");
    const canvas = await page.$("canvas");
    if (canvas) {
      const b = await canvas.boundingBox();
      if (b) for (let i = 1; i < 6; i++) await page.mouse.move(b.x + (b.width * i) / 6, b.y + b.height / 2);
      await look(page, "datacenter hover");
    }

    stamp("missions");
    // 3. every drill level and mock exam, answered (wrong as often as not)
    let retried = false;
    for (const h of [
      ...pick(info.drills, 4).map((d) => "#/drill/" + d),
      ...pick(info.exams, 2).map((e) => "#/exam/" + e),
      "#/exam/cka/timed",
      "#/daily",
      "#/q/linux:1:0",
    ]) {
      await go(page, h);
      for (let k = 0; k < 60; k++) {
        const step = await page.evaluate(() => {
          const choice = document.querySelector("button[data-choice]:not([disabled])");
          if (choice) {
            choice.click();
            const go = document.querySelector("#drillQ form button[type=submit]:not([disabled])");
            if (go) go.click();
            return "choice";
          }
          const input = document.querySelector("#drillQ input[type=text]:not([disabled])");
          if (input && input.form) {
            input.value = "ls";
            input.form.requestSubmit();
            return "typed";
          }
          const next = document.getElementById("nextQ");
          if (next) {
            next.click();
            return "next";
          }
          return "";
        });
        if (k === 1) await look(page, `${h} answered`);
        if (!step) break;
        await settle(page, 20);
      }
      await look(page, `${h} result`);
      const steps = await page.evaluate(() => window.history.length);
      const again = await page.$("#retryRun");
      if (again && !retried) {
        retried = true;
        await again.click();
        await look(page, `${h} once more`);
        const count = await page.textContent("#drillCount");
        if (!/^1 \//.test(count)) errors.push(`${h}: once more starts at ${count}`);
        if ((await page.evaluate(() => window.history.length)) !== steps)
          errors.push(`${h}: once more adds steps to the browser's Back`);
        continue;
      }
      const review = await page.$("#reviewRun");
      if (review) {
        await review.click();
        await look(page, `${h} review`);
      }
    }
    stamp("drills");
    // the home and learning pages again, now with results, ranks and badges
    for (const h of ["#/", "#/learn", "#/today", "#/review", ...info.tracks.map((t) => "#/learn/" + t)])
      await go(page, h, `${h} with progress`);

    // 4. progress file: export, a broken import, reset
    await go(page, "#/");
    const dl = page.waitForEvent("download", { timeout: 3000 }).catch(() => null);
    await page.click("#exportProgress").catch(() => {});
    await dl;
    await page.setInputFiles("#importFile", {
      name: "x.json",
      mimeType: "application/json",
      buffer: Buffer.from("{bad"),
    });
    await look(page, "broken import");
    await page.setInputFiles("#importFile", {
      name: "x.json",
      mimeType: "application/json",
      buffer: Buffer.from('{"app":"corelab","progress":{"xp":5,"missions":{"basics-01":{"stars":2}},"badges":[]}}'),
    });
    await look(page, "import");
    await page.click("#resetProgress").catch(() => {});
    await look(page, "progress reset");
    await page.context().close();

    // 5. a broken stored progress, and storage that cannot be used at all
    const stores = BROKEN_STORE.map(
      (v) => `try { localStorage.setItem("corelab.progress.v2", ${JSON.stringify(v)}) } catch (e) {}`,
    );
    stores.push("Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked') } })");
    for (const [i, init] of stores.entries()) {
      const p = await newPage(init);
      where = `stored progress ${i + 1}`;
      await p.goto(BASE + "#/");
      await settle(p, 400);
      for (const h of ["#/learn", "#/learn/linux", "#/play/basics-02", "#/drill/linux/1"])
        await go(p, h, `stored progress ${i + 1} ${h}`);
      await p.context().close();
    }

    // 6. a phone
    const phone = await newPage(null, { width: 390, height: 844 }, true);
    where = "phone";
    await phone.goto(BASE + "#/");
    await settle(phone, 500);
    await look(phone, "phone #/");
    // the first command, typed on the home page: its answer is on the screen
    await phone.fill("#incInput", "ls");
    await phone.press("#incInput", "Enter");
    await phone.waitForSelector("#viewMission:not([hidden])");
    await settle(phone, 600);
    const answer = await phone.evaluate(() => {
      const box = document.getElementById("termOut").getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, text: document.getElementById("termOut").textContent };
    });
    if (answer.top < 0 || answer.bottom > 844 || !answer.text.includes("runbook"))
      errors.push(`${where}: the answer to the first command is not on the screen (${answer.top} to ${answer.bottom})`);
    await go(phone, "#/");
    for (const h of ["#/play/basics-01", "#/shift", "#/learn", "#/ref", "#/search", "#/make/new"]) {
      await go(phone, h, `phone ${h}`);
      const small = await phone.evaluate(() =>
        [
          ...document.querySelectorAll(
            "textarea, select, input:not([type=checkbox], [type=radio], [type=range], [type=file])",
          ),
        ]
          .filter((field) => parseFloat(window.getComputedStyle(field).fontSize) < 16)
          .map((field) => field.id || field.getAttribute("name") || field.className),
      );
      if (small.length) errors.push(`${where}: iOS zooms into a field under 16 px: ${small.join(", ")}`);
    }
    // the last mission of a track straight from a link, with the goal at hand in the terminal
    await go(phone, "#/play/basics-13", "phone #/play/basics-13");
    if (!(await phone.isVisible("#termGoal"))) errors.push(`${where}: no goal in the terminal`);
    // the sites' text-size setting zooms <html>: on a small phone nothing may be wider than the screen
    await phone.setViewportSize({ width: 360, height: 740 });
    await phone.evaluate(() => (document.documentElement.style.zoom = "1.3"));
    for (const h of [
      "#/",
      "#/play/basics-03",
      "#/shift",
      "#/learn",
      "#/learn/k8s",
      "#/today",
      "#/drill/aws/1",
      "#/ref",
    ]) {
      await go(phone, h, `phone, large text ${h}`);
      const over = await phone.evaluate(() => {
        const html = document.documentElement;
        return html.scrollWidth - html.clientWidth;
      });
      if (over > 0) errors.push(`${where}: ${over} px wider than the screen`);
    }
    // held sideways there is no room beside anything: the terminal has the height of the screen under the briefing
    await phone.evaluate(() => (document.documentElement.style.zoom = ""));
    await phone.setViewportSize({ width: 844, height: 390 });
    await go(phone, "#/play/basics-02", "phone, sideways #/play/basics-02");
    const height = await phone.evaluate(() => document.getElementById("termOut").clientHeight);
    if (height < 100) errors.push(`${where}: ${height} px for the lines of the terminal`);
    await phone.context().close();

    // 7. the windows with the largest text (home-page homepage/common/early.js: a zoom, which stretches vh in some
    // browsers): each ends inside the screen, and the keyboard's focus never stands under a bar
    for (const [width, height, touch] of [
      [390, 740, true],
      [1280, 720, false],
    ]) {
      const large = await newPage(null, { width, height }, touch);
      const at = `largest text, ${width} px`;
      where = at;
      await large.goto(BASE + "#/play/basics-01");
      await large.waitForSelector("#viewMission:not([hidden])");
      await large.evaluate(() => {
        const root = document.documentElement;
        root.style.zoom = "1.3";
        root.style.setProperty("--zoom", "1.3");
        const ruler = document.body.appendChild(document.createElement("i"));
        ruler.style.cssText = "position: fixed; height: 100vh";
        root.style.setProperty("--view-zoom", String(ruler.getBoundingClientRect().height / window.innerHeight));
        ruler.remove();
      });
      const inside = async (what, selector) => {
        const box = await large.evaluate((css) => {
          const { left, top, right, bottom } = document.querySelector(css).getBoundingClientRect();
          return { left, top, right: window.innerWidth - right, bottom: window.innerHeight - bottom };
        }, selector);
        for (const [side, room] of Object.entries(box))
          if (room < -1) errors.push(`${at}: ${what} ends ${Math.round(-room)} px outside (${side})`);
      };
      if (!touch) await inside("the terminal's input", "#termInput");
      for (const id of ["howtoModal", "solutionModal", "syncModal", "refModal"]) {
        await large.evaluate((id) => (document.getElementById(id).hidden = false), id);
        await inside(id, `#${id} > .modal`);
        await large.evaluate((id) => (document.getElementById(id).hidden = true), id);
      }
      await type(large, "vi /tmp/a.txt");
      await large.waitForSelector("#editorModal:not([hidden])");
      await inside("the editor", "#editorModal > .modal");
      await inside("its button", "#editorSave");
      await large.click("#editorCancel");
      for (const line of await large.evaluate(() => IG.mission("basics-01").solution)) await type(large, line);
      await large.waitForSelector("#resultModal:not([hidden])", { timeout: 5000 });
      await inside("the result", "#resultModal > .modal");
      await inside("the result's first line", "#resultTitle"); // it opens at its top
      await inside("the next mission", "#rNext");
      const cut = await large.evaluate(() =>
        [...document.querySelectorAll(".result-stats dd")].some((el) => el.scrollWidth > el.clientWidth + 1),
      );
      if (cut) errors.push(`${at}: a number of the result is cut`);
      await large.click("#rStay");
      await go(large, "#/ref", `${at} #/ref`);
      for (let n = 0; n < 40; n++) {
        await large.keyboard.press("Tab");
        const under = await large.evaluate(async () => {
          // early.js shows the whole of it in the next frame, after the browser's own move
          await new Promise((done) => window.requestAnimationFrame(() => window.requestAnimationFrame(done)));
          const el = document.activeElement;
          if (!el || el === document.body || el.closest(".topbar, .topnav")) return "";
          const { left, top, width, height } = el.getBoundingClientRect();
          const seen = document.elementFromPoint(left + width / 2, top + height / 2);
          return seen?.closest(".topbar, .topnav") ? el.textContent.trim().slice(0, 30) || el.id : "";
        });
        if (under) errors.push(`${where}: the focus is under a bar: ${under}`);
      }
      await large.context().close();
    }

    // 8. the top bar gives way step by step, so that no name in it is ever cut
    const bar = await newPage(null, { width: 1440, height: 700 });
    where = "top bar";
    await bar.goto(BASE + "#/");
    for (const width of [1440, 1280, 1180, 1100, 1024, 960, 900, 840, 780]) {
      await bar.setViewportSize({ width, height: 700 });
      await settle(bar, 120);
      const cut = await bar.evaluate(() => {
        const nav = document.querySelector(".topnav");
        const last = [...nav.children].filter((x) => x.getClientRects().length).pop();
        return Math.round(last.getBoundingClientRect().right - nav.getBoundingClientRect().right);
      });
      if (cut > 1) errors.push(`${where}: cut by ${cut} px at ${width} px`);
    }
    await bar.context().close();

    stamp("storage, phone");
    report("errors", errors, "no script or console error on any screen");
    if (lang !== "ja")
      report(
        "japanese",
        [...leaks].map(([t, at]) => `${t}   (${at})`),
        "nothing left in Japanese on the screen",
      );
  }
  await browser.close();
  server.close();
  console.log(failed ? `\n${failed} check(s) failed` : "\nすべて OK");
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
