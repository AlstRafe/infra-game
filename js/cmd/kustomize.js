/* Kustomize: manifests put together from a base and overlays (kustomize build, kubectl kustomize, kubectl apply -k), and
 * kustomize edit. Checked against the kustomize that is built into kubectl.
 * IG.kustomize.build(ctx, folder, warn) returns the objects, or throws an Error with the words of kustomize. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const { VFS } = IG;
  const VERSION = "v5.8.1";
  const NAMES = ["kustomization.yaml", "kustomization.yml", "Kustomization"];
  const no = (text) => {
    throw new Error(text);
  };
  /** Reads YAML as kubectl does; what is wrong with it comes as an Error. */
  const read = (text) => IG.yaml.parse(text, { v1: true });
  const list = (v) => (Array.isArray(v) ? v : []);
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  /** What is at the end of some steps, or undefined. */
  const dig = (o, ...steps) => steps.reduce((v, s) => (U.isObj(v) ? v[s] : undefined), o);
  const yaml = (v) => IG.kubePrint.yaml(v);

  /* ================================================================ the fields of a kustomization.yaml */
  const TEXTS = "[]string";
  const PAIRS = "map[string]string";
  /** What each field holds: a type of Go, or {type, fields} ("many": a list of them). */
  const SELECTOR = {
    type: "types.Selector",
    fields: {
      group: "string",
      version: "string",
      kind: "string",
      name: "string",
      namespace: "string",
      labelSelector: "string",
      annotationSelector: "string",
    },
  };
  const OPTIONS = {
    type: "types.GeneratorOptions",
    fields: { labels: PAIRS, annotations: PAIRS, disableNameSuffixHash: "bool", immutable: "bool" },
  };
  const PATCH = {
    type: "types.Patch",
    many: true,
    fields: {
      path: "string",
      patch: "string",
      target: SELECTOR,
      options: { type: "map[string]bool", fields: { allowNameChange: "bool", allowKindChange: "bool" } },
    },
  };
  const SOURCES = { literals: TEXTS, files: TEXTS, envs: TEXTS, env: "string" };
  const deeper = (at, names) => Object.fromEntries(Object.keys(names).map((k) => [k, at]));
  const DATA = { name: "string", namespace: "string", behavior: "string", ...SOURCES, options: OPTIONS };
  /** The structs of Go inside which some fields are: they are in the words of an error. */
  const INSIDE = {
    ...deeper("GeneratorArgs.", { name: 1, namespace: 1, behavior: 1, options: 1 }),
    ...deeper("GeneratorArgs.KvPairSources.", SOURCES),
  };
  const IMAGE = {
    type: "types.Image",
    many: true,
    fields: { name: "string", newName: "string", newTag: "string", tagSuffix: "string", digest: "string" },
  };
  const FIELD_SPEC = {
    type: "types.FieldSpec",
    many: true,
    fields: { group: "string", version: "string", kind: "string", path: "string", create: "bool" },
  };
  const FIELDS = {
    apiVersion: "string",
    kind: "string",
    metadata: "any",
    openapi: PAIRS,
    namePrefix: "string",
    nameSuffix: "string",
    namespace: "string",
    commonLabels: PAIRS,
    labels: {
      type: "types.Label",
      many: true,
      fields: { pairs: PAIRS, includeSelectors: "bool", includeTemplates: "bool", fields: FIELD_SPEC },
    },
    commonAnnotations: PAIRS,
    patchesStrategicMerge: "[]types.PatchStrategicMerge",
    patchesJson6902: PATCH,
    patches: PATCH,
    images: IMAGE,
    imageTags: IMAGE,
    replacements: { type: "types.ReplacementField", many: true },
    replicas: { type: "types.Replica", many: true, fields: { name: "string", count: "int64" } },
    vars: { type: "types.Var", many: true },
    sortOptions: { type: "types.SortOptions" },
    resources: TEXTS,
    components: TEXTS,
    bases: TEXTS,
    crds: TEXTS,
    configMapGenerator: { type: "types.ConfigMapArgs", many: true, fields: DATA },
    secretGenerator: { type: "types.SecretArgs", many: true, fields: { ...DATA, type: "string" } },
    generatorOptions: OPTIONS,
    helmGlobals: "any",
    helmCharts: "any",
    helmChartInflationGenerator: "any",
    configurations: TEXTS,
    generators: TEXTS,
    transformers: TEXTS,
    validators: TEXTS,
    buildMetadata: TEXTS,
  };
  /** Fields that this simulator does not act on. */
  const UNKNOWN = ["openapi", "crds", "configurations", "generators", "transformers", "validators", "buildMetadata"];
  const goKind = (v) => (Array.isArray(v) ? "array" : typeof v === "boolean" ? "bool" : typeof v);
  /** Looks at the values as Go does when it reads JSON into a struct. struct: the name of the struct, path: the way there. */
  function fit(v, want, struct, path) {
    if (v === null || v === undefined || want === "any") return;
    const bad = (x, type) =>
      no(`json: cannot unmarshal ${goKind(x)} into Go struct field ${struct}.${path} of type ${type}`);
    if (typeof want === "object") {
      if (want.many) {
        if (!Array.isArray(v)) bad(v, `[]${want.type}`);
        for (const x of v) fit(x, { ...want, many: false }, struct, path);
        return;
      }
      if (!U.isObj(v)) bad(v, want.type);
      if (!want.fields) return;
      for (const [k, x] of Object.entries(v)) {
        if (!own(want.fields, k)) no(`json: unknown field "${k}"`);
        const name = want.type.replace(/^types\./, "");
        fit(x, want.fields[k], name, `${path}.${/Args$/.test(name) ? INSIDE[k] || "" : ""}${k}`);
      }
    } else if (want.startsWith("[]")) {
      if (!Array.isArray(v)) bad(v, want);
      for (const x of v) if (typeof x !== "string") bad(x, want.slice(2));
    } else if (want === PAIRS) {
      if (!U.isObj(v)) bad(v, want);
      for (const x of Object.values(v)) if (typeof x !== "string") bad(x, "string");
    } else if (goKind(v) !== (want === "int64" ? "number" : want)) bad(v, want);
  }
  function kindOfFile(k, dir) {
    if (!U.isObj(k))
      no(`invalid Kustomization: json: cannot unmarshal ${goKind(k)} into Go value of type types.Kustomization`);
    for (const f of Object.keys(k)) if (!own(FIELDS, f)) no(`invalid Kustomization: json: unknown field "${f}"`);
    try {
      for (const [f, v] of Object.entries(k)) fit(v, FIELDS[f], "Kustomization", f);
    } catch (e) {
      no(`invalid Kustomization: ${e.message}`);
    }
    const { kind = "Kustomization", apiVersion } = k;
    const failed = (why) => no(`Failed to read kustomization file under ${dir}:\n${why}`);
    if (!/^(Kustomization|Component)$/.test(kind)) failed("kind should be Kustomization or Component");
    const version = `kustomize.config.k8s.io/${kind === "Component" ? "v1alpha1" : "v1beta1"}`;
    if (apiVersion && apiVersion !== version) failed(`apiVersion for ${kind} should be ${version}`);
    return kind;
  }
  const INSTEAD = [
    ["bases", "resources"],
    ["commonLabels", "labels"],
    ["imageTags", "images"],
    ["patchesJson6902", "patches"],
    ["patchesStrategicMerge", "patches"],
    ["vars", "replacements"],
  ];

  /* ================================================================ objects */
  const { KINDS } = IG.kinds;
  const groupOf = (apiVersion = "") => (apiVersion.includes("/") ? apiVersion.split("/") : ["", apiVersion]);
  const isWide = (kind) => !!KINDS[kind] && !KINDS[kind].ns;
  /** An object on its way through the layers. ids: what it was called before, the oldest first; prefixes and suffixes:
   * what it was given; hash: its name gets one from what is in it. */
  const entry = (doc, more = {}) => Object.assign({ doc, ids: [], prefixes: [], suffixes: [], hash: false }, more);
  const idOf = ({ doc }) => ({
    kind: doc.kind,
    api: doc.apiVersion,
    name: doc.metadata.name,
    ns: doc.metadata.namespace,
  });
  const allIds = (r) => [...r.ids, idOf(r)];
  const spaceOf = (id) => id.ns || (isWide(id.kind) ? "" : "default");
  const sameId = (a, b) => a.kind === b.kind && a.api === b.api && a.name === b.name && spaceOf(a) === spaceOf(b);
  /** "Deployment.v1.apps/web.[noNs]" */
  function idText({ kind, api, name, ns }) {
    const [group, version] = groupOf(api);
    return `${kind || "[noKind]"}.${version || "[noVer]"}.${group || "[noGrp]"}/${name || "[noName]"}.${ns || "[noNs]"}`;
  }
  /** The same as Go's %#v prints it. */
  function idInGo({ kind, api, name, ns = "" }) {
    const [group, version] = groupOf(api);
    return `resid.ResId{Gvk:resid.Gvk{Group:"${group}", Version:"${version}", Kind:"${kind}", isClusterScoped:${isWide(kind)}}, Name:"${name}", Namespace:"${ns}"}`;
  }
  const remember = (r) => {
    const id = idOf(r);
    if (!r.ids.some((i) => stable(i) === stable(id))) r.ids.push(id);
  };
  const { stable } = U;
  function append(all, more) {
    for (const r of more) {
      if (all.some((o) => sameId(idOf(o), idOf(r))))
        no(`may not add resource with an already registered id: ${idText(idOf(r))}`);
      all.push(r);
    }
  }
  /** The objects in the text of a file. */
  function objectsIn(text, file) {
    let docs;
    try {
      docs = IG.yaml.parseAll(text);
    } catch (e) {
      const twice = /unmarshal errors/.test(e.message);
      throw Object.assign(
        new Error(
          twice ? `map[string]interface {}(nil): ${e.message}` : `MalformedYAMLError: ${e.message} in File: ${file}`,
        ),
        { malformed: true, bare: twice, cause: e },
      );
    }
    const open = (d) =>
      U.isObj(d) && /List$/.test(d.kind || "") && Array.isArray(d.items) ? d.items.flatMap(open) : [d];
    return docs.flatMap(open).map((d) => {
      if (!U.isObj(d) || !Object.keys(d).length) no("missing Resource metadata");
      const { kind = "", apiVersion = "", metadata: md } = d;
      const { name = "", namespace = "", labels, annotations } = md || {};
      const pairs = (o) =>
        `map[${Object.entries(o || {})
          .map(([k, v]) => `${k}:${v}`)
          .sort()
          .join(" ")}]`;
      const seen = `{{${apiVersion} ${kind}} {{${name} ${namespace}} ${pairs(labels)} ${pairs(annotations)}}}`;
      if (!kind) no(`missing kind in object ${seen}`);
      if (!name) no(`missing metadata.name in object ${seen}`);
      return entry(d);
    });
  }

  /* ================================================================ files */
  /** The words for a path that is not there. */
  function notThere(ctx, p, shown = p) {
    let gone = p;
    while (gone !== "/" && !ctx.vfs.exists(VFS.parent(gone))) gone = VFS.parent(gone);
    return `evalsymlink failure on '${shown}' : lstat ${gone}: no such file or directory`;
  }
  /** kustomize reads only what is in its folder or below it. */
  function fileText({ ctx, dir }, name) {
    if (/^https?:\/\//.test(name)) {
      const { host } = ctx;
      const r = ctx.world.http(name, { kind: "host", host: host.name });
      if (r && r.status === 200) return r.body;
      const [, site = ""] = /^https?:\/\/([^/:]+)/.exec(name) || [];
      no(
        r && r.status
          ? `HTTP Error: status code ${r.status} (${r.statusText || ""})`
          : `Get "${name}": dial tcp: lookup ${site} on 127.0.0.53:53: no such host`,
      );
    }
    const p = VFS.norm(name, dir, dir);
    if (!ctx.vfs.exists(p)) no(notThere(ctx, p));
    if (ctx.vfs.isDir(p)) no(`'${p}' must resolve to a file`);
    if (p !== dir && !p.startsWith(dir === "/" ? "/" : `${dir}/`))
      no(`security; file '${p}' is not in or below '${dir}'`);
    if (!ctx.shell.canRead(p)) no(`open ${p}: permission denied`);
    return ctx.vfs.read(p);
  }
  const wrap = (words, fn) => {
    try {
      return fn();
    } catch (e) {
      if (e instanceof TypeError || e instanceof RangeError) throw e;
      throw Object.assign(new Error(`${words}: ${e.message}`), { malformed: e.malformed, bare: e.bare, cause: e });
    }
  };
  /** Why a path is no folder that can be built. */
  function noFolder(ctx, p, shown = p) {
    if (!ctx.vfs.exists(p)) return `must build at directory: not a valid directory: ${notThere(ctx, p, shown)}`;
    return ctx.vfs.isDir(p) ? "" : `must build at directory: '${shown}': file is not directory`;
  }
  const filesIn = (vfs, dir) => NAMES.filter((f) => vfs.isFile(`${dir}/${f}`)).map((f) => `${dir}/${f}`);
  const kfile = (vfs, dir) => filesIn(vfs, dir)[0] || null;

  /* ================================================================ one kustomization.yaml */
  /** Reads the kustomization.yaml of a folder: {ctx, dir, k, kind, trail, warn}. */
  function open(ctx, dir, trail, warn) {
    const found = filesIn(ctx.vfs, dir);
    if (!found.length)
      no(`unable to find one of 'kustomization.yaml', 'kustomization.yml' or 'Kustomization' in directory '${dir}'`);
    if (found.length > 1) no(`Found multiple kustomization files under: ${dir}`);
    if (!ctx.shell.canRead(found[0])) no(`open ${found[0]}: permission denied`);
    const text = ctx.vfs.read(found[0]);
    if (!text.trim()) no("kustomization.yaml is empty");
    const k = wrap("invalid Kustomization", () => read(text)) || {};
    const kind = kindOfFile(k, dir);
    for (const [old, better] of INSTEAD)
      if (k[old])
        warn(
          `# Warning: '${old}' is deprecated. Please use '${better}' instead.${old === "vars" ? " [EXPERIMENTAL]" : ""} Run 'kustomize edit fix' to update your Kustomization automatically.`,
        );
    const odd = UNKNOWN.filter((f) => k[f] && Object.keys(k[f]).length);
    if (odd.length)
      warn(IG.t("ℹ {0} はこのシミュレータの Kustomize では未対応です（無視します）。", { 0: odd.join(", ") }));
    return { ctx, dir, k, kind, trail: [...trail, dir], warn };
  }
  /** Everything that a folder makes, added to `all`. */
  function accumulate(at, all) {
    const { ctx, dir, k, trail, warn } = at;
    const folder = (r, component) => {
      const p = VFS.norm(r, dir, dir);
      const why = noFolder(ctx, p);
      if (why) no(why);
      const round = trail.find((t) => t === p || t.startsWith(p === "/" ? p : `${p}/`));
      if (round) no(`cycle detected: candidate root '${p}' contains visited root '${round}'`);
      const sub = wrap(`couldn't make target for path '${p}'`, () => open(ctx, p, trail, warn));
      if (component && sub.kind !== "Component") no(`expected kind 'Component' for path '${p}' but got '${sub.kind}'`);
      if (!component && sub.kind === "Component") no(`expected kind != 'Component' for path '${p}'`);
      const recursed = `recursed accumulation of path '${p}'`;
      if (component) wrap(recursed, () => accumulate(sub, all));
      else {
        const made = wrap(recursed, () => accumulate(sub, []));
        wrap(`recursed merging from path '${p}'`, () => append(all, made));
      }
    };
    const resource = (r) => {
      let why;
      try {
        const more = wrap(`accumulating resources from '${r}'`, () => objectsIn(fileText(at, r), r));
        wrap(`merging resources from '${r}'`, () => append(all, more));
        return;
      } catch (e) {
        if (e.bare) no(e.cause.message);
        if (e.malformed || e instanceof TypeError || e instanceof RangeError) throw e;
        why = e.message;
      }
      wrap(`accumulation err='${why}'`, () => folder(r, false));
    };
    for (const r of list(k.resources).concat(list(k.bases)))
      try {
        resource(r);
      } catch (e) {
        if (/^map\[string\]/.test(e.message)) throw e;
        wrap("accumulating resources", () => {
          throw e;
        });
      }
    for (const r of list(k.components))
      try {
        folder(r, true);
      } catch (e) {
        no(`accumulating components: accumulateDirectory: ${JSON.stringify(e.message)}`);
      }
    generate(at, all);
    transform(at, all);
    return all;
  }

  /* ================================================================ generators */
  /** Longer texts in base64 go over several lines. */
  const base64 = (text) => {
    const code = U.b64(text);
    return code.length > 70 ? code.replace(/.{1,70}/g, "$&\n") : code;
  };
  /** The data of a ConfigMap or a Secret: from files, a file of variables and key=value. */
  function dataOf(at, g, kind) {
    /** @type {[string, string][]} */
    const pairs = [];
    const put = (key, v) => pairs.push([key, v]);
    const sources = (what, words, fn) => wrap(`loading KV pairs: ${words} [${list(what).join(" ")}]`, fn);
    const envs = list(g.envs).concat(g.env ? [g.env] : []);
    sources(envs, "env source files:", () => {
      for (const f of envs)
        for (const raw of fileText(at, f).split("\n")) {
          const line = raw.replace(/\r$/, "").trimStart();
          if (!line || line[0] === "#") continue;
          const eq = line.indexOf("=");
          const key = eq < 0 ? line : line.slice(0, eq);
          if (/\s/.test(key) || !key)
            no(
              `"${key}" is not a valid key name: a valid environment variable name must consist of alphabetic characters, digits, '_', '-', or '.', and must not start with a digit`,
            );
          put(key, eq < 0 ? at.ctx.env[key] || "" : line.slice(eq + 1));
        }
    });
    sources(g.literals, "literal sources", () => {
      for (const l of list(g.literals)) {
        const eq = l.indexOf("=");
        if (eq < 1) no(`invalid literal source ${l}, expected key=value`);
        put(l.slice(0, eq), l.slice(eq + 1).replace(/^["']+|["']+$/g, ""));
      }
    });
    sources(g.files, "file sources:", () => {
      for (const f of list(g.files)) {
        const [, key, name] = /^(?:([^=]*)=)?(.*)$/.exec(f) || [];
        put(key || VFS.base(name), fileText(at, name));
      }
    });
    const data = {};
    for (const [key, v] of pairs) {
      if (own(data, key)) no(`${kind.toLowerCase()} ${g.name} illegally repeats the key \`${key}\``);
      data[key] = v;
    }
    return data;
  }
  function generate(at, all) {
    const { k } = at;
    const make = (args, kind) => {
      for (const g of list(args)) {
        if (!g.name) no(`a ${kind.toLowerCase()} must have a name`);
        const base = k.generatorOptions || {};
        const mine = g.options || {};
        const labels = Object.assign({}, base.labels, mine.labels);
        const annotations = Object.assign({}, base.annotations, mine.annotations);
        const md = { name: g.name };
        if (g.namespace) md.namespace = g.namespace;
        if (Object.keys(labels).length) md.labels = labels;
        if (Object.keys(annotations).length) md.annotations = annotations;
        const doc = { apiVersion: "v1", kind, metadata: md };
        const data = dataOf(at, g, kind);
        if (kind === "Secret") {
          doc.type = g.type || "Opaque";
          doc.data = Object.fromEntries(Object.entries(data).map(([key, v]) => [key, base64(v)]));
        } else if (Object.keys(data).length) doc.data = data;
        if (mine.immutable || base.immutable) doc.immutable = true;
        absorb(all, entry(doc, { hash: !(mine.disableNameSuffixHash || base.disableNameSuffixHash) }), g.behavior);
      }
    };
    make(k.configMapGenerator, "ConfigMap");
    make(k.secretGenerator, "Secret");
    const charts = list(k.helmCharts);
    if (charts.length)
      no(
        `trouble configuring builtin HelmChartInflationGenerator with config: \`\n${yaml(charts[0])}\`: must specify --enable-helm`,
      );
  }
  /** What a generator made: something new, or (behavior: merge, replace) more for something that is there. */
  function absorb(all, r, behavior = "unspecified") {
    const id = idOf(r);
    const old = all.find((o) => allIds(o).some((i) => sameId(i, id)));
    const known = /^(merge|replace)$/.test(behavior) ? behavior : behavior === "create" ? "create" : "unspecified";
    const failed = (why) => no(`merging from generator &{0xc${U.hex(id.name, 9)}0 <nil>}: id ${idInGo(id)} ${why}`);
    if (!old) {
      if (/^(merge|replace)$/.test(known)) failed("does not exist; cannot merge or replace");
      all.push(r);
      return;
    }
    if (!/^(merge|replace)$/.test(known))
      failed(`exists; can not use behavior: '${known}', behavior must be merge or replace`);
    const { doc } = old;
    for (const f of ["labels", "annotations"])
      if (doc.metadata[f] || r.doc.metadata[f]) doc.metadata[f] = Object.assign({}, doc.metadata[f], r.doc.metadata[f]);
    const data = Object.assign({}, known === "merge" ? doc.data : {}, r.doc.data);
    if (Object.keys(data).length) doc.data = data;
    else delete doc.data;
    if (r.doc.immutable) doc.immutable = true;
    old.hash = r.hash;
  }

  /* ================================================================ patches */
  /** The field by which the things of a list are told apart. */
  const BY = {
    containers: "name",
    initContainers: "name",
    ephemeralContainers: "name",
    env: "name",
    volumes: "name",
    volumeMounts: "mountPath",
    volumeDevices: "devicePath",
    imagePullSecrets: "name",
    secrets: "name",
    hostAliases: "ip",
    topologySpreadConstraints: "topologyKey",
  };
  const byOf = (field, items) =>
    field === "ports"
      ? items.some((p) => U.isObj(p) && own(p, "containerPort"))
        ? "containerPort"
        : "port"
      : BY[field];
  /** A strategic merge patch: what is new in a list comes first. */
  function patched(live, patch) {
    if (!U.isObj(patch)) return patch;
    const { $patch, ...rest } = patch;
    const out = $patch === "replace" || !U.isObj(live) ? {} : Object.assign({}, live);
    for (const [key, v] of Object.entries(rest)) {
      if (key[0] === "$") continue;
      if (v === null || (U.isObj(v) && v.$patch === "delete")) delete out[key];
      else if (Array.isArray(v)) out[key] = patchedList(Array.isArray(out[key]) ? out[key] : [], v, key);
      else out[key] = patched(out[key], v);
    }
    return out;
  }
  function patchedList(live, patch, field) {
    const isMark = (p) => U.isObj(p) && own(p, "$patch");
    const plain = patch.filter((p) => !isMark(p));
    const by = byOf(field, patch.concat(live));
    if (!by || !patch.some(U.isObj) || patch.some((p) => isMark(p) && p.$patch === "replace"))
      return plain.map((p) => patched(undefined, p));
    if (patch.some((p) => !U.isObj(p) || p[by] === undefined)) return [];
    const gone = patch.filter((p) => isMark(p) && p.$patch === "delete").map((p) => p[by]);
    const fresh = plain.filter((p) => !live.some((o) => o[by] === p[by]));
    const kept = live
      .filter((o) => !gone.includes(o[by]))
      .map((o) => patched(o, plain.find((p) => p[by] === o[by]) || {}));
    return fresh.map((p) => patched(undefined, p)).concat(kept);
  }
  /** A JSON patch: a list of operations on paths. */
  function operate(doc, ops) {
    const stepsOf = (path) => {
      const [, ...steps] = path.split("/");
      return steps.map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
    };
    /** What holds the end of a path, and the key there. */
    const find = (path) => {
      const steps = stepsOf(path);
      const key = steps.pop() || "";
      let box = /** @type {any} */ (doc);
      for (const s of steps) box = box !== null && typeof box === "object" && own(box, s) ? box[s] : undefined;
      return { box: box !== null && typeof box === "object" ? box : undefined, key };
    };
    const invalid = (key) => `Unable to access invalid index: ${key}: invalid index referenced`;
    const put = (box, key, v, path) => {
      if (!Array.isArray(box)) box[key] = v;
      else if (key === "-") box.push(v);
      else if (/^\d+$/.test(key) && Number(key) <= box.length) box.splice(Number(key), 0, v);
      else no(`error in add for path: '${path}': ${invalid(key)}`);
    };
    const take = (box, key, words) => {
      if (!own(box, key))
        no(
          `${words}: ${Array.isArray(box) ? invalid(key) : `Unable to remove nonexistent key: ${key}: missing value`}`,
        );
      const v = box[key];
      if (Array.isArray(box)) box.splice(Number(key), 1);
      else delete box[key];
      return v;
    };
    for (const { op, path, from, value = null } of ops) {
      if (!/^(add|remove|replace|move|copy|test)$/.test(op)) no(`Unexpected kind: ${op}`);
      if (typeof path !== "string") no(`${op} operation failed to decode path: missing value`);
      const { box, key } = find(path);
      const missing = `${op} operation does not apply: doc is missing`;
      if (op === "test") {
        if (!box || stable(own(box, key) ? box[key] : null) !== stable(value))
          no(`testing value ${path} failed: test failed`);
      } else if (op === "copy" || op === "move") {
        const src = find(from || "");
        if (!src.box) no(`${missing} from path: ${from}: missing value`);
        const v = op === "move" ? take(src.box, src.key, `error in move for path: '${src.key}'`) : src.box[src.key];
        const to = find(path);
        if (!to.box) no(`${missing} destination path: ${path}: missing value`);
        put(to.box, to.key, U.clone(v === undefined ? null : v), path);
      } else if (!box) no(`${missing} path: ${op === "replace" ? path : `"${path}"`}: missing value`);
      else if (op === "add") put(box, key, value, path);
      else if (op === "remove") take(box, key, `error in remove for path: '${path}'`);
      else {
        if (Array.isArray(box) && !own(box, key)) no(`${missing} key: ${path}: missing value`);
        box[key] = value;
      }
    }
  }
  /** Is this object meant by a target? Names are patterns for the whole name. */
  function isMeant(r, t) {
    const whole = (pattern, v) => {
      try {
        return new RegExp(`^(?:${pattern})$`).test(v);
      } catch (e) {
        return no(`error parsing regexp: ${e.message}`);
      }
    };
    const { labels = {}, annotations = {} } = r.doc.metadata;
    const chosen = (sel, pairs) => !sel || IG.kinds.selects(IG.kinds.selectorOf(sel), pairs || {});
    return (
      allIds(r).some((id) => {
        const [group, version] = groupOf(id.api);
        return (
          (!t.name || whole(t.name, id.name)) &&
          (!t.namespace || whole(t.namespace, id.ns || "")) &&
          (!t.kind || whole(t.kind, id.kind)) &&
          (!t.group || whole(t.group, group)) &&
          (!t.version || whole(t.version, version))
        );
      }) &&
      chosen(t.labelSelector, labels) &&
      chosen(t.annotationSelector, annotations)
    );
  }
  function patchAll(at, all, p) {
    const { path, patch, target } = p;
    const shown = {};
    for (const f of ["options", "patch", "path", "target"]) if (p[f] !== undefined) shown[f] = p[f];
    const failed = (why) =>
      no(`trouble configuring builtin PatchTransformer with config: \`\n${yaml(shown)}\`: ${why}`);
    if (!path && !patch) failed(`must specify one of patch and path in\n${yaml(shown).trimEnd()}`);
    if (path && patch) failed(`patch and path can't be set at the same time\n${yaml(shown).trimEnd()}`);
    let text = patch;
    if (path)
      try {
        text = fileText(at, path);
      } catch (e) {
        failed(`failed to get the patch file from path(${path}): ${e.message}`);
      }
    const label = path ? `[path: "${path}"]` : `[patch: ${JSON.stringify(patch.trimEnd())}]`;
    let docs;
    try {
      docs = IG.yaml.parseAll(text);
    } catch (e) {
      docs = null;
    }
    if (docs && docs.length === 1 && Array.isArray(docs[0])) {
      if (!target) no(`must specify a target for JSON patch ${label}`);
      for (const r of all.filter((x) => isMeant(x, target))) operate(r.doc, U.clone(docs[0]));
      return;
    }
    if (!docs || !docs.length || docs.some((d) => !U.isObj(d) || !d.kind || !(d.metadata || {}).name))
      failed(`unable to parse SM or JSON patch from ${label}`);
    const { allowNameChange, allowKindChange } = p.options || {};
    for (const d of docs) {
      const id = { kind: d.kind, api: d.apiVersion, name: d.metadata.name, ns: d.metadata.namespace };
      const hit = target
        ? all.filter((r) => isMeant(r, target))
        : all.filter((r) => allIds(r).some((i) => sameId(i, id))).slice(0, 1);
      if (!hit.length && !target)
        no(
          `no resource matches strategic merge patch "${idText(id)}": no matches for Id ${idText(id)}; failed to find unique target for patch ${idText(id)}`,
        );
      for (const r of hit) {
        if (d.$patch === "delete") {
          all.splice(all.indexOf(r), 1);
          continue;
        }
        const { name, namespace } = r.doc.metadata;
        const { kind, apiVersion } = r.doc;
        const next = patched(r.doc, d);
        next.metadata = Object.assign({}, next.metadata, { name: allowNameChange ? next.metadata.name : name });
        if (namespace) next.metadata.namespace = namespace;
        else delete next.metadata.namespace;
        if (!Object.keys(next.metadata.labels || { a: 1 }).length) delete next.metadata.labels;
        r.doc = allowKindChange ? next : Object.assign(next, { kind, apiVersion });
        if (allowNameChange && name !== next.metadata.name) r.ids.push({ kind, api: apiVersion, name, ns: namespace });
      }
    }
  }

  /* ================================================================ names, labels, images … */
  /** The pods that an object makes: the specs in it. */
  function podSpecs(doc) {
    const { kind, spec } = doc;
    if (!U.isObj(spec)) return [];
    const at =
      kind === "Pod"
        ? spec
        : kind === "CronJob"
          ? dig(spec, "jobTemplate", "spec", "template", "spec")
          : dig(spec, "template", "spec");
    return U.isObj(at) ? [at] : [];
  }
  const boxesOf = (spec) => ["containers", "initContainers"].flatMap((f) => list(spec[f])).filter(U.isObj);
  /** Finds the objects at a path; ones that are missing are made if `make` says so. Lists are gone through. */
  function reach(box, steps, make) {
    let now = [box];
    for (const s of steps)
      now = now
        .flatMap((b) => {
          if (make && b[s] === undefined) b[s] = {};
          return Array.isArray(b[s]) ? b[s] : [b[s]];
        })
        .filter(U.isObj);
    return now;
  }
  const TEMPLATED = /^(ReplicationController|Deployment|ReplicaSet|DaemonSet|StatefulSet)$/;
  /** Where the labels of a pod template are written: [path, always?][] */
  const templatePaths = (kind) =>
    TEMPLATED.test(kind) || kind === "Job"
      ? ["spec/template/metadata"]
      : kind === "CronJob"
        ? ["spec/jobTemplate/metadata", "spec/jobTemplate/spec/template/metadata"]
        : [];
  const RULES = ["requiredDuringSchedulingIgnoredDuringExecution", "preferredDuringSchedulingIgnoredDuringExecution"];
  function putPairs(doc, field, path, pairs, make = true) {
    for (const b of reach(doc, path ? path.split("/") : [], make)) b[field] = Object.assign({}, b[field], pairs);
  }
  /** mode: "" (only the object), "templates" (its pods too) or "selectors" (everything that has to match). */
  function putLabels(doc, pairs, mode) {
    const { kind } = doc;
    putPairs(doc, "labels", "metadata", pairs);
    if (!mode) return;
    for (const p of templatePaths(kind)) putPairs(doc, "labels", p, pairs);
    if (kind === "StatefulSet")
      for (const c of list((doc.spec || {}).volumeClaimTemplates)) putPairs(c, "labels", "metadata", pairs);
    if (mode !== "selectors") return;
    if (/^(Service|ReplicationController)$/.test(kind)) putPairs(doc, "selector", "spec", pairs);
    if (TEMPLATED.test(kind) && kind !== "ReplicationController") putPairs(doc, "matchLabels", "spec/selector", pairs);
    const there = (path) => {
      for (const b of reach(doc, path.split("/"), false))
        if (b.matchLabels) b.matchLabels = { ...b.matchLabels, ...pairs };
    };
    if (/^(Job|PodDisruptionBudget)$/.test(kind)) there("spec/selector");
    if (kind === "CronJob") there("spec/jobTemplate/spec/selector");
    if (kind === "NetworkPolicy")
      for (const p of ["spec/podSelector", "spec/ingress/from/podSelector", "spec/egress/to/podSelector"]) there(p);
    for (const s of podSpecs(doc)) {
      for (const a of ["podAffinity", "podAntiAffinity"])
        for (const [i, rule] of RULES.entries())
          for (const b of reach(s, ["affinity", a, rule, ...(i ? ["podAffinityTerm"] : []), "labelSelector"], false))
            if (b.matchLabels) Object.assign(b.matchLabels, pairs);
      for (const b of reach(s, ["topologySpreadConstraints", "labelSelector"], false))
        if (b.matchLabels) Object.assign(b.matchLabels, pairs);
    }
  }
  function putImage(doc, im) {
    let pattern;
    try {
      pattern = new RegExp(`^${im.name}(?::([a-zA-Z0-9_.{}-]*))?(?:@(sha256:[a-zA-Z0-9_.{}-]*))?$`);
    } catch (e) {
      return;
    }
    for (const c of podSpecs(doc).flatMap(boxesOf)) {
      const m = pattern.exec(String(c.image || ""));
      if (!m) continue;
      const cut = /^(.*?)(?::([^:/@]*))?(?:@(.*))?$/.exec(c.image) || [];
      let [, name, tag = "", digest = ""] = cut;
      if (im.newName) name = im.newName;
      if (im.newTag || im.digest) [tag, digest] = [im.newTag || "", im.digest || ""];
      else if (im.tagSuffix) [tag, digest] = [tag + im.tagSuffix, ""];
      c.image = `${name}${tag ? `:${tag}` : ""}${digest ? `@${digest}` : ""}`;
    }
  }
  const SCALED = ["Deployment", "StatefulSet", "ReplicaSet", "ReplicationController"];
  function transform(at, all) {
    const { k, ctx, dir } = at;
    for (const p of list(k.patchesStrategicMerge)) {
      const file = VFS.norm(p, dir, dir);
      patchAll(at, all, ctx.vfs.isFile(file) ? { path: p } : { patch: p });
    }
    for (const p of list(k.patches)) patchAll(at, all, p);
    if (k.namespace) {
      for (const r of all) {
        const { doc } = r;
        const { metadata: md, kind } = doc;
        if (kind === "Namespace") {
          remember(r);
          md.name = k.namespace;
        } else if (!isWide(kind)) {
          remember(r);
          md.namespace = k.namespace;
        }
        if (/^(Cluster)?RoleBinding$/.test(kind))
          for (const s of list(doc.subjects))
            if (s.kind === "ServiceAccount" && s.name === "default") s.namespace = k.namespace;
      }
      const both = all.find((r, i) => all.some((o, j) => j > i && sameId(idOf(o), idOf(r))));
      if (both)
        no(
          `namespace transformation produces ID conflict: [${all
            .filter((r) => sameId(idOf(r), idOf(both)))
            .map((r) => {
              const past = (f) => r.ids.map((i) => i[f] || "default").join(",");
              const notes = { Kinds: past("kind"), Names: past("name"), Namespaces: past("ns") };
              const md = Object.assign({}, r.doc.metadata, {
                annotations: Object.assign({}, r.doc.metadata.annotations),
              });
              for (const [f, v] of Object.entries(notes))
                md.annotations[`internal.config.kubernetes.io/previous${f}`] = v;
              return stable(Object.assign({}, r.doc, { metadata: md }));
            })
            .join(" ")}]`,
        );
    }
    for (const [field, kept] of /** @type {[string, "prefixes"|"suffixes"][]} */ ([
      ["namePrefix", "prefixes"],
      ["nameSuffix", "suffixes"],
    ]))
      if (k[field])
        for (const r of all) {
          if (/^(CustomResourceDefinition|APIService|Namespace)$/.test(r.doc.kind)) continue;
          remember(r);
          const { metadata: md } = r.doc;
          md.name = field === "namePrefix" ? k[field] + md.name : md.name + k[field];
          r[kept].push(k[field]);
        }
    for (const { pairs, includeSelectors, includeTemplates, fields } of list(k.labels)) {
      const mode = includeSelectors ? "selectors" : includeTemplates ? "templates" : "";
      for (const { doc } of all) {
        putLabels(doc, pairs || {}, mode);
        for (const f of list(fields))
          if (!f.kind || f.kind === doc.kind) {
            const steps = String(f.path).split("/");
            putPairs(doc, steps[steps.length - 1], steps.slice(0, -1).join("/"), pairs, !!f.create);
          }
      }
    }
    if (k.commonLabels) for (const { doc } of all) putLabels(doc, k.commonLabels, "selectors");
    if (k.commonAnnotations)
      for (const { doc } of all)
        for (const p of ["metadata", ...templatePaths(doc.kind)]) putPairs(doc, "annotations", p, k.commonAnnotations);
    for (const p of list(k.patchesJson6902)) patchAll(at, all, p);
    for (const { name, count } of list(k.replicas)) {
      const hit = all.filter((r) => SCALED.includes(r.doc.kind) && allIds(r).some((i) => i.name === name));
      if (!hit.length)
        no(
          `resource with name ${name} does not match a config with the following GVK [${SCALED.map((s) => `${s}.[noVer].[noGrp]`).join(" ")}]`,
        );
      for (const { doc } of hit) doc.spec = Object.assign({}, doc.spec, { replicas: count });
    }
    for (const im of list(k.images).concat(list(k.imageTags))) for (const { doc } of all) putImage(doc, im);
    for (const r of list(k.replacements)) replace(at, all, r);
    at.vars = list(k.vars);
    if (at.vars.length) for (const v of at.vars) all.vars = (all.vars || []).concat(v);
  }

  /* ================================================================ replacements and vars */
  /** The steps of "spec.containers.[name=web].env.0.value"; \. is a dot in a name. */
  const stepsOf = (path) =>
    (String(path).match(/\[[^\]]*\]|(?:\\.|[^.\\])+/g) || []).map((s) => s.replace(/\\(.)/g, "$1"));
  /** The places that a path leads to: [box, key][]. */
  function placesOf(doc, path, make) {
    const steps = stepsOf(path);
    const last = steps.pop() || "";
    const next = (box, s, isLast) => {
      const [, key, v] = /^\[([^=]*)=(.*)\]$/.exec(s) || [];
      if (key !== undefined)
        return Array.isArray(box)
          ? box
              .map((x, i) => [x, i])
              .filter(([x]) => U.isObj(x) && String(x[key]) === v)
              .map(([, i]) => i)
          : [];
      if (s === "*") return Array.isArray(box) ? box.map((_, i) => i) : [];
      if (own(box, s)) return [s];
      if (!make || Array.isArray(box)) return [];
      if (!isLast) box[s] = {};
      return [s];
    };
    let now = [doc];
    for (const s of steps)
      now = now
        .flatMap((b) => next(b, s, false).map((key) => b[key]))
        .filter((b) => b !== null && typeof b === "object");
    return now.flatMap((b) => next(b, last, true).map((key) => [b, key]));
  }
  const selected = (s) =>
    idText({ kind: s.kind, api: s.group ? `${s.group}/${s.version || ""}` : s.version, name: s.name, ns: s.namespace });
  function replace(at, all, { source, sourceValue, targets, path }) {
    if (path) {
      for (const r of [].concat(wrap("replacements", () => read(fileText(at, path))) || [])) replace(at, all, r);
      return;
    }
    const plain = (t) =>
      Object.assign({}, t, t.name ? { name: String(t.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") } : {});
    let value = sourceValue;
    if (source) {
      const from = all.filter((r) => isMeant(r, plain(source)));
      if (!from.length) no(`nothing selected by ${selected(source)}`);
      if (from.length > 1) no(`multiple matches for selector ${selected(source)}`);
      const field = source.fieldPath || "metadata.name";
      const [place] = placesOf(from[0].doc, field, false);
      if (!place) no(`fieldPath \`${field}\` is missing for replacement source ${selected(source)}`);
      value = place[0][place[1]];
      const { delimiter, index = 0 } = source.options || {};
      if (delimiter) {
        const parts = String(value).split(delimiter);
        if (index < 0 || index >= parts.length) no(`options.index ${index} is out of bounds for value ${value}`);
        value = parts[index];
      }
    }
    for (const t of list(targets)) {
      if (!t.select) no("target must specify resources to select");
      const { create, delimiter, index = 0 } = t.options || {};
      const hit = all.filter(
        (r) =>
          isMeant(r, plain(t.select)) && !list(t.reject).some((x) => Object.keys(x).length && isMeant(r, plain(x))),
      );
      for (const { doc } of hit)
        for (const f of list(t.fieldPaths).length ? t.fieldPaths : ["metadata.name"]) {
          const places = placesOf(doc, f, create);
          if (!places.length) no(`unable to find field ${JSON.stringify(f)} in replacement target`);
          for (const [box, key] of places) {
            let v = U.clone(value);
            if (delimiter) {
              const parts = String(box[key] === undefined ? "" : box[key]).split(delimiter);
              if (index < 0) parts.unshift(String(value));
              else if (index >= parts.length) parts.push(String(value));
              else parts[index] = String(value);
              v = parts.join(delimiter);
            }
            box[key] = v;
          }
        }
    }
  }
  /** $(NAME) in commands, arguments and variables: the old way to do what replacements do. */
  function resolveVars(all) {
    const values = {};
    for (const { name, objref = {}, fieldref = {} } of all.vars || []) {
      const r = all.find((x) => allIds(x).some((i) => i.kind === objref.kind && i.name === objref.name));
      if (!r)
        no(
          `var '{${name} {${objref.kind || ""}.${groupOf(objref.apiVersion)[1]}.${groupOf(objref.apiVersion)[0] || "[noGrp]"} ${objref.name || ""} } {${fieldref.fieldpath || ""}}}' cannot be mapped to a field in the set of known resources`,
        );
      const [place] = placesOf(r.doc, fieldref.fieldpath || "metadata.name", false);
      values[name] = place ? place[0][place[1]] : "";
    }
    if (!Object.keys(values).length) return;
    const fill = (s) =>
      typeof s === "string" ? s.replace(/\$\((\w[\w.-]*)\)/g, (all, n) => (own(values, n) ? values[n] : all)) : s;
    for (const c of all.flatMap((r) => podSpecs(r.doc).flatMap(boxesOf))) {
      for (const f of ["command", "args"]) if (Array.isArray(c[f])) c[f] = c[f].map(fill);
      for (const e of list(c.env)) if (e.value !== undefined) e.value = fill(e.value);
    }
  }

  /* ================================================================ names of other objects */
  /** Every place where an object names another one: [kind, box, key][] */
  function references(doc) {
    const out = [];
    const { kind } = doc;
    const spec = U.isObj(doc.spec) ? doc.spec : {};
    const add = (k, box, key = "name") => {
      if (U.isObj(box) && typeof box[key] === "string") out.push([k, box, key]);
    };
    for (const p of podSpecs(doc)) {
      add("ServiceAccount", p, "serviceAccountName");
      add("PriorityClass", p, "priorityClassName");
      for (const s of list(p.imagePullSecrets)) add("Secret", s);
      for (const v of list(p.volumes)) {
        add("ConfigMap", v.configMap);
        add("Secret", v.secret, "secretName");
        add("PersistentVolumeClaim", v.persistentVolumeClaim, "claimName");
        for (const s of list((v.projected || {}).sources)) {
          add("ConfigMap", s.configMap);
          add("Secret", s.secret);
        }
      }
      for (const c of boxesOf(p)) {
        for (const e of list(c.envFrom)) {
          add("ConfigMap", e.configMapRef);
          add("Secret", e.secretRef);
        }
        for (const e of list(c.env)) {
          add("ConfigMap", (e.valueFrom || {}).configMapKeyRef);
          add("Secret", (e.valueFrom || {}).secretKeyRef);
        }
      }
    }
    if (kind === "HorizontalPodAutoscaler") add(dig(spec, "scaleTargetRef", "kind"), spec.scaleTargetRef);
    if (kind === "StatefulSet") {
      add("Service", spec, "serviceName");
      for (const c of list(spec.volumeClaimTemplates)) add("StorageClass", c.spec, "storageClassName");
    }
    if (kind === "Ingress") {
      add("IngressClass", spec, "ingressClassName");
      for (const t of list(spec.tls)) add("Secret", t, "secretName");
      add("Service", (spec.defaultBackend || {}).service);
      for (const r of list(spec.rules))
        for (const p of list((r.http || {}).paths)) add("Service", (p.backend || {}).service);
    }
    if (/^PersistentVolume(Claim)?$/.test(kind)) {
      add("StorageClass", spec, "storageClassName");
      if (kind === "PersistentVolumeClaim") add("PersistentVolume", spec, "volumeName");
    }
    if (kind === "ServiceAccount") for (const s of list(doc.imagePullSecrets)) add("Secret", s);
    if (/^(Cluster)?RoleBinding$/.test(kind)) {
      add((doc.roleRef || {}).kind, doc.roleRef);
      for (const s of list(doc.subjects)) add("ServiceAccount", s);
    }
    if (/^(Cluster)?Role$/.test(kind))
      for (const r of list(doc.rules))
        for (const [i, n] of list(r.resourceNames).entries())
          if (typeof n === "string") for (const k of ["ConfigMap", "Secret"]) out.push([k, r.resourceNames, i]);
    return out;
  }
  /** Points the references at the names that the objects have now. */
  function follow(all) {
    const suits = (a, b) => ["prefixes", "suffixes"].every((f) => stable(a[f]) === stable(b[f]));
    /** @type {[any, string|number, any, boolean][]} */
    const found = [];
    for (const r of all)
      for (const [kind, box, key] of references(r.doc)) {
        const isSubject = /RoleBinding$/.test(r.doc.kind) && box !== r.doc.roleRef;
        const olds = allIds(r).map((i) => spaceOf(i));
        let could = all.filter((o) => o.doc.kind === kind && allIds(o).some((i) => i.name === box[key]));
        if (!isWide(kind) && !isSubject && !isWide(r.doc.kind))
          could = could.filter(
            (o) => spaceOf(idOf(o)) === spaceOf(idOf(r)) || allIds(o).some((i) => olds.includes(spaceOf(i))),
          );
        for (const test of [(o) => spaceOf(idOf(o)) === spaceOf(idOf(r)), (o) => suits(o, r)])
          if (could.length > 1 && could.some(test)) could = could.filter(test);
        if (could.length) found.push([box, key, could[0].doc.metadata, isSubject]);
      }
    for (const [box, key, md, isSubject] of found) {
      box[key] = md.name;
      if (isSubject && md.namespace) box.namespace = md.namespace;
    }
  }

  /* ================================================================ the whole */
  const FIRST =
    "Namespace ResourceQuota StorageClass CustomResourceDefinition ServiceAccount PodSecurityPolicy Role ClusterRole RoleBinding ClusterRoleBinding ConfigMap Secret Endpoints Service LimitRange PriorityClass PersistentVolume PersistentVolumeClaim Deployment StatefulSet CronJob PodDisruptionBudget".split(
      " ",
    );
  const LAST = ["MutatingWebhookConfiguration", "ValidatingWebhookConfiguration"];
  /** how: sortOptions of the kustomization.yaml */
  function inOrder(all, how) {
    /** @type {any} */
    const { order = "legacy", legacySortOptions = {} } = how || {};
    if (order === "fifo") return all;
    const first = legacySortOptions.orderFirst || FIRST;
    const last = legacySortOptions.orderLast || LAST;
    const rank = (kind) => (first.includes(kind) ? first.indexOf(kind) - first.length : last.indexOf(kind) + 1);
    const text = ({ doc }) => {
      const [group, version] = groupOf(doc.apiVersion);
      return [group || "~G", version || "~V", doc.kind, doc.metadata.namespace || "~X", doc.metadata.name].join("|");
    };
    return all
      .map((r) => ({ r, n: rank(r.doc.kind), t: text(r) }))
      .sort((a, b) => a.n - b.n || (a.t < b.t ? -1 : a.t > b.t ? 1 : 0))
      .map(({ r }) => r);
  }
  /** The objects that a folder makes. warn: gets a line about what is out of date. */
  function build(ctx, name, /** @type {(line: string) => any} */ warn = () => {}) {
    const dir = ctx.resolve(name);
    const why = noFolder(ctx, dir, name);
    if (why) no(why);
    const top = open(ctx, dir, [], warn);
    const all = accumulate(top, []);
    for (const r of all)
      if (r.hash) {
        remember(r);
        const { doc } = r;
        const { name: own } = doc.metadata;
        const end = IG.kubeMake.hashOf(Object.assign({ data: "" }, doc, { metadata: { name: "" } }));
        doc.metadata.name = `${own}-${end}`;
      }
    follow(all);
    resolveVars(all);
    return inOrder(all, top.k.sortOptions).map((r) => r.doc);
  }
  IG.kustomize = { build, kfile, VERSION };

  /* ================================================================ the command kustomize */
  const ok = (out) => ({ out, code: 0 });
  const fail = (out, code = 1) => ({ out, code, err: true });
  /** The fields of a kustomization.yaml in the order in which kustomize edit writes them. */
  const ORDER =
    "apiVersion kind metadata namePrefix nameSuffix namespace resources bases components configMapGenerator secretGenerator generatorOptions commonLabels labels commonAnnotations patches patchesStrategicMerge patchesJson6902 images replacements replicas vars".split(
      " ",
    );
  function edit(ctx, words) {
    const kf = kfile(ctx.vfs, ctx.cwd);
    if (!kf) return fail("Error: Missing kustomization file 'kustomization.yaml'.");
    if (!ctx.shell.canWrite(kf)) return fail(`Error: open ${kf}: permission denied`);
    let k;
    try {
      k = read(ctx.vfs.read(kf)) || {};
      kindOfFile(k, ctx.cwd);
    } catch (e) {
      if (e instanceof TypeError || e instanceof RangeError) throw e;
      return fail(`Error: ${e.message}`);
    }
    const [op, what, ...vals] = words;
    const into = (field, more) => (k[field] = list(k[field]).concat(more));
    if (op === "set" && what === "image" && vals.length)
      for (const v of vals) {
        // NAME=NEWNAME:TAG, NAME:TAG, NAME@DIGEST
        const eq = v.indexOf("=");
        const [, repo, tag, digest] = /^(.*?)(?::([^:/@]*))?(?:@(.*))?$/.exec(eq < 0 ? v : v.slice(eq + 1)) || [];
        const name = eq < 0 ? repo : v.slice(0, eq);
        if (!name || !repo) return fail(`Error: invalid format of image "${v}"`);
        let e = list(k.images).find((x) => x.name === name);
        if (!e) into("images", (e = { name }));
        if (eq >= 0) e.newName = repo;
        if (tag) e.newTag = tag;
        if (digest) e.digest = digest;
      }
    else if (op === "set" && what === "namespace" && vals[0]) k.namespace = vals[0];
    else if (op === "set" && what === "nameprefix" && vals[0] !== undefined) k.namePrefix = vals[0];
    else if (op === "set" && what === "namesuffix" && vals[0] !== undefined) k.nameSuffix = vals[0];
    else if (op === "set" && what === "replicas" && vals.length)
      for (const v of vals) {
        const [name, count] = v.split("=");
        if (!count || !/^\d+$/.test(count)) return fail(`Error: invalid replicas format "${v}"`);
        const e = list(k.replicas).find((x) => x.name === name);
        if (e) e.count = Number(count);
        else into("replicas", { name, count: Number(count) });
      }
    else if (op === "add" && /^(resource|component)$/.test(what || "") && vals.length)
      for (const v of vals) {
        const p = ctx.resolve(v);
        if (!ctx.vfs.exists(p)) return fail(`Error: ${v} has no match: ${noFolder(ctx, p, v)}`);
        if (list(k[`${what}s`]).includes(v)) return fail(`Error: ${what} ${v} already in kustomization file`);
        into(`${what}s`, v);
      }
    else return fail(`Error: unknown command "${[op, what].filter(Boolean).join(" ")}" for "kustomize edit"`);
    const rank = (f) => (ORDER.indexOf(f) + ORDER.length + 1) % (ORDER.length + 1);
    const sorted = Object.fromEntries(Object.entries(k).sort(([a], [b]) => rank(a) - rank(b)));
    ctx.vfs.write(kf, IG.yaml.stringify(sorted), { owner: ctx.user, group: ctx.host.primaryGroup(ctx.user) });
    return ok("");
  }
  IG.commands.kustomize = (argv, ctx) => {
    const a = U.args(argv, ["o", "output"]);
    const [verb, ...words] = a.pos;
    if (!verb || verb === "help" || a.flags.help || a.flags.h)
      return ok((IG.manpages && IG.manpages.help("kustomize")) || "");
    if (verb === "version") return ok(VERSION);
    if (verb === "edit") return edit(ctx, words);
    if (verb !== "build")
      return fail(`Error: unknown command "${verb}" for "kustomize"\nRun 'kustomize --help' for usage.`);
    if (words.length > 1) return fail("Error: specify one path to kustomization.yaml");
    const said = [];
    let text;
    try {
      text = build(ctx, words[0] || ".", (line) => said.push(line))
        .map(yaml)
        .join("---\n");
    } catch (e) {
      if (e instanceof TypeError || e instanceof RangeError) throw e;
      return fail([...said, `Error: ${e.message}`].join("\n"));
    }
    if (said.length) ctx.err(said.join("\n") + "\n");
    const to = U.first(a.flags.o || a.flags.output);
    if (!to) return ok(text.replace(/\n$/, ""));
    const p = ctx.resolve(to);
    const why = IG.cannotWrite(ctx, p);
    if (why) return fail(`Error: open ${to}: ${why.toLowerCase()}`);
    ctx.vfs.write(p, text, { owner: ctx.user, group: ctx.host.primaryGroup(ctx.user) });
    return ok("");
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
