/* Languages: Japanese (the text as written), Korean, British English, Traditional Chinese (Taiwan).
 *
 * The choice is shared with the other sites of the Home Page server: the `lang` cookie for the whole
 * host (the server answers `?lang=ko` on any address with it), else the browser's languages. Run on
 * its own (file://, another server) CoreLab reads `?lang=` itself and keeps the choice in
 * localStorage too.
 *
 * Every text is written in Japanese and translated by looking that Japanese up in the language's
 * pack (js/i18n/<lang>/*.js, loaded before the game's scripts): IG.t('…', {n: 3}) in code,
 * IG.i18n.deep(object) for data (missions, drills, the command reference), and text in index.html
 * by IG.i18n.page(). A text missing from the pack shows in Japanese; tests/run-i18n.js lists them.
 * The desk of the front page comes ready made in each language (js/i18n/<lang>/desk.js, written by tools/desk.js).
 * DOM-free except for page() and the pack loader. */
(function (IG) {
  "use strict";
  const LANGS = ["ja", "ko", "en-GB", "zh-TW"];
  const NAMES = { "ja": "日本語", "ko": "한국어", "en-GB": "English", "zh-TW": "中文" };
  const PACKS = ["ui", "sim", "missions", "learn", "ref"];
  const JP = /[぀-ヿ㐀-鿿！-～]/;
  // Data keys that are never shown as prose (ids, commands, answers typed into the terminal)
  const KEEP = new Set([
    "id",
    "track",
    "topic",
    "solution",
    "cwd",
    "a",
    "ok",
    "cmd",
    "url",
    "code",
    "icon",
    "color",
    "image",
  ]);
  const STORE = "corelab.lang";
  const doc = typeof document !== "undefined" ? document : null;

  function fromBrowser(list) {
    for (const raw of list || []) {
      const tag = String(raw).toLowerCase();
      for (const [prefix, lang] of [
        ["ja", "ja"],
        ["ko", "ko"],
        ["zh", "zh-TW"],
        ["en", "en-GB"],
      ])
        if (tag === prefix || tag.startsWith(prefix + "-")) return lang;
    }
    return list && list.length ? "en-GB" : "ja";
  }
  function chosen() {
    if (!doc) return "ja";
    let asked = null;
    try {
      asked = new URLSearchParams(location.search).get("lang");
    } catch (e) {
      /* no URL */
    }
    if (LANGS.includes(asked)) {
      remember(asked);
      dropParam();
      return asked;
    }
    const cookie = (doc.cookie.match(/(?:^|;\s*)lang=([^;]+)/) || [])[1];
    if (LANGS.includes(cookie)) return cookie;
    try {
      const kept = localStorage.getItem(STORE);
      if (LANGS.includes(kept)) return kept;
    } catch (e) {
      /* storage blocked */
    }
    return fromBrowser(navigator.languages || [navigator.language]);
  }
  function remember(lang) {
    try {
      doc.cookie = `lang=${lang}; Path=/; Max-Age=31536000; SameSite=Lax`;
    } catch (e) {
      /* file:// */
    }
    try {
      localStorage.setItem(STORE, lang);
    } catch (e) {
      /* storage blocked */
    }
  }
  function dropParam() {
    try {
      const u = new URL(location.href);
      u.searchParams.delete("lang");
      history.replaceState(history.state, "", u.pathname + u.search + u.hash);
    } catch (e) {
      /* not on http(s) */
    }
  }

  const dict = Object.create(null);
  const done = new Set(); // translations (a text already in the language is not missing)
  let desk = {}; // the front page's first screen in this language (js/i18n/<language>/desk.js)
  let said = null; // the page that is translated already
  const I = {
    LANGS,
    NAMES,
    PACKS,
    lang: chosen(),
    /** Recording for tests: a Set gets every Japanese text that had no translation. */
    missing: null,
    add(map) {
      Object.assign(dict, map);
      for (const k in map) done.add(map[k]);
      // A deferred pack runs once the HTML has been read: the first one (ui, the page's own texts)
      // shows the page translated without waiting for the game's scripts
      if (doc && doc.readyState !== "loading" && doc.documentElement.classList.contains("i18n-wait")) I.page(doc.body);
    },
    /** What js/i18n/<language>/desk.js holds: CSS selector → the HTML of that place of index.html, as a new visitor's
     * first screen ends up (tools/desk.js). It comes before the packs, so the page shows it from the first paint. */
    desk(places) {
      desk = places;
    },
    use(lang) {
      I.lang = lang;
    },
    has(ja) {
      return ja in dict;
    },
    /** `ja` in the current language, with {name} filled in from `vars`. */
    t(ja, vars) {
      let s = ja;
      if (I.lang !== "ja" && typeof ja === "string" && JP.test(ja)) {
        if (ja in dict) s = dict[ja];
        else if (I.missing && !done.has(ja)) I.missing.add(ja);
      }
      if (vars && I.lang === "en-GB")
        // English counts: "{n} questions" with n = 1 reads "1 question" (also "{n} more steps", "{n} certification packs")
        s = String(s).replace(/\{(\w+)\}((?: [a-z]+)?) ([a-z]*[^s\W])s\b/g, (m, k, mid, word) =>
          String(vars[k]) === "1" ? `{${k}}${mid} ${word}` : m,
        );
      return vars
        ? String(s).replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m))
        : s;
    },
    /** Translates the prose of a data object in place (strings in objects and arrays; ids,
     * commands and answers kept) and returns it. */
    deep(value, key) {
      if (I.lang === "ja" || value == null) return value;
      if (typeof value === "string") return KEEP.has(key) ? value : I.t(value);
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) value[i] = I.deep(value[i], key);
        return value;
      }
      if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
        for (const k of Object.keys(value)) if (!KEEP.has(k)) value[k] = I.deep(value[k], k);
      }
      return value;
    },
    /** Takes the text whole again where index.html has the marks of js/ui/wrap.js in it (tools/desk.js): the places where a
     * line may break and those where it may not. */
    unmark(root) {
      root.querySelectorAll("span.nb").forEach((word) => word.replaceWith(word.textContent));
      root.querySelectorAll("wbr").forEach((mark) => mark.remove());
      root.normalize();
      const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode())
        if (/[\u2060\u00a0]/.test(n.nodeValue))
          n.nodeValue = n.nodeValue.replace(/\u2060/g, "").replace(/\u00a0/g, " ");
    },
    /** The written-in-HTML text of a page: elements marked data-i18n are translated whole
     * (their markup is part of the sentence), other text nodes and title / aria-label / placeholder one by one. */
    page(root) {
      doc.documentElement.lang = I.lang;
      if (I.lang === "ja" || said === root) return;
      said = root; // once: by the first pack, else by js/ui/app.js
      doc.documentElement.classList.remove("i18n-wait");
      I.unmark(root);
      root.querySelectorAll("[data-i18n]").forEach((el) => {
        el.innerHTML = I.t(el.innerHTML.trim());
      });
      const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = n.nodeValue.trim();
        if (text && JP.test(text) && !n.parentElement.closest("script,style,[data-i18n],.draft"))
          n.nodeValue = n.nodeValue.replace(text, I.t(text));
      }
      // The desk in index.html is Japanese: here comes this language's (js/i18n/<language>/desk.js)
      root.querySelectorAll(".draft").forEach((el) => el.replaceChildren());
      for (const [place, html] of Object.entries(desk)) {
        const el = root.querySelector(place);
        if (el) el.innerHTML = html;
      }
      root.querySelectorAll("[title],[aria-label],[placeholder]").forEach((el) => {
        for (const a of ["title", "aria-label", "placeholder"])
          if (el.hasAttribute(a) && JP.test(el.getAttribute(a))) el.setAttribute(a, I.t(el.getAttribute(a)));
      });
      // the head's description and link-preview texts (a shared link or a bookmark shows them)
      if (root === doc.body) {
        doc.head
          .querySelectorAll("meta[name=description],meta[property^='og:']")
          .forEach((/** @type {HTMLMetaElement} */ el) => {
            if (JP.test(el.content)) el.content = I.t(el.content);
          });
        const locale = /** @type {HTMLMetaElement | null} */ (doc.head.querySelector("meta[property='og:locale']"));
        if (locale) locale.content = { "ko": "ko_KR", "en-GB": "en_GB", "zh-TW": "zh_TW" }[I.lang];
      }
    },
    /** The language menu (the same on every site of the Home Page server). */
    menu() {
      const items = LANGS.map(
        (l) =>
          `<li><a href="?lang=${l}" lang="${l}" hreflang="${l}"${l === I.lang ? ' aria-current="true"' : ""}>${NAMES[l]}</a></li>`,
      ).join("");
      return `<summary title="${I.t("言語")}" aria-label="${I.t("言語")}: ${NAMES[I.lang]}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/></svg><span>${NAMES[I.lang]}</span></summary><ul>${items}</ul>`;
    },
    fromBrowser,
  };
  IG.i18n = I;
  IG.t = I.t;

  // The language's packs, deferred like the game's scripts and before them (they run in the order
  // they were written), and fetched first: the browser has already queued the game's scripts by now.
  // Until page() has translated the HTML the page stays hidden (css/app.css, html.i18n-wait), so a
  // visitor in another language does not see it in Japanese first.
  // Japanese and Chinese also get the model of where their lines may break between phrases (js/ui/wrap.js).
  if (doc && doc.readyState === "loading" && doc.currentScript) {
    const base = /** @type {HTMLScriptElement} */ (doc.currentScript).src.replace(/js\/core\/i18n\.js(\?.*)?$/, "");
    if (I.lang !== "ja") {
      doc.documentElement.classList.add("i18n-wait");
      const app = /** @type {HTMLLinkElement | null} */ (doc.head.querySelector("link[rel=manifest]"));
      if (app) app.href = `${base}app/${I.lang}.json`;
      for (const p of ["desk", ...PACKS])
        doc.write(`<script src="${base}js/i18n/${I.lang}/${p}.js" defer fetchpriority="high"></script>`);
    }
    if (I.lang === "ja" || I.lang === "zh-TW")
      doc.write(`<script src="${base}js/phrases/${I.lang}.js" defer></script>`);
  }
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
