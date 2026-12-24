#!/usr/bin/env node
/* Checks where lines may break in Japanese and Chinese (js/ui/wrap.js), on texts that once broke badly.
 * A | is a place between phrases; a space is one too, unless it is held (shown as _). Usage: node tests/run-wrap.js */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const CASES = {
  "ja": [
    // a number with its unit, and the space before it where a phrase ends
    "手作業で|設定してきたせいで 3_台ともばらばらです。",
    "Web_サーバー web-21〜23_は、",
    "冗長化の|ため_2_台構成で|動かす|決まりです。",
    "障害が 1_件ずつ|鳴ります。",
    // words the model cuts: 使用率, もう一度, として, 外部公開
    "HPA_で|「CPU_使用率_50%」を|目標に|した|とき、|その|使用率の|基準は？",
    "直したら|もう一度聞いて、|消えた|ことまで|確かめる。",
    "スワップとして|初期化",
    // long katakana words only before a word they end with
    "インターネット|ゲートウェイを作る",
    "アウトバウンド|エンドポイント＋|転送ルールです。",
    // no last line of one or two characters
    "nginx_が|入っていない|台も、|止まっている|台も|あります。",
    "最後は|答えも|見られます。",
  ],
  "zh-TW": [
    "多個目的地要用 SNS / EventBridge。",
    "把應用程式|與執行|環境",
    "叢集的 Ingress",
    "定義了 HEALTHCHECK_的容器",
  ],
};
let failed = 0;
for (const [lang, texts] of Object.entries(CASES)) {
  const ctx = vm.createContext({ document: { documentElement: { lang } } });
  ctx.globalThis = ctx;
  for (const file of [`js/phrases/${lang}.js`, "js/ui/wrap.js"])
    vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), ctx, { filename: file });
  for (const want of texts) {
    const got = ctx.IG.wrap
      .phrases(want.replace(/\|/g, "").replace(/_/g, " "))
      .join("|")
      .replace(/\u00a0/g, "_")
      .replace(/\u2060/g, "");
    if (got !== want) failed++;
    console.log(`${got === want ? "PASS" : "FAIL"}  ${lang.padEnd(6)} ${got}${got === want ? "" : `   (not ${want})`}`);
  }
}
process.exit(failed ? 1 : 0);
