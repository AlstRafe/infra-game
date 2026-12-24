/* Line breaks that read naturally on any device and in any browser (2026-11-20: 「端末によって改行位置が不自然」).
 *
 * Browsers break Japanese and Chinese between any two characters, so a line can end inside a word (「練 / 習」).
 * `word-break: auto-phrase` fixes that in Chrome only. Instead, as in the Home Page site list (homepage/phrases),
 * the text is cut into phrases (文節) with BudouX's trained model for the page's language (js/phrases/, loaded by
 * js/core/i18n.js) and a <wbr> is put between them; css/app.css sets `word-break: keep-all` (break only there, at
 * spaces and at punctuation) and `overflow-wrap: anywhere` (a phrase too long for the line still breaks).
 * The rules are NewsBridge's (newsreader/phrases of the news-site repository; tests/phrases.json holds its answers):
 *  - Chinese: only the model's surer places count, and a lone character joins a neighbour (「每|小|時」).
 *  - Japanese: never between two kanji (「架|空」), inside a katakana word or before small kana and marks.
 *  - Words the models cut in two (WORDS) and a number with its unit (NUMBER: 「3 台」「66 個」) stay whole; a line may
 *    break at the space before a number where a phrase ends (「せいで / 3 台とも」).
 *  - A phrase longer than LONG is cut again at the model's next best places: a narrow column otherwise breaks it
 *    anywhere (「ば / らばら」).
 *  - A short Latin name stays on one line (「Riot ID」), and so does a Latin word or a number with the word after it
 *    (「nginx を」「約 1 分」), and a closing bracket with the particle after it (「（Pod）を」, Korean too).
 *  - A sentence's last phrase of one or two characters goes with the one before it (no 「…ファイ / ル。」 line).
 *  - In every language, an option, a host's name or an exam's code never breaks after its hyphen (「-」/「h」,
 *    「web-」/「21」, 「SAA-」/「C03」): it goes in a <span class="nb">, in code too (what is copied stays the same).
 * Run on the whole page once its text is translated (app.js), then on whatever the game renders later. Commands to
 * click, the terminal and fields are never touched (their text is copied and typed). */
