#!/usr/bin/env node
/* What the terminal shows, typed line by line: the sessions in tests/terminal/ are played again and must look
 * the same. They were compared with real programs (Docker, Compose, PostgreSQL, Redis, npm, Go, gunicorn …)
 * when they were written; a change shows here as a difference to look at.
 *   # title            the file
 *   @ sandbox          the mission whose servers are used (without it: one Ubuntu server, one RHEL server);
 *                      @ ubuntu and @ rhel: root on a server with the accounts bob and alice (may use sudo);
 *                      @ ubuntu 20 10: with two more disks (GiB), /dev/nvme1n1 and /dev/nvme2n1
 *   ## title           a new session on fresh servers
 *   $ docker ps        typed; lines with > continue it, ^D and ^C are the keys, "docker lo<Tab>" is the Tab key,
 *                      (3 s) lets time pass
 *   text               what comes back; [root@web:/#] a new prompt; \$ and \>: a line that begins with $ or >
 * Usage: node tests/run-terminal.js [file or title …] [-v]
 *        node tests/run-terminal.js --record [file …]   writes down what the terminal shows now (read the diff!) */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const dir = path.join(__dirname, "terminal");
const args = process.argv.slice(2);
const verbose = args.includes("-v");
const record = args.includes("--record");
const wanted = args.filter((a) => !a.startsWith("-"));
const START = Date.parse("2026-04-01T09:00:00Z"); // time stands still between two lines: the answers never change

