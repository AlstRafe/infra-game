#!/usr/bin/env node
/* Checks the translations (js/i18n/<lang>/*.js, see js/core/i18n.js) for each language:
 * (1) every Japanese text the game shows has one: the page (index.html), the texts in code
 *     (IG.t('…') / T('…')) and the data (missions, drills, the command reference); the screen's own
 *     texts have theirs in the ui or sim pack, not borrowed from a data pack where the same word may
 *     mean something else (評価 is "evaluate" in the command reference, not a heading's "Scoring"),
 * (2) a translation keeps the {placeholders} of its Japanese and has no kana left in it,
 * (3) every mission's reference solution still completes (nothing depends on the wording),
 * (4) portal.json (the Home Page card) has the text in the language, starting with the mission's title,
 * (5) one word for one term: a text with a glossary term (GLOSSARY below) uses that term's word,
 * (6) the terminal shows no Japanese: help, usage, errors, the reference's examples, mission files,
 * (7) app/<lang>.json (CoreLab as an app on a home screen) says in the language what app/ja.json says.
 * The rendered screens are checked in a browser by tests/run-ui.js.
 * Usage: node tests/run-i18n.js [lang] [-v]  */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const all = [...html.matchAll(/<script src="\.\/(js\/[^"]+)"/g)].map((m) => m[1]);
const scripts = all.filter((s) => !s.startsWith("js/ui/"));
const JP = /[぀-ヿ㐀-鿿！-～]/;
const KANA = /[ぁ-ゖァ-ヺ]/;
// Every kanji Big5 (Traditional Chinese) has: a zh-TW text with any other one has Simplified or Japanese forms in it.
const BIG5 = (() => {
  const bytes = [];
  for (let lead = 0x81; lead <= 0xfe; lead++)
    for (const [from, to] of [
      [0x40, 0x7e],
      [0xa1, 0xfe],
    ])
      for (let t = from; t <= to; t++) bytes.push(lead, t);
  return new Set(new TextDecoder("big5").decode(new Uint8Array(bytes)));
})();

const args = process.argv.slice(2);
const verbose = args.includes("-v");
const only = args.find((a) => !a.startsWith("-"));
let failed = 0;
function check(name, problems, detail) {
  const ok = !problems.length;
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(16)} ${detail}`);
  if (!ok || verbose) for (const p of problems.slice(0, verbose ? 1e9 : 15)) console.log("      " + p);
  if (!ok && !verbose && problems.length > 15) console.log(`      … ${problems.length - 15} more (-v)`);
}
const short = (s) => JSON.stringify(s.length > 70 ? s.slice(0, 70) + "…" : s);

// The game in one language: its packs loaded right after i18n.js, as the browser does
function load(lang) {
  const ctx = vm.createContext({ console, Buffer, Date, Math, JSON, TextEncoder, setTimeout, clearTimeout });
  ctx.globalThis = ctx;
  for (const s of scripts) {
    vm.runInContext(fs.readFileSync(path.join(root, s), "utf8"), ctx, { filename: s });
    if (s !== "js/core/i18n.js") continue;
    ctx.IG.i18n.use(lang);
    ctx.IG.i18n.missing = new Set();
    for (const p of ctx.IG.i18n.PACKS) {
      const file = `js/i18n/${lang}/${p}.js`;
      vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), ctx, { filename: file });
    }
  }
  // the texts of kubectl explain and --help, which the browser fetches
  for (const n of ["kube", "oc"])
    ctx.IG.kubeDocs.use(n, JSON.parse(fs.readFileSync(path.join(root, `${n}.json`), "utf8")));
  return ctx.IG;
}
// What a pack file adds: {ja: translation}
function pack(lang, p) {
  const map = {};
  vm.runInNewContext(fs.readFileSync(path.join(root, `js/i18n/${lang}/${p}.js`), "utf8"), {
    IG: { i18n: { add: (m) => Object.assign(map, m) } },
  });
  return map;
}

// The texts written in Japanese outside the data: index.html as IG.i18n.page() reads it, and the
// string literals given to IG.t / T in the scripts (a literal with ${…} in it is not a text)
const entity = (s) =>
  s.replace(
    /&(amp|lt|gt|quot|#39|nbsp);/g,
    (m, n) => ({ "amp": "&", "lt": "<", "gt": ">", "quot": '"', "#39": "'", "nbsp": " " })[n],
  );
// what stands in a draft is a mission's and the scripts' own text (tools/desk.js writes it there): checked with those
const draft = (s) => {
  for (let m; (m = /<(\w+)\b[^>]*\bclass="(?:[^"]* )?draft"[^>]*>/.exec(s));) {
    let depth = 1;
    let end = m.index + m[0].length;
    for (const t of s.slice(end).matchAll(new RegExp(`<(/?)${m[1]}\\b[^>]*>`, "g"))) {
      depth += t[1] ? -1 : 1;
      if (depth) continue;
      end += t.index + t[0].length;
      break;
    }
    s = s.slice(0, m.index) + s.slice(end);
  }
  return s;
};
const pageTexts = (() => {
  const out = new Set();
  let body = draft(html.slice(html.indexOf("<body")));
  body = body.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, "");
  // the marks where a line may break or not, as IG.i18n.unmark() takes them out
  body = body.replace(/<span class="nb">([^<]*)<\/span>/g, "$1").replace(/<wbr>|&#8288;/g, "");
  body = body.replace(/<(\w+)\b[^>]*\sdata-i18n\b[^>]*>([\s\S]*?)<\/\1>/g, (m, tag, inner) => {
    out.add(inner.trim());
    return "";
  });
  for (const [, , v] of body.matchAll(/\s(title|aria-label|placeholder)="([^"]*)"/g))
    if (JP.test(v)) out.add(entity(v));
  for (const t of body.replace(/<[^>]*>/g, "\n").split("\n")) if (JP.test(t)) out.add(entity(t.trim()));
  // the head's description and link-preview texts (IG.i18n.page() translates them too)
  for (const [, v] of html.matchAll(/<meta (?:name="description"|property="og:[\w:]+") content="([^"]*)"/g))
    if (JP.test(v)) out.add(entity(v));
  return [...out];
})();
// (the texts of the screen itself: in js/ui and js/core, besides index.html)
const screenCode = new Set();
const codeTexts = (() => {
  const out = new Set();
  const call = /(?:\bIG\.t|(?<![\w.$])T)\(\s*('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`)/g;
  for (const s of all.filter((f) => !f.startsWith("js/i18n/"))) {
    for (const [, lit] of fs.readFileSync(path.join(root, s), "utf8").matchAll(call)) {
      if (lit.startsWith("`") && lit.includes("${")) continue;
      const text = vm.runInNewContext(lit);
      if (!JP.test(text)) continue;
      out.add(text);
      if (/^js\/(ui|core)\//.test(s)) screenCode.add(text);
    }
  }
  return [...out];
})();
const card = JSON.parse(fs.readFileSync(path.join(root, "portal.json"), "utf8"));
const app = (lang) => JSON.parse(fs.readFileSync(path.join(root, "app", `${lang}.json`), "utf8"));

