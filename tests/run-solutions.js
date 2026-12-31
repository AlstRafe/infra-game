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

const ctx = vm.createContext({ console, Buffer, Date, Math, JSON, TextEncoder, TextDecoder, setTimeout, clearTimeout });
ctx.globalThis = ctx;
for (const s of scripts) vm.runInContext(fs.readFileSync(path.join(root, s), "utf8"), ctx, { filename: s });
// the texts of kubectl explain and --help, which the browser fetches
for (const n of ["kube", "oc"])
  ctx.IG.kubeDocs.use(n, JSON.parse(fs.readFileSync(path.join(root, `${n}.json`), "utf8")));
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
  // what the servers' logs tell happened in the last days: a date written into a mission is older every day
  const now = s.world.now();
  const told = Object.values(s.world.hosts).flatMap((h) => [
    ...Object.values(h.journal)
      .flat()
      .map((l) => [l, IG.util.stampTime(l, now)]),
    ...[...h.vfs.nodes]
      .filter(([p, n]) => p.startsWith("/var/log/") && typeof n.content === "string")
      .flatMap(([, n]) => n.content.split("\n"))
      .map((l) => [
        l,
        Date.parse(
          `${(/^20\d\d[-/]\d\d[-/]\d\d[T ]\d\d:\d\d:\d\d/.exec(l) || [""])[0].replace(/\//g, "-").replace(" ", "T")}Z`,
        ),
      ]),
  ]);
  const stale = told.filter(([, t]) => t < now - 2 * 86400e3 || t > now + 60e3).map(([l]) => l);
  const log = [];
  for (const step of m.solution || []) {
    IG.clock.offset += 15000; // let transient states (ContainerCreating, ErrImagePull) settle
    const cmd = typeof step === "function" ? step(s.world) : step;
    const r = s.run(cmd);
    log.push(`$ ${cmd}\n${r.res.out}${r.res.code ? `\n[exit ${r.res.code}]` : ""}`);
  }
  const ok = (m.sandbox ? true : s.completed && !early.length) && !shut.length && !stale.length;
  if (!ok) failed++;
  const mark = ok ? "PASS" : "FAIL";
  console.log(
    `${mark}  ${m.id.padEnd(10)} ${m.title}${early.length ? `  (already done at start: ${early})` : ""}${!m.sandbox && !s.completed ? `  (incomplete: ${s.done.map((d, i) => (d ? "" : i + 1)).filter(Boolean)})` : ""}${shut.length ? `  (directories without x: ${shut.join(" ")})` : ""}${stale.length ? `  (not of these days: ${stale.join(" / ")})` : ""}`,
  );
  if (!ok || verbose) console.log(log.map((l) => "    " + l.replace(/\n/g, "\n    ")).join("\n"));
}
// The fault-injection drill (missions/chaos.js): every fault is solvable, none is done at the start, and
// a fix that does not survive a reboot (start without enable) does not clear the last objective
if (!only || only === "basics-09") {
  const m = IG.mission("basics-09");
  for (let k = 0; k < IG.chaosFaults.length; k++) {
    IG.chaosFault = k;
    IG.clock.offset = 0;
    const s = new IG.Session(m);
    s.evaluate();
    const early = s.done.some(Boolean);
    for (const st of m.solution) {
      IG.clock.offset += 15000;
      s.run(typeof st === "function" ? st(s.world) : st);
    }
    const ok = !early && s.completed;
    if (!ok) failed++;
    console.log(`${ok ? "PASS" : "FAIL"}  chaos      ${IG.chaosFaults[k]}${early ? " (done at start)" : ""}`);
  }
  IG.chaosFault = 0; // stopped: start only, then reboot
  IG.clock.offset = 0;
  const s = new IG.Session(m);
  for (const c of [
    "curl -I http://web-09/",
    "ssh web-09",
    "systemctl status nginx",
    "sudo systemctl start nginx",
    "exit",
    "curl -I http://web-09/",
    "ssh web-09",
    "sudo reboot",
    "curl -I http://web-09/",
  ]) {
    IG.clock.offset += 15000;
    s.run(c);
  }
  if (!s.done[2] || s.done[3]) {
    failed++;
    console.log(`FAIL  chaos      start without enable cleared the reboot objective ${JSON.stringify(s.done)}`);
  } else console.log("PASS  chaos      start without enable does not survive the reboot");
  IG.chaosFault = undefined;
}
// 巻き戻し and the last hint stage: half the solution, a stray command undone, then the rest must still
// clear the mission; every objective has model-answer steps (Session.answerFor)
if (!only || only === "rewind") {
  let bad = 0;
  for (const m of IG.missions) {
    if (m.sandbox) continue;
    IG.clock.offset = 0;
    let s = new IG.Session(m);
    const steps = m.objectives.map((_, i) => s.answerFor(i));
    if (steps.some((a) => !a || !a.length)) {
      bad++;
      console.log(`FAIL  answer     ${m.id}: an objective without answer steps`);
    }
    const sol = m.solution || [];
    const half = Math.max(1, Math.floor(sol.length / 2));
    const play = (k) => {
      IG.clock.offset += 15000;
      const st = sol[k];
      s.run(typeof st === "function" ? st(s.world) : st);
    };
    for (let k = 0; k < half; k++) play(k);
    IG.clock.offset += 15000;
    s.run("rm -rf ~/* 2>/dev/null; echo gone > /tmp/stray");
    const r = s.rewind();
    if (!r || r.undone !== "rm -rf ~/* 2>/dev/null; echo gone > /tmp/stray" || r.session.rewinds !== 1) {
      bad++;
      console.log(`FAIL  rewind     ${m.id}: ${r ? r.undone : "no rewind"}`);
      continue;
    }
    s = r.session;
    if (s.world.hosts.bastion && s.world.hosts.bastion.vfs.exists("/tmp/stray")) {
      bad++;
      console.log(`FAIL  rewind     ${m.id}: the undone command's file is still there`);
    }
    for (let k = half; k < sol.length; k++) play(k);
    if (!s.completed || !s.result.rewound) {
      bad++;
      console.log(`FAIL  rewind     ${m.id}: not solvable after 巻き戻し`);
    }
  }
  // a file saved in the editor is saved again when the session is played back
  IG.clock.offset = 0;
  const box = new IG.Session(IG.missions.find((m) => m.sandbox));
  const ed = box.run("vi notes.txt").res.editor;
  box.saveFile(ed, "kept\n");
  box.run("ls");
  const back = box.rewind().session;
  if (back.run("cat notes.txt").res.out !== "kept") {
    bad++;
    console.log("FAIL  rewind     the editor's save was lost");
  }
  // … and so are the answers to questions, an editor that a script waits for, a question whose time is over
  const asked = new IG.Session(IG.mission("sandbox"));
  asked.run("read -p 'Name? ' name; export EDITOR=vi; crontab -e; crontab -l | wc -l; echo \"$name\" > /tmp/name");
  const list = asked.run("Alice").res.editor;
  asked.saveFile(list, "0 3 * * * /usr/bin/true\n");
  const counted = asked.closeEditor().res.out;
  asked.run("sudo passwd operator");
  asked.run("Training2026");
  asked.run("Training2026");
  asked.run("read -t 5 -p 'Go on? ' yes; echo $? >> /tmp/name");
  const early = asked.shell.overdue();
  IG.clock.offset += 5000;
  const over = asked.shell.overdue() && asked.timeUp().res.out;
  asked.run("rm /tmp/name");
  const again = asked.rewind().session;
  const kept = again.run("cat /tmp/name; crontab -l; sudo passwd -S operator | cut -c1-10; echo $name").res.out;
  if (
    !/\n1$/.test(counted) ||
    early ||
    over === false ||
    kept !== "Alice\n142\n0 3 * * * /usr/bin/true\noperator P\nAlice"
  ) {
    bad++;
    console.log(`FAIL  rewind     questions and answers: ${JSON.stringify([counted, early, over, kept])}`);
  }
  if (bad) failed += bad;
  else console.log("PASS  rewind     every mission solvable after 巻き戻し; answer steps for every objective");
  // what is played again gets the same ids, process numbers, random names and times
  const first = new IG.Session(IG.mission("sandbox"));
  for (const line of [
    "docker run -d alpine sleep 100",
    "sleep 100 & mktemp; echo $RANDOM > /tmp/dice; uuidgen > /tmp/id",
    "kubectl run web --image=nginx; sleep 30; kubectl create deployment api --image=nginx",
    "openssl rand -hex 8 > /tmp/key; sleep 40; date +%s > /tmp/when",
  ])
    first.run(line);
  first.run("sleep 60");
  const look = "docker ps -aq; ls /tmp; cat /tmp/dice /tmp/id /tmp/key /tmp/when; kubectl get pods -o name";
  const seen = (s) => (s.shell.exec("true"), s.shell.exec(look).out); // the first line tells of jobs that have ended
  const [then, before] = [IG.clock.offset, seen(first)];
  const now = seen(first.rewind().session);
  if (now !== before || IG.clock.offset !== then) {
    failed++;
    console.log(`FAIL  rewind     other ids or times after 巻き戻し\n--- before\n${before}\n--- now\n${now}`);
  } else console.log("PASS  rewind     the same ids, process numbers and times after 巻き戻し");
}
// Tab: options from the manual page / examples, subcommands from the examples
if (!only || only === "tab") {
  IG.clock.offset = 0;
  const sh = new IG.Session(IG.missions.find((m) => m.sandbox)).shell;
  const cases = [
    ["ls --a", (r) => r.line === "ls --all "],
    ["firewall-cmd --rel", (r) => r.line === "firewall-cmd --reload "],
    ["ip ", (r) => ["addr", "link", "route"].every((o) => r.options.includes(o))],
    ["kubectl get pods --show-l", (r) => r.line === "kubectl get pods --show-labels "],
    ["df -", (r) => r.options.includes("-h") && !r.options.includes("-hT")],
    ["sudo syst", (r) => r.options.includes("systemctl")],
  ];
  for (const [line, ok] of cases) {
    const r = sh.complete(line);
    if (!ok(r)) {
      failed++;
      console.log(`FAIL  tab        ${JSON.stringify(line)} → ${JSON.stringify(r)}`);
    }
  }
  console.log("PASS  tab        options and subcommands");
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
      "docker run -d --name x1 --network nope nginx 2>&1 | grep 'Error response'",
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
      "docker inspect -f '{{json .NetworkSettings.Networks}}' db | jq -c '[keys, .bridge.IPAddress]'",
      '[["bridge"],"172.17.0.2"]',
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
