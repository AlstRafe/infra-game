/* The objects that kubectl makes itself: create, expose, autoscale and run. Their fields stand in the order in which
 * kubectl writes them as JSON. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const { KINDS, plural, nameProblem, selectorOf, amountOf, AMOUNT } = IG.kinds;
  const { PrintError } = IG.kubePrint;

  const no = (text) => {
    throw new PrintError("error: " + text);
  };
  const byKey = (o) =>
    Object.fromEntries(
      Object.keys(o)
        .sort()
        .map((k) => [k, o[k]]),
    );
  /** The options that were given: {a: 1, b: undefined} → {a: 1} */
  const given = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  const number = (s, type = "Atoi") =>
    /^[+-]?\d+$/.test(s) ? Number(s) : no(`strconv.${type}: parsing ${JSON.stringify(s)}: invalid syntax`);
  /** The number of a port, or its name. */
  const portOf = (s) => (/^\d+$/.test(String(s)) ? Number(s) : String(s));

  /* ================================================================ names from texts and files */
  const KEY_RULE =
    "a valid config key must consist of alphanumeric characters, '-', '_' or '.' (e.g. 'key.name',  or 'KEY_NAME',  or 'key-name', regex used for validation is '[-._a-zA-Z0-9]+')";
  const keyProblem = (k) =>
    !/^[-._a-zA-Z0-9]+$/.test(k) ? KEY_RULE : k === "." || k === ".." ? `must not be '${k}'` : "";
  /** --from-literal, --from-file and --from-env-file. put(key, text) */
  function sources(x, kind, name) {
    const { f } = x;
    const data = {};
    const put = (k, v) => {
      const why = keyProblem(k);
      if (why)
        no(
          kind === "Secret"
            ? `"${k}" is not valid key name for a Secret ${why}`
            : `"${k}" is not a valid key name for a ConfigMap: ${why}`,
        );
      if (k in data) no(`cannot add key "${k}", another key by that name already exists in Data for ${kind} "${name}"`);
      data[k] = v;
    };
    if (f["from-env-file"] && (f["from-file"] || f["from-literal"]))
      no("from-env-file cannot be combined with from-file or from-literal");
    for (const lit of f["from-literal"] || []) {
      const at = lit.indexOf("=");
      if (at < 1) no(`invalid literal source ${lit}, expected key=value`);
      put(lit.slice(0, at), lit.slice(at + 1));
    }
    for (const source of f["from-file"] || []) {
      const parts = source.split("=");
      if (parts.length > 2)
        no(
          parts.join("") ? "key names or file paths cannot contain '='" : `key name for file path ${parts[1]} missing`,
        );
      const [key, file] = parts.length > 1 ? parts : ["", parts[0]];
      if (parts.length > 1 && !key) no(`key name for file path ${file} missing`);
      if (!file) no(`file path for key name ${key} missing`);
      const path = x.ctx.resolve(file);
      if (x.ctx.vfs.isDir(path)) {
        if (key) no("cannot give a key name for a directory path");
        for (const c of x.ctx.vfs.children(path)) if (!c.dir) put(c.name, x.file(c.path, file));
      } else put(key || IG.VFS.base(path), x.file(file));
    }
    for (const file of f["from-env-file"] || [])
      for (const line of x.file(file).split("\n")) {
        const l = line.replace(/^\s+|\r$/g, "");
        if (!l || l[0] === "#") continue;
        const at = l.indexOf("=");
        const key = at < 0 ? l : l.slice(0, at);
        put(key, at < 0 ? x.ctx.env[key] || "" : l.slice(at + 1));
      }
    return byKey(data);
  }
  /** The end of a name that --append-hash gives: from what is in the object. */
  function hashOf(o) {
    const { kind, metadata, data = {}, type = "" } = o;
    const text = JSON.stringify(
      Object.assign(
        { data: typeof data === "string" ? data : byKey(data), kind, name: metadata.name },
        kind === "Secret" ? { type } : {},
      ),
    ).replace(/[<>&]/g, (ch) => "\\u00" + ch.charCodeAt(0).toString(16));
    return IG.hash
      .sha256(text)
      .slice(0, 10)
      .replace(/[013ae]/g, (ch) => ({ 0: "g", 1: "h", 3: "k", a: "m", e: "t" })[ch]);
  }
  const base64 = (data) => Object.fromEntries(Object.entries(data).map(([k, v]) => [k, U.b64(v)]));
  function secret(x, name, data, type) {
    const o = { kind: "Secret", apiVersion: "v1", metadata: { name } };
    if (Object.keys(data).length) o.data = base64(data);
    if (type) o.type = type;
    if (x.f["append-hash"]) o.metadata.name = `${name}-${hashOf(o)}`;
    return o;
  }

  /* ================================================================ workloads */
  /** The names of the containers of kubectl create deployment --image=a --image=b */
  const boxName = (image) => {
    const name = image.split("/").pop().split(":")[0].split("@")[0];
    return /[_.]/.test(name) ? `${name.replace(/[_.]/g, "-")}-${U.suffix(name + IG.clock.now(), 5)}` : name;
  };
  const jobPod = (name, x, restart) => ({
    metadata: {},
    spec: {
      containers: [
        given({ name, image: x.f.image || undefined, command: x.rest.length ? x.rest : undefined, resources: {} }),
      ],
      restartPolicy: restart,
    },
  });
  /** A pod of kubectl run. */
  function pod(x, name) {
    const { f } = x;
    const env = (f.env || []).map((kv) => {
      const [, k, v] = /^([A-Za-z_][A-Za-z0-9_.-]*)=([\s\S]*)$/.exec(kv) || no(`invalid env: ${kv}`);
      return v ? { name: k, value: v } : { name: k };
    });
    const labels = {};
    for (const l of f.labels ? f.labels.split(",") : []) {
      const [, k, v] = /^([^=]+)=([^=]*)$/.exec(l) || no(`unexpected label spec: ${l}`);
      labels[k] = v;
    }
    const notes = Object.fromEntries(
      (f.annotations || []).map((a) => {
        const at = a.indexOf("=");
        return at > 0 ? [a.slice(0, at), a.slice(at + 1)] : no(`invalid annotation format: ${a}`);
      }),
    );
    if (f.port && !/^\d+$/.test(f.port)) no("--port must be a number");
    const box = given({
      name,
      image: f.image,
      command: f.command && x.rest.length ? x.rest : undefined,
      args: !f.command && x.rest.length ? x.rest : undefined,
      ports: f.port ? [{ containerPort: Number(f.port) }] : undefined,
      env: env.length ? env : undefined,
      resources: {},
      imagePullPolicy: f["image-pull-policy"],
      securityContext: f.privileged ? { privileged: true } : undefined,
      stdin: f.stdin || undefined,
      stdinOnce: (f.stdin && !f["leave-stdin-open"]) || undefined,
      tty: f.tty || undefined,
    });
    return {
      kind: "Pod",
      apiVersion: "v1",
      metadata: given({
        name,
        labels: byKey(f.labels ? labels : { run: name }),
        annotations: f.annotations ? byKey(notes) : undefined,
      }),
      spec: { containers: [box], restartPolicy: f.restart || "Always", dnsPolicy: "ClusterFirst" },
      status: {},
    };
  }

  /* ================================================================ roles */
  const RBAC = "rbac.authorization.k8s.io";
  const VERBS =
    "get,delete,list,create,update,patch,watch,proxy,deletecollection,use,bind,escalate,impersonate,*,approve,sign,attest,mint";
  const once = (list) => [...new Set(list)];
  function rules(x, cluster) {
    const { f } = x;
    const verbs = once(f.verb || []);
    const words = once(f.resource || []);
    const urls = f["non-resource-url"] || [];
    if (!verbs.length) no("at least one verb must be specified");
    if (!words.length && !urls.length)
      no(cluster ? "one of resource or nonResourceURL must be specified" : "at least one resource must be specified");
    const all = verbs.includes("*") ? ["*"] : verbs;
    if (urls.length)
      for (const v of all)
        if (!/^(get|post|put|delete|patch|head|options|\*)$/.test(v)) no(`invalid verb: '${v}' for nonResourceURL`);
    if (words.length)
      for (const v of all) if (!VERBS.split(",").includes(v)) x.warn(`Warning: '${v}' is not a standard resource verb`);
    /** @type {any[]} */
    const list = [];
    for (const word of words) {
      const [name, sub] = word.split("/");
      const [first, ...rest] = name.split(".");
      const group = rest.join(".");
      const K = first === "*" ? null : KINDS[(IG.kinds.PLURALS[plural(first)] || {}).kind];
      if (first !== "*" && (!K || (group && K.group !== group)))
        throw new PrintError(
          `the server doesn't have a resource type "${first}"${group ? ` in group "${group}"` : ""}`,
        );
      const g = K ? K.group : group;
      const full = (K ? K.plural : "*") + (sub ? "/" + sub : "");
      const same = list.find((r) => r.apiGroups[0] === g);
      if (!same) list.push({ verbs: all, apiGroups: [g], resources: [full] });
      else if (!same.resources.includes(full)) same.resources.push(full);
    }
    if (f["resource-name"]) for (const r of list) r.resourceNames = f["resource-name"];
    if (urls.length) list.push({ verbs: all, nonResourceURLs: urls });
    return list;
  }
  function subjects(x) {
    const { f } = x;
    const person = (kind) => (name) => ({ kind, apiGroup: RBAC, name });
    return (f.user || [])
      .map(person("User"))
      .concat((f.group || []).map(person("Group")))
      .concat(
        (f.serviceaccount || []).map((sa) => {
          const [ns, name, more] = sa.split(":");
          if (!ns || !name || more !== undefined) no("serviceaccount must be <namespace>:<name>");
          return { kind: "ServiceAccount", name, namespace: ns };
        }),
      );
  }
  const binding = (x, kind, name, role) => ({
    kind,
    apiVersion: RBAC + "/v1",
    metadata: { name },
    subjects: subjects(x),
    roleRef: { apiGroup: RBAC, kind: x.f.clusterrole ? "ClusterRole" : "Role", name: role },
  });

  /* ================================================================ services and ingresses */
  function tcpPorts(x, type) {
    return (x.f.tcp || []).map((text) => {
      const [first, second = first] = text.split(":");
      const port = number(first, "ParseUint");
      if (port > 65535) no(`strconv.ParseUint: parsing "${first}": value out of range`);
      const target = portOf(second);
      if (typeof target === "number" && (target > 65535 || (!target && second !== first)))
        no("must be between 1 and 65535, inclusive");
      return given({
        name: text.replace(/:/g, "-"),
        protocol: "TCP",
        port,
        targetPort: target,
        nodePort: type === "NodePort" && x.f["node-port"] ? x.f["node-port"] : undefined,
      });
    });
  }
  const service = (type) => ({
    use: `create ${type} service`,
    needs: type === "ExternalName" ? ["external-name"] : [],
    refused: `error: failed to create ${type} service: `,
    make(x, name) {
      const ports = tcpPorts(x, type);
      const ip = x.f.clusterip;
      if (!ports.length && ip !== "None" && type !== "ExternalName")
        no("at least one tcp port specifier must be provided");
      return {
        kind: "Service",
        apiVersion: "v1",
        metadata: { name, labels: { app: name } },
        spec: given({
          ports: ports.length ? ports : undefined,
          selector: { app: name },
          clusterIP: ip,
          type,
          externalName: x.f["external-name"],
        }),
        status: { loadBalancer: {} },
      };
    },
  });
  const RULE = /^([\w*\-.]*)(\/.*)=([\w-]+):([\w-]+)(?:,(tls)=?([\w-]+)?)?/;
  const backend = (name, port) => ({
    service: { name, port: /^\d+$/.test(port) ? { number: Number(port) } : { name: port } },
  });
  function ingress(x, name) {
    const { f } = x;
    const notes = {};
    for (const a of f.annotation || []) {
      const at = a.indexOf("=");
      if (at < 0) no(`annotation ${a} is invalid and should be in format key=[value]`);
      notes[a.slice(0, at)] = a.slice(at + 1);
    }
    if (!f["default-backend"] && !f.rule)
      no(
        "not enough information provided: every ingress has to either specify a default-backend (which catches all traffic) or a list of rules (which catch specific paths)",
      );
    const usual = f["default-backend"] && f["default-backend"].split(":");
    if (usual && usual.length !== 2) no("default-backend should be in format servicename:serviceport");
    /** @type {any[]} */
    const hosts = [];
    /** @type {any[]} */
    const tls = [];
    for (const text of f.rule || []) {
      const m = RULE.exec(text);
      if (!m) no(`rule ${text} is invalid and should be in format host/path=svcname:svcport[,tls[=secret]]`);
      const [, host, path, svc, port, safe, secretName] = m;
      let rule = hosts.find((h) => (h.host || "") === host);
      if (!rule) hosts.push((rule = Object.assign(host ? { host } : {}, { http: { paths: [] } })));
      const open = path.endsWith("*");
      rule.http.paths.push({
        path: open ? path.slice(0, -1) : path,
        pathType: open ? "Prefix" : "Exact",
        backend: backend(svc, port),
      });
      if (!safe) continue;
      const same = tls.find((t) => t.secretName === secretName);
      if (!same) tls.push(given({ hosts: host ? [host] : undefined, secretName }));
      else if (host && !(same.hosts || []).includes(host)) same.hosts = (same.hosts || []).concat(host);
    }
    return {
      kind: "Ingress",
      apiVersion: "networking.k8s.io/v1",
      metadata: given({ name, annotations: f.annotation ? byKey(notes) : undefined }),
      spec: given({
        ingressClassName: f.class,
        defaultBackend: usual ? backend(usual[0], usual[1]) : undefined,
        tls: tls.length ? tls : undefined,
        rules: hosts.length ? hosts : undefined,
      }),
      status: { loadBalancer: {} },
    };
  }

  /* ================================================================ kubectl create … */
  const selectorArg = (text) => {
    try {
      return selectorOf(text);
    } catch (e) {
      return no(`couldn't parse the selector string "${text}": ${e.message}`);
    }
  };
  const HEAD = "BEGIN CERTIFICATE";
  /** needs: the options that must be there; refused: how the words of the API server begin; make(x, name) → object. */
  const CREATE = {
    "namespace": {
      make: (x, name) => ({ kind: "Namespace", apiVersion: "v1", metadata: { name }, spec: {}, status: {} }),
    },
    "serviceaccount": {
      refused: "error: failed to create serviceaccount: ",
      make: (x, name) => ({ kind: "ServiceAccount", apiVersion: "v1", metadata: { name } }),
    },
    "configmap": {
      refused: "error: failed to create configmap: ",
      make(x, name) {
        const data = sources(x, "ConfigMap", name);
        const o = { kind: "ConfigMap", apiVersion: "v1", metadata: { name } };
        if (Object.keys(data).length) o.data = data;
        if (x.f["append-hash"]) o.metadata.name = `${name}-${hashOf(o)}`;
        return o;
      },
    },
    "secret generic": {
      refused: "error: failed to create secret ",
      make: (x, name) => secret(x, name, sources(x, "Secret", name), x.f.type),
    },
    "secret docker-registry": {
      refused: "error: failed to create secret ",
      make(x, name) {
        const { f } = x;
        const type = "kubernetes.io/dockerconfigjson";
        if (f["from-file"]) {
          const [file] = f["from-file"].map((s) => s.split("=").pop());
          return secret(x, name, { ".dockerconfigjson": x.file(file) }, type);
        }
        const [username, password, email] = ["username", "password", "email"].map((k) => f["docker-" + k]);
        const server = f["docker-server"] === undefined ? "https://index.docker.io/v1/" : f["docker-server"];
        if (!username || !password || !server)
          no(
            "either --from-file or the combination of --docker-username, --docker-password and --docker-server is required",
          );
        const auth = given({ username, password, email, auth: U.b64(`${username}:${password}`) });
        return secret(x, name, { ".dockerconfigjson": JSON.stringify({ auths: { [server]: auth } }) }, type);
      },
    },
    "secret tls": {
      refused: "error: failed to create secret ",
      make(x, name) {
        const { cert, key } = x.f;
        if (!cert || !key) no("key and cert must be specified");
        const [crt, pem] = [cert, key].map((file) =>
          x.file(file, file, (why) => no(`Cannot read file ${file}, open ${file}: ${why}`)),
        );
        if (!/-----BEGIN [A-Z ]+-----/.test(crt)) no("tls: failed to find any PEM data in certificate input");
        if (!crt.includes(HEAD))
          no(
            "tls: failed to find certificate PEM data in certificate input, but did find a private key; PEM inputs may have been switched",
          );
        if (!/-----BEGIN [A-Z ]+-----/.test(pem)) no("tls: failed to find any PEM data in key input");
        if (!/PRIVATE KEY-----/.test(pem))
          no("tls: found a certificate rather than a key in the PEM for the private key");
        return secret(x, name, { "tls.crt": crt, "tls.key": pem }, "kubernetes.io/tls");
      },
    },
    "deployment": {
      needs: ["image"],
      refused: "error: failed to create deployment: ",
      rest: true,
      make(x, name) {
        const { f } = x;
        if (f.image.length > 1 && x.rest.length) no("cannot specify multiple --image options and command");
        const labels = { app: name };
        return {
          kind: "Deployment",
          apiVersion: "apps/v1",
          metadata: { name, labels },
          spec: {
            replicas: f.replicas === undefined ? 1 : f.replicas,
            selector: { matchLabels: labels },
            template: {
              metadata: { labels },
              spec: {
                containers: f.image.map((image, i) =>
                  given({
                    name: boxName(image),
                    image: image || undefined,
                    command: !i && x.rest.length ? x.rest : undefined,
                    ports: !i && f.port > 0 ? [{ containerPort: f.port }] : undefined,
                    resources: {},
                  }),
                ),
              },
            },
            strategy: {},
          },
          status: {},
        };
      },
    },
    "job": {
      refused: "error: failed to create job: ",
      rest: true,
      make(x, name) {
        const { image, from } = x.f;
        if (!image === !from) no("either --image or --from must be specified");
        if (image)
          return {
            kind: "Job",
            apiVersion: "batch/v1",
            metadata: { name },
            spec: { template: jobPod(name, x, "Never") },
            status: {},
          };
        const cron = x.one(from.includes("/") ? from : "cronjob/" + from);
        if (cron.kind !== "CronJob") no(`unknown object type *${KINDS[cron.kind].version}.${cron.kind}`);
        const { metadata: md = {}, spec } = cron.spec.jobTemplate;
        return {
          kind: "Job",
          apiVersion: "batch/v1",
          metadata: given({
            name,
            labels: md.labels,
            annotations: Object.assign({}, md.annotations, { "cronjob.kubernetes.io/instantiate": "manual" }),
            ownerReferences: [
              {
                apiVersion: "batch/v1",
                kind: "CronJob",
                name: cron.metadata.name,
                uid: cron.metadata.uid,
                controller: true,
              },
            ],
          }),
          spec: U.clone(spec),
          status: {},
        };
      },
    },
    "cronjob": {
      needs: ["image", "schedule"],
      refused: "error: failed to create cronjob: ",
      rest: true,
      make: (x, name) => ({
        kind: "CronJob",
        apiVersion: "batch/v1",
        metadata: { name },
        spec: {
          schedule: x.f.schedule,
          jobTemplate: { metadata: { name }, spec: { template: jobPod(name, x, x.f.restart || "OnFailure") } },
        },
        status: {},
      }),
    },
    "ingress": { refused: "error: failed to create ingress: ", make: ingress },
    "role": {
      make: (x, name) => ({
        kind: "Role",
        apiVersion: RBAC + "/v1",
        metadata: { name },
        rules: rules(x, false),
      }),
    },
    "clusterrole": {
      make(x, name) {
        const { f } = x;
        const o = { kind: "ClusterRole", apiVersion: RBAC + "/v1", metadata: { name } };
        if (!f["aggregation-rule"]) return Object.assign(o, { rules: rules(x, true) });
        if (f.verb || f.resource || f["resource-name"] || f["non-resource-url"])
          no("aggregation rule must be specified without nonResourceURLs, verbs, resources or resourceNames");
        const matchLabels = Object.fromEntries(f["aggregation-rule"].split(",").map((kv) => kv.split("=")));
        return Object.assign(o, { rules: null, aggregationRule: { clusterRoleSelectors: [{ matchLabels }] } });
      },
    },
    "rolebinding": {
      refused: "error: failed to create rolebinding: ",
      make(x, name) {
        if (!x.f.role === !x.f.clusterrole) no("exactly one of clusterrole or role must be specified");
        return binding(x, "RoleBinding", name, x.f.clusterrole || x.f.role);
      },
    },
    "clusterrolebinding": {
      needs: ["clusterrole"],
      refused: "error: failed to create clusterrolebinding: ",
      make: (x, name) => binding(x, "ClusterRoleBinding", name, x.f.clusterrole),
    },
    "quota": {
      refused: "error: failed to create quota: ",
      make(x, name) {
        const hard = {};
        for (const part of x.f.hard ? x.f.hard.split(",") : []) {
          const [k, v, more] = part.split("=");
          if (!v || more !== undefined) no(`Invalid argument syntax ${part}, expected <resource>=<value>`);
          if (!AMOUNT.test(v))
            no("quantities must match the regular expression '^([+-]?[0-9.]+)([eEinumkKMGTP]*[-+]?[0-9]*)$'");
          hard[k] = amountOf(v);
        }
        return {
          kind: "ResourceQuota",
          apiVersion: "v1",
          metadata: { name },
          spec: given({
            hard: x.f.hard ? byKey(hard) : undefined,
            scopes: x.f.scopes ? x.f.scopes.split(",") : undefined,
          }),
          status: {},
        };
      },
    },
    "poddisruptionbudget": {
      refused: "error: failed to create poddisruptionbudgets: ",
      make(x, name) {
        const { selector, "min-available": min, "max-unavailable": max } = x.f;
        if (!selector) no("a selector must be specified");
        if (!min && !max) no("one of min-available or max-unavailable must be specified");
        if (min && max) no("min-available and max-unavailable cannot be both specified");
        return {
          kind: "PodDisruptionBudget",
          apiVersion: "policy/v1",
          metadata: { name },
          spec: given({
            minAvailable: min && portOf(min),
            selector: selectorArg(selector),
            maxUnavailable: max && portOf(max),
          }),
          status: { disruptionsAllowed: 0, currentHealthy: 0, desiredHealthy: 0, expectedPods: 0 },
        };
      },
    },
    "priorityclass": {
      refused: "error: failed to create priorityclass: ",
      make: (x, name) =>
        given({
          kind: "PriorityClass",
          apiVersion: "scheduling.k8s.io/v1",
          metadata: { name },
          value: x.f.value || 0,
          globalDefault: x.f["global-default"] || undefined,
          description: x.f.description,
          preemptionPolicy: x.f["preemption-policy"] || "PreemptLowerPriority",
        }),
    },
    "service clusterip": service("ClusterIP"),
    "service nodeport": service("NodePort"),
    "service loadbalancer": service("LoadBalancer"),
    "service externalname": service("ExternalName"),
  };

  /* ================================================================ expose, autoscale */
  const template = (o) => ((o.spec || {}).template || {}).spec || o.spec || {};
  /** The service that shows an object to others. */
  function exposed(x, o) {
    const { f } = x;
    const K = KINDS[o.kind];
    if (!/^(Service|Pod|Deployment|ReplicaSet|ReplicationController)$/.test(o.kind))
      no(`cannot expose a ${o.kind}${K.group ? "." + K.group : ""}`);
    const unknown = (why) => no(`couldn't retrieve selectors via --selector flag or introspection: ${why}`);
    const sel = o.kind === "Service" ? { matchLabels: o.spec.selector } : (o.spec || {}).selector;
    let { selector } = f;
    if (selector) selector = selectorArg(selector).matchLabels;
    else if (o.kind === "Pod")
      selector = Object.keys(o.metadata.labels || {}).length
        ? o.metadata.labels
        : unknown("the pod has no labels and cannot be exposed");
    else if (!sel || !Object.keys(sel.matchLabels || {}).length)
      unknown(
        o.kind === "Service"
          ? "the service has no pod selector set"
          : "invalid deployment: no selectors, therefore cannot be exposed",
      );
    else if ((sel.matchExpressions || []).length)
      unknown(
        `couldn't convert expressions - "[${sel.matchExpressions
          .map((e) => `{Key:${e.key} Operator:${e.operator} Values:[${(e.values || []).join(" ")}]}`)
          .join(" ")}]" to map-based selector format`,
      );
    else selector = sel.matchLabels;
    const open =
      o.kind === "Service"
        ? (o.spec.ports || []).map((p) => ({ containerPort: p.port, protocol: p.protocol }))
        : (template(o).containers || []).flatMap((c) => c.ports || []);
    const ports = f.port ? f.port.split(",") : open.map((p) => String(p.containerPort));
    if (!ports.length) no("couldn't find port via --port flag or introspection");
    const target = f["target-port"];
    return {
      kind: "Service",
      apiVersion: "v1",
      metadata: given({
        name: f.name || o.metadata.name.slice(0, 63),
        labels: f.labels
          ? byKey(Object.fromEntries(f.labels.split(",").map((l) => l.split("="))))
          : Object.keys(o.metadata.labels || {}).length
            ? byKey(o.metadata.labels)
            : undefined,
      }),
      spec: given({
        ports: ports.map((p, i) => {
          const port = number(p);
          const known = open.find((c) => c.containerPort === port);
          return given({
            name: ports.length > 1 ? `port-${i + 1}` : undefined,
            protocol: f.protocol || (known && known.protocol) || "TCP",
            port,
            targetPort: target ? portOf(target) : port,
          });
        }),
        selector: byKey(selector),
        clusterIP: f["cluster-ip"],
        type: f.type,
        externalIPs: f["external-ip"] ? [f["external-ip"]] : undefined,
        sessionAffinity: f["session-affinity"],
        loadBalancerIP: f["load-balancer-ip"],
      }),
      status: { loadBalancer: {} },
    };
  }
  /** What --cpu=80% or --memory=100Mi asks for. */
  const metric = (name, text) => {
    const [, share] = /^(\d+)%$/.exec(text) || [];
    if (!share && !AMOUNT.test(text)) no(`invalid resource ${name} value: ${text}`);
    return {
      type: "Resource",
      resource: {
        name,
        target: share
          ? { type: "Utilization", averageUtilization: Number(share) }
          : { type: "AverageValue", averageValue: amountOf(text) },
      },
    };
  };
  function autoscaler(x, o) {
    const { f } = x;
    const K = KINDS[o.kind];
    if (!/^(Deployment|ReplicaSet|StatefulSet|ReplicationController)$/.test(o.kind))
      no(
        `cannot autoscale a ${o.kind}${K.group ? "." + K.group : ""}: could not find scale subresource for ${K.group}/${K.version}, Resource=${K.plural} in discovery information`,
      );
    const cpu = f.cpu || (f["cpu-percent"] > 0 ? f["cpu-percent"] + "%" : "");
    const metrics = [cpu && metric("cpu", cpu), f.memory && metric("memory", f.memory)].filter(Boolean);
    return {
      kind: "HorizontalPodAutoscaler",
      apiVersion: "autoscaling/v2",
      metadata: { name: f.name || o.metadata.name },
      spec: given({
        scaleTargetRef: { kind: o.kind, name: o.metadata.name, apiVersion: o.apiVersion },
        minReplicas: f.min > 0 ? f.min : undefined,
        maxReplicas: f.max,
        metrics: metrics.length ? metrics : undefined,
      }),
      status: { desiredReplicas: 0, currentMetrics: null },
    };
  }

  IG.kubeMake = { CREATE, pod, exposed, autoscaler, hashOf, byKey, given, selectorArg, no, nameProblem };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
