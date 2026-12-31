/* kubectl: the commands that change something: create, apply, replace, delete, edit, patch, label, annotate, taint, set,
 * scale, autoscale, expose, rollout, cordon, drain, diff and wait. How a command line is read and how objects are found
 * is in kubectl.js, the objects that kubectl makes itself are in kubemake.js. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const { KINDS, selects, selectorOf, keyProblem, fieldProblems, AMOUNT, amountOf, VALUE, VALUE_WHY } = IG.kinds;
  const P = IG.kubePrint;
  const M = IG.kubeMake;
  const { PrintError } = P;
  const { ApiError, LAST, refusal } = IG.k8s;
  const Q = IG.kubectl;
  const { COMMANDS, CHANGED, allow, documents, done, dryOf, formatOf, labelTest, listed, no, notFound } = Q;
  const { objects, quoted, tell, theOne, usage, written } = Q;
  const { stable } = U;
  const { byKey } = M;

  /* ================================================================ shared */
  /** Remembers what the API server refuses for one object, so that the others go on. */
  function each(items, errors, fn) {
    for (const i of items)
      try {
        fn(i);
      } catch (e) {
        if (!(e instanceof ApiError || e instanceof PrintError)) throw e;
        errors.push(e);
      }
    return errors;
  }
  const noWords = (x) => x.pos.length && usage(x, `Unexpected args: [${x.pos.join(" ")}]`);
  const needFiles = (x) =>
    (x.f.filename || []).length || x.f.kustomize !== undefined || no("must specify one of -f and -k");
  /** A kind that is only kept: nothing in this simulator acts on it. */
  function hint(x, K) {
    if (K.works || x.hinted) return;
    x.hinted = true;
    x.err(
      IG.t("ℹ {0} はこのシミュレータでは保存されるだけで、動きには影響しません。\n", {
        0: K.kind,
      }),
    );
  }
  /** --record: the command is noted in the object. */
  const recorded = (x, o) => {
    if (!x.cause) return o;
    const annotations = Object.assign({}, (o.metadata || {}).annotations, { "kubernetes.io/change-cause": x.cause });
    return Object.assign({}, o, { metadata: Object.assign({}, o.metadata, { annotations }) });
  };
  /** Sends an object that a command has changed, and returns it as it is then. With --dry-run=client it stays here. */
  function save(x, { K, ns, name }, changed, { verb = "patch", sub = "", warn = false } = {}) {
    const next = recorded(x, changed);
    x.changed = true;
    if (x.dry === "client") return next;
    allow(x, verb, K, ns, name, sub);
    const r = x.cl.send(next, ns, {
      replace: true,
      quiet: true,
      dry: x.dry === "server",
      who: x.who,
      validate: warn ? "warn" : "ignore",
      warn: (text) => x.warn(text),
    });
    x.changed = r.changed;
    return r.object;
  }
  /** Writes what has become of an object into the log of the lab. */
  const report = (x, text, level) => x.dry || x.w.emit(`${text} (${x.cl.name})`, level);
  const GIVEN_UP = () => IG.t("ℹ 変化が止まったので、ここで Ctrl+C を押した扱いにしました（本物は待ち続けます）。\n");
  /** How long a command waits that has no limit of its own: as long as something happens. */
  const PATIENCE = 90e3;

  /* ================================================================ how objects are put together */
  /** The field by which kubectl tells the things of a list apart. */
  const BY = {
    addresses: "type",
    conditions: "type",
    containers: "name",
    env: "name",
    ephemeralContainers: "name",
    hostAliases: "ip",
    imagePullSecrets: "name",
    initContainers: "name",
    ownerReferences: "uid",
    podIPs: "ip",
    resourceClaims: "name",
    secrets: "name",
    taints: "key",
    topologySpreadConstraints: "topologyKey",
    volumeDevices: "devicePath",
    volumeMounts: "mountPath",
    volumes: "name",
  };
  const byOf = (field, list) =>
    field === "ports"
      ? list.some((p) => U.isObj(p) && p.containerPort !== undefined)
        ? "containerPort"
        : "port"
      : BY[field];
  /** A strategic merge patch: lists of things with names are put together by the names. */
  function strategic(live, patch) {
    if (!U.isObj(patch)) return patch;
    const { $patch, ...rest } = patch;
    const out = $patch === "replace" || !U.isObj(live) ? {} : Object.assign({}, live);
    for (const [k, v] of Object.entries(rest)) {
      if (k[0] === "$") continue;
      if (v === null) delete out[k];
      else out[k] = Array.isArray(v) ? listOf(out[k], v, k) : strategic(out[k], v);
    }
    return out;
  }
  function listOf(live, patch, field) {
    const old = Array.isArray(live) ? live : [];
    if (field === "finalizers") return [...new Set(old.concat(patch))];
    const by = byOf(field, patch.concat(old));
    const plain = patch.filter((p) => !(U.isObj(p) && p.$patch));
    if (!by || patch.some((p) => U.isObj(p) && p.$patch === "replace"))
      return plain.map((p) => strategic(undefined, p));
    for (const p of patch)
      if (!U.isObj(p) || p[by] === undefined)
        throw new ApiError(
          `Error from server: map: ${P.goText(p)} does not contain declared merge key: ${by}`,
          "InternalError",
        );
    const gone = new Set(patch.filter((p) => p.$patch === "delete").map((p) => p[by]));
    const fresh = plain.filter((p) => !old.some((o) => o[by] === p[by]));
    return fresh
      .map((p) => strategic(undefined, p))
      .concat(
        old
          .filter((o) => !gone.has(o[by]))
          .map((o) => {
            const p = plain.find((q) => q[by] === o[by]);
            return p ? strategic(o, p) : o;
          }),
      );
  }
  /** A JSON merge patch: null takes a field away, a list replaces the list. */
  function mergePatch(live, patch) {
    if (!U.isObj(patch)) return patch;
    const out = U.isObj(live) ? Object.assign({}, live) : {};
    for (const [k, v] of Object.entries(patch))
      if (v === null) delete out[k];
      else out[k] = mergePatch(out[k], v);
    return out;
  }
  /** A JSON patch: a list of operations. */
  function jsonPatch(live, ops) {
    const bad = () => {
      throw new ApiError(
        "The request is invalid: the server rejected our request due to an error in our request",
        "Invalid",
        "the server rejected our request due to an error in our request",
      );
    };
    const o = U.clone(live);
    const steps = (path) =>
      typeof path === "string" && path[0] === "/"
        ? path
            .slice(1)
            .split("/")
            .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"))
        : bad();
    /** The thing that holds the end of a path, and the key in it. */
    const at = (path) => {
      const all = steps(path);
      const key = all.pop();
      const box = all.reduce(
        (v, k) => (v !== null && typeof v === "object" && Object.hasOwn(v, k) ? v[k] : bad()),
        /** @type {any} */ (o),
      );
      return box !== null && typeof box === "object" ? { box, key } : bad();
    };
    const take = (path) => {
      const { box, key } = at(path);
      if (!Object.hasOwn(box, key)) bad();
      const v = box[key];
      if (Array.isArray(box)) box.splice(Number(key), 1);
      else delete box[key];
      return v;
    };
    const look = (path) => {
      const { box, key } = at(path);
      return Object.hasOwn(box, key) ? box[key] : bad();
    };
    const put = (path, value) => {
      const { box, key } = at(path);
      if (!Array.isArray(box)) box[key] = value;
      else if (key === "-") box.push(value);
      else if (/^\d+$/.test(key) && Number(key) <= box.length) box.splice(Number(key), 0, value);
      else bad();
    };
    for (const { op, path, from, value } of ops)
      if (op === "add") put(path, value);
      else if (op === "remove") take(path);
      else if (op === "replace") {
        const { box, key } = at(path);
        if (Array.isArray(box) && !Object.hasOwn(box, key)) bad();
        box[key] = value;
      } else if (op === "move") put(path, take(from));
      else if (op === "copy") put(path, U.clone(look(from)));
      else if (op !== "test" || stable(look(path)) !== stable(value)) bad();
    return o;
  }
  /** What kubectl apply sends: the fields of the manifest that are not so yet, and null for what it no longer has. */
  function patchOf(last, next, live) {
    const out = {};
    for (const [k, v] of Object.entries(next)) {
      const was = live[k];
      if (U.isObj(v) && U.isObj(was)) {
        const inner = patchOf(U.isObj(last[k]) ? last[k] : {}, v, was);
        if (Object.keys(inner).length) out[k] = inner;
      } else if (Array.isArray(v) && Array.isArray(was) && byOf(k, v.concat(was)) && v.every(U.isObj)) {
        const by = byOf(k, v.concat(was));
        const before = Array.isArray(last[k]) ? last[k] : [];
        const of = (list, name) => list.find((o) => U.isObj(o) && o[by] === name);
        const parts = [];
        for (const o of v) {
          const old = of(was, o[by]);
          const inner = old ? patchOf(of(before, o[by]) || {}, o, old) : o;
          if (Object.keys(inner).length) parts.push(Object.assign({}, inner, { [by]: o[by] }));
        }
        for (const o of before) if (!of(v, o[by])) parts.push({ $patch: "delete", [by]: o[by] });
        if (!parts.length) continue;
        out[`$setElementOrder/${k}`] = v.map((o) => ({ [by]: o[by] }));
        out[k] = parts;
      } else if (stable(v) !== stable(was)) out[k] = v;
    }
    for (const k of Object.keys(last)) if (!(k in next)) out[k] = null;
    return out;
  }
  /** What the API server says about a value of the wrong type in a strategic merge patch. */
  function misfit(wrong) {
    const [, is, want] = /cannot unmarshal (\w+) into .* of type (.*)$/.exec(wrong) || [];
    if (!is) return wrong;
    const go = { array: "slice", bool: "bool", number: "int64", object: "map", string: "string" }[is] || is;
    if (/^\[\]/.test(want)) return `cannot restore slice from ${go}`;
    if (/^map/.test(want)) return `cannot restore map from ${go}`;
    if (/^(v\d|resource|intstr)/.test(want)) return `cannot restore struct from: ${go}`;
    return want === "string" ? `cannot convert ${go} to string` : `unrecognized type: ${want}`;
  }
  /** A patch that does not fit: `The request is invalid: patch: Invalid value: "map[spec:map[…]]": …` */
  const unfit = (patch, why) =>
    `patch: Invalid value: ${quoted(typeof patch === "string" ? patch : P.goText(patch))}: ${why}`;

  /* ================================================================ create */
  /** --save-config: what kubectl apply would have noted. ns: the namespace that a manifest goes to (null: the object is
   * one that kubectl has made itself, and stands there as it is). */
  const noted = (o, ns = null) => {
    const md = Object.assign({}, o.metadata);
    const all = Object.assign({ annotations: {} }, md, ns ? { namespace: md.namespace || ns } : {});
    const text = ns === null ? JSON.stringify(o) : P.compact(Object.assign({}, o, { metadata: all }));
    md.annotations = Object.assign({}, md.annotations, { [LAST]: text + "\n" });
    return Object.assign({}, o, { metadata: md });
  };
  /** Sends an object that kubectl has made itself. refused: how the words of the API server begin then. */
  function create(x, o, refused = "") {
    const K = KINDS[o.kind];
    const named = x.f.namespace && K.ns ? { namespace: x.ns } : {};
    let made = recorded(x, Object.assign({}, o, { metadata: Object.assign({}, o.metadata, named) }));
    if (x.f["save-config"]) made = noted(made);
    if (x.dry === "client") return { K, o: made };
    try {
      allow(x, "create", K, x.ns);
      const { status, ...body } = made;
      void status;
      const r = x.cl.send(body, x.ns, { create: true, quiet: true, dry: x.dry === "server", who: x.who });
      return { K, o: r.object };
    } catch (e) {
      if (!(e instanceof ApiError) || !refused) throw e;
      throw new PrintError(refused + e.why);
    }
  }
  COMMANDS.create = (x) => {
    noWords(x);
    if (x.f.raw !== undefined) throw refusal("NotFound", "the server could not find the requested resource");
    needFiles(x);
    x.dry = dryOf(x);
    const cl = x.connect(5, () => checked(x));
    /** @type {any[]} */
    const errors = [];
    const docs = chosen(x, documents(x, errors));
    each(docs, errors, ({ file, doc }) => {
      const K = cl.kindOf(doc, { file, validate: validated(x) });
      if (K.ns) sameSpace(x, doc);
      const own = recorded(x, doc);
      const sent = x.f["save-config"] ? noted(own, K.ns ? x.ns : "") : own;
      if (x.dry === "client") {
        const md = Object.assign({}, sent.metadata);
        if (K.ns && !md.namespace) md.namespace = x.ns;
        done(x, K, Object.assign({}, sent, { metadata: md }), "created");
        return;
      }
      if (cl.openshift && K.kind === "Namespace" && !(cl.users[x.user] || {}).admin) noProjects(x);
      allow(x, "create", K, (doc.metadata || {}).namespace || x.ns);
      const r = cl.send(sent, x.ns, {
        create: true,
        dry: x.dry === "server",
        file,
        who: x.who,
        validate: validated(x),
        warn: (text) => x.warn(text),
      });
      done(x, K, r.object, "created");
      hint(x, K);
    });
    if (!docs.length && !errors.length) no("no objects passed to create");
    return tell(x, errors);
  };
  const noProjects = (x) => {
    throw new ApiError(
      IG.t(
        `Error from server (Forbidden): namespaces is forbidden: User "{0}" cannot create resource "namespaces" (oc new-project を使ってください)`,
        { 0: x.user },
      ),
      "Forbidden",
    );
  };
  /** --validate: "strict", "warn" or "ignore". */
  function validated(x) {
    const v = x.f.validate;
    if (v === undefined || /^(strict|true)$/i.test(v)) return "strict";
    if (/^warn$/i.test(v)) return "warn";
    if (/^(ignore|false)$/i.test(v)) return "ignore";
    return no(`invalid - validate option ${quoted(v)}; must be one of: strict (or true), warn, ignore (or false)`);
  }
  /** The first manifest that is checked against the fields that the API server knows, or "". */
  const checked = (x) => (validated(x) === "ignore" ? "" : (documents(x, [])[0] || { file: "" }).file);
  /** The manifests whose labels fit -l. */
  function chosen(x, docs) {
    if (!x.f.selector) return docs;
    const sel = selectorOf(x.f.selector);
    return docs.filter(({ doc }) => selects(sel, ((doc || {}).metadata || {}).labels || {}));
  }
  /** A manifest with another namespace than -n. */
  function sameSpace(x, doc) {
    const { namespace } = doc.metadata || {};
    if (x.f.namespace && namespace && namespace !== x.f.namespace)
      no(
        `the namespace from the provided object "${namespace}" does not match the namespace "${x.f.namespace}". You must pass '--namespace=${namespace}' to perform this operation.`,
      );
  }
  /** kubectl create deployment, secret, role …: the commands that make one object. */
  for (const [what, c] of Object.entries(M.CREATE)) {
    if (c.needs && c.needs.length) Q.NEEDS[`create ${what}`] = c.needs;
    COMMANDS[`create ${what}`] = (x) => {
      const names = x.pos;
      if (names.length !== 1) usage(x, `exactly one NAME is required, got ${names.length}`);
      x.dry = dryOf(x);
      validated(x);
      Q.formatted(x);
      // what kubectl makes with --dry-run=client needs no cluster, unless it looks something up
      if (x.dry !== "client" || /^(cluster)?role$/.test(what) || x.f.from) x.connect(1);
      x.one = (word) => theOne(x, word).o;
      const o = c.make(x, names[0]);
      if (what === "namespace" && x.cl && x.cl.openshift && !(x.cl.users[x.user] || {}).admin) noProjects(x);
      const made = create(x, o, c.refused);
      done(x, made.K, made.o, "created", { own: x.dry === "client" });
      return 0;
    };
    COMMANDS[`create ${what}`].rest = !!c.rest;
  }
  COMMANDS["create token"] = (x) => {
    const { f, pos } = x;
    if (pos.length !== 1) usage(x, `exactly one NAME is required, got ${pos.length}`);
    const cl = x.connect();
    const failed = (why) => no(`failed to create token: ${why}`);
    const [name] = pos;
    const seconds = f.duration === undefined ? 3600 : Math.ceil(f.duration / 1000);
    if (f.duration !== undefined && f.duration < 0) no("--duration must be greater than or equal to 0");
    const { "bound-object-kind": kind, "bound-object-name": bound } = f;
    if (kind && !/^(Node|Pod|Secret)$/.test(kind)) no("supported --bound-object-kind values are Node, Pod, Secret");
    if (!kind !== !bound)
      no(
        kind
          ? "--bound-object-name is required if --bound-object-kind is provided"
          : "--bound-object-name can only be set if --bound-object-kind is provided",
      );
    try {
      allow(x, "create", KINDS.ServiceAccount, x.ns, name, "token");
    } catch (e) {
      failed(e.why);
    }
    const sa = cl.get("ServiceAccount", x.ns, name);
    if (!sa)
      failed(
        cl.get("Namespace", null, x.ns) ? `serviceaccounts "${name}" not found` : `namespaces "${x.ns}" not found`,
      );
    if (seconds && seconds < 600)
      failed(
        `TokenRequest.authentication.k8s.io "" is invalid: spec.expirationSeconds: Invalid value: ${seconds}: may not specify a duration less than 10 minutes`,
      );
    const life = seconds || 3600;
    const audiences = f.audience || ["https://kubernetes.default.svc.cluster.local"];
    const token = IG.accountToken(cl, x.ns, name, { at: x.now(), seconds: life, audiences });
    const { is, arg } = formatOf(x, CHANGED);
    if (!is) return x.say(token + "\n");
    const { uid } = sa.metadata;
    const iso = (t) => new Date(t).toISOString().replace(/\.\d+Z/, "Z");
    return x.say(
      written(
        {
          kind: "TokenRequest",
          apiVersion: "authentication.k8s.io/v1",
          metadata: { name, namespace: x.ns, uid, creationTimestamp: iso(x.now()) },
          spec: { audiences, expirationSeconds: life, boundObjectRef: null },
          status: { token, expirationTimestamp: iso(x.now() + life * 1000) },
        },
        { is, arg },
        true,
      ),
    );
  };

  /* ================================================================ apply */
  /** The kinds that --prune looks through. */
  const PRUNED =
    "ConfigMap Endpoints Namespace PersistentVolumeClaim PersistentVolume Pod ReplicationController Secret Service Job CronJob Ingress DaemonSet Deployment ReplicaSet StatefulSet".split(
      " ",
    );
  /** The words around an error when kubectl has sent a patch. */
  const patching = (K, ns, name, file, patch, why) =>
    `error when applying patch:\n${JSON.stringify(P.sorted(patch))}\nto:\nResource: "${K.group}/${K.version}, Resource=${K.plural}", GroupVersionKind: "${K.group}/${K.version}, Kind=${K.kind}"\nName: "${name}", Namespace: "${ns || ""}"\nfor: "${file}": error when patching "${file}": ${why}`;
  /** One manifest as kubectl apply sends it. Returns {K, object, verb}. */
  function applyOne(x, { file, doc: own }) {
    const { cl } = x;
    const doc = recorded(x, own);
    const validate = validated(x);
    const K = cl.kindOf(doc, { file, validate });
    const md = doc.metadata || {};
    if (K.ns) sameSpace(x, doc);
    if (!md.name && md.generateName) no(`from ${md.generateName}: cannot use generate name with apply`);
    const ns = K.ns ? md.namespace || x.ns : null;
    const { name } = md;
    if (name) allow(x, "get", K, ns, name);
    const prev = name ? cl.living(K.kind, ns, name) : null;
    const warn = (text) => x.warn(text);
    const opt = { dry: !!x.dry, file, merge: true, validate, warn, who: x.who };
    if (!prev) {
      if (cl.openshift && K.kind === "Namespace" && !(cl.users[x.user] || {}).admin) noProjects(x);
      if (name && x.dry !== "client") allow(x, "create", K, ns);
      return Object.assign({ K }, cl.send(doc, x.ns, opt));
    }
    const last = cl.lastSent(prev, cl.key(K.kind, ns, name)) || {};
    /** @type {any} */
    let patch = null;
    const sent = () => {
      if (patch) return patch;
      const next = U.clone(doc);
      const text = cl.sentText(doc, ns);
      patch = patchOf(last, next, cl.stripForCompare(prev));
      if (patch.metadata && !Object.keys(patch.metadata).length) delete patch.metadata;
      patch.metadata = Object.assign({}, patch.metadata, {
        annotations: Object.assign({}, (patch.metadata || {}).annotations, { [LAST]: text }),
      });
      delete patch.metadata.namespace;
      return patch;
    };
    // the types of the fields are looked at when the patch has arrived
    const { unknown, wrong } = fieldProblems(doc);
    if (wrong || (unknown.length && validate === "strict")) {
      const why = unfit(
        sent(),
        wrong ? misfit(wrong) : `strict decoding error: ${unknown.map((u) => `unknown field "${u}"`).join(", ")}`,
      );
      const e = new ApiError(`The request is invalid: ${why}`, "Invalid", why);
      e.many = `Error from server (Invalid): ${patching(K, ns, name, file, sent(), ` "" is invalid: ${why}`)}`;
      throw e;
    }
    try {
      if (x.dry !== "client") allow(x, "patch", K, ns, name);
      return Object.assign({ K }, cl.send(doc, x.ns, opt));
    } catch (e) {
      if (!(e instanceof ApiError) || !e.reason) throw e;
      const text = `Error from server (${e.reason}): ${patching(K, ns, name, file, sent(), e.why)}`;
      if (e.reason === "Invalid") {
        e.many = text;
        throw e;
      }
      throw new ApiError(text, e.reason, e.why);
    }
  }
  COMMANDS.apply = (x) => {
    const { f } = x;
    noWords(x);
    needFiles(x);
    x.dry = dryOf(x);
    validated(x);
    if (f["force-conflicts"] && !f["server-side"]) no("--force-conflicts only works with --server-side");
    if (f["server-side"] && x.dry === "client")
      no("--dry-run=client doesn't work with --server-side (did you mean --dry-run=server instead?)");
    if (f.prune && !f.all && !f.selector)
      no(
        "all resources selected for prune without explicitly passing --all. To prune all resources, pass the --all flag. If you did not mean to prune all resources, specify a label selector",
      );
    const cl = x.connect(5, () => checked(x));
    /** @type {any[]} */
    const errors = [];
    const docs = chosen(x, documents(x, errors));
    if (!docs.length && !errors.length) no("no objects passed to apply");
    const kept = new Set();
    const spaces = new Set([x.ns]);
    each(docs, errors, (d) => {
      const { K, object, verb } = applyOne(x, d);
      const { namespace, uid } = object.metadata;
      kept.add(uid);
      if (namespace) spaces.add(namespace);
      done(x, K, object, f["server-side"] ? "serverside-applied" : verb);
      if (verb === "created") hint(x, K);
    });
    if (f.prune && !errors.length) {
      if (!(f["prune-allowlist"] || []).length)
        x.log(
          "W",
          "prune.go:71",
          "Deprecated: kubectl apply will no longer prune non-namespaced resources by default when used with the --namespace flag in a future release. To preserve the current behaviour, list the resources you want to target explicitly in the --prune-allowlist flag.",
        );
      if (!(f["prune-allowlist"] || []).length)
        x.warn("v1 Endpoints is deprecated in v1.33+; use discovery.k8s.io/v1 EndpointSlice");
      const test = f.selector ? selectorOf(f.selector) : null;
      const only = (f["prune-allowlist"] || []).map((w) => w.split("/").pop());
      for (const kind of only.length ? only : PRUNED) {
        const K = KINDS[kind];
        if (!K) continue;
        for (const o of cl.every(kind, null)) {
          const { annotations, labels, name, namespace, uid } = o.metadata;
          if ((K.ns && !spaces.has(namespace)) || kept.has(uid) || !(annotations || {})[LAST]) continue;
          if (test && !selects(test, labels || {})) continue;
          if (!x.dry) cl.remove(kind, namespace || null, name);
          done(x, K, o, "pruned");
        }
      }
    }
    return tell(x, errors);
  };
  COMMANDS["apply view-last-applied"] = (x) => {
    const { is } = P.format(x.f.output, undefined);
    if (is && !/^(json|yaml)$/.test(is))
      usage(x, `Unexpected -o output mode: ${is}, the flag 'output' must be one of yaml|json`);
    x.connect();
    const found = objects(x, x.pos, { every: true });
    if (found.errors.length) return tell(x, found.errors);
    for (const { o } of found.items) {
      const text = (o.metadata.annotations || {})[LAST];
      if (!text) continue; // nothing is said about it
      const last = JSON.parse(text);
      x.say(is === "json" ? JSON.stringify(last, null, 2) + "\n" : P.yaml(last));
    }
    return 0;
  };
  COMMANDS["apply set-last-applied"] = (x) => {
    noWords(x);
    needFiles(x);
    x.dry = dryOf(x);
    const cl = x.connect();
    /** @type {any[]} */
    const errors = [];
    // it looks at all of them before it changes the first one
    const todo = documents(x, errors).map(({ file, doc }) => {
      const K = cl.kindOf(doc, { file });
      const ns = K.ns ? (doc.metadata || {}).namespace || x.ns : null;
      const { name } = doc.metadata || {};
      const o = cl.object(K.kind, ns, name);
      if (!o) throw notFound(x, K, ns, name);
      const old = (o.metadata.annotations || {})[LAST];
      if (!old && !x.f["create-annotation"])
        no(
          `no last-applied-configuration annotation found on resource: ${name}, to create the annotation, run the command with --create-annotation`,
        );
      const next = U.clone(o);
      next.metadata.annotations = Object.assign({}, next.metadata.annotations, { [LAST]: cl.sentText(doc, ns) });
      return { K, ns, name, next };
    });
    each(todo, errors, ({ K, ns, name, next }) => done(x, K, save(x, { K, ns, name }, next), "configured"));
    return tell(x, errors);
  };

  /* ================================================================ replace */
  COMMANDS.replace = (x) => {
    const { f } = x;
    needFiles(x);
    noWords(x);
    if (f.raw !== undefined) throw refusal("NotFound", "the server could not find the requested resource");
    x.dry = dryOf(x);
    cascadeOf(x);
    if (f["grace-period"] !== undefined && f["grace-period"] >= 0 && !f.force)
      no("--grace-period must have --force specified");
    if (f.timeout && !f.force) no("--timeout must have --force specified");
    const cl = x.connect();
    /** @type {any[]} */
    const errors = [];
    const docs = documents(x, errors);
    if (!docs.length && !errors.length) no("no objects passed to replace");
    if (f.force && !x.dry) {
      const items = docs.map(({ file, doc }) => {
        const K = cl.kindOf(doc, { file });
        const ns = K.ns ? (doc.metadata || {}).namespace || x.ns : null;
        return { K, ns, name: (doc.metadata || {}).name, o: cl.object(K.kind, ns, (doc.metadata || {}).name) };
      });
      const there = items.filter((i) => i.o);
      for (const i of there) {
        allow(x, "delete", i.K, i.ns, i.name);
        cl.remove(i.K.kind, i.ns, i.name, { seconds: f["grace-period"] >= 0 ? f["grace-period"] : undefined });
        x.say(gone(i, "deleted", "") + "\n");
      }
      untilGone(x, there, PATIENCE);
    }
    each(docs, errors, ({ file, doc }) => {
      const K = cl.kindOf(doc, { file, validate: validated(x) });
      if (K.ns) sameSpace(x, doc);
      const ns = K.ns ? (doc.metadata || {}).namespace || x.ns : null;
      const { name } = doc.metadata || {};
      const sent = f["save-config"] ? noted(doc, ns || "") : doc;
      if (x.dry === "client") {
        const md = Object.assign({}, sent.metadata, ns ? { namespace: ns } : {});
        done(x, K, Object.assign({}, sent, { metadata: md }), "replaced");
        return;
      }
      allow(x, f.force ? "create" : "update", K, ns, f.force ? undefined : name);
      const mode = f.force ? { create: true } : { replace: true };
      const r = cl.send(
        sent,
        x.ns,
        Object.assign(mode, {
          dry: x.dry === "server",
          file,
          who: x.who,
          validate: validated(x),
          warn: (text) => x.warn(text),
        }),
      );
      done(x, K, r.object, "replaced");
    });
    return tell(x, errors);
  };

  /* ================================================================ delete */
  const inspace = (i) => (i.ns ? ` from ${i.ns} namespace` : "");
  const gone = (i, word, dry) => `${i.K.display} "${i.name}" ${word}${inspace(i)}${dry}`;
  /** --cascade: "background", "foreground" or "orphan". */
  function cascadeOf(x) {
    const v = x.f.cascade;
    if (v === undefined) return "background";
    if (/^(background|foreground|orphan)$/.test(v)) return v;
    if (!/^(true|false)$/.test(v)) no(`invalid cascade value (${v}). Must be "background", "foreground", or "orphan"`);
    const is = v === "true" ? "background" : "orphan";
    x.err(`warning: --cascade=${v} is deprecated (boolean value) and can be replaced with --cascade=${is}.\n`);
    return is;
  }
  /** Lets time pass until objects are gone. Returns those that are still there at the end. */
  function untilGone(x, items, ms) {
    const { cl } = x;
    const uid = (i) => i.o && i.o.metadata.uid;
    const left = () =>
      items.filter((i) => {
        const now = cl.object(i.K.kind, i.ns, i.name);
        return now && now.metadata.uid === uid(i);
      });
    let still = [];
    x.until(ms, () => {
      still = left();
      return !still.length;
    });
    return still;
  }
  const late = (i) => new PrintError(`error: timed out waiting for the condition on ${i.K.plural}/${i.name}`);
  /** Errors that stand below each other are without the "error: " of a single one. */
  function plain(errors) {
    for (const e of errors) if (!e.many && e instanceof PrintError) e.many = e.message.replace(/^error: /, "");
    return errors;
  }
  const PROTECTED = /^(default|kube-system|kube-public)$/;
  COMMANDS.delete = (x) => {
    const { f, pos } = x;
    x.dry = dryOf(x);
    if (f.raw !== undefined)
      throw refusal("MethodNotAllowed", "the server does not allow this method on the requested resource");
    if (f.output !== undefined && f.output !== "name")
      no(`unexpected -o output mode: ${f.output}. We only support '-o name'`);
    let grace = f["grace-period"] === undefined ? -1 : f["grace-period"];
    if (f.now) {
      if (grace !== -1) no("--now and --grace-period cannot be specified together");
      grace = 1;
    }
    if (f.force && grace > 0) no("--force and --grace-period greater than 0 cannot be specified together");
    const cascade = cascadeOf(x);
    if (!f.force && grace === 0) grace = 1;
    if (f.force && grace < 0) grace = 0;
    const cl = x.connect();
    const files = (f.filename || []).length || f.kustomize !== undefined;
    const found = objects(x, pos, { raw: true });
    const { items } = found;
    let { errors } = found;
    const missing = (e) => e.reason === "NotFound";
    if (f["ignore-not-found"] || (f.all && f["ignore-not-found"] === undefined))
      errors = errors.filter((e) => !missing(e));
    if (f.force && grace === 0 && (items.length || files))
      x.warn(
        "Immediate deletion does not wait for confirmation that the running resource has been terminated. The resource may continue to run on the cluster indefinitely.",
      );
    if (!items.length && !errors.length) {
      if (found.listed || (!files && !found.errors.length)) x.err("No resources found\n");
      return 0;
    }
    const seen = new Set(items.filter((i) => i.o).map((i) => i.o.metadata.uid));
    const run = (y) => {
      const waits = [];
      const word = f.force ? "force deleted" : "deleted";
      const dry = x.dry ? (x.dry === "server" ? " (server dry run)" : " (dry run)") : "";
      const from = (i, reason, why) => refusal(reason, why, i.file, "deleting");
      each(items, errors, (i) => {
        const { K, ns, name } = i;
        const say = () => y.say((f.output === "name" ? `${K.display}/${name}` : gone(i, word, dry)) + "\n");
        if (!cl.may(x.who, { verb: "delete", group: K.group, resource: K.plural, name, ns }))
          allow(x, "delete", K, ns, name);
        const live = cl.object(K.kind, ns, name);
        if (!live && !(i.o && seen.has(i.o.metadata.uid))) {
          if (f["ignore-not-found"]) return;
          throw from(i, "NotFound", notFound(x, K, ns, name).why);
        }
        if (K.kind === "Namespace" && PROTECTED.test(name))
          throw from(i, "Forbidden", `namespaces "${name}" is forbidden: this namespace may not be deleted`);
        if (K.kind === "Node" && !x.dry) {
          y.say(IG.t("ℹ ノードの削除はこのシミュレータでは無効化されています。") + "\n");
          return;
        }
        if (!x.dry && live) {
          i.o = live;
          const pods = cascade === "foreground" && /^(Deployment|ReplicaSet|StatefulSet|DaemonSet|Job)$/.test(K.kind);
          const mine = pods ? cl.podsOf(live) : [];
          cl.remove(K.kind, ns, name, { seconds: grace >= 0 ? grace : undefined, orphan: cascade === "orphan" });
          report(x, `${K.display}/${name} deleted`, "WARN");
          waits.push(i, ...mine.map((p) => ({ K: KINDS.Pod, ns, name: p.name, o: cl.podObject(p) })));
        }
        say();
      });
      if (f.wait !== false && !x.dry && !(f.force && grace === 0) && waits.length) {
        const limit = f.timeout > 0 ? f.timeout : PATIENCE;
        const still = untilGone(x, waits, limit);
        if (still.length)
          if (f.timeout > 0) errors.push(...still.map(late));
          else y.err(GIVEN_UP());
      }
      return tell(y, plain(errors));
    };
    if (!f.interactive || x.dry) return run(x);
    const list = `You are about to delete the following ${items.length} resource(s):\n${items.map((i) => `${i.K.display}/${i.name}`).join("\n")}`;
    // the question of docker's "prune" commands, with the words of kubectl
    const y = Object.assign(Object.create(x), { f: {} });
    return IG.dockerCli.confirm(
      y,
      list,
      () => run(y),
      "Do you want to continue? (y/N): ",
      () => y.say("deletion is cancelled\n"),
    );
  };

  /* ================================================================ patch */
  COMMANDS.patch = (x) => {
    const { f, pos } = x;
    const type = f.type === undefined ? "strategic" : f.type.toLowerCase();
    if (f.patch && f["patch-file"]) no("cannot specify --patch and --patch-file together");
    if (!f.patch && !f["patch-file"]) no("must specify --patch or --patch-file containing the contents of the patch");
    if (!/^(json|merge|strategic)$/.test(type))
      no(`--type must be one of [json merge strategic], not ${quoted(f.type)}`);
    const text =
      f.patch ||
      x.file(f["patch-file"], f["patch-file"], (why) =>
        no(`unable to read patch file: open ${f["patch-file"]}: ${why}`),
      );
    x.dry = dryOf(x);
    x.connect();
    const found = objects(x, pos, {});
    const errors = found.errors.slice();
    each(found.items, errors, (i) => {
      const { K, name, o } = i;
      let patch;
      try {
        patch = /^\s*[{["]/.test(text) ? JSON.parse(text) : IG.yaml.parse(text, { v1: true });
      } catch (e) {
        throw refusal("BadRequest", "invalid JSON patch");
      }
      const is = Array.isArray(patch) ? "array" : patch === null ? "null" : U.isObj(patch) ? "object" : typeof patch;
      if (type === "json" ? is !== "array" : is !== "object")
        throw refusal(
          "BadRequest",
          type === "json"
            ? `error decoding patch: json: cannot unmarshal ${is} into Go value of type []handlers.jsonPatchOp`
            : `json: cannot unmarshal ${is} into Go value of type map[string]interface {}`,
        );
      const scale = f.subresource === "scale";
      const from = scale ? Q.scaleOf(i) : o;
      let next =
        type === "json" ? jsonPatch(from, patch) : type === "merge" ? mergePatch(from, patch) : strategic(from, patch);
      if (scale) next = Object.assign({}, o, { spec: Object.assign({}, o.spec, { replicas: next.spec.replicas }) });
      Object.assign(next, { apiVersion: o.apiVersion, kind: o.kind });
      if ((next.metadata || {}).name !== name)
        throw refusal(
          "BadRequest",
          `the name of the object (${(next.metadata || {}).name}) does not match the name on the URL (${name})`,
        );
      const { wrong } = fieldProblems(next);
      if (wrong) {
        const why = type === "strategic" ? unfit(patch, misfit(wrong)) : unfit(JSON.stringify(next), wrong);
        throw new ApiError(`The request is invalid: ${why}`, "Invalid", why);
      }
      const { dry } = x;
      const after = dry === "client" ? next : save(x, i, next, { sub: scale ? "scale" : "", warn: true });
      const changed = dry === "client" ? stable(next) !== stable(o) : x.changed;
      if (scale) {
        x.format = x.format || formatOf(x, CHANGED);
        const s = { display: "scale.autoscaling" };
        done(x, s, x.format.is ? Q.scaleOf({ K, o: after }) : after, "patched", { dry: "" });
      } else done(x, K, after, changed ? "patched" : "patched (no change)", { dry: "" });
    });
    return tell(x, errors);
  };

  /* ================================================================ label, annotate */
  /** The words of a command up to the first change, and the changes ("a=b", "a-"). */
  function apart(words, what, shown) {
    const pair = (w) => w.includes("=") || w.endsWith("-") || (what === "taint" && w.includes(":"));
    const at = words.findIndex(pair);
    if (at < 0) return { names: words, pairs: [] };
    const pairs = words.slice(at);
    const wrong = pairs.find((w) => !pair(w));
    if (wrong !== undefined) no(`all resources must be specified before ${what} changes: ${shown || wrong}`);
    return { names: words.slice(0, at), pairs };
  }
  const marks = (what) => (x) => {
    const { f, pos } = x;
    const isLabel = what === "label";
    const field = isLabel ? "labels" : "annotations";
    const files = (f.filename || []).length || f.kustomize !== undefined;
    const { names, pairs } = apart(pos, what);
    if (!names.length && !files)
      no("one or more resources must be specified as <resource> <name> or <resource>/<name>");
    if (!pairs.length && !f.list) no(`at least one ${what} update is required`);
    /** @type {Record<string, string>} */
    const add = {};
    const take = [];
    for (const p of pairs) {
      const at = p.indexOf("=");
      if (at > 0) add[p.slice(0, at)] = p.slice(at + 1);
      else if (at === 0) no(isLabel ? `invalid label spec: ${p}` : `invalid annotation format: ${p}`);
      else take.push(p.slice(0, -1));
      if (at > 0 && isLabel && !VALUE.test(p.slice(at + 1))) no(`invalid label value: ${quoted(p)}: ${VALUE_WHY}`);
    }
    const both = take.filter((k) => k in add);
    if (both.length)
      no(
        isLabel
          ? "can not both modify and remove a label in the same command"
          : `can not both modify and remove the following annotation(s) in the same command: ${both.join(", ")}`,
      );
    if (f.local && !files)
      no(
        `can only use local files by -f ${isLabel ? "pod" : "rsrc"}.yaml or --filename=${isLabel ? "pod" : "rsrc"}.json when --local=true is set`,
      );
    x.dry = f.local ? "client" : dryOf(x);
    if (!f.local) x.connect();
    const found = f.local ? here(x) : objects(x, names, {});
    const errors = found.errors.slice();
    each(found.items, errors, (i) => {
      const { K, o, name } = i;
      const was = (o.metadata || {})[field] || {};
      if (f.list) {
        if (found.items.length > 1)
          x.say(`Listing ${field} for ${K.kind}.${K.api.replace(/^(.*)\/(.*)$/, "$1/$2")}/${name}:\n`);
        for (const k of Object.keys(was).sort()) x.say(`${found.items.length > 1 ? " " : ""}${k}=${was[k]}\n`);
        return;
      }
      if (!f.overwrite) {
        const set = Object.keys(add).filter((k) => k in was && was[k] !== add[k]);
        if (isLabel && set.length) no(`'${set[0]}' already has a value (${was[set[0]]}), and --overwrite is false`);
        if (!isLabel && set.length)
          no(
            `--overwrite is false but found the following declared annotation(s): ${set.map((k) => `'${k}' already has a value (${was[k]})`).join("; ")}`,
          );
      }
      const version = f["resource-version"];
      if (version && version !== o.metadata.resourceVersion && x.dry !== "client")
        throw refusal(
          "Conflict",
          `Operation cannot be fulfilled on ${K.full} "${name}": the object has been modified; please apply your changes to the latest version and try again`,
        );
      const now = Object.assign({}, was, add);
      for (const k of take) {
        if (isLabel && !(k in now)) x.say(`label ${quoted(k)} not found.\n`);
        delete now[k];
      }
      const next = U.clone(o);
      next.metadata[field] = byKey(now);
      if (!Object.keys(now).length) delete next.metadata[field];
      const same = stable(now) === stable(was);
      const word = !isLabel
        ? "annotated"
        : same
          ? "not labeled"
          : Object.keys(now).length < Object.keys(was).length ||
              (take.length && !Object.keys(add).some((k) => was[k] !== add[k]))
            ? "unlabeled"
            : "labeled";
      done(x, K, same ? o : save(x, i, next), word);
    });
    if (!found.items.length && !errors.length && f.all) x.err(`No resources found in ${x.ns} namespace.\n`);
    return tell(x, plain(errors));
  };
  COMMANDS.label = marks("label");
  COMMANDS.annotate = marks("annotation");
  /** --local: the manifests as they are, without a cluster. typed: only kinds that kubectl knows. */
  function here(x, typed = false) {
    /** @type {any[]} */
    const errors = [];
    /** @type {any[]} */
    const items = [];
    each(documents(x, errors), errors, ({ file, doc }) => {
      const { apiVersion = "", kind } = doc;
      const known = KINDS[kind] && KINDS[kind].api === apiVersion && KINDS[kind];
      if (!known && typed)
        no(
          `unable to decode ${quoted(file)}: no kind ${quoted(kind)} is registered for version ${quoted(apiVersion)} in scheme "pkg/scheme/scheme.go:28"`,
        );
      const [group] = apiVersion.includes("/") ? apiVersion.split("/") : [""];
      const full = kind.toLowerCase() + (group ? `.${group}` : "");
      const K = known || { kind, api: apiVersion, group, full, display: full, ns: true };
      const own = Object.assign({}, doc, { metadata: Object.assign({}, doc.metadata) });
      const o = typed ? IG.kinds.typed(own) : own;
      items.push({ K, ns: o.metadata.namespace || null, name: o.metadata.name, o, file, doc });
    });
    return { errors, items };
  }

  /* ================================================================ taint */
  const EFFECT = /^(NoSchedule|PreferNoSchedule|NoExecute)$/;
  COMMANDS.taint = (x) => {
    const { f, pos } = x;
    const { names, pairs } = apart(pos, "taint");
    if (!names.length) no("one or more resources must be specified as <resource> <name>");
    const type = names[0].split("/")[0].toLowerCase();
    if (!pairs.length) no("at least one taint update is required");
    if (!/^(no|nodes?)$/.test(type)) no(`invalid resource type ${type}, only node types are supported`);
    const wrong = (spec, why = "") => usage(x, `invalid taint spec: ${spec}${why ? ", " + why : ""}`);
    const read = (spec) => {
      const [left, effect, more] = spec.split(":");
      if (more !== undefined) wrong(spec);
      if (effect !== undefined && !EFFECT.test(effect))
        usage(x, `invalid taint effect: ${effect}, unsupported taint effect`);
      const [key, value, over] = effect === undefined ? [left] : left.split("=");
      if (over !== undefined) wrong(spec);
      if (value !== undefined && !VALUE.test(value)) wrong(spec, VALUE_WHY);
      const why = keyProblem(key);
      if (why) wrong(spec, why);
      return Object.assign({ effect: effect || "", key }, value ? { value } : {});
    };
    const add = [];
    const take = [];
    for (const p of pairs) {
      if (p.endsWith("-")) {
        take.push(read(p.slice(0, -1)));
        continue;
      }
      const t = read(p);
      if (!t.effect) wrong(p);
      if (add.some((o) => o.key === t.key && o.effect === t.effect))
        usage(x, `duplicated taints with the same key and effect: {${t.key} ${t.value || ""} ${t.effect} <nil>}`);
      add.push(t);
    }
    x.dry = dryOf(x);
    x.connect();
    const found = objects(x, names, {});
    const errors = found.errors.slice();
    each(found.items, errors, (i) => {
      const { o, name } = i;
      const was = (o.spec || {}).taints || [];
      const same = (a, b) => a.key === b.key && (!b.effect || a.effect === b.effect);
      const known = add.filter((t) => was.some((w) => same(w, t))).map((t) => t.key);
      if (known.length && !f.overwrite)
        no(`node ${name} already has ${known.join(",")} taint(s) with same effect(s) and --overwrite is false`);
      let list = add.concat(was.filter((w) => !add.some((t) => same(w, t))));
      const added = list.length !== was.length;
      const lost = [];
      let deleted = false;
      for (const t of take) {
        const less = list.filter((w) => !same(w, t));
        if (less.length === list.length)
          lost.push(`taint ${quoted(t.effect ? `${t.key}:${t.effect}` : t.key)} not found`);
        else deleted = true;
        list = less;
      }
      if (lost.length) no(lost.length > 1 ? `[${lost.join(", ")}]` : lost[0]);
      const next = U.clone(o);
      next.spec = Object.assign({}, next.spec, { taints: list });
      if (!list.length) delete next.spec.taints;
      const after = save(x, i, next);
      done(x, i.K, after, (added && deleted) || f.overwrite ? "modified" : added ? "tainted" : "untainted", {
        dry: "",
      });
    });
    return tell(x, plain(errors));
  };

  /* ================================================================ set */
  /** The spec of the pods that an object makes; it can be changed in place. */
  const podSpec = (o) =>
    o.kind === "Pod"
      ? o.spec
      : o.kind === "CronJob"
        ? o.spec.jobTemplate.spec.template.spec
        : ((o.spec || {}).template || {}).spec;
  /** A command of `kubectl set` that changes the pods of objects. change(spec, item, next) works on a copy, and
   * returns false when it has printed something else. */
  function onPods(x, names, what, change, failed, lost = []) {
    const { f } = x;
    x.dry = f.local ? "client" : dryOf(x);
    if (f.local && names.length) no("cannot set local files with --local and resources");
    if (!f.local) x.connect();
    const found = f.local ? here(x, true) : objects(x, names, {});
    const errors = found.errors.slice();
    for (const e of errors) e.first = true;
    const odd = [];
    each(found.items, errors, (i) => {
      const next = U.clone(i.o);
      const spec = podSpec(next);
      if (!spec) {
        const e = new PrintError(
          `error: ${i.K.plural}/${i.name} the object is not a pod or does not have a pod template: *${i.K.version}.${i.K.kind}`,
        );
        e.many = e.message + "\n";
        odd.push(e);
        return;
      }
      if (change(spec, i, next) === false) return;
      if (stable(next) === stable(i.o)) return;
      try {
        done(x, i.K, save(x, i, next), what);
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        const forbidden = e.reason === "Forbidden" && /cannot patch/.test(e.why);
        throw forbidden ? e : new PrintError(`error: ${failed} ${e.why}`);
      }
    });
    return tell(x, errors.concat(lost, odd));
  }
  const boxesOf = (spec) => (spec.initContainers || []).concat(spec.containers || []);
  COMMANDS["set image"] = (x) => {
    const at = x.pos.findIndex((w) => w.includes("="));
    const names = at < 0 ? x.pos : x.pos.slice(0, at);
    const pairs = at < 0 ? [] : x.pos.slice(at);
    const files = (x.f.filename || []).length || x.f.kustomize !== undefined;
    if (!names.length && !files) no(EXAMPLES());
    const wrong = pairs.find((p) => !/^[^=]+=/.test(p));
    if (wrong) no(`all resources must be specified before image changes: ${wrong}`);
    // "deploy/web nginx": the last word has no "="
    if (!pairs.length && !(names.some((n) => n.includes("/")) && names.some((n) => !n.includes("/"))))
      no("at least one image update is required");
    const images = pairs.map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]);
    /** @type {any[]} */
    const lost = [];
    return onPods(
      x,
      names,
      "image updated",
      (spec) => {
        for (const [name, image] of images) {
          const mine = boxesOf(spec).filter((c) => name === "*" || c.name === name);
          for (const c of mine) c.image = image;
          if (!mine.length) lost.push(new PrintError(`error: unable to find container named ${quoted(name)}`));
        }
      },
      "failed to patch image update to pod template:",
      lost,
    );
  };
  const EXAMPLES = () =>
    "You must provide one or more resources by argument or filename.\nExample resource specifications include:\n   '-f rsrc.yaml'\n   '--filename=rsrc.json'\n   '<resource> <name>'\n   '<resource>'";
  const ENV_RULE =
    "a valid environment variable name must consist of alphabetic characters, digits, '_', '-', or '.', and must not start with a digit (e.g. 'my.env-name',  or 'MY_ENV.NAME',  or 'MyEnvName1', regex used for validation is '[-._a-zA-Z][-._a-zA-Z0-9]*')";
  /** What --list shows of a variable that comes from somewhere. */
  function envLine(x, e, ns, resolve) {
    const v = e.valueFrom;
    if (!v) return `${e.name}=${e.value === undefined ? "" : e.value}`;
    const ref = v.configMapKeyRef || v.secretKeyRef;
    if (ref) {
      const kind = v.configMapKeyRef ? "ConfigMap" : "Secret";
      const o = resolve && x.cl.get(kind, ns, ref.name);
      const value = o && (o.data || {})[ref.key];
      if (value !== undefined && value !== null && o) return `${e.name}=${kind === "Secret" ? U.unb64(value) : value}`;
      return `# ${e.name} from ${kind.toLowerCase()} ${ref.name}, key ${ref.key}`;
    }
    if (v.fieldRef) return `# ${e.name} from field path ${v.fieldRef.fieldPath}`;
    return `# ${e.name} from resource field ${(v.resourceFieldRef || {}).resource}`;
  }
  COMMANDS["set env"] = (x) => {
    const { f, pos, ctx } = x;
    const words = pos.filter((p) => p !== "-");
    const { names, pairs } = apart(words, "environment", words.join(" "));
    const files = (f.filename || []).length || f.kustomize !== undefined;
    if (!names.length && !files)
      no("one or more resources must be specified as <resource> <name> or <resource>/<name>");
    const all = pairs.concat(f.env || []);
    if (pos.includes("-"))
      all.push(
        ...(ctx.stdin || "")
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => l && l[0] !== "#")
          .map((l) => (l.includes("=") ? l : `${l}=${ctx.env[l] || ""}`)),
      );
    /** @type {any[]} */
    const add = [];
    const take = [];
    for (const p of all) {
      const at = p.indexOf("=");
      const name = at < 0 ? p.replace(/-$/, "") : p.slice(0, at);
      if (at < 0 && !p.endsWith("-")) no(`unknown environment variable: ${p}`);
      if (!/^[-._a-zA-Z][-._a-zA-Z0-9]*$/.test(name)) no(`${quoted(name)} is not a valid key name: ${ENV_RULE}`);
      if (at < 0) take.push(name);
      else if (!pos.includes("-") || !pairs.includes(p)) {
        const old = add.find((e) => e.name === name);
        if (old) old.value = p.slice(at + 1);
        else add.push({ name, value: p.slice(at + 1) });
      }
    }
    if (take.some((n) => add.some((e) => e.name === n)))
      no("can not both modify and remove the same environment variable in the same command");
    if (f.from) {
      if (!x.cl) x.connect();
      const { K, o, name } = theOne(x, f.from);
      if (!/^(ConfigMap|Secret)$/.test(K.kind)) no(`unsupported resource specified in --from: ${K.plural}`);
      for (const key of Object.keys(Object.assign({}, o.data, o.binaryData)).sort()) {
        if (f.keys && !f.keys.includes(key)) continue;
        const plainKey = key.replace(/[^A-Za-z0-9_]/g, "_").toUpperCase();
        if (plainKey !== key) x.warn(`key ${key} transferred to ${plainKey}`);
        const ref = { name, key };
        add.push({
          name: (f.prefix || "") + plainKey,
          valueFrom: K.kind === "Secret" ? { secretKeyRef: ref } : { configMapKeyRef: ref },
        });
      }
    }
    const some = (f.containers || "*").replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
    const want = some === ".*" ? null : new RegExp(`^${some}$`);
    return onPods(
      x,
      names,
      "env updated",
      (spec, { K, name, ns }) => {
        const boxes = (spec.initContainers || [])
          .concat(spec.containers || [])
          .filter((c) => !want || want.test(c.name));
        if (!boxes.length) {
          x.warn(`${K.kind}/${name} does not have any containers matching ${quoted(f.containers)}`);
          return false;
        }
        for (const c of boxes) {
          let env = (c.env || []).slice();
          if (f.overwrite === false) {
            const set = add.find((e) => env.some((o) => o.name === e.name && o.value !== e.value));
            if (set)
              no(
                `${K.plural}/${name} '${set.name}' already has a value (${env.find((o) => o.name === set.name).value}), and --overwrite is false`,
              );
          }
          env = env.filter((e) => !take.includes(e.name));
          for (const e of add) {
            const i = env.findIndex((o) => o.name === e.name);
            const next = e.value === "" ? { name: e.name } : e;
            if (i < 0) env.push(next);
            else env[i] = next;
          }
          if (env.length) c.env = env;
          else delete c.env;
        }
        if (!f.list) return true;
        for (const c of boxes) {
          x.say(`# ${K.kind} ${name}, container ${c.name}\n`);
          for (const e of c.env || []) x.say(envLine(x, e, ns, f.resolve) + "\n");
        }
        return false;
      },
      "failed to patch env update to pod template:",
    );
  };
  COMMANDS["set resources"] = (x) => {
    const { f, pos } = x;
    const list = (text, what) => {
      const out = {};
      for (const part of text ? text.split(",") : []) {
        const [k, v, more] = part.split("=");
        if (v === undefined || more !== undefined) no(`invalid argument syntax ${part}, expected <resource>=<value>`);
        if (!AMOUNT.test(v))
          no("quantities must match the regular expression '^([+-]?[0-9.]+)([eEinumkKMGTP]*[-+]?[0-9]*)$'");
        out[k] = amountOf(v);
      }
      return out;
    };
    if (!f.limits && !f.requests)
      no("you must specify an update to requests or limits (in the form of --requests/--limits)");
    const limits = list(f.limits);
    const requests = list(f.requests);
    const only = f.containers && f.containers !== "*" ? f.containers : "";
    return onPods(
      x,
      pos,
      "resource requirements updated",
      (spec) => {
        const boxes = (spec.containers || []).filter((c) => !only || c.name === only);
        if (!boxes.length) no(`unable to find container named ${only}`);
        for (const c of boxes) {
          const r = Object.assign({}, c.resources);
          if (f.limits) r.limits = Object.assign({}, r.limits, limits);
          if (f.requests) r.requests = Object.assign({}, r.requests, requests);
          c.resources = r;
        }
      },
      "failed to patch resources update to pod template",
    );
  };
  /** A command that sets one thing of objects and always says so. */
  function setting(x, names, what, change) {
    x.dry = x.f.local ? "client" : dryOf(x);
    if (!x.f.local) x.connect();
    const found = x.f.local ? here(x, true) : objects(x, names, {});
    const errors = found.errors.slice();
    each(found.items, errors, (i) => {
      const next = U.clone(i.o);
      if (change(next, i) === false) return;
      done(x, i.K, stable(next) === stable(i.o) ? i.o : save(x, i, next), what);
    });
    return tell(x, plain(errors));
  }
  COMMANDS["set serviceaccount"] = (x) => {
    const names = x.pos.slice(0, -1);
    const account = x.pos[x.pos.length - 1];
    if (!account) no("serviceaccount is required");
    return setting(x, names, "serviceaccount updated", (next, { K, name }) => {
      const spec = podSpec(next);
      if (!spec)
        no(`${K.plural}/${name} the object is not a pod or does not have a pod template: *${K.version}.${K.kind}`);
      if (spec.serviceAccountName === account) return;
      Object.assign(spec, { serviceAccountName: account });
      if (x.dry !== "client") spec.serviceAccount = account;
    });
  };
  COMMANDS["set selector"] = (x) => {
    const last = x.pos[x.pos.length - 1] || "";
    const names = x.pos.slice(0, -1);
    if (!last) no("one or more resources must be specified as <resource> <name> or <resource>/<name>");
    const sel = M.selectorArg(last);
    return setting(x, names, "selector updated", (next, { K }) => {
      if (K.kind !== "Service") no("setting a selector is only supported for Services");
      if ((sel.matchExpressions || []).length) no("the selector supports only equality");
      next.spec.selector = byKey(sel.matchLabels || {});
    });
  };
  COMMANDS["set subject"] = (x) => {
    const { f, pos } = x;
    if (!f.user && !f.group && !f.serviceaccount)
      no("you must specify at least one value of user, group or serviceaccount");
    const RBAC = "rbac.authorization.k8s.io";
    const add = (f.user || [])
      .map((name) => ({ apiGroup: RBAC, kind: "User", name }))
      .concat((f.group || []).map((name) => ({ apiGroup: RBAC, kind: "Group", name })))
      .concat(
        (f.serviceaccount || []).map((sa) => {
          const [namespace, name, more] = sa.split(":");
          if (!namespace || !name || more !== undefined) no("serviceaccount must be <namespace>:<name>");
          return { kind: "ServiceAccount", name, namespace };
        }),
      );
    return setting(x, pos, "subjects updated", (next, { K }) => {
      if (!/^(Cluster)?RoleBinding$/.test(K.kind))
        no("setting subjects is only supported for RoleBinding/ClusterRoleBinding");
      const list = next.subjects || [];
      const fresh = add.filter((s) => !list.some((o) => stable(o) === stable(s)));
      next.subjects = list.concat(fresh);
      return fresh.length > 0;
    });
  };

  /* ================================================================ scale, autoscale, expose */
  const SCALED = /^(Deployment|ReplicaSet|StatefulSet|ReplicationController)$/;
  COMMANDS.scale = (x) => {
    const { f, pos } = x;
    const { replicas, "current-replicas": now = -1, "resource-version": version } = f;
    if (replicas < 0) no("The --replicas=COUNT flag is required, and COUNT must be greater than or equal to 0");
    x.dry = dryOf(x);
    x.connect();
    const found = objects(x, pos, {});
    const errors = found.errors.slice();
    each(found.items, errors, (i) => {
      const { K, name, o, ns } = i;
      if (!SCALED.test(K.kind)) throw refusal("NotFound", "the server could not find the requested resource");
      const was = o.spec.replicas === undefined ? 1 : o.spec.replicas;
      if (now >= 0 && now !== was) no(`Expected replicas to be ${now}, was ${was}`);
      if (version && version !== o.metadata.resourceVersion)
        no(`Expected resource version to be ${version}, was ${o.metadata.resourceVersion}`);
      if (x.dry !== "client") allow(x, "patch", K, ns, name, "scale");
      const next = U.clone(o);
      next.spec.replicas = replicas;
      const after = x.dry === "client" ? next : save(x, i, next, { sub: "scale" });
      done(x, K, after, "scaled");
      if (f.timeout > 0 && !x.dry)
        x.until(f.timeout, () => {
          const y = x.cl.object(K.kind, ns, name);
          return !y || ((y.status || {}).replicas || 0) === replicas;
        });
    });
    if (!found.items.length && !errors.length) no("no objects passed to scale");
    return tell(x, plain(errors));
  };
  COMMANDS.autoscale = (x) => {
    const { f, pos } = x;
    x.dry = dryOf(x);
    const cl = x.connect();
    if (f.max < 1) no(`--max=MAXPODS is required and must be at least 1, max: ${f.max}`);
    if (f.min !== undefined && f.max < f.min)
      no(`--max=MAXPODS must be larger or equal to --min=MINPODS, max: ${f.max}, min: ${f.min}`);
    const found = objects(x, pos, {});
    const errors = found.errors.slice();
    each(found.items, errors, ({ o }) => {
      const hpa = M.autoscaler(x, o);
      const old = cl.get("HorizontalPodAutoscaler", x.ns, hpa.metadata.name);
      if (old && !hpa.spec.metrics && x.dry !== "client")
        no(
          "failed to create autoscaling/v2 HPA and the configuration is incompatible with autoscaling/v1: empty input",
        );
      const made = create(x, hpa);
      done(x, made.K, made.o, "autoscaled", { own: x.dry === "client" });
    });
    return tell(x, plain(errors));
  };
  /** --overrides, as a strategic merge patch, a merge patch or a list of operations. */
  function overridden(x, o) {
    const text = x.f.overrides;
    if (!text) return o;
    let more;
    try {
      more = JSON.parse(text);
    } catch (e) {
      no("Invalid JSON Patch");
    }
    const type = x.f["override-type"] || "merge";
    if (!/^(json|merge|strategic)$/.test(type))
      no(`--override-type must be one of [json merge strategic], not ${quoted(type)}`);
    const made = type === "json" ? jsonPatch(o, [].concat(more)) : (type === "merge" ? mergePatch : strategic)(o, more);
    return IG.kinds.typed(made);
  }
  COMMANDS.expose = (x) => {
    const { pos } = x;
    x.dry = dryOf(x);
    x.connect();
    const y = Object.assign(Object.create(x), { f: Object.assign({}, x.f, { selector: undefined }) });
    const found = objects(y, pos, {});
    const errors = found.errors.slice();
    each(found.items, errors, ({ o }) => {
      const made = create(x, overridden(x, M.exposed(x, o)));
      done(x, made.K, made.o, "exposed", { own: x.dry === "client" });
    });
    return tell(x, plain(errors));
  };

  /* ================================================================ rollout */
  const ROLLED = /^(Deployment|StatefulSet|DaemonSet)$/;
  /** The objects of a command of `kubectl rollout`. */
  function rolled(x) {
    const files = (x.f.filename || []).length || x.f.kustomize !== undefined;
    if (!x.pos.length && !files) no("required resource not specified");
    x.connect();
    return objects(x, x.pos, { every: true });
  }
  /** Where a new version is: {text, done}, in the words of kubectl. */
  function stateOf(o) {
    const { name } = o.metadata;
    const s = o.status || {};
    const n = (k) => s[k] || 0;
    if (o.kind === "Deployment") {
      const want = o.spec.replicas === undefined ? 1 : o.spec.replicas;
      const waits = (text) => ({ text: `Waiting for deployment "${name}" rollout to finish: ${text}...` });
      const bad = (s.conditions || []).find((c) => c.type === "Progressing");
      if (bad && bad.reason === "ProgressDeadlineExceeded")
        return { error: `deployment "${name}" exceeded its progress deadline` };
      if (n("updatedReplicas") < want)
        return waits(`${n("updatedReplicas")} out of ${want} new replicas have been updated`);
      if (n("replicas") > n("updatedReplicas"))
        return waits(`${n("replicas") - n("updatedReplicas")} old replicas are pending termination`);
      if (n("availableReplicas") < n("updatedReplicas"))
        return waits(`${n("availableReplicas")} of ${n("updatedReplicas")} updated replicas are available`);
      return { text: `deployment "${name}" successfully rolled out`, done: true };
    }
    const { type = "RollingUpdate", rollingUpdate } = o.spec.updateStrategy || {};
    if (type !== "RollingUpdate") return { error: "rollout status is only available for RollingUpdate strategy type" };
    if (o.kind === "DaemonSet") {
      const want = n("desiredNumberScheduled");
      const waits = (text) => ({ text: `Waiting for daemon set "${name}" rollout to finish: ${text}...` });
      if (n("updatedNumberScheduled") < want)
        return waits(`${n("updatedNumberScheduled")} out of ${want} new pods have been updated`);
      if (n("numberAvailable") < want) return waits(`${n("numberAvailable")} of ${want} updated pods are available`);
      return { text: `daemon set "${name}" successfully rolled out`, done: true };
    }
    const want = o.spec.replicas === undefined ? 1 : o.spec.replicas;
    if (n("readyReplicas") < want) return { text: `Waiting for ${want - n("readyReplicas")} pods to be ready...` };
    if (rollingUpdate) {
      const part = want - (rollingUpdate.partition || 0);
      if (n("updatedReplicas") < part)
        return {
          text: `Waiting for partitioned roll out to finish: ${n("updatedReplicas")} out of ${part} new pods have been updated...`,
        };
      return {
        text: `partitioned roll out complete: ${n("updatedReplicas")} new pods have been updated...`,
        done: true,
      };
    }
    if (s.updateRevision !== s.currentRevision)
      return {
        text: `waiting for statefulset rolling update to complete ${n("updatedReplicas")} pods at revision ${s.updateRevision}...`,
      };
    return {
      text: `statefulset rolling update complete ${n("currentReplicas")} pods at revision ${s.currentRevision}...`,
      done: true,
    };
  }
  const revisionOf = (o) => Number((o.metadata.annotations || {})["deployment.kubernetes.io/revision"] || 0);
  COMMANDS["rollout status"] = (x) => {
    const { f, sh } = x;
    const { items, errors } = rolled(x);
    if (f.revision < 0) no(`revision must be a positive integer: ${f.revision}`);
    each(items, errors, ({ K, ns, name, o }) => {
      if (!ROLLED.test(K.kind)) no(`no status viewer has been implemented for ${K.kind}`);
      if (f.revision > 0 && K.kind === "Deployment" && revisionOf(o) !== f.revision)
        no(`desired revision (${f.revision}) is different from the running revision (${revisionOf(o)})`);
      let before = "";
      let quiet = 0;
      const limit = f.timeout > 0 ? f.timeout : Infinity;
      const limited = limit < Infinity || sh.deadline < Infinity;
      for (let ms = 0; ; ms += 1000) {
        const now = x.cl.object(K.kind, ns, name) || no("object has been deleted");
        const state = stateOf(now);
        if (state.error) no(state.error);
        // every change of the state is a line, also when the words stay the same
        const is = stable(Object.assign({}, now.status, { conditions: null }));
        if (is !== before) x.say(state.text + "\n");
        quiet = is === before ? quiet + 1 : 0;
        before = is;
        if (state.done || f.watch === false) return;
        if (ms >= limit) no("timed out waiting for the condition");
        if (sh.job) {
          sh.pass(limit);
          no("timed out waiting for the condition");
        }
        const deadline = (now.spec.progressDeadlineSeconds || 600) + 5;
        if (!limited && quiet > (K.kind === "Deployment" ? deadline : 60)) {
          x.err(GIVEN_UP());
          return;
        }
        x.pass(Math.min(1000, limit - ms));
      }
    });
    return tell(x, plain(errors));
  };
  COMMANDS["rollout history"] = (x) => {
    const { f } = x;
    const { items, errors } = rolled(x);
    if (f.revision < 0) no(`revision must be a positive integer: ${f.revision}`);
    const format = formatOf(x, CHANGED);
    each(items, errors, ({ K, ns, name }) => {
      const { cl } = x;
      if (!ROLLED.test(K.kind))
        no(`error retrieving history for ${quoted(K.kind)}, no visitor method exists for {${K.group} ${K.kind}}`);
      const all = cl.deployHistory(ns, name, K.kind);
      const one = f.revision > 0 ? all.find((r) => r.rev === f.revision) : null;
      if (f.revision > 0 && !one) no("unable to find the specified revision");
      if (format.is) {
        const kind = K.kind === "Deployment" ? "ReplicaSet" : "ControllerRevision";
        for (const r of one ? [one] : all) {
          const o = cl.object(kind, ns, `${name}-${r.hash}`);
          if (!o) continue;
          if (format.is === "name") x.say(`${KINDS[kind].display}/${o.metadata.name}\n`);
          else {
            if (format.is === "yaml" && x.written) x.say("---\n");
            x.written = 1;
            x.say(written(o, format));
          }
        }
        return;
      }
      if (one) {
        x.say(`${K.display}/${name} with revision #${one.rev}\n${IG.kubeDescribe.template(marked(K, one), one.cause)}`);
        return;
      }
      const rows = all.map((r) => `${r.rev}\t${r.cause || "<none>"}\n`);
      x.say(`${K.display}/${name} \n${P.tabs(`REVISION\tCHANGE-CAUSE\n${rows.join("")}`)}\n`);
    });
    return tell(x, plain(errors));
  };
  /** The pods of a revision, with the label that a Deployment gives them. */
  const marked = (K, r) => {
    const t = U.clone(r.template);
    if (K.kind !== "Deployment") return t;
    t.metadata = Object.assign({}, t.metadata);
    t.metadata.labels = Object.assign({}, t.metadata.labels, { "pod-template-hash": r.hash });
    return t;
  };
  COMMANDS["rollout undo"] = (x) => {
    const { f } = x;
    const wanted = f["to-revision"] || 0;
    if (wanted < 0) no(`revision must be a non-negative integer: ${wanted}`);
    x.dry = dryOf(x);
    const { items, errors } = rolled(x);
    each(items, errors, (i) => {
      const { K, ns, name, o } = i;
      if (!ROLLED.test(K.kind))
        no(`error retrieving rollbacker for ${quoted(K.kind)}, no visitor method exists for {${K.group} ${K.kind}}`);
      if ((o.metadata.annotations || {})[LAST])
        x.warn(
          `resource ${K.plural}/${name} was previously managed with 'kubectl apply'. Rolling back will not update the ${LAST} annotation, which may cause unexpected behavior on future 'kubectl apply' operations. Consider using 'kubectl apply' with your previous configuration file instead.`,
        );
      const all = x.cl.deployHistory(ns, name, K.kind);
      const to = wanted ? all.find((r) => r.rev === wanted) : all[all.length - 2];
      if (!to) no(wanted ? `unable to find specified revision ${wanted} in history` : lacks(K, name));
      if (x.dry === "client") {
        x.say(
          `${K.display}/${name} Pod Template:\n${IG.kubeDescribe.template(marked(K, to)).replace(/^Pod Template:\n/, "")}\n`,
        );
        return;
      }
      if (K.kind === "Deployment" && o.spec.paused)
        no("you cannot rollback a paused deployment; resume it first with 'kubectl rollout resume' and try again");
      if (to === all[all.length - 1]) {
        done(x, K, o, `skipped rollback (current template already matches revision ${to.rev})`);
        return;
      }
      const next = U.clone(o);
      next.spec.template = U.clone(to.template);
      const note = "kubernetes.io/change-cause";
      const notes = Object.assign({}, next.metadata.annotations);
      if (to.cause) notes[note] = to.cause;
      else delete notes[note];
      next.metadata.annotations = notes;
      const after = save(x, i, next);
      done(x, K, after, "rolled back");
      report(x, `${K.singular}/${name} rolled back to revision ${to.rev}`, "WARN");
    });
    return tell(x, plain(errors));
  };
  const lacks = (K, name) =>
    K.kind === "Deployment"
      ? `no rollout history found for deployment ${quoted(name)}`
      : "no last revision to roll back to";
  /** pause, resume and restart: {word, ing, change(next, item)} */
  const turn = (word, change, only) => (x) => {
    const { items, errors } = rolled(x);
    if (!items.length && !errors.length) {
      x.err(`No resources found in ${x.ns} namespace.\n`);
      return 0;
    }
    x.dry = "";
    each(items, errors, (i) => {
      const { K, name, o } = i;
      if (!only.test(K.kind)) no(`${K.full} "${name}" ${word[1]} is not supported`);
      const next = U.clone(o);
      change(next, i, x);
      try {
        done(x, K, save(x, i, next), word[0]);
      } catch (e) {
        if (!(e instanceof ApiError) || e.reason !== "Forbidden") throw e;
        no(`failed to patch: ${e.why}`);
      }
    });
    return tell(x, plain(errors));
  };
  COMMANDS["rollout pause"] = turn(
    ["paused", "pausing"],
    (next, { K, name }) => {
      if (next.spec.paused) no(`${K.full} "${name}" is already paused`);
      next.spec.paused = true;
    },
    /^Deployment$/,
  );
  COMMANDS["rollout resume"] = turn(
    ["resumed", "resuming"],
    (next, { K, name }) => {
      if (!next.spec.paused) no(`${K.full} "${name}" is not paused`);
      delete next.spec.paused;
    },
    /^Deployment$/,
  );
  COMMANDS["rollout restart"] = turn(
    ["restarted", "restarting"],
    (next, { K, name }, x) => {
      if (next.spec.paused) no(`${K.full} "${name}" can't restart paused deployment (run rollout resume first)`);
      const t = next.spec.template;
      const at = new Date(x.now()).toISOString().replace(/\.\d+Z/, "Z");
      const notes = Object.assign({}, (t.metadata || {}).annotations);
      if (notes["kubectl.kubernetes.io/restartedAt"] === at)
        no(
          `failed to create patch for ${name}: if restart has already been triggered within the past second, please wait before attempting to trigger another`,
        );
      notes["kubectl.kubernetes.io/restartedAt"] = at;
      t.metadata = Object.assign({}, t.metadata, { annotations: notes });
    },
    ROLLED,
  );

  /* ================================================================ cordon, drain */
  /** The nodes that a command means. */
  function nodesOf(x) {
    const { f, pos } = x;
    if (pos.length && f.selector) usage(x, "error: cannot specify both a node name and a --selector option");
    if (!pos.length && !f.selector) usage(x, `USAGE: ${x.path} NODE [flags]`);
    x.dry = dryOf(x);
    const cl = x.connect();
    const K = KINDS.Node;
    /** @type {any[]} */
    const errors = [];
    const items = [];
    if (f.selector) {
      const test = labelTest(K, f.selector, "");
      for (const o of listed(x, K, null)) if (test(o)) items.push({ K, ns: null, name: o.metadata.name, o });
    } else
      each(pos, errors, (word) => {
        const name = word.replace(/^(no|nodes?)\//, "");
        allow(x, "get", K, null, name);
        const o = cl.object("Node", null, name);
        if (!o) throw notFound(x, K, null, name);
        items.push({ K, ns: null, name, o });
      });
    return { items, errors };
  }
  function setAside(x, i, aside) {
    const word = aside ? "cordoned" : "uncordoned";
    if (!!(i.o.spec || {}).unschedulable === aside) {
      x.say(`node/${i.name} already ${word}\n`);
      return;
    }
    const next = U.clone(i.o);
    next.spec = Object.assign({}, next.spec);
    if (aside) next.spec.unschedulable = true;
    else delete next.spec.unschedulable;
    if (x.dry !== "client") save(x, i, next);
    done(x, i.K, i.o, word);
  }
  const cordon = (aside) => (x) => {
    const { items, errors } = nodesOf(x);
    x.format = { is: "" };
    if (errors.length) return tell(x, errors);
    each(items, errors, (i) => setAside(x, i, aside));
    return tell(x, plain(errors));
  };
  COMMANDS.cordon = cordon(true);
  COMMANDS.uncordon = cordon(false);
  /** What stands in the way of moving the pods of a node: {pods, errors: [text], warn}. */
  function movable(x, node) {
    const { f, cl } = x;
    const over = (p) => /^(Succeeded|Failed)$/.test(cl.podStatus(p).phase);
    const pods = [];
    const why = new Map();
    const say = (map, text, p) => map.set(text, (map.get(text) || []).concat(`${p.ns}/${p.name}`));
    const soft = new Map();
    const sel = f["pod-selector"] ? selectorOf(f["pod-selector"]) : null;
    const old = f["skip-wait-for-delete-timeout"] || 0;
    const all = cl
      .everyPod()
      .concat(old ? [] : cl.leaving)
      .filter((p) => p.node === node && (!sel || selects(sel, p.labels || {})))
      .sort((a, b) => (`${a.ns}/${a.name}` < `${b.ns}/${b.name}` ? -1 : 1));
    for (const p of all) {
      const o = cl.podObject(p);
      const [owner] = (o.metadata.ownerReferences || []).filter((r) => r.controller);
      const mirror =
        "kubernetes.io/config.mirror" in (o.metadata.annotations || {}) || (owner && owner.kind === "Node");
      if (owner && owner.kind === "DaemonSet" && !over(p)) {
        const there = cl.object("DaemonSet", p.ns, owner.name);
        if (!there && !f.force) say(why, `cannot delete daemonsets.apps "${owner.name}" not found`, p);
        else if (there && !f["ignore-daemonsets"])
          say(why, "cannot delete DaemonSet-managed Pods (use --ignore-daemonsets to ignore)", p);
        else if (there) say(soft, "ignoring DaemonSet-managed Pods", p);
        if (there || !f.force) continue;
      }
      if (mirror) continue;
      if ((p.spec.volumes || []).some((v) => v.emptyDir) && !over(p) && !f["delete-emptydir-data"]) {
        say(why, "cannot delete Pods with local storage (use --delete-emptydir-data to override)", p);
        continue;
      }
      if (!owner && !over(p)) {
        if (!f.force) {
          say(why, "cannot delete Pods that declare no controller (use --force to override)", p);
          continue;
        }
        say(soft, "deleting Pods that declare no controller", p);
      }
      pods.push(p);
    }
    const lines = (map) => [...map].map(([text, list]) => `${text}: ${list.join(", ")}`);
    return { pods, errors: lines(why), warn: lines(soft).join("; ") };
  }
  COMMANDS.drain = (x) => {
    const { f, sh } = x;
    const { items, errors } = nodesOf(x);
    if (errors.length) return tell(x, errors);
    if (f["pod-selector"]) M.selectorArg(f["pod-selector"]);
    x.format = { is: "" };
    const { cl } = x;
    const suffix = x.dry ? (x.dry === "server" ? " (server dry run)" : " (dry run)") : "";
    for (const i of items) setAside(x, i, true);
    const failed = [];
    for (const { name: node } of items) {
      const { pods, errors: why, warn } = movable(x, node);
      if (why.length) {
        const text = why.length > 1 ? `[${why.join(", ")}]` : why[0];
        x.err(`error: unable to drain node "${node}" due to error: ${text}, continuing command...\n`);
        failed.push({ node, why, text });
        continue;
      }
      if (warn) x.warn(warn);
      const seconds = f["grace-period"] >= 0 ? f["grace-period"] : undefined;
      const word = f["disable-eviction"] ? "deleting" : "evicting";
      const ended = f["disable-eviction"] ? "deleted" : "evicted";
      const limit = f.timeout > 0 ? f.timeout : Infinity;
      const start = x.now();
      let wait = pods.slice();
      const leave = [];
      let still = 0;
      let text = "";
      for (let n = 0; wait.length || leave.length; n++) {
        if (n % 5 === 0) {
          for (const p of wait) x.err(`${word} pod ${p.ns}/${p.name}${suffix}\n`);
          if (x.dry) break;
          wait = wait.filter((p) => {
            // somebody else has taken it away, or it goes already
            const here = cl.podNamed(p.ns, p.name);
            if (here && here.uid === p.uid && !f["disable-eviction"] && cl.guard(p)) {
              x.err(
                `error when evicting pods/${quoted(p.name)} -n ${quoted(p.ns)} (will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.\n`,
              );
              return true;
            }
            if (here && here.uid === p.uid) cl.remove("Pod", p.ns, p.name, { seconds });
            leave.push(p);
            still = 0;
            return false;
          });
        }
        for (let k = 0; k < leave.length;) {
          const p = leave[k];
          if (cl.leaving.includes(p) || cl.pods.includes(p)) k++;
          else {
            x.say(`pod/${p.name} ${ended}\n`);
            leave.splice(k, 1);
            still = 0;
          }
        }
        if (!wait.length && !leave.length) break;
        if (x.now() - start >= limit) {
          text = `global timeout reached: ${f.timeout / 1000}s`;
          break;
        }
        if (sh.job) sh.pass(limit);
        if (limit === Infinity && sh.deadline === Infinity && ++still > 40) {
          x.err(GIVEN_UP());
          return 1;
        }
        x.pass(1000);
      }
      if (text) {
        x.err(`error: unable to drain node "${node}" due to error: ${text}, continuing command...\n`);
        failed.push({ node, why: [text], text });
      } else x.say(`node/${node} drained${suffix}\n`);
    }
    if (!failed.length) return 0;
    x.err(`There are pending nodes to be drained:\n${failed.map((n) => ` ${n.node}\n`).join("")}`);
    const last = failed.length > 1 ? failed.map((n) => n.text) : failed[0].why;
    x.err((failed.length > 1 || last.length > 1 ? last.join("\n") : last[0]) + "\n");
    return 1;
  };

  /* ================================================================ diff */
  COMMANDS.diff = (x) => {
    noWords(x);
    needFiles(x);
    const { ctx } = x;
    const stop = (e) => {
      if (!(e instanceof ApiError || e instanceof PrintError)) throw e;
      if (e.message) x.err(e.message + "\n");
      return 2;
    };
    try {
      const cl = x.connect();
      /** @type {any[]} */
      const errors = [];
      const docs = chosen(x, documents(x, errors));
      if (errors.length) throw errors[0];
      if (!docs.length) no("no objects passed to diff");
      const number = (word) => String((U.hash(word + x.now()) % 9e9) + 1e8);
      const [live, merged] = [`/tmp/LIVE-${number("live")}`, `/tmp/MERGED-${number("merged")}`];
      for (const { file, doc } of docs) {
        const K = cl.kindOf(doc, { file });
        const ns = K.ns ? (doc.metadata || {}).namespace || x.ns : null;
        const { name } = doc.metadata || {};
        const now = cl.object(K.kind, ns, name);
        const r = applyOne(Object.assign(Object.create(x), { dry: "server", warn: () => {} }), { file, doc });
        const next = r.object;
        const shown = (o) => {
          const c = U.clone(o);
          delete c.metadata.managedFields;
          if (K.kind === "Secret")
            for (const k of Object.keys(c.data || {}))
              c.data[k] = `*** (${stable(o) === stable(now) ? "before" : "after"})`;
          return P.yaml(c);
        };
        const path = [...(K.group ? K.group.split("/") : []), K.version, K.kind, ns || "", name].join(".");
        const put = (dir, o) => ctx.vfs.write(`${dir}/${path}`, o ? shown(o) : "", { mkdirs: true, owner: ctx.user });
        // what kubectl apply would write down is not shown: the annotation stands there as it is
        const { [LAST]: noted, ...others } = next.metadata.annotations || {};
        void noted;
        const was = ((now && now.metadata.annotations) || {})[LAST];
        const notes = Object.assign(others, was ? { [LAST]: was } : {});
        const { annotations, ...md } = next.metadata;
        void annotations;
        if (now) put(live, now);
        else ctx.vfs.mkdirp(live, { owner: ctx.user });
        const then = Object.keys(notes).length ? Object.assign(md, { annotations: notes }) : md;
        put(merged, now && !r.changed ? now : Object.assign({}, next, { metadata: then }));
      }
      const program = (ctx.env.KUBECTL_EXTERNAL_DIFF || "diff -u -N").split(/\s+/);
      if (!ctx.vfs.exists(live)) ctx.vfs.mkdirp(live, { owner: ctx.user });
      const code = x.sh.invoke(program.concat(live, merged), ctx.io);
      for (const dir of [live, merged]) ctx.vfs.remove(dir, true);
      return code;
    } catch (e) {
      return stop(e);
    }
  };

  /* ================================================================ wait */
  /** What --for asks for: {is: "delete" | "create"} or {test(object)}. */
  function waitedFor(text) {
    const low = text.toLowerCase();
    if (low === "delete" || low === "create") return { is: low };
    if (low.startsWith("condition=")) {
      const [name, want = "true"] = text.slice(10).split("=");
      return {
        test: (o) =>
          ((o.status || {}).conditions || []).some(
            (c) => c.type.toLowerCase() === name.toLowerCase() && String(c.status).toLowerCase() === want.toLowerCase(),
          ),
      };
    }
    if (low.startsWith("jsonpath=")) {
      const m = /^(\{[^}]*\}?|[^=]*)(?:=([\s\S]*))?$/.exec(text.slice(9).replace(/^'([\s\S]*)'$/, "$1"));
      const [, path, value] = m || [];
      if (!path) no("jsonpath expression cannot be empty");
      if (path[0] === "{" ? !path.endsWith("}") : path.includes("}"))
        no("unexpected path string, expected a 'name1.name2' or '.name1.name2' or '{name1.name2}' or '{.name1.name2}'");
      const [, odd] = /\s([a-zA-Z]\w*)/.exec(path) || [];
      if (odd) no(`unrecognized identifier ${odd}`);
      if (text.slice(9).endsWith("=")) no("jsonpath wait value cannot be empty");
      const steps = P.relaxed(path);
      return {
        test(o) {
          const found = P.find(steps, o).filter((v) => v !== undefined);
          if (!found.length) return false;
          if (value === undefined) return true;
          if (found.length > 1) no("given jsonpath expression matches more than one value");
          if (found[0] !== null && typeof found[0] === "object")
            no("jsonpath leads to a nested object or list which is not supported");
          return String(found[0]) === value.replace(/^"([\s\S]*)"$/, "$1");
        },
      };
    }
    return no(`unrecognized condition: ${quoted(text)}`);
  }
  COMMANDS.wait = (x) => {
    const { f, pos, sh } = x;
    const asked = f.for || [];
    if (!asked.length) no("unrecognized condition: []");
    const goal = waitedFor(asked[0]);
    x.connect();
    const files = (f.filename || []).length || f.kustomize !== undefined;
    const limit = f.timeout === undefined ? 30e3 : f.timeout < 0 ? 7 * 86400e3 : f.timeout;
    let spent = 0;
    /** Until the time of all is over. */
    const until = (test) => {
      for (;;) {
        const r = test();
        if (r) return r;
        if (spent >= limit) return false;
        if (sh.job) {
          sh.pass(limit - spent);
          return false;
        }
        const step = Math.min(1000, limit - spent);
        x.pass(step);
        spent += step;
      }
    };
    const say = (K, o) => done(x, K, o, "condition met", { dry: "" });
    if (goal.is === "create") {
      const words = pos.length || files ? pos : no(EXAMPLES());
      const found = until(() => {
        const r = objects(x, words, {});
        return r.errors.length ? null : r.items.length ? r : null;
      });
      if (!found) no("timed out waiting for the condition");
      for (const i of found.items) say(i.K, i.o);
      return 0;
    }
    const found = objects(x, pos, {});
    const errors = goal.is === "delete" ? found.errors.filter((e) => e.reason !== "NotFound") : found.errors.slice();
    if (!found.items.length && !errors.length) {
      if (goal.is === "delete") return 0;
      no("no matching resources found");
    }
    each(found.items, errors, (i) => {
      const { K, ns, name, o } = i;
      let last = o;
      const met = until(() => {
        const now = x.cl.object(K.kind, ns, name);
        if (goal.is) return !now || now.metadata.uid !== o.metadata.uid;
        if (!now) return false;
        last = now;
        return goal.test(now);
      });
      if (!met) throw late(i);
      say(K, last);
    });
    return tell(x, plain(errors));
  };

  /* ================================================================ certificates */
  const judge = (type, word) => (x) => {
    const { pos, f } = x;
    if (!pos.length && !(f.filename || []).length) no("one or more CSRs must be specified as <name> or -f <filename>");
    x.connect();
    const K = KINDS.CertificateSigningRequest;
    /** @type {any[]} */
    const errors = [];
    const names = pos.map((p) => p.replace(/^(csr|certificatesigningrequests?)\//, ""));
    each(names, errors, (name) => {
      const o = x.cl.object(K.kind, null, name);
      if (!o) throw notFound(x, K, null, name);
      allow(x, "update", K, null, name, "approval");
      const now = new Date(x.now()).toISOString().replace(/\.\d+Z/, "Z");
      x.cl.judge(name, {
        lastTransitionTime: now,
        lastUpdateTime: now,
        message: `This CSR was ${word} by kubectl certificate ${type === "Approved" ? "approve" : "deny"}.`,
        reason: type === "Approved" ? "KubectlApprove" : "KubectlDeny",
        status: "True",
        type,
      });
      done(x, K, o, word);
    });
    return tell(x, errors);
  };
  COMMANDS["certificate approve"] = judge("Approved", "approved");
  COMMANDS["certificate deny"] = judge("Denied", "denied");

  /* ================================================================ edit */
  const HEADER =
    "# Please edit the object below. Lines beginning with a '#' will be ignored,\n# and an empty file will abort the edit. If an error occurs while saving this file will be\n# reopened with the relevant failures.\n#\n";
  COMMANDS.edit = function* (x) {
    const { f, pos, ctx } = x;
    if (f.output && !/^(yaml|json|kyaml)$/.test(f.output)) P.format(f.output, undefined, "json,kyaml,yaml");
    x.connect();
    const found = objects(x, pos, { every: true });
    if (found.errors.length) return tell(x, found.errors);
    const { items } = found;
    if (!items.length) {
      x.err("Edit cancelled, no objects found.\n");
      return 1;
    }
    const json = f.output === "json";
    const shown = (o) => {
      const c = U.clone(o);
      if (c.metadata && !f["show-managed-fields"]) delete c.metadata.managedFields;
      return c;
    };
    const one = items.length === 1;
    const whole = one
      ? shown(items[0].o)
      : { apiVersion: "v1", items: items.map((i) => shown(i.o)), kind: "List", metadata: {} };
    const original = json ? P.json(whole) : P.yaml(whole);
    const number = String((U.hash(items[0].name + x.now()) % 9e9) + 1e8);
    const path = `/tmp/kubectl-edit-${number}.${json ? "json" : "yaml"}`;
    ctx.vfs.write(path, (json ? "" : HEADER) + original, { mkdirs: true, owner: ctx.user, mode: 0o600 });
    /* What becomes of the text that was saved: {out, err, code}, or {told, reasons} when it cannot be used: the editor
     * comes back then, with the reasons in the first lines. */
    const plainly = (text) =>
      text
        .split("\n")
        .filter((l) => json || !/^\s*#/.test(l))
        .join("\n")
        .trim();
    const saved = (text) => {
      const body = plainly(text);
      const cancelled = { out: "Edit cancelled, no changes made.", err: true, code: 0 };
      if (body === original.trim()) return cancelled;
      if (!body) return { out: "Edit cancelled, saved file was empty.", err: true, code: 0 };
      const kept = `A copy of your changes has been stored to "${path}"`;
      let docs;
      try {
        docs = [...Q.documentsOf(body, "edited-file")]
          .filter((d) => d !== null)
          .flatMap((d) => (U.isObj(d) && d.kind === "List" && Array.isArray(d.items) ? d.items : [d]));
      } catch (e) {
        if (!(e instanceof PrintError)) throw e;
        return { told: "", reasons: [`The edited file had a syntax error: ${e.message.replace(/^error: /, "")}`] };
      }
      const out = [];
      const told = [];
      const reasons = [];
      for (const doc of docs) {
        const i = items.find((y) => y.name === ((doc || {}).metadata || {}).name && y.K.kind === doc.kind);
        if (!i || doc.apiVersion !== i.o.apiVersion)
          return { out: `${kept}\nerror: At least one of apiVersion, kind and name was changed`, err: true, code: 1 };
        if (stable(doc) === stable(shown(i.o))) continue;
        const label = `${i.K.full} "${i.name}"`;
        try {
          allow(x, "patch", i.K, i.ns, i.name);
          const r = x.cl.send(doc, i.ns || x.ns, { replace: true, quiet: true, who: x.who });
          out.push(f.output ? written(r.object, { is: f.output }).trimEnd() : `${i.K.display}/${i.name} edited`);
        } catch (e) {
          if (!(e instanceof ApiError)) throw e;
          if (e.reason !== "Invalid") {
            told.push(`error: ${label} could not be patched: ${e.why || e.message}`, `You can run \`${x.flavor} replace -f ${path}\` to try this update again.`); // prettier-ignore
            return { out: told.join("\n"), err: true, code: 1 };
          }
          told.push(`error: ${label} is invalid`);
          reasons.push([`${label} was not valid:`, ...(e.causes || [e.why]).map((c) => `* ${c}`)].join("\n"));
        }
      }
      if (reasons.length) return { told: told.join("\n") + "\n", reasons, out: out.join("\n") };
      return out.length ? { out: out.join("\n"), code: 0 } : cancelled;
    };
    const names = ["KUBE_EDITOR", "EDITOR"];
    for (let before = null; ;) {
      const code = yield* ctx.editor(path, names, "vi");
      if (code)
        no(
          `there was a problem with the editor ${quoted(
            names
              .map((n) => ctx.env[n])
              .find(Boolean)
              .trim(),
          )}`,
        );
      const now = ctx.vfs.read(path) || "";
      if (before !== null && plainly(before) === plainly(now)) {
        x.err(
          `A copy of your changes has been stored to "${path}"\nerror: Edit cancelled, no valid changes were saved.\n`,
        );
        return 1;
      }
      const r = saved(now);
      if (!r.reasons) {
        if (r.code === 0) ctx.vfs.remove(path);
        (r.err ? x.err.bind(x) : x.say.bind(x))(r.out + "\n");
        return r.code;
      }
      if (r.out) x.say(r.out + "\n");
      x.err(r.told);
      before = now;
      const why = r.reasons.map((t) => `# ${t.replace(/\n/g, "\n# ")}\n#\n`).join("");
      ctx.vfs.write(path, json ? now : HEADER + why + now.replace(/^(\s*#.*\n)+/, ""));
    }
  };

  Object.assign(IG.kubectl, { strategic, mergePatch, jsonPatch, patchOf, overridden, create, hint, plain });
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