// One word for each term in every pack, so the same thing is not called two names (ポリシー was 原則 in
// one place and 政策 in another). [Japanese (regex), ko, en-GB, zh-TW]; null = no fixed word in that
// language. A translation may also keep the Japanese term's own spelling (an English product name).
const GLOSSARY = [
  ["(?<!アド|パー)ミッション", "미션", "mission", "任務"],
  ["(?<!画面を|Ctrl\\+L )クリア", "클리어", "clear", "完成"],
  ["ドリル", "드릴", "drill", "練習"],
  ["模擬試験", "모의시험", "mock exam", "模擬考"],
  ["トラック", "트랙", "track", "路線"],
  ["ヒント", "힌트", "hint", "提示"],
  ["踏み台", "배스천", "bastion", "跳板"],
  ["コマンド辞典", "명령어 사전", "command reference", "指令辭典"],
  ["ポリシー", "정책", "polic", "政策"],
  ["ラベル", "레이블", "label", "標籤"],
  ["ノード", "노드", "node", "節點"],
  ["クラスタ", "클러스터", null, "叢集"],
  ["コンテナ", "컨테이너", "container", "容器"],
  ["イメージ", "이미지", "image", "映像"],
  ["レジストリ", "레지스트리", "registr", "映像倉庫"],
  ["リポジトリ", "리포지토리", "repositor", "儲存庫"],
  ["脆弱性", "취약점", null, "弱點"],
  ["名前空間|ネームスペース", "네임스페이스", "namespace", "命名空間"],
  ["ディレクトリ", "디렉터리", "director", "目錄"],
  ["(?<!ブート)プロセス", "프로세스", null, "程序"],
  ["ファイアウォール", "방화벽", "firewall", "防火牆"],
  ["セキュリティグループ", "보안 그룹", "security group", "安全群組"],
  ["バケット", "버킷", "bucket", "儲存貯體"],
  ["証明書", "인증서", "certificate", "憑證"],
  ["プロジェクト", "프로젝트", "project", "專案"],
  ["スナップショット", "스냅숏", "snapshot", "快照"],
  ["環境変数", "환경 변수", null, "環境變數"],
  ["パッケージ", "패키지", null, "套件"],
  ["ボリューム", "볼륨", "volume", "磁碟區"],
  ["マニフェスト", "매니페스트", "manifest", "資訊清單"],
  ["ロールバック", "롤백", "roll", "回滾"],
  ["ロールアウト", "롤아웃", null, "滾動更新"],
  ["デーモン", "데몬", "daemon", "常駐程式"],
  ["スクリプト", "스크립트", "script", "指令碼"],
  ["(?<![スンレサ])ポート", "포트", "port", "連接埠"],
  ["パスワード", "비밀번호", "password", "密碼"],
  ["(?<!検索)拡張(?!子|属性|パーティション|統計)", null, null, "擴充"],
  ["(?<!リード|待機)レプリカ", "레플리카", null, "副本"],
  ["(?<!プ|カタ|ブ)ログ(?!イン|アウト)", "로그", null, "日誌"],
];

