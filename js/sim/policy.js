/* What a cluster allows: who may do what (RBAC), how much a namespace may use (ResourceQuota, LimitRange), which pods
 * may talk to each other (NetworkPolicy) and how many pods a drain may take away (PodDisruptionBudget). */
(function (IG) {
  "use strict";
  const U = IG.util;
  const { PLURALS, selects } = IG.kinds;
  const RBAC = /^(Cluster)?Role(Binding)?$/;
  const API = "rbac.authorization.k8s.io";

  /* ================================================================ amounts */
  /** A number of thousandths of a CPU or of bytes as Kubernetes writes it: 1500m, 2, 1536Mi. */
  function amountText(n, name) {
    if (/cpu/.test(name)) return n % 1000 ? `${Math.round(n)}m` : String(n / 1000);
    if (!/memory|storage/.test(name)) return String(n);
    let value = Math.round(n * 1048576); // from MiB
    if (!value) return "0";
    for (const unit of ["", "Ki", "Mi", "Gi", "Ti"]) {
      if (value % 1024 || unit === "Ti") return value + unit;
      value /= 1024;
    }
    return String(value);
  }
  const amount = (q, name) => (/cpu/.test(name) ? U.cpu(q) : /memory|storage/.test(name) ? U.mem(q) : Number(q || 0));

  /* ================================================================ networks */
  const number = (ip) => ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);
  function inside(ip, cidr) {
    const [net, bits = "32"] = String(cidr).split("/");
    const size = 2 ** (32 - Number(bits));
    return Math.floor(number(ip) / size) === Math.floor(number(net) / size);
  }

  /** The part of a cluster (sim/k8s.js) that knows its rules. */
  IG.Policy = class extends /** @type {any} */ (IG.PodBoxes) {
    /* ------------------------------------------------------------ roles */
    /** The roles that every cluster brings, made when somebody asks for a role. */
    seedRoles() {
      if (this.seeded) return;
      this.seeded = true;
      const words = (s) => (s === undefined ? [] : s.split(","));
      for (const [kind, all] of Object.entries(IG.kubeRoles))
        for (const [key, text] of Object.entries(all)) {
          const cut = /^kube-/.test(key) ? key.indexOf("/") : -1;
          const o = {
            apiVersion: `${API}/v1`,
            kind,
            metadata: {
              name: key.slice(cut + 1),
              annotations: { "rbac.authorization.kubernetes.io/autoupdate": "true" },
              labels: { "kubernetes.io/bootstrapping": "rbac-defaults" },
            },
          };
          if (cut > 0) o.metadata.namespace = key.slice(0, cut);
          if (/Binding$/.test(kind)) {
            const [role, ...who] = text.split(" ");
            const [roleKind, ...name] = role.split("/");
            o.roleRef = { apiGroup: API, kind: roleKind, name: name.join("/") };
            o.subjects = who.map((w) => {
              const [k, ...rest] = w.split(":");
              const id = rest.join(":");
              if (k !== "ServiceAccount") return { apiGroup: API, kind: k, name: id };
              const [namespace, account] = id.split("/");
              return { kind: k, name: account, namespace };
            });
          } else {
            const [, to] = /^(\w+)=/.exec(text) || [];
            if (to) o.metadata.labels[`${API}/aggregate-to-${to}`] = "true";
            if (/^(admin|edit|view)$/.test(o.metadata.name))
              o.aggregationRule = {
                clusterRoleSelectors: [{ matchLabels: { [`${API}/aggregate-to-${o.metadata.name}`]: "true" } }],
              };
            o.rules = text
              .replace(/^\w+=/, "")
              .split(";")
              .filter(Boolean)
              .map((r) => {
                const [verbs, groups, resources, names, urls] = r.split("|");
                const rule = { verbs: words(verbs) };
                if (resources) Object.assign(rule, { apiGroups: words(groups), resources: words(resources) });
                if (names) rule.resourceNames = words(names);
                if (urls) rule.nonResourceURLs = words(urls);
                return rule;
              });
          }
          if (!this.get(kind, o.metadata.namespace, o.metadata.name)) this.store(o, this.created);
        }
      if (this.flavor === "kubernetes")
        this.store(
          {
            apiVersion: `${API}/v1`,
            kind: "ClusterRoleBinding",
            metadata: { name: "kubeadm:cluster-admins" },
            roleRef: { apiGroup: API, kind: "ClusterRole", name: "cluster-admin" },
            subjects: [{ apiGroup: API, kind: "Group", name: "kubeadm:cluster-admins" }],
          },
          this.created,
        );
    }
    /** The rules of a role; admin, edit and view are put together from the ones with their label. */
    rulesOf(role) {
      if (!role) return [];
      if (!role.aggregationRule) return role.rules || [];
      return this.list("ClusterRole")
        .filter(
          (r) => r !== role && role.aggregationRule.clusterRoleSelectors.some((s) => selects(s, r.metadata.labels)),
        )
        .flatMap((r) => this.rulesOf(r));
    }
    /** Who a user of the kubeconfig is for the API server: {name, groups}. */
    whoIs(user, as, groups) {
      if (as) {
        const [, ns] = /^system:serviceaccount:([^:]+):/.exec(as) || [];
        const own = ns ? ["system:serviceaccounts", `system:serviceaccounts:${ns}`] : [];
        return { name: as, groups: (groups || []).concat(own, "system:authenticated") };
      }
      const { admin } = this.users[user] || {};
      if (this.openshift)
        return admin
          ? { name: user === "admin" ? "system:admin" : user, groups: ["system:masters", "system:authenticated"] }
          : { name: user, groups: ["system:authenticated:oauth", "system:authenticated"], user };
      // the entry that `aws eks update-kubeconfig` writes has the cluster's ARN for a name; who it is, is the AWS user
      if (this.flavor === "eks" && (admin || /^arn:aws:eks:/.test(user)))
        return {
          name: "arn:aws:iam::123456789012:user/operator",
          groups: ["system:masters", "system:authenticated"],
          admin: true,
        };
      return admin
        ? { name: "kubernetes-admin", groups: ["kubeadm:cluster-admins", "system:authenticated"], admin: true }
        : { name: user, groups: ["system:authenticated"] };
    }
    /** Every rule that somebody has in a namespace (or, with null, in the whole cluster). */
    rulesFor(who, ns) {
      const mine = (b) =>
        (b.subjects || []).some((s) =>
          s.kind === "Group"
            ? who.groups.includes(s.name)
            : s.kind === "User"
              ? s.name === who.name
              : who.name === `system:serviceaccount:${s.namespace || b.metadata.namespace}:${s.name}`,
        );
      const out = [];
      for (const b of this.list("ClusterRoleBinding").concat(ns ? this.list("RoleBinding", ns) : []))
        if (mine(b)) {
          const role =
            b.roleRef.kind === "Role"
              ? this.get("Role", ns, b.roleRef.name)
              : this.get("ClusterRole", null, b.roleRef.name);
          out.push(...this.rulesOf(role));
        }
      return out;
    }
    /** May somebody do this? what: {verb, group, resource ("pods", "pods/log"), name, ns, url} */
    may(who, what) {
      // a role in a namespace counts for the namespace (the project) itself
      const ns = /^(namespaces|projects)$/.test(what.resource) && what.name ? what.name : what.ns;
      const rules =
        who.groups.includes("system:masters") || who.admin
          ? [{ verbs: ["*"], apiGroups: ["*"], resources: ["*"], nonResourceURLs: ["*"] }]
          : this.rulesFor(who, ns);
      const has = (list, v) => (list || []).some((x) => x === "*" || x === v);
      return rules.some((r) => {
        if (!has(r.verbs, what.verb)) return false;
        if (what.url)
          return (r.nonResourceURLs || []).some(
            (u) => u === "*" || u === what.url || (u.endsWith("*") && what.url.startsWith(u.slice(0, -1))),
          );
        const [, sub] = String(what.resource).split("/");
        return (
          has(r.apiGroups, what.group) &&
          (has(r.resources, what.resource) || (sub && has(r.resources, "*/" + sub))) &&
          (!r.resourceNames || !r.resourceNames.length || (what.name && r.resourceNames.includes(what.name)))
        );
      });
    }

    /* ------------------------------------------------------------ how much a namespace uses */
    /** What counts against the quotas of a namespace now: {pods, requests.cpu …} in thousandths, MiB and numbers. */
    usage(ns, name) {
      const live = this.home(ns).filter((p) => p.ns === ns && !/^(Succeeded|Failed)$/.test(this.phaseOf(p)));
      const [, part, what] = /^(requests|limits)\.(.+)$/.exec(name) || [null, "requests", name];
      const of = (spec) => this.need(spec, part)[what] || 0;
      if (name === "pods" || name === "count/pods") return live.length;
      if (what === "storage")
        return this.list("PersistentVolumeClaim", ns).reduce((n, c) => n + U.mem(c.spec.resources.requests.storage), 0);
      if (/^(cpu|memory|ephemeral-storage)$/.test(what)) return live.reduce((n, p) => n + of(p.spec), 0);
      const services = this.list("Service", ns);
      if (name === "services.loadbalancers") return services.filter((s) => s.spec.type === "LoadBalancer").length;
      if (name === "services.nodeports")
        return services.filter((s) => /^(NodePort|LoadBalancer)$/.test(s.spec.type)).length;
      const [plural] = name.replace(/^count\//, "").split(".");
      const { kind } = PLURALS[plural] || {};
      return kind === "ReplicaSet" ? this.replicaSets(ns).length : kind ? this.list(kind, ns).length : 0;
    }
    /** What the containers of a pod ask for: {cpu, memory} in thousandths and MiB. */
    need(spec, part = "requests") {
      const sum = {};
      const one = (c) => (c.resources || {})[part] || {};
      for (const c of spec.containers || [])
        for (const [k, v] of Object.entries(one(c))) sum[k] = (sum[k] || 0) + amount(v, k);
      // the init containers run one after another: the largest counts
      for (const c of spec.initContainers || [])
        for (const [k, v] of Object.entries(one(c)))
          sum[k] = c.restartPolicy === "Always" ? (sum[k] || 0) + amount(v, k) : Math.max(sum[k] || 0, amount(v, k));
      return sum;
    }
    /** Why the quotas of the namespace do not let something new in, or "". more(name) says how much it takes.
     * @param {(name: string) => number} more
     * @param {(name: string) => any[]} missing */
    overQuota(ns, more, missing = () => []) {
      for (const q of this.list("ResourceQuota", ns)) {
        const hard = Object.entries(q.spec.hard || {});
        const lacks = hard.map(([k]) => k).filter((k) => missing(k).length);
        if (lacks.length)
          return `failed quota: ${q.metadata.name}: must specify ${lacks
            .sort()
            .map((k) => `${k} for: ${missing(k).join(",")}`)
            .join("; ")}`;
        const over = hard
          .map(([k, v]) => ({ k, add: more(k), used: this.usage(ns, k), max: amount(v, k), v }))
          .filter((x) => x.add > 0 && x.used + x.add > x.max)
          .sort((a, b) => (a.k < b.k ? -1 : 1));
        const all = (f) => over.map((x) => `${x.k}=${f(x)}`).join(",");
        if (over.length)
          return `exceeded quota: ${q.metadata.name}, requested: ${all((x) => amountText(x.add, x.k))}, used: ${all((x) => amountText(x.used, x.k))}, limited: ${all((x) => amountText(x.max, x.k))}`;
      }
      return "";
    }
    /** Fills in what the LimitRanges of the namespace give, and says why a pod is not allowed (or ""). */
    admit(ns, spec) {
      const why = [];
      const all = (spec.containers || []).concat(spec.initContainers || []);
      for (const range of this.list("LimitRange", ns))
        for (const l of range.spec.limits || []) {
          if (l.type === "Container")
            for (const c of all) {
              const r = (c.resources = Object.assign({}, c.resources));
              for (const [part, from] of [
                ["limits", l.default],
                ["requests", l.defaultRequest],
              ])
                for (const [k, v] of Object.entries(from || {}))
                  if (!(r[part] || {})[k]) {
                    r[part] = Object.assign({}, r[part], { [k]: v });
                  }
            }
          if (!/^(Container|Pod)$/.test(l.type)) continue;
          const wholes =
            l.type === "Pod"
              ? [{ requests: this.need(spec), limits: this.need(spec, "limits") }]
              : all.map((c) => {
                  const r = c.resources || {};
                  const of = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, amount(v, k)]));
                  return { requests: of(r.requests), limits: of(r.limits) };
                });
          for (const w of wholes) {
            const text = (n, k) => amountText(n, k);
            for (const [k, v] of Object.entries(l.min || {}))
              if (w.requests[k] === undefined)
                why.push(`minimum ${k} usage per ${l.type} is ${v}.  No request is specified`);
              else if (w.requests[k] < amount(v, k))
                why.push(`minimum ${k} usage per ${l.type} is ${v}, but request is ${text(w.requests[k], k)}`);
            for (const [k, v] of Object.entries(l.max || {}))
              if (w.limits[k] === undefined)
                why.push(`maximum ${k} usage per ${l.type} is ${v}.  No limit is specified`);
              else if (w.limits[k] > amount(v, k))
                why.push(`maximum ${k} usage per ${l.type} is ${v}, but limit is ${text(w.limits[k], k)}`);
          }
        }
      if (why.length) return why.length > 1 ? `[${why.join(", ")}]` : why[0];
      const need = { requests: this.need(spec), limits: this.need(spec, "limits") };
      const part = (k) => /^(?:(requests|limits)\.)?(cpu|memory)$/.exec(k);
      return this.overQuota(
        ns,
        (k) => {
          const [, side = "requests", what] = part(k) || [];
          return what ? need[side][what] || 0 : /^(count\/)?pods$/.test(k) ? 1 : 0;
        },
        (k) => {
          const [, side = "requests", what] = part(k) || [];
          return what ? all.filter((c) => !((c.resources || {})[side] || {})[what]).map((c) => c.name) : [];
        },
      );
    }

    /* ------------------------------------------------------------ who may talk to whom */
    /** Do the NetworkPolicies let a connection through? from, to: a pod or {ip}; port: the one of the pod. */
    open(from, to, port, protocol = "TCP") {
      if (from === to || (from.ip && from.ip === to.ip)) return true;
      const rules = (pod, way) => {
        if (!pod.spec) return null; // not a pod
        const mine = this.list("NetworkPolicy", pod.ns).filter(
          (n) => selects(n.spec.podSelector, pod.labels) && (n.spec.policyTypes || ["Ingress"]).includes(way),
        );
        return mine.length
          ? mine.flatMap((n) => (n.spec[way.toLowerCase()] || []).map((r) => ({ r, ns: n.metadata.namespace })))
          : null;
      };
      const peer = (p, ns, who) => {
        if (p.ipBlock)
          return !!who.ip && inside(who.ip, p.ipBlock.cidr) && !(p.ipBlock.except || []).some((x) => inside(who.ip, x));
        if (!who.spec) return false;
        const { labels = {} } = (this.get("Namespace", null, who.ns) || { metadata: {} }).metadata;
        const place = p.namespaceSelector ? selects(p.namespaceSelector, labels) : who.ns === ns;
        return place && (!p.podSelector || selects(p.podSelector, who.labels));
      };
      const fits = (p) => {
        if ((p.protocol || "TCP") !== protocol) return false;
        if (p.port === undefined) return true;
        const n = to.spec ? this.targetFor(to, p.port) : Number(p.port);
        return p.endPort ? port >= n && port <= p.endPort : port === n;
      };
      const lets = (list, side, who) =>
        !list ||
        list.some(
          ({ r, ns }) =>
            (!(r[side] || []).length || r[side].some((p) => peer(p, ns, who))) &&
            (!(r.ports || []).length || r.ports.some(fits)),
        );
      return lets(rules(from, "Egress"), "to", to) && lets(rules(to, "Ingress"), "from", from);
    }

    /* ------------------------------------------------------------ how many may go away */
    /** The state of a PodDisruptionBudget: {healthy, desired, total, allowed}. */
    budget(pdb) {
      const { namespace } = pdb.metadata;
      const s = pdb.spec || {};
      const pods = this.home(namespace).filter(
        (p) => p.ns === namespace && s.selector && selects(s.selector, p.labels),
      );
      const total = pods.length;
      const healthy = pods.filter((p) => this.podStatus(p).ready).length;
      const of = (v) => (/%$/.test(String(v)) ? Math.ceil((parseFloat(v) / 100) * total) : Number(v));
      const desired =
        s.maxUnavailable !== undefined
          ? Math.max(0, total - of(s.maxUnavailable))
          : of(s.minAvailable ?? (total ? 1 : 0));
      return { healthy, desired, total, allowed: Math.max(0, healthy - desired) };
    }
    /** The budget that forbids to take a pod away now, or undefined. */
    guard(pod) {
      return this.list("PodDisruptionBudget", pod.ns).find(
        (b) => selects(b.spec.selector || {}, pod.labels) && this.podStatus(pod).ready && !this.budget(b).allowed,
      );
    }
  };
  IG.policy = { RBAC, amount, amountText, inside };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
