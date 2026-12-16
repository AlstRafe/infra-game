/* Release notes: the repository's changes.json (home-page docs/CONVENTIONS.md 「リリースノート」), shown at #/changes.
 *
 * The same rules as Home Page's homepage/changes.py (also News Site's and VAL Tracker's): newest first, one line per
 * change a visitor notices, kind new / better / fix, all four languages, pr = the pull requests. tests/run-changes.js
 * checks this repository's file with problems() below. DOM-free. */
(function (IG) {
  "use strict";
  const LANGS = ["ja", "ko", "en-GB", "zh-TW"];
  const KINDS = ["new", "better", "fix"];
  const KIND_NAMES = {
    new: { "ja": "新機能", "ko": "새 기능", "en-GB": "New", "zh-TW": "新功能" },
    better: { "ja": "改善", "ko": "개선", "en-GB": "Improved", "zh-TW": "改進" },
    fix: { "ja": "修正", "ko": "수정", "en-GB": "Fixed", "zh-TW": "修正" },
  };
  const TITLE = { "ja": "リリースノート", "ko": "릴리스 노트", "en-GB": "Release notes", "zh-TW": "版本資訊" };
  const MONTHS = "January February March April May June July August September October November December".split(" ");
  const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

  function isDay(value) {
    const m = typeof value === "string" && value.match(DAY);
    if (!m) return false;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
  }

  /** The mistakes in a changes.json (for the tests); none when it is right. */
  function problems(data) {
    if (!data || typeof data !== "object" || !Array.isArray(data.changes))
      return ['{"changes": [...]} の形ではありません。'];
    const found = [];
    let last = null;
    data.changes.forEach((entry, i) => {
      const where = `${i + 1} 番目`;
      if (!entry || typeof entry !== "object" || Array.isArray(entry))
        return found.push(`${where}: {...} ではありません。`);
      const unknown = Object.keys(entry).filter((k) => !["day", "kind", "pr", "app", ...LANGS].includes(k));
      if (unknown.length) found.push(`${where}: 知らない項目 ${unknown.join(", ")}`);
      if (!isDay(entry.day)) found.push(`${where}: day は 2026-11-30 の形の日付です。`);
      else if (last !== null && entry.day > last) found.push(`${where}: 新しい順に並べてください。`);
      else last = entry.day;
      if (!KINDS.includes(entry.kind)) found.push(`${where}: kind は ${KINDS.join(" / ")} のどれかです。`);
      for (const lang of LANGS) {
        const text = entry[lang];
        if (typeof text !== "string" || !text.trim()) found.push(`${where}: ${lang} の文がありません。`);
        else if (text !== text.trim() || text.includes("\n"))
          found.push(`${where}: ${lang} の文の前後の空白・改行を取ってください。`);
      }
      const pr = entry.pr === undefined ? [] : entry.pr;
      if (!Array.isArray(pr) || !pr.every((n) => Number.isInteger(n) && n > 0))
        found.push(`${where}: pr は PR 番号の並び（[12, 13]）です。`);
      if (entry.app !== undefined && typeof entry.app !== "boolean") found.push(`${where}: app は true / false です。`);
    });
    return found;
  }

  /** The lines of a changes.json, newest first; a line not in that shape is left out. */
  function lines(data) {
    const entries = data && Array.isArray(data.changes) ? data.changes : [];
    return entries
      .filter((e) => e && isDay(e.day) && typeof e.ja === "string" && e.ja.trim())
      .map((e) => ({
        day: e.day,
        kind: KINDS.includes(e.kind) ? e.kind : "better",
        texts: Object.fromEntries(
          LANGS.filter((l) => typeof e[l] === "string" && e[l].trim()).map((l) => [l, e[l].trim()]),
        ),
        pr: Array.isArray(e.pr) ? e.pr.filter((n) => Number.isInteger(n)) : [],
      }))
      .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
  }

  /** [[day, lines]] newest day first; within a day new, then better, then fix. */
  function byDay(list) {
    const days = new Map();
    for (const line of list) {
      if (!days.has(line.day)) days.set(line.day, []);
      days.get(line.day).push(line);
    }
    return [...days].map(([day, found]) => [day, found.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind))]);
  }

  /** 2026年11月30日 / 30 November 2026 / 2026년 11월 30일 (as Home Page's i18n.full_day). */
  function fullDay(lang, day) {
    const [y, m, d] = day.split("-").map(Number);
    if (lang === "en-GB") return `${d} ${MONTHS[m - 1]} ${y}`;
    if (lang === "ko") return `${y}년 ${m}월 ${d}일`;
    return `${y}年${m}月${d}日`;
  }

  IG.changes = { LANGS, KINDS, KIND_NAMES, TITLE, problems, lines, byDay, fullDay };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
