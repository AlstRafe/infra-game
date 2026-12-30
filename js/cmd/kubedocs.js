/* The texts of `kubectl explain` and of `kubectl COMMAND --help`, and those of oc: the real ones. tools/kube.js writes
 * them into kube.json and oc.json, which are fetched when a terminal opens beside a cluster (0.14 and 0.1 MB). */
(function (IG) {
  "use strict";
  const { KINDS, fieldsOf } = IG.kinds;
  const { PrintError } = IG.kubePrint;
  /** The two files: what is there of them, and what is on its way. */
  const files = { kube: null, oc: null };
  const loading = {};

  function fetchFile(name) {
    if (files[name] || loading[name] || typeof document !== "object" || typeof fetch !== "function") return;
    loading[name] = fetch(new URL(`${name}.json`, location.href))
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data) => {
        files[name] = data;
      })
      // offline: the next command that wants them tries again
      .catch(() => {})
      .finally(() => {
        loading[name] = null;
      });
  }
  /** A file; while it is on its way the command says so and ends. */
  function need(name) {
    if (files[name]) return files[name];
    fetchFile(name);
    throw new PrintError(IG.t("ℹ 説明を読み込んでいます。数秒後にもう一度実行してください。"));
  }

  /* ---------------------------------------------------------------- --help */
  /** "kubectl" → "oc" in a text of kubectl, not in addresses. */
  const asOc = (text) => text.replace(/\bkubectl\b(?![./])/g, "oc");
  /** The help of a command, "" for the program itself. */
  function help(path, flavor, home = "/root") {
    const { help: texts } = need("kube");
    let text;
    if (flavor === "oc") {
      const own = need("oc").help;
      const plain = path.replace(/^adm /, "");
      text = own[path] !== undefined ? own[path] : texts[plain] !== undefined ? asOc(texts[plain]) : own[""];
    } else text = texts[path] === undefined ? texts[""] : texts[path];
    return text.replace(/\$HOME\//g, `${home}/`);
  }

  /* ---------------------------------------------------------------- explain */
  const PLAIN = { s: "string", y: "string", t: "string", i: "integer", l: "integer", b: "boolean", n: "number" };
  const NAMED = { q: "Quantity", x: "IntOrString", o: "Object", t: "Time" };
  const typeName = (t) =>
    t[0] === "["
      ? `[]${typeName(t.slice(1))}`
      : t[0] === "{"
        ? `map[string]${typeName(t.slice(1))}`
        : PLAIN[t] || NAMED[t] || t;
  const within = (t) => t.replace(/^[[{]+/, "");
  /** Breaks lines at blanks so that none is longer than `width`; the breaks of the text stay. */
  function wrap(text, width) {
    let out = "";
    let at = 0;
    let gap = "";
    for (const part of text.split(/(\n|[^\S\n]+)/)) {
      if (part === "\n") {
        out += (at + gap.length > width ? "" : gap) + part;
        at = 0;
        gap = "";
      } else if (/^\s+$/.test(part)) gap = part;
      else if (part) {
        if (at + gap.length + part.length > width && at + gap.length > 1) {
          out += "\n";
          at = 0;
          gap = "";
        }
        out += gap + part;
        at += gap.length + part.length;
        gap = "";
      }
    }
    return out + gap;
  }
  const inset = (text, by) => by + text.replace(/\n/g, `\n${by}`);

  /** `kubectl explain TYPE.field.field`. */
  function explain(x, { no, kindOf }) {
    const { f, pos } = x;
    if (!pos.length)
      no(
        `You must specify the type of resource to explain. Use "${x.flavor} api-resources" for a complete list of supported resources.`,
      );
    if (pos.length > 1) no("We accept only this format: explain RESOURCE");
    const cl = x.connect(2);
    const [word, ...path] = pos[0].split(".");
    let K;
    try {
      K = kindOf(x, word);
    } catch (e) {
      throw new PrintError(e.message.replace(/^error: /, "")); // said without "error: " here
    }
    // the group may stand behind the name: deployments.apps.spec
    const group = K.group ? K.group.split(".") : [];
    if (group.length && group.every((g, i) => path[i] === g)) path.splice(0, group.length);
    const api = f["api-version"];
    if (api && api !== K.api)
      no(`couldn't find resource for "${api.includes("/") ? api : `/${api}`}, Resource=${K.plural}"`);
    if (f.output && !/^plaintext(-openapiv2)?$/.test(f.output)) no(`unrecognized format: ${f.output}`);
    const { docs } = need("kube");
    const all = cl.openshift ? Object.assign({}, docs, need("oc").docs) : docs;
    x.say(`${K.group ? `GROUP:      ${K.group}\n` : ""}KIND:       ${K.kind}\nVERSION:    ${K.version}\n\n`);
    if (!all[K.kind])
      throw new PrintError(
        IG.t("ℹ {0} の説明は収録していません。形は {1} で見られます。", {
          0: K.kind,
          1: `${x.flavor} get ${K.plural} -o yaml`,
        }),
      );
    let type = K.kind;
    let texts = [all[type][0]];
    let last;
    for (const name of path) {
      const of = within(type);
      const field = (fieldsOf(of) || {})[name];
      if (!field) no(`field ${JSON.stringify(path[path.length - 1])} does not exist`);
      ({ type } = field);
      const [text = "", values] = all[of][1][name] || [];
      last = { name, values };
      const deep = NAMED[within(type)] || within(type);
      texts = [text].concat(all[deep] ? [all[deep][0]] : []);
    }
    if (last) {
      x.say(`FIELD: ${last.name} <${typeName(type)}>\n`);
      x.say(last.values ? `ENUM:\n${last.values.map((v) => `    ${v}\n`).join("")}\n` : "\n\n");
    }
    const about = texts
      .filter(Boolean)
      .map((t) => `${t}\n`)
      .join("");
    x.say(`DESCRIPTION:\n${inset(wrap(about, 76), "    ")}\n`);
    const fields = (of) => Object.entries(fieldsOf(of) || {});
    if (!fields(within(type)).length) return x.say("\n");
    x.say("FIELDS:\n");
    const LIMIT = 4;
    const row = (of, name, { type: t, must }, by) => {
      const [, values] = all[of][1][name] || [];
      const some = values
        ? `${by}enum: ${values.slice(0, LIMIT).join(", ")}${values.length > LIMIT ? ", ...." : ""}\n`
        : "";
      return `${by}${name}\t<${typeName(t)}>${must ? " -required-" : ""}\n${some}`;
    };
    if (f.recursive) {
      const seen = [];
      const deep = (of, by) => {
        seen.push(of);
        for (const [name, field] of fields(of)) {
          x.say(row(of, name, field, by));
          const next = within(field.type);
          // a type that holds itself (JSONSchemaProps) is shown once
          if (!seen.includes(next)) deep(next, by + "  ");
        }
        seen.pop();
      };
      deep(within(type), "  ");
      return x.say("\n");
    }
    for (const [name, field] of fields(within(type))) {
      const [text] = all[within(type)][1][name] || [""];
      x.say(`${row(within(type), name, field, "  ")}${inset(wrap(text || "<no description>", 76), "    ")}\n\n`);
    }
    return x.say("\n");
  }

  IG.kubeDocs = {
    help,
    explain,
    /** Fetches the texts for a world with clusters. */
    start(w) {
      const all = Object.values(w.clusters || {});
      if (all.length) fetchFile("kube");
      if (all.some((cl) => cl.openshift)) fetchFile("oc");
    },
    /** Use these texts (tests read the files). */
    use(name, data) {
      files[name] = data;
    },
  };
  void KINDS;
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
