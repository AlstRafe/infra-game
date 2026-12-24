#!/usr/bin/env node
/* Writes find.json: what CoreLab holds, for the search over every site (Home Page's homepage/find.py reads it on the
 * server; the game itself never loads it). One line per mission, page, question set, certification, recipe and command:
 * {"t": its title, "p": its address, "n": a note, "k": other words that find it}, titles and notes in the four languages.
 * Run after a change to the missions, the drills or the command reference: npm run find (tests/run-find.js checks). */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const LANGS = ["ja", "ko", "en-GB", "zh-TW"];

/** The game's data in one language: its packs loaded right after i18n.js, as the browser does. */
function load(lang) {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const scripts = [...html.matchAll(/<script src="\.\/(js\/[^"]+)"/g)].map((m) => m[1]);
  const ctx = vm.createContext({ console, Buffer, Date, Math, JSON, TextEncoder, setTimeout, clearTimeout });
  ctx.globalThis = ctx;
  const run = (file) => vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), ctx, { filename: file });
  for (const file of scripts.filter((s) => !s.startsWith("js/ui/"))) {
    run(file);
    if (file !== "js/core/i18n.js" || lang === "ja") continue;
    ctx.IG.i18n.use(lang);
    ctx.IG.i18n.missing = new Set();
    for (const pack of ctx.IG.i18n.PACKS) run(`js/i18n/${lang}/${pack}.js`);
  }
  return ctx.IG;
}

/** Every line in one language: [address, title, note, other words]. */
function lines(IG) {
  const T = IG.t;
  const track = (id) => (IG.tracks.find((t) => t.id === id) || {}).name || id;
  const R = IG.cmdref;
  const out = [];
  const add = (page, title, note = "", also = "") => out.push([`/#/${page}`, title, note, also]);
  // the other ways in, with the first sentence of what the front page says of them (js/ui/home.js)
  const way = (page, title, text, also) => add(page, title, R.lead(text), also);
  way(
    "shift",
    T("当番に入る"),
    T("15 分、30 分、60 分のあいだ、障害が 1 件ずつ鳴ります。直すまでの平均時間がわかります。"),
    "on-call",
  );
  way(
    "learn",
    T("ラーニング"),
    T("入門からエキスパートまで 5 段階。どの問題にも公式ドキュメントの出典があり、認定資格の模擬試験も解けます。"),
    "quiz drill",
  );
  way(
    "ref",
    T("コマンド辞典"),
    T("名前からでも、やりたいことからでも。使用例と関連コマンド、公式ドキュメントまで一度にたどれます。"),
    "man cheatsheet reference",
  );
  way(
    "play/sandbox",
    T("フリーラボ"),
    T("目標のない砂場です。サーバーもクラスタもクラウドも、本物そっくりの環境で好きなだけ試せます。"),
    "sandbox playground",
  );
  way("today", T("今日の 5 問"), T("毎日 5 問、全分野から"), "daily");
  way(
    "make",
    T("ミッションを作る"),
    T("ファイルを置き、サービスを止め、目標を決めるだけ。作ったミッションはリンクにして人に渡せます。"),
    "editor custom",
  );
  way(
    "survey",
    T("インフラ業務の力だめし"),
    T(
      "15 問に答えると、分野ごとの正解数、補うとよいところ、向いている仕事がわかり、7 日間で解くミッションまで出ます。",
    ),
    "quiz diagnosis",
  );
  for (const m of IG.missions)
    if (!m.sandbox) add(`play/${m.id}`, m.title, `${T("ミッション")} · ${track(m.track)}`, `${m.summary} ${m.track}`);
  for (const topic of IG.drillTopics())
    for (const unit of IG.drillUnits(topic)) {
      const page = IG.unitRef(topic, unit).split(":")[1].replace(/^#/, "e.");
      add(`drill/${topic}/${page}`, IG.unitName(unit), `${T("問題集")} · ${track(topic)}`, topic);
    }
  for (const c of IG.certs)
    add(`exam/${c.id}`, `${c.code} ${c.name}`.trim(), `${T("模擬試験")} · ${c.org}`, `${c.id} ${c.topic}`);
  for (const t of R.tasks)
    add(`ref/t/${encodeURIComponent(t.id)}`, t.q, t.do[0][0], `${t.do.map((d) => d[0]).join(" ")} ${t.k}`);
  for (const e of R.entries.map((x) => R.get(x.name)))
    add(`ref/c/${encodeURIComponent(e.name)}`, e.name, R.lead(e.ja), `${e.en} ${e.k}`);
  const untold = [...(IG.i18n.missing || [])];
  if (untold.length) throw new Error(`no translation (${IG.i18n.lang}): ${untold.join(" / ")}`);
  return out;
}

/** The text of find.json: one entry to a line. */
function text() {
  const all = LANGS.map((lang) => lines(load(lang)));
  const same = (texts) =>
    new Set(texts).size === 1 ? texts[0] : Object.fromEntries(LANGS.map((l, i) => [l, texts[i]]));
  const rows = all[0].map(([page], i) => {
    const said = all.map((list) => list[i]);
    if (said.some((row) => row[0] !== page)) throw new Error(`${page}: another address in another language`);
    const words = [...new Set(said.flatMap((row) => row[3].split(/\s+/)))].filter(Boolean).join(" ");
    return JSON.stringify({ t: same(said.map((r) => r[1])), p: page, n: same(said.map((r) => r[2])), k: words });
  });
  return `[\n${rows.join(",\n")}\n]\n`;
}

module.exports = { text, FILE: path.join(root, "find.json") };
if (require.main === module) {
  fs.writeFileSync(module.exports.FILE, text());
  console.log(`find.json: ${fs.statSync(module.exports.FILE).size} bytes`);
}
