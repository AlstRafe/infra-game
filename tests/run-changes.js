#!/usr/bin/env node
/* Checks changes.json (the release notes at #/changes) with js/ui/changes.js: newest first, kind, all four
 * languages, PR numbers. Usage: node tests/run-changes.js */
"use strict";
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
require(path.join(root, "js/ui/changes.js"));
const C = globalThis.IG.changes;
const data = JSON.parse(fs.readFileSync(path.join(root, "changes.json"), "utf8"));
let failed = 0;
function check(name, ok, detail) {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(20)} ${detail}`);
}
const problems = C.problems(data);
check("changes.json", !problems.length, problems.join(" / ") || `${data.changes.length} lines`);
const bad = C.problems({ changes: [{ day: "2026-02-30", kind: "x", ja: "a", pr: [0] }] });
check("finds mistakes", bad.length === 6, bad.join(" / "));
const days = C.byDay(
  C.lines({
    changes: [
      { day: "2026-11-01", kind: "fix", ja: "b" },
      { day: "2026-11-02", kind: "fix", ja: "c" },
      { day: "2026-11-01", kind: "new", ja: "a" },
    ],
  }),
);
check(
  "by day",
  days.map(([d, l]) => d + ":" + l.map((x) => x.texts.ja).join("")).join(" ") === "2026-11-02:c 2026-11-01:ab",
  JSON.stringify(days),
);
check(
  "dates",
  C.fullDay("en-GB", "2026-11-30") === "30 November 2026" && C.fullDay("ko", "2026-11-30") === "2026년 11월 30일",
  "",
);
process.exit(failed ? 1 : 0);
