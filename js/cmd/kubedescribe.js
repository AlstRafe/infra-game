/* kubectl describe: every kind as k8s.io/kubectl/pkg/describe writes it. Lines are made with tabs, IG.kubePrint.tabs
 * turns them into columns. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const { KINDS } = IG.kinds;
  const { tabs, ago, moments, pairs, selector, modes, none, balancers, roles, goText } = IG.kubePrint;
  const { amount, amountText } = IG.policy;

  /** Sat, 26 Dec 2026 13:09:21 +0000 */
  const date = (t) => (t ? new Date(t).toUTCString() : "Mon, 01 Jan 0001 00:00:00 GMT").replace("GMT", "+0000");
  const True = (b) => (b ? "True" : "False");
  const LAST = "kubectl.kubernetes.io/last-applied-configuration";
  const sum = (list, f) => list.reduce((s, x) => s + f(x), 0);

  /** The text of one description. x: {cl, now, events}. */
  class Page {
    constructor(x) {
      this.x = x;
      this.text = "";
    }
    w(level, text) {
      this.text += "  ".repeat(level) + text + "\n";
    }
    /** A title and its lines: the first beside it, the others below that. */
    lines(title, list, lead = "") {
      if (!list.length) return this.w(0, `${lead}${title}:\t<none>`);
      return list.forEach((l, i) => this.w(0, `${lead}${i ? "" : title + ":"}\t${l}`));
    }
    labels(title, map, lead) {
      this.lines(
        title,
        Object.keys(map || {})
          .sort()
          .map((k) => `${k}=${map[k]}`),
        lead,
      );
    }
    annotations(title, map) {
      const out = [];
      for (const k of Object.keys(map || {}).sort()) {
        if (k === LAST) continue;
        const v = String(map[k]).replace(/\n$/, "");
        if (v.length + k.length + 2 > 140 || v.includes("\n"))
          out.push(k + ":", ...v.split("\n").map((l) => "  " + (l.length > 138 ? l.slice(0, 138) + "..." : l)));
        else out.push(`${k}: ${v}`);
      }
      this.lines(title, out);
    }
    /** Name, namespace, labels and annotations: how most descriptions begin. */
    head(o, ns = true) {
      this.w(0, `Name:\t${o.metadata.name}`);
      if (ns && o.metadata.namespace) this.w(0, `Namespace:\t${o.metadata.namespace}`);
      this.labels("Labels", o.metadata.labels);
      this.annotations("Annotations", o.metadata.annotations);
    }
    owner(o) {
      const by = (o.metadata.ownerReferences || []).find((r) => r.controller);
      if (by) this.w(0, `Controlled By:\t${by.kind}/${by.name}`);
    }
    age(t) {
      return ago(this.x.now - Date.parse(t));
    }
    status(o, phase) {
      const at = o.metadata.deletionTimestamp;
      this.w(0, at ? `Status:\tTerminating (lasts ${this.age(at)})` : `Status:\t${phase}`);
    }
    events() {
      const { events } = this.x;
      if (!events) return;
      if (!events.length) return void this.w(0, "Events:\t<none>");
      this.w(0, "Events:");
      this.w(1, "Type\tReason\tAge\tFrom\tMessage");
      this.w(1, "----\t------\t----\t----\t-------");
      for (const e of events) {
        const { first, last, count } = moments(e);
        const since = (t) => ago(this.x.now - t);
        const when = count > 1 ? `${since(last)} (x${count} over ${since(first)})` : since(first);
        const on = (e.involvedObject || {}).fieldPath;
        const from = (e.source || {}).component || e.reportingComponent;
        this.w(1, [e.type, e.reason, when, from, (on ? on + ": " : "") + (e.message || "").trim()].join("\t"));
      }
    }
    /** Conditions with their times and messages, as nodes and claims have them. */
    conditions(list, probe) {
      this.w(0, "Conditions:");
      this.w(1, `Type\tStatus\t${probe}\tLastTransitionTime\tReason\tMessage`);
      this.w(1, `----\t------\t-----------------\t------------------\t------\t-------`);
      for (const c of list) {
        const at = [c.lastHeartbeatTime || c.lastProbeTime, c.lastTransitionTime].map((t) => date(t) + " ");
        this.w(1, [c.type + " ", c.status + " ", ...at, (c.reason || "") + " ", c.message || ""].join("\t"));
      }
    }
    /** Conditions of a controller: type, status and reason. */
    reasons(list) {
      if (!list || !list.length) return;
      this.w(0, "Conditions:");
      this.w(1, "Type\tStatus\tReason");
      this.w(1, "----\t------\t------");
      for (const c of list) this.w(1, `${c.type} \t${c.status}\t${c.reason || ""}`);
    }

    /* ============================================================== pods */
    /** The containers of a pod or of a template (lead: two spaces more). statuses: null for a template. */
    containers(title, list, statuses, lead = "", spec = null) {
      this.w(0, `${lead}${title}:${list.length ? "" : " <none>"}`);
      for (const c of list) {
        const st = (statuses || []).find((s) => s.name === c.name);
        this.w(1, `${lead ? " " : ""}${c.name}:`);
        if (st) this.w(2, `Container ID:\t${st.containerID || ""}`);
        this.w(2, `Image:\t${c.image || ""}`);
        if (st) this.w(2, `Image ID:\t${st.imageID || ""}`);
        const all = c.ports || [];
        const ports = (key) =>
          all.map((p) => `${p[key] || 0}/${p.protocol || "TCP"}${p.name ? ` (${p.name})` : ""}`).join(", ");
        const s = all.length > 1 ? "s" : "";
        this.w(2, `Port${s}:\t${none(ports("containerPort"))}`);
        this.w(2, `Host Port${s}:\t${none(ports("hostPort"))}`);
        const seccomp = ((c.securityContext || {}).seccompProfile || {}).type;
        if (seccomp) this.w(2, `SeccompProfile:\t${seccomp}`);
        for (const [name, words] of [
          ["Command", c.command],
          ["Args", c.args],
        ]) {
          if (!words || !words.length) continue;
          this.w(2, `${name}:`);
          for (const l of words.flatMap((x) => String(x).split("\n"))) this.w(3, l);
        }
        if (st) this.state(st);
        this.resources(c.resources, 2);
        for (const [name, key] of [
          ["Liveness", "livenessProbe"],
          ["Readiness", "readinessProbe"],
          ["Startup", "startupProbe"],
        ])
          if (c[key]) this.w(2, `${name}:\t${probe(c[key])}`);
        this.environment(c, spec);
        const mounts = (c.volumeMounts || []).slice().sort((a, b) => (a.mountPath < b.mountPath ? -1 : 1));
        this.w(2, `Mounts:${mounts.length ? "" : "\t<none>"}`);
        for (const m of mounts) {
          const how = (m.readOnly ? "ro" : "rw") + (m.subPath ? `,path=${JSON.stringify(m.subPath)}` : "");
          this.w(3, `${m.mountPath} from ${m.name} (${how})`);
        }
      }
    }
    state(st) {
      const show = (title, s) => {
        const { running, terminated: t, waiting = {} } = s || {};
        if (running) {
          this.w(2, `${title}:\tRunning`);
          return this.w(3, `Started:\t${date(running.startedAt)}`);
        }
        if (!t) {
          this.w(2, `${title}:\tWaiting`);
          return waiting.reason && this.w(3, `Reason:\t${waiting.reason}`);
        }
        this.w(2, `${title}:\tTerminated`);
        if (t.reason) this.w(3, `Reason:\t${t.reason}`);
        if (t.message) this.w(3, `Message:\t${t.message}`);
        this.w(3, `Exit Code:\t${t.exitCode}`);
        if (t.signal) this.w(3, `Signal:\t${t.signal}`);
        this.w(3, `Started:\t${date(t.startedAt)}`);
        return this.w(3, `Finished:\t${date(t.finishedAt)}`);
      };
      show("State", st.state);
      if ((st.lastState || {}).terminated) show("Last State", st.lastState);
      this.w(2, `Ready:\t${True(st.ready)}`);
      this.w(2, `Restart Count:\t${st.restartCount || 0}`);
    }
    resources(r, level) {
      for (const [title, key] of [
        ["Limits", "limits"],
        ["Requests", "requests"],
      ]) {
        const names = Object.keys((r || {})[key] || {}).sort();
        if (names.length) this.w(level, title + ":");
        for (const n of names) this.w(level + 1, `${n}:\t${r[key][n]}`);
      }
    }
    environment(c, pod) {
      if (c.envFrom && c.envFrom.length) {
        this.w(2, "Environment Variables from:");
        for (const e of c.envFrom) {
          const ref = e.configMapRef || e.secretRef || {};
          const kind = e.configMapRef ? "ConfigMap" : "Secret";
          this.w(3, `${ref.name}\t${kind}${e.prefix ? ` with prefix '${e.prefix}'` : ""}\tOptional: ${!!ref.optional}`);
        }
      }
      const env = c.env || [];
      this.w(2, `Environment:${env.length ? "" : "\t<none>"}`);
      for (const e of env) {
        const from = e.valueFrom;
        if (!from) {
          const [first, ...more] = String(e.value === undefined ? "" : e.value).split("\n");
          this.w(3, `${e.name}:\t${first}`);
          for (const l of more) this.w(3, `\t${l}`);
        } else if (from.fieldRef) {
          const path = from.fieldRef.fieldPath;
          this.w(3, `${e.name}:\t${pod ? fieldOf(pod, path) : ""} (${from.fieldRef.apiVersion || "v1"}:${path})`);
        } else if (from.resourceFieldRef) {
          const { resource } = from.resourceFieldRef;
          const [part, name] = resource.split(".");
          const has = ((c.resources || {})[part] || {})[name];
          const n = has === undefined ? 0 : amount(has, name) / (name === "cpu" ? 1000 : 1);
          const v = !n && part === "limits" ? "node allocatable" : Math.ceil(n);
          this.w(3, `${e.name}:\t${v} (${resource})`);
        } else if (from.secretKeyRef || from.configMapKeyRef) {
          const r = from.secretKeyRef || from.configMapKeyRef;
          const where = from.secretKeyRef ? "in secret" : "of config map";
          this.w(3, `${e.name}:\t<set to the key '${r.key}' ${where} '${r.name}'>\tOptional: ${!!r.optional}`);
        }
      }
    }
    volumes(list, lead = "") {
      if (!list || !list.length) return void this.w(0, `${lead}Volumes:\t<none>`);
      this.w(0, `${lead}Volumes:`);
      for (const v of list) {
        this.w(1, `${lead ? " " : ""}${v.name}:`);
        this.volume(v);
      }
    }
    /** What a volume is made of: a volume of a pod, or a persistent volume. */
    volume(v) {
      const say = (type, rows = []) => {
        this.w(2, `Type:\t${type}`);
        for (const [k, x] of rows) this.w(2, `${k}:\t${x}`);
      };
      const {
        hostPath: h,
        emptyDir: e,
        secret: s,
        configMap: c,
        projected,
        nfs,
        csi,
        local,
        image,
        downwardAPI: d,
      } = v;
      const claim = v.persistentVolumeClaim;
      if (h)
        return say("HostPath (bare host directory volume)", [
          ["Path", h.path],
          ["HostPathType", h.type === undefined ? "<none>" : h.type],
        ]);
      if (e)
        return say("EmptyDir (a temporary directory that shares a pod's lifetime)", [
          ["Medium", e.medium || ""],
          ["SizeLimit", e.sizeLimit || "<unset>"],
        ]);
      if (s)
        return say("Secret (a volume populated by a Secret)", [
          ["SecretName", s.secretName],
          ["Optional", !!s.optional],
        ]);
      if (c)
        return say("ConfigMap (a volume populated by a ConfigMap)", [
          ["Name", c.name],
          ["Optional", !!c.optional],
        ]);
      if (claim)
        return say("PersistentVolumeClaim (a reference to a PersistentVolumeClaim in the same namespace)", [
          ["ClaimName", claim.claimName],
          ["ReadOnly", !!claim.readOnly],
        ]);
      if (projected)
        return say(
          "Projected (a volume that contains injected data from multiple sources)",
          (projected.sources || []).flatMap((p) => {
            if (p.secret)
              return [
                ["SecretName", p.secret.name],
                ["Optional", !!p.secret.optional],
              ];
            if (p.downwardAPI) return [["DownwardAPI", true]];
            if (p.configMap)
              return [
                ["ConfigMapName", p.configMap.name],
                ["Optional", !!p.configMap.optional],
              ];
            return p.serviceAccountToken
              ? [["TokenExpirationSeconds", p.serviceAccountToken.expirationSeconds || 3600]]
              : [];
          }),
        );
      if (nfs)
        return say("NFS (an NFS mount that lasts the lifetime of a pod)", [
          ["Server", nfs.server],
          ["Path", nfs.path],
          ["ReadOnly", !!nfs.readOnly],
        ]);
      if (csi) {
        say(
          "CSI (a Container Storage Interface (CSI) volume source)",
          [
            ["Driver", csi.driver],
            ["FSType", csi.fsType || ""],
          ].concat(csi.volumeHandle ? [["VolumeHandle", csi.volumeHandle]] : [], [["ReadOnly", !!csi.readOnly]]),
        );
        const more = Object.entries(csi.volumeAttributes || {}).sort();
        if (!more.length) return this.w(2, "VolumeAttributes:\t<none>");
        return more.forEach(([k, x], i) => this.w(2, `${i ? "" : "VolumeAttributes:"}\t${k}=${x}`));
      }
      if (local)
        return say("LocalVolume (a persistent volume backed by local storage on a node)", [["Path", local.path]]);
      if (image)
        return say("Image (a container image or OCI artifact)", [
          ["Reference", image.reference],
          ["PullPolicy", image.pullPolicy || ""],
        ]);
      if (d) {
        say("DownwardAPI (a volume populated by information about the pod)");
        this.w(2, "Items:");
        for (const i of d.items || [])
          this.w(3, `${i.fieldRef ? i.fieldRef.fieldPath : i.resourceFieldRef.resource} -> ${i.path}`);
        return undefined;
      }
      if (v.ephemeral) {
        say("EphemeralVolume (an inline specification for a volume that gets created and deleted with the pod)");
        return this.claim({ metadata: {}, status: {}, spec: v.ephemeral.volumeClaimTemplate.spec }, false);
      }
      return this.w(2, "<unknown>");
    }
    tolerations(title, list) {
      const all = (list || []).slice().sort((a, b) => ((a.key || "") < (b.key || "") ? -1 : 1));
      this.lines(
        title,
        all.map((t) => {
          const every = t.operator === "Exists" && !t.value;
          const what = `${t.key || ""}${t.value ? "=" + t.value : ""}${t.effect ? ":" + t.effect : ""}`;
          const how = every ? (what ? " " : "") + "op=Exists" : "";
          return what + how + (t.tolerationSeconds === undefined ? "" : ` for ${t.tolerationSeconds}s`);
        }),
      );
    }
    spread(list, lead = "") {
      const all = (list || []).slice().sort((a, b) => (a.topologyKey < b.topologyKey ? -1 : 1));
      if (all.length)
        this.lines(
          "Topology Spread Constraints",
          all.map(
            (t) =>
              `${t.topologyKey}:${t.whenUnsatisfiable} when max skew ${t.maxSkew} is exceeded${t.labelSelector ? ` for selector ${selector(t.labelSelector)}` : ""}`,
          ),
          lead,
        );
    }
    template(t) {
      const { spec, metadata: m = {} } = t;
      this.w(0, "Pod Template:");
      this.labels("  Labels", m.labels);
      if (Object.keys(m.annotations || {}).length) this.annotations("  Annotations", m.annotations);
      if (spec.serviceAccountName) this.w(0, `  Service Account:\t${spec.serviceAccountName}`);
      if ((spec.initContainers || []).length) this.containers("Init Containers", spec.initContainers, null, "  ");
      this.containers("Containers", spec.containers || [], null, "  ");
      this.volumes(spec.volumes, "  ");
      this.spread(spec.topologySpreadConstraints, "  ");
      if (spec.priorityClassName) this.w(0, `  Priority Class Name:\t${spec.priorityClassName}`);
      this.labels("  Node-Selectors", spec.nodeSelector);
      this.tolerations("  Tolerations", spec.tolerations);
    }
    /** 2 Running / 1 Waiting / 0 Succeeded / 0 Failed */
    phases(o, title = "Pods Status") {
      const { cl } = this.x;
      const mine = cl
        .every("Pod", o.metadata.namespace)
        .filter((p) =>
          (p.metadata.ownerReferences || []).some(
            (r) => r.controller && r.kind === o.kind && r.name === o.metadata.name,
          ),
        );
      const n = (phase) => mine.filter((p) => p.status.phase === phase).length;
      this.w(
        0,
        `${title}:\t${n("Running")} Running / ${n("Pending")} Waiting / ${n("Succeeded")} Succeeded / ${n("Failed")} Failed`,
      );
    }
    claim(o, full = true) {
      const { spec, status = {}, metadata: m } = o;
      if (full) {
        this.w(0, `Name:\t${m.name}`);
        this.w(0, `Namespace:\t${m.namespace}`);
      }
      this.w(0, `StorageClass:\t${spec.storageClassName || ""}`);
      if (full) this.status(o, status.phase);
      this.w(0, `Volume:\t${spec.volumeName || ""}`);
      this.labels("Labels", m.labels);
      this.annotations("Annotations", m.annotations);
      if (full) this.w(0, `Finalizers:\t[${(m.finalizers || []).join(" ")}]`);
      const bound = !!spec.volumeName;
      this.w(0, `Capacity:\t${bound ? (status.capacity || {}).storage || "0" : ""}`);
      this.w(0, `Access Modes:\t${bound ? modes(status.accessModes) : ""}`);
      if (spec.volumeMode) this.w(0, `VolumeMode:\t${spec.volumeMode}`);
      if (spec.dataSource) {
        this.w(0, "DataSource:");
        if (spec.dataSource.apiGroup) this.w(1, `APIGroup:\t${spec.dataSource.apiGroup}`);
        this.w(1, `Kind:\t${spec.dataSource.kind}`);
        this.w(1, `Name:\t${spec.dataSource.name}`);
      }
    }
  }

  function probe(p) {
    const how = `delay=${p.initialDelaySeconds || 0}s timeout=${p.timeoutSeconds || 1}s period=${p.periodSeconds || 10}s successThreshold=${p.successThreshold || 1} failureThreshold=${p.failureThreshold || 3}`;
    if (p.exec) return `exec [${(p.exec.command || []).join(" ")}] ${how}`;
    if (p.httpGet) {
      const { scheme = "HTTP", host = "", port, path = "" } = p.httpGet;
      return `http-get ${scheme.toLowerCase()}://${host}:${port}${path && !path.startsWith("/") ? "/" : ""}${path} ${how}`;
    }
    if (p.tcpSocket) return `tcp-socket ${p.tcpSocket.host || ""}:${p.tcpSocket.port} ${how}`;
    if (p.grpc) return `grpc <pod>:${p.grpc.port} ${p.grpc.service || ""} ${how}`;
    return `unknown ${how}`;
  }
  /** What kubectl can say about a field of the pod itself: its name and namespace, "" for all others. */
  const fieldOf = (o, path) => (/^metadata\.(name|namespace)$/.test(path) ? o.metadata[path.slice(9)] : "");
  /** The first three addresses behind the port of a service: "" when none is ready. */
  function addresses(x, svc, name) {
    const list = x.cl
      .every("EndpointSlice", svc.metadata.namespace)
      .filter((s) => (s.metadata.labels || {})["kubernetes.io/service-name"] === svc.metadata.name);
    if (!list.length) return "<none>";
    const all = list.flatMap((s) => {
      const ready = (s.endpoints || []).filter((e) => (e.conditions || {}).ready !== false);
      if (!(s.ports || []).length) return ready.map((e) => e.addresses[0]);
      return s.ports
        .filter((p) => (p.name || "") === name)
        .flatMap((p) => ready.map((e) => `${e.addresses[0]}:${p.port}`));
    });
    return IG.kubePrint.few(all);
  }
  function backend(x, ns, b) {
    if (b.resource)
      return `APIGroup: ${b.resource.apiGroup || "<none>"}, Kind: ${b.resource.kind}, Name: ${b.resource.name}`;
    const { name, port = {} } = b.service;
    const label = `${name}:${port.number || port.name || ""}`;
    const svc = x.cl.object("Service", ns, name);
    if (!svc) return `${label} (<error: services "${name}" not found>)`;
    const sp = (svc.spec.ports || []).find((p) => (port.number ? p.port === port.number : p.name === port.name));
    return `${label} (${addresses(x, svc, (sp && sp.name) || "")})`;
  }
  const quantity = (n, name) => (n ? amountText(n, name) : "0");
  const share = (n, of) => (of ? Math.trunc((n / of) * 100) : 0);

  /* ================================================================ the kinds */
  const ruleRows = (o) => {
    /** @type {any[]} */
    const list = [];
    for (const r of o.rules || []) {
      if (r.nonResourceURLs) {
        for (const u of r.nonResourceURLs)
          list.push({ verbs: r.verbs, groups: [], resources: [], names: [], urls: [u] });
        continue;
      }
      for (const g of r.apiGroups || [""])
        for (const res of r.resources || [])
          for (const n of r.resourceNames && r.resourceNames.length ? r.resourceNames : [null]) {
            const same = list.find(
              (l) => l.groups[0] === g && l.resources[0] === res && (l.names[0] || null) === n && !l.urls.length,
            );
            if (same) same.verbs = same.verbs.concat(r.verbs);
            else list.push({ verbs: r.verbs, groups: [g], resources: [res], names: n ? [n] : [], urls: [] });
          }
    }
    const text = (l) =>
      `Verbs:[${l.verbs.join(" ")}],APIGroups:[${l.groups.join(" ")}],Resources:[${l.resources.join(" ")}],ResourceNames:[${l.names.join(" ")}],NonResourceURLs:[${l.urls.join(" ")}],`;
    return list
      .sort((a, b) => (text(a) < text(b) ? -1 : text(a) > text(b) ? 1 : 0))
      .map((l) => {
        const [res = ""] = l.resources;
        const [first, ...sub] = res.split("/");
        const name = res && first + (l.groups[0] ? "." + l.groups[0] : "") + (sub.length ? "/" + sub.join("/") : "");
        return [name, `[${l.urls.join(" ")}]`, `[${l.names.join(" ")}]`, `[${l.verbs.join(" ")}]`].join("\t");
      });
  };
  const role = (p, o) => {
    p.head(o, false);
    p.w(0, "PolicyRule:");
    p.w(1, "Resources\tNon-Resource URLs\tResource Names\tVerbs");
    p.w(1, "---------\t-----------------\t--------------\t-----");
    for (const r of ruleRows(o)) p.w(1, r);
  };
  const binding = (p, o) => {
    p.head(o, false);
    p.w(0, "Role:");
    p.w(1, `Kind:\t${o.roleRef.kind}`);
    p.w(1, `Name:\t${o.roleRef.name}`);
    p.w(0, "Subjects:");
    p.w(1, "Kind\tName\tNamespace");
    p.w(1, "----\t----\t---------");
    for (const s of o.subjects || []) p.w(1, `${s.kind}\t${s.name}\t${s.namespace || ""}`);
  };
  const quotaRows = (p, q, level) => {
    const { hard = q.spec.hard || {}, used = {} } = q.status || {};
    for (const k of Object.keys(hard).sort()) p.w(level, `${k}\t${used[k] === undefined ? 0 : used[k]}\t${hard[k]}`);
  };
  const limitRows = (p, o, lead) => {
    for (const l of o.spec.limits || []) {
      const names = new Set(
        ["max", "min", "default", "defaultRequest", "maxLimitRequestRatio"].flatMap((k) => Object.keys(l[k] || {})),
      );
      const of = (k, n) => (l[k] && l[k][n] !== undefined ? l[k][n] : "-");
      for (const n of [...names].sort())
        p.w(
          0,
          lead +
            [
              l.type,
              n,
              of("min", n),
              of("max", n),
              of("defaultRequest", n),
              of("default", n),
              of("maxLimitRequestRatio", n),
            ].join("\t"),
        );
    }
  };
  const LIMITS = "Type\tResource\tMin\tMax\tDefault Request\tDefault Limit\tMax Limit/Request Ratio";
  const LIMITS2 = "----\t--------\t---\t---\t---------------\t-------------\t-----------------------";
  /** One side of a network policy. */
  function traffic(p, rules, from) {
    const lead = "    ";
    const w = (t) => p.w(0, lead + t);
    if (!rules || !rules.length)
      return w(`<none> (Selected pods are isolated for ${from ? "ingress" : "egress"} connectivity)`);
    return rules.forEach((r, i) => {
      if (!(r.ports || []).length) w("To Port: <any> (traffic allowed to all ports)");
      for (const x of r.ports || []) w(`To Port: ${x.port === undefined ? "<nil>" : x.port}/${x.protocol || "TCP"}`);
      const peers = (from ? r.from : r.to) || [];
      const word = from ? "From" : "To";
      if (!peers.length) w(`${word}: <any> (traffic not restricted by ${from ? "source" : "destination"})`);
      for (const y of peers) {
        w(`${word}:`);
        if (y.ipBlock) {
          w("  IPBlock:");
          w(`    CIDR: ${y.ipBlock.cidr}`);
          w(`    Except: ${(y.ipBlock.except || []).join(", ")}`);
          continue;
        }
        if (y.namespaceSelector) w(`  NamespaceSelector: ${selector(y.namespaceSelector)}`);
        if (y.podSelector) w(`  PodSelector: ${selector(y.podSelector)}`);
      }
      if (i < rules.length - 1) w("----------");
    });
  }

  /** @type {Object<string, (p: Page, o: any) => void>} */
  const DESCRIBE = {
    Pod(p, o) {
      const { spec, status: st = {} } = o;
      p.w(0, `Name:\t${o.metadata.name}`);
      p.w(0, `Namespace:\t${o.metadata.namespace}`);
      if (spec.priority !== undefined) p.w(0, `Priority:\t${spec.priority}`);
      if (spec.priorityClassName) p.w(0, `Priority Class Name:\t${spec.priorityClassName}`);
      if (spec.runtimeClassName) p.w(0, `Runtime Class Name:\t${spec.runtimeClassName}`);
      if (spec.serviceAccountName) p.w(0, `Service Account:\t${spec.serviceAccountName}`);
      p.w(0, `Node:\t${spec.nodeName ? `${spec.nodeName}/${st.hostIP || ""}` : "<none>"}`);
      if (st.startTime) p.w(0, `Start Time:\t${date(st.startTime)}`);
      p.labels("Labels", o.metadata.labels);
      p.annotations("Annotations", o.metadata.annotations);
      const gone = o.metadata.deletionTimestamp;
      if (gone && !/^(Failed|Succeeded)$/.test(st.phase)) {
        p.w(0, `Status:\tTerminating (lasts ${p.age(gone)})`);
        p.w(0, `Termination Grace Period:\t${o.metadata.deletionGracePeriodSeconds}s`);
      } else p.w(0, `Status:\t${st.phase}`);
      if (st.reason) p.w(0, `Reason:\t${st.reason}`);
      if (st.message) p.w(0, `Message:\t${st.message}`);
      const seccomp = ((spec.securityContext || {}).seccompProfile || {}).type;
      if (seccomp) p.w(0, `SeccompProfile:\t${seccomp}`);
      p.w(0, `IP:\t${st.podIP || ""}`);
      if ((st.podIPs || []).length) {
        p.w(0, "IPs:");
        for (const i of st.podIPs) p.w(1, `IP:\t${i.ip}`);
      } else p.w(0, "IPs:\t<none>");
      p.owner(o);
      if ((spec.initContainers || []).length)
        p.containers("Init Containers", spec.initContainers, st.initContainerStatuses, "", o);
      p.containers("Containers", spec.containers, st.containerStatuses, "", o);
      if ((spec.ephemeralContainers || []).length)
        p.containers("Ephemeral Containers", spec.ephemeralContainers, st.ephemeralContainerStatuses, "", o);
      if ((st.conditions || []).length) {
        p.w(0, "Conditions:");
        p.w(1, "Type\tStatus");
        for (const c of st.conditions) p.w(1, `${c.type} \t${c.status} `);
      }
      p.volumes(spec.volumes);
      p.w(0, `QoS Class:\t${st.qosClass}`);
      p.labels("Node-Selectors", spec.nodeSelector);
      p.tolerations("Tolerations", spec.tolerations);
      p.spread(spec.topologySpreadConstraints);
      p.events();
    },
    Deployment(p, o) {
      const { spec, status: st } = o;
      p.w(0, `Name:\t${o.metadata.name}`);
      p.w(0, `Namespace:\t${o.metadata.namespace}`);
      p.w(0, `CreationTimestamp:\t${date(o.metadata.creationTimestamp)}`);
      p.labels("Labels", o.metadata.labels);
      p.annotations("Annotations", o.metadata.annotations);
      p.w(0, `Selector:\t${selector(spec.selector)}`);
      const n = ["updatedReplicas", "replicas", "availableReplicas", "unavailableReplicas"].map((k) => st[k] || 0);
      p.w(
        0,
        `Replicas:\t${spec.replicas} desired | ${n[0]} updated | ${n[1]} total | ${n[2]} available | ${n[3]} unavailable`,
      );
      p.w(0, `StrategyType:\t${spec.strategy.type}`);
      p.w(0, `MinReadySeconds:\t${spec.minReadySeconds || 0}`);
      const r = spec.strategy.rollingUpdate;
      if (r) p.w(0, `RollingUpdateStrategy:\t${r.maxUnavailable} max unavailable, ${r.maxSurge} max surge`);
      p.template(spec.template);
      p.reasons(st.conditions);
      const sets = p.x.cl
        .every("ReplicaSet", o.metadata.namespace)
        .filter((s) => (s.metadata.ownerReferences || []).some((y) => y.uid === o.metadata.uid));
      const rev = (s) => Number(s.metadata.annotations["deployment.kubernetes.io/revision"]);
      const newest = Math.max(...sets.map(rev));
      const show = (list) =>
        list.map((s) => `${s.metadata.name} (${s.status.replicas}/${s.spec.replicas} replicas created)`).join(", ") ||
        "<none>";
      const old = sets.filter((s) => rev(s) !== newest).sort((a, b) => rev(a) - rev(b));
      p.w(0, `OldReplicaSets:\t${show(old)}`);
      p.w(0, `NewReplicaSet:\t${show(sets.filter((s) => rev(s) === newest))}`);
      p.events();
    },
    ReplicaSet(p, o) {
      p.w(0, `Name:\t${o.metadata.name}`);
      p.w(0, `Namespace:\t${o.metadata.namespace}`);
      p.w(0, `Selector:\t${selector(o.spec.selector)}`);
      p.labels("Labels", o.metadata.labels);
      p.annotations("Annotations", o.metadata.annotations);
      p.owner(o);
      p.w(0, `Replicas:\t${o.status.replicas || 0} current / ${o.spec.replicas} desired`);
      p.phases(o);
      p.template(o.spec.template);
      p.reasons(o.status.conditions);
      p.events();
    },
    StatefulSet(p, o) {
      const { spec } = o;
      p.w(0, `Name:\t${o.metadata.name}`);
      p.w(0, `Namespace:\t${o.metadata.namespace}`);
      p.w(0, `CreationTimestamp:\t${date(o.metadata.creationTimestamp)}`);
      p.w(0, `Selector:\t${selector(spec.selector)}`);
      p.labels("Labels", o.metadata.labels);
      p.annotations("Annotations", o.metadata.annotations);
      p.w(0, `Service Name:\t${spec.serviceName || ""}`);
      p.w(0, `Pod Management Policy:\t${spec.podManagementPolicy}`);
      p.w(0, `Replicas:\t${spec.replicas} desired | ${o.status.replicas || 0} total`);
      p.w(0, `Update Strategy:\t${spec.updateStrategy.type}`);
      const r = spec.updateStrategy.rollingUpdate;
      if (r && r.partition !== undefined) {
        p.w(1, `Partition:\t${r.partition}`);
        if (r.maxUnavailable !== undefined) p.w(1, `MaxUnavailable:\t${r.maxUnavailable}`);
      }
      const keep = spec.persistentVolumeClaimRetentionPolicy;
      if (keep) {
        p.w(0, "Persistent Volume Claim Retention Policy:");
        p.w(1, `WhenDeleted:\t${keep.whenDeleted}`);
        p.w(1, `WhenScaled:\t${keep.whenScaled}`);
      }
      p.phases(o);
      p.template(spec.template);
      const claims = spec.volumeClaimTemplates || [];
      p.w(0, `Volume Claims:${claims.length ? "" : "\t<none>"}`);
      for (const c of claims) {
        p.w(1, `Name:\t${c.metadata.name}`);
        p.w(1, `StorageClass:\t${c.spec.storageClassName || ""}`);
        p.labels("Labels", c.metadata.labels, "  ");
        p.labels("Annotations", c.metadata.annotations, "  ");
        const want = ((c.spec.resources || {}).requests || {}).storage;
        p.w(1, `Capacity:\t${want === undefined ? "<default>" : want}`);
        p.w(1, `Access Modes:\t[${(c.spec.accessModes || []).join(" ")}]`);
      }
      p.events();
    },
    DaemonSet(p, o) {
      const st = o.status || {};
      p.w(0, `Name:\t${o.metadata.name}`);
      p.w(0, `Namespace:\t${o.metadata.namespace}`);
      p.w(0, `Selector:\t${selector(o.spec.selector)}`);
      p.w(0, `Node-Selector:\t${pairs(o.spec.template.spec.nodeSelector) || "<none>"}`);
      p.labels("Labels", o.metadata.labels);
      p.annotations("Annotations", o.metadata.annotations);
      p.w(0, `Desired Number of Nodes Scheduled: ${st.desiredNumberScheduled || 0}`);
      p.w(0, `Current Number of Nodes Scheduled: ${st.currentNumberScheduled || 0}`);
      p.w(0, `Number of Nodes Scheduled with Up-to-date Pods: ${st.updatedNumberScheduled || 0}`);
      p.w(0, `Number of Nodes Scheduled with Available Pods: ${st.numberAvailable || 0}`);
      p.w(0, `Number of Nodes Misscheduled: ${st.numberMisscheduled || 0}`);
      p.phases(o);
      p.template(o.spec.template);
      p.events();
    },
    Job(p, o) {
      const { spec, status: st = {} } = o;
      p.w(0, `Name:\t${o.metadata.name}`);
      p.w(0, `Namespace:\t${o.metadata.namespace}`);
      p.w(0, `Selector:\t${selector(spec.selector)}`);
      p.labels("Labels", o.metadata.labels);
      p.annotations("Annotations", o.metadata.annotations);
      p.owner(o);
      p.w(0, `Parallelism:\t${spec.parallelism}`);
      p.w(0, `Completions:\t${spec.completions === undefined ? "<unset>" : spec.completions}`);
      const row = (k, v, unit = "") => v !== undefined && p.w(0, `${k}:\t${v}${unit}`);
      row("Completion Mode", spec.completionMode);
      row("Suspend", spec.suspend);
      row("Backoff Limit", spec.backoffLimit);
      row("TTL Seconds After Finished", spec.ttlSecondsAfterFinished);
      if (st.startTime) p.w(0, `Start Time:\t${date(st.startTime)}`);
      if (st.completionTime) {
        p.w(0, `Completed At:\t${date(st.completionTime)}`);
        p.w(0, `Duration:\t${ago(Date.parse(st.completionTime) - Date.parse(st.startTime))}`);
      }
      row("Active Deadline Seconds", spec.activeDeadlineSeconds, "s");
      p.w(
        0,
        `Pods Statuses:\t${st.active || 0} Active (${st.ready || 0} Ready) / ${st.succeeded || 0} Succeeded / ${st.failed || 0} Failed`,
      );
      if (spec.completionMode === "Indexed") p.w(0, `Completed Indexes:\t${st.completedIndexes || "<none>"}`);
      p.template(spec.template);
      p.events();
    },
    CronJob(p, o) {
      const { spec, status: st = {} } = o;
      const job = spec.jobTemplate.spec;
      p.head(o);
      p.w(0, `Schedule:\t${spec.schedule}`);
      p.w(0, `Concurrency Policy:\t${spec.concurrencyPolicy}`);
      p.w(0, `Suspend:\t${True(spec.suspend)}`);
      p.w(0, `Time Zone:\t${spec.timeZone || "<unset>"}`);
      p.w(0, `Successful Job History Limit:\t${spec.successfulJobsHistoryLimit}`);
      p.w(0, `Failed Job History Limit:\t${spec.failedJobsHistoryLimit}`);
      const late = spec.startingDeadlineSeconds;
      p.w(0, `Starting Deadline Seconds:\t${late === undefined ? "<unset>" : late + "s"}`);
      p.w(0, `Selector:\t${job.selector ? selector(job.selector) : "<unset>"}`);
      p.w(0, `Parallelism:\t${job.parallelism === undefined ? "<unset>" : job.parallelism}`);
      p.w(0, `Completions:\t${job.completions === undefined ? "<unset>" : job.completions}`);
      if (job.activeDeadlineSeconds !== undefined) p.w(0, `Active Deadline Seconds:\t${job.activeDeadlineSeconds}s`);
      p.template(job.template);
      p.w(0, `Last Schedule Time:\t${st.lastScheduleTime ? date(st.lastScheduleTime) : "<unset>"}`);
      p.w(0, `Active Jobs:\t${(st.active || []).map((a) => a.name).join(", ") || "<none>"}`);
      p.events();
    },
    Service(p, o) {
      const { spec } = o;
      p.head(o);
      p.w(0, `Selector:\t${pairs(spec.selector) || "<none>"}`);
      p.w(0, `Type:\t${spec.type}`);
      if (spec.ipFamilyPolicy) p.w(0, `IP Family Policy:\t${spec.ipFamilyPolicy}`);
      p.w(0, `IP Families:\t${(spec.ipFamilies || []).join(",") || "<none>"}`);
      p.w(0, `IP:\t${spec.clusterIP || ""}`);
      p.w(0, `IPs:\t${(spec.clusterIPs || []).join(",") || "<none>"}`);
      if ((spec.externalIPs || []).length) p.w(0, `External IPs:\t${spec.externalIPs.join(",")}`);
      if (spec.loadBalancerIP) p.w(0, `Desired LoadBalancer IP:\t${spec.loadBalancerIP}`);
      if (spec.externalName) p.w(0, `External Name:\t${spec.externalName}`);
      const lb = (((o.status || {}).loadBalancer || {}).ingress || []).map((i) =>
        i.ip ? i.ip + (i.ipMode ? ` (${i.ipMode})` : "") : i.hostname,
      );
      if (lb.length) p.w(0, `LoadBalancer Ingress:\t${lb.join(", ")}`);
      for (const s of spec.ports || []) {
        const name = s.name || "<unset>";
        p.w(0, `Port:\t${name}\t${s.port}/${s.protocol}`);
        p.w(0, `TargetPort:\t${s.targetPort}/${s.protocol}`);
        if (s.nodePort) p.w(0, `NodePort:\t${name}\t${s.nodePort}/${s.protocol}`);
        p.w(0, `Endpoints:\t${addresses(p.x, o, s.name || "")}`);
      }
      p.w(0, `Session Affinity:\t${spec.sessionAffinity || "None"}`);
      if (spec.externalTrafficPolicy) p.w(0, `External Traffic Policy:\t${spec.externalTrafficPolicy}`);
      if (spec.internalTrafficPolicy) p.w(0, `Internal Traffic Policy:\t${spec.internalTrafficPolicy}`);
      if (spec.healthCheckNodePort) p.w(0, `HealthCheck NodePort:\t${spec.healthCheckNodePort}`);
      if ((spec.loadBalancerSourceRanges || []).length)
        p.w(0, `LoadBalancer Source Ranges:\t${spec.loadBalancerSourceRanges.join(",")}`);
      p.events();
    },
    Endpoints(p, o) {
      p.head(o);
      p.w(0, "Subsets:");
      for (const s of o.subsets || []) {
        const ips = (list) => (list || []).map((a) => a.ip).join(",") || "<none>";
        p.w(1, `Addresses:\t${ips(s.addresses)}`);
        p.w(1, `NotReadyAddresses:\t${ips(s.notReadyAddresses)}`);
        if ((s.ports || []).length) {
          p.w(1, "Ports:");
          p.w(2, "Name\tPort\tProtocol");
          p.w(2, "----\t----\t--------");
          for (const x of s.ports) p.w(2, `${x.name || "<unset>"}\t${x.port}\t${x.protocol || "TCP"}`);
        }
        p.w(0, "");
      }
      p.events();
    },
    EndpointSlice(p, o) {
      p.head(o);
      p.w(0, `AddressType:\t${o.addressType}`);
      p.w(0, `Ports:${(o.ports || []).length ? "" : " <unset>"}`);
      if ((o.ports || []).length) {
        p.w(1, "Name\tPort\tProtocol");
        p.w(1, "----\t----\t--------");
        for (const x of o.ports) p.w(1, `${x.name || "<unset>"}\t${x.port}\t${x.protocol || "TCP"}`);
      }
      p.w(0, `Endpoints:${(o.endpoints || []).length ? "" : " <none>"}`);
      for (const e of o.endpoints || []) {
        p.w(1, `- Addresses:\t${e.addresses.join(",")}`);
        p.w(2, "Conditions:");
        p.w(3, `Ready:\t${(e.conditions || {}).ready === undefined ? "<unset>" : e.conditions.ready}`);
        p.w(2, `Hostname:\t${e.hostname || "<unset>"}`);
        if (e.targetRef) p.w(2, `TargetRef:\t${e.targetRef.kind}/${e.targetRef.name}`);
        p.w(2, `NodeName:\t${e.nodeName || "<unset>"}`);
        p.w(2, `Zone:\t${e.zone || "<unset>"}`);
      }
      p.events();
    },
    Ingress(p, o) {
      const { spec } = o;
      const ns = o.metadata.namespace;
      p.w(0, `Name:\t${o.metadata.name}`);
      p.labels("Labels", o.metadata.labels);
      p.w(0, `Namespace:\t${ns}`);
      p.w(0, `Address:\t${balancers(o)}`);
      p.w(0, `Ingress Class:\t${none(spec.ingressClassName)}`);
      const usual = spec.defaultBackend ? backend(p.x, ns, spec.defaultBackend) : "<default>";
      p.w(0, `Default backend:\t${usual}`);
      if ((spec.tls || []).length) p.w(0, "TLS:");
      for (const t of spec.tls || []) {
        const hosts = (t.hosts || []).join(",");
        p.w(1, t.secretName ? `${t.secretName} terminates ${hosts}` : `SNI routes ${hosts}`);
      }
      p.w(0, "Rules:");
      p.w(1, "Host\tPath\tBackends");
      p.w(1, "----\t----\t--------");
      const rules = (spec.rules || []).filter((r) => r.http);
      for (const r of rules) {
        p.w(1, `${r.host || "*"}\t`);
        for (const x of r.http.paths) p.w(2, `\t${x.path || ""} \t${backend(p.x, ns, x.backend)}`);
      }
      if (!rules.length) p.w(1, `*\t*\t${usual}`);
      p.annotations("Annotations", o.metadata.annotations);
      p.events();
    },
    IngressClass(p, o) {
      p.head(o, false);
      p.w(0, `Controller:\t${o.spec.controller}`);
      if (o.spec.parameters) {
        p.w(0, "Parameters:");
        if (o.spec.parameters.apiGroup) p.w(1, `APIGroup:\t${o.spec.parameters.apiGroup}`);
        p.w(1, `Kind:\t${o.spec.parameters.kind}`);
        p.w(1, `Name:\t${o.spec.parameters.name}`);
      }
      p.events();
    },
    ConfigMap(p, o) {
      p.head(o);
      p.w(0, "\nData\n====");
      for (const k of Object.keys(o.data || {}).sort()) p.w(0, `${k}:\n----\n${o.data[k]}\n`);
      p.w(0, "\nBinaryData\n====");
      for (const k of Object.keys(o.binaryData || {}).sort()) p.w(0, `${k}: ${bytes(o.binaryData[k])} bytes`);
      p.w(0, "");
      p.events();
    },
    Secret(p, o) {
      p.head(o);
      p.w(0, `\nType:\t${o.type}`);
      p.w(0, "\nData\n====");
      for (const k of Object.keys(o.data || {}).sort()) {
        const token = k === "token" && o.type === "kubernetes.io/service-account-token";
        p.w(0, `${k}:\t${token ? U.unb64(o.data[k]) : `${bytes(o.data[k])} bytes`}`);
      }
    },
    Namespace(p, o) {
      p.w(0, `Name:\t${o.metadata.name}`);
      p.labels("Labels", o.metadata.labels);
      p.annotations("Annotations", o.metadata.annotations);
      p.w(0, `Status:\t${o.status.phase}`);
      const quotas = p.x.cl.every("ResourceQuota", o.metadata.name);
      p.w(0, quotas.length ? "\nResource Quotas" : "\nNo resource quota.");
      for (const q of quotas) {
        p.w(1, `Name:\t${q.metadata.name}`);
        p.w(1, "Resource\tUsed\tHard");
        p.w(1, "--------\t---\t---");
        quotaRows(p, q, 1);
      }
      const ranges = p.x.cl.every("LimitRange", o.metadata.name);
      if (!ranges.length) return void p.w(0, "\nNo LimitRange resource.");
      p.w(0, `\nResource Limits\n ${LIMITS}\n ${LIMITS2}`);
      for (const l of ranges) limitRows(p, l, " ");
    },
    Node(p, o) {
      const { spec = {}, status: st } = o;
      const { cl } = p.x;
      p.w(0, `Name:\t${o.metadata.name}`);
      p.w(0, `Roles:\t${roles(o)}`);
      p.labels("Labels", o.metadata.labels);
      p.annotations("Annotations", o.metadata.annotations);
      p.w(0, `CreationTimestamp:\t${date(o.metadata.creationTimestamp)}`);
      p.lines(
        "Taints",
        (spec.taints || [])
          .slice()
          .sort((a, b) => (a.effect + "," + a.key < b.effect + "," + b.key ? -1 : 1))
          .map((t) => `${t.key}${t.value ? "=" + t.value : ""}:${t.effect}`),
      );
      p.w(0, `Unschedulable:\t${!!spec.unschedulable}`);
      const lease = cl.every("Lease", "kube-node-lease").find((l) => l.metadata.name === o.metadata.name);
      p.w(0, "Lease:");
      p.w(1, `HolderIdentity:\t${lease ? lease.spec.holderIdentity : "<unset>"}`);
      p.w(1, "AcquireTime:\t<unset>");
      p.w(1, `RenewTime:\t${lease ? date(lease.spec.renewTime) : "<unset>"}`);
      p.conditions(st.conditions, "LastHeartbeatTime");
      p.w(0, "Addresses:");
      for (const a of st.addresses || []) p.w(1, `${a.type}:\t${a.address}`);
      for (const [title, map] of [
        ["Capacity", st.capacity],
        ["Allocatable", st.allocatable],
      ]) {
        p.w(0, title + ":");
        for (const k of Object.keys(map).sort()) p.w(1, `${k}:\t${map[k]}`);
      }
      const i = st.nodeInfo;
      p.w(0, "System Info:");
      for (const [k, v] of [
        ["Machine ID", i.machineID],
        ["System UUID", i.systemUUID],
        ["Boot ID", i.bootID],
        ["Kernel Version", i.kernelVersion],
        ["OS Image", i.osImage],
        ["Operating System", i.operatingSystem],
        ["Architecture", i.architecture],
        ["Container Runtime Version", i.containerRuntimeVersion],
        ["Kubelet Version", i.kubeletVersion],
      ])
        p.w(1, `${k}:\t${v}`);
      if (spec.podCIDR) p.w(0, `PodCIDR:\t${spec.podCIDR}`);
      if (spec.podCIDRs) p.w(0, `PodCIDRs:\t${spec.podCIDRs.join(",")}`);
      if (spec.providerID) p.w(0, `ProviderID:\t${spec.providerID}`);
      const pods = cl
        .every("Pod")
        .filter((x) => x.spec.nodeName === o.metadata.name && !/^(Succeeded|Failed)$/.test(x.status.phase));
      const has = (name) => amount(st.allocatable[name] || 0, name);
      const need = (x, part, name) => cl.need(x.spec, part)[name] || 0;
      p.w(0, `Non-terminated Pods:\t(${pods.length} in total)`);
      p.w(1, "Namespace\tName\t\tCPU Requests\tCPU Limits\tMemory Requests\tMemory Limits\tAge");
      p.w(1, "---------\t----\t\t------------\t----------\t---------------\t-------------\t---");
      const cell = (n, name) => `${quantity(n, name)} (${share(n, has(name))}%)`;
      for (const x of pods)
        p.w(
          1,
          [
            x.metadata.namespace,
            x.metadata.name,
            "",
            cell(need(x, "requests", "cpu"), "cpu"),
            cell(need(x, "limits", "cpu"), "cpu"),
            cell(need(x, "requests", "memory"), "memory"),
            cell(need(x, "limits", "memory"), "memory"),
            p.age(x.metadata.creationTimestamp),
          ].join("\t"),
        );
      p.w(0, "Allocated resources:\n  (Total limits may be over 100 percent, i.e., overcommitted.)");
      p.w(1, "Resource\tRequests\tLimits");
      p.w(1, "--------\t--------\t------");
      for (const k of ["cpu", "memory", "ephemeral-storage", "hugepages-1Gi", "hugepages-2Mi"])
        p.w(
          1,
          `${k}\t${cell(
            sum(pods, (x) => need(x, "requests", k)),
            k,
          )}\t${cell(
            sum(pods, (x) => need(x, "limits", k)),
            k,
          )}`,
        );
      p.events();
    },
    PersistentVolumeClaim(p, o) {
      p.claim(o);
      const users = p.x.cl
        .every("Pod", o.metadata.namespace)
        .filter((x) =>
          (x.spec.volumes || []).some((v) => (v.persistentVolumeClaim || {}).claimName === o.metadata.name),
        );
      p.lines(
        "Used By",
        users.map((x) => x.metadata.name),
      );
      if (((o.status || {}).conditions || []).length) p.conditions(o.status.conditions, "LastProbeTime");
      p.events();
    },
    PersistentVolume(p, o) {
      const { spec } = o;
      p.head(o, false);
      p.w(0, `Finalizers:\t[${(o.metadata.finalizers || []).join(" ")}]`);
      p.w(0, `StorageClass:\t${spec.storageClassName || ""}`);
      p.status(o, o.status.phase);
      p.w(0, `Claim:\t${spec.claimRef ? `${spec.claimRef.namespace}/${spec.claimRef.name}` : ""}`);
      p.w(0, `Reclaim Policy:\t${spec.persistentVolumeReclaimPolicy}`);
      p.w(0, `Access Modes:\t${modes(spec.accessModes)}`);
      if (spec.volumeMode) p.w(0, `VolumeMode:\t${spec.volumeMode}`);
      p.w(0, `Capacity:\t${spec.capacity.storage}`);
      const terms = ((spec.nodeAffinity || {}).required || {}).nodeSelectorTerms;
      if (terms) {
        p.w(0, "Node Affinity:\t");
        p.w(1, "Required Terms:\t");
        terms.forEach((t, i) => {
          const list = (t.matchExpressions || []).map((e) => {
            return `${e.key} ${e.operator.toLowerCase()}${e.values && e.values.length ? ` [${e.values.join(", ")}]` : ""}`;
          });
          if (!list.length) p.w(2, `Term ${i}:\t<none>`);
          list.forEach((l, j) => p.w(2, `${j ? "" : `Term ${i}:`}\t${l}`));
        });
      } else p.w(0, "Node Affinity:\t<none>");
      p.w(0, `Message:\t${o.status.message || ""}`);
      p.w(0, "Source:");
      p.volume(spec);
      p.events();
    },
    StorageClass(p, o) {
      const notes = Object.assign({}, o.metadata.annotations);
      const isDefault = notes["storageclass.kubernetes.io/is-default-class"] === "true";
      p.w(0, `Name:\t${o.metadata.name}`);
      p.w(0, `IsDefaultClass:\t${isDefault ? "Yes" : "No"}`);
      p.w(0, `Annotations:\t${pairs(notes) || "<none>"}`);
      p.w(0, `Provisioner:\t${o.provisioner}`);
      p.w(0, `Parameters:\t${pairs(o.parameters) || "<none>"}`);
      p.w(
        0,
        `AllowVolumeExpansion:\t${o.allowVolumeExpansion === undefined ? "<unset>" : True(o.allowVolumeExpansion)}`,
      );
      p.lines("MountOptions", o.mountOptions || []);
      p.w(0, `ReclaimPolicy:\t${o.reclaimPolicy || "Delete"}`);
      p.w(0, `VolumeBindingMode:\t${o.volumeBindingMode || "Immediate"}`);
      p.events();
    },
    HorizontalPodAutoscaler(p, o) {
      const { spec, status: st = {} } = o;
      p.head(o);
      p.w(0, `CreationTimestamp:\t${date(o.metadata.creationTimestamp)}`);
      p.w(0, `Reference:\t${spec.scaleTargetRef.kind}/${spec.scaleTargetRef.name}`);
      p.w(0, "Metrics:\t( current / target )");
      (spec.metrics || []).forEach((m) => {
        if (m.type !== "Resource") return p.w(1, `${m.type}:\t<unknown> / <unknown>`);
        const { name, target: t } = m.resource;
        const now = (st.currentMetrics || []).find((c) => (c.resource || {}).name === name);
        const cur = now && now.resource.current;
        if (t.averageUtilization === undefined)
          return p.w(1, `resource ${name} on pods:\t${(cur && cur.averageValue) || "<unknown>"} / ${t.averageValue}`);
        const is = cur ? `${cur.averageUtilization}% (${cur.averageValue})` : "<unknown>";
        return p.w(1, `resource ${name} on pods  (as a percentage of request):\t${is} / ${t.averageUtilization}%`);
      });
      p.w(0, `Min replicas:\t${spec.minReplicas === undefined ? "<unset>" : spec.minReplicas}`);
      p.w(0, `Max replicas:\t${spec.maxReplicas}`);
      if (spec.behavior) {
        p.w(0, "Behavior:");
        for (const [title, key] of [
          ["Scale Up", "scaleUp"],
          ["Scale Down", "scaleDown"],
        ]) {
          const b = spec.behavior[key];
          if (!b) continue;
          p.w(1, title + ":");
          if (b.stabilizationWindowSeconds !== undefined)
            p.w(2, `Stabilization Window: ${b.stabilizationWindowSeconds} seconds`);
          if (!(b.policies || []).length) continue;
          p.w(2, `Select Policy: ${b.selectPolicy || "Max"}`);
          p.w(2, "Policies:");
          for (const y of b.policies)
            p.w(3, `- Type: ${y.type}\tValue: ${y.value}\tPeriod: ${y.periodSeconds} seconds`);
        }
      }
      p.w(
        0,
        `${spec.scaleTargetRef.kind} pods:\t${st.currentReplicas || 0} current / ${st.desiredReplicas || 0} desired`,
      );
      if ((st.conditions || []).length) {
        p.w(0, "Conditions:");
        p.w(1, "Type\tStatus\tReason\tMessage");
        p.w(1, "----\t------\t------\t-------");
        for (const c of st.conditions) p.w(1, `${c.type}\t${c.status}\t${c.reason}\t${c.message}`);
      }
      p.events();
    },
    PodDisruptionBudget(p, o) {
      const { spec, status: st = {} } = o;
      p.w(0, `Name:\t${o.metadata.name}`);
      p.w(0, `Namespace:\t${o.metadata.namespace}`);
      if (spec.minAvailable !== undefined) p.w(0, `Min available:\t${spec.minAvailable}`);
      else if (spec.maxUnavailable !== undefined) p.w(0, `Max unavailable:\t${spec.maxUnavailable}`);
      p.w(0, `Selector:\t${spec.selector ? selector(spec.selector) : "<unset>"}`);
      p.w(0, "Status:");
      p.w(2, `Allowed disruptions:\t${st.disruptionsAllowed || 0}`);
      p.w(2, `Current:\t${st.currentHealthy || 0}`);
      p.w(2, `Desired:\t${st.desiredHealthy || 0}`);
      p.w(2, `Total:\t${st.expectedPods || 0}`);
      p.events();
    },
    NetworkPolicy(p, o) {
      const { spec } = o;
      const types = spec.policyTypes || [];
      p.w(0, `Name:\t${o.metadata.name}`);
      p.w(0, `Namespace:\t${o.metadata.namespace}`);
      p.w(0, `Created on:\t${o.metadata.creationTimestamp.replace("T", " ").replace("Z", " +0000 UTC")}`);
      p.labels("Labels", o.metadata.labels);
      p.annotations("Annotations", o.metadata.annotations);
      p.w(0, "Spec:");
      const all = selector(spec.podSelector);
      p.w(
        1,
        `PodSelector:     ${all === "<none>" ? "<none> (Allowing the specific traffic to all pods in this namespace)" : all}`,
      );
      if (types.includes("Ingress")) {
        p.w(1, "Allowing ingress traffic:");
        traffic(p, spec.ingress, true);
      } else p.w(1, "Not affecting ingress traffic");
      if (types.includes("Egress")) {
        p.w(1, "Allowing egress traffic:");
        traffic(p, spec.egress, false);
      } else p.w(1, "Not affecting egress traffic");
      p.w(1, `Policy Types: ${types.join(", ")}`);
    },
    ServiceAccount(p, o) {
      p.head(o);
      p.lines(
        "Image pull secrets",
        (o.imagePullSecrets || []).map((s) => s.name),
      );
      p.events();
    },
    Role: role,
    ClusterRole: role,
    RoleBinding: binding,
    ClusterRoleBinding: binding,
    ResourceQuota(p, o) {
      p.w(0, `Name:\t${o.metadata.name}`);
      p.w(0, `Namespace:\t${o.metadata.namespace}`);
      p.w(0, "Resource\tUsed\tHard");
      p.w(0, "--------\t----\t----");
      quotaRows(p, o, 0);
    },
    LimitRange(p, o) {
      p.w(0, `Name:\t${o.metadata.name}`);
      p.w(0, `Namespace:\t${o.metadata.namespace}`);
      p.w(0, `${LIMITS}\n${LIMITS2}`);
      limitRows(p, o, "");
    },
    PriorityClass(p, o) {
      p.w(0, `Name:\t${o.metadata.name}`);
      p.w(0, `Value:\t${o.value}`);
      p.w(0, `GlobalDefault:\t${!!o.globalDefault}`);
      p.w(0, `PreemptionPolicy:\t${o.preemptionPolicy || "PreemptLowerPriority"}`);
      p.w(0, `Description:\t${o.description || ""}`);
      p.w(0, `Annotations:\t${pairs(o.metadata.annotations) || "<none>"}`);
      p.events();
    },
    CSINode(p, o) {
      p.w(0, `Name:\t${o.metadata.name}`);
      p.labels("Labels", o.metadata.labels);
      p.annotations("Annotations", o.metadata.annotations);
      p.w(0, `CreationTimestamp:\t${date(o.metadata.creationTimestamp)}`);
      p.w(0, "Spec:");
      if ((o.spec.drivers || []).length) p.w(1, "Drivers:");
      for (const d of o.spec.drivers || []) {
        p.w(2, `${d.name}:`);
        p.w(3, `Node ID:\t${d.nodeID}`);
        if ((d.topologyKeys || []).length) p.w(3, `Topology Keys:\t[${d.topologyKeys.join(" ")}]`);
      }
      p.events();
    },
  };
  const bytes = (b64) => Math.floor((String(b64).replace(/[^A-Za-z0-9+/]/g, "").length * 3) / 4);

  /* ---------------------------------------------------------------- kinds without a description of their own */
  const ACRONYMS = ["API", "URL", "UID", "OSB", "GUID"];
  /** creationTimestamp → Creation Timestamp */
  function label(field) {
    if (/[^\p{L}-]/u.test(field)) return field;
    const parts = field.match(/\p{Lu}+(?!\p{Ll})|\p{Lu}?\p{Ll}+|-|./gu) || [];
    return parts
      .map((w) => (ACRONYMS.includes(w.toUpperCase()) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
      .join(" ");
  }
  function content(p, level, o, at, skip) {
    for (const k of Object.keys(o).sort()) {
      const here = `${at}.${k}`;
      const v = o[k];
      if (skip.includes(here) || v === undefined) continue;
      if (U.isObj(v)) {
        p.w(level, label(k) + ":");
        content(p, level + 1, v, here, skip);
      } else if (Array.isArray(v)) {
        p.w(level, label(k) + ":");
        for (const x of v) {
          if (U.isObj(x)) content(p, level + 1, x, here, skip);
          else p.w(level + 1, goText(x));
        }
      } else p.w(level, `${label(k)}:\t${v === null ? "<nil>" : v}`);
    }
  }
  function plain(p, o) {
    p.w(0, `Name:\t${o.metadata.name}`);
    p.w(0, `Namespace:\t${o.metadata.namespace || ""}`);
    p.labels("Labels", o.metadata.labels);
    p.annotations("Annotations", o.metadata.annotations);
    const skip = ["managedFields", "name", "namespace", "labels", "annotations"].map((k) => `.metadata.${k}`);
    content(p, 0, o, "", skip);
    p.events();
  }

  /** The description of an object. x: {cl, now, events ([] or null: without them)}. */
  IG.kubeDescribe = (o, x) => {
    const p = new Page(x);
    (DESCRIBE[o.kind] || plain)(p, o);
    return tabs(p.text.replace(/\n$/, "")) + "\n";
  };
  /** The part of a description that shows a pod template (kubectl rollout history --revision). */
  IG.kubeDescribe.template = (t) => {
    const p = new Page({});
    p.template(t);
    return tabs(p.text.replace(/\n$/, "")) + "\n";
  };
  IG.kubeDescribe.date = date;
  IG.kubeDescribe.addresses = addresses;
  IG.kubeDescribe.known = (kind) => !!DESCRIBE[kind] || !!KINDS[kind];
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
