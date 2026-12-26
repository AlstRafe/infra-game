/* Helm (charts, releases, revisions) and Kustomize (bases, overlays, patches, generators) on the
 * simulated clusters. IG.gotpl renders the Go-template subset that charts and docker --format use; IG.kustomize.build
 * turns a kustomization directory into manifests (kubectl kustomize / apply -k use it too). */
(function (IG) {
  "use strict";
  const U = IG.util;
  const Y = IG.yaml;
  const VFS = IG.VFS;
  const C = (IG.commands = IG.commands || {});
  const ok = (out) => ({ out, code: 0 });
  const fail = (out, code = 1) => ({ out, code, err: true });

  /* ================================================================ Go templates (subset) */
  class TplError extends Error {}
  function lex(src, file) {
    const toks = [];
    let i = 0;
    while (i < src.length) {
      const s = src.indexOf("{{", i);
      if (s < 0) {
        toks.push({ text: src.slice(i) });
        break;
      }
      let text = src.slice(i, s);
      const e = src.indexOf("}}", s);
      if (e < 0) throw new TplError(`template: ${file}:${src.slice(0, s).split("\n").length}: unclosed action`);
      let body = src.slice(s + 2, e);
      if (body.startsWith("-")) {
        text = text.replace(/\s+$/, "");
        body = body.slice(1);
      }
      let trimNext = false;
      if (body.endsWith("-")) {
        trimNext = true;
        body = body.slice(0, -1);
      }
      if (text) toks.push({ text });
      toks.push({ act: body.trim(), line: src.slice(0, s).split("\n").length, at: s + 2 });
      i = e + 2;
      if (trimNext) while (i < src.length && /\s/.test(src[i])) i++;
    }
    return toks;
  }
  // tokens → tree of {text} | {act} | {kind:"if"|"range"|"with", branches:[{cond, body}], els}
  function parseTree(toks, file, defs) {
    let p = 0;
    function block(stopAt) {
      const out = [];
      while (p < toks.length) {
        const t = toks[p];
        if (t.text !== undefined) {
          out.push(t);
          p++;
          continue;
        }
        const a = t.act;
        if (/^\/\*[\s\S]*\*\/$/.test(a)) {
          p++;
          continue;
        }
        const kw = a.split(/\s+/)[0];
        if (kw === "end" || kw === "else") {
          if (!stopAt) throw new TplError(`template: ${file}:${t.line}: unexpected {{${kw}}}`);
          return out;
        }
        p++;
        if (kw === "if" || kw === "range" || kw === "with") {
          const cond = a.slice(kw.length).trim();
          const node = { kind: kw, branches: [{ cond, at: t.at, body: block(true) }], line: t.line };
          for (;;) {
            const st = toks[p];
            if (!st) throw new TplError(`template: ${file}:${t.line}: unexpected EOF`);
            p++;
            if (st.act === "end") break;
            const m = /^else(?:\s+if\s+(.+))?$/.exec(st.act);
            if (m && m[1]) node.branches.push({ cond: m[1], at: st.at, body: block(true) });
            else node.els = block(true);
          }
          out.push(node);
        } else if (kw === "define") {
          const name = JSON.parse(a.slice(6).trim());
          const body = block(true);
          if (!toks[p] || toks[p].act !== "end") throw new TplError(`template: ${file}:${t.line}: unexpected EOF`);
          p++;
          defs[name] = body;
        } else out.push(t);
      }
      if (stopAt) throw new TplError(`template: ${file}: unexpected EOF`);
      return out;
    }
    return block(false);
  }
  function splitTop(s, sep) {
    const out = [];
    let depth = 0,
      q = null,
      cur = "";
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) {
        cur += c;
        if (c === "\\" && q === '"') cur += s[++i] || "";
        else if (c === q) q = null;
        continue;
      }
      if (c === '"' || c === "`") q = c;
      if (c === "(") depth++;
      if (c === ")") depth--;
      if (depth === 0 && (sep === " " ? /\s/.test(c) : c === sep)) {
        if (cur.trim()) out.push(cur.trim());
        cur = "";
        continue;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }
  const empty = (v) =>
    v === undefined ||
    v === null ||
    v === false ||
    v === 0 ||
    v === "" ||
    (Array.isArray(v) && !v.length) ||
    (U.isObj(v) && !Object.keys(v).length);
  // o.none: what stands for a value that is not there (docker: "<no value>")
  const str = (v, o = {}) =>
    v === undefined || v === null
      ? v === null && o.none
        ? "<nil>"
        : o.none || ""
      : U.isObj(v)
        ? "map[" +
          Object.keys(v)
            .sort()
            .map((k) => `${k}:${str(v[k], o)}`)
            .join(" ") +
          "]"
        : Array.isArray(v)
          ? "[" + v.map((x) => str(x, o)).join(" ") + "]"
          : String(v);
  const toYaml = (v) => (v === undefined || v === null ? "null" : Y.stringify(v).replace(/\n$/, ""));
  const indent = (n, s) =>
    String(s)
      .split("\n")
      .map((l) => " ".repeat(n) + l)
      .join("\n");
  const FUNCS = {
    default: (d, v) => (empty(v) ? d : v),
    quote: (...v) => v.map((x) => JSON.stringify(str(x))).join(" "),
    squote: (...v) => v.map((x) => `'${str(x)}'`).join(" "),
    upper: (s) => str(s).toUpperCase(),
    lower: (s) => str(s).toLowerCase(),
    title: (s) => str(s).replace(/\b\w/g, (c) => c.toUpperCase()),
    trim: (s) => str(s).trim(),
    trunc: (n, s) => str(s).slice(0, n),
    trimSuffix: (x, s) => (str(s).endsWith(x) ? str(s).slice(0, -x.length) : str(s)),
    trimPrefix: (x, s) => (str(s).startsWith(x) ? str(s).slice(x.length) : str(s)),
    replace: (a, b, s) => str(s).split(a).join(b),
    contains: (x, s) => str(s).includes(str(x)),
    toYaml,
    toJson: (v) => JSON.stringify(v ?? null),
    nindent: (n, s) => "\n" + indent(n, s),
    indent,
    int: (v) => parseInt(v, 10) || 0,
    toString: str,
    b64enc: (s) => U.b64(str(s)),
    printf: (f, ...a) => {
      let i = 0;
      return str(f).replace(/%(-?)(0?)(\d*)(?:\.(\d+))?([sdvqtfx%])/g, (m, left, zero, width, cut, kind) => {
        if (kind === "%") return "%";
        const v = a[i++];
        let t = kind === "q" ? JSON.stringify(str(v)) : kind === "x" ? Number(v).toString(16) : str(v);
        if (cut) t = kind === "f" ? Number(v).toFixed(Number(cut)) : t.slice(0, Number(cut));
        return left ? t.padEnd(Number(width)) : t.padStart(Number(width), zero ? "0" : " ");
      });
    },
    print: (...v) => v.map((x) => str(x)).join(" "),
    println: (...v) => v.map((x) => str(x)).join(" ") + "\n",
    len: (v) => (v === undefined || v === null ? 0 : U.isObj(v) ? Object.keys(v).length : v.length),
    index: (v, ...keys) =>
      keys.reduce((x, k) => {
        if (x === undefined || x === null) return undefined;
        if (Array.isArray(x) && !(k in x)) throw new TplError(`error calling index: index out of range: ${k}`);
        return x[k];
      }, v),
    eq: (a, ...b) => b.some((x) => str(x) === str(a) && typeof x === typeof a),
    ne: (a, b) => str(a) !== str(b) || typeof a !== typeof b,
    lt: (a, b) => a < b,
    gt: (a, b) => a > b,
    le: (a, b) => a <= b,
    ge: (a, b) => a >= b,
    not: (v) => empty(v),
    and: (...v) => v.find(empty) ?? v[v.length - 1],
    or: (...v) => v.find((x) => !empty(x)) ?? v[v.length - 1],
    empty,
    list: (...v) => v,
    hasKey: (m, k) => U.isObj(m) && k in m,
    required: (msg, v) => {
      if (empty(v)) throw new TplError(msg);
      return v;
    },
  };
  /* o: {funcs (more functions), none (what stands for a missing value), strict(key): why a field that does not exist is
   * an error} */
  function render(src, data, file, defs = {}, o = {}) {
    const tree = parseTree(lex(src, file), file, defs);
    return run(tree, data, { root: data, defs, file, src, o });
  }
  function run(nodes, dot, env) {
    let out = "";
    for (const n of nodes) {
      if (n.text !== undefined) out += n.text;
      else if (n.act !== undefined) {
        env.at = n.at;
        if (/^\$?\w*\s*:?=/.test(n.act) && /:=/.test(n.act)) {
          const [name, expr] = n.act.split(/:=/);
          env.vars = Object.assign({}, env.vars, { [name.trim()]: pipe(expr.trim(), dot, env) });
          continue;
        }
        if (/^(template|include)\s/.test(n.act) && !/\|/.test(n.act)) {
          out += str(pipe(n.act.replace(/^template/, "include"), dot, env));
          continue;
        }
        out += str(pipe(n.act, dot, env), env.o);
      } else if (n.kind === "if") {
        const b = n.branches.find((x) => {
          env.at = x.at;
          return !empty(pipe(x.cond, dot, env));
        });
        out += b ? run(b.body, dot, env) : n.els ? run(n.els, dot, env) : "";
      } else if (n.kind === "with") {
        env.at = n.branches[0].at;
        const v = pipe(n.branches[0].cond, dot, env);
        out += !empty(v) ? run(n.branches[0].body, v, env) : n.els ? run(n.els, dot, env) : "";
      } else if (n.kind === "range") {
        let cond = n.branches[0].cond;
        let kv = null;
        const m = /^(\$\w+)\s*(?:,\s*(\$\w+))?\s*:=\s*(.+)$/.exec(cond);
        if (m) {
          kv = m[2] ? [m[1], m[2]] : [null, m[1]];
          cond = m[3];
        }
        env.at = n.branches[0].at;
        const v = pipe(cond, dot, env);
        const items = Array.isArray(v)
          ? v.map((x, i) => [i, x])
          : U.isObj(v)
            ? Object.keys(v)
                .sort()
                .map((k) => [k, v[k]])
            : [];
        if (!items.length && n.els) out += run(n.els, dot, env);
        for (const [k, x] of items) {
          const e2 = Object.assign({}, env);
          if (kv) e2.vars = Object.assign({}, env.vars, kv[0] ? { [kv[0]]: k } : {}, { [kv[1]]: x });
          out += run(n.branches[0].body, x, e2);
        }
      }
    }
    return out;
  }
  /** The fields `p` of a value; `t` is the whole term, for the error. */
  function path(obj, p, t, env) {
    let cur = obj;
    for (const k of p.split(".").filter(Boolean)) {
      const gone = cur === undefined || cur === null;
      if (env.o && env.o.strict && (gone || !U.isObj(cur) || !(k in cur))) {
        // Go names the place of the second field, if there is one
        const from = env.src.indexOf(t, env.at);
        const second = /^\.\w+(?=\.)|^\$\w*(?=\.)/.exec(t);
        const before = env.src.slice(0, from + (second ? second[0].length : 0));
        const line = before.split("\n");
        throw new TplError(
          `template: ${env.file}:${line.length}:${line[line.length - 1].length}: executing "${env.file}" at <${t}>: ${env.o.strict(k)}`,
        );
      }
      if (gone) return undefined;
      cur = cur[k];
    }
    return cur;
  }
  const here = (env) => `template: ${env.file}:${env.src.slice(0, env.at).split("\n").length}`;
  function term(t, dot, env) {
    if (t.startsWith("(")) {
      let depth = 0;
      let end = 0;
      do depth += t[end] === "(" ? 1 : t[end] === ")" ? -1 : 0;
      while (depth && ++end < t.length);
      return path(pipe(t.slice(1, end), dot, env), t.slice(end + 1), t, env);
    }
    if (/^"/.test(t)) return JSON.parse(t);
    if (/^`/.test(t)) return t.slice(1, -1);
    if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
    if (t === "true" || t === "false") return t === "true";
    if (t === "nil") return null;
    if (t === ".") return dot;
    if (t.startsWith("$.")) return path(env.root, t.slice(2), t, env);
    if (t === "$") return env.root;
    if (t.startsWith("$")) {
      const [v, ...rest] = t.split(".");
      if (!env.vars || !(v in env.vars)) throw new TplError(`template: ${env.file}: undefined variable "${v}"`);
      return path(env.vars[v], rest.join("."), t, env);
    }
    if (t.startsWith(".")) return path(dot, t.slice(1), t, env);
    throw new TplError(`${here(env)}: function "${t}" not defined`);
  }
  function pipe(expr, dot, env) {
    const own = (env.o && env.o.funcs) || {};
    let val;
    let first = true;
    for (const cmd of splitTop(expr, "|")) {
      const words = splitTop(cmd, " ");
      const fn = words[0];
      if (/^[a-zA-Z]\w*$/.test(fn) && !["true", "false", "nil"].includes(fn)) {
        const args = words.slice(1).map((w) => term(w, dot, env));
        if (!first) args.push(val);
        if (fn === "include") {
          const body = env.defs[args[0]];
          if (!body)
            throw new TplError(`template: ${env.file}: no template "${args[0]}" associated with template "gotpl"`);
          val = run(body, args[1], env);
        } else if (own[fn] || FUNCS[fn]) val = (own[fn] || FUNCS[fn])(...args);
        else throw new TplError(`${here(env)}: function "${fn}" not defined`);
      } else {
        val = term(fn, dot, env);
        if (typeof val === "function") val = val(...words.slice(1).map((w) => term(w, dot, env)));
        else if (words.length > 1)
          throw new TplError(`template: ${env.file}: can't give argument to non-function ${fn}`);
      }
      first = false;
    }
    return val;
  }
  IG.gotpl = { render, TplError, FUNCS };

  /* ================================================================ charts */
  const deployTpl = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ include "chart.fullname" . }}
  labels:
    {{- include "chart.labels" . | nindent 4 }}
