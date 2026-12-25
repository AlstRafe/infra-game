#!/usr/bin/env node
/* Checks the two typefaces (css/fonts/). A browser keeps them for a year under their name (the Home Page server says
 * immutable), so a file with other letters in it needs another name; and the page asks for them itself, by the same
 * address as css/app.css, so the headings do not change their typeface in front of the reader.
 * Usage: node tests/run-fonts.js */
"use strict";
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const FONTS = {
  "plex-mono-400.woff2": "7ced53420784",
  "plex-mono-600.woff2": "cecb8f0bc58b",
  "plex-sans-600.woff2": "8960851d691c",
};
let failed = 0;
function check(name, problems, detail) {
  if (problems.length) failed++;
  console.log(`${problems.length ? "FAIL" : "PASS"}  ${name.padEnd(16)} ${problems.join(" / ") || detail}`);
}
const names = Object.keys(FONTS);
const missing = (list) => names.filter((name) => !list.includes(name)).map((name) => `no ${name}`);

const files = fs.readdirSync(path.join(root, "css/fonts")).filter((file) => file.endsWith(".woff2"));
const print = (file) =>
  crypto
    .createHash("sha256")
    .update(fs.readFileSync(path.join(root, "css/fonts", file)))
    .digest("hex")
    .slice(0, 12);
check(
  "files",
  [
    ...missing(files),
    ...files
      .filter((file) => print(file) !== FONTS[file])
      .map((file) => `${file} is ${print(file)}: other letters need another file name`),
  ],
  `${files.length} fonts as they were published`,
);
const styles = [...read("css/app.css").matchAll(/url\("fonts\/([^"]+)"\)/g)].map(([, name]) => name);
check("css/app.css", missing(styles), "names each of them");
const early = [...read("index.html").matchAll(/<link rel="preload" href="\.\/css\/fonts\/([^"]+)" as="font"/g)];
check("index.html", missing(early.map(([, name]) => name)), "asks for them before the styles do");
process.exit(failed ? 1 : 0);
