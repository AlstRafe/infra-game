/* 障害報告書: ミッションを終えたあと、影響・原因・対応・再発防止を自分の言葉で書き、要点と照らして自分で採点する。
 * 時系列は、実際に打ったコマンドと目標を達成した時刻から作る。書いたものはこのブラウザにだけ残り、Markdown で
 * 書き出せる（DOM-free。画面は js/ui/duty.js）。 */
(function (IG) {
  "use strict";
  const T = IG.t;
  const KEY = "corelab.reports";
  const MAX = 60;
  const LONGEST = 4000; // characters of one field
  const FIELDS = ["impact", "cause", "action", "prevent"];
  const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

  /* What happened when: [{ at: seconds from the start, text, cmd }] */
  function timeline(session) {
    const since = (at) => Math.max(0, Math.round((at - session.startedAt) / 1000));
    const rows = [{ at: 0, text: T("発生"), cmd: "" }];
    const first = session.inputs.find((x) => String(x.line).trim());
    if (first) rows.push({ at: since(first.at), text: T("調査を開始"), cmd: String(first.line).trim() });
    session.m.objectives.forEach((o, i) => {
      if (session.doneAt[i])
        rows.push({ at: since(session.doneAt[i]), text: o.title, cmd: session.lines[session.doneLine[i] - 1] || "" });
    });
    if (session.result) rows.push({ at: session.result.time, text: T("復旧"), cmd: "" });
    return rows.sort((a, b) => a.at - b.at);
  }

  const NAMES = () => ({
    impact: T("影響"),
    cause: T("原因"),
    action: T("対応"),
    prevent: T("再発防止"),
  });
  /* One report as Markdown (a fence longer than any run of backticks inside keeps a typed command whole). */
  function markdown(r) {
    const names = NAMES();
    const code = (c) => {
      const fence = "`".repeat(Math.max(0, ...(c.match(/`+/g) || []).map((x) => x.length)) + 1);
      return c
        ? ` ${fence}${fence.length > 1 ? " " : ""}${c.replace(/\s+/g, " ")}${fence.length > 1 ? " " : ""}${fence}`
        : "";
    };
    const out = [`# ${T("障害報告書")}: ${r.title}`, "", `- ${T("作成日")}: ${IG.dayKey(r.at)}`];
    out.push(`- ${T("復旧までの時間")}: ${clock(r.time)}`, "", `## ${T("経過")}`, "");
    for (const row of r.rows || []) out.push(`- ${clock(row.at)} ${row.text}${code(row.cmd)}`);
    for (const f of FIELDS) out.push("", `## ${names[f]}`, "", (r[f] || "").trim() || T("（未記入）"));
    return out.join("\n") + "\n";
  }

  /* The reports of this browser, by mission (the latest of each). */
  class Reports {
    constructor(storage) {
      this.storage = storage;
    }
    all() {
      let raw = null;
      try {
        raw = JSON.parse((this.storage && this.storage.getItem(KEY)) || "null");
      } catch (e) {
        /* unavailable or broken: none */
      }
      if (!Array.isArray(raw)) return [];
      return raw
        .filter((r) => r && typeof r === "object" && typeof r.id === "string" && typeof r.title === "string")
        .map((r) => {
          const out = {
            id: r.id,
            title: r.title,
            at: Number(r.at) || 0,
            time: Math.max(0, Math.round(Number(r.time)) || 0),
          };
          for (const f of FIELDS) out[f] = typeof r[f] === "string" ? r[f].slice(0, LONGEST) : "";
          out.checks = Array.isArray(r.checks) ? r.checks.map(Boolean) : [];
          out.rows = (Array.isArray(r.rows) ? r.rows : [])
            .filter((x) => x && typeof x === "object")
            .map((x) => ({
              at: Math.max(0, Math.round(Number(x.at)) || 0),
              text: String(x.text || ""),
              cmd: String(x.cmd || ""),
            }));
          return out;
        });
    }
    get(id) {
      return this.all().find((r) => r.id === id) || null;
    }
    /* Keeps a report; one with nothing written in it is not kept. */
    put(r) {
      const rest = this.all().filter((x) => x.id !== r.id);
      if (FIELDS.some((f) => (r[f] || "").trim())) rest.unshift(r);
      try {
        this.storage && this.storage.setItem(KEY, JSON.stringify(rest.slice(0, MAX)));
      } catch (e) {
        /* full or unavailable */
      }
    }
    markdown() {
      return this.all().map(markdown).join("\n---\n\n");
    }
  }

  IG.report = { FIELDS, NAMES, timeline, markdown, clock, Reports };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
