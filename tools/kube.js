/* Takes what CoreLab's kubectl needs to know from a real cluster:
 *   js/sim/kubetypes.js  the fields of every kind with their types (a wrong field is refused as by the API server)
 *   js/sim/kuberoles.js  the roles that every cluster has, and who has them
 *   js/cmd/kubeflags.js  the options of every kubectl command
 *   kube.json            the texts of `kubectl explain` and `kubectl COMMAND --help`, fetched when a terminal opens
 *   oc.json              the help of oc where it is another than that of kubectl, and the texts of tools/oc-types.json,
 *                        fetched where there is OpenShift
 *
 *   node tools/kube.js <kubectl> <oc> [kubeconfig]
 *
 * The texts are those of Kubernetes and of OpenShift's oc (Apache License 2.0). Run it again with newer clients and a
 * newer cluster (k3s in Docker is enough) and look at the difference. */
"use strict";
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const [, , kubectl, oc, kubeconfig] = process.argv;
if (!oc) {
  console.error("usage: node tools/kube.js <kubectl> <oc> [kubeconfig]");
  process.exit(2);
}
const env = Object.assign({}, process.env, kubeconfig ? { KUBECONFIG: path.resolve(kubeconfig) } : {}, {
  HOME: "/root",
  COLUMNS: "80",
});
const run = (program, args) => execFileSync(program, args, { env, encoding: "utf8", maxBuffer: 1 << 26 });
const ask = (...args) => run(kubectl, args);

/* ---------------------------------------------------------------- the kinds and their fields */
const KINDS = {
  "api/v1":
    "Pod Service ConfigMap Secret Namespace Node PersistentVolumeClaim PersistentVolume ServiceAccount ResourceQuota LimitRange Endpoints Event ReplicationController",
  "apis/apps/v1": "Deployment ReplicaSet StatefulSet DaemonSet",
  "apis/batch/v1": "Job CronJob",
  "apis/networking.k8s.io/v1": "Ingress IngressClass NetworkPolicy",
  "apis/autoscaling/v2": "HorizontalPodAutoscaler",
  "apis/rbac.authorization.k8s.io/v1": "Role RoleBinding ClusterRole ClusterRoleBinding",
  "apis/policy/v1": "PodDisruptionBudget",
  "apis/storage.k8s.io/v1": "StorageClass",
  "apis/scheduling.k8s.io/v1": "PriorityClass",
};
const defs = {};
for (const at of Object.keys(KINDS))
  for (const [name, def] of Object.entries(JSON.parse(ask("get", "--raw", `/openapi/v3/${at}`)).components.schemas))
    defs[name] = defs[name] || def;
const refOf = (p) => (p.$ref || (p.allOf || []).map((a) => a.$ref).find(Boolean) || "").split("/").pop();
const short = (name) => name.split(".").pop();
const FREE = { IntOrString: "x", Quantity: "q", Time: "t", MicroTime: "t" };
const PLAIN = { string: "s", integer: "i", boolean: "b", number: "n" };
/** s, i, l (int64), b, n, t (time), q (Quantity), x (IntOrString), o (anything), Name, [type (a list), {type (a map) */
function typeOf(p) {
  const ref = refOf(p);
  if (ref) return FREE[short(ref)] || short(ref);
  if (p.type === "array") return "[" + typeOf(p.items);
  if (p.type === "object") return p.additionalProperties ? "{" + typeOf(p.additionalProperties) : "o";
  if (p.type === "integer" && p.format === "int64") return "l";
  if (p.type === "string" && p.format === "byte") return "y";
  return PLAIN[p.type] || "o";
}
const types = {};
const docs = {};
const from = {};
function take(name) {
  const def = defs[name];
  const as = short(name);
  if (from[as] === name) return;
  if (from[as]) throw new Error(`two types are called ${as}: ${from[as]} and ${name}`);
  from[as] = name;
  const fields = Object.entries(def.properties || {}).sort(([a], [b]) => (a < b ? -1 : 1));
  const must = new Set(def.required || []);
  types[as] = fields.map(([k, p]) => `${k}:${typeOf(p)}${must.has(k) ? "!" : ""}`).join(" ");
  docs[as] = [
    def.description || "",
    Object.fromEntries(fields.map(([k, p]) => [k, [p.description || ""].concat(p.enum ? [p.enum] : [])])),
  ];
  for (const [, p] of fields) {
    let q = p;
    while (!refOf(q) && (q.items || q.additionalProperties)) q = q.items || q.additionalProperties;
    const ref = refOf(q);
    if (ref && !FREE[short(ref)]) take(ref);
  }
}
for (const [at, kinds] of Object.entries(KINDS))
  for (const kind of kinds.split(" ")) {
    const [group, version] = at === "api/v1" ? ["", "v1"] : at.split("/").slice(1);
    const name = Object.keys(defs).find((n) =>
      (defs[n]["x-kubernetes-group-version-kind"] || []).some(
        (g) => g.group === group && g.version === version && g.kind === kind,
      ),
    );
    take(name);
  }
