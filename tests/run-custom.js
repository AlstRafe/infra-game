#!/usr/bin/env node
/* Regression tests for missions written in the mission editor (js/game/custom.js) and the sync code /
 * solution comparison client (js/game/cloud.js): what is kept of a mission, its checks, the share
 * link, merging two devices' missions, the command names sent (never arguments), and a sync between
 * two devices against an in-memory stand-in for the Home Page server (homepage/corelab.py there).
 * Usage: node tests/run-custom.js [-v] */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const zlib = require("zlib");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const scripts = [...html.matchAll(/<script src="\.\/(js\/[^"]+)"/g)]
  .map((m) => m[1])
  .filter((s) => !s.startsWith("js/ui/"));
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
  Blob,
  Response,
  CompressionStream,
  DecompressionStream,
  URL,
  btoa,
  atob,
  Uint8Array,
});
ctx.globalThis = ctx;
for (const s of scripts) vm.runInContext(fs.readFileSync(path.join(root, s), "utf8"), ctx, { filename: s });
const IG = ctx.IG;
const C = IG.custom;
const verbose = process.argv.includes("-v");
let pass = 0,
  fail = 0;
function ok(name, cond, detail = "") {
  if (cond) pass++;
  else fail++;
  if (!cond || verbose) console.log(`${cond ? "ok  " : "FAIL"} ${name}${cond ? "" : "  " + detail}`);
}
function memory() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

const SPEC = {
  title: "夜間バッチが止まった",
  story: "cron が止まっている。\n\nメモを読んで直す。",
  host: "lab-ubuntu",
  files: [
    { path: "/home/ubuntu/memo.txt", text: "cron を動かして、/tmp/broken を消す" },
    { path: "/home/ubuntu/../etc/passwd", text: "x" },
    { path: "relative.txt", text: "x" },
  ],
  setup: "ssh lab-ubuntu sudo systemctl stop cron\nssh lab-ubuntu touch /tmp/broken\nthis-command-does-not-exist",
  objectives: [
    { title: "メモを読む", kind: "ran", text: "memo.txt" },
    { title: "cron を動かす", kind: "active", host: "lab-ubuntu", target: "cron" },
    { title: "壊れた印を消す", kind: "nofile", host: "lab-ubuntu", target: "/tmp/broken" },
    { title: "報告する", kind: "file", host: "bastion", target: "/home/operator/report.txt", text: "fixed" },
  ],
  solution: [
    "ssh lab-ubuntu cat memo.txt",
    "ssh lab-ubuntu sudo systemctl start cron",
    "ssh lab-ubuntu rm /tmp/broken",
    "echo fixed > ~/report.txt",
  ],
  par: 300,
};

