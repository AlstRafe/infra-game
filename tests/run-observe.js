#!/usr/bin/env node
/* Regression tests for the lab's monitoring and the mission screen's map: the PromQL subset and the
 * Prometheus HTTP API (sim/monitor.js), curl's URL globbing / -G / --data-urlencode, promtool, the
 * alert rules, and the network map drawn from a world (ui/observe.js, its DOM-free part).
 * Each case runs in a fresh world: a bastion, two Ubuntu hosts (web1 with nginx, db1 with a failed
 * service and a nearly full disk) and a Kubernetes cluster with one Deployment behind a Service.
 * Usage: node tests/run-observe.js [filter] [-v] */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const scripts = [...html.matchAll(/<script src="\.\/(js\/[^"]+)"/g)]
  .map((m) => m[1])
  .filter((s) => !s.startsWith("js/ui/") && !s.startsWith("js/game/missions/"))
  .concat(["js/ui/observe.js"]);
const ctx = vm.createContext({ console, Buffer, Date, Math, JSON, TextEncoder, TextDecoder, setTimeout, clearTimeout });
ctx.globalThis = ctx;
for (const s of scripts) vm.runInContext(fs.readFileSync(path.join(root, s), "utf8"), ctx, { filename: s });
const IG = ctx.IG;
const args = process.argv.slice(2);
const verbose = args.includes("-v");
const filter = args.find((a) => !a.startsWith("-"));
const P = "http://prometheus:9090";