(function (IG) {
  "use strict";
  const WJ = "\u2060";
  const NBSP = "\u00a0";
  const SKIP = "script,style,pre,kbd,samp,textarea,input,select,option,svg,.term-out,.term-demo,.sr-only,.nb";
  const AS_WRITTEN = "code,[data-cmd]"; // no phrases, no held spaces
  // -h, --max-depth=1, web-21, SAA-C03, CVE-2024-3094
  const ONE_WORD =
    /(?<![\w-])(?:--?[A-Za-z][\w-]{0,24}(?:=[\w./:-]{1,12})?|[A-Za-z][A-Za-z0-9]{1,11}(?:-[A-Z]?\d{1,5}){1,2})(?![\w-])/g;
  //: How sure the model must be of a place between phrases (BudouX: above 0). The Chinese model's places below about
  //: 1500 are often inside a word (瀏覽|82器, 隨|88時, 更|403新, 練|1333習題), its sure ones well above it.
  const THRESHOLD = { "ja": 0, "zh-TW": 1500 };
  // Text no longer than this is never split (a word or a short label)
  const SHORT = 4;
  // A phrase longer than this is cut again. How sure the Chinese model must be of such a place; the last resort of a
  // phrase longer than LAST_RESORT is any
  const LONG = 7;
  const LESS_SURE = 600;
  const LAST_RESORT = 11;
  const CJK = "ぁ-ヿ㐀-䶿一-鿿";
  const ASIAN = new RegExp(`[${CJK}가-힣]`);
  const KANA = /[ぁ-ヿㇰ-ㇿｦ-ﾟ]/;
  const HIRAGANA = /[ぁ-ゟ]/;
  const KANJI = /[㐀-䶿一-鿿々〆]/;
  // Latin words one after another with a space between them; two of them no longer than NAME are a name
  const LATIN_WORDS = /[A-Za-z0-9][\w.+#-]*(?: [A-Za-z0-9][\w.+#-]*)+/g;
  const NAME = 12;
  // Spaces that are no place to break: after a Latin word or a number before Japanese or Chinese ("nginx を",
  // "60 試験"), and between such text and a number after it ("約 1 分")
  const HELD_SPACE = new RegExp(`(?<=[A-Za-z0-9.)\\]]) (?=[${CJK}])|(?<=[${CJK}]) (?=[0-9])`, "g");
  // A closing bracket with a particle after it (hiragana, Hangul): a word joiner keeps them together
  const AFTER_BRACKET = /(?<=[)\]）」』】])(?=[ぁ-ゟ가-힣])/g;
  // 「web-21〜23」: a browser may break after the dash, and before it (CSS allows that in Japanese and Chinese)
  const RANGE = /(?<=[〜～])(?=[0-9])|(?<=[0-9A-Za-z])(?=[〜～])/g;
  // Punctuation at the end of a chunk, not counted as its characters
  const CLAUSE_ENDS = "，。、；：！？）」』";
  const TRAILING = /[，。、；：！？）」』\s\u2060]+$/;
  const AROUND = /^[，。、；：！？）」』\s\u2060（「『(]+|[，。、；：！？）」』\s\u2060（「『(]+$/g;
  // Chinese characters that go with the words after them when the model leaves one alone (each, every, this, and...)
  const LEADS = new Set("各每這那第與和及並把被從在對很再又不沒只也就都哪該某最更多幾兩未還已並可");
  // What a <wbr> never follows, never precedes; what never starts or ends a line in Japanese
  const OPENING = new Set("（「『【〈《［([{");
  const CLOSING = new Set("、。，．；：！？）」』】〉》］)]}・…ーゃゅょっぁぃぅぇぉャュョッァィゥェォ々");
  const NEVER_FIRST = new Set(
    "ァィゥェォッャュョヮヵヶぁぃぅぇぉっゃゅょゎーゝゞヽヾ々」』】）〕］〉》、。，．・：；！？…‥%％)]}!?,.:;",
  );
  const NEVER_LAST = new Set("っッ「『【（〔［〈《([{");
  const any = (...parts) => new RegExp(parts.join("|"), "g");
  // Words the models cut in two, seen in the sites' own texts (checked against a dictionary): kept whole
  const WORDS = {
    "ja": any(
      "として|もう一度|まるごと|いくつ|ひとつ|ときどき|もしか|そろう|そろえ|まとま|まとめ|はみ出|がち",
      "による|によって|により|に対する|に対して|について|につき|に従って|という|といった|お気に入り",
      "見えにく|にくかった|にくく|取っておき|見た目|見分け|見落と|手がかり|その他|その後|そのまま|活性化",
      "増やし|満たせ|バージョン|バックグラウンド|バックアップ|バックオフ|イメージ|レプリカ|ラウンド",
      "ペレット|スケジュール|[分支助]\\w?[ちえけ]合[いう]|[初始]め|代表大会|常務委員|情報通信部|科学技術",
      "公共機関|中央銀行|共同声明|最高裁判所|ショート動画",
      "[一-鿿][いきぎしちみりえけせてべめれ](?:替|比|合|違|打|書|当|出|込|組|直|取|立|分|付|上|下|落|抜|換|戻|入|置)[ぁ-ん]?",
    ),
    "zh-TW": any(
      "重新啟動|重新安裝|重新整理|健康檢查|生命週期|法定人數|基礎架構|專有名詞|強制執行|事件驅動|應用程式",
      "作業系統|即時比分|再試一次|由小到大|由大到小|符合條件|地理位置|保持一致|僅供參考|基本操作|內部結構",
      "客戶資料|使用者|擁有者|其他人|所有人|代理人|機器人|自衛隊|目的地|路由器|路由表|程式碼|指令碼",
      "資料夾|伺服器|排行榜|最高分|右上角|左上角|有沒有|為什麼|全部都是|記憶體|主控台|頭條新聞|彈道飛彈",
      "找不到|看不到|看不見|查不到|的話(?!題)|目前為止|從今天起|另一邊|下一場|下一步|第一篇|第一步|第一次",
      "繼續執行|風險管理|派上用場|因人而異|各不相同|登入後|對外|之前|以內|以外|實際上|原則上|網路上|查看",
      "日誌|等待|等級|等同|等到|常駐|牌位|對應|對手|答對|映像|域名|用戶|權限|權杖|即可|別名|名稱|額外",
      "允許|定義|區分|區塊|版本|磁碟|存放|儲存|放在|好友|隊友|元件|變更|讀取|閱讀|了解|別的|部位|帳號",
      "稽核|輸入|命中|到處|讓給|後移|性比|技能|物種|上限|過年|到達|而是|或是|文中|本身|致電|關聯|運作",
      "更新|還原|還有|才能|不是|已過期|竄改|這種|那種|某種|各種",
    ),
  };
  // A number with its counter or unit, and the word that belongs to it (6か月, 3 台, 2月15日, 第28回, 3時間後); Chinese
  // numerals with their measure word (同一個, 一張)
  const DIGITS = "[0-9０-９][0-9０-９.,．，]*";
  const NUMBER = any(
    `第?(?:${DIGITS}[兆億万萬年月])*${DIGITS}[ \u00a0]?[十百千万億兆萬]*[ \u00a0]?(?:` +
      [
        "[かカヶヵケ箇個][月国所年]?|ウォン|ドル|ユーロ|円|元|パーセント|ポイント|キロ|メートル|トン|ミリ",
        "セント|ページ|サイト|ミッション|バイト|[年月週日時分秒]間?|小時|分鐘|名|人|件|回|次|本|台|臺|社",
        "家|歳|歲|位|度|点|點|章|問|題|枚|頭|匹|隻|機|艘|段階|戸|戶|棟|校|票|句|文|行|語|種類|種|類|段",
        "[号號][機机]?|番|割|倍|つ|處|座|架|輛|両|塊|項|篇|則|部|條|步|歩|级|級|代",
      ].join("|") +
      ")?(?:間|目|後|前|内|內|末|初め|度|上旬|中旬|下旬|以上|以下|以内|以內|未満|未滿|ぶり|ごと|分|來|来)?",
    "[一二三四五六七八九十兩幾數每][十百千]?[個件張次位名天年場局回條種項頁行句字隊輪顆把套處倍成]",
  );
  // A katakana word up to this long is never cut (「サ|ーバー」); a longer one only before a word it ends with
  // (「アウトバウンド|エンドポイント」)
  const KATAKANA_WORD = 11;
  const KATAKANA = /[ァ-ヺー]+/g;
  const KATA = /[ァ-ヺー]/;
  const KATAKANA_ENDS =
    /アーキテクト|アクセス|アプリ|インターフェース|エンジニアリング|エンドポイント|キー|クライアント|グループ|ゲートウェイ|コントローラ|サービス|システム|スケジューリング|セキュリティ|セグメンテーション|センター|ソフトウェア|ゾーン|ネットワーク|ノード|パイプライン|ビルド|ファイルシステム|プラットフォーム|フレームワーク|ブロック|プロジェクト|プロセス|プロファイル|ポリシー|ライブラリ|ルーティング/y;
  // Chinese particles, which belong to the word before them (「叢集的」「定義了」)
  const PARTICLES = /的(?!確)|了(?!解|不起)|[嗎呢吧們]/g;
  const LONG_NAME = /[㐀-䶿一-鿿々]{7,}/g;
  // Little words that are never cut in two (「：な|ぜ」)
  const LITTLE_WORDS =
    /など|まで|から|より|ます|です|した|して|ない|こと|もの|ため|ここ|それ|その|この|なぜ|どこ|どう|どの|だれ|まだ|もう/g;

  let model = null;
  /** The phrase model for text: the page's (Japanese or Chinese), when the text is in kana or kanji. */
  function modelFor(text) {
    const lang = document.documentElement.lang;
    if (!IG.phraseModel || !(lang in THRESHOLD)) return null;
    if (!KANA.test(text) && !KANJI.test(text)) return null;
    if (!model) {
      model = IG.phraseModel;
      let sum = 0;
      for (const group of Object.values(model)) for (const v of Object.values(group)) sum += v;
      model._base = -sum * 0.5;
      model._lang = lang;
    }
    return model;
  }

  /** BudouX's Parser.parse without its last step: for each place how sure the model is of a break there (ordered). */
  function places(s, m) {
    const get = (group, key) => (m[group] && m[group][key]) || 0;
    const out = new Map();
    for (let i = 1; i < s.length; i++) {
      let score = m._base;
      if (i > 2) score += get("UW1", s[i - 3]);
      if (i > 1) score += get("UW2", s[i - 2]);
      score += get("UW3", s[i - 1]);
      score += get("UW4", s[i]);
      if (i + 1 < s.length) score += get("UW5", s[i + 1]);
      if (i + 2 < s.length) score += get("UW6", s[i + 2]);
      if (i > 1) score += get("BW1", s.slice(i - 2, i));
      score += get("BW2", s.slice(i - 1, i + 1));
      if (i + 1 < s.length) score += get("BW3", s.slice(i, i + 2));
      if (i > 2) score += get("TW1", s.slice(i - 3, i));
      if (i > 1) score += get("TW2", s.slice(i - 2, i + 1));
      if (i + 1 < s.length) score += get("TW3", s.slice(i - 1, i + 2));
      if (i + 2 < s.length) score += get("TW4", s.slice(i, i + 3));
      out.set(i, score);
    }
    return out;
  }

  const latin = (c) => /[A-Za-z0-9#\-_./:']/.test(c);
  const held = (c) => /\s/.test(c) || c === WJ;
  const kanji = (c) => KANJI.test(c);
  const digit = (c) => /[0-9０-９]/.test(c);
  /** Does a katakana run go on at i with a word it ends with (「オープンソース|ライブラリ」)? */
  const endsHere = (s, i) => {
    KATAKANA_ENDS.lastIndex = i;
    return KATAKANA_ENDS.test(s);
  };
  /** The places inside the matches of a pattern. */
  function inside(pattern, s, into) {
    for (const m of s.matchAll(pattern)) for (let i = m.index + 1; i < m.index + m[0].length; i++) into.add(i);
  }

  /** The places in Japanese text where a line never breaks: inside a katakana word, before a mark or small kana that
   *  never starts a line, after a small っ or an opening mark, between a number and its unit. */
  function neverCut(s) {
    const out = new Set();
    for (const m of s.matchAll(KATAKANA)) {
      const from = m.index,
        to = from + m[0].length;
      for (let i = from + 1; i < to; i++) if (m[0].length <= KATAKANA_WORD || !endsHere(s, i)) out.add(i);
    }
    for (const m of s.matchAll(LITTLE_WORDS)) out.add(m.index + 1);
    for (let i = 1; i < s.length; i++) {
      const b = s[i - 1],
        c = s[i];
      const month = "かカヵケヶ".includes(b) && "月所国年".includes(c) && i > 1 && digit(s[i - 2]);
      const range = "〜～".includes(b) && digit(c); // web-21〜23
      if (NEVER_FIRST.has(c) || NEVER_LAST.has(b) || (digit(b) && !/\s/.test(c)) || month || range) out.add(i);
    }
    return out;
  }

  /** No break inside a run of Latin letters ("InfoQ"), next to a space (a break is there already, or none may be) or a
   *  joiner, after an opening bracket, before a closing one, nor in Japanese between two kanji. */
  function mayBreak(s, i, lang) {
    const b = s[i - 1],
      c = s[i];
    if ((latin(b) && latin(c)) || held(b) || held(c) || OPENING.has(b) || CLOSING.has(c)) return false;
    return !(lang === "ja" && kanji(b) && kanji(c));
  }

  /** An ending or a particle, which belongs to the word before it (「2027年末|までに」), as a kanji does to a Latin
   *  word (「AI供應|鏈」). */
  const ending = (s, i) =>
    HIRAGANA.test(s[i]) || (kanji(s[i - 1]) && [...s.slice(Math.max(0, i - 3), i - 1)].some(latin));
  /** How much better (or worse) a place is than the model says. */
  function liking(s, i) {
    const b = s[i - 1];
    if (b === "…" || (KATA.test(b) && endsHere(s, i))) return 1500;
    if ("・／".includes(b)) return 600;
    return ending(s, i) ? -2000 : 0;
  }

  /** More places inside the phrases longer than LONG: the model's next best one, preferably near the middle, until each
   *  piece is short enough or none is left. rest: worse places, for a phrase longer than LAST_RESORT with no other. */
  function splitLong(s, edges, scores, rest) {
    const out = [];
    const todo = edges.slice(1).map((b, k) => [edges[k], b]);
    while (todo.length) {
      const [a, b] = todo.pop();
      const size = s.slice(a, b).replace(AROUND, "").length;
      if (size <= LONG) continue;
      const near = (i, score) => score - 40 * Math.abs(i - (a + b) / 2);
      let best = -Infinity,
        cut = 0;
      const take = (i, value) => {
        if (value >= best) ((best = value), (cut = i));
      };
      for (const [i, score] of scores)
        if (a + 2 <= i && i <= b - 2 && (size > LAST_RESORT || !ending(s, i))) take(i, near(i, score) + liking(s, i));
      if (!cut && size > LAST_RESORT)
        for (const [i, score] of rest) if (a + 3 <= i && i <= b - 3) take(i, near(i, score));
      if (!cut) continue;
      out.push(cut);
      todo.push([a, cut], [cut, b]);
    }
    return out;
  }

  /** Chinese: a break after a character that leads the words after it (LEADS) moves before it, when the model has
   *  nothing against it (「地圖與|特務」 → 「地圖|與特務」). */
  function beforeLeads(s, cut, scores) {
    for (const i of [...cut.keys()].sort((x, y) => x - y))
      if (LEADS.has(s[i - 1]) && !cut.has(i - 1) && scores.get(i - 1) > 0) {
        cut.delete(i);
        cut.set(i - 1, scores.get(i - 1));
      }
  }

  /** Chinese: no chunk of one character. It joins the one before it, or the one after it at the start, after
   *  punctuation, when it leads the words after it (LEADS) or is the same character again (「看看」). */
  function joinSingles(s, cut) {
    for (;;) {
      const edges = [0, ...[...cut.keys()].sort((x, y) => x - y), s.length];
      let changed = false;
      for (let k = edges.length - 2; k >= 0; k--) {
        const a = edges[k];
        const b = edges[k + 1];
        const chunk = s
          .slice(a, b)
          .trim()
          .replace(/[，。、；：！？）」』]+$/, "");
        if (chunk.length > 1 || (!cut.has(a) && !cut.has(b))) continue;
        const forward =
          !cut.has(a) || LEADS.has(chunk) || CLAUSE_ENDS.includes(s[a - 1]) || /\s/.test(s[a - 1]) || s[a] === s[b];
        cut.delete(forward && cut.has(b) ? b : a);
        changed = true;
        break;
      }
      if (!changed) return;
    }
  }

  /** The phrases of s (one when it cannot or need not be cut). */
  function phrases(s) {
    const m = s.length > SHORT && modelFor(s);
    if (!m) return [s];
    const lang = m._lang,
      sure = THRESHOLD[lang];
    const found = places(s, m);
    const whole = lang === "ja" ? neverCut(s) : new Set();
    if (lang === "zh-TW") for (const m of s.matchAll(PARTICLES)) whole.add(m.index);
    inside(NUMBER, s, whole);
    inside(WORDS[lang], s, whole);
    const only = (map, keep) => new Map([...map].filter(([i, score]) => keep(i, score)));
    let scores = only(found, (i) => !whole.has(i) && mayBreak(s, i, lang));
    const cut = only(scores, (i, score) => score > sure);
    // after a number with its unit, before the kanji that follow it (「2500億ドル分|調達する」)
    for (const n of s.matchAll(NUMBER)) {
      const i = n.index + n[0].length;
      if (i < s.length && !digit(s[i - 1]) && !whole.has(i) && kanji(s[i])) scores.set(i, found.get(i));
    }
    if (lang === "zh-TW") {
      beforeLeads(s, cut, scores);
      joinSingles(s, cut);
    }
    // a phrase ends at the space before a number (「せいで 3 台とも」): that space may break again
    const open = new Set();
    for (const [i, score] of found) if (score > sure && s[i] === NBSP && digit(s[i + 1] || "")) open.add(i);
    let rest;
    if (lang === "ja") {
      // a long name in kanji alone, only there (「中国全国人民代表大会|常務委員会」), never 「使用|率」
      const names = new Set();
      inside(LONG_NAME, s, names);
      rest = only(found, (i) => !whole.has(i) && names.has(i));
    } else [rest, scores] = [scores, only(scores, (i, score) => score > LESS_SURE)];
    const edges = new Set([0, s.length, ...cut.keys(), ...open]);
    for (let i = 0; i < s.length; i++) if (s[i] === " " || s[i] === "　") edges.add(i);
    const sorted = [...edges].sort((x, y) => x - y);
    const breaks = [...new Set([...cut.keys(), ...splitLong(s, sorted, scores, rest)])].sort((x, y) => x - y);
    // a sentence does not end on a line of one or two characters
    const last = breaks[breaks.length - 1];
    if (last && s.length >= 12 && [...s.slice(last).replace(TRAILING, "")].length <= 2) breaks.pop();
    const out = [];
    const t = open.size ? [...s].map((c, i) => (open.has(i) ? " " : c)).join("") : s;
    [0, ...breaks].forEach((from, k) => out.push(t.slice(from, breaks[k] ?? t.length)));
    return out;
  }

  function oneLine(name) {
    return name.split(" ").length === 2 && name.length <= NAME ? name.replace(" ", NBSP) : name;
  }

  /** The spaces and brackets that are no place to break. */
  const hold = (s) =>
    s.replace(LATIN_WORDS, oneLine).replace(HELD_SPACE, NBSP).replace(AFTER_BRACKET, WJ).replace(RANGE, WJ);

  const done = new WeakSet();
  function skip(node) {
    const el = node.parentElement;
    return !el || !!el.closest(SKIP);
  }
  /** One text node: spaces and brackets held, then cut into phrases with a <wbr> between them. */
  function fixText(node) {
    if (done.has(node)) return;
    done.add(node);
    let s = node.nodeValue;
    const asian = ASIAN.test(s) && !node.parentElement.closest(AS_WRITTEN);
    if (!asian && !s.includes("-")) return;
    if (asian && s.length > SHORT) s = hold(s);
    const parts = asian ? phrases(s) : [s];
    // what the node becomes: its own text up to the first place or word, then the rest behind it
    const frag = document.createDocumentFragment();
    let own = null;
    const text = (t) => {
      if (own === null) own = t;
      else if (t) {
        const n = document.createTextNode(t);
        done.add(n);
        frag.append(n);
      }
    };
    parts.forEach((part, k) => {
      if (k) frag.append(document.createElement("wbr"));
      let from = 0;
      for (const m of part.matchAll(ONE_WORD)) {
        text(part.slice(from, m.index));
        const word = document.createElement("span");
        word.className = "nb";
        word.textContent = m[0];
        frag.append(word);
        from = m.index + m[0].length;
      }
      text(part.slice(from));
    });
    if (own !== node.nodeValue) node.nodeValue = own;
    if (frag.hasChildNodes()) node.after(frag);
  }

  /** Fixes the text under root (an element or a text node). */
  function fix(root) {
    if (root.nodeType === 3) {
      if (!skip(root)) fixText(root);
      return;
    }
    if (root.nodeType !== 1 || root.closest(SKIP)) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (!skip(n)) nodes.push(n);
    for (const n of nodes) fixText(n);
  }

  /** Fixes the whole page now, then whatever is added to it later. */
  function start() {
    fix(document.body);
    const observer = new MutationObserver((records) => {
      for (const r of records)
        if (r.type === "characterData") {
          done.delete(r.target);
          if (r.target.isConnected) fix(r.target);
        } else for (const n of r.addedNodes) if (n.isConnected) fix(n);
      // what fix() itself changed is not looked at again
      observer.takeRecords();
    });
    // before the frame is painted (an observer runs as a microtask), so a line never jumps after it shows
    observer.observe(document.body, { childList: true, characterData: true, subtree: true });
  }
  IG.wrap = { fix, start, phrases: (text) => phrases(text.length > SHORT ? hold(text) : text) };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
