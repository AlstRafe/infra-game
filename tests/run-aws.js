#!/usr/bin/env node
/* What `aws --query` finds and how --output prints it, against the libraries of the real AWS CLI; and YAML as PyYAML
 * writes it. The answers in tests/aws/ were recorded with tests/aws/record.py.
 * Usage: node tests/run-aws.js [-v] */
"use strict";
const fs = require("fs");
const path = require("path");

for (const file of ["core/util", "sim/jmespath", "sim/pyyaml", "sim/awsprint"]) require(`../js/${file}.js`);
const { IG } = /** @type {any} */ (globalThis);
const read = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, "aws", name), "utf8"));
const verbose = process.argv.includes("-v");
const said = (fn) => {
  try {
    return fn();
  } catch (e) {
    return { error: e.message };
  }
};
let failed = 0;
function check(name, rows) {
  let bad = 0;
  for (const [what, got, real] of rows) {
    if (JSON.stringify(got) === JSON.stringify(real)) continue;
    bad++;
    if (bad <= (verbose ? 100 : 3)) console.log(`      ${what}\n--- real\n${show(real)}\n--- here\n${show(got)}`);
  }
  failed += bad;
  console.log(`${bad ? "FAIL" : "PASS"}  ${name.padEnd(12)} ${rows.length - bad} of ${rows.length}`);
}
const show = (x) => (typeof x === "string" ? x : JSON.stringify(x));

const data = read("data.json");
check(
  "--query",
  read("jmespath.json").map(([q, real]) => [q, said(() => IG.jmespath.compile(q)(data)), real]),
);
const printed = read("print.json").flatMap(([title, value, columns, table, text]) => [
  [`table, ${columns} columns`, said(() => IG.awsPrint.print(value, { format: "table", title, columns })), table],
  ["text", said(() => IG.awsPrint.print(value, { format: "text", title })), text],
]);
check("--output", printed);
check(
  "yaml",
  read("yaml.json").map(([v, how, real]) => {
    const o = { unicode: how.allow_unicode, sort: how.sort_keys, flow: how.default_flow_style, indent: how.indent, width: how.width }; // prettier-ignore
    return [JSON.stringify(how), said(() => IG.pyYaml(v, o)), real];
  }),
);
process.exit(failed ? 1 : 0);
