#!/usr/bin/env node
/* Checks css/app.css, "Motion": what is tied to the scroll (animation-timeline: view()) begins readable. A picture of the
 * whole page, such as an iPhone's "Full Page" screenshot, shows the parts nobody has scrolled to as their animation
 * begins; from opacity 0, or cut away, the missions were missing from it (2026-12-26).
 * Usage: node tests/run-motion.js */
"use strict";
const fs = require("fs");
const path = require("path");

const css = fs.readFileSync(path.join(__dirname, "../css/app.css"), "utf8");
const frames = new Map([...css.matchAll(/@keyframes ([\w-]+) \{\n([\s\S]*?)\n\}/g)].map((m) => [m[1], m[2]]));

const tied = new Set();
let outside = css;
for (const start of css.matchAll(/@supports \(animation-timeline: view\(\)\) \{/g)) {
  let at = start.index + start[0].length;
  for (let depth = 1; depth; at++) depth += (css[at] === "{" ? 1 : 0) - (css[at] === "}" ? 1 : 0);
  const block = css.slice(start.index, at);
  outside = outside.replace(block, "");
  for (const [, value] of block.matchAll(/animation(?:-name)?:([^;]+);/g))
    for (const name of value.match(/[\w-]+/g) || []) if (frames.has(name)) tied.add(name);
}

const problems = [...tied]
  .filter((name) => /opacity|clip-path|visibility|filter/.test(frames.get(name)))
  .map((name) => `@keyframes ${name} hides what it begins with`);
if (tied.size < 3)
  problems.push(`only ${tied.size} animations tied to the scroll found: does this check still read app.css?`);
if (/animation-timeline: view\(\);/.test(outside)) problems.push("animation-timeline outside its @supports block");
console.log(
  `${problems.length ? "FAIL" : "PASS"}  tied to the scroll  ${problems.join(" / ") || [...tied].join(", ")}`,
);
process.exit(problems.length ? 1 : 0);