(async () => {
  /* ---- what is kept */
  const s = C.clean(SPEC);
  ok("only absolute paths without .. are kept", s.files.length === 1 && s.files[0].path === "/home/ubuntu/memo.txt");
  ok("setup lines", s.setup.length === 3);
  ok("an id is given", /^my-[0-9a-z]{8}$/.test(s.id));
  ok("no problems", C.problems(s).length === 0, JSON.stringify(C.problems(s)));
  const bad = C.clean({
    objectives: [{ kind: "nofile", target: "x" }, { kind: "active", target: "a b" }, { kind: "evil" }],
  });
  ok("problems are found", C.problems(bad).length === 7, JSON.stringify(C.problems(bad)));
  ok("unknown kinds become ran", bad.objectives[2].kind === "ran");
  ok("unknown hosts become bastion", C.clean({ host: "prod-db" }).host === "bastion");
  const huge = C.clean({ title: "x".repeat(500), objectives: Array(30).fill({ title: "t", text: "a" }) });
  ok("limits", huge.title.length === 80 && huge.objectives.length === 10);
  ok("not an object", C.clean(null).objectives.length === 0 && C.clean([1]).files.length === 0);

  /* ---- played: the reference answer clears every objective, nothing is cleared before */
  const m = C.toMission(s);
  const sess = new IG.Session(m);
  ok("not cleared at the start", sess.evaluate().length === 0);
  ok("the setup ran", sess.world.hosts["lab-ubuntu"].svcState("cron") !== "active");
  for (const line of m.solution) sess.run(line);
  ok("the answer clears it", sess.completed, JSON.stringify(sess.done) + " " + sess.lines.join(" | "));
  ok("no XP", m.xp === 0 && m.custom === true);
  ok(
    "details",
    m.objectives
      .map((o) => o.detail)
      .join("|")
      .includes("/tmp/broken (lab-ubuntu)"),
  );
  const ans = new IG.Session(m).answerFor(1);
  ok("staged answers work", Array.isArray(ans) && ans.join(" ").includes("start cron"), JSON.stringify(ans));

  /* ---- share links */
  const link = await C.encode(s);
  ok("a link is compressed", link.startsWith("z") && link.length < JSON.stringify(s).length);
  const back = await C.decode(link);
  ok("a link reads back", back && back.title === s.title && back.objectives.length === 4 && back.updated === 0);
  for (const junk of [
    "",
    "x",
    "z!!!",
    "zAAAA",
    "j" + Buffer.from("[1,2]").toString("base64url"),
    "z" + "A".repeat(300000),
  ])
    ok(
      `junk link ${junk.slice(0, 8)} is refused`,
      (await C.decode(junk)) === null || (await C.decode(junk)).objectives.length === 0,
    );

  /* a short link that unpacks into 40 MB: read no further than the limit */
  let unpacked = 0;
  ctx.DecompressionStream = class {
    constructor(kind) {
      const real = new DecompressionStream(kind);
      const count = new TransformStream({
        transform(chunk, to) {
          unpacked += chunk.length;
          to.enqueue(chunk);
        },
      });
      this.writable = real.writable;
      this.readable = real.readable.pipeThrough(count);
    }
  };
  const bomb = "z" + zlib.deflateRawSync(Buffer.alloc(4e7, " ")).toString("base64url");
  ok("a huge link is refused", bomb.length < 200000 && (await C.decode(bomb)) === null, `${bomb.length}`);
  ok("a huge link is not unpacked", unpacked > 400000 && unpacked < 4e6, `${unpacked} bytes`);
  ctx.DecompressionStream = DecompressionStream;

  /* ---- kept in the browser, merged from another device */
  const a = new C.Store(memory()),
    b = new C.Store(memory());
  const one = a.put(s);
  ok("saved", a.list.length === 1 && IG.custom.Store && one.updated > 0);
  const store2 = new C.Store(a.storage);
  ok("read again", store2.get(one.id).title === s.title);
  IG.customStore = a;
  ok("IG.mission finds it", IG.mission(one.id) && IG.mission(one.id).custom === true);
  IG.customStore = null;
  b.merge(a.list);
  ok("merged in", b.get(one.id));
  const older = Object.assign({}, one, { title: "old", updated: one.updated - 1000 });
  ok("an older copy does not win", b.merge([older]) === 0 && b.get(one.id).title === s.title);
  ok("broken storage", new C.Store({ getItem: () => "{not json", setItem() {} }).list.length === 0);

  /* ---- command names sent for the comparison */
  const r = IG.cloud.route([
    "ls -la",
    "ls",
    "sudo systemctl restart nginx",
    "kubectl get pods -n prod",
    "kubectl get svc",
    "Password123",
    "select * from users;",
    "FOO=1 /usr/bin/curl http://x",
    "echo hunter2",
  ]);
  ok(
    "names only",
    JSON.stringify(r) === JSON.stringify(["ls", "systemctl restart", "kubectl get", "curl"]),
    JSON.stringify(r),
  );

  /* ---- sync between two devices through a stand-in server */
  const server = new Map();
  let n = 0;
  ctx.location = { href: "https://example.test/infra/" };
  ctx.fetch = async (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null;
    const reply = (status, data) => new Response(JSON.stringify(data), { status });
    if (!String(url).startsWith("https://example.test/_corelab/")) return reply(404, {});
    if (body.op === "new") {
      const code = ("ABCDEFGHJKMN" + ++n).slice(-12).replace(/1/g, "2");
      server.set(code, body.data);
      return reply(200, { code });
    }
    if (!server.has(body.code)) return reply(404, { error: "missing" });
    if (body.op === "get") return reply(200, { data: JSON.parse(JSON.stringify(server.get(body.code))) });
    if (body.op === "put") server.set(body.code, body.data);
    if (body.op === "drop") server.delete(body.code);
    return reply(200, {});
  };
  const store1 = memory(),
    store2b = memory();
  const p1 = new IG.Progress(store1),
    p2 = new IG.Progress(store2b);
  const c1 = new C.Store(store1),
    c2 = new C.Store(store2b);
  const basics = IG.mission("basics-01");
  p1.record(basics, { stars: 3, xp: 100, time: 60, hints: 0 });
  c2.put(Object.assign(C.clean(SPEC), { title: "device 2" }));
  const s1 = new IG.cloud.Sync(store1, p1, c1),
    s2 = new IG.cloud.Sync(store2b, p2, c2);
  const code = await s1.create();
  ok("a code is made", IG.cloud.CODE.test(code) && s1.code === code);
  const joined = await s2.join(IG.cloud.show(code).toLowerCase());
  ok("joined with a typed code", s2.code === code && joined.added === 0);
  ok("device 2 has device 1's clear", p2.cleared("basics-01"));
  await s1.now();
  ok(
    "device 1 has device 2's mission",
    c1.list.some((x) => x.title === "device 2"),
  );
  let err = null;
  await s2.join("short").catch((e) => (err = e));
  ok("a bad code is refused", err && err.kind === "format");
  await s1.drop();
  ok("dropped", !s1.code && !server.has(code));
  err = null;
  await s2.now().catch((e) => (err = e));
  ok("the other device hears it is gone", err && err.kind === "missing");
  ctx.fetch = async () => new Response("<html>", { status: 404 });
  err = null;
  await new IG.cloud.Sync(memory(), p1, c1).create().catch((e) => (err = e));
  ok("a static copy of CoreLab says it cannot sync", err && err.kind === "offline");

  console.log(`${fail ? "FAIL" : "PASS"}  custom missions and sync: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
