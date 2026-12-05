#!/usr/bin/env node
/* Plays every mission's reference solution against the simulator and checks that
 * (1) no objective is complete before playing, and (2) every objective completes.
 * Usage: node tests/run-solutions.js [missionId] [-v]  */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const scripts = [...html.matchAll(/<script src="\.\/(js\/[^"]+)"/g)]
  .map((m) => m[1])
  .filter((s) => !s.startsWith("js/ui/"));

const ctx = vm.createContext({ console, Buffer, Date, Math, JSON, setTimeout, clearTimeout });
ctx.globalThis = ctx;
for (const s of scripts) vm.runInContext(fs.readFileSync(path.join(root, s), "utf8"), ctx, { filename: s });
const IG = ctx.IG;

const args = process.argv.slice(2);
const verbose = args.includes("-v");
const only = args.find((a) => !a.startsWith("-"));
let failed = 0;

for (const m of IG.missions) {
  if (only && m.id !== only) continue;
  IG.clock.offset = 0;
  const s = new IG.Session(m);
  s.evaluate();
  // every directory of the starting world can be entered by its owner (a file's mode once leaked
  // into the directories made for it, e.g. 644 on /opt/inventory/bin)
  const shut = Object.values(s.world.hosts).flatMap((h) =>
    [...h.vfs.nodes].filter(([, n]) => n.type === "d" && !(n.mode & 0o100)).map(([p]) => `${h.name}:${p}`),
  );
  const early = s.done.map((d, i) => (d ? i + 1 : 0)).filter(Boolean);
  const log = [];
  for (const step of m.solution || []) {
    IG.clock.offset += 15000; // let transient states (ContainerCreating, ErrImagePull) settle
    const cmd = typeof step === "function" ? step(s.world) : step;
    const r = s.run(cmd);
    log.push(`$ ${cmd}\n${r.res.out}${r.res.code ? `\n[exit ${r.res.code}]` : ""}`);
  }
  const ok = (m.sandbox ? true : s.completed && !early.length) && !shut.length;
  if (!ok) failed++;
  const mark = ok ? "PASS" : "FAIL";
  console.log(
    `${mark}  ${m.id.padEnd(10)} ${m.title}${early.length ? `  (already done at start: ${early})` : ""}${!m.sandbox && !s.completed ? `  (incomplete: ${s.done.map((d, i) => (d ? "" : i + 1)).filter(Boolean)})` : ""}${shut.length ? `  (directories without x: ${shut.join(" ")})` : ""}`,
  );
  if (!ok || verbose) console.log(log.map((l) => "    " + l.replace(/\n/g, "\n    ")).join("\n"));
}
// portal.json: the missions the site list (Home Page) offers on CoreLab's card. They must exist,
// be open from the start (first of their track) and keep the title the card shows.
if (!only) {
  const card = JSON.parse(fs.readFileSync(path.join(root, "portal.json"), "utf8"));
  for (const [said, href] of card.items) {
    const text = typeof said === "string" ? said : said.ja; // the other languages: tests/run-i18n.js
    const m = IG.mission((href.match(/^\/#\/play\/([\w-]+)$/) || [])[1]);
    const ok = !!m && m.order === 1 && text.startsWith(m.title);
    if (!ok) failed++;
    console.log(`${ok ? "PASS" : "FAIL"}  portal.json ${text} -> ${href}`);
  }
}
// The home page's lead says how many missions there are: keep it in step with the missions
if (!only) {
  const n = IG.missions.filter((m) => !m.sandbox).length;
  const ok = html.includes(`ミッションは ${n} 本`);
  if (!ok) failed++;
  console.log(
    `${ok ? "PASS" : "FAIL"}  index.html says ${n} missions${ok ? "" : " (update the lead and its translations)"}`,
  );
}
// Clearing every mission gives the データセンター完成 badge (the free lab, never cleared, does not count)
if (!only) {
  const p = new IG.Progress(null);
  for (const m of IG.missions.filter((x) => !x.sandbox))
    p.record(m, { stars: 3, time: 1, hints: 0, xp: m.xp, fast: true });
  const ok =
    p.data.badges.includes("all") &&
    Object.keys(IG.badges).every(
      (b) => p.data.badges.includes(b) || !/^(all|first|flawless|speed|basics|docker|harbor|k8s|ocp|aws)$/.test(b),
    );
  if (!ok) failed++;
  console.log(
    `${ok ? "PASS" : "FAIL"}  badges: clearing every mission gives every mission badge (${p.data.badges.join(" ")})`,
  );
}
// OpenShift Routes and TLS (ocp-03's world): what http and https get for each insecureEdgeTerminationPolicy,
// and curl -L / wget following the redirect
if (!only) {
  const H = "store-store.apps.ocp.lab.local";
  const cases = [
    ["no TLS: https", [], `curl -s -o /dev/null -w "%{http_code}" https://${H}/`, "503"],
    ["no TLS: http", [], `curl -s -o /dev/null -w "%{http_code}" http://${H}/`, "200"],
    [
      "edge, None: http",
      ["oc delete route store", "oc create route edge store --service=store"],
      `curl -s -o /dev/null -w "%{http_code}" http://${H}/`,
      "503",
    ],
    [
      "edge, Redirect: Location",
      ["oc delete route store", "oc create route edge store --service=store --insecure-policy=Redirect"],
      `curl -sI http://${H}/ | grep Location`,
      `Location: https://${H}/`,
    ],
    [
      "edge, Redirect: curl -L",
      ["oc delete route store", "oc create route edge store --service=store --insecure-policy=Redirect"],
      `curl -sL -o /dev/null -w "%{http_code}" http://${H}/`,
      "200",
    ],
    [
      "edge, Redirect: wget",
      ["oc delete route store", "oc create route edge store --service=store --insecure-policy=Redirect"],
      `wget -qO - http://${H}/ | grep -c CoreLab`,
      "1",
    ],
    [
      "edge, Allow: http",
      ["oc delete route store", "oc create route edge store --service=store --insecure-policy=Allow"],
      `curl -s -o /dev/null -w "%{http_code}" http://${H}/`,
      "200",
    ],
    [
      "get route column",
      [
        'oc patch route store -p \'{"spec":{"tls":{"termination":"edge","insecureEdgeTerminationPolicy":"Redirect"}}}\'',
      ],
      "oc get route store --no-headers | awk '{print $5}'",
      "edge/Redirect",
    ],
  ];
  for (const [name, setup, cmd, want] of cases) {
    IG.clock.offset = 0;
    const s = new IG.Session(IG.mission("ocp-03"));
    for (const c of setup) s.run(c);
    IG.clock.offset += 15000;
    const got = String(s.run(cmd).res.out).trim();
    const ok = got === want;
    if (!ok) failed++;
    console.log(
      `${ok ? "PASS" : "FAIL"}  route tls: ${name}${ok ? "" : ` (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`,
    );
  }
}
console.log(failed ? `\n${failed} mission(s) failed` : "\nAll missions solvable.");
process.exit(failed ? 1 : 0);
