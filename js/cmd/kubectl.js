/* kubectl: reads the command line, finds the objects that it names, and shows them (get, describe, events, top, auth,
 * config …). What changes something is in kubechange.js, what reaches into pods in podcmd.js, the texts of explain and
 * --help in kubedocs.js, oc in oc.js. The words are those of kubectl 1.37. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const { KINDS, LIST, PLURALS, plural, selectorOf, selects } = IG.kinds;
  const P = IG.kubePrint;
  const { PrintError } = P;
  const { ApiError, refusal } = IG.k8s;
  const { Stop } = IG.dockerCli;
  const FLAGS = IG.kubeFlags;
  const CLIENT = {
    major: "1",
    minor: "37",
    gitVersion: "v1.37.4",
    gitCommit: "f1f5c455cad34a306c94bf844cc68f5feb1ee861",
    gitTreeState: "clean",
    buildDate: "2026-12-08T22:12:35Z",
    goVersion: "go1.26.11",
    compiler: "gc",
    platform: "linux/amd64",
  };
  const KUSTOMIZE = "v5.8.1";

  const no = (text) => {
    throw new PrintError("error: " + text);
  };
  /** A mistake in how a command is written. */
  const usage = (x, text) =>
    no(`${text}\nSee '${[x.flavor, x.path].filter(Boolean).join(" ")} -h' for help and examples`);
  const quoted = (s) => JSON.stringify(String(s));

  /* ================================================================ which command */
  /** The commands in the order in which kubectl knows them: a wrong word finds its neighbours in here. */
  const TOPS = {
    kubectl:
      "create expose run set explain get edit delete rollout scale autoscale certificate cluster-info top cordon uncordon drain taint describe logs attach exec port-forward proxy cp auth debug events diff apply patch replace wait kustomize label annotate completion api-resources api-versions config kuberc plugin version options".split(
        " ",
      ),
  };
  const ALIAS = {
    "create cj": "cronjob",
    "create cm": "configmap",
    "create deploy": "deployment",
    "create ing": "ingress",
    "create ns": "namespace",
    "create pc": "priorityclass",
    "create pdb": "poddisruptionbudget",
    "create resourcequota": "quota",
    "create sa": "serviceaccount",
    "create svc": "service",
    "set sa": "serviceaccount",
    "top no": "node",
    "top nodes": "node",
    "top po": "pod",
    "top pods": "pod",
    "config use": "use-context",
  };
  const ALSO = { get: ["list", "ps"], delete: ["rm", "remove"] };
  /** What the real program has and this simulator has not, by the command above it: {"oc adm": "upgrade release …"}. */
  const ABSENT = {};
  function isAbsent(path, flavor) {
    const words = path.split(" ");
    const last = words.pop();
    if (flavor === "oc" && (ABSENT[["oc", ...words].join(" ")] || "").split(" ").includes(last)) return true;
    const own = flavor === "oc" ? [`oc ${path}`, path] : [path];
    return (
      own.some((p) => p in FLAGS) &&
      !own.some((p) => COMMANDS[p] || Object.keys(FLAGS).some((k) => k.startsWith(`${p} `)))
    );
  }
  const topsOf = (flavor) => TOPS[flavor] || TOPS.kubectl;
  function childOf(path, word, flavor) {
    if (!path) return topsOf(flavor).includes(word) || word === "help" ? word : "";
    const name = ALIAS[`${path} ${word}`] || word;
    const sub = `${path} ${name}`;
    return sub in FLAGS || (flavor === "oc" && (`oc ${sub}` in FLAGS || isAbsent(sub, flavor))) ? name : "";
  }

  /* ---------------------------------------------------------------- options */
  /** Options that may stand without a value, and what they mean then. */
  const ALONE = { "dry-run": "unchanged", "validate": "strict", "cascade": "background" };
  /** Lists whose values stay whole: a comma in them does not begin another one. */
  const WHOLE = /^(from-literal|env|rule|annotations?|exec-(arg|env)|auth-provider-arg|for|custom)$/;
  /** Options that no help names any more: {name: [type, which commands have it, what kubectl says about it]}
   * @type {Record<string, [string, RegExp, string]>} */
  const OLD = {
    "record": [
      "",
      /^(annotate|apply|autoscale|create|edit|expose|label|patch|run|scale|set (image|resources|selector|serviceaccount))$/,
      "--record will be removed in the future",
    ],
    "cpu-percent": [
      "int",
      /^autoscale$/,
      "Use --cpu with percentage or resource quantity format (e.g., '70%' for utilization or '500m' for milliCPU).",
    ],
  };
  const tables = {};
  /** The options of a command: {long, short}, two maps to {long, short, type, alone, old}. */
  function optionsOf(path, flavor = "kubectl") {
    const key = `${flavor} ${path}`;
    if (tables[key]) return tables[key];
    const t = { long: new Map(), short: new Map() };
    const own = flavor === "oc" ? FLAGS[`oc ${path}`] : undefined;
    const text = [own === undefined ? FLAGS[path] : own, FLAGS.options, "h/help"].filter(Boolean);
    for (const word of text.join(" ").split(" ")) {
      const [names, type = ""] = word.split(":");
      const at = names.indexOf("/");
      const o = { long: names.slice(at + 1), short: at < 0 ? "" : names.slice(0, at), type };
      o.alone = type ? ALONE[o.long] : "true";
      if (!t.long.has(o.long)) t.long.set(o.long, o);
      if (o.short && !t.short.has(o.short)) t.short.set(o.short, o);
    }
    for (const [long, [type, has, old]] of Object.entries(OLD))
      if (has.test(path)) t.long.set(long, { long, short: "", type, alone: type ? undefined : "true", old });
    return (tables[key] = t);
  }
  /** The words of a command line that belong to no option, as kubectl looks for its command among them. */
  function bare(args, known) {
    const out = [];
    for (let i = 0; i < args.length; i++) {
      const s = args[i];
      if (s === "--") break;
      const long = s.startsWith("--");
      if ((long || /^-.$/s.test(s)) && !s.includes("=")) {
        const o = long ? known.long.get(s.slice(2)) : known.short.get(s[1]);
        if (o && o.alone !== undefined) continue;
        if (args.length - i <= 2) break;
        i++;
      } else if (s && s[0] !== "-") out.push({ word: s, at: i });
    }
    return out;
  }
  const UNITS = { ns: 1e-6, us: 1e-3, µs: 1e-3, μs: 1e-3, ms: 1, s: 1e3, m: 6e4, h: 36e5 };
  /** A duration as Go writes it ("1m30s") in ms. */
  function duration(text) {
    let rest = text.replace(/^[+-]/, "");
    if (rest === "0") return 0;
    let ms = 0;
    if (!rest) throw new Error(`time: invalid duration ${quoted(text)}`);
    while (rest) {
      const m = /^(\d+(?:\.\d*)?|\.\d+)([^\d.]*)/.exec(rest);
      if (!m) throw new Error(`time: invalid duration ${quoted(text)}`);
      if (!m[2]) throw new Error(`time: missing unit in duration ${quoted(text)}`);
      if (!UNITS[m[2]]) throw new Error(`time: unknown unit ${quoted(m[2])} in duration ${quoted(text)}`);
      ms += Number(m[1]) * UNITS[m[2]];
      rest = rest.slice(m[0].length);
    }
    return text[0] === "-" ? -ms : ms;
  }
  function valueOf(o, text) {
    if (o.type === "") {
      if (/^(1|t|T|TRUE|true|True)$/.test(text)) return true;
      if (/^(0|f|F|FALSE|false|False)$/.test(text)) return false;
      throw new Error(`strconv.ParseBool: parsing ${quoted(text)}: invalid syntax`);
    }
    if (o.type === "int") {
      if (/^[+-]?(\d+|0x[\da-f]+)$/i.test(text)) return Number(text);
      throw new Error(`strconv.ParseInt: parsing ${quoted(text)}: invalid syntax`);
    }
    return o.type === "duration" ? duration(text) : text;
  }
  /** Reads options and words. Returns {f, pos, rest (after --), set (the options one after another, as --name=value)}.
   * refuse(text) stops. ends: everything behind the first word stands as it is (oc rsh pod ls -la). */
  function parse(args, known, refuse, ends = false) {
    const f = {};
    const pos = [];
    const given = [];
    let rest = null;
    const set = (o, text) => {
      let v;
      given.push(`--${o.long}=${text}`);
      try {
        v = valueOf(o, text);
      } catch (e) {
        refuse(
          `invalid argument ${quoted(text)} for "${o.short ? `-${o.short}, ` : ""}--${o.long}" flag: ${e.message}`,
        );
      }
      if (o.type !== "strings") f[o.long] = v;
      else f[o.long] = (f[o.long] || []).concat(WHOLE.test(o.long) ? [text] : text.split(","));
    };
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === "--") {
        rest = args.slice(i + 1);
        break;
      }
      if (a.startsWith("--")) {
        const at = a.indexOf("=");
        const name = a.slice(2, at < 0 ? undefined : at);
        if (!name || name[0] === "-") refuse(`bad flag syntax: ${a}`);
        const o = known.long.get(name) || refuse(`unknown flag: --${name}`);
        if (at >= 0) set(o, a.slice(at + 1));
        else if (o.alone !== undefined) set(o, o.alone);
        else if (++i < args.length) set(o, args[i]);
        else refuse(`flag needs an argument: --${name}`);
      } else if (a[0] === "-" && a.length > 1) {
        for (let s = a.slice(1); s;) {
          const o = known.short.get(s[0]) || refuse(`unknown shorthand flag: '${s[0]}' in -${s}`);
          if (s.length > 2 && s[1] === "=") set(o, s.slice(2));
          else if (o.alone !== undefined) {
            set(o, o.alone);
            s = s.slice(1);
            continue;
          } else if (s.length > 1) set(o, s.slice(1));
          else if (++i < args.length) set(o, args[i]);
          else refuse(`flag needs an argument: '${s[0]}' in -${s}`);
          break;
        }
      } else if (ends) {
        pos.push(...args.slice(i));
        break;
      } else pos.push(a);
    }
    return { f, pos, rest, set: given };
  }

  /* ================================================================ one run of a command */
  /** What a command works with: its options and words, the terminal, the time and the cluster. */
  class Run {
    constructor(ctx, flavor, path, got) {
      this.ctx = ctx;
      this.w = ctx.world;
      this.sh = ctx.shell;
      this.flavor = flavor;
      this.path = path;
      this.f = got.f;
      this.pos = got.pos;
      this.after = got.rest; // null: there was no "--"
      this.rest = got.rest || [];
      /** --record: the command, for the annotation that kubectl rollout history shows. */
      this.cause = got.f.record ? [flavor, path, ...got.pos, ...this.rest, ...got.set].join(" ") : "";
      this.said = 0;
      /** The cluster and who asks it: see connect(). */
      this.cl = null;
      this.user = "";
      this.who = { name: "", groups: [] };
      this.ns = got.f.namespace || "default";
    }
    say(text) {
      if (text) this.ctx.out(text);
      this.said += text ? text.length : 0;
      return 0;
    }
    err(text) {
      if (text) this.ctx.err(text);
      return 1;
    }
    warn(text) {
      this.err(`${/^Warning: /.test(text) ? "" : "Warning: "}${text}\n`);
    }
    pass(ms) {
      if (ms > 0) this.sh.pass(ms);
    }
    now() {
      return this.w.now();
    }
    /** What the tables and descriptions need: {cl, now, age(object), since(ms)}. */
    shown() {
      const now = this.now();
      return {
        cl: this.cl,
        now,
        age: (o) =>
          o.metadata.creationTimestamp ? P.ago(now - Date.parse(o.metadata.creationTimestamp)) : "<unknown>",
        since: (t) => P.ago(now - t),
      };
    }
    /** A line of kubectl's own log. */
    log(level, at, text) {
      const us = String(this.now() % 1000).padStart(3, "0") + "000";
      const pid = 2000 + (U.hash(this.path + this.now()) % 30000);
      this.err(`${level}${IG.strftime("%m%d %T", this.now())}.${us} ${String(pid).padStart(7)} ${at}] ${text}\n`);
    }
    /** Waits until test() says yes, at most ms: false then. */
    until(ms, test) {
      for (let left = ms; ; left -= 1000) {
        const r = test();
        if (r) return r;
        // the world stands still for a program in the background: it goes on waiting
        if (this.sh.job) this.sh.pass(ms === Infinity ? Infinity : left);
        if (left <= 0 || this.sh.job) return false;
        this.pass(Math.min(1000, left));
      }
    }
    /** Which cluster, user and namespace. Stops when there is none. calls: how often kubectl tries; first: gives the
     * manifest that it wants to check before anything else. */
    connect(calls = 5, first = () => "") {
      const { f, w, flavor } = this;
      const { contexts } = w.kube;
      const has = Object.prototype.hasOwnProperty;
      if (
        f.kubeconfig !== undefined &&
        f.kubeconfig !== "/dev/null" &&
        !this.ctx.vfs.exists(this.ctx.resolve(f.kubeconfig))
      )
        if (!/(^|\/)\.kube\/config$/.test(f.kubeconfig)) no(`stat ${f.kubeconfig}: no such file or directory`);
      let c = f.kubeconfig === "/dev/null" ? null : w.context();
      if (f.context !== undefined) {
        if (!has.call(contexts, f.context))
          throw new PrintError(`Error in configuration: context was not found for specified context: ${f.context}`);
        c = contexts[f.context];
      }
      if (f.cluster !== undefined) {
        const cluster = clusterNamed(w, f.cluster);
        if (!has.call(w.clusters, cluster)) no(`no server found for cluster "${f.cluster}"`);
        c = Object.assign({}, c, { cluster });
      }
      // `create rolebinding --user=jane`: there it is a list, and not who one is
      if (typeof f.user === "string") {
        const user = userNamed(f.user);
        if (!Object.values(contexts).some((k) => k.user === user)) no(`auth info "${f.user}" does not exist`);
        c = Object.assign({}, c, { user });
      }
      if (f["request-timeout"] !== undefined && !/^\d+(ns|us|µs|ms|s|m|h)?$/.test(f["request-timeout"]))
        no(
          "Invalid timeout value. Timeout must be a single integer in seconds, or an integer followed by a corresponding time unit (e.g. 1s | 2m | 3h)",
        );
      const cl = c && w.clusters[c.cluster];
      const at = f.server !== undefined ? f.server.replace(/\/$/, "") : cl ? cl.server : "http://localhost:8080";
      const [, host] = /^(?:https?:\/\/)?([^/]*)/.exec(at) || [];
      if (!cl || (f.server !== undefined && at !== cl.server)) {
        if (flavor === "oc" && !cl)
          no(
            `Missing or incomplete configuration info.  Please point to an existing, complete config file:\n\n\n  1. Via the command-line flag --kubeconfig\n  2. Via the KUBECONFIG environment variable\n  3. In your home directory as ~/.kube/config\n\nTo view or setup config directly use the 'config' command.\n\nℹ ${IG.t("先に {0} でログインします。", { 0: `oc login ${(Object.values(w.clusters).find((k) => k.openshift) || { server: "<server>" }).server} -u <user> -p <password>` })}`,
          );
        const dial = `dial tcp ${host.replace(/^localhost\b/, "127.0.0.1")}: connect: connection refused`;
        const file = first();
        if (file)
          no(
            `error validating ${quoted(file)}: error validating data: failed to download openapi: Get "${at}/openapi/v2?timeout=32s": ${dial}; if you choose to ignore these errors, turn validation off with --validate=false`,
          );
        for (let i = 0; i < calls; i++)
          this.log(
            "E",
            "memcache.go:381",
            `"Couldn't get current server API group list" err="Get \\"${at.replace(/^(?!http)/, "http://")}/api?timeout=32s\\": ${dial}"`,
          );
        throw new PrintError(
          `The connection to the server ${host} was refused - did you specify the right host or port?`,
        );
      }
      if (f["as-group"] && f.as === undefined)
        no(`requesting uid, groups or user-extra for ${c.user} without impersonating a user`);
      this.context = c;
      this.cl = cl;
      this.user = c.user;
      this.ns = f.namespace || c.namespace || "default";
      this.who = cl.whoIs(c.user, f.as, f["as-group"]);
      return cl;
    }
    /** The text of a file, for --from-file and the like. shown: its name in the words of an error. */
    file(name, shown = name, onError = (why) => no(`error reading ${shown}: ${why}`)) {
      const { ctx, sh } = this;
      const path = ctx.resolve(name);
      if (!ctx.vfs.exists(path)) return onError("no such file or directory");
      if (!sh.canRead(path)) return onError("permission denied");
      if (ctx.vfs.isDir(path)) return onError("is a directory");
      return ctx.vfs.read(path);
    }
    /** The object that a word names ("deploy/web"), as it is; stops when it is not there. */
    one(word) {
      return theOne(this, word).o;
    }
  }

  /* ================================================================ rights */
  /** Stops unless the user may do this. ns: null for all namespaces; name: of one object; sub: "scale", "log" … */
  function allow(x, verb, K, ns, name, sub) {
    const space = K.ns ? ns : null;
    const resource = K.plural + (sub ? "/" + sub : "");
    if (x.cl.may(x.who, { verb, group: K.group, resource, name, ns: space })) return;
    throw refusal(
      "Forbidden",
      `${K.full}${name ? ` "${name}"` : ""} is forbidden: User "${x.who.name}" cannot ${verb} resource "${resource}" in API group "${K.group}" ${space ? `in the namespace "${space}"` : "at the cluster scope"}`,
    );
  }

  /* ================================================================ manifests */
  /** What Go's JSON reader says about a text that JSON.parse refuses: {why, at: how many characters it has read}. */
  function jsonProblem(text) {
    try {
      JSON.parse(text);
      return null;
    } catch (e) {
      const [, at] = /position (\d+)/.exec(e.message) || [];
      if (at === undefined || Number(at) >= text.trimEnd().length) return { why: "unexpected EOF", at: 0 };
      const ch = text[Number(at)];
      const where = /property name/.test(e.message)
        ? "looking for beginning of object key string"
        : /',' or '}'/.test(e.message)
          ? "after object key:value pair"
          : /',' or ']'/.test(e.message)
            ? "after array element"
            : /':'/.test(e.message)
              ? "after object key"
              : /No number after minus/.test(e.message)
                ? "in numeric literal"
                : "looking for beginning of value";
      return { why: `invalid character ${ch === "'" ? "'\\''" : `'${ch}'`} ${where}`, at: Number(at) + 1 };
    }
  }
  /** Where the JSON value that begins at i ends. */
  function jsonEnd(text, i) {
    let depth = 0;
    for (const re = /"(?:[^"\\]|\\.)*"|[[\]{}]/gs; ;) {
      re.lastIndex = i;
      const m = re.exec(text);
      if (!m) return text.length;
      i = re.lastIndex;
      if (/[[{]/.test(m[0])) depth++;
      else if (/[\]}]/.test(m[0])) depth--;
      if (depth <= 0) return i;
    }
  }
  const NOTHING = /^\s*$/;
  /** The documents of a text one by one: JSON if it begins with a brace, or else YAML. */
  function* documentsOf(text, file) {
    let rest = String(text).replace(/^\uFEFF/, "");
    let read = 0;
    /** @type {{why: string, at: number}|null} */
    let wrong = null;
    while (/^\s*\{/.test(rest)) {
      const start = rest.indexOf("{");
      const end = jsonEnd(rest, start);
      wrong = jsonProblem(rest.slice(0, end));
      if (wrong) break;
      yield JSON.parse(rest.slice(0, end));
      read += end;
      rest = rest.slice(end);
    }
    if (NOTHING.test(rest)) return;
    // what is no JSON may still be YAML
    if (!wrong && read) wrong = jsonProblem(rest);
    const inJson = () =>
      no(`error parsing ${file}: ${wrong.at ? `json: offset ${read + wrong.at}: ` : ""}${wrong.why}`);
    try {
      for (const part of IG.yaml.parts(rest)) {
        const d = IG.yaml.parse(part, { v1: true });
        yield d;
        if (d !== null) wrong = null;
      }
    } catch (e) {
      if (!(e instanceof IG.yaml.YAMLError)) throw e;
      if (wrong) inJson();
      const where = /^invalid Yaml/.test(e.message) ? "" : "error converting YAML to JSON: ";
      no(`error parsing ${file}: ${where}${e.message}`);
    }
  }
  const STRINGS = /^(name|generateName|namespace|selfLink|uid|resourceVersion)$/;
  /** What Go says about a document that is not made like an object of Kubernetes, or "". */
  function misfit(d) {
    const kind = (v) => (Array.isArray(v) ? "array" : typeof v === "boolean" ? "bool" : typeof v);
    const bad = (v, field, type) => `json: cannot unmarshal ${kind(v)} into Go struct field ${field} of type ${type}`;
    if (!U.isObj(d)) return `json: cannot unmarshal ${kind(d)} into Go value of type unstructured.detector`;
    const { kind: k, apiVersion: v, metadata: md } = d;
    if (typeof k !== "string" || !k || (typeof v === "string" && v.split("/").length > 2))
      return `Object 'Kind' is missing in '${U.stable(d)}'`;
    if (v !== undefined && v !== null && typeof v !== "string")
      return bad(v, "metadataOnlyObject.TypeMeta.apiVersion", "string");
    if (md === undefined || md === null) return "";
    if (!U.isObj(md)) return bad(md, "metadataOnlyObject.metadata", "v1.ObjectMeta");
    for (const [name, x] of Object.entries(md)) {
      const field = `ObjectMeta.metadata.${name}`;
      const isMap = name === "labels" || name === "annotations";
      if (x === null || !(isMap || name === "finalizers" || STRINGS.test(name))) continue;
      if (STRINGS.test(name)) {
        if (typeof x !== "string") return bad(x, field, "string");
        continue;
      }
      if (isMap ? !U.isObj(x) : !Array.isArray(x)) return bad(x, field, isMap ? "map[string]string" : "[]string");
      const odd = Object.values(x).find((y) => typeof y !== "string" && y !== null);
      if (odd !== undefined) return bad(odd, field, "string");
    }
    return "";
  }
  /** Puts what is in a list of objects into `out`; anything else is one object itself. */
  function unpack(d, file, out) {
    if (d.items === undefined) return void (d.kind !== "List" && out.push({ file, doc: d }));
    const items = d.items || [];
    const cannot = (why) => no(`unable to decode ${quoted(file)}: ${why}`);
    if (!Array.isArray(items))
      cannot(`json: cannot unmarshal ${typeof items} into Go struct field decodeList.items of type []json.RawMessage`);
    const odd = items.find((i) => !U.isObj(i));
    if (odd !== undefined) cannot(`json: cannot unmarshal ${typeof odd} into Go value of type map[string]interface {}`);
    for (const i of items) {
      const own =
        i.kind || i.apiVersion ? i : Object.assign({ apiVersion: d.apiVersion, kind: d.kind.replace(/List$/, "") }, i);
      const why = misfit(own);
      if (own.kind && why) cannot(why);
      if (!own.kind || !own.apiVersion)
        throw new PrintError(
          `unable to get type info from the object "*unstructured.Unstructured": Object '${own.kind ? "apiVersion" : "Kind"}' is missing in 'object has no ${own.kind ? "apiVersion field" : "kind field "}'`,
        );
      unpack(own, file, out);
    }
  }
  const EXTENSION = /\.(json|yaml|yml)$/;
  /** The manifests of -f and -k: [{file, doc}]. What is wrong with one file goes to `errors`, the others go on. */
  function documents(x, errors) {
    const { f, ctx, w } = x;
    const files = f.filename || [];
    const out = [];
    const guard = (fn) => {
      try {
        fn();
      } catch (e) {
        if (!(e instanceof PrintError)) throw e;
        errors.push(e);
      }
    };
    // create, apply and replace look at a document first; what they find ends the reading of the file
    const strict = /^(create|apply|replace)$/.test(x.path) && !/^(ignore|false)$/i.test(f.validate || "");
    const take = (file, text) =>
      guard(() => {
        for (const doc of documentsOf(text, file)) {
          if (doc === null) continue;
          const lacks = strict && IG.k8s.lacks(doc);
          if (lacks)
            no(
              `error validating ${quoted(file)}: error validating data: ${lacks}; if you choose to ignore these errors, turn validation off with --validate=false`,
            );
          guard(() => {
            const why = misfit(doc);
            if (why) no(`unable to decode ${quoted(file)}: ${why}`);
            unpack(doc, file, out);
          });
        }
      });
    if (f.kustomize !== undefined) {
      if (files.length) no("only one of -f or -k can be specified");
      let docs;
      try {
        docs = IG.kustomize.build(ctx, f.kustomize, (line) => x.err(line + "\n"));
      } catch (e) {
        if (e instanceof TypeError || e instanceof RangeError) throw e;
        no(e.message.replace(/^error: |^Error: /i, ""));
      }
      return U.clone(docs).map((doc) => ({ file: f.kustomize, doc }));
    }
    let stdin = 0;
    for (const file of files) {
      if (file === "-") {
        if (stdin++) no("standard input cannot be used for multiple arguments");
        take("STDIN", ctx.stdin || "");
      } else if (/^https?:\/\//.test(file)) {
        const r = w.http(file, { kind: "host", host: ctx.host.name });
        if (!r || r.error) {
          const [, host = ""] = /^https?:\/\/([^/]+)/.exec(file) || [];
          if (/refused|Failed to connect/i.test((r || {}).error || ""))
            throw new PrintError(
              `The connection to the server ${host} was refused - did you specify the right host or port?`,
            );
          throw new PrintError(
            `Unable to connect to the server: dial tcp: lookup ${host.split(":")[0]} on 127.0.0.53:53: no such host`,
          );
        }
        if (r.status !== 200)
          no(
            `unable to read URL ${quoted(file)}, server reported ${r.status} ${r.statusText || { 401: "Unauthorized", 403: "Forbidden", 404: "Not Found" }[r.status] || ""}, status code=${r.status}`,
          );
        take(file, r.body);
      } else {
        const path = ctx.resolve(file);
        if (!ctx.vfs.exists(path)) no(`the path ${quoted(file)} does not exist`);
        if (!ctx.vfs.isDir(path))
          take(
            file,
            x.file(file, file, (why) => no(`open ${file}: ${why}`)),
          );
        else {
          const all = [];
          const walk = (dir, shown) => {
            for (const c of ctx.vfs.children(dir).sort((a, b) => (a.name < b.name ? -1 : 1)))
              if (c.dir) f.recursive && walk(c.path, `${shown}/${c.name}`);
              else if (EXTENSION.test(c.name)) all.push([`${shown}/${c.name}`, c.path]);
          };
          walk(path, file.replace(/(.)\/+$/, "$1"));
          if (!all.length) no(`error reading [${file}]: recognized file extensions are [.json .yaml .yml]`);
          for (const [shown, p] of all) take(shown, ctx.vfs.read(p));
        }
      }
    }
    return out;
  }

  /* ================================================================ which objects */
  const EVERY =
    "pods,replicationcontrollers,services,daemonsets,deployments,replicasets,statefulsets,horizontalpodautoscalers,cronjobs,jobs";
  const EXAMPLES =
    "You must provide one or more resources by argument or filename.\nExample resource specifications include:\n   '-f rsrc.yaml'\n   '--filename=rsrc.json'\n   '<resource> <name>'\n   '<resource>'";
  /** Kinds that are only a question to the API server: there is nothing to list. */
  const ASKED = /^(Binding|TokenReview|(Local|Self)?Subject\w+Reviews?)$/;
  /** The kind that a word means, or an error. */
  function kindOf(x, word) {
    const K = PLURALS[plural(word)];
    if (K && (!K.openshift || (x.cl && x.cl.openshift))) return K;
    const [type, ...group] = String(word).split(".");
    return no(
      `the server doesn't have a resource type ${quoted(type)}${group.length ? ` in group ${quoted(group.join("."))}` : ""}`,
    );
  }
  const notFound = (x, K, ns, name) =>
    refusal(
      "NotFound",
      K.ns && !x.cl.get("Namespace", null, ns) ? `namespaces "${ns}" not found` : `${K.full} "${name}" not found`,
    );
  /** The fields that can stand in --field-selector, by kind; the others only know the name and the namespace. */
  const FIELDS = {
    Pod: "spec.nodeName spec.restartPolicy spec.schedulerName spec.serviceAccountName spec.hostNetwork status.phase status.podIP status.nominatedNodeName",
    Event:
      "involvedObject.kind involvedObject.namespace involvedObject.name involvedObject.uid involvedObject.apiVersion involvedObject.resourceVersion involvedObject.fieldPath reason reportingComponent source type",
    Node: "spec.unschedulable",
    Secret: "type",
    Namespace: "status.phase",
    Service: "spec.clusterIP spec.type",
    ReplicationController: "status.replicas",
    ReplicaSet: "status.replicas",
    Job: "status.successful",
    CertificateSigningRequest: "spec.signerName",
  };
  /** What --field-selector asks for: a test for an object. */
  function fieldTest(K, text, label) {
    const own = (FIELDS[K.kind] || "").split(" ").filter(Boolean);
    const wrong = (why) =>
      refusal(
        "BadRequest",
        `Unable to find "${K.group}/${K.version}, Resource=${K.plural}" that match label selector ${quoted(label)}, field selector ${quoted(text)}: ${why}`,
      );
    const tests = text.split(",").map((part) => {
      const m = /^([^!=]+)(!=|==?)(.*)$/.exec(part);
      if (!m) no(`invalid selector: '${text}'; can't understand '${part}'`);
      const [, field, op, want] = m;
      if (!/^metadata\.(name|namespace)$/.test(field) && !own.includes(field))
        throw wrong(
          own.length || !K.group
            ? `field label not supported: ${field}`
            : `${quoted(field)} is not a known field selector: only "metadata.name", "metadata.namespace"`,
        );
      return (o) => {
        let v = field.split(".").reduce((at, k) => (at === undefined || at === null ? at : at[k]), o);
        if (field === "source") v = (o.source || {}).component;
        if (v === undefined || v === null) v = /unschedulable|hostNetwork/.test(field) ? false : "";
        return (String(v) === want) === (op !== "!=");
      };
    });
    return (o) => tests.every((t) => t(o));
  }
  /** What --selector asks for: a test for an object. */
  function labelTest(K, text, fields) {
    let sel;
    try {
      sel = selectorOf(text);
    } catch (e) {
      throw refusal(
        "BadRequest",
        `Unable to find "${K.group}/${K.version}, Resource=${K.plural}" that match label selector ${quoted(text)}, field selector ${quoted(fields)}: ${e.message}`,
      );
    }
    return (o) => selects(sel, (o.metadata || {}).labels || {});
  }
  /** The objects of a kind that a list shows, with the rights and the warnings of the API server. */
  function listed(x, K, ns, label = "", fields = "") {
    const space = K.ns ? ns : null;
    if (ASKED.test(K.kind))
      throw refusal("MethodNotAllowed", "the server does not allow this method on the requested resource");
    if (K.kind !== "Project") allow(x, "list", K, space);
    if (K.kind === "Endpoints") x.warn("v1 Endpoints is deprecated in v1.33+; use discovery.k8s.io/v1 EndpointSlice");
    if (K.kind === "ComponentStatus") x.warn("v1 ComponentStatus is deprecated in v1.19+");
    let all = x.cl.every(K.kind, space);
    if (label) all = all.filter(labelTest(K, label, fields));
    if (fields) all = all.filter(fieldTest(K, fields, label));
    if (K.kind === "Project") {
      const mine = x.cl.projectsFor(x.who);
      all = all.filter((o) => mine.includes(o.metadata.name));
    }
    if (K.kind === "Event") {
      const key = (o) => `${o.metadata.namespace}/${o.metadata.name}`;
      all.sort((a, b) => (key(a) < key(b) ? -1 : 1));
    }
    return all;
  }
  /** The objects that the words and options of a command mean.
   * opt: {every: a type alone means all of it, need: more rights that one object needs, raw: only read the manifests}
   * Returns {items: [{K, ns, name, o, file, doc}], errors, single, kinds}. Stops when kubectl cannot even ask. */
  function objects(x, words, opt = {}) {
    const { f, cl } = x;
    const everywhere = !!f["all-namespaces"];
    const label = f.selector || "";
    const fields = f["field-selector"] || "";
    const errors = [];
    const items = [];
    let args = words.slice();
    if (args.length > 1) {
      const types = [...new Set(args[0].split(","))];
      if (types.length > 1) args = types.flatMap((t) => args.slice(1).map((n) => `${t}/${n}`));
    }
    const slashes = args.filter((a) => a.includes("/")).length;
    if (slashes && slashes < args.length)
      no(
        `there is no need to specify a resource type as a separate argument when passing arguments in resource/name form (e.g. '${x.flavor} get resource/<resource_name>' instead of '${x.flavor} get resource resource/<resource_name>'`,
      );
    const pairs = slashes
      ? args.map((s) => {
          const seg = s.split("/");
          if (seg.length > 2) no("arguments in resource/name form may not have more than one slash");
          if (!seg[0] || !seg[1] || seg[0].includes(","))
            no("arguments in resource/name form must have a single resource and name");
          return seg;
        })
      : [];
    const types =
      !slashes && args.length
        ? [...new Set(args[0].split(",").flatMap((t) => (t.toLowerCase() === "all" ? EVERY.split(",") : [t])))]
        : [];
    const names = slashes ? [] : args.slice(1);
    const files = (f.filename || []).length > 0 || f.kustomize !== undefined;
    if (f.all && (label || fields)) no("setting 'all' parameter but found a non empty selector. ");
    const one = (K, ns, name, more = {}) => {
      try {
        allow(x, "get", K, ns, name);
        const o = cl.object(K.kind, K.ns ? ns : null, name);
        if (!o) throw notFound(x, K, ns, name);
        if (K.kind === "Endpoints")
          x.warn("v1 Endpoints is deprecated in v1.33+; use discovery.k8s.io/v1 EndpointSlice");
        items.push(Object.assign({ K, ns: K.ns ? ns : null, name, o }, more));
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        errors.push(e);
      }
    };
    if (files) {
      if (types.length)
        no("when paths, URLs, or stdin is provided as input, you may not specify resource arguments as well");
      if (pairs.length)
        no("resource/name arguments cannot be provided when paths, URLs, or stdin is provided as input");
      const docs = documents(x, errors);
      for (const { file, doc } of docs) {
        let K;
        try {
          K = cl.kindOf(doc, { file });
        } catch (e) {
          if (!(e instanceof ApiError)) throw e;
          errors.push(e);
          continue;
        }
        const md = doc.metadata || {};
        if (label && !selects(selectorOf(label), md.labels || {})) continue;
        const ns = K.ns ? md.namespace || x.ns : null;
        if (K.ns && f.namespace && md.namespace && md.namespace !== f.namespace)
          no(
            `the namespace from the provided object "${md.namespace}" does not match the namespace "${f.namespace}". You must pass '--namespace=${md.namespace}' to perform this operation.`,
          );
        if (opt.raw) items.push({ K, ns, name: md.name || "", o: null, file, doc });
        else one(K, ns, md.name, { file, doc });
      }
      return { items, errors, single: docs.length === 1, kinds: [...new Set(items.map((i) => i.K))] };
    }
    if (f.all || label || fields || (opt.every && types.length && !names.length)) {
      if (names.length) no("name cannot be provided when a selector is specified");
      if (pairs.length) no("selectors and the all flag cannot be used when passing resource/name arguments");
      if (!types.length) no("at least one resource must be specified to use a selector");
      const kinds = types.map((t) => kindOf(x, t));
      for (const K of kinds)
        try {
          for (const o of listed(x, K, everywhere ? null : x.ns, label, fields))
            items.push({ K, ns: o.metadata.namespace || null, name: o.metadata.name, o });
        } catch (e) {
          if (!(e instanceof ApiError)) throw e;
          errors.push(e);
        }
      return { items, errors, single: false, kinds, listed: true };
    }
    if (pairs.length || names.length) {
      const all = pairs.length
        ? pairs.map(([t, n]) => [kindOf(x, t), n])
        : (types.length > 1 ? no("you must specify only one resource") : names).map((n) => [kindOf(x, types[0]), n]);
      if (everywhere && all.some(([K]) => K.ns)) no("a resource cannot be retrieved by name across all namespaces");
      for (const [K, name] of all) one(K, x.ns, name);
      return { items, errors, single: all.length === 1, kinds: [...new Set(all.map(([K]) => K))] };
    }
    for (const t of types) kindOf(x, t);
    return no(types.length ? "resource(s) were provided, but no name was specified" : EXAMPLES);
  }
  /** One object that a command wants by its name ("deploy/web"), as it is; stops when it is not there. */
  function theOne(x, word, more = []) {
    const found = objects(Object.assign(Object.create(x), { f: { namespace: x.f.namespace } }), [word, ...more]);
    if (found.errors.length) throw found.errors[0];
    return found.items[0];
  }
  /** Tells what went wrong, one error alone in its own words, several one below the other. Returns the exit code. */
  function tell(x, errors) {
    for (const e of errors) x.err(((errors.length > 1 && e.many) || e.message) + "\n");
    return errors.length ? 1 : 0;
  }

  /* ================================================================ -o */
  const CHANGED =
    "go-template,go-template-file,json,jsonpath,jsonpath-as-json,jsonpath-file,kyaml,name,template,templatefile,yaml";
  /** What -o and --template ask for: {is, arg}. Files are read. */
  function formatOf(x, list) {
    const got = P.format(x.f.output, x.f.template, list);
    const file = /^(.*?)-?file$/.exec(got.is);
    if (!file) return got;
    const what = { "jsonpath": "template", "custom-columns": "columns" }[file[1]] || "template";
    const text = x.file(got.arg, got.arg, (why) => no(`error reading ${what} ${got.arg}, open ${got.arg}: ${why}`));
    return { is: file[1], arg: file[1] === "custom-columns" ? columnsOf(text) : text };
  }
  /** A file for -o custom-columns-file: the names in the first line, the paths in the second. */
  function columnsOf(text) {
    const [heads = [], paths = []] = text.split("\n").map((l) => l.trim().split(/\s+/).filter(Boolean));
    return heads.map((h, i) => `${h}:${paths[i] || ""}`).join(",");
  }
  /** An object in one of the formats. own: its keys stand in the order in which kubectl makes them. */
  function written(o, { is, arg }, own = false) {
    if (is === "json") return P.json(o, own);
    if (is === "yaml") return P.yaml(o);
    if (is === "kyaml") return P.kyaml(o);
    if (is === "jsonpath") return P.jsonpath(arg, o);
    if (is === "jsonpath-as-json") return P.jsonpath(arg, o, true);
    return P.template(arg, o);
  }
  /** Says what has happened to an object ("deployment.apps/web scaled"), or shows it with -o. */
  const formatted = (x) => (x.format = x.format || formatOf(x, CHANGED));
  function done(x, K, o, what, { own = false, dry = x.dry } = {}) {
    const { is } = formatted(x);
    const label = `${K.display}/${o.metadata.name}`;
    if (is === "name") x.say(label + "\n");
    else if (!is) x.say(`${label} ${what}${dry ? (dry === "server" ? " (server dry run)" : " (dry run)") : ""}\n`);
    else {
      if (is === "yaml" && x.written) x.say("---\n");
      x.written = (x.written || 0) + 1;
      x.say(written(o, x.format, own));
    }
  }
  /** --dry-run: "", "client" or "server". */
  function dryOf(x) {
    const v = x.f["dry-run"];
    if (v === undefined || v === "none") return "";
    if (v === "client" || v === "server") return v;
    if (v === "unchanged") {
      x.log("W", "helpers.go:714", "--dry-run is deprecated and can be replaced with --dry-run=client.");
      return "client";
    }
    const is = /^(1|t|true)$/i.test(v) ? "client" : /^(0|f|false)$/i.test(v) ? "none" : "";
    if (!is) no(`Invalid dry-run value (${v}). Must be "none", "server", or "client".`);
    x.log(
      "W",
      "helpers.go:704",
      `--dry-run=${v} is deprecated (boolean value) and can be replaced with --dry-run=${is}.`,
    );
    return is === "none" ? "" : is;
  }

  /* ================================================================ get */
  const COMMANDS = {};
  /** Sorts objects by a field: numbers and amounts by their size, texts as people count. */
  function sortedBy(list, path) {
    const steps = P.relaxed(path);
    const keyed = list.map((o) => ({ o, v: P.find(steps, o)[0] }));
    if (list.length && keyed.every((k) => k.v === undefined)) return null;
    const size = (v) => (typeof v === "string" && IG.kinds.AMOUNT.test(v) ? IG.policy.amount(v) : v);
    const none = (v) => v === undefined || v === null;
    return keyed
      .sort((a, b) => {
        if (none(a.v) || none(b.v)) return none(a.v) && none(b.v) ? 0 : none(a.v) ? -1 : 1;
        const [p, q] = [size(a.v), size(b.v)];
        if (typeof p === "number" && typeof q === "number") return p - q;
        return P.natural(String(a.v), String(b.v)) || 0;
      })
      .map((k) => k.o);
  }
  /** The tables of `get`: one for every kind. Returns what is written. */
  function tablesOf(x, parts, o) {
    const shown = x.shown();
    let out = "";
    for (const { K, list } of parts) {
      if (!list.length) continue;
      const rows = P.rowsOf(
        K.kind,
        list,
        shown,
        Object.assign({}, o, { prefix: o.kinds ? K.display + "/" : "", namespaces: o.everywhere && K.ns }),
      );
      out += (out && o.heads !== false ? "\n" : "") + P.table(rows) + "\n";
    }
    return out;
  }
  function raw(x) {
    const { f, pos } = x;
    if (pos.length) no("arguments may not be passed when --raw is specified");
    if (f.watch || f["watch-only"] || f.selector)
      no("--raw may not be specified with other flags that filter the server request or alter the output");
    if (f.output) no("--raw and --output are mutually exclusive");
    if (!/^\/|^https?:/.test(f.raw))
      no(`--raw must be a valid URL path: parse ${quoted(f.raw)}: invalid URI for request`);
    const cl = x.connect();
    const r = cl.apiAnswer(f.raw.replace(/^https?:\/\/[^/]+/, ""), x.who);
    if (r.reason) throw refusal(r.reason, r.message);
    if (r.http) {
      if (r.http.status < 400) return x.say(r.http.body);
      throw r.http.status === 404
        ? refusal("NotFound", "the server could not find the requested resource")
        : refusal(
            "InternalError",
            "an error on the server (" + quoted(r.http.body.trim()) + ") has prevented the request from succeeding",
          );
    }
    if (typeof r.body === "string") return x.say(r.body);
    return x.say(/^\/version/.test(f.raw) ? JSON.stringify(r.body, null, 2) : JSON.stringify(r.body) + "\n");
  }
  /** Looks again every second and lets `look` tell what is new, until it says "end" or nothing happens any more: at
   * most `most` seconds, or `quiet` seconds without news. */
  function watch(x, look, { most = 120, quiet = 25 } = {}) {
    const { sh } = x;
    const limited = sh.deadline !== Infinity;
    if (sh.job) return sh.pass(Infinity);
    for (let s = 0, still = 0; limited || (s < most && still < quiet); s++) {
      x.pass(1000);
      const news = look();
      if (news === "end") return undefined;
      still = news ? 0 : still + 1;
    }
    x.err(IG.t("ℹ 変化が止まったので、ここで Ctrl+C を押した扱いにしました（本物は待ち続けます）。\n"));
    return undefined;
  }
  COMMANDS.get = (x) => {
    const { f, pos } = x;
    if (f.raw !== undefined) return raw(x);
    const see = f.watch || f["watch-only"];
    const files = (f.filename || []).length || f.kustomize !== undefined;
    if (!pos.length && !files) {
      x.err(
        `You must specify the type of resource to get. Use "${x.flavor} api-resources" for a complete list of supported resources.\n\n`,
      );
      return usage(
        x,
        `Required resource not specified.\nUse "${x.flavor} explain <resource>" for a detailed description of that resource (e.g. ${x.flavor} explain pods).`,
      );
    }
    if (f["show-labels"] && f.output && f.output !== "wide")
      no(`--show-labels option cannot be used with ${f.output} printer`);
    if (see && f["sort-by"]) x.err("warning: --watch requested, --sort-by will be ignored for watch events received\n");
    const cl = x.connect();
    const found = objects(x, pos, { every: true });
    let { errors } = found;
    if (f["ignore-not-found"]) errors = errors.filter((e) => e.reason !== "NotFound");
    let { items } = found;
    const table = !f.output && !f.template ? true : f.output === "wide";
    if (found.single && errors.length) return tell(x, errors);
    if (see && found.kinds.length > 1) no("you may only specify a single resource type");
    const by = f["sort-by"];
    if (f.subresource && f.subresource !== "status") {
      if (f.subresource !== "scale") throw refusal("NotFound", "the server could not find the requested resource");
      items = items.map((i) => Object.assign({}, i, { o: scaleOf(i) }));
    }
    if (!table) {
      const format = formatOf(x);
      let list = items.map((i) => i.o);
      if (by && list.length)
        list =
          sortedBy(list, by) ||
          no(
            `couldn't find any field with path ${quoted(`{.${by.replace(/^\{?\.?|\}$/g, "")}}`)} in the list of objects`,
          );
      if (!list.length && f["ignore-not-found"]) return tell(x, errors);
      if (format.is === "name")
        for (const o of list) x.say(`${kindOf(x, KINDS[o.kind].full).display}/${o.metadata.name}\n`);
      else if (format.is === "custom-columns") x.say(P.customColumns(format.arg, list, !f["no-headers"]));
      else
        x.say(
          written(
            found.single && list.length === 1
              ? list[0]
              : { apiVersion: "v1", items: list, kind: "List", metadata: { resourceVersion: "" } },
            format,
          ),
        );
      if (see) sh(x);
      return tell(x, errors);
    }
    // objects of one kind that follow each other share a table
    const parts = [];
    for (const i of items) {
      const last = parts[parts.length - 1];
      if (last && last.K === i.K) last.list.push(i.o);
      else parts.push({ K: i.K, list: [i.o] });
    }
    const kinds = found.listed ? found.kinds : [...new Set(items.map((i) => i.K))];
    const o = {
      wide: f.output === "wide",
      everywhere: !!f["all-namespaces"],
      labels: (f["label-columns"] || []).filter(Boolean),
      showLabels: !!f["show-labels"],
      kinds: kinds.length > 1 || !!f["show-kind"],
      heads: f["no-headers"] ? false : undefined,
    };
    let empty = false;
    if (by && items.length) {
      if (kinds.length > 1)
        no(
          `couldn't find any field with path ${quoted(`{.${by.replace(/^\{?\.?|\}$/g, "")}}`)} in the list of objects`,
        );
      const list = sortedBy(
        items.map((i) => i.o),
        by,
      );
      if (list) parts[0] = { K: parts[0].K, list };
      else empty = true;
    }
    const text = empty || f["watch-only"] ? "" : f.subresource === "scale" ? scales(x, parts) : tablesOf(x, parts, o);
    x.say(f["server-print"] === false && !o.wide ? plainTable(x, parts, o) : text);
    if (see) {
      const row = (list) =>
        new Map(
          list.map((y) => [
            `${y.metadata.namespace}/${y.metadata.name}`,
            P.rowsOf(kinds[0].kind, [y], x.shown(), {
              wide: o.wide,
              labels: o.labels,
              showLabels: o.showLabels,
              namespaces: o.everywhere && kinds[0].ns,
              heads: false,
            })[0],
          ]),
        );
      const [K] = kinds;
      const head = P.rowsOf(
        K.kind,
        items.map((i) => i.o),
        x.shown(),
        Object.assign({}, o, { heads: undefined, namespaces: o.everywhere && K.ns }),
      );
      const width = head[0].map((_, c) => Math.max(...head.map((r) => r[c].length)) + 3);
      const only = pos.length > 1 || /\//.test(pos[0] || "") ? new Set(items.map((i) => i.name)) : null;
      const again = () =>
        row(
          listed(x, K, o.everywhere ? null : x.ns, f.selector, f["field-selector"]).filter(
            (y) => !only || only.has(y.metadata.name),
          ),
        );
      let headed = !!text || o.heads === false;
      const line = (cells) =>
        cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(Math.max(width[i], c.length + 3)))).join("") + "\n";
      // the age alone is no news
      const AGE = head[0].indexOf("AGE");
      const RESTARTS = head[0].indexOf("RESTARTS");
      const plain = (cells) =>
        cells.map((c, i) => (i === AGE ? "" : i === RESTARTS ? c.replace(/ \(.*/, "") : c)).join("\t");
      let before = row(items.map((i) => i.o));
      if (f["watch-only"]) before = again();
      watch(x, () => {
        const now = again();
        let news = false;
        for (const [name, cells] of now)
          if (!before.has(name) || plain(before.get(name)) !== plain(cells)) {
            if (!headed) x.say(line(head[0]));
            headed = true;
            x.say(line(cells));
            news = true;
          }
        for (const [name, cells] of before)
          if (!now.has(name)) {
            x.say(line(cells));
            news = true;
          }
        before = now;
        return news;
      });
      return 0;
    }
    if (!x.said && !errors.length && !f["ignore-not-found"])
      x.err(
        o.everywhere || kinds.some((K) => !K.ns)
          ? "No resources found\n"
          : `No resources found in ${x.ns} namespace.\n`,
      );
    if (cl.openshift && errors.some((e) => e.reason === "Forbidden")) return tell(x, errors);
    return tell(x, errors);
  };
  /** -w with -o: the objects again whenever they change; here only once. */
  const sh = (x) => watch(x, () => false);
  /** The table of --server-print=false: what kubectl knows by itself. */
  const plainTable = (x, parts, o) =>
    parts
      .map(({ K, list }) => {
        const age = x.shown().age;
        const rows = list.map((y) =>
          (o.everywhere && K.ns ? [y.metadata.namespace] : []).concat(y.metadata.name, age(y)),
        );
        if (o.heads !== false) rows.unshift((o.everywhere && K.ns ? ["NAMESPACE"] : []).concat("NAME", "AGE"));
        return P.table(rows) + "\n";
      })
      .join("\n");
  /** The subresource scale of an object. */
  function scaleOf({ K, o }) {
    if (!/^(Deployment|ReplicaSet|StatefulSet|ReplicationController)$/.test(K.kind))
      throw refusal("NotFound", "the server could not find the requested resource");
    const { creationTimestamp, name, namespace, resourceVersion, uid } = o.metadata;
    return {
      apiVersion: "autoscaling/v1",
      kind: "Scale",
      metadata: { creationTimestamp, name, namespace, resourceVersion, uid },
      spec: { replicas: o.spec.replicas === undefined ? 1 : o.spec.replicas },
      status: { replicas: (o.status || {}).replicas || 0, selector: P.selector(o.spec.selector) },
    };
  }
  const scales = (x, parts) =>
    P.table(
      [["NAME", "DESIRED", "AVAILABLE", "AGE"]].concat(
        parts.flatMap(({ list }) =>
          list.map((o) => [o.metadata.name, String(o.spec.replicas), String(o.status.replicas), x.shown().age(o)]),
        ),
      ),
    ) + "\n";

  /* ================================================================ describe */
  function describeOne(x, { o }) {
    const { cl, f } = x;
    const { name, namespace = "" } = o.metadata;
    const events =
      f["show-events"] === false
        ? null
        : cl
            .every("Event", o.kind === "Node" ? null : namespace || null)
            .filter((e) => {
              const on = e.involvedObject;
              return (
                on.kind === o.kind &&
                on.name === name &&
                (on.namespace || "") === (o.kind === "Node" ? on.namespace || "" : namespace)
              );
            })
            // those of the scheduler have no lastTimestamp: they stand at the top
            .sort((a, b) => (Date.parse(a.lastTimestamp) || 0) - (Date.parse(b.lastTimestamp) || 0));
    const own = x.flavor === "oc" && IG.ocDescribe[o.kind];
    return own ? own(o, x) : IG.kubeDescribe(o, { cl, now: x.now(), events });
  }
  COMMANDS.describe = (x) => {
    const { f, pos } = x;
    if (!pos.length && !(f.filename || []).length && f.kustomize === undefined)
      no(
        `You must specify the type of resource to describe. Use "${x.flavor} api-resources" for a complete list of supported resources.`,
      );
    x.connect();
    const found = objects(x, pos, { every: true });
    // describe pod web: every pod whose name begins so
    if (!found.items.length && pos.length === 2 && found.errors.every((e) => e.reason === "NotFound")) {
      const K = kindOf(x, pos[0]);
      const near = listed(x, K, x.ns).filter((o) => o.metadata.name.startsWith(pos[1]));
      for (const o of near) x.say(describeOne(x, { o }) + "\n");
      if (near.length) return 0;
    }
    found.items.forEach((i, n) => x.say((n ? "\n\n" : "") + describeOne(x, i)));
    if (!found.items.length && !found.errors.length)
      x.err(
        f["all-namespaces"] || found.kinds.some((K) => !K.ns)
          ? "No resources found\n"
          : `No resources found in ${x.ns} namespace.\n`,
      );
    return tell(x, found.errors);
  };

  /* ================================================================ events */
  COMMANDS.events = (x) => {
    const { f } = x;
    const cl = x.connect();
    const types = (f.types || []).map((t) => t.toLowerCase());
    if (types.some((t) => !/^(normal|warning)$/.test(t))) no("valid --types are Normal or Warning");
    let on = null;
    if (f.for !== undefined) {
      const seg = f.for.split("/");
      if (seg.length !== 2 || !seg[0] || !seg[1]) no("--for must be in resource/name form");
      const K = PLURALS[plural(seg[0])];
      if (!K) throw new PrintError(`the server doesn't have a resource type ${quoted(seg[0])}`);
      on = { K, name: seg[1] };
    }
    const everywhere = !!f["all-namespaces"];
    const EV = KINDS.Event;
    const take = () => {
      allow(x, "list", EV, everywhere ? null : x.ns);
      return cl
        .every("Event", everywhere ? null : x.ns)
        .filter(
          (e) =>
            (!types.length || types.includes(e.type.toLowerCase())) &&
            (!on || (e.involvedObject.kind === on.K.kind && e.involvedObject.name === on.name)),
        );
    };
    const list = take();
    const { is, arg } = formatOf(x, CHANGED);
    if (!list.length && !f.watch) {
      x.err(everywhere ? "No events found.\n" : `No events found in ${x.ns} namespace.\n`);
      return 0;
    }
    // kubectl does not know the kind of what it lists here, and it does not say so either
    if (is === "name") return 0;
    if (is) return x.say(written({ apiVersion: "v1", items: list, kind: "List", metadata: {} }, { is, arg }));
    const cells = (e) => {
      const { since } = x.shown();
      const { first, last, count } = P.moments(e);
      return (everywhere ? [e.metadata.namespace] : []).concat(
        count > 1 ? `${since(last)} (x${count} over ${since(first)})` : since(first),
        e.type,
        e.reason,
        `${e.involvedObject.kind}/${e.involvedObject.name}`,
        e.message.trim(),
      );
    };
    const heads = (everywhere ? ["NAMESPACE"] : []).concat("LAST SEEN", "TYPE", "REASON", "OBJECT", "MESSAGE");
    const rows = list.map(cells);
    x.say(P.table((f["no-headers"] ? [] : [heads]).concat(rows)) + "\n");
    if (f.watch) {
      const key = (e) => `${e.metadata.namespace}/${e.metadata.name}/${P.moments(e).count}`;
      const seen = new Set(list.map(key));
      const width = heads.map((h, c) => Math.max(...[heads].concat(rows).map((r) => r[c].length)) + 3);
      watch(x, () => {
        const fresh = take().filter((e) => !seen.has(key(e)));
        for (const e of fresh) {
          seen.add(key(e));
          x.say(
            cells(e)
              .map((c, i, all) => (i === all.length - 1 ? c : c.padEnd(width[i])))
              .join("") + "\n",
          );
        }
        return fresh.length > 0;
      });
    }
    return 0;
  };

  /* ================================================================ top */
  /** How much a node uses: its pods and what runs on it besides them. */
  function nodeUse(cl, n, loads) {
    const h = (what, k) => U.hash(n.name + what) % k;
    const use = { cpu: 45 + h("cpu", 30), mem: 230 + h("mem", 90) };
    if (n.role === "control-plane") {
      use.cpu += 60;
      use.mem += 420;
    }
    for (const p of cl.everyPod())
      if (p.node === n.name) {
        const u = cl.usageOf(p, loads);
        if (u) {
          use.cpu += u.cpu;
          use.mem += u.mem;
        }
      }
    return use;
  }
  const HEAVY = { cpu: (a, b) => b.cpu - a.cpu, memory: (a, b) => b.mem - a.mem };
  const measured = (x, cl) => {
    if (x.f["sort-by"] && !HEAVY[x.f["sort-by"]]) no("--sort-by accepts only cpu or memory");
    if (!cl.every("Deployment", "kube-system").some((d) => /metrics-server/.test(d.metadata.name)) && !cl.openshift)
      no("Metrics API not available");
  };
  /** A table whose last column is filled up too, as `top` writes it. */
  const filled = (rows) => P.table(rows.map((r) => r.concat(""))) + "\n";
  COMMANDS["top node"] = (x) => {
    const { f, pos } = x;
    if (pos.length > 1) usage(x, "node [NAME | -l label]");
    if (pos.length && f.selector) no("only one of NAME or selector can be provided");
    const cl = x.connect();
    measured(x, cl);
    const K = KINDS.Node;
    allow(x, pos.length ? "get" : "list", Object.assign({}, K, { group: "metrics.k8s.io" }), null, pos[0]);
    if (pos.length && !cl.nodes.some((n) => n.name === pos[0])) throw refusal("NotFound", `node "${pos[0]}" not found`);
    const test = f.selector ? labelTest(K, f.selector, "") : null;
    const loads = cl.loads();
    const list = cl.nodes
      .filter((n) => (!pos.length || n.name === pos[0]) && (!test || test({ metadata: { labels: cl.nodeLabels(n) } })))
      .sort((a, b) => (a.name < b.name ? -1 : 1))
      .map((n) => Object.assign({ n }, nodeUse(cl, n, loads)));
    if (!list.length) no("metrics not available yet");
    if (f["sort-by"]) list.sort(HEAVY[f["sort-by"]]);
    const share = (a, b) => `${Math.floor((a / b) * 100)}%`;
    const rows = list.map(({ n, cpu, mem }) =>
      cl.nodeState(n).ready
        ? [n.name, `${cpu}m`, share(cpu, n.cpu), `${Math.round(mem)}Mi`, share(mem, n.mem)]
        : [n.name, "<unknown>", "<unknown>", "<unknown>", "<unknown>"],
    );
    if (!f["no-headers"]) rows.unshift(["NAME", "CPU(cores)", "CPU(%)", "MEMORY(bytes)", "MEMORY(%)"]);
    return x.say(filled(rows));
  };
  COMMANDS["top pod"] = (x) => {
    const { f, pos } = x;
    if (pos.length > 1) usage(x, "pod [NAME | -l label]");
    if (pos.length && f.selector) no("only one of NAME or selector can be provided");
    const cl = x.connect();
    measured(x, cl);
    const everywhere = !!f["all-namespaces"];
    const K = Object.assign({}, KINDS.Pod, { group: "metrics.k8s.io" });
    allow(x, pos.length ? "get" : "list", K, everywhere ? null : x.ns, pos[0]);
    const tests = [
      f.selector ? labelTest(KINDS.Pod, f.selector, "") : null,
      f["field-selector"] ? fieldTest(KINDS.Pod, f["field-selector"], f.selector || "") : null,
    ].filter(Boolean);
    const loads = cl.loads();
    const pods = cl
      .everyPod()
      .filter((p) => (everywhere || p.ns === x.ns) && (!pos.length || p.name === pos[0]))
      .filter((p) => tests.every((t) => t(cl.podObject(p))))
      .sort((a, b) => (a.ns + "/" + a.name < b.ns + "/" + b.name ? -1 : 1));
    if (pos.length && !pods.length) throw notFound(x, KINDS.Pod, x.ns, pos[0]);
    const list = pods
      .map((p) => Object.assign({ p }, cl.usageOf(p, loads) || { cpu: -1, mem: -1 }))
      .filter((u) => u.cpu >= 0);
    if (!list.length) {
      if (pods.length) {
        const [p] = pods;
        const ago = x.now() - p.createdAt;
        no(
          `Metrics not available for pod ${p.ns}/${p.name}, age: ${Math.floor(ago / 1000)}.${String(ago % 1000).padStart(3, "0")}s`,
        );
      }
      x.err(everywhere ? "No resources found\n" : `No resources found in ${x.ns} namespace.\n`);
      return 0;
    }
    if (f["sort-by"]) list.sort(HEAVY[f["sort-by"]]);
    const own = ({ p, cpu, mem }) => {
      const boxes = cl.mainsOf(p);
      const part = (n, i) => (i ? Math.floor(n / boxes.length) : n - Math.floor(n / boxes.length) * (boxes.length - 1));
      return boxes.map((c, i) => [c.name, part(cpu, i), part(Math.round(mem), i)]);
    };
    const space = (p) => (everywhere ? [p.ns] : []);
    const rows = f.containers
      ? list.flatMap((u) => own(u).map(([name, cpu, mem]) => space(u.p).concat(u.p.name, name, `${cpu}m`, `${mem}Mi`)))
      : list.map((u) => space(u.p).concat(u.p.name, `${u.cpu}m`, `${Math.round(u.mem)}Mi`));
    if (!f["no-headers"])
      rows.unshift(
        (everywhere ? ["NAMESPACE"] : []).concat(
          f.containers ? ["POD", "NAME"] : ["NAME"],
          "CPU(cores)",
          "MEMORY(bytes)",
        ),
      );
    if (f.sum) {
      const blank = rows[0].slice(0, -2).map(() => "");
      const all = (k) => list.reduce((s, u) => s + Math.round(u[k]), 0);
      rows.push(blank.concat("________", "________"), blank.concat(`${all("cpu")}m`, `${all("mem")}Mi`));
    }
    return x.say(filled(rows));
  };

  /* ================================================================ about the cluster */
  const VERBS = "create,delete,deletecollection,get,list,patch,update,watch";
  const verbsOf = (K) =>
    ASKED.test(K.kind)
      ? "create"
      : K.kind === "ComponentStatus"
        ? "get,list"
        : K.kind === "Namespace"
          ? "create,delete,get,list,patch,update,watch"
          : VERBS;
  const categoryOf = (K) =>
    EVERY.split(",").includes(K.plural)
      ? "all"
      : /admissionregistration|apiextensions|apiregistration/.test(K.group)
        ? "api-extensions"
        : "";
  COMMANDS["api-resources"] = (x) => {
    const { f, pos } = x;
    if (pos.length) usage(x, `unexpected arguments: [${pos.join(" ")}]`);
    if (f.output && !/^(wide|name|json|yaml|kyaml)$/.test(f.output))
      P.format(f.output, undefined, "json,kyaml,name,wide,yaml");
    const by = f["sort-by"];
    if (by && !/^(name|kind)$/.test(by)) no("--sort-by accepts only name or kind");
    const cl = x.connect(1);
    let list = LIST.filter((K) => !K.openshift || cl.openshift)
      .filter((K) => f["api-group"] === undefined || K.group === f["api-group"])
      .filter((K) => f.namespaced === undefined || K.ns === f.namespaced)
      .filter((K) => (f.verbs || []).every((v) => verbsOf(K).split(",").includes(v)))
      .filter((K) => (f.categories || []).every((c) => categoryOf(K).split(",").includes(c)));
    const less = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    list = list.sort((a, b) =>
      by === "kind"
        ? less(a.kind, b.kind)
        : by === "name"
          ? less(a.plural, b.plural)
          : less(a.group, b.group) || less(a.plural, b.plural),
    );
    if (f.output === "name") return x.say(list.map((K) => K.full + "\n").join(""));
    if (/json|yaml/.test(f.output || ""))
      return x.say(
        written(
          {
            apiVersion: "v1",
            groupVersion: "",
            kind: "APIResourceList",
            resources: list.map((K) => ({
              group: K.group,
              kind: K.kind,
              name: K.plural,
              namespaced: K.ns,
              singularName: K.singular,
              verbs: verbsOf(K).split(","),
              version: K.version,
            })),
          },
          { is: f.output, arg: "" },
        ),
      );
    const wide = f.output === "wide";
    const rows = list.map((K) =>
      [K.plural, K.short.join(","), K.api, String(K.ns), K.kind].concat(wide ? [verbsOf(K), categoryOf(K)] : []),
    );
    if (!f["no-headers"])
      rows.unshift(
        ["NAME", "SHORTNAMES", "APIVERSION", "NAMESPACED", "KIND"].concat(wide ? ["VERBS", "CATEGORIES"] : []),
      );
    return x.say(P.table(rows) + "\n");
  };
  COMMANDS["api-versions"] = (x) => {
    if (x.pos.length) usage(x, `unexpected arguments: [${x.pos.join(" ")}]`);
    return x.say(x.connect(1).versions().join("\n") + "\n");
  };
  COMMANDS.version = (x) => {
    const { f, pos } = x;
    if (pos.length) no(`extra arguments: [${pos.join(" ")}]`);
    if (f.output !== undefined && !/^(json|yaml)$/.test(f.output)) no("--output must be 'yaml' or 'json'");
    const out = { clientVersion: CLIENT, kustomizeVersion: KUSTOMIZE };
    let refused = null;
    if (!f.client)
      try {
        out.serverVersion = x.connect(0).versionInfo();
      } catch (e) {
        if (!(e instanceof PrintError)) throw e;
        refused = e;
      }
    if (f.output === "json") x.say(JSON.stringify(out, null, 2) + "\n");
    else if (f.output === "yaml") x.say(P.yaml(out) + "\n");
    else {
      x.say(`Client Version: ${CLIENT.gitVersion}\nKustomize Version: ${KUSTOMIZE}\n`);
      if (out.serverVersion) {
        x.say(`Server Version: ${out.serverVersion.gitVersion}\n`);
        const { major, minor } = out.serverVersion;
        if (Math.abs(Number(minor) - Number(CLIENT.minor)) > 1)
          x.err(
            `WARNING: version difference between client (${CLIENT.major}.${CLIENT.minor}) and server (${major}.${minor}) exceeds the supported minor version skew of +/-1\n`,
          );
      }
    }
    if (refused) throw refused;
    return 0;
  };
  COMMANDS["cluster-info"] = (x) => {
    const HINT = "\nTo further debug and diagnose cluster problems, use 'kubectl cluster-info dump'.\n";
    let cl;
    try {
      cl = x.connect();
    } catch (e) {
      if (e instanceof PrintError) x.say(HINT);
      throw e;
    }
    allow(x, "list", KINDS.Service, "kube-system");
    x.say(`Kubernetes control plane is running at ${cl.server}\n`);
    for (const s of cl.every("Service", "kube-system")) {
      const labels = s.metadata.labels || {};
      if (labels["kubernetes.io/cluster-service"] !== "true") continue;
      const [port] = s.spec.ports;
      const scheme = port.name === "https" || port.port === 443 ? "https:" : "";
      const at = `${scheme}${s.metadata.name}${port.name ? ":" + port.name : ""}`;
      x.say(
        `${labels["kubernetes.io/name"] || s.metadata.name} is running at ${cl.server}/api/v1/namespaces/kube-system/services/${at}/proxy\n`,
      );
    }
    return x.say(HINT);
  };
  COMMANDS["cluster-info dump"] = (x) => {
    const { f, ctx } = x;
    const cl = x.connect();
    const spaces = f["all-namespaces"]
      ? cl.every("Namespace").map((n) => n.metadata.name)
      : f.namespaces || [...new Set([x.ns, "kube-system"])];
    const dir = f["output-directory"];
    const files = [];
    const put = (name, text) => (dir && dir !== "-" ? files.push([name, text]) : x.say(text));
    const list = (kind, ns) =>
      P.json(
        {
          kind: `${kind}List`,
          apiVersion: KINDS[kind].api,
          metadata: { resourceVersion: String(1000 + cl.seq * 7) },
          items: listed(x, KINDS[kind], ns).map(({ apiVersion, kind: k, ...more }) => P.sorted(more)),
        },
        true,
      );
    put("nodes.json", list("Node", null));
    for (const ns of spaces) {
      const at = (name) => `${ns}/${name}`;
      for (const [name, kind] of [
        ["events.json", "Event"],
        ["replication-controllers.json", "ReplicationController"],
        ["services.json", "Service"],
        ["daemonsets.json", "DaemonSet"],
        ["deployments.json", "Deployment"],
        ["replicasets.json", "ReplicaSet"],
        ["pods.json", "Pod"],
      ])
        put(at(name), list(kind, ns));
      for (const p of cl.everyPod().filter((q) => q.ns === ns))
        for (const c of cl.mainsOf(p)) {
          const { lines = [], error } = cl.podLogs(p, c.name);
          put(
            at(`${p.name}/logs.txt`),
            `==== START logs for container ${c.name} of pod ${ns}/${p.name} ====\n${error ? error + "\n" : lines.map((l) => l.text).join("")}==== END logs for container ${c.name} of pod ${ns}/${p.name} ====\n`,
          );
        }
    }
    if (files.length) {
      for (const [name, text] of files)
        ctx.vfs.write(ctx.resolve(`${dir}/${name}`), text, { mkdirs: true, owner: ctx.user });
      x.say(`Cluster info dumped to ${dir}\n`);
    }
    return 0;
  };

  /* ================================================================ auth */
  const KNOWN_VERBS =
    /^(\*|get|list|watch|create|update|patch|delete|deletecollection|use|bind|impersonate|escalate|approve|sign|proxy)$/;
  /** The rules of who asks, as `auth can-i --list` shows them: put together and sorted. */
  function accessRows(x) {
    const { cl, who } = x;
    const all = cl.rulesFor(who, x.ns);
    if (who.admin || who.groups.includes("system:masters"))
      if (!all.some((r) => (r.apiGroups || []).includes("*") && r.resources.includes("*")))
        all.push({ apiGroups: ["*"], resources: ["*"], verbs: ["*"] }, { nonResourceURLs: ["*"], verbs: ["*"] });
    const by = new Map();
    const urls = [];
    for (const r of all) {
      for (const u of r.nonResourceURLs || []) urls.push({ verbs: r.verbs, url: u });
      for (const g of r.apiGroups || [])
        for (const res of r.resources || [])
          for (const name of (r.resourceNames || []).length ? r.resourceNames : [""]) {
            const key = `${g}|${res}|${name}`;
            const old = by.get(key) || { group: g, res, name, verbs: [] };
            for (const v of r.verbs) if (!old.verbs.includes(v)) old.verbs.push(v);
            by.set(key, old);
          }
    }
    const rows = [...by.values()]
      .map((r) => ({
        key: `Verbs:[${r.verbs.join(" ")}],APIGroups:[${r.group}],Resources:[${r.res}],ResourceNames:[${r.name}]`,
        cells: [r.group ? `${r.res}.${r.group}` : r.res, "[]", `[${r.name}]`, `[${r.verbs.join(" ")}]`],
      }))
      .concat(
        urls.map((r) => ({
          key: `Verbs:[${r.verbs.join(" ")}],APIGroups:[],Resources:[],ResourceNames:[],NonResourceURLs:[${r.url}]`,
          cells: ["", `[${r.url}]`, "[]", `[${r.verbs.join(" ")}]`],
        })),
      );
    return rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).map((r) => r.cells);
  }
  COMMANDS["auth can-i"] = (x) => {
    const { f, pos } = x;
    if (f.list) {
      if (pos.length) no("list option must be specified with no arguments");
      x.connect(2);
      const rows = accessRows(x);
      if (!f["no-headers"]) rows.unshift(["Resources", "Non-Resource URLs", "Resource Names", "Verbs"]);
      return x.say(P.table(rows) + "\n");
    }
    if (pos.length < 2 || pos.length > 3)
      no(
        `you must specify two arguments: verb resource or verb resource/resourceName.\nSee '${x.flavor} auth can-i -h' for help and examples.`,
      );
    let cl;
    try {
      cl = x.connect(2);
    } catch (e) {
      if (/did you specify the right host/.test(e.message) && pos[1][0] !== "/")
        x.err(`Warning: the server doesn't have a resource type '${pos[1].split("/")[0]}'\n\n`);
      throw e;
    }
    const [verb, what] = pos;
    let ask;
    if (what[0] === "/") ask = { verb, url: what };
    else {
      const [type, name = pos[2]] = what.split("/");
      const K = PLURALS[plural(type)];
      if (type === "*") ask = { verb, group: "*", resource: "*", name, ns: x.ns };
      else if (!K || (K.openshift && !cl.openshift)) {
        x.err(`Warning: the server doesn't have a resource type '${type}'\n\n`);
        ask = { verb, group: "", resource: type, name, ns: f["all-namespaces"] ? null : x.ns };
      } else {
        if (!K.ns && !f["all-namespaces"])
          x.err(
            `Warning: resource '${K.plural}' is not namespace scoped${K.group ? ` in group '${K.group}'` : ""}\n\n`,
          );
        ask = {
          verb,
          group: K.group,
          resource: K.plural + (f.subresource ? "/" + f.subresource : ""),
          name,
          ns: K.ns && !f["all-namespaces"] ? x.ns : null,
        };
      }
    }
    if (!KNOWN_VERBS.test(verb)) x.err(`Warning: verb '${verb}' is not a known verb\n\n`);
    const yes = cl.may(x.who, ask);
    if (!f.quiet) x.say(yes ? "yes\n" : "no\n");
    return yes ? 0 : 1;
  };
  COMMANDS["auth whoami"] = (x) => {
    const cl = x.connect(2);
    const { name, groups } = x.who;
    const extra =
      x.f.as === undefined && !cl.openshift
        ? { "authentication.kubernetes.io/credential-id": [`X509SHA256=${IG.hash.sha256(cl.name + name)}`] }
        : null;
    const { is, arg } = formatOf(x, CHANGED);
    if (is)
      return x.say(
        written(
          {
            apiVersion: "authentication.k8s.io/v1",
            kind: "SelfSubjectReview",
            metadata: { creationTimestamp: new Date(x.now()).toISOString().replace(/\.\d+Z/, "Z") },
            status: { userInfo: Object.assign({ groups, username: name }, extra ? { extra } : {}) },
          },
          { is, arg },
        ),
      );
    const rows = [
      ["ATTRIBUTE", "VALUE"],
      ["Username", name],
      ["Groups", `[${groups.join(" ")}]`],
    ];
    for (const [k, v] of Object.entries(extra || {})) rows.push([`Extra: ${k}`, `[${v.join(" ")}]`]);
    return x.say(P.table(rows) + "\n");
  };

  /* ================================================================ config */
  const configFile = (x) =>
    x.f.kubeconfig || (x.ctx.env.KUBECONFIG || "").split(":")[0] || `${x.ctx.host.home}/.kube/config`;
  /** How oc calls a cluster in the kubeconfig: https://api.ocp.lab.local:6443 → api-ocp-lab-local:6443. */
  const nick = (cl) => cl.server.replace(/^https?:\/\//, "").replace(/\./g, "-");
  /** A context as the kubeconfig has it: {cluster, namespace, user}. */
  function asWritten(w, { cluster, namespace, user }) {
    const cl = w.clusters[cluster];
    const by = cl && cl.openshift ? nick(cl) : "";
    return { cluster: by || cluster, namespace, user: by && user ? `${user}/${by}` : user };
  }
  /** The names of --cluster and --user as the lab knows them: ocp, developer. */
  const clusterNamed = (w, name) =>
    (Object.values(w.clusters).find((c) => c.openshift && nick(c) === name) || { name }).name;
  const userNamed = (name) => name.replace(/\/[^/]+:\d+$/, "");
  /** The kubeconfig as an object. raw: with what is secret. */
  function kubeconfig(x, { minify = false, raw: open = false } = {}) {
    const { w } = x;
    const { contexts, current } = w.kube;
    const none = x.f.kubeconfig === "/dev/null";
    const names = none ? [] : Object.keys(contexts).filter((n) => !minify || n === (x.f.context || current));
    const made = (w.kube.more = w.kube.more || { clusters: {}, users: {} });
    const uniq = (list) => [...new Set(list)].filter(Boolean).sort();
    const keep = (text) => (open ? text : "DATA+OMITTED");
    const clusters = uniq(
      names.map((n) => contexts[n].cluster).concat(minify || none ? [] : Object.keys(made.clusters)),
    );
    const users = uniq(names.map((n) => contexts[n].user).concat(minify || none ? [] : Object.keys(made.users)));
    const list = (l) => (l.length ? l : null);
    return {
      "apiVersion": "v1",
      "clusters": list(
        clusters.map((name) => {
          const cl = w.clusters[name];
          return {
            cluster: cl
              ? {
                  "certificate-authority-data": keep(
                    U.b64(`-----BEGIN CERTIFICATE-----\n${U.b64(U.hex(cl.server, 90))}\n-----END CERTIFICATE-----\n`),
                  ),
                  "server": cl.server,
                }
              : Object.assign({ server: "" }, made.clusters[name]),
            name: asWritten(w, { cluster: name, namespace: "", user: "" }).cluster,
          };
        }),
      ),
      "contexts": list(
        names.sort().map((name) => {
          const { cluster, namespace, user } = asWritten(w, contexts[name]);
          return { context: Object.assign({ cluster }, namespace ? { namespace } : {}, { user }), name };
        }),
      ),
      "current-context": none ? "" : x.f.context || current || "",
      "kind": "Config",
      "users": list(
        users.map((name) => {
          const c = names.map((n) => contexts[n]).find((k) => k.user === name);
          const cl = c && w.clusters[c.cluster];
          const user = !cl
            ? made.users[name] || {}
            : cl.openshift
              ? c.out
                ? {}
                : { token: open ? cl.tokenOf(name) : "REDACTED" }
              : cl.flavor === "eks"
                ? {
                    exec: {
                      apiVersion: "client.authentication.k8s.io/v1beta1",
                      args: [
                        "--region",
                        "ap-northeast-1",
                        "eks",
                        "get-token",
                        "--cluster-name",
                        cl.name,
                        "--output",
                        "json",
                      ],
                      command: "aws",
                      env: null,
                      interactiveMode: "IfAvailable",
                      provideClusterInfo: false,
                    },
                  }
                : {
                    "client-certificate-data": keep(
                      U.b64(`-----BEGIN CERTIFICATE-----\n${U.b64(U.hex(name, 90))}\n-----END CERTIFICATE-----\n`),
                    ),
                    "client-key-data": keep(
                      U.b64(
                        `-----BEGIN RSA PRIVATE KEY-----\n${U.b64(U.hex(name + "key", 90))}\n-----END RSA PRIVATE KEY-----\n`,
                      ),
                    ),
                  };
          return { name: c ? asWritten(w, c).user : name, user };
        }),
      ),
    };
  }
  const exact = (x, n, text) => {
    if (x.pos.length === n) return;
    help(x);
    no(text || `Unexpected args: [${x.pos.join(" ")}]`);
  };
  const isContext = (x, name) => Object.prototype.hasOwnProperty.call(x.w.kube.contexts, name);
  COMMANDS["config current-context"] = (x) => {
    if (!x.w.kube.current || x.f.kubeconfig === "/dev/null") no("current-context is not set");
    return x.say(x.w.kube.current + "\n");
  };
  COMMANDS["config get-contexts"] = (x) => {
    const { f, pos } = x;
    const { contexts, current } = x.w.kube;
    if (f.output && f.output !== "name") no(`output must be one of '' or 'name': ${f.output}`);
    const known = f.kubeconfig === "/dev/null" ? [] : Object.keys(contexts).sort();
    const names = pos.length ? pos.filter((n) => known.includes(n)) : known;
    if (f.output === "name") x.say(names.map((n) => n + "\n").join(""));
    else {
      const rows = names.map((n) => {
        const { cluster, namespace, user } = asWritten(x.w, contexts[n]);
        return [n === current ? "*" : "", n, cluster || "", user || "", namespace || ""];
      });
      if (!f["no-headers"]) rows.unshift(["CURRENT", "NAME", "CLUSTER", "AUTHINFO", "NAMESPACE"]);
      if (rows.length) x.say(P.table(rows) + "\n");
    }
    return tell(
      x,
      pos.filter((n) => !known.includes(n)).map((n) => new PrintError(`error: context ${n} not found`)),
    );
  };
  COMMANDS["config use-context"] = (x) => {
    exact(x, 1);
    const [name] = x.pos;
    if (!isContext(x, name) || x.f.kubeconfig === "/dev/null") no(`no context exists with the name: "${name}"`);
    x.w.kube.current = name;
    return x.say(`Switched to context "${name}".\n`);
  };
  COMMANDS["config set-context"] = (x) => {
    const { f, pos } = x;
    const { kube } = x.w;
    if (pos.length > 1) usage(x, `Unexpected args: [${pos.join(" ")}]`);
    if (!pos.length && !f.current) no("you must specify a non-empty context name or --current");
    if (pos.length && f.current) no("you cannot specify both a context name and --current");
    if (f.current && (!kube.current || f.kubeconfig === "/dev/null")) no("no current context is set");
    const name = f.current ? kube.current : pos[0];
    const old = isContext(x, name) ? kube.contexts[name] : null;
    const next = Object.assign({ cluster: "", user: "" }, old);
    if (f.cluster !== undefined) next.cluster = clusterNamed(x.w, f.cluster);
    if (f.user !== undefined) next.user = userNamed(f.user);
    if (f.namespace !== undefined) next.namespace = f.namespace;
    kube.contexts[name] = next;
    return x.say(`Context "${name}" ${old ? "modified" : "created"}.\n`);
  };
  COMMANDS["config delete-context"] = (x) => {
    exact(x, 1);
    const [name] = x.pos;
    const { kube } = x.w;
    if (!isContext(x, name)) no(`cannot delete context ${name}, not in ${configFile(x)}`);
    if (kube.current === name)
      x.err('warning: this removed your active context, use "kubectl config use-context" to select a different one\n');
    delete kube.contexts[name];
    if (kube.current === name) kube.current = null;
    return x.say(`deleted context ${name} from ${configFile(x)}\n`);
  };
  COMMANDS["config rename-context"] = (x) => {
    exact(x, 2);
    const [from, to] = x.pos;
    const { kube } = x.w;
    if (!isContext(x, from)) no(`cannot rename the context "${from}", it's not in ${configFile(x)}`);
    if (isContext(x, to))
      no(`cannot rename the context "${from}", the context "${to}" already exists in ${configFile(x)}`);
    kube.contexts[to] = kube.contexts[from];
    delete kube.contexts[from];
    if (kube.current === from) kube.current = to;
    return x.say(`Context "${from}" renamed to "${to}".\n`);
  };
  COMMANDS["config get-clusters"] = (x) =>
    x.say(["NAME", ...(kubeconfig(x).clusters || []).map((c) => c.name)].map((n) => n + "\n").join(""));
  COMMANDS["config get-users"] = (x) =>
    x.say(["NAME", ...(kubeconfig(x).users || []).map((c) => c.name)].map((n) => n + "\n").join(""));
  const forget = (what) => (x) => {
    exact(x, 1);
    const [name] = x.pos;
    const key = what === "cluster" ? "clusters" : "users";
    if (!(kubeconfig(x)[key] || []).some((c) => c.name === name))
      no(`cannot delete ${what} ${name}, not in ${configFile(x)}`);
    delete x.w.kube.more[key][name];
    for (const c of Object.values(x.w.kube.contexts)) if (c[what] === name) c[what] = "";
    return x.say(`deleted ${what} ${name} from ${configFile(x)}\n`);
  };
  COMMANDS["config delete-cluster"] = forget("cluster");
  COMMANDS["config delete-user"] = forget("user");
  COMMANDS["config set-cluster"] = (x) => {
    exact(x, 1);
    kubeconfig(x);
    const { more } = x.w.kube;
    const old = more.clusters[x.pos[0]];
    more.clusters[x.pos[0]] = Object.assign({}, old, { server: x.f.server || (old || {}).server || "" });
    return x.say(`Cluster "${x.pos[0]}" set.\n`);
  };
  COMMANDS["config set-credentials"] = (x) => {
    exact(x, 1);
    kubeconfig(x);
    const { token, username, password } = x.f;
    const { more } = x.w.kube;
    more.users[x.pos[0]] = Object.assign(
      {},
      more.users[x.pos[0]],
      token ? { token: "REDACTED" } : {},
      username ? { username } : {},
      password ? { password: "DATA+OMITTED" } : {},
    );
    return x.say(`User "${x.pos[0]}" set.\n`);
  };
  /** contexts.NAME.namespace (or .cluster, .user) and current-context: what `config set` and `unset` can change. */
  function property(x, path, value) {
    const { kube } = x.w;
    if (path === "current-context") {
      kube.current = value || null;
      return;
    }
    const m = /^contexts\.(.+?)(?:\.(namespace|cluster|user))?$/.exec(path);
    if (!m) return;
    const [, name, field] = m;
    if (!field) {
      if (value === undefined) delete kube.contexts[name];
      return;
    }
    if (value === undefined) {
      if (isContext(x, name)) delete kube.contexts[name][field];
    } else kube.contexts[name] = Object.assign({ cluster: "", user: "" }, kube.contexts[name], { [field]: value });
  }
  COMMANDS["config set"] = (x) => {
    exact(x, 2);
    property(x, x.pos[0], x.pos[1]);
    return x.say(`Property "${x.pos[0]}" set.\n`);
  };
  COMMANDS["config unset"] = (x) => {
    exact(x, 1);
    property(x, x.pos[0]);
    return x.say(`Property "${x.pos[0]}" unset.\n`);
  };
  COMMANDS["config view"] = (x) => {
    const { f, pos } = x;
    if (pos.length) usage(x, `unexpected arguments: [${pos.join(" ")}]`);
    const { is, arg } = formatOf(x, CHANGED);
    if (f.minify && !x.w.kube.current && !f.context) no("current-context must exist in order to minify");
    return x.say(written(kubeconfig(x, { minify: f.minify, raw: f.raw || f.flatten }), { is: is || "yaml", arg }));
  };

  /* ================================================================ the rest */
  COMMANDS.completion = (x) => {
    const [shell, ...more] = x.pos;
    if (!shell) usage(x, "Shell not specified.");
    if (more.length) usage(x, "Too many arguments. Expected only the shell type.");
    if (!/^(bash|zsh|fish|powershell)$/.test(shell)) usage(x, `Unsupported shell type ${quoted(shell)}.`);
    return x.say(
      `\n# Copyright 2016 The Kubernetes Authors.\n#\n# Licensed under the Apache License, Version 2.0 (the "License");\n# you may not use this file except in compliance with the License.\n\n# ${shell} completion for kubectl\n${shell === "bash" ? "complete -o default -F __start_kubectl kubectl\n" : ""}`,
    );
  };
  COMMANDS["plugin list"] = (x) => {
    const { ctx } = x;
    const found = (ctx.env.PATH || "")
      .split(":")
      .flatMap((d) => (ctx.vfs.isDir(d) ? ctx.vfs.children(d).filter((c) => /^kubectl-/.test(c.name)) : []));
    if (!found.length) no("unable to find any kubectl plugins in your PATH");
    return x.say(
      "The following compatible plugins are available:\n\n" +
        found.map((c) => (x.f["name-only"] ? c.name : c.path) + "\n").join(""),
    );
  };
  COMMANDS.kustomize = (x) => {
    const { ctx, pos } = x;
    if (pos.length > 1) no("specify one path to kustomization.yaml");
    try {
      return x.say(
        IG.kustomize
          .build(ctx, pos[0] || ".", (line) => x.err(line + "\n"))
          .map((d) => P.yaml(d))
          .join("---\n"),
      );
    } catch (e) {
      if (e instanceof TypeError || e instanceof RangeError) throw e;
      return no(e.message.replace(/^error: /i, ""));
    }
  };
  COMMANDS.options = (x) => x.say(IG.kubeDocs.help("options", x.flavor));
  COMMANDS.explain = (x) => IG.kubeDocs.explain(x, { no, kindOf });

  /* ================================================================ the pods that a command means */
  /** Kinds with pods behind them. */
  const PODS_OF = /^(Pod|ReplicaSet|ReplicationController|StatefulSet|DaemonSet|Deployment|Job|Service)$/;
  /** The pods behind "web-1", "deploy/web", "svc/web" …, the best one first: {K, o, pods}. Waits until there is one.
   * what: what the command wants of them, in the words of its error; ms: how long it waits. */
  function podsBehind(x, target, { what = "cannot attach to", ms = 60e3 } = {}) {
    const { cl } = x;
    const { K, o, name, ns } = theOne(x, target.includes("/") ? target : `pods/${target}`);
    if (K.kind === "Pod")
      return { K, o, pods: [cl.podNamed(ns, name) || cl.leaving.find((p) => p.ns === ns && p.name === name)] };
    const type = `*${K.version}.${K.kind}`;
    if (!PODS_OF.test(K.kind)) no(`${what} ${type}: selector for ${type} not implemented`);
    let { selector: sel } = o.spec || {};
    if (/^(Service|ReplicationController)$/.test(K.kind)) {
      if (K.kind === "Service" && !Object.keys(sel || {}).length)
        no(`${what} ${type}: invalid service '${name}': Service is defined without a selector`);
      sel = { matchLabels: sel || {} };
    }
    const all = () => cl.everyPod().filter((p) => p.ns === ns && selects(sel, p.labels || {}));
    x.until(ms, () => all().length);
    const rank = (p) => {
      const { phase, ready, restarts } = cl.podStatus(p);
      return [p.node ? 0 : 1, phase === "Pending" ? 1 : 0, ready ? 0 : 1, restarts, p.createdAt];
    };
    const pods = all()
      .map((p) => ({ p, rank: rank(p) }))
      .sort((a, b) => {
        const i = a.rank.findIndex((v, n) => v !== b.rank[n]);
        return i < 0 ? (a.p.name < b.p.name ? -1 : 1) : a.rank[i] - b.rank[i];
      })
      .map(({ p }) => p);
    if (!pods.length) no("timed out waiting for the condition");
    return { K, o, pods };
  }

  /* ================================================================ the way in */
  /** The help of a command, to the standard output. */
  const help = (x) => x.say(IG.kubeDocs.help(x.path, x.flavor, x.ctx.env.HOME));
  /** Options that a command cannot do without, in the words of kubectl. */
  const NEEDS = {
    "autoscale": ["max"],
    "create cronjob": ["image", "schedule"],
    "create deployment": ["image"],
    "run": ["image"],
    "scale": ["replicas"],
  };
  function find(argv, flavor) {
    let path = "";
    const args = argv.slice();
    for (;;) {
      const [first] = bare(args, optionsOf(path, flavor));
      const name = first && childOf(path, first.word, flavor);
      if (!name || path === "help") return { path, args };
      args.splice(first.at, 1);
      path = path ? `${path} ${name}` : name;
    }
  }
  function unknown(word, flavor) {
    const w = word.toLowerCase();
    const near = topsOf(flavor).filter((c) => U.distance(w, c) <= 2 || c.startsWith(w) || (ALSO[c] || []).includes(w));
    no(
      `unknown command ${quoted(word)} for "${flavor}"${near.length ? `\n\nDid you mean this?\n${near.map((c) => `\t${c}`).join("\n")}` : ""}`,
    );
  }
  function start(argv, ctx, flavor) {
    const { path, args } = find(argv, flavor);
    const known = optionsOf(path, flavor);
    if (path && path !== "help" && isAbsent(path, flavor) && !args.some((a) => /^(-h|--help)$/.test(a)))
      throw new PrintError(IG.t("ℹ {0} はこのシミュレータでは未対応です。", { 0: `${flavor} ${path}` }));
    if (!path) {
      const [first] = bare(args, known);
      if (first) {
        if (argv[0][0] === "-") {
          ctx.err(`Error: flags cannot be placed before plugin name: ${argv[0]}\n`);
          return 1;
        }
        unknown(first.word, flavor);
      }
    }
    if (path === "help") {
      const words = args.filter((a) => a[0] !== "-");
      const at = find(words, flavor).path;
      if (words.length && !at) {
        ctx.err(`Unknown help topic [${words.map((s) => "`" + s + "`").join(" ")}]\n`);
        ctx.out("\n\n" + IG.kubeDocs.help("", flavor, ctx.env.HOME).replace(/^[^]*?\n\n(?=Basic Commands)/, ""));
      } else ctx.out(IG.kubeDocs.help(at, flavor, ctx.env.HOME));
      return 0;
    }
    const fn = (flavor === "oc" && COMMANDS[`oc ${path}`]) || COMMANDS[path];
    const wrong = (text) => no(`${text}\nSee '${[flavor, path].filter(Boolean).join(" ")} --help' for usage.`);
    const got = parse(args, known, wrong, !!(fn && fn.stops));
    const x = new Run(ctx, flavor, path, got);
    for (const [name, [, , why]] of Object.entries(OLD))
      if (got.f[name] !== undefined && known.long.get(name).old) x.err(`Flag --${name} has been deprecated, ${why}\n`);
    if (got.f.help || (!path && !got.pos.length)) return help(x);
    const lacks = (NEEDS[path] || []).filter((n) => got.f[n] === undefined);
    if (lacks.length) no(`required flag(s) ${lacks.map(quoted).join(", ")} not set`);
    // without "-- command" the words behind "--" are words as the others
    if (!(fn && fn.rest)) x.pos.push(...x.rest);
    if (fn) return fn(x);
    if (x.pos.length) usage(x, `unknown command ${quoted(x.pos.join(" "))}`);
    help(x);
    return 1;
  }
  /** Runs a command of kubectl (or, as flavor "oc", of oc). */
  function* kubectl(argv, ctx, flavor = "kubectl") {
    try {
      let r = start(argv, ctx, flavor);
      if (IG.bash.isTalk(r)) r = yield* r;
      return r && typeof r === "object" ? Object.assign({ out: "" }, r, r.job ? {} : { out: "" }) : { code: r || 0 };
    } catch (e) {
      if (!(e instanceof PrintError || e instanceof ApiError || e instanceof Stop)) throw e;
      if (e.message) ctx.err(e.message + "\n");
      return { code: (e instanceof Stop && e.code) || 1 };
    }
  }

  IG.kubectl = {
    COMMANDS,
    TOPS,
    ALIAS,
    ABSENT,
    NEEDS,
    CHANGED,
    EVERY,
    Run,
    run: kubectl,
    allow,
    describeOne,
    documents,
    done,
    formatted,
    dryOf,
    duration,
    find,
    formatOf,
    kindOf,
    labelTest,
    listed,
    documentsOf,
    nick,
    no,
    notFound,
    objects,
    optionsOf,
    parse,
    podsBehind,
    quoted,
    scaleOf,
    tell,
    theOne,
    topsOf,
    usage,
    watch,
    written,
  };
  IG.commands.kubectl = (argv, ctx) => kubectl(argv, ctx);
  IG.commands.k = IG.commands.kubectl;
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
