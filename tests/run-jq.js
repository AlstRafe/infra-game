#!/usr/bin/env node
/* The terminal's jq as visitors get it: jaq built to WebAssembly (wasm/corelab-jq.wasm, js/cmd/jqwasm.js),
 * and the JS subset that answers until the module is loaded.
 * Usage: node tests/run-jq.js [-v] */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const verbose = process.argv.includes("-v");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const scripts = [...html.matchAll(/<script src="\.\/(js\/[^"]+)"/g)]
  .map((m) => m[1])
  .filter((s) => !s.startsWith("js/ui/") && !s.startsWith("js/game/missions/"));
const ctx = vm.createContext({ console, Buffer, Date, Math, JSON, TextEncoder, TextDecoder, setTimeout, clearTimeout });
ctx.globalThis = ctx;
for (const s of scripts) vm.runInContext(fs.readFileSync(path.join(root, s), "utf8"), ctx, { filename: s });
const IG = ctx.IG;

function run(lines) {
  IG.clock.offset = 0;
  const sh = new IG.Shell(new IG.World());
  let r;
  for (const l of [].concat(lines)) r = sh.exec(l);
  const text = (k) =>
    (r.chunks || [])
      .filter((c) => c.stream === k)
      .map((c) => c.text)
      .join("");
  return { out: r.chunks ? text("out") : r.out, err: text("err"), code: r.code };
}

let pass = 0,
  fail = 0;
function check(name, lines, expect) {
  let got,
    ok = true;
  try {
    got = run(lines);
    for (const k of Object.keys(expect))
      ok = ok && (expect[k] instanceof RegExp ? expect[k].test(got[k]) : got[k] === expect[k]);
  } catch (e) {
    got = { crash: String(e.stack || e) };
    ok = false;
  }
  if (ok) pass++;
  else fail++;
  if (!ok || verbose) console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "\n      " + JSON.stringify(got)}`);
}

// ---------------- before the module is loaded: the JS subset answers
check("subset answers first", `echo '{"a":[1,2]}' | jq -c .a`, { out: "[1,2]\n", code: 0 });

// ---------------- the real jq
IG.jqWasm.use(fs.readFileSync(path.join(root, "wasm/corelab-jq.wasm")));
const J = `echo '{"items":[{"name":"a","v":1},{"name":"b","v":2},{"name":"c","v":3}]}'`;
const T = [
  ["identity, 2 spaces", `echo '{"a":1,"b":[1,2]}' | jq .`, { out: '{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}\n' }],
  ["select + -r", `${J} | jq -r '.items[] | select(.v > 1) | .name'`, { out: "b\nc\n" }],
  ["reduce", `${J} | jq 'reduce .items[] as $i (0; . + $i.v)'`, { out: "6\n" }],
  ["def", `jq -n 'def double: . * 2; [range(3) | double]' -c`, { out: "[0,2,4]\n" }],
  ["paths / getpath", `echo '{"a":{"b":1}}' | jq -c '[paths]'`, { out: '[["a"],["a","b"]]\n' }],
  ["@base64 / @base64d", `jq -rn '"CoreLab" | @base64, (@base64 | @base64d)'`, { out: "Q29yZUxhYg==\nCoreLab\n" }],
  ["@csv", `${J} | jq -r '.items[] | [.name, .v] | @csv'`, { out: '"a",1\n"b",2\n"c",3\n' }],
  ["@tsv", `jq -rn '["a\\tb", null, true, 1]' | jq -r @tsv`, { out: "a\\tb\t\ttrue\t1\n" }],
  [
    "group_by + map",
    `${J} | jq -c '[.items[] | {k: (.v % 2), n: .name}] | group_by(.k) | map(map(.n))'`,
    { out: '[["b"],["a","c"]]\n' },
  ],
  [
    "regex test / capture",
    `jq -nc '"pod-7f9c" | test("^pod-") , capture("-(?<id>.+)")'`,
    { out: 'true\n{"id":"7f9c"}\n' },
  ],
  ["--arg", `${J} | jq -r --arg n b '.items[] | select(.name == $n) | .v'`, { out: "2\n" }],
  ["--argjson", `jq -nc --argjson x '{"a":1}' '$x.a + 1'`, { out: "2\n" }],
  ["-s slurp", `printf '1\\n2\\n3\\n' | jq -s add`, { out: "6\n" }],
  ["several documents", `printf '{"a":1}\\n{"a":2}\\n' | jq .a`, { out: "1\n2\n" }],
  ["-S sort keys", `echo '{"b":1,"a":2}' | jq -cS .`, { out: '{"a":2,"b":1}\n' }],
  ["--tab", `echo '{"a":1}' | jq --tab .`, { out: '{\n\t"a": 1\n}\n' }],
  ["--indent 4", `echo '[1]' | jq --indent 4 .`, { out: "[\n    1\n]\n" }],
  ["-j join", `jq -nj '"a","b"'`, { out: "ab" }],
  ["-e false", `jq -ne false`, { code: 1 }],
  ["-a ascii", `jq -nac '"日本"'`, { out: '"\\u65e5\\u672c"\n' }],
  ["file input", ["echo '{\"x\":5}' > /tmp/x.json", "jq .x /tmp/x.json"], { out: "5\n" }],
  ["missing file", "jq . /nope.json", { code: 2, err: /Could not open \/nope.json/ }],
  ["runtime error", `echo '"s"' | jq '.a'`, { code: 5, err: /^jq: error/ }],
  ["compile error", `jq -n '.a |'`, { code: 3, err: /compile error/ }],
  ["undefined filter", `jq -n 'nosuch'`, { code: 3, err: /nosuch/ }],
  ["bad JSON input", `echo '{bad' | jq .`, { code: 2, err: /^jq: error/ }],
  ["try / catch", `jq -nc '[.[]?], (try error("x") catch .)'`, { out: '[]\n"x"\n' }],
  ["limit / first", `jq -nc '[limit(3; range(100))], first(range(5;9))'`, { out: "[0,1,2]\n5\n" }],
  ["big integers kept", `echo '12345678901234567890' | jq .`, { out: "12345678901234567890\n" }],
  ["in a pipeline", `${J} | jq -r '.items[].name' | sort -r | head -1`, { out: "c\n" }],

  ["endless loop is stopped", `jq -n 'last(repeat(1))'`, { code: 5, err: /無限ループ|infinite loop/ }],
  ["recursion is stopped", `jq -n 'def f: 1 + f; f'`, { code: 5 }],
  ["works again after a stop", [`jq -n 'last(repeat(1))'`, `jq -n '1 + 1'`], { out: "2\n", code: 0 }],
  ["huge output is cut", `jq -n 'range(1e7)'`, { code: 5 }],
];
for (const [name, lines, expect] of T) check(name, lines, expect);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