for (const [name, text] of [
  ["Quantity", defs["io.k8s.apimachinery.pkg.api.resource.Quantity"].description],
  ["IntOrString", defs["io.k8s.apimachinery.pkg.util.intstr.IntOrString"].description],
  ["Time", defs["io.k8s.apimachinery.pkg.apis.meta.v1.Time"].description],
])
  docs[name] = [text, {}];

const openshift = JSON.parse(fs.readFileSync(path.join(__dirname, "oc-types.json"), "utf8"));
Object.assign(types, openshift.types);

/* ---------------------------------------------------------------- the roles */
const OWN = /k3s|traefik|local-path|cattle|clustercidrs|gateway/; // what this cluster brings itself
const roles = {};
const ruleOf = (r) =>
  [r.verbs, r.apiGroups || [], r.resources || [], r.resourceNames || [], r.nonResourceURLs || []]
    .map((l) => l.join(","))
    .join("|")
    .replace(/\|+$/, "");
const whoOf = (s) => `${s.kind}:${s.namespace ? s.namespace + "/" : ""}${s.name}`;
for (const kind of ["ClusterRole", "ClusterRoleBinding", "Role", "RoleBinding"]) {
  roles[kind] = {};
  for (const o of JSON.parse(ask("get", kind.toLowerCase(), "-A", "-o", "json")).items) {
    const { name, namespace, labels = {} } = o.metadata;
    if (labels["kubernetes.io/bootstrapping"] !== "rbac-defaults" || OWN.test(name + (o.subjects || []).map(whoOf)))
      continue;
    const to = Object.keys(labels).find((l) => l.includes("aggregate-to-"));
    roles[kind][namespace ? `${namespace}/${name}` : name] = o.roleRef
      ? [`${o.roleRef.kind}/${o.roleRef.name}`].concat((o.subjects || []).map(whoOf)).join(" ")
      : (to ? to.replace(/.*aggregate-to-/, "") + "=" : "") + (o.aggregationRule ? "" : o.rules.map(ruleOf).join(";"));
  }
}

