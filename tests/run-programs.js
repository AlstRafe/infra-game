#!/usr/bin/env node
/* The shell (js/cmd/bash.js) and the Python and JavaScript of the simulator's containers (js/sim/python.js,
 * js/sim/node.js) against the real ones: every program in tests/programs/ prints what the real interpreter printed
 * for it, errors and exit code included. The answers were recorded with bash 5.1.16, Python 3.10 and Node.js 22.
 * A file holds programs one after another:  === name / the program / --- / what it printed
 * First lines of a script:  #args a b   its arguments,  #flags -x   options of bash,  #crlf   its lines end as on Windows
 * Usage: node tests/run-programs.js [name …] [-v]
 *        node tests/run-programs.js --record <python3.10> <node 22> <bash 5.1>   runs them for real and writes the
 *        answers ("-" leaves a language out) */
"use strict";
const cp = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const args = process.argv.slice(2);
const verbose = args.includes("-v");
const record = args.indexOf("--record");
const names = record < 0 ? args.filter((a) => !a.startsWith("-")) : [];
const DIR = "/tmp/programs"; // where a program runs, in the simulator and for real

const LANGUAGES = {
  python: {
    file: "python.txt",
    image: "python:3.10-slim",
    program: "prog.py",
    start: "python3",
    real: args[record + 1],
  },
  javascript: {
    file: "javascript.txt",
    image: "node:22-slim",
    program: "prog.js",
    start: "node",
    real: args[record + 2],
  },
  shell: {
    file: "shell.txt",
    image: "", // the shell of the server itself
    program: "x.sh",
    start: "bash",
    real: args[record + 3],
  },
};

// What only the real one says about its own insides: frames of Node.js itself, where Python's library is
const plain = (text, lib) =>
  text
    .replace(/\r/g, "␍")
    .replace(/\x1b\[[\d;]*m/g, "")
    .split("\n")
    .filter((l) => !/^\s+at .*node:|^Node\.js v|^node:|^\s+at .*<anonymous>\)$/.test(l) || l.includes(`(${DIR}`))
    .map((l) => l.replace(/node:\d+\)/, "node:N)").replace(lib, '"/usr/local/lib/'))
    .join("\n")
    .replace(/\n+$/, "");

const parse = (text) =>
  text
    .split(/^=== /m)
    .slice(1)
    .map((part) => {
      const [, name, source, said] = /^(.*)\n([\s\S]*?\n)---\n([\s\S]*)$/.exec(part);
      return { name, source, said: said.replace(/\n+$/, "") };
    });
const nameOf = (lang, name) => (/\.mjs$/.test(name) ? lang.program.replace(".js", ".mjs") : lang.program);

/** A script: {text, call}, what stands in the file and the line that runs it. */
function script(source) {
  const said = (word) => (new RegExp(`^#${word} (.*)$`, "m").exec(source) || ["", ""])[1];
  const text = /^#crlf$/m.test(source) ? source.replace(/^#crlf\n/, "").replace(/\n/g, "\r\n") : source;
  return { text, call: `${said("flags")} x.sh ${said("args")} </dev/null 2>&1 | cat; echo "[\${PIPESTATUS[0]}]"` };
}
function shellForReal(lang, { source }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shell-"));
  const { text, call } = script(source);
  fs.writeFileSync(path.join(dir, "x.sh"), text);
  const env = { PATH: process.env.PATH, HOME: "/home/operator", USER: "operator", LC_ALL: "C.UTF-8", TZ: "UTC" };
  const r = cp.spawnSync(lang.real, ["--norc", "-c", `${lang.real} ${call}`], { encoding: "utf8", cwd: dir, env });
  fs.rmSync(dir, { recursive: true });
  return plain(r.stdout, /(?!)/);
}
function forReal(lang, { name, source }) {
  if (!lang.image) return shellForReal(lang, { source });
  fs.mkdirSync(DIR, { recursive: true });
  const file = path.join(DIR, nameOf(lang, name));
  fs.writeFileSync(file, source);
  const env = { PATH: process.env.PATH, HOME: os.homedir(), PYTHONUTF8: "1", NO_COLOR: "1", TZ: "UTC" };
  const r = cp.spawnSync(lang.real, [file], { encoding: "utf8", cwd: DIR, env, timeout: 30000 });
  return plain(`${r.stdout}${r.stderr}[${r.status}]`, /"[^"]*\/lib\/(?=python3)/);
}

function simulator() {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const scripts = [...html.matchAll(/<script src="\.\/(js\/[^"]+)"/g)].map((m) => m[1]);
  const ctx = vm.createContext({
    console,
    Buffer,
    Date,
    Math,
    JSON,
    TextEncoder,
    TextDecoder,
    setTimeout,
    clearTimeout,
  });
  ctx.globalThis = ctx;
  for (const s of scripts.filter((f) => !f.startsWith("js/ui/")))
    vm.runInContext(fs.readFileSync(path.join(root, s), "utf8"), ctx, { filename: s });
  return ctx.IG;
}

let failed = 0;
const IG = record < 0 ? simulator() : null;
for (const [title, lang] of Object.entries(LANGUAGES)) {
  const at = path.join(__dirname, "programs", lang.file);
  const programs = parse(fs.readFileSync(at, "utf8"));
  if (record >= 0) {
    if (!lang.real || lang.real === "-") continue;
    const text = programs.map((p) => `=== ${p.name}\n${p.source}---\n${forReal(lang, p)}\n`);
    fs.writeFileSync(at, text.join("\n"));
    console.log(`${title}: ${programs.length} programs recorded with ${lang.real}`);
    continue;
  }
  const bad = [];
  const chosen = programs.filter((p) => !names.length || names.includes(p.name));
  for (const p of chosen) {
    IG.clock.offset = 0;
    const s = new IG.Session(IG.missions.find((m) => m.sandbox));
    const file = `${DIR}/${nameOf(lang, p.name)}`;
    s.shell.host.vfs.mkdirp(DIR, { owner: s.shell.user });
    s.shell.host.vfs.write(file, p.source, { owner: s.shell.user });
    const { text, call } = script(p.source);
    if (!lang.image) s.shell.host.vfs.write(file, text, { owner: s.shell.user });
    const line = `${lang.start} ${file} 2>/tmp/said; code=$?; cat /tmp/said; echo "[$code]"`;
    if (!lang.image) s.run(`cd ${DIR}`);
    const r = s.run(
      lang.image
        ? `docker run --rm -v ${DIR}:${DIR} -w ${DIR} ${lang.image} sh -c '${line}' 2>/dev/null`
        : `bash ${call}`,
    );
    const got = plain(r.res.out, /"[^"]*\/lib\/(?=python3)/).split("\n");
    const real = p.said.split("\n");
    const off = Array.from({ length: Math.max(got.length, real.length) }, (_, i) => i).filter(
      (i) => got[i] !== real[i],
    );
    if (!off.length) continue;
    bad.push(`${p.name}: ${off.length} of ${real.length} lines differ`);
    for (const i of off.slice(0, verbose ? 1e9 : 4))
      bad.push(`  ${i + 1} real: ${real[i]}`, `  ${i + 1} ours: ${got[i]}`);
  }
  const wrong = bad.filter((l) => !l.startsWith(" ")).length;
  failed += wrong;
  console.log(
    `${wrong ? "FAIL" : "PASS"}  ${title.padEnd(11)} ${chosen.length - wrong} of ${chosen.length} programs print what the real one prints`,
  );
  for (const l of bad) console.log(`      ${l}`);
}
process.exit(failed ? 1 : 0);