function fresh() {
  IG.clock.offset = 0;
  const w = new IG.World();
  w.bootstrap = true;
  w.addHost("web1", { user: "ubuntu", ip: "10.0.1.81", pkgs: ["nginx"], services: { nginx: "active", ssh: "active" } });
  w.addHost("db1", {
    user: "ubuntu",
    ip: "10.0.1.82",
    diskGiB: 10,
    baseUsedGiB: 9.5,
    services: { postgresql: "failed", ssh: "active" },
  });
  w.features.add("k8s");
  const c = IG.build.cluster(w, {
    name: "lab",
    server: "https://10.0.0.10:6443",
    ns: "default",
    nodes: [{ name: "n1" }],
  });
  IG.build.apply(
    c,
    IG.build.deploy("web", "default", { image: "nginx:1.27", replicas: 2, port: 80 }),
    IG.build.svc("web", "default", { port: 80 }),
  );
  w.reconcile();
  w.bootstrap = false;
  w.monitor = new IG.Monitor(w);
  w.monitor.start();
  IG.clock.offset = 60e3; // past ContainerCreating
  w.reconcile();
  const sh = new IG.Shell(w);
  return { w, sh };
}
const run = (sh, line) => {
  const r = sh.exec(line);
  const text = (r.chunks || []).map((c) => c.text).join("");
  return { code: r.code, out: text.replace(/\x1b\[[\d;]*m/g, "") };
};
const q = (expr) => `promtool query instant ${P} '${expr}'`;

/* [name, commands (last one is checked), expected (string | RegExp | fn | {re, out, code}), extra check(w)] */
const CASES = [
  // ---- the API through curl
  ["healthy", ["curl -s prometheus:9090/-/healthy"], "Prometheus Server is Healthy."],
  ["root redirects", ["curl -sI prometheus:9090/"], /302[\s\S]*Location: http:\/\/prometheus:9090\/query/],
  ["https is refused", ["curl -s https://prometheus:9090/-/healthy 2>/dev/null; echo $?"], "35"],
  ["other port", ["curl -s prometheus:9091/ 2>/dev/null; echo $?"], "7"],
  ["pods cannot see it by this name", ["curl -s prometheus.lab.local:9090/-/healthy"], "Prometheus Server is Healthy."],
  ["dig answers", ["dig +short prometheus"], "10.0.2.40"],
  ["query up", ["curl -s 'prometheus:9090/api/v1/query?query=count(up)' | jq -r '.data.result[0].value[1]'"], "5"],
  [
    "query vector shape",
    ["curl -s 'prometheus:9090/api/v1/query?query=up' | jq -r '.status + \" \" + .data.resultType'"],
    "success vector",
  ],
  [
    "braces are curl's: removed",
    ["curl -s 'prometheus:9090/api/v1/query?query=up{job=\"node\"}' | jq -r .errorType"],
    "bad_data",
  ],
  [
    "brackets are curl's: bad range",
    ["curl -s 'prometheus:9090/api/v1/query?query=rate(up[5m])'"],
    { re: /curl: \(3\) bad range in URL position/, code: 3 },
  ],
  ["unmatched brace", ["curl -s 'prometheus:9090/x{a'"], { re: /unmatched brace/, code: 3 }],
  [
    "-g keeps them",
    ["curl -sg 'prometheus:9090/api/v1/query?query=up{job=\"node\"}' | jq '.data.result | length'"],
    "3",
  ],
  [
    "brace list = several URLs",
    ["curl -s 'prometheus:9090/-/{healthy,ready}'"],
    "Prometheus Server is Healthy.\nPrometheus Server is Ready.",
  ],
  [
    "-G --data-urlencode",
    [
      "curl -sG --data-urlencode 'query=sum(up{job=\"node\"})' prometheus:9090/api/v1/query | jq -r '.data.result[0].value[1]'",
    ],
    "3",
  ],
  [
    "form POST",
    ["curl -s --data-urlencode 'query=count(up)' prometheus:9090/api/v1/query | jq -r '.data.result[0].value[1]'"],
    "5",
  ],
  [
    "parse error is 400",
    ["curl -s -o /dev/null -w '%{http_code}' 'prometheus:9090/api/v1/query?query=up%20%3D%3D'"],
    "400",
  ],
  ["no query", ["curl -s prometheus:9090/api/v1/query | jq -r .error"], /no expression found/],
  ["unknown path", ["curl -s prometheus:9090/nope"], "404 page not found"],
  [
    "targets",
    ["curl -s prometheus:9090/api/v1/targets | jq -r '.data.activeTargets[].labels.instance' | sort | head -2"],
    "bastion:9100\ndb1:9100",
  ],
  [
    "labels",
    ["curl -s prometheus:9090/api/v1/label/job/values | jq -c .data"],
    '["kube-state-metrics","node","prometheus"]',
  ],
  [
    "names include ALERTS",
    ["curl -s prometheus:9090/api/v1/label/__name__/values | jq -r '.data[]' | grep -c ALERTS"],
    "1",
  ],
  ["series", ["curl -sg 'prometheus:9090/api/v1/series?match[]=node_load1' | jq '.data | length'"], "3"],
  [
    "query_range",
    [
      "curl -s \"prometheus:9090/api/v1/query_range?query=node_load1&start=$(( $(date +%s) - 600 ))&end=$(date +%s)&step=60\" | jq '.data.result[0].values | length'",
    ],
    /^1[01]$/,
  ],
  [
    "query_range step limit",
    ["curl -s 'prometheus:9090/api/v1/query_range?query=up&start=0&end=100000&step=1' | jq -r .error"],
    /11,000 points/,
  ],
  [
    "rules",
    ["curl -s prometheus:9090/api/v1/rules | jq -r '.data.groups[0].rules[] | .name + \" \" + .state' | head -2"],
    "HostDiskAlmostFull firing\nSystemdUnitFailed firing",
  ],
  [
    "federate",
    ['curl -sg \'prometheus:9090/federate?match[]=up{job="node",instance="web1:9100"}\''],
    /^# TYPE up untyped\nup\{instance="web1:9100",job="node"\} 1 \d+$/,
  ],

  // ---- PromQL through promtool
  [
    "selector",
    [q('node_systemd_unit_state{instance="db1:9100",state="failed",name=~"postgres.*"}')],
    /^node_systemd_unit_state\{instance="db1:9100", job="node", name="postgresql.service", state="failed"\} => 1 @\[/,
  ],
  ["!= and !~", [q('count(up{job!="node",instance!~"kube.*"})')], /^\{\} => 1 @/],
  [
    "arithmetic and comparison",
    [q("node_filesystem_avail_bytes / node_filesystem_size_bytes * 100 < 10")],
    /^\{device="\/dev\/sda1", fstype="ext4", instance="db1:9100", job="node", mountpoint="\/"\} => 4\.99\d* @/,
  ],
  ["bool", [q('up{instance="web1:9100"} == bool 0')], /^\{instance="web1:9100", job="node"\} => 0 @/],
  ["scalar comparison needs bool", [q("1 > 0")], { re: /comparisons between scalars must use BOOL modifier/, code: 1 }],
  ["scalar math", [q("2 ^ 3 ^ 2 - -1")], /^scalar: 513 @/],
  [
    "sum by",
    [q('sum by (state) (node_systemd_unit_state{name="postgresql.service"})')],
    /\{state="active"\} => 0 @[\s\S]*\{state="failed"\} => 1 @/,
  ],
  ["sum without", [q('sum without (instance) (up{job="node"})')], /^\{job="node"\} => 3 @/],
  ["by after the parens", [q("count(up) by (job)")], /\{job="node"\} => 3/],
  ["topk", [q("topk(1, node_filesystem_size_bytes)")], /^node_filesystem_size_bytes\{[^}]*instance="bastion:9100"/],
  ["avg min max", [q("max(node_filesystem_size_bytes) / min(node_filesystem_size_bytes)")], /^\{\} => 5 @/],
  [
    "on() matching",
    [q("node_memory_MemAvailable_bytes / on(instance) node_memory_MemTotal_bytes < 2")],
    /instance="web1:9100"/,
  ],
  [
    "many-to-many is an error",
    [q("node_systemd_unit_state / on(job) up")],
    { re: /many-to-many matching not allowed|duplicate series/, code: 1 },
  ],
  [
    "group_left",
    [q('node_systemd_unit_state{state="failed"} * on(instance) group_left up')],
    /\{instance="db1:9100", job="node", name="postgresql.service", state="failed"\} => 1/,
  ],
  [
    "and / unless / or",
    [q('up{job="node"} unless on(instance) node_systemd_unit_state{state="failed"} == 1')],
    (o) => o.split("\n").filter(Boolean).length === 2 && !o.includes("db1"),
  ],
  [
    "rate of a counter",
    ["curl -s web1/ >/dev/null; curl -s web1/ >/dev/null", "sleep 1", q("sum(http_requests_total)")],
    /^\{\} => 2 @/,
  ],
  ["absent", [q('absent(up{job="nope"})')], /^\{job="nope"\} => 1 @/],
  ["absent of a present series", [q("absent(up)")], ""],
  ["functions", [q("round(clamp_max(node_load1, 0.1) * 10)")], /=> 1 @/],
  ["time()", [q("time() > bool 0")], /^scalar: 1 @/],
  ["vector(1)", [q("vector(1) + 1")], /^\{\} => 2 @/],
  ["range in an instant query", [q("up[1m]")], /=>\n1 @\[\d+(\.\d+)?\]\n1 @/],
  ["avg_over_time", [q('avg_over_time(up{instance="web1:9100"}[5m])')], /^\{instance="web1:9100", job="node"\} => 1 @/],
  [
    "range not allowed here",
    [q("sum(up[5m])")],
    { re: /expected type instant vector in aggregation expression, got range vector/, code: 1 },
  ],
  ["unknown function", [q("nope(up)")], { re: /unknown function with name "nope"/, code: 1 }],
  [
    "wrong arg type",
    [q("rate(up)")],
    { re: /expected type range vector in call to function "rate", got instant vector/, code: 1 },
  ],
  ["empty matcher", [q('{job=""}')], { re: /must contain at least one non-empty matcher/, code: 1 }],
  ["bad regexp", [q('up{job=~"("}')], { re: /error parsing regexp/, code: 1 }],
  ["unterminated", [q('up{job="node}')], { re: /unterminated quoted string/, code: 1 }],
  ["trailing junk", [q("up up")], { re: /1:4: parse error: unexpected identifier "up"/, code: 1 }],
  ["Kubernetes metrics", [q('sum(kube_deployment_status_replicas_available{deployment="web"})')], /^\{\} => 2 @/],
  ["pod ready", [q('count(kube_pod_status_ready{condition="true"} == 1)')], /^\{\} => 2 @/],

  // ---- ALERTS and fixing what they point at
  [
    "ALERTS",
    [q('ALERTS{alertstate="firing"}')],
    (o) =>
      /HostDiskAlmostFull[\s\S]*instance="db1:9100"/.test(o) && /SystemdUnitFailed[\s\S]*postgresql\.service/.test(o),
  ],
  [
    "alert summary",
    ["curl -s prometheus:9090/api/v1/alerts | jq -r '.data.alerts[] | .annotations.summary' | sort"],
    "Disk on db1:9100 is almost full (5% left)\npostgresql.service on db1:9100 has failed",
  ],
  [
    "alert gone after the fix",
    ["ssh db1 sudo systemctl start postgresql", "sleep 3", q('ALERTS{alertname="SystemdUnitFailed"}')],
    "",
  ],
  [
    "a new failure is pending first",
    [
      "ssh web1 sudo systemctl kill -s KILL nginx; ssh web1 sudo systemctl status nginx >/dev/null",
      "sleep 3",
      "curl -s prometheus:9090/api/v1/alerts | jq -r '.data.alerts[] | select(.labels.name == \"nginx.service\") | .state'",
    ],
    (o) => o === "" || o === "pending",
  ],
  [
    "scale down: replicas mismatch",
    [
      "kubectl scale deployment web --replicas=3",
      "sleep 1",
      q("kube_deployment_spec_replicas - kube_deployment_status_replicas_available"),
    ],
    /=> [01] @/,
  ],

  // ---- promtool
  ["promtool usage", ["promtool"], { re: /usage: promtool[\s\S]*expected command but got none/, code: 1 }],
  ["promtool --help", ["promtool --help"], { re: /check rules <rule-files>/, code: 0 }],
  ["promtool version", ["promtool --version"], /^promtool, version 3\./],
  [
    "promtool server down",
    ["promtool query instant http://nope:9090 up"],
    { re: /query error: Get "http:\/\/nope:9090\/api\/v1\/query"/, code: 1 },
  ],
  ["promtool -o json", [`promtool query instant -o json ${P} 'count(up)' | jq -r '.[0].value[1]'`], "5"],
  [
    "promtool range",
    [`promtool query range --start=$(( $(date +%s) - 120 )) --step=60 ${P} 'up{instance="web1:9100"}'`],
    /^up\{instance="web1:9100", job="node"\} =>\n1 @\[\d+\]\n1 @\[\d+\]\n1 @\[\d+\]$/,
  ],
  ["promtool labels", [`promtool query labels ${P} job`], "kube-state-metrics\nnode\nprometheus"],
  [
    "promtool series",
    [`promtool query series --match='up{job="node"}' ${P} | head -1`],
    'up{instance="bastion:9100", job="node"}',
  ],
  [
    "check rules ok",
    [
      "printf 'groups:\\n- name: g\\n  rules:\\n  - alert: Down\\n    expr: up == 0\\n    for: 5m\\n  - record: job:up:sum\\n    expr: sum by (job) (up)\\n' > r.yml",
      "promtool check rules r.yml",
    ],
    "Checking r.yml\n  SUCCESS: 2 rules found\n",
  ],
  [
    "check rules bad expr",
    [
      "printf 'groups:\\n- name: g\\n  rules:\\n  - alert: Down\\n    expr: up = 0\\n' > r.yml",
      "promtool check rules r.yml",
    ],
    {
      re: /FAILED:\nr\.yml: group "g", rule 1, "Down": could not parse expression: 1:4: parse error: unexpected "="/,
      code: 1,
    },
  ],
  [
    "check rules bad for",
    [
      "printf 'groups:\\n- name: g\\n  rules:\\n  - alert: Down\\n    expr: up == 0\\n    for: 5 minutes\\n' > r.yml",
      "promtool check rules r.yml",
    ],
    { re: /not a valid duration string/, code: 1 },
  ],
  ["check rules missing file", ["promtool check rules none.yml"], { re: /no such file or directory/, code: 1 }],
  [
    "check config with rule_files",
    [
      "printf 'groups:\\n- name: g\\n  rules:\\n  - alert: Down\\n    expr: up == 0\\n' > r1.yml",
      "printf 'global:\\n  scrape_interval: 15s\\nrule_files:\\n- r*.yml\\nscrape_configs:\\n- job_name: node\\n  static_configs:\\n  - targets: [\"web1:9100\"]\\n' > p.yml",
      "promtool check config p.yml",
    ],
    /SUCCESS: p\.yml is valid prometheus config file syntax\n\nChecking r1\.yml\n  SUCCESS: 1 rules found/,
  ],
  [
    "check config duplicate job",
    ["printf 'scrape_configs:\\n- job_name: a\\n- job_name: a\\n' > p.yml", "promtool check config p.yml"],
    { re: /found multiple scrape configs with job name "a"/, code: 1 },
  ],
  [
    "check config unknown field",
    ["printf 'scrape_config:\\n- job_name: a\\n' > p.yml", "promtool check config p.yml"],
    { re: /field scrape_config not found/, code: 1 },
  ],
  ["not inside a pod", ["kubectl exec deploy/web -- promtool"], { re: /executable file not found/ }],
  ["installed", ["which promtool"], "/usr/bin/promtool"],

  // ---- curl -d without -G still posts to ordinary sites
  ["-d posts", ["curl -s -o /dev/null -w '%{http_code}' -d a=1 web1/"], /^(200|405)$/],
];

let pass = 0,
  fail = 0;
for (const [name, lines, want, check] of CASES) {
  if (filter && !name.includes(filter)) continue;
  const { w, sh } = fresh();
  let r;
  for (const l of lines) {
    if (/^sleep (\d+)$/.test(l)) {
      IG.clock.offset += Number(RegExp.$1) * 1000;
      continue;
    }
    r = run(sh, l);
    w.reconcile();
  }
  const out = r.out.replace(/\n$/, "");
  let ok;
  if (typeof want === "function") ok = want(out);
  else if (want instanceof RegExp) ok = want.test(out);
  else if (typeof want === "string") ok = out === want;
  else
    ok =
      (!want.re || want.re.test(out)) &&
      (want.out === undefined || out === want.out) &&
      (want.code === undefined || r.code === want.code);
  if (ok && check) ok = !!check(w);
  if (ok) pass++;
  else fail++;
  if (!ok || verbose)
    console.log(
      `${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n      code ${r.code}\n      ${out.split("\n").slice(0, 20).join("\n      ")}`}`,
    );
}

// ---- the map: groups and states from a world, and an SVG that names every host
{
  const { w, sh } = fresh();
  const t = (name, ok) => {
    if (filter && !name.includes(filter)) return;
    if (ok) pass++;
    else fail++;
    if (!ok || verbose) console.log(`${ok ? "PASS" : "FAIL"}  map: ${name}`);
  };
  let g = IG.Observe.groupsOf(w);
  const ids = g.map((x) => x.id);
  t("groups", ids.join(",") === "hosts,cluster:lab,prometheus");
  const hosts = g.find((x) => x.id === "hosts").rows[0];
  t("db1 is bad (failed unit, disk)", hosts.find((n) => n.label === "db1").state === "bad");
  t("web1 is ok", hosts.find((n) => n.label === "web1").state === "ok");
  const cl = g.find((x) => x.id === "cluster:lab");
  t("service row + edges", cl.rows[0][0].kind === "svc" && cl.edges.length === 2);
  t("nodes row", cl.rows[cl.rows.length - 1][0].kind === "node");
  t("prometheus warns while alerts fire", g.find((x) => x.id === "prometheus").state === "warn");
  run(sh, 'kubectl patch svc web -p \'{"spec":{"selector":{"app":"nope"}}}\'');
  w.reconcile();
  g = IG.Observe.groupsOf(w);
  const c2 = g.find((x) => x.id === "cluster:lab");
  t(
    "a Service that selects nothing is bad and its Pods move to 'no Service'",
    c2.rows[0][0].state === "bad" && c2.rows[1][0].id === "nosvc:lab",
  );
  const svg = IG.Observe.netmap(w, 640);
  t(
    "svg",
    /^<svg viewBox="0 0 640 \d+"/.test(svg) &&
      svg.includes(">web1<") &&
      svg.includes(">db1<") &&
      svg.endsWith("</svg>"),
  );
  run(sh, "curl -s web1/ >/dev/null");
  t("recent traffic animates the line", IG.Observe.netmap(w, 640).includes("nm-live"));
  const tiny = IG.Observe.netmap(w, 100);
  t("narrow width is clamped", /^<svg viewBox="0 0 320 /.test(tiny));
}

// ---- every panel of the dashboard parses, and runs on a world without clusters too
{
  const { w } = fresh();
  for (const p of IG.Observe.PANELS) {
    let ok = true;
    try {
      const now = w.now();
      w.monitor.queryRange(p.expr, now - 30 * 60e3, now, 30e3);
    } catch (e) {
      ok = false;
    }
    if (ok) pass++;
    else fail++;
    if (!ok || verbose) console.log(`${ok ? "PASS" : "FAIL"}  panel: ${p.title}`);
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
