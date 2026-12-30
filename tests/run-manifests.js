#!/usr/bin/env node
/* YAML and Kustomize against the real kubectl 1.37: the values and the errors of broken YAML (tests/manifests/yaml.json,
 * most of it broken by chance), and what kubectl kustomize makes of folders (kustomize.json).
 * Usage: node tests/run-manifests.js [text in a case] [-v] */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const args = process.argv.slice(2);
const verbose = args.includes("-v");
const only = args.find((a) => a !== "-v");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const scripts = [...html.matchAll(/<script src="\.\/(js\/[^"]+)"/g)]
  .map((m) => m[1])
  .filter((s) => !s.startsWith("js/ui/") && !s.startsWith("js/game/missions/"));
const ctx = vm.createContext({ console, Buffer, Date, Math, JSON, TextEncoder, TextDecoder, setTimeout, clearTimeout });
ctx.globalThis = ctx;
for (const s of scripts) vm.runInContext(fs.readFileSync(path.join(root, s), "utf8"), ctx, { filename: s });
const { IG } = ctx;
const read = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, "manifests", name), "utf8"));

let passed = 0;
let failed = 0;
function compare(name, shown, got, want) {
  if (only && !name.includes(only) && !shown.includes(only)) return;
  const ok = got === want;
  if (ok) passed++;
  else failed++;
  if (!ok || verbose) console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  if (!ok) console.log(`${shown}\n-- want:\n${want}\n-- got:\n${got}\n`);
}
const stable = (v) =>
  Array.isArray(v)
    ? v.map(stable)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, stable(v[k])]),
        )
      : v;

/* ---------------------------------------------------------------- YAML */
const HEAD = "apiVersion: v1\nkind: ConfigMap\nmetadata: {name: x}\n";
for (const [n, [text, want]] of read("yaml.json").entries()) {
  let got;
  try {
    let doc = null;
    for (const part of IG.yaml.parts(HEAD + text)) {
      const d = IG.yaml.parse(part, { v1: true });
      if (doc === null) doc = d;
    }
    for (const k of ["apiVersion", "kind", "metadata"]) delete doc[k];
    got = JSON.stringify(stable(doc));
  } catch (e) {
    got = (/^invalid Yaml/.test(e.message) ? "" : "! ") + e.message;
  }
  compare(`yaml ${n}`, text, got, typeof want === "string" ? want : JSON.stringify(stable(want)));
}

/* ---------------------------------------------------------------- Kustomize */
const { files, answers } = read("kustomize.json");
const sh = new IG.Shell(new IG.World());
const home = sh.home();
for (const [names, text] of files) for (const f of names) sh.host.vfs.write(`${home}/${f}`, text, { mkdirs: true });
for (const [folders, want] of answers)
  for (const f of folders) {
    const r = sh.exec(`kubectl kustomize ${f}`);
    const got = (r.chunks || []).map((c) => c.text).join("");
    compare(`kustomize ${f}`, "", got.replaceAll(home, "~").trimEnd(), want.trimEnd());
  }

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