spec:
  replicas: {{ .Values.replicaCount }}
  selector:
    matchLabels:
      app.kubernetes.io/name: {{ .Chart.Name }}
      app.kubernetes.io/instance: {{ .Release.Name }}
  template:
    metadata:
      labels:
        app.kubernetes.io/name: {{ .Chart.Name }}
        app.kubernetes.io/instance: {{ .Release.Name }}
    spec:
      containers:
        - name: {{ .Chart.Name }}
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}"
          ports:
            - containerPort: {{ .Values.containerPort }}
          {{- with .Values.resources }}
          resources:
            {{- toYaml . | nindent 12 }}
          {{- end }}
`;
  const svcTpl = `apiVersion: v1
kind: Service
metadata:
  name: {{ include "chart.fullname" . }}
  labels:
    {{- include "chart.labels" . | nindent 4 }}
spec:
  type: {{ .Values.service.type }}
  selector:
    app.kubernetes.io/name: {{ .Chart.Name }}
    app.kubernetes.io/instance: {{ .Release.Name }}
  ports:
    - port: {{ .Values.service.port }}
      targetPort: {{ .Values.containerPort }}
`;
  const helpers = `{{- define "chart.fullname" -}}
{{- if contains .Chart.Name .Release.Name }}{{ .Release.Name | trunc 63 }}{{ else }}{{ printf "%s-%s" .Release.Name .Chart.Name | trunc 63 }}{{ end }}
{{- end }}

{{- define "chart.labels" -}}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
app.kubernetes.io/name: {{ .Chart.Name }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Values.image.tag | default .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}
`;
  const notes = `1. {{ .Chart.Name }} is running in namespace {{ .Release.Namespace }}.
   kubectl get pods -n {{ .Release.Namespace }} -l app.kubernetes.io/instance={{ .Release.Name }}
