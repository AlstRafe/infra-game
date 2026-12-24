#!/usr/bin/env node
/* Regression tests for 当番 (js/game/shift.js) and 障害報告書 (js/game/report.js): which missions ring and in what
 * order, how a shift is counted, the best one kept with the progress (also through an export and an import), the
 * report's timeline from a played mission, its Markdown and what is kept of the reports in storage.
 * Usage: node tests/run-duty.js [-v] */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const scripts = [...html.matchAll(/<script src="\.\/(js\/[^"]+)"/g)]
  .map((m) => m[1])
  .filter((s) => !s.startsWith("js/ui/"));
const ctx = vm.createContext({ console, Buffer, Date, Math, JSON, TextEncoder, setTimeout, clearTimeout });
ctx.globalThis = ctx;
for (const s of scripts) vm.runInContext(fs.readFileSync(path.join(root, s), "utf8"), ctx, { filename: s });
const IG = ctx.IG;
const verbose = process.argv.includes("-v");
let pass = 0,
  fail = 0;
function ok(name, cond, detail = "") {
  if (cond) pass++;
  else fail++;
  if (!cond || verbose) console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${detail}`}`);
}
/** An in-memory localStorage. */
const memory = (start = {}) => {
  const kept = { ...start };
  return { getItem: (k) => (k in kept ? kept[k] : null), setItem: (k, v) => (kept[k] = String(v)), kept };
};

// --- what rings
const fresh = new IG.Progress(null);
const tracks = IG.tracks.map((t) => t.id);
const pool = IG.shiftPool(fresh, tracks, false);
ok("a new player's shift rings the first mission of each track", pool.length === tracks.length, pool.length);
ok(
  "only the chosen tracks",
  IG.shiftPool(fresh, ["docker"], false).every((m) => m.track === "docker"),
);
ok(
  "everything open: every mission but the free lab",
  IG.shiftPool(fresh, tracks, true).length === IG.missions.filter((m) => !m.sandbox).length,
);

const T0 = 1e12;
const shift = new IG.Shift({ minutes: 15, pool, now: T0 });
ok("15 minutes left at the start", shift.left(T0) === 900 && !shift.over(T0));
ok("over when the time is up", shift.over(T0 + 900e3) && shift.left(T0 + 1e9) === 0);
const rung = [];
for (let i = 0; i < pool.length * 4; i++) rung.push(shift.next());
ok("all ring once before any rings again", new Set(rung.slice(0, pool.length)).size === pool.length, rung);
ok(
  "never the same one twice in a row",
  rung.every((id, i) => !i || id !== rung[i - 1]),
  rung,
);
const lone = new IG.Shift({ minutes: 15, pool: pool.slice(0, 1), now: T0 });
ok("a single mission rings again", lone.next() === lone.next());

// --- how it is counted
const s2 = new IG.Shift({ minutes: 15, pool, now: T0 });
const played = (time, hints = 0, gaveUp = false) => {
  const m = IG.mission(s2.next());
  s2.solved({ m, result: { time, hints }, gaveUp });
  return m;
};
const a = played(100);
const b = played(9999, 2);
played(50, 0, true);
s2.solved({ m: IG.mission(rung.find((id) => id !== s2.current)), result: { time: 1, hints: 0 } });
ok("a mission that is not ringing does not count", s2.done.length === 3, s2.done.length);
s2.next();
const sum = s2.end();
ok("solved with the answer shown is not a fix", sum.fixed === 2 && sum.hints === 2, JSON.stringify(sum));
ok("within the target time", sum.onTime === [100 <= a.par, 9999 <= b.par].filter(Boolean).length);
ok("mean time to fix", sum.mean === Math.round((100 + 9999) / 2), sum.mean);
ok("the unsolved one is handed over", s2.handedOver === s2.current);

// --- the best shift is kept, exported and imported
const p = new IG.Progress(null);
ok("a first shift is the best", p.recordShift(15, { fixed: 2, mean: 200 }));
ok("fewer fixes are not", !p.recordShift(15, { fixed: 1, mean: 50 }) && p.data.shifts[15].fixed === 2);
ok("as many in less time are", p.recordShift(15, { fixed: 2, mean: 120 }) && p.data.shifts[15].mean === 120);
ok("nothing fixed is no record", !p.recordShift(30, { fixed: 0, mean: 0 }) && !p.data.shifts[30]);
const store = memory({ "corelab.progress.v1": "" });
const other = new IG.Progress(store);
other.recordShift(15, { fixed: 5, mean: 300 });
other.recordShift(60, { fixed: 1, mean: 10 });
p.import(other.export());
ok("an import keeps the better shift of each length", p.data.shifts[15].fixed === 5 && p.data.shifts[60].fixed === 1);
const kept = IG.Progress.clean({
  shifts: { 15: { fixed: "x" }, abc: { fixed: 1, mean: 1 }, 30: { fixed: 3, mean: 9, last: "?" } },
});
ok(
  "broken shifts are dropped",
  JSON.stringify(kept.shifts) === '{"30":{"fixed":3,"mean":9}}',
  JSON.stringify(kept.shifts),
);

// --- the report
const m = IG.mission("basics-01");
const session = new IG.Session(m);
for (const line of m.solution) if (typeof line === "string") session.run(line);
ok("the mission is solved", session.completed);
const R = IG.report;
const rows = R.timeline(session);
ok(
  "the timeline goes from the start to the recovery",
  rows[0].at === 0 && rows.length >= m.objectives.length + 2,
  rows.length,
);
ok(
  "in time order",
  rows.every((r, i) => !i || r.at >= rows[i - 1].at),
);
ok(
  "each objective with the command that met it",
  m.objectives.every((o) => rows.some((r) => r.text === o.title && r.cmd)),
  JSON.stringify(rows),
);
const text = R.markdown({
  id: m.id,
  title: m.title,
  at: T0,
  time: 95,
  impact: "決済",
  rows: [{ at: 5, text: "x", cmd: "echo `date`" }],
});
ok(
  "Markdown: title, time and what was written",
  text.startsWith("# ") && text.includes(m.title) && text.includes("1:35") && text.includes("決済"),
);
ok("Markdown: a command with backticks stays whole", text.includes("`` echo `date` ``"), text);

const disk = memory();
const reports = new R.Reports(disk);
reports.put({ id: "basics-01", title: "a", at: 1, time: 1, impact: " " });
ok("an empty report is not kept", reports.all().length === 0);
reports.put({ id: "basics-01", title: "a", at: 1, time: 1, impact: "one" });
reports.put({ id: "basics-01", title: "a", at: 2, time: 1, impact: "two" });
ok("one report per mission, the latest", reports.all().length === 1 && reports.get("basics-01").impact === "two");
for (let i = 0; i < 80; i++) reports.put({ id: `m${i}`, title: "t", at: i, time: 1, cause: "c" });
ok("no more than 60 are kept", reports.all().length === 60 && !reports.get("basics-01"));
for (const bad of ["{", "5", '{"a":1}', '[null,5,{"id":1},{"id":"x","title":"t","rows":5,"impact":{}}]']) {
  const broken = new R.Reports(memory({ "corelab.reports": bad }));
  let n;
  try {
    n = broken.all().length;
    broken.all().forEach(R.markdown);
  } catch (e) {
    n = -1;
  }
  ok(`broken storage: ${bad}`, n === (bad.startsWith("[") ? 1 : 0), n);
}
ok("no storage at all", new R.Reports(null).all().length === 0);

console.log(
  fail ? `\n${fail} of ${pass + fail} failed` : `PASS  duty       ${pass} checks (shift and incident report)`,
);
process.exit(fail ? 1 : 0);
