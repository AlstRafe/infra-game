#!/usr/bin/env node
/* The editor's vi keys (js/core/vim.js): each case types keys into a buffer and compares the text, as vim
 * would leave it. "<Esc>" is Escape, "<C-r>" Ctrl+R; TYPE(…) types text in INSERT mode.
 * Usage: node tests/run-editor.js [-v]  */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const ctx = vm.createContext({ console });
ctx.globalThis = ctx;
vm.runInContext(fs.readFileSync(path.join(root, "js/core/vim.js"), "utf8"), ctx, { filename: "js/core/vim.js" });
const IG = ctx.IG;
const verbose = process.argv.includes("-v");

function play(text, keys) {
  const v = new IG.Vim(text);
  for (const k of keys.match(/<[\w-]+>|TYPE\([^)]*\)|./g)) {
    const typed = k.match(/^TYPE\((.*)\)$/);
    if (typed) {
      const t = typed[1].replace(/\\n/g, "\n");
      v.sync(v.text.slice(0, v.pos) + t + v.text.slice(v.pos), v.pos + t.length);
    } else v.key(k === "<Esc>" ? "Escape" : k === "<C-r>" ? "C-r" : k);
  }
  return v;
}
const CASES = [
  // [buffer, keys, expected buffer]
  ["a b c\nline2\nline3", "dd", "line2\nline3"],
  ["a b c\nline2\nline3", "2dd", "line3"],
  ["a b c\nline2\nline3", "jddp", "a b c\nline3\nline2"],
  ["a b c\nline2", "yyP", "a b c\na b c\nline2"],
  ["hello world", "dw", "world"],
  ["hello world", "x", "ello world"],
  ["hello world", "3x", "lo world"],
  ["hello world", "$x", "hello worl"],
  ["hello world", "wD", "hello "],
  ["one\ntwo", "Gdd", "one"],
  ["one\ntwo\nthree", "ddu", "one\ntwo\nthree"],
  ["one\ntwo\nthree", "ddu<C-r>", "two\nthree"],
  ["one", "rX", "Xne"],
  ["one\ntwo", "J", "one two"],
  ["abc", "~", "Abc"],
  ["port: 80", "f8r9", "port: 90"],
  ["a\nb\nc", "dd.", "c"],
  ["world", "iTYPE(hello )<Esc>", "hello world"],
  ["a\nb", "oTYPE(new)<Esc>u", "a\nb"],
  ["a\nb", "oTYPE(new)<Esc>j.", "a\nnew\nb\nnew"],
  ["foo bar foo", "cwTYPE(baz)<Esc>", "baz bar foo"],
  ["listen 80", "ATYPE(;)<Esc>", "listen 80;"],
  ["  x", "ITYPE(# )<Esc>", "  # x"],
  ["a\nb\nc", "jyyGp", "a\nb\nc\nb"],
  ["a\nb", ">>", "  a\nb"],
  ["x y z", "dt ", " y z"],
  ["key: value", "ccTYPE(new: 1)<Esc>", "new: 1"],
];
let failed = 0;
for (const [text, keys, want] of CASES) {
  const got = play(text, keys).text;
  const ok = got === want;
  if (!ok) failed++;
  if (!ok || verbose)
    console.log(
      `${ok ? "PASS" : "FAIL"}  ${JSON.stringify(keys).padEnd(24)} ${JSON.stringify(got)}${ok ? "" : ` (want ${JSON.stringify(want)})`}`,
    );
}
// ex commands and search
const ex = new IG.Vim("x=1\nfoo\nx=2");
ex.ex("%s/x/y/g");
if (ex.text !== "y=1\nfoo\ny=2") (failed++, console.log("FAIL  :%s", JSON.stringify(ex.text)));
ex.ex("2d");
if (ex.text !== "y=1\ny=2") (failed++, console.log("FAIL  :2d", JSON.stringify(ex.text)));
const se = new IG.Vim("one\ntwo\none");
se.find("one");
if (se.pos !== 8) (failed++, console.log("FAIL  /one", se.pos));
se.key("n");
if (se.pos !== 0) (failed++, console.log("FAIL  n wraps", se.pos));
if (play("abc", "ZZ").text !== "abc" || new IG.Vim("a").key(":").prompt !== ":")
  (failed++, console.log("FAIL  ZZ / :"));
console.log(`\n${CASES.length + 5 - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