class Frozen extends Date {
  constructor(...a) {
    if (a.length) super(.../** @type {[any]} */ (a));
    else super(START);
  }
  static now() {
    return START;
  }
}
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const scripts = [...html.matchAll(/<script src="\.\/(js\/[^"]+)"/g)].map((m) => m[1]);
const ctx = vm.createContext({
  console,
  Buffer,
  Date: Frozen,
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
const IG = ctx.IG;
// the texts of kubectl explain and --help, which the browser fetches
for (const n of ["kube", "oc"]) IG.kubeDocs.use(n, JSON.parse(fs.readFileSync(path.join(root, `${n}.json`), "utf8")));

/** A terminal on fresh servers: what a line shows, and the prompt after it */
function terminal(place) {
  IG.clock.offset = 0;
  const server = /^(ubuntu|rhel)((?: \d+)*)$/.exec(place || "");
  if (server) return accounts(server[1], server[2].split(" ").filter(Boolean).map(Number));
  if (place) {
    const s = new IG.Session(IG.mission(place));
    return { shell: s.shell, type: (line) => s.run(line).res };
  }
  const w = new IG.World();
  w.addHost("srv1", { user: "ubuntu", ip: "10.0.1.40" });
  w.addHost("rhel1", { os: "rhel", user: "ec2-user", ip: "10.0.1.50" });
  const shell = new IG.Shell(w);
  return { shell, type: (line) => shell.exec(line) };
}

/** A server like the real ones (Ubuntu 22.04, Rocky Linux 9) that the answers about accounts and files came from. */
function accounts(os, sizes) {
  const w = new IG.World();
  const disks = sizes.map((sizeGiB, i) => ({ name: `nvme${i + 1}n1`, sizeGiB }));
  const h = w.addHost("web1", { os, user: "bob", ip: "10.0.1.40", disks });
  delete h.users.bob;
  delete h.groups.bob;
  for (const g of Object.values(h.groups)) g.members.delete("bob");
  for (const p of ["/home/bob", "/etc/sudoers.d/90-cloud-init-users"]) if (h.vfs.exists(p)) h.vfs.remove(p, true);
  const password = (text) => IG.crypt(text, IG.cryptSalt(os === "ubuntu" ? "y" : "6"));
  h.addUser("bob", { uid: 1000, password: password("bob-pass-1"), shell: "/bin/bash" });
  const groups = [os === "ubuntu" ? "sudo" : "wheel"];
  h.addUser("alice", { uid: 1001, password: password("alice-pass-1"), shell: "/bin/bash", groups });
  h.syncAccounts();
  const shell = new IG.Shell(w);
  shell.login(h, "root");
  shell.frame.cwd = "/";
  shell.columns = 80;
  return { shell, type: (line) => shell.exec(line) };
}

const KEYS = { "^D": "\x04", "^C": "\x03" };
function play({ place, lines }) {
  const t = terminal(place);
  let prompt = t.shell.prompt();
  const shown = [];
  for (const line of lines) {
    const out = [];
    if (/<Tab>$/.test(line)) {
      const r = t.shell.complete(line.replace(/<Tab>$/, ""));
      out.push(r.line, ...(r.options.length ? [`  ${r.options.join("  ")}`] : []));
    } else {
      const [, wait] = /^\((\d+) s\)$/.exec(line) || [];
      if (wait) IG.clock.offset += Number(wait) * 1000;
      const r = !wait ? t.type(KEYS[line] || line) : t.shell.overdue() ? t.shell.late() : {};
      const text = String(r.out || "")
        .replace(/\x1b\[[\d;]*[mK]/g, "")
        .replace(/[^\P{Cc}\t\n]/gu, (c) => `^${String.fromCharCode(c.charCodeAt(0) ^ 64)}`);
      if (text) out.push(...text.replace(/\n$/, "").split("\n"));
      const now = t.shell.prompt();
      if (now !== prompt) out.push(`[${now}]`);
      prompt = now;
    }
    shown.push(out.map((l) => l.replace(/[ \t]+$/, "")));
  }
  return shown;
}

// a line of an answer that would read as something typed gets a \ in front
const TYPED = /^\\*(\$|>|##)( |$)/;
const marked = (l, k) => (TYPED.test(l) && (k === 0 || !l.startsWith(">")) ? `\\${l}` : l);
const plain = (l) => (l.startsWith("\\") && TYPED.test(l) ? l.slice(1) : l);

/** The sessions of a file: {title, place, lines, shown} */
function parse(text) {
  const sessions = [];
  let place = "";
  let head = "";
  for (const l of text.split("\n")) {
    const now = sessions[sessions.length - 1];
    if (l.startsWith("# ") && !sessions.length) head += `${l}\n`;
    else if (l.startsWith("@ ") && !sessions.length) {
      place = l.slice(2);
      head += `${l}\n`;
    } else if (l.startsWith("## ")) sessions.push({ title: l.slice(3), place, lines: [], shown: [] });
    else if ((l === "$" || l.startsWith("$ ")) && now) {
      now.lines.push(l.slice(2));
      now.shown.push([]);
    } else if (/^>( |$)/.test(l) && now && now.shown.length && !now.shown[now.shown.length - 1].length)
      now.lines[now.lines.length - 1] += `\n${l.slice(2)}`;
    else if (now && now.shown.length) now.shown[now.shown.length - 1].push(plain(l));
  }
  // the empty line between two sessions belongs to neither
  for (const s of sessions) {
    const last = s.shown[s.shown.length - 1];
    while (last && last.length && !last[last.length - 1]) last.pop();
  }
  return { head, sessions };
}
const written = ({ head, sessions }) =>
  `${head}${sessions
    .map(
      (s) =>
        `\n## ${s.title}\n${s.lines
          .map((l, i) =>
            [`$ ${l.split("\n").join("\n> ").replace(/^> $/gm, ">")}`.trimEnd(), ...s.shown[i].map(marked)].join("\n"),
          )
          .join("\n")
          .replace(/\n+$/, "")}\n`,
    )
    .join("")}`;

let failed = 0;
for (const file of fs.readdirSync(dir).sort()) {
  const name = file.replace(/\.txt$/, "");
  const at = path.join(dir, file);
  const all = parse(fs.readFileSync(at, "utf8"));
  const some = all.sessions.filter((s) => !wanted.length || wanted.some((w) => w === name || s.title.includes(w)));
  if (!some.length) continue;
  const bad = [];
  let lines = 0;
  for (const s of some) {
    const shown = play(s);
    lines += s.lines.length;
    if (record) {
      s.shown = shown;
      continue;
    }
    // the last answer of a session is compared without the empty lines at its end
    const last = shown[shown.length - 1];
    while (last && last.length && !last[last.length - 1]) last.pop();
    const off = s.lines.map((_, i) => i).filter((i) => s.shown[i].join("\n") !== shown[i].join("\n"));
    for (const i of off) {
      bad.push(`${s.title}: $ ${s.lines[i].split("\n")[0]}`);
      const n = Math.max(s.shown[i].length, shown[i].length);
      const lines = Array.from({ length: n }, (_, k) => k).filter((k) => s.shown[i][k] !== shown[i][k]);
      for (const k of lines.slice(0, verbose ? 1e9 : 3))
        bad.push(`  before: ${s.shown[i][k] ?? "(nothing)"}`, `  now:    ${shown[i][k] ?? "(nothing)"}`);
    }
  }
  if (record) {
    fs.writeFileSync(at, written(all));
    console.log(`${name}: ${some.length} sessions, ${lines} lines typed`);
    continue;
  }
  const wrong = bad.filter((l) => !l.startsWith("  ")).length;
  failed += wrong;
  console.log(`${wrong ? "FAIL" : "PASS"}  ${name.padEnd(12)} ${some.length} sessions, ${lines} lines typed`);
  for (const l of verbose ? bad : bad.slice(0, 40)) console.log(`      ${l}`);
}
process.exit(failed ? 1 : 0);
