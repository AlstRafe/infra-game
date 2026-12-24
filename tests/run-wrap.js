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
    "HPA_で|「CPU_使用率 50%」を|目標に|した|とき、|その|使用率の|基準は？",
    "直したら|もう一度聞いて、|消えた|ことまで|確かめる。",
    "スワップとして|初期化",
    // long katakana words only before a word they end with
    "インターネット|ゲートウェイを作る",
    "アウトバウンド|エンドポイント＋|転送ルールです。",
    // no last line of one or two characters
    "nginx_が|入っていない|台も、|止まっている|台も|あります。",
    "最後は|答えも|見られます。",
    // a long katakana word with a particle and a short word (it ran out of a small phone's screen)
    "ネットワーク|サービスと共有",
    // words of two verbs, and what follows a word and belongs to it
    "アプリが|待ち受けているか|確かめる",
    "を|指定した|レジストリ以外の|イメージを|使う Pod_を、",
    // little words (のみ), a short remark in brackets
    "未対応です|（通常の linear_LV_のみ）。",
    "リージョン|（地理的な場所）の|中に、",
  ],
  "zh-TW": [
    "多個目的地要用 SNS / EventBridge。",
    "把應用程式|與執行|環境",
    "叢集的 Ingress",
    "定義了 HEALTHCHECK_的|容器",
    // the words of a server's texts, and one character beside a space (「標|籤」「操|作」)
    "把檔案的 SELinux_標籤重新|貼成符合|位置的|標籤|（政策的預設）。",
    "這個|模擬器不支援 script|（記錄終端機操作）。",
    "是用戶端|（認證資訊等）的|設定。",
    "因此無法|使用 whois。",
  ],
  // Korean breaks at spaces; the dots of its lists are a place as well
  "ko": ["권한·|프로세스·|서비스", "종료 요청·|강제 종료를 합니다"],
};
let failed = 0;
for (const [lang, texts] of Object.entries(CASES)) {
  const ctx = vm.createContext({ document: { documentElement: { lang } } });
  ctx.globalThis = ctx;
  for (const file of [`js/phrases/${lang}.js`, "js/ui/wrap.js"].filter((f) => fs.existsSync(path.join(root, f))))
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
