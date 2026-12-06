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
// Docker networks (docker-04's world: db running, api stopped, both on the default bridge)
{
  const net = ["docker network create shop-net", "docker network connect shop-net db"];
  const cases = [
    ["bridge has no DNS", [], "docker exec db getent hosts api; echo $?", "2"],
    [
      "user network DNS",
      [...net, "docker network connect shop-net api", "docker start api"],
      "docker exec api getent hosts db | awk '{print $1}'",
      "172.18.0.2",
    ],
    [
      "ls id = create id",
      ["docker network create t1 > /tmp/id"],
      'docker network ls | grep -c "^$(cut -c1-12 /tmp/id) "',
      "1",
    ],
    [
      "run on a missing network",
      [],
      "docker run -d --name x --network nope nginx 2>&1 | head -1",
      "docker: Error response from daemon: network nope not found.",
    ],
    ["rm with active endpoints", net, "docker network rm shop-net 2>&1 | grep -c 'active endpoints'", "1"],
    [
      "rm a built-in",
      [],
      "docker network rm bridge 2>&1",
      "Error response from daemon: bridge is a pre-defined network and cannot be removed",
    ],
    [
      "inspect -f json",
      [],
      "docker inspect -f '{{json .NetworkSettings.Networks}}' db",
      '{"bridge":{"IPAddress":"172.17.0.2"}}',
    ],
    [
      "inspect -f range",
      net,
      "docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' db",
      "bridge shop-net",
    ],
    ["network inspect -f", net, "docker network inspect -f '{{range .Containers}}{{.Name}}{{end}}' shop-net", "db"],
    [
      "disconnect",
      [...net, "docker network disconnect shop-net db"],
      "docker network inspect -f '{{range .Containers}}{{.Name}}{{end}}' shop-net",
      "",
    ],
    ["connect twice", net, "docker network connect shop-net db 2>&1 | grep -c 'already exists'", "1"],
  ];
  for (const [name, setup, cmd, want] of cases) {
    IG.clock.offset = 0;
    const s = new IG.Session(IG.mission("docker-04"));
    for (const c of setup) s.run(c);
    const got = String(s.run(cmd).res.out).trim();
    const ok = got === want;
    if (!ok) failed++;
    console.log(
      `${ok ? "PASS" : "FAIL"}  docker network: ${name}${ok ? "" : ` (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`,
    );
  }
}
console.log(failed ? `\n${failed} mission(s) failed` : "\nAll missions solvable.");
process.exit(failed ? 1 : 0);
