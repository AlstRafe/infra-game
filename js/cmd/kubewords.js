/* What the Tab key offers behind kubectl and oc: the words that the real program answers to `kubectl __complete`,
 * and some more where that one stays silent (kubectl explain, wait, logs -c). */
(function (IG) {
  "use strict";
  const { KINDS, LIST } = IG.kinds;
  const Q = IG.kubectl;
  const FLAGS = IG.kubeFlags;
  const SCALED = "deployment replicaset replicationcontroller statefulset";
  const ROLLED = "deployment daemonset statefulset";
  const HAS_PODS = "daemonsets deployments pods cronjobs replicasets replicationcontrollers statefulsets";
  /** The types that a command takes, where it does not take all of them. */
  const TYPES = {
    "autoscale": SCALED,
    "expose": "pod service replicationcontroller deployment replicaset",
    "rollout cancel": "dc",
    "rollout history": ROLLED,
    "rollout latest": "dc",
    "rollout pause": "deployment",
    "rollout restart": ROLLED,
    "rollout resume": "deployment",
    "rollout retry": "dc",
    "rollout status": ROLLED,
    "rollout undo": ROLLED,
    "scale": SCALED,
    "set env": HAS_PODS,
    "set image": HAS_PODS,
    "set resources": HAS_PODS,
    "set serviceaccount": HAS_PODS,
    "set volumes": HAS_PODS,
    "taint": "node",
  };
  /** Commands that take a type and names, or type/name. */
  const NAMING = /^(annotate|debug|delete|describe|edit|get|label|patch|set \S+|wait)$/;
  /** Commands that take a pod, or something that has pods. */
  const PODS = /^(attach|exec|logs|port-forward|rsh)$/;
  /** Commands that take names of one kind only. */
  const NAMES = {
    "adm cordon": "Node",
    "adm drain": "Node",
    "adm uncordon": "Node",
    "certificate approve": "CertificateSigningRequest",
    "certificate deny": "CertificateSigningRequest",
    "cordon": "Node",
    "create token": "ServiceAccount",
    "drain": "Node",
    "project": "Project",
    "top node": "Node",
    "top pod": "Pod",
    "uncordon": "Node",
  };
  const FORMATS =
    "json yaml kyaml name go-template go-template-file template templatefile jsonpath jsonpath-as-json jsonpath-file custom-columns custom-columns-file wide";
  /** What may stand behind an option. */
  const VALUES = {
    "cascade": "background foreground orphan",
    "dry-run": "client none server",
    "for": "condition= create delete jsonpath=",
    "image-pull-policy": "Always IfNotPresent Never",
    "profile": "general baseline restricted netadmin sysadmin legacy",
    "restart": "Always Never OnFailure",
    "subresource": "status scale resize",
    "type": "json merge strategic",
    "validate": "strict warn ignore",
  };
  const words = (text) => text.split(" ");
  /** The commands under a command. */
  function under(path, flavor) {
    const out = new Set();
    for (const key of Object.keys(FLAGS))
      for (const top of flavor === "oc" ? [`oc ${path} `, `${path} `] : [`${path} `])
        if (key.startsWith(top) && !/ /.test(key.slice(top.length))) out.add(key.slice(top.length));
    return [...out];
  }

  /** before: the words between the program and the one that Tab stands at. Returns what may come here, or null when
   * it is a file. */
  IG.kubeWords = (before, cur, context, flavor) => {
    const { path, args } = Q.find(before, flavor);
    if (path === "help") {
      const at = Q.find(args, flavor).path;
      return at ? under(at, flavor) : args.length ? [] : Q.topsOf(flavor).concat("help");
    }
    const known = Q.optionsOf(path, flavor);
    /** @type {Record<string, any>} */
    const f = {};
    const pos = [];
    let waits = null; // the option in front of the cursor that needs a value
    for (let i = 0; i < args.length; i++) {
      const s = args[i];
      if (s === "--") return path === "exec" || path === "rsh" ? [] : null;
      if (s[0] !== "-" || s === "-") {
        pos.push(s);
        continue;
      }
      const [, name, , value] = /^(--?[^=]+)(=(.*))?$/s.exec(s) || [null, s];
      const o = name.startsWith("--") ? known.long.get(name.slice(2)) : known.short.get(name[name.length - 1]);
      if (!o) continue;
      if (value !== undefined || o.alone !== undefined) f[o.long] = value === undefined ? o.alone : value;
      else if (i + 1 < args.length) f[o.long] = args[++i];
      else waits = o;
    }
    // Tab stays silent: no warnings and no errors
    const ctx = Object.assign(Object.create(context), { out() {}, err() {} });
    const x = new Q.Run(ctx, flavor, path, { f: Object.fromEntries(Object.entries(f)), pos, rest: null, set: [] });
    const ask = (get) => {
      try {
        x.connect(0);
        return get();
      } catch (e) {
        if (e instanceof IG.kubePrint.PrintError || e instanceof IG.k8s.ApiError) return [];
        throw e;
      }
    };
    const names = (kind) => ask(() => Q.listed(x, KINDS[kind], x.ns).map((o) => o.metadata.name));
    const kindOf = (word) => ask(() => [Q.kindOf(x, word)])[0];
    const namesOf = (word) => {
      const K = kindOf(word);
      return K ? names(K.kind) : [];
    };
    const types = () =>
      ask(() => LIST.filter((K) => !K.openshift || x.cl.openshift).map((K) => K.full)).filter(
        (n) => !/review/.test(n) && n !== "bindings",
      );
    const boxes = () => {
      const o = ask(() => [
        Q.listed(x, KINDS.Pod, x.ns).find((p) => p.metadata.name === pos[0].replace(/^pods?\//, "")),
      ]);
      const spec = (o[0] || {}).spec || {};
      return (spec.initContainers || []).concat(spec.containers || [], spec.ephemeralContainers || []);
    };
    const { contexts } = context.world.kube;
    const all = (get) => [...new Set(Object.values(contexts).map(get))];
    /** The value of an option. */
    const valuesOf = ({ long, type }) => {
      if (long === "namespace") return names("Namespace");
      if (long === "context") return Object.keys(contexts);
      if (long === "cluster") return all((c) => c.cluster);
      if (long === "user") return all((c) => c.user);
      if (long === "container") return pos.length ? boxes().map((c) => c.name) : [];
      if (long === "output") return words(path === "get" ? FORMATS : "json yaml name wide");
      if (long === "serviceaccount" && path === "set") return names("ServiceAccount");
      if (VALUES[long]) return words(VALUES[long]);
      return /^(filename|kustomize|from-file|from-env-file|patch-file|cert|key|kubeconfig)$/.test(long) || !type
        ? null
        : [];
    };
    if (waits) return valuesOf(waits);
    const [, long, start] = /^--([\w-]+)=(.*)$/s.exec(cur) || [];
    if (long) {
      const o = known.long.get(long);
      const list = o && valuesOf(o);
      return list ? list.filter((w) => w.startsWith(start)).map((w) => `--${long}=${w}`) : null;
    }
    if (cur[0] === "-") return [...known.long.values()].filter((o) => !o.old).map((o) => `--${o.long}`);

    if (!path) return Q.topsOf(flavor).concat("help");
    const subs = under(path, flavor);
    if (subs.length && !pos.length) return subs;
    if (path === "completion") return pos.length ? [] : words("bash zsh fish powershell");
    if (path === "explain") return pos.length ? [] : types();
    if (/^config (use-context|set-context|rename-context|delete-context)$/.test(path))
      return pos.length ? [] : Object.keys(contexts);
    if (path === "config delete-user") return all((c) => c.user);
    if (path === "config delete-cluster") return all((c) => c.cluster);
    const at = NAMES[path] || (flavor === "oc" && NAMES[path.replace(/^adm /, "")]);
    if (at) return pos.length ? [] : names(at);
    const slash = cur.indexOf("/");
    if (path === "cp") {
      if (pos.length || /^[/.~]/.test(cur) || cur.includes(":")) return null;
      if (slash < 0)
        return names("Namespace")
          .map((n) => n + "/")
          .concat(
            names("Pod").map((n) => n + ":"),
            cur ? [] : ["./", "/"],
          );
      x.f.namespace = cur.slice(0, slash);
      return names("Pod").map((n) => `${x.f.namespace}/${n}:`);
    }
    const typed = () => namesOf(cur.slice(0, slash)).map((n) => cur.slice(0, slash + 1) + n);
    if (PODS.test(path)) {
      if (pos.length) {
        if (path === "logs") return boxes().map((c) => c.name);
        if (path !== "port-forward") return [];
        return boxes().flatMap((c) => (c.ports || []).map((p) => String(p.containerPort)));
      }
      if (slash >= 0) return typed();
      return names("Pod").concat(words(HAS_PODS.replace("cronjobs", "jobs services")).map((t) => t + "/"));
    }
    if (!TYPES[path] && !NAMING.test(path)) return null;
    if (slash >= 0) return typed();
    // "get pods a b": the names that are not there yet; behind "get pods/a" the other words have a type too
    if (pos.length && !pos[0].includes("/")) return namesOf(pos[0]).filter((n) => !pos.includes(n));
    const list = TYPES[path] ? words(TYPES[path]) : types();
    return pos.length ? list.map((t) => t + "/") : list;
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
