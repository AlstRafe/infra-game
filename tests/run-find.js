#!/usr/bin/env node
/* Checks find.json (what the site list's search over every site knows of CoreLab, tools/find.js): written again after
 * the last change to the missions, drills or the command reference, and every address opens something.
 * Usage: node tests/run-find.js */
"use strict";
const fs = require("fs");
const { text, FILE } = require("../tools/find.js");

let failed = 0;
function check(name, ok, detail) {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(12)} ${detail}`);
}
const kept = fs.readFileSync(FILE, "utf8");
check("up to date", kept === text(), "find.json (after a change to the data: npm run find)");
const all = JSON.parse(kept);
const kinds = {};
for (const e of all) kinds[e.p.split("/")[2]] = (kinds[e.p.split("/")[2]] || 0) + 1;
check("addresses", new Set(all.map((e) => e.p)).size === all.length, JSON.stringify(kinds));
const odd = all.filter((e) => /`|\*\*|undefined/.test(JSON.stringify(e.t)) || !e.n);
check("texts", !odd.length, odd.length ? JSON.stringify(odd.slice(0, 5)) : `${all.length} titles and notes`);
process.exit(failed ? 1 : 0);