2. From inside the cluster: http://{{ include "chart.fullname" . }}.{{ .Release.Namespace }}.svc:{{ .Values.service.port }}/
`;
  function chartFiles(name, version, appVersion, repo, port, desc) {
    return {
      "Chart.yaml": `apiVersion: v2\nname: ${name}\ndescription: ${desc}\ntype: application\nversion: ${version}\nappVersion: "${appVersion}"\n`,
      "values.yaml": `# Default values for ${name}.\nreplicaCount: 1\n\nimage:\n  repository: ${repo}\n  # Overrides the image tag whose default is the chart appVersion.\n  tag: ""\n\ncontainerPort: ${port}\n\nservice:\n  type: ClusterIP\n  port: ${port}\n\nresources: {}\n`,
      "templates/_helpers.tpl": helpers,
      "templates/deployment.yaml": deployTpl,
      "templates/service.yaml": svcTpl,
      "templates/NOTES.txt": notes,
    };
  }
  // the chart repository the lab serves (helm repo add lab https://charts.lab.local)
  const REPOS = {
    "https://charts.lab.local": {
      web: [
        ["1.3.0", "1.27", "nginx", 80, "A web server (nginx) for the lab"],
        ["1.2.0", "1.25", "nginx", 80, "A web server (nginx) for the lab"],
      ],
      cache: [["0.4.1", "7", "redis", 6379, "An in-memory cache (redis) for the lab"]],
    },
  };
  IG.helmRepos = REPOS;
  function repoChart(url, chart, version) {
    const list = (REPOS[url.replace(/\/+$/, "")] || {})[chart];
    if (!list) return null;
    const v = version ? list.find((x) => x[0] === version) : list[0];
    return v ? chartFiles(chart, ...v) : null;
  }
  function readDir(vfs, dir) {
    const files = {};
    const walk = (d, pre) => {
      for (const c of vfs.children(d)) {
        if (c.dir) walk(c.path, pre + c.name + "/");
        else files[pre + c.name] = vfs.read(c.path);
      }
    };
    walk(dir, "");
    return files;
  }
  function loadChartFiles(files, where) {
    if (!files["Chart.yaml"]) throw new Error(`Error: validation: chart.metadata is required`);
    let meta;
    try {
      meta = Y.parseAll(files["Chart.yaml"])[0] || {};
    } catch (e) {
      throw new Error(`Error: cannot load Chart.yaml: error converting YAML to JSON: ${e.message}`, { cause: e });
    }
    if (!meta.name) throw new Error(`Error: validation: chart.metadata.name is required`);
    if (!meta.version) throw new Error(`Error: validation: chart.metadata.version is required`);
    let values;
    try {
      values = (files["values.yaml"] && Y.parseAll(files["values.yaml"])[0]) || {};
    } catch (e) {
      throw new Error(`Error: cannot load values.yaml: error converting YAML to JSON: ${e.message}`, { cause: e });
    }
    return {
      name: String(meta.name),
      version: String(meta.version),
      appVersion: meta.appVersion === undefined ? "" : String(meta.appVersion),
      description: meta.description || "",
      files,
      values,
      where,
    };
  }
  function helmHome(ctx) {
    return ctx.shell.home() + "/.config/helm";
  }
  function repos(ctx) {
    const t = ctx.vfs.read(helmHome(ctx) + "/repositories.yaml");
    if (!t) return [];
    try {
      return ((Y.parseAll(t)[0] || {}).repositories || []).filter((r) => r && r.name);
    } catch {
      return [];
    }
  }
  function saveRepos(ctx, list) {
    ctx.vfs.mkdirp(helmHome(ctx), { owner: ctx.user, group: ctx.host.primaryGroup(ctx.user) });
    ctx.vfs.write(
      helmHome(ctx) + "/repositories.yaml",
      Y.stringify({ apiVersion: "", generated: "0001-01-01T00:00:00Z", repositories: list }),
      { owner: ctx.user, group: ctx.host.primaryGroup(ctx.user), mode: 0o600 },
    );
  }
  // CHART = ./dir | repo/chart (after helm repo add)
  function findChart(ctx, ref, version) {
    const p = ctx.resolve(ref);
    if (ctx.vfs.isDir(p)) return loadChartFiles(readDir(ctx.vfs, p), ref);
    if (ref.startsWith(".") || ref.startsWith("/") || ref.startsWith("~"))
      throw new Error(`Error: path "${ref}" not found`);
    const [rname, chart] = ref.split("/");
    if (!chart) throw new Error(`Error: non-absolute URLs should be in form of repo_name/path_to_chart, got: ${ref}`);
    const r = repos(ctx).find((x) => x.name === rname);
    if (!r) throw new Error(`Error: repo ${rname} not found`);
    const files = repoChart(r.url, chart, version);
    if (!files)
      throw new Error(
        version
          ? `Error: chart "${chart}" matching ${version} not found in ${rname} index. (try 'helm repo update'): no chart version found for ${chart}-${version}`
          : `Error: chart "${chart}" not found in ${rname} index. (try 'helm repo update'): no chart name found`,
      );
    return loadChartFiles(files, ref);
  }

  /* ---------------------------------------------------------------- values */
  function parseScalar(v, asString) {
    if (asString) return v;
    if (/^-?\d+$/.test(v)) return Number(v);
    if (v === "true" || v === "false") return v === "true";
    if (v === "null") return null;
    return v;
  }
  function setPath(obj, key, val) {
    const parts = key.match(/(\\\.|[^.])+/g).map((p) => p.replace(/\\\./g, "."));
    let cur = obj;
    parts.forEach((p, i) => {
      const m = /^(.+)\[(\d+)\]$/.exec(p);
      const k = m ? m[1] : p;
      if (i === parts.length - 1 && !m) {
        cur[k] = val;
        return;
      }
      if (m) {
        if (!Array.isArray(cur[k])) cur[k] = [];
        const idx = Number(m[2]);
        if (i === parts.length - 1) cur[k][idx] = val;
        else cur = cur[k][idx] = U.isObj(cur[k][idx]) ? cur[k][idx] : {};
      } else cur = cur[k] = U.isObj(cur[k]) ? cur[k] : {};
    });
  }
  function userValues(ctx, a) {
    let vals = {};
    for (const f of U.list(a.flags.f || a.flags.values)) {
      const p = ctx.resolve(f);
      if (!ctx.vfs.isFile(p)) throw new Error(`Error: open ${f}: no such file or directory`);
      let v;
      try {
        v = Y.parseAll(ctx.vfs.read(p))[0];
      } catch (e) {
        throw new Error(`Error: failed to parse ${f}: error converting YAML to JSON: ${e.message}`, { cause: e });
      }
      vals = U.merge(vals, v || {});
    }
    for (const [flag, asString] of /** @type {[string, boolean][]} */ ([
      ["set", false],
      ["set-string", true],
    ]))
      for (const s of U.list(a.flags[flag]))
        for (const kv of splitTop(String(s), ",")) {
          const eq = kv.indexOf("=");
          if (eq < 1) throw new Error(`Error: failed parsing --${flag} data: key "${kv}" has no value`);
          setPath(vals, kv.slice(0, eq), parseScalar(kv.slice(eq + 1), asString));
        }
    return vals;
  }
  function deepMerge(base, over) {
    if (!U.isObj(over)) return U.clone(over);
    const out = U.isObj(base) ? U.clone(base) : {};
    for (const [k, v] of Object.entries(over))
      out[k] = U.isObj(v) && U.isObj(out[k]) ? deepMerge(out[k], v) : U.clone(v);
    return out;
  }

  /* ---------------------------------------------------------------- render */
  function renderChart(chart, rel, vals) {
    const values = deepMerge(chart.values, vals);
    const data = {
      Values: values,
      Release: {
        Name: rel.name,
        Namespace: rel.ns,
        Revision: rel.revision || 1,
        IsInstall: !!rel.install,
        IsUpgrade: !rel.install,
        Service: "Helm",
      },
      Chart: { Name: chart.name, Version: chart.version, AppVersion: chart.appVersion, Description: chart.description },
      Capabilities: { KubeVersion: { Version: "v1.30.4" } },
    };
    const defs = {};
    const names = Object.keys(chart.files)
      .filter((f) => f.startsWith("templates/"))
      .sort();
    for (const f of names.filter((f) => /\/_[^/]*$/.test(f))) render(chart.files[f], data, chart.name + "/" + f, defs);
    const parts = [];
    let notesText = "";
    for (const f of names) {
      if (/\/_[^/]*$/.test(f)) continue;
      const outText = render(chart.files[f], data, chart.name + "/" + f, defs);
      if (/NOTES\.txt$/.test(f)) {
        notesText = outText;
        continue;
      }
      if (!/\.(ya?ml|json)$/.test(f) || !outText.trim()) continue;
      parts.push({ file: `${chart.name}/${f}`, text: outText.replace(/\s+$/, "") + "\n" });
    }
    const docs = [];
    for (const p of parts) {
      let ds;
      try {
        ds = Y.parseAll(p.text).filter((d) => d);
      } catch (e) {
        throw new Error(`Error: YAML parse error on ${p.file}: error converting YAML to JSON: ${e.message}`, {
          cause: e,
        });
      }
      for (const d of ds) docs.push({ file: p.file, doc: d });
    }
    const manifest = parts.map((p) => `---\n# Source: ${p.file}\n${p.text}`).join("");
    return { manifest, docs, notes: notesText, values };
  }

  /* ---------------------------------------------------------------- releases */
  function store(cl) {
    return (cl.helm = cl.helm || {});
  }
  function revisions(cl, ns, name) {
    return store(cl)[ns + "/" + name] || [];
  }
  function current(cl, ns, name) {
    const r = revisions(cl, ns, name);
    for (let i = r.length - 1; i >= 0; i--) if (r[i].status !== "superseded") return r[i];
    return r[r.length - 1] || null;
  }
  function stamp(ms) {
    const d = new Date(ms);
    const p = (n, l = 2) => String(n).padStart(l, "0");
    return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}.${p(d.getUTCMilliseconds(), 3)}${p(U.hash(String(ms)) % 1e6, 6)} +0000 UTC`;
  }
  const longDate = (ms) =>
    new Date(ms).toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) ([\d:]+) GMT$/, "$1 $3 $2 $5 $4");
  // apply a rendered release; objects the previous revision had and this one lacks are removed
  function deploy(cl, ns, docs, prevDocs, user) {
    const errs = [];
    for (const { file, doc } of docs) {
      const md = (doc.metadata = doc.metadata || {});
      md.namespace = md.namespace || ns;
      md.labels = Object.assign({ "app.kubernetes.io/managed-by": "Helm" }, md.labels || {});
      md.annotations = Object.assign({}, md.annotations || {}, {
        "meta.helm.sh/release-name": "",
        "meta.helm.sh/release-namespace": ns,
      });
      try {
        cl.apply(doc, ns, { file, user });
      } catch (e) {
        errs.push(e.message.replace(/^error: /, ""));
      }
    }
    const keep = new Set(docs.map(({ doc }) => doc.kind + "/" + doc.metadata.namespace + "/" + doc.metadata.name));
    for (const { doc } of prevDocs || [])
      if (!keep.has(doc.kind + "/" + (doc.metadata.namespace || ns) + "/" + doc.metadata.name))
        cl.remove(doc.kind, doc.metadata.namespace || ns, doc.metadata.name);
    cl.reconcile();
    return errs;
  }
  function ready(cl, docs) {
    return docs.every(({ doc }) => doc.kind !== "Deployment" || cl.healthy(doc.metadata.namespace, doc.metadata.name));
  }
  function relDocs(rev) {
    return rev
      ? Y.parseAll(rev.manifest)
          .filter((d) => d)
          .map((doc) => ({ doc }))
      : [];
  }
  function statusText(rev, ns, showNotes = true) {
    return (
      `NAME: ${rev.name}\nLAST DEPLOYED: ${longDate(rev.updated)}\nNAMESPACE: ${ns}\nSTATUS: ${rev.status}\nREVISION: ${rev.revision}\nTEST SUITE: None\n` +
      (showNotes && rev.notes ? `NOTES:\n${rev.notes.replace(/\s+$/, "")}\n` : "")
    );
  }
  const HELM_VF = [
    "n",
    "namespace",
    "f",
    "values",
    "set",
    "set-string",
    "version",
    "o",
    "output",
    "timeout",
    "max",
    "revision",
    "kube-context",
    "repo",
    "untardir",
    "d",
    "destination",
  ];

  function helmMain(argv, ctx) {
    const a = U.args(argv, HELM_VF);
    const verb = a.pos[0];
    const w = ctx.world;
    if (!verb || verb === "help" || a.flags.help || a.flags.h)
      return ok(IG.manpages ? IG.manpages.help("helm") || "" : "");
    if (verb === "version")
      return ok(
        a.flags.short
          ? "v3.16.3+gcfd0749"
          : 'version.BuildInfo{Version:"v3.16.3", GitCommit:"cfd07493f46efc9debd9cc1b02a0961186df7fdf", GitTreeState:"clean", GoVersion:"go1.22.7"}',
      );
    if (verb === "repo") return helmRepo(a, ctx);
    if (verb === "search") {
      if (a.pos[1] !== "repo") return fail(`Error: unknown command "${a.pos[1] || ""}" for "helm search"`);
      const kw = (a.pos[2] || "").toLowerCase();
      const rows = [];
      for (const r of repos(ctx))
        for (const [chart, list] of Object.entries(REPOS[r.url.replace(/\/+$/, "")] || {}))
          for (const v of a.flags.versions ? list : list.slice(0, 1))
            if (!kw || (r.name + "/" + chart).includes(kw) || v[4].toLowerCase().includes(kw))
              rows.push([`${r.name}/${chart}`, v[0], v[1], v[4]]);
      if (!repos(ctx).length) return fail("Error: no repositories configured");
      if (!rows.length) return ok("No results found");
      return ok(U.table(["NAME", "CHART VERSION", "APP VERSION", "DESCRIPTION"], rows));
    }
    if (verb === "create") {
      const name = a.pos[1];
      if (!name) return fail('Error: "helm create" requires 1 argument\n\nUsage:  helm create NAME [flags]');
      const dir = ctx.resolve(name);
      if (ctx.vfs.exists(dir) && !ctx.vfs.isDir(dir))
        return fail(`Error: file ${name} already exists and is not a directory`);
      const why = IG.cannotWrite(ctx, dir + "/Chart.yaml".slice(0, 0) || dir);
      if (why && why !== "Is a directory") return fail(`Error: mkdir ${name}: ${why.toLowerCase()}`);
      const files = chartFiles(VFS.base(dir), "0.1.0", "1.27", "nginx", 80, "A Helm chart for Kubernetes");
      const own = { owner: ctx.user, group: ctx.host.primaryGroup(ctx.user) };
      for (const [f, t] of Object.entries(files)) {
        ctx.vfs.mkdirp(VFS.parent(dir + "/" + f), own);
        ctx.vfs.write(dir + "/" + f, t, own);
      }
      ctx.vfs.write(dir + "/.helmignore", "# Patterns to ignore when building packages.\n.git/\n*.swp\n", own);
      return ok(`Creating ${name}`);
    }
    if (verb === "show" || verb === "inspect") {
      const what = a.pos[1];
      if (!["chart", "values", "readme", "all"].includes(what || ""))
        return fail(
          'Error: unknown command "' + (what || "") + '" for "helm show"\nRun \'helm show --help\' for usage.',
        );
      if (!a.pos[2]) return fail(`Error: "helm show ${what}" requires 1 argument`);
      try {
        const ch = findChart(ctx, a.pos[2], U.first(a.flags.version));
        if (what === "chart") return ok(ch.files["Chart.yaml"].replace(/\n$/, ""));
        if (what === "values") return ok((ch.files["values.yaml"] || "").replace(/\n$/, ""));
        if (what === "readme") return ok(ch.files["README.md"] || "");
        return ok(`${ch.files["Chart.yaml"]}---\n${ch.files["values.yaml"] || ""}`.replace(/\n$/, ""));
      } catch (e) {
        return fail(e.message);
      }
    }
    if (verb === "pull" || verb === "fetch") {
      if (!a.pos[1]) return fail('Error: "helm pull" requires at least 1 argument');
      let ch;
      try {
        ch = findChart(ctx, a.pos[1], U.first(a.flags.version));
      } catch (e) {
        return fail(e.message);
      }
      const dest = ctx.resolve(U.first(a.flags.untardir || a.flags.d || a.flags.destination) || ".");
      const own = { owner: ctx.user, group: ctx.host.primaryGroup(ctx.user) };
      if (a.flags.untar) {
        const dir = dest + "/" + ch.name;
        if (ctx.vfs.exists(dir))
          return fail(`Error: failed to untar: a file or directory with the name ${dir} already exists`);
        if (!ctx.shell.canWrite(dir)) return fail(`Error: failed to untar: mkdir ${dir}: permission denied`);
        for (const [f, t] of Object.entries(ch.files)) {
          ctx.vfs.mkdirp(VFS.parent(dir + "/" + f), own);
          ctx.vfs.write(dir + "/" + f, t, own);
        }
        return ok("");
      }
      const tgz = `${dest}/${ch.name}-${ch.version}.tgz`;
      const why = IG.cannotWrite(ctx, tgz);
      if (why) return fail(`Error: open ${tgz}: ${why.toLowerCase()}`);
      ctx.vfs.write(
        tgz,
        "\x1f\x8b" + JSON.stringify(ch.files),
        Object.assign({ size: 3800 + (U.hash(ch.name) % 900) }, own),
      );
      return ok("");
    }
    if (verb === "lint") {
      const ref = a.pos[1] || ".";
      const out = [`==> Linting ${ref}`];
      let errs = 0;
      try {
        const ch = findChart(ctx, ref);
        if (!ch.files["values.yaml"]) out.push("[WARNING] values.yaml: file does not exist");
        if (!ch.files["Chart.yaml"].includes("icon:")) out.push("[INFO] Chart.yaml: icon is recommended");
        try {
          renderChart(ch, { name: "release-name", ns: "default", install: true }, userValues(ctx, a));
        } catch (e) {
          out.push(`[ERROR] templates/: ${e.message.replace(/^Error: /, "")}`);
          errs++;
        }
      } catch (e) {
        out.push(`[ERROR] Chart.yaml: ${e.message.replace(/^Error: /, "")}`);
        errs++;
      }
      out.push("", `1 chart(s) linted, ${errs} chart(s) failed`);
      return {
        out: out.join("\n") + (errs ? "\nError: 1 chart(s) linted, 1 chart(s) failed" : ""),
        code: errs ? 1 : 0,
      };
    }
    if (verb === "template") {
      const [rname, ref] = a.pos.length >= 3 ? [a.pos[1], a.pos[2]] : ["release-name", a.pos[1]];
      if (!ref) return fail('Error: "helm template" requires at least 1 argument');
      try {
        const ch = findChart(ctx, ref, U.first(a.flags.version));
        const ns = U.first(a.flags.n || a.flags.namespace) || "default";
        return ok(renderChart(ch, { name: rname, ns, install: true }, userValues(ctx, a)).manifest.replace(/\n$/, ""));
      } catch (e) {
        return fail(e.message.startsWith("Error") ? e.message : "Error: " + e.message);
      }
    }
    // the rest talk to the cluster
    const cl = w.currentCluster();
    if (!cl)
      return fail(
        'Error: Kubernetes cluster unreachable: Get "http://localhost:8080/version": dial tcp 127.0.0.1:8080: connect: connection refused',
      );
    const context = w.context();
    const user = context.user;
    const ns = U.first(a.flags.n || a.flags.namespace) || context.namespace || "default";
    switch (verb) {
      case "list":
      case "ls": {
        const all = a.flags.A || a.flags["all-namespaces"];
        const rows = [];
        for (const [key, revs] of Object.entries(store(cl))) {
          const [rns, name] = key.split("/");
          if (!all && rns !== ns) continue;
          const r = current(cl, rns, name);
          if (!r || (r.status === "uninstalled" && !a.flags.uninstalled && !a.flags.a && !a.flags.all)) continue;
          if (r.status === "failed" && a.flags.deployed) continue;
          rows.push([name, rns, r.revision, stamp(r.updated), r.status, r.chart, r.appVersion]);
          void revs;
        }
        if (a.flags.q || a.flags.short) return ok(rows.map((r) => r[0]).join("\n"));
        return ok(U.table(["NAME", "NAMESPACE", "REVISION", "UPDATED", "STATUS", "CHART", "APP VERSION"], rows));
      }
      case "status": {
        const r = a.pos[1] && current(cl, ns, a.pos[1]);
        if (!a.pos[1]) return fail('Error: "helm status" requires 1 argument');
        if (!r || r.status === "uninstalled") return fail("Error: release: not found");
        return ok(statusText(r, ns).replace(/\n$/, ""));
      }
      case "history":
      case "hist": {
        if (!a.pos[1]) return fail('Error: "helm history" requires 1 argument');
        const revs = revisions(cl, ns, a.pos[1]);
        if (!revs.length) return fail("Error: release: not found");
        const max = Number(U.first(a.flags.max)) || 256;
        return ok(
          U.table(
            ["REVISION", "UPDATED", "STATUS", "CHART", "APP VERSION", "DESCRIPTION"],
            revs
              .slice(-max)
              .map((r) => [r.revision, longDate(r.updated), r.status, r.chart, r.appVersion, r.description]),
          ),
        );
      }
      case "get": {
        const what = a.pos[1];
        const name = a.pos[2];
        if (!["values", "manifest", "notes", "all"].includes(what || ""))
          return fail(`Error: unknown command "${what || ""}" for "helm get"`);
        if (!name) return fail(`Error: "helm get ${what}" requires 1 argument`);
        const revs = revisions(cl, ns, name);
        const want = Number(U.first(a.flags.revision));
        const r = want ? revs.find((x) => x.revision === want) : current(cl, ns, name);
        if (!r) return fail("Error: release: not found");
        if (what === "manifest") return ok(r.manifest.replace(/\n$/, ""));
        if (what === "notes") return ok(`NOTES:\n${r.notes}`.replace(/\n$/, ""));
        const v = a.flags.all || a.flags.a ? r.computed : r.values;
        const asJson = U.first(a.flags.o || a.flags.output) === "json";
        if (what === "values")
          return ok(
            asJson
              ? JSON.stringify(v)
              : (a.flags.all || a.flags.a ? "COMPUTED VALUES:\n" : "USER-SUPPLIED VALUES:\n") +
                  (Object.keys(v).length ? Y.stringify(v).replace(/\n$/, "") : "null"),
          );
        return ok(
          statusText(r, ns, false) +
            "USER-SUPPLIED VALUES:\n" +
            Y.stringify(r.values) +
            "\nHOOKS:\nMANIFEST:\n" +
            r.manifest.replace(/\n$/, ""),
        );
      }
      case "install":
      case "upgrade": {
        const install = verb === "install" || a.flags.install || a.flags.i;
        let [name, ref] = a.pos.slice(1);
        if (verb === "install" && a.flags["generate-name"])
          [name, ref] = [
            `${(a.pos[1] || "chart").split("/").pop()}-${1700000000 + (U.hash(String(w.now())) % 99999999)}`,
            a.pos[1],
          ];
        const WHAT = verb === "install" ? "INSTALLATION FAILED" : "UPGRADE FAILED";
        if (!name || !ref)
          return fail(`Error: "helm ${verb}" requires 2 arguments\n\nUsage:  helm ${verb} [RELEASE] [CHART] [flags]`);
        if (!/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(name) || name.length > 53)
          return fail(
            `Error: ${WHAT}: release name "${name}": invalid release name, must match regex ^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$ and the length must not be longer than 53`,
          );
        const cur = current(cl, ns, name);
        const live = cur && cur.status !== "uninstalled";
        if (verb === "install" && live) return fail(`Error: ${WHAT}: cannot re-use a name that is still in use`);
        if (verb === "upgrade" && !live && !install) return fail(`Error: ${WHAT}: "${name}" has no deployed releases`);
        if (!cl.get("Namespace", null, ns)) {
          if (!a.flags["create-namespace"] || (verb === "upgrade" && live))
            return fail(`Error: ${WHAT}: create: failed to create: namespaces "${ns}" not found`);
          cl.ensureNamespace(ns);
        }
        let ch, vals;
        try {
          ch = findChart(ctx, ref, U.first(a.flags.version));
          vals = userValues(ctx, a);
        } catch (e) {
          return fail(e.message);
        }
        if (verb === "upgrade" && live && a.flags["reuse-values"]) vals = deepMerge(cur.values, vals);
        const revs = (store(cl)[ns + "/" + name] = revisions(cl, ns, name).slice());
        const revision = (revs.length ? revs[revs.length - 1].revision : 0) + 1;
        let r;
        try {
          r = renderChart(ch, { name, ns, revision, install: !live }, vals);
        } catch (e) {
          return fail(`Error: ${WHAT}: ${e.message.replace(/^Error: /, "")}`);
        }
        for (const d of r.docs) d.doc.metadata = Object.assign(d.doc.metadata || {});
        if (a.flags["dry-run"])
          return ok(
            statusText(
              { name, updated: w.now(), status: "pending-" + (live ? "upgrade" : "install"), revision, notes: r.notes },
              ns,
            ) +
              "HOOKS:\nMANIFEST:\n" +
              r.manifest.replace(/\n$/, ""),
          );
        const prevDocs = live ? relDocs(cur) : [];
        const errs = deploy(cl, ns, r.docs, prevDocs, user);
        for (const d of r.docs) d.doc.metadata.annotations["meta.helm.sh/release-name"] = name;
        const rev = {
          name,
          revision,
          chart: `${ch.name}-${ch.version}`,
          appVersion: ch.appVersion,
          values: vals,
          computed: r.values,
          manifest: r.manifest,
          notes: r.notes,
          updated: w.now(),
          status: "deployed",
          description: live ? "Upgrade complete" : "Install complete",
        };
        let err = errs.length ? errs.join("\n") : null;
        if (!err && (a.flags.wait || a.flags.atomic) && !ready(cl, r.docs)) err = "context deadline exceeded";
        if (err) {
          rev.status = "failed";
          rev.description = `${live ? "Upgrade" : "Release"} "${name}" failed: ${err}`;
        }
        for (const x of revs) if (x.status === "deployed" && !err) x.status = "superseded";
        revs.push(rev);
        if (err && a.flags.atomic) {
          if (live) {
            const back = rollbackTo(cl, ns, name, cur.revision, user, w);
            return fail(
              `Error: ${WHAT}: release ${name} failed, and has been rolled back due to atomic being set: ${err}${back ? "" : ""}`,
            );
          }
          deploy(cl, ns, [], r.docs, user);
          rev.status = "uninstalled";
          return fail(
            `Error: ${WHAT}: release ${name} failed, and has been uninstalled due to atomic being set: ${err}`,
          );
        }
        if (err) return fail(`Error: ${WHAT}: ${err}`);
        w.emit(`helm ${verb} ${name} → revision ${revision} (${ch.name}-${ch.version})`);
        return ok(
          (live ? `Release "${name}" has been upgraded. Happy Helming!\n` : "") +
            statusText(rev, ns).replace(/\n$/, ""),
        );
      }
      case "rollback": {
        const name = a.pos[1];
        if (!name) return fail('Error: "helm rollback" requires at least 1 argument');
        const revs = revisions(cl, ns, name);
        if (!revs.length) return fail(`Error: release: not found`);
        const cur = current(cl, ns, name);
        const to = a.pos[2] ? Number(a.pos[2]) : cur.revision - 1;
        if (!revs.find((x) => x.revision === to)) return fail(`Error: release has no ${to || 0} version`);
        rollbackTo(cl, ns, name, to, user, w);
        return ok("Rollback was a success! Happy Helming!");
      }
      case "uninstall":
      case "delete":
      case "del":
      case "un": {
        const name = a.pos[1];
        if (!name) return fail('Error: "helm uninstall" requires at least 1 argument');
        const cur = current(cl, ns, name);
        if (!cur || cur.status === "uninstalled")
          return fail(`Error: uninstall: Release not loaded: ${name}: release: not found`);
        deploy(cl, ns, [], relDocs(cur), user);
        if (a.flags["keep-history"]) {
          cur.status = "uninstalled";
          cur.description = "Uninstallation complete";
        } else delete store(cl)[ns + "/" + name];
        w.emit(`helm uninstall ${name}`);
        return ok(`release "${name}" uninstalled`);
      }
      default:
        return fail(`Error: unknown command "${verb}" for "helm"\nRun 'helm --help' for usage.`);
    }
  }
  function rollbackTo(cl, ns, name, to, user, w) {
    const revs = revisions(cl, ns, name);
    const src = revs.find((x) => x.revision === to);
    const cur = current(cl, ns, name);
    const errs = deploy(cl, ns, relDocs(src), relDocs(cur), user);
    for (const x of revs)
      if (x.status === "deployed" || x.status === "failed")
        x.status = x === cur && x.status === "failed" ? "failed" : "superseded";
    if (cur && cur.status === "failed") cur.status = "superseded";
    revs.push(
      Object.assign({}, src, {
        revision: revs[revs.length - 1].revision + 1,
        updated: w.now(),
        status: errs.length ? "failed" : "deployed",
        description: `Rollback to ${to}`,
      }),
    );
    w.emit(`helm rollback ${name} ${to}`);
    return !errs.length;
  }
  function helmRepo(a, ctx) {
    const sub = a.pos[1];
    const list = repos(ctx);
    if (sub === "add") {
      const [name, url] = a.pos.slice(2);
      if (!name || !url)
        return fail('Error: "helm repo add" requires 2 arguments\n\nUsage:  helm repo add [NAME] [URL] [flags]');
      const u = url.replace(/\/+$/, "");
      if (!REPOS[u]) {
        const host = (/^https?:\/\/([^/]+)/.exec(url) || [])[1];
        if (!host) return fail(`Error: could not find protocol handler for: ${url.split(":")[0]}`);
        return fail(
          IG.dnsKnown && IG.dnsKnown(host)
            ? `Error: looks like "${url}" is not a valid chart repository or cannot be reached: failed to fetch ${u}/index.yaml : 404 Not Found`
            : `Error: looks like "${url}" is not a valid chart repository or cannot be reached: Get "${u}/index.yaml": dial tcp: lookup ${host} on 127.0.0.53:53: no such host`,
        );
      }
      const prev = list.find((r) => r.name === name);
      if (prev && prev.url === url) return ok(`"${name}" already exists with the same configuration, skipping`);
      if (prev && !a.flags["force-update"])
        return fail(`Error: repository name (${name}) already exists, please specify a different name`);
      saveRepos(ctx, list.filter((r) => r.name !== name).concat([{ name, url }]));
      return ok(`"${name}" has been added to your repositories`);
    }
    if (sub === "list" || sub === "ls") {
      if (!list.length) return fail("Error: no repositories to show");
      return ok(
        U.table(
          ["NAME", "URL"],
          list.map((r) => [r.name, r.url]),
        ),
      );
    }
    if (sub === "update" || sub === "up") {
      if (!list.length) return fail("Error: no repositories found. You must add one before updating");
      return ok(
        "Hang tight while we grab the latest from your chart repositories...\n" +
          list.map((r) => `...Successfully got an update from the "${r.name}" chart repository`).join("\n") +
          "\nUpdate Complete. ⎈Happy Helming!⎈",
      );
    }
    if (sub === "remove" || sub === "rm") {
      const names = a.pos.slice(2);
      if (!names.length) return fail('Error: "helm repo remove" requires at least 1 argument');
      for (const n of names) if (!list.find((r) => r.name === n)) return fail(`Error: no repo named "${n}" found`);
      saveRepos(
        ctx,
        list.filter((r) => !names.includes(r.name)),
      );
      return ok(names.map((n) => `"${n}" has been removed from your repositories`).join("\n"));
    }
    return fail(`Error: unknown command "${sub || ""}" for "helm repo"\nRun 'helm repo --help' for usage.`);
  }
  IG.helm = { render: renderChart, revisions, current, chartFiles };

  /* ================================================================ Kustomize */
  const KFILES = ["kustomization.yaml", "kustomization.yml", "Kustomization"];
  function kfile(vfs, dir) {
    for (const f of KFILES) if (vfs.isFile(dir + "/" + f)) return dir + "/" + f;
    return null;
  }
  function hashSuffix(obj) {
    const h = U.hex(JSON.stringify(obj), 10).replace(/[aeiou01]/g, (c) => "bcdfgh"["aeiou01".indexOf(c)] || c);
    return h.slice(0, 10);
  }
  function build(ctx, dir, seen = new Set()) {
    const vfs = ctx.vfs;
    if (!vfs.isDir(dir))
      throw new Error(
        `Error: must build at directory: not a valid directory: evalsymlink failure on '${dir}' : lstat ${dir}: no such file or directory`,
      );
    const kf = kfile(vfs, dir);
    if (!kf)
      throw new Error(
        `Error: unable to find one of 'kustomization.yaml', 'kustomization.yml' or 'Kustomization' in directory '${dir}'`,
      );
    if (seen.has(dir)) throw new Error(`Error: cycle detected: ${dir}`);
    seen.add(dir);
    let k;
    try {
      k = Y.parseAll(vfs.read(kf))[0] || {};
    } catch (e) {
      throw new Error(`Error: invalid Kustomization: error converting YAML to JSON: ${e.message}`, { cause: e });
    }
    if (!U.isObj(k))
      throw new Error(`Error: invalid Kustomization: json: cannot unmarshal into Go value of type types.Kustomization`);
    const known = new Set([
      "apiVersion",
      "kind",
      "resources",
      "bases",
      "namespace",
      "namePrefix",
      "nameSuffix",
      "commonLabels",
      "labels",
      "commonAnnotations",
      "images",
      "replicas",
      "patches",
      "patchesStrategicMerge",
      "patchesJson6902",
      "configMapGenerator",
      "secretGenerator",
      "generatorOptions",
      "components",
    ]);
    for (const key of Object.keys(k))
      if (!known.has(key)) throw new Error(`Error: invalid Kustomization: json: unknown field "${key}"`);
    let docs = [];
    const rel = (p) => VFS.norm(p, dir, dir);
    for (const r of [].concat(k.resources || [], k.bases || [])) {
      const p = rel(String(r));
      if (vfs.isDir(p)) docs = docs.concat(build(ctx, p, seen));
      else if (vfs.isFile(p)) {
        try {
          docs = docs.concat(Y.parseAll(vfs.read(p)).filter((d) => d));
        } catch (e) {
          throw new Error(
            `Error: accumulating resources: accumulation err='accumulating resources from '${r}': MalformedYAMLError: ${e.message}`,
            { cause: e },
          );
        }
      } else
        throw new Error(
          `Error: accumulating resources: accumulation err='accumulating resources from '${r}': open ${p}: no such file or directory'`,
        );
    }
    // generators
    const renamed = {};
    const gen = (list, kind) => {
      for (const g of list || []) {
        const data = {};
        for (const l of g.literals || []) {
          const eq = String(l).indexOf("=");
          data[String(l).slice(0, eq)] = String(l).slice(eq + 1);
        }
        for (const f of g.files || []) {
          const [key, file] = String(f).includes("=") ? String(f).split("=") : [VFS.base(String(f)), String(f)];
          const p = rel(file);
          if (!vfs.isFile(p))
            throw new Error(
              `Error: loading KV pairs: file sources: [${f}]: evalsymlink failure on '${p}' : lstat ${p}: no such file or directory`,
            );
          data[key] = vfs.read(p);
        }
        for (const f of g.envs || [])
          for (const line of (vfs.read(rel(String(f))) || "").split("\n"))
            if (/^\s*[^#\s][^=]*=/.test(line))
              data[line.slice(0, line.indexOf("=")).trim()] = line.slice(line.indexOf("=") + 1);
        const noHash =
          (g.options && g.options.disableNameSuffixHash) ||
          (k.generatorOptions && k.generatorOptions.disableNameSuffixHash);
        const obj = { apiVersion: "v1", kind, metadata: { name: g.name } };
        // the hash suffix is added once the whole build is done (after overlays patched the data)
        Object.defineProperty(obj, "_gen", { value: { hash: !noHash }, enumerable: false });
        if (kind === "Secret") {
          obj.type = g.type || "Opaque";
          obj.data = Object.fromEntries(Object.entries(data).map(([kk, v]) => [kk, U.b64(v)]));
        } else obj.data = data;
        docs.push(obj);
      }
    };
    gen(k.configMapGenerator, "ConfigMap");
    gen(k.secretGenerator, "Secret");
    // patches
    const targetOf = (t, d) =>
      (!t.kind || t.kind === d.kind) &&
      (!t.name || new RegExp("^" + t.name + "$").test(d.metadata.name)) &&
      (!t.labelSelector ||
        String(t.labelSelector)
          .split(",")
          .every((kv) => {
            const [kk, v] = kv.split("=");
            return (d.metadata.labels || {})[kk] === v;
          }));
    const applyPatch = (p, target, src) => {
      let body;
      try {
        body = Y.parseAll(p)[0];
      } catch (e) {
        throw new Error(`Error: trouble configuring builtin PatchTransformer: ${e.message}`, { cause: e });
      }
      if (Array.isArray(body)) {
        // JSON 6902
        if (!target)
          throw new Error(
            `Error: trouble configuring builtin PatchTransformer: must specify a target for JSON patch ${src}`,
          );
        const hits = docs.filter((d) => targetOf(target, d));
        if (!hits.length) throw new Error(`Error: no resource matches target ${JSON.stringify(target)}`);
        for (const d of hits) json6902(d, body);
        return;
      }
      if (!U.isObj(body)) return;
      const t = target || { kind: body.kind, name: body.metadata && body.metadata.name };
      const i = docs.findIndex((d) => targetOf(t, d));
      if (i < 0)
        throw new Error(
          `Error: no resource matches strategic merge patch "${body.kind}.${(body.apiVersion || "v1").split("/").pop()}.${(body.apiVersion || "").includes("/") ? body.apiVersion.split("/")[0] : "[noGrp]"}/${t.name}.[noNs]": no matches for Id ${body.kind}.${(body.apiVersion || "v1").split("/").pop()}.${(body.apiVersion || "").includes("/") ? body.apiVersion.split("/")[0] : "[noGrp]"}/${t.name}.[noNs]; failed to find unique target for patch ${body.kind}.${(body.apiVersion || "v1").split("/").pop()}.${(body.apiVersion || "").includes("/") ? body.apiVersion.split("/")[0] : "[noGrp]"}/${t.name}.[noNs]`,
        );
      for (const d of docs.filter((x) => targetOf(t, x))) {
        const b = U.clone(body);
        if (target && b.metadata) delete b.metadata.name;
        Object.assign(d, U.merge(d, b));
      }
    };
    for (const p of k.patches || []) {
      if (p.path) {
        const f = rel(p.path);
        if (!vfs.isFile(f))
          throw new Error(
            `Error: trouble configuring builtin PatchTransformer with config: \`path: ${p.path}\`: evalsymlink failure on '${f}' : lstat ${f}: no such file or directory`,
          );
        applyPatch(vfs.read(f), p.target, p.path);
      } else if (p.patch) applyPatch(String(p.patch), p.target, "inline");
    }
    for (const p of k.patchesStrategicMerge || []) {
      const f = rel(String(p));
      applyPatch(vfs.isFile(f) ? vfs.read(f) : String(p), null, String(p));
    }
    for (const p of k.patchesJson6902 || []) applyPatch(vfs.read(rel(p.path)) || "[]", p.target, p.path);
    // replicas / images
    for (const r of k.replicas || []) {
      const hits = docs.filter(
        (d) => d.metadata.name === r.name && /^(Deployment|StatefulSet|ReplicaSet)$/.test(d.kind),
      );
      for (const d of hits) d.spec = Object.assign(d.spec || {}, { replicas: Number(r.count) });
    }
    for (const im of k.images || []) {
      for (const d of docs) {
        const cs =
          d.spec && d.spec.template && d.spec.template.spec
            ? [].concat(d.spec.template.spec.containers || [], d.spec.template.spec.initContainers || [])
            : d.kind === "Pod"
              ? (d.spec && d.spec.containers) || []
              : [];
        for (const c of cs) {
          const img = String(c.image || "");
          const at = img.lastIndexOf(":") > img.lastIndexOf("/") ? img.lastIndexOf(":") : -1;
          const repo = at >= 0 ? img.slice(0, at) : img;
          if (repo !== im.name) continue;
          const tag = im.digest
            ? "@" + im.digest
            : ":" + (im.newTag !== undefined ? String(im.newTag) : at >= 0 ? img.slice(at + 1) : "latest");
          c.image = (im.newName || repo) + tag;
        }
      }
    }
    // names, namespace, labels
    for (const d of docs) {
      const md = (d.metadata = d.metadata || {});
      if (k.namePrefix || k.nameSuffix) {
        if (d.kind !== "Namespace") {
          const old = md.name;
          md.name = (k.namePrefix || "") + md.name + (k.nameSuffix || "");
          renamed[d.kind + "/" + old] = renamed[d.kind + "/" + old]
            ? (k.namePrefix || "") + renamed[d.kind + "/" + old] + (k.nameSuffix || "")
            : md.name;
        }
      }
      if (k.namespace && d.kind !== "Namespace") md.namespace = k.namespace;
      const labels = Object.assign({}, k.commonLabels || {});
      const plain = {};
      for (const l of k.labels || []) Object.assign(l.includeSelectors ? labels : plain, l.pairs || {});
      if (Object.keys(labels).length || Object.keys(plain).length) {
        md.labels = Object.assign({}, md.labels || {}, labels, plain);
        if (d.spec && d.spec.template) {
          const tm = (d.spec.template.metadata = d.spec.template.metadata || {});
          tm.labels = Object.assign({}, tm.labels || {}, labels);
          if (Object.keys(labels).length)
            d.spec.selector = Object.assign({}, d.spec.selector || {}, {
              matchLabels: Object.assign({}, (d.spec.selector || {}).matchLabels || {}, labels),
            });
        }
        if (d.kind === "Service" && Object.keys(labels).length)
          d.spec = Object.assign({}, d.spec || {}, {
            selector: Object.assign({}, (d.spec || {}).selector || {}, labels),
          });
      }
      if (k.commonAnnotations) md.annotations = Object.assign({}, md.annotations || {}, k.commonAnnotations);
    }
    renameRefs(docs, renamed);
    return docs;
  }
  // point Deployments / Pods at renamed ConfigMaps / Secrets ({ "ConfigMap/old": "new" })
  function renameRefs(docs, renamed) {
    const ref = (kind, n) => renamed[kind + "/" + n] || n;
    for (const d of docs) {
      const ps = d.spec && d.spec.template ? d.spec.template.spec : d.kind === "Pod" ? d.spec : null;
      if (!ps) continue;
      for (const v of ps.volumes || []) {
        if (v.configMap) v.configMap.name = ref("ConfigMap", v.configMap.name);
        if (v.secret) v.secret.secretName = ref("Secret", v.secret.secretName);
      }
      for (const c of [].concat(ps.containers || [], ps.initContainers || [])) {
        for (const e of c.envFrom || []) {
          if (e.configMapRef) e.configMapRef.name = ref("ConfigMap", e.configMapRef.name);
          if (e.secretRef) e.secretRef.name = ref("Secret", e.secretRef.name);
        }
        for (const e of c.env || []) {
          const vf = e.valueFrom || {};
          if (vf.configMapKeyRef) vf.configMapKeyRef.name = ref("ConfigMap", vf.configMapKeyRef.name);
          if (vf.secretKeyRef) vf.secretKeyRef.name = ref("Secret", vf.secretKeyRef.name);
        }
      }
    }
  }
  function json6902(doc, ops) {
    for (const op of ops) {
      const parts = String(op.path || "")
        .split("/")
        .slice(1)
        .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
      const last = parts.pop();
      let cur = doc;
      for (const p of parts) {
        if (cur[p] === undefined) throw new Error(`Error: unable to find path ${op.path}`);
        cur = cur[p];
      }
      const idx = last === "-" && Array.isArray(cur) ? cur.length : Number(last);
      const key = Array.isArray(cur) ? idx : last;
      if (op.op === "remove") {
        if (Array.isArray(cur)) cur.splice(idx, 1);
        else delete cur[key];
      } else if (op.op === "add" && Array.isArray(cur)) cur.splice(idx, 0, op.value);
      else if (op.op === "add" || op.op === "replace") cur[key] = op.value;
      else throw new Error(`Error: unexpected op: ${op.op}`);
    }
  }
  const order = ["Namespace", "ServiceAccount", "Secret", "ConfigMap", "Service", "Deployment", "Pod", "Route"];
  function buildSorted(ctx, dir) {
    const docs = build(ctx, ctx.resolve(dir));
    const renamed = {};
    for (const d of docs)
      if (d._gen && d._gen.hash) {
        const name = `${d.metadata.name}-${hashSuffix([d.kind, d.data])}`;
        renamed[d.kind + "/" + d.metadata.name] = name;
        d.metadata.name = name;
      }
    renameRefs(docs, renamed);
    return docs
      .map((d, i) => [d, i])
      .sort((x, y) => ((order.indexOf(x[0].kind) + 99) % 99) - ((order.indexOf(y[0].kind) + 99) % 99) || x[1] - y[1])
      .map(([d]) => d);
  }
  IG.kustomize = { build: buildSorted, kfile, hashSuffix };
  const dump = (docs) =>
    docs
      .map((d) => Y.stringify(d))
      .join("---\n")
      .replace(/\n$/, "");

  C.helm = helmMain;
  C.kustomize = (argv, ctx) => {
    const a = U.args(argv, ["o", "output"]);
    const verb = a.pos[0];
    if (!verb || verb === "help" || a.flags.help || a.flags.h)
      return ok(IG.manpages ? IG.manpages.help("kustomize") || "" : "");
    if (verb === "version") return ok("v5.4.3");
    if (verb === "build") {
      let docs;
      try {
        docs = buildSorted(ctx, a.pos[1] || ".");
      } catch (e) {
        return fail(e.message);
      }
      const o = U.first(a.flags.o || a.flags.output);
      if (o) {
        const p = ctx.resolve(o);
        const why = IG.cannotWrite(ctx, p);
        if (why) return fail(`Error: open ${o}: ${why.toLowerCase()}`);
        ctx.vfs.write(p, dump(docs) + "\n", { owner: ctx.user, group: ctx.host.primaryGroup(ctx.user) });
        return ok("");
      }
      return ok(dump(docs));
    }
    if (verb === "edit") {
      // kustomize edit set image NAME=NEWNAME:TAG | set namespace NS | set replicas NAME=N | add resource FILE
      const dir = ctx.cwd;
      const kf = kfile(ctx.vfs, dir);
      if (!kf) return fail(`Error: Missing kustomization file 'kustomization.yaml'.`);
      if (!ctx.shell.canWrite(kf)) return fail(`Error: open ${kf}: permission denied`);
      let k;
      try {
        k = Y.parseAll(ctx.vfs.read(kf))[0] || {};
      } catch (e) {
        return fail(`Error: ${e.message}`);
      }
      const [, op, what, ...vals] = a.pos;
      if (op === "set" && what === "image" && vals.length) {
        k.images = k.images || [];
        for (const v of vals) {
          // NAME=NEWNAME:TAG, NAME:TAG, NAME@DIGEST
          const eq = v.indexOf("=");
          const rest = eq >= 0 ? v.slice(eq + 1) : v;
          const at = rest.indexOf("@");
          const digest = at >= 0 ? rest.slice(at + 1) : null;
          const ref = at >= 0 ? rest.slice(0, at) : rest;
          const colon = ref.lastIndexOf(":") > ref.lastIndexOf("/") ? ref.lastIndexOf(":") : -1;
          const repo = colon >= 0 ? ref.slice(0, colon) : ref;
          const tag = colon >= 0 ? ref.slice(colon + 1) : null;
          const name = eq >= 0 ? v.slice(0, eq) : repo;
          if (!name || !repo) return fail(`Error: invalid format of image "${v}"`);
          let e = k.images.find((x) => x.name === name);
          if (!e) k.images.push((e = { name }));
          if (eq >= 0) e.newName = repo;
          if (tag) e.newTag = tag;
          if (digest) e.digest = digest;
        }
      } else if (op === "set" && what === "namespace" && vals[0]) k.namespace = vals[0];
      else if (op === "set" && what === "replicas" && vals.length) {
        k.replicas = k.replicas || [];
        for (const v of vals) {
          const [n, c] = v.split("=");
          if (!c || !/^\d+$/.test(c)) return fail(`Error: invalid replicas format "${v}"`);
          const e = k.replicas.find((x) => x.name === n);
          if (e) e.count = Number(c);
          else k.replicas.push({ name: n, count: Number(c) });
        }
      } else if (op === "set" && what === "nameprefix" && vals[0] !== undefined) k.namePrefix = vals[0];
      else if (op === "add" && what === "resource" && vals.length) {
        k.resources = k.resources || [];
        for (const v of vals) {
          if (!ctx.vfs.exists(ctx.resolve(v)))
            return fail(
              `Error: ${v} has no match: must build at directory: '${ctx.resolve(v)}': file is not directory`,
            );
          if (k.resources.includes(v)) return fail(`Error: resource ${v} already in kustomization file`);
          k.resources.push(v);
        }
      } else return fail(`Error: unknown command "${[op, what].filter(Boolean).join(" ")}" for "kustomize edit"`);
      ctx.vfs.write(kf, Y.stringify(k), { owner: ctx.user, group: ctx.host.primaryGroup(ctx.user) });
      return ok("");
    }
    return fail(`Error: unknown command "${verb}" for "kustomize"\nRun 'kustomize --help' for usage.`);
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