const langs = only ? [only] : ["ko", "en-GB", "zh-TW"];
for (const lang of langs) {
  console.log(`\n${lang}`);
  const IG = load(lang);
  const T = IG.i18n;
  const dataMissing = [...T.missing];

  // 1. coverage
  check(
    "page",
    pageTexts.filter((t) => !T.has(t)).map((t) => `no translation: ${short(t)}`),
    `${pageTexts.length} texts in index.html`,
  );
  check(
    "code",
    codeTexts.filter((t) => !T.has(t)).map((t) => `no translation: ${short(t)}`),
    `${codeTexts.length} texts in the scripts`,
  );
  check(
    "data",
    dataMissing.map((t) => `no translation: ${short(t)}`),
    `missions, drills and the command reference as loaded`,
  );
  const own = { ...pack(lang, "ui"), ...pack(lang, "sim") };
  check(
    "own words",
    [...new Set([...pageTexts, ...screenCode])]
      .filter((t) => T.has(t) && !Object.hasOwn(own, t))
      .map((t) => `only in a data pack: ${short(t)}`),
    `the screen's texts in the ui / sim packs`,
  );

  // 2. the translations themselves
  const problems = [];
  let count = 0;
  for (const p of T.PACKS) {
    for (const [ja, tr] of Object.entries(pack(lang, p))) {
      count++;
      const holes = (s) => (s.match(/\{\w+\}/g) || []).sort().join(" ");
      if (holes(ja) !== holes(tr))
        problems.push(`${p}: placeholders ${holes(ja) || "-"} became ${holes(tr) || "-"} in ${short(tr)}`);
      if (KANA.test(tr)) problems.push(`${p}: kana left in ${short(tr)}`);
      if (tr.includes("・")) problems.push(`${p}: Japanese middle dot ・ in ${short(tr)}`);
      const notBig5 = lang === "zh-TW" ? [...tr].filter((c) => /[㐀-䶿一-鿿]/.test(c) && !BIG5.has(c)) : [];
      if (notBig5.length) problems.push(`${p}: not Traditional Chinese (${notBig5.join("")}) in ${short(tr)}`);
      if (lang === "ko" && /[「」]/.test(tr)) problems.push(`${p}: Japanese quotes 「」 in ${short(tr)} (use ' ')`);
      if (!tr.trim()) problems.push(`${p}: empty translation of ${short(ja)}`);
    }
  }
  check("translations", problems, `${count} texts in ${T.PACKS.length} packs`);

  // 3. the missions as played in this language (the texts may change in play: count those too)
  T.missing = new Set();
  const unsolved = [];
  for (const m of IG.missions) {
    IG.clock.offset = 0;
    const s = new IG.Session(m);
    s.evaluate();
    const early = s.done.some(Boolean);
    for (const step of m.solution || []) {
      IG.clock.offset += 15000;
      s.run(typeof step === "function" ? step(s.world) : step);
    }
    if (!m.sandbox && (!s.completed || early))
      unsolved.push(
        `${m.id} ${m.title}${early ? " (done at start)" : ""}${s.completed ? "" : ` (incomplete: ${s.done.map((d, i) => (d ? "" : i + 1)).filter(Boolean)})`}`,
      );
  }
  check("missions", unsolved, `${IG.missions.length} reference solutions`);
  check(
    "play",
    [...T.missing].map((t) => `no translation: ${short(t)}`),
    "texts shown while playing them",
  );

  // 6. what the terminal prints in this language: every command's help and usage, the runnable
  // examples of the command reference and each mission's files and reference solution; no Japanese
  // may be left (kana in any language, kanji too in ko and en-GB)
  const leftJa = lang === "zh-TW" ? KANA : /[ぁ-ゖァ-ヺ㐀-䶿一-鿿]/;
  const shown = new Map();
  const seen = (text, where) => {
    for (const l of String(text || "").split("\n"))
      if (leftJa.test(l.replace(/日本語|中文/g, "")) && !shown.has(l.trim())) shown.set(l.trim(), where);
  };
  const lab = IG.missions.find((m) => m.sandbox);
  const lines = [];
  for (const n of new Set(Object.keys(IG.commands).concat(Object.keys(IG.Shell.BUILTINS))))
    if (
      !/^(exit|logout|exec|reboot|shutdown|poweroff|halt|yes|top|htop|watch|vi|vim|view|nano|less|more|ssh|sftp|telnet|tmux|screen)$/.test(
        n,
      )
    )
      lines.push(n, `${n} --help`, `${n} --nope`, `${n} /nope`);
  for (const e of IG.cmdref.entries) for (const [c, , real] of e.ex) if (!real && !e.nosim) lines.push(c);
  for (const c of new Set(lines)) {
    if (
      /<[^>]+>|\s-f\s*$|--follow|\s-w\b|\b(watch|top|vi|vim|nano|less|more|ssh|tmux|screen|reboot|shutdown|exit|exec)\b/.test(
        c,
      )
    )
      continue;
    IG.clock.offset = 0;
    seen(new IG.Session(lab).run(c).res.out, `$ ${c}`);
  }
  for (const m of IG.missions) {
    IG.clock.offset = 0;
    const s = new IG.Session(m);
    for (const [name, h] of Object.entries(s.world.hosts))
      for (const f of h.vfs.walk("/")) {
        const text = h.vfs.read(f);
        if (typeof text === "string") seen(text, `${m.id} ${name}:${f}`);
      }
    for (const step of m.solution || []) {
      IG.clock.offset += 15000;
      const c = typeof step === "function" ? step(s.world) : step;
      seen(s.run(c).res.out, `${m.id} $ ${c}`);
    }
  }
  check(
    "terminal",
    [...shown].map(([l, where]) => `${short(l)} (${where})`),
    "command output, help and mission files in the language",
  );

  // 5. the glossary
  const words = [];
  const li = ["ko", "en-GB", "zh-TW"].indexOf(lang) + 1;
  for (const g of GLOSSARY) {
    if (!g[li]) continue;
    const ja = new RegExp(g[0]);
    const want = new RegExp(g[li], "i");
    for (const p of T.PACKS)
      for (const [src, tr] of Object.entries(pack(lang, p)))
        if (ja.test(src) && !want.test(tr) && !ja.test(tr))
          words.push(`${p}: ${short(src)} needs "${g[li]}" in ${short(tr)}`);
  }
  check("terms", words, `${GLOSSARY.length} terms with one word each`);

  // 4. the Home Page card
  const say = (v) => (typeof v === "string" ? v : v && v[lang]);
  const cardProblems = [];
  if (!say(card.title)) cardProblems.push("no title");
  for (const [text, href] of card.items) {
    const m = IG.mission((href.match(/^\/#\/play\/([\w-]+)$/) || [])[1]);
    if (!say(text)) cardProblems.push(`no text for ${href}`);
    else if (!m || !say(text).startsWith(m.title))
      cardProblems.push(`${short(say(text))} does not start with the title ${m ? short(m.title) : "(no mission)"}`);
  }
  check("portal.json", cardProblems, `${card.items.length} missions on the Home Page card`);

  // app/<lang>.json: the home screen's app says the same in each language, in the words of the pack
  const said = app(lang);
  const wanted = app("ja");
  wanted.lang = lang;
  for (const one of [wanted, ...wanted.shortcuts])
    for (const key of ["name", "description"]) if (JP.test(one[key] || "")) one[key] = IG.t(one[key]);
  const appProblems =
    JSON.stringify(said) === JSON.stringify(wanted) ? [] : [`app/${lang}.json is not ${JSON.stringify(wanted)}`];
  check("app", appProblems, `${said.shortcuts.length} places in the menu of the home screen's icon`);
}
{
  // Its pictures are there, as large as it says (the size stands in a PNG's first bytes)
  const problems = [];
  for (const { src, sizes } of app("ja").icons) {
    const head = fs.readFileSync(path.join(root, "app", src)).subarray(16, 24);
    const size = `${head.readUInt32BE(0)}x${head.readUInt32BE(4)}`;
    if (size !== sizes) problems.push(`app/${src} is ${size}, not ${sizes}`);
  }
  check("app icons", problems, "as large as they say");
}
console.log(failed ? `\n${failed} check(s) failed` : "\nAll languages complete.");
process.exit(failed ? 1 : 0);