/* ---------------------------------------------------------------- the commands */
const help = {};
const flags = {};
/** "A/all-namespaces f/filename:strings timeout:duration": the options of a command as its help shows them. */
function flagsOf(text) {
  const part = /\nOptions:\n([\s\S]*?)(\n\nUsage:|$)/.exec("\n" + text);
  if (!part) return "";
  return [...part[1].matchAll(/^ {4}(?:-(\w), )?--([\w-]+)=(.*):$/gm)]
    .map(([, one, long, value]) => {
      const type = /^(true|false)$/.test(value)
        ? ""
        : /^\[/.test(value)
          ? ":strings"
          : /^-?\d+$/.test(value)
            ? ":int"
            : /^(\d+h)?(\d+m)?\d+s$/.test(value)
              ? ":duration"
              : ":string";
      return `${one ? one + "/" : ""}${long}${type}`;
    })
    .join(" ");
}
/** Reads the help of a program and of all its commands into `texts`. */
function walk(program, texts, words = []) {
  const text = run(program, [...words, "--help"])
    .replace(/\/root\//g, "$HOME/")
    .replace(/\n+$/, "\n");
  texts[words.join(" ")] = text;
  const list = [...text.matchAll(/^(?:Available|[A-Z][\w /()]*) Commands(?: \([\w ]+\))?:\n((?: {2}\S.*\n)+)/gm)];
  for (const [, lines] of list)
    for (const line of lines.trim().split("\n")) {
      const [sub] = line.trim().split(/\s+/);
      if (!(words.concat(sub).join(" ") in texts)) walk(program, texts, words.concat(sub));
    }
}
walk(kubectl, help);
for (const [name, text] of Object.entries(help)) if (name) flags[name] = flagsOf(text);
help.options = ask("options").replace(/\/root\//g, "$HOME/");
flags.options = flagsOf("\nOptions:\n" + help.options.slice(help.options.indexOf("\n") + 1));

/* ---------------------------------------------------------------- oc */
/** The commands of oc that CoreLab has (js/cmd/oc.js); most of the others are those of kubectl. */
const OWN_OC =
  /^(login|logout|whoami|projects?|new-(project|app)|status|rsh|debug|expose|logs|extract|create route.*|adm|adm new-project|(adm )?policy.*)$/;
const ocHelp = {};
walk(oc, ocHelp);
/** The text without what differs all over: how the lines are set in, and where the documentation is. */
const bare = (text) =>
  text
    .replace(/https?:\S+/g, "")
    .replace(/\s+/g, " ")
    .trim();
for (const [name, text] of Object.entries(ocHelp)) {
  const same = help[name] !== undefined ? name : name.replace(/^adm /, "");
  if (OWN_OC.test(name)) flags[`oc ${name}`] = flagsOf(text);
  if (help[same] !== undefined && bare(help[same].replace(/\bkubectl\b/g, "oc")) === bare(text)) delete ocHelp[name];
}

/* ---------------------------------------------------------------- the files */
const root = path.join(__dirname, "..");
const version = JSON.parse(ask("version", "--client", "-o", "json"));
const { gitVersion } = version.clientVersion;
const lines = (o) =>
  Object.keys(o)
    .sort()
    .map((k) => `    ${/^[A-Za-z]\w*$/.test(k) ? k : JSON.stringify(k)}: ${JSON.stringify(o[k])},`)
    .join("\n");
const file = (about, name, o) => `/* ${about}
 * Written by tools/kube.js from Kubernetes ${gitVersion} (Apache License 2.0): do not change it by hand. */
(function (IG) {
  "use strict";
  // prettier-ignore
  IG.${name} = {
${lines(o)}
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
`;
fs.writeFileSync(
  path.join(root, "js/sim/kubetypes.js"),
  file(
    "The fields of the kinds of Kubernetes: s text, y base64, i and l numbers, b true or false, q an amount (500m,\n * 1Gi), x a number or a text, t a time, o anything, [ a list of, { a map of, ! required.",
    "kubeTypes",
    types,
  ),
);
fs.writeFileSync(
  path.join(root, "js/sim/kuberoles.js"),
  file(
    "The roles and bindings that every cluster has: verbs|groups|resources|names|URLs;… and Role/name subjects.",
    "kubeRoles",
    roles,
  ),
);
fs.writeFileSync(
  path.join(root, "js/cmd/kubeflags.js"),
  file("The options of every command of kubectl: short/long:type.", "kubeFlags", flags),
);
fs.writeFileSync(path.join(root, "kube.json"), JSON.stringify({ version: gitVersion, docs, help }) + "\n");
const { releaseClientVersion } = JSON.parse(run(oc, ["version", "--client", "-o", "json"]));
fs.writeFileSync(
  path.join(root, "oc.json"),
  JSON.stringify({ version: releaseClientVersion, docs: openshift.docs, help: ocHelp }) + "\n",
);
console.log(`${gitVersion}: ${Object.keys(types).length} types, ${Object.keys(help).length} commands`);
