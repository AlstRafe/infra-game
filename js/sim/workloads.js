/* What goes on in a cluster by itself: the scheduler, and the controllers of Deployments, StatefulSets, DaemonSets,
 * Jobs, CronJobs, claims and autoscalers. Nothing runs between two commands. reconcile() makes up for the time that has
 * passed, moment by moment, so that everything has happened when it would have. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const { stable } = U;
  const hashes = new Map(); // a pod template as text -> its hash: a cluster asks for the same ones at every step
  const { selects, nextTime, PLURALS } = IG.kinds;
  const HOUR = 3600e3; // an event is kept for an hour
  const iso = (t) => new Date(t).toISOString().replace(/\.\d+Z$/, "Z");
  /** 25% or 2 of so many. */
  const share = (v, of, up) => (/%$/.test(String(v)) ? Math[up ? "ceil" : "floor"]((parseFloat(v) / 100) * of) : +v);
  const OVER = /^(Succeeded|Failed)$/;
  const SYSTEM = /^(kube|openshift)-/;
  /** Whose pods a controller makes. */
  const KEEPERS = ["Deployment", "ReplicaSet", "StatefulSet", "DaemonSet", "CronJob", "Job", "HorizontalPodAutoscaler"];
  const CLAIM = "persistentVolumeClaim";
  // who makes volumes, and what a volume of theirs is
  const PROVISIONERS = {
    "rancher.io/local-path": { local: true },
    "ebs.csi.aws.com": { driver: "ebs.csi.aws.com" },
    "kubernetes.io/aws-ebs": { driver: "ebs.csi.aws.com" },
  };
  const MAKING = 2500; // until a volume is made
  /** 0,1,2,4 → "0-2,4" */
  function spans(numbers) {
    const out = [];
    for (const n of [...numbers].sort((a, b) => a - b)) {
      const last = out[out.length - 1];
      if (last && last[1] === n - 1) last[1] = n;
      else out.push([n, n]);
    }
    return out.map(([a, b]) => (a === b ? a : `${a}-${b}`)).join(",");
  }
  const tolerates = (list, taint) =>
    (list || []).some(
      (t) =>
        (!t.effect || t.effect === taint.effect) &&
        (t.operator === "Exists"
          ? !t.key || t.key === taint.key
          : t.key === taint.key && (t.value || "") === (taint.value || "")),
    );
  // a DaemonSet's pods stay on nodes that are full, closed or lost
  const STEADFAST = [
    ["node.kubernetes.io/not-ready", "NoExecute"],
    ["node.kubernetes.io/unreachable", "NoExecute"],
    ["node.kubernetes.io/disk-pressure", "NoSchedule"],
    ["node.kubernetes.io/memory-pressure", "NoSchedule"],
    ["node.kubernetes.io/pid-pressure", "NoSchedule"],
    ["node.kubernetes.io/unschedulable", "NoSchedule"],
  ].map(([key, effect]) => ({ effect, key, operator: "Exists" }));

  /** The part of a cluster (sim/k8s.js) that keeps going. */
  IG.Workloads = class extends /** @type {any} */ (IG.OpenShift) {
    constructor() {
      super();
      Object.assign(this, {
        pods: [], // those of the users; the ones of kube-system are apart (home)
        systemPods: [],
        leaving: [], // pods that have been asked to end: pod.gone = {asked, until}
        events: [],
        history: new Map(), // the revisions of what has a pod template
        making: {}, // volumes that are being made: claim → {at, node}
        memos: {}, // what a controller remembers of an object that is not to be seen in it (memoOf)
        ran: 0, // until when everything has been made up for
        until: 0,
        next: Infinity,
        moves: 0,
        busy: false,
        refusal: "",
      });
    }

    /* ------------------------------------------------------------ time */
    /** Something will happen then: the controllers look again. */
    wake(at) {
      if (at > this.world.now() && at < this.next) this.next = at;
    }
    reconcile() {
      if (this.busy) return;
      const { world } = this;
      const early = world.bootstrap; // what a mission begins with has been there for days
      const now = world.now();
      let t = early ? world.stamp() : Math.min(this.ran || now, now);
      Object.assign(this, { busy: true, until: now });
      world.bootstrap = false;
      try {
        for (let i = 0; i < 5000; i++) {
          this.next = Infinity;
          world.during(t, () => this.turn());
          if (t >= now) break;
          t = Math.min(this.next, now);
        }
      } finally {
        world.bootstrap = early;
        this.busy = false;
      }
      this.ran = now;
    }
    /** All controllers, until none of them has anything to do at this moment. */
    turn() {
      for (let i = 0; i < 40; i++) {
        const { moves } = this;
        this.letGo();
        this.evict();
        for (const c of this.list("PersistentVolumeClaim")) this.keepClaim(c);
        for (const p of this.everyPod()) if (!p.node) this.schedule(p);
        for (const kind of KEEPERS) for (const o of this.list(kind)) this["keep" + kind](o);
        if (moves === this.moves) break;
      }
    }
    /** What happened to an object or a pod, and who says so. The same again counts up. sub: the container. */
    note(on, type, reason, message, from, sub = "") {
      const at = this.world.now();
      const md = on.metadata || {};
      const o = on.metadata
        ? { kind: on.kind, ns: md.namespace || "default", name: md.name }
        : { kind: "Pod", ns: on.ns, name: on.name };
      const same = this.events.find(
        (e) =>
          e.name === o.name &&
          e.kind === o.kind &&
          e.ns === o.ns &&
          e.reason === reason &&
          e.message === message &&
          e.type === type &&
          e.sub === sub,
      );
      if (same) {
        if (at > same.at) Object.assign(same, { at, count: same.count + 1 });
        return;
      }
      this.events = this.events.filter((e) => at - e.at < HOUR).slice(-600);
      this.events.push(Object.assign(o, { type, reason, message, from, sub, first: at, at, count: 1 }));
    }

    /** What a controller remembers of an object, by its uid. */
    memoOf(o, first) {
      const { uid } = o.metadata;
      return this.memos[uid] || (this.memos[uid] = Object.assign({}, first));
    }

    /* ------------------------------------------------------------ pods */
    /** The list with the pods of a namespace: those of the system are kept apart from those of the visitor. */
    home(ns) {
      return SYSTEM.test(ns) ? this.systemPods : this.pods;
    }
    everyPod() {
      return this.pods.concat(this.systemPods);
    }
    podNamed(ns, name) {
      return this.home(ns).find((p) => p.ns === ns && p.name === name);
    }
    /** The pods that an object keeps. */
    podsOf(o) {
      const { namespace: ns, name } = o.metadata;
      return this.home(ns).filter(
        (p) =>
          p.ns === ns &&
          (o.kind === "Deployment" ? p.owner === name : !!p.by && p.by.kind === o.kind && p.by.name === name),
      );
    }
    phaseOf(pod) {
      return this.podStatus(pod).phase;
    }
    startOf(pod) {
      return Math.max(pod.createdAt, pod.scheduledAt || 0, 0);
    }
    /** Look again when a pod that is not ready may have become so. */
    awaitReady(pod) {
      if (!pod.node) return;
      const delay = this.mainsOf(pod).map((c) => ((c.readinessProbe || {}).initialDelaySeconds || 0) * 1000);
      this.wake(this.beginsAt(pod) + Math.max(0, ...delay));
      if (this.phaseOf(pod) === "Pending") this.wake(this.nextChange(pod));
    }
    /** Why the API server does not take a pod into a namespace, or "". Fills in what a LimitRange gives. */
    notAllowed(ns, spec) {
      const space = this.get("Namespace", null, ns);
      if (space && space.metadata.deletionTimestamp)
        return `unable to create new content in namespace ${ns} because it is being terminated`;
      const account = spec.serviceAccountName || "default";
      if (account !== "default" && !this.get("ServiceAccount", ns, account))
        return `error looking up service account ${ns}/${account}: serviceaccount "${account}" not found`;
      const pc = spec.priorityClassName;
      if (pc && !this.get("PriorityClass", null, pc)) return `no PriorityClass with name ${pc} was found`;
      return this.admit(ns, spec);
    }
    /** A new pod, or null when it is not let in (this.refusal says why).
     * o: {name or prefix, labels, annotations, spec, by: {kind, name}, owner, hash, only (a node), index} */
    newPod(ns, o) {
      const name = o.name || o.prefix + U.suffix(o.prefix + this.seq++ + this.name, 5);
      let spec = IG.kinds.asked(U.clone(o.spec));
      const annotations = Object.assign({}, o.annotations);
      let why = this.notAllowed(ns, spec);
      if (!why && this.openshift && !SYSTEM.test(ns)) {
        const got = this.constrain(ns, spec, o.who);
        if (got.why) ({ why } = got);
        else {
          ({ spec } = got);
          annotations["openshift.io/scc"] = got.name;
        }
      }
      if (why) {
        this.refusal = `pods "${name}" is forbidden: ${why}`;
        return null;
      }
      const pod = {
        name,
        ns,
        owner: o.owner || null,
        by: o.by || null,
        hash: o.hash || null,
        only: o.only || null,
        index: o.index ?? null,
        prefix: o.prefix || o.generateName || null,
        system: this.isPart(ns, spec),
        version: 1000 + this.seq * 7,
        labels: Object.assign({}, o.labels),
        annotations,
        spec,
        createdAt: this.world.stamp(),
        node: null,
        ip: null,
        access: [],
        uid: this.uidOf("Pod", ns, name + this.seq++),
      };
      if (SYSTEM.test(ns)) this.systemPods.push(pod);
      else this.pods.push(pod);
      this.moves++;
      this.schedule(pod);
      return pod;
    }
    /** A pod for a workload; when it is refused, the workload says so in an event. */
    podFor(o, more, from, says) {
      const { template: t } = o.spec;
      const { kind, metadata: md } = o;
      const pod = this.newPod(
        md.namespace,
        Object.assign(
          { by: { kind, name: md.name }, prefix: md.name + "-", spec: t.spec },
          more,
          { labels: Object.assign({}, (t.metadata || {}).labels, more.labels) },
          { annotations: Object.assign({}, (t.metadata || {}).annotations, more.annotations) },
        ),
      );
      const on = more.on || o;
      if (pod) this.note(on, "Normal", "SuccessfulCreate", says ? says(pod) : `Created pod: ${pod.name}`, from);
      else this.note(on, "Warning", "FailedCreate", `Error creating: ${this.refusal}`, from);
      return pod;
    }
    /** How long a pod takes to end after it has been asked: a shell or sleep as process 1 does not hear the signal. */
    farewell(pod, grace) {
      const started = pod.node && this.world.now() >= this.beginsAt(pod);
      if (!started || OVER.test(this.phaseOf(pod))) return 0;
      let ms = 800;
      const { mains } = this.podStatus(pod).look;
      for (const c of this.mainsOf(pod)) {
        const { state } = mains.find((s) => s.c === c) || { state: { is: "running" } };
        if (state.is !== "running") continue; // it has ended already, or has never begun
        const { preStop } = c.lifecycle || {};
        const words = preStop && preStop.exec ? (preStop.exec.command || []).join(" ") : "";
        const [, nap] = /sleep (\d+)/.exec(words) || [];
        const wait = nap || (preStop && preStop.sleep && preStop.sleep.seconds) || 0;
        const box = this.programIn(pod, c.name);
        const deaf = box && box.job && !pod.spec.shareProcessNamespace && this.termOf(box) === undefined;
        if (box) this.lastWords(box);
        ms = Math.max(ms, wait * 1000 + (deaf ? grace : 800));
      }
      return Math.min(ms, Math.max(grace, 800));
    }
    /** Asks pods to end. They are gone at once (seconds: 0) or after their grace time. */
    drop(list, seconds) {
      const now = this.world.now();
      for (const pod of list) {
        const all = this.home(pod.ns);
        if (!all.includes(pod)) continue;
        const grace = (seconds ?? pod.spec.terminationGracePeriodSeconds ?? 30) * 1000;
        const ms = grace > 0 ? this.farewell(pod, grace) : 0;
        this.events.push(...this.podEvents(pod).map((e) => Object.assign(e, { kept: true })));
        const running = pod.node && this.phaseOf(pod) === "Running" && now >= this.beginsAt(pod);
        for (const c of running ? this.mainsOf(pod) : [])
          this.note(pod, "Normal", "Killing", `Stopping container ${c.name}`, "kubelet", `spec.containers{${c.name}}`);
        if (SYSTEM.test(pod.ns)) this.systemPods = all.filter((p) => p !== pod);
        else this.pods = all.filter((p) => p !== pod);
        if (ms) {
          pod.gone = { asked: now, until: now + ms, grace: grace / 1000 };
          this.leaving.push(pod);
          this.wake(now + ms);
        }
        this.moves++;
      }
    }
    /** Pods whose time is over, and claims, volumes and namespaces that waited for them. */
    letGo() {
      const now = this.world.now();
      const still = this.leaving.filter((p) => p.gone.until > now);
      if (still.length < this.leaving.length) {
        this.leaving = still;
        this.moves++;
      }
      for (const p of still) this.wake(p.gone.until);
      for (const v of this.list("PersistentVolume")) this.keepVolume(v);
      for (const n of this.list("Namespace")) {
        const { name, deletionTimestamp } = n.metadata;
        if (!deletionTimestamp || this.leaving.some((p) => p.ns === name)) continue;
        // the controller looks through all kinds of objects before it lets the namespace go
        const end = Date.parse(deletionTimestamp) + 5000;
        if (end > now) this.wake(end);
        else this.forget(n);
      }
    }
    /** A taint with the effect NoExecute drives pods away. */
    evict() {
      for (const n of this.nodes)
        for (const t of n.taints)
          if (t.effect === "NoExecute")
            for (const p of this.everyPod())
              if (p.node === n.name && !p.system && !tolerates(this.toleranceOf(p), t)) {
                this.drop([p]);
                this.note(
                  p,
                  "Normal",
                  "TaintManagerEviction",
                  `Marking for deletion Pod ${p.ns}/${p.name}`,
                  "taint-eviction-controller",
                );
              }
    }

    /* ------------------------------------------------------------ the scheduler */
    toleranceOf(pod) {
      return (pod.spec.tolerations || []).concat(pod.by && pod.by.kind === "DaemonSet" ? STEADFAST : []);
    }
    podRequests(spec) {
      const need = this.need(spec);
      return { cpu: need.cpu || 0, mem: need.memory || 0 };
    }
    nodeAllocated(n) {
      let cpu = 0,
        mem = 0;
      for (const p of this.everyPod())
        if (p.node === n.name) {
          if ((p.spec.restartPolicy || "Always") !== "Always" && OVER.test(this.phaseOf(p))) continue;
          const r = this.podRequests(p.spec);
          cpu += r.cpu;
          mem += r.mem;
        }
      return { cpu, mem };
    }
    /** The labels of a node with those that every node has. */
    nodeLabels(n) {
      return Object.assign(
        {
          "beta.kubernetes.io/arch": "amd64",
          "beta.kubernetes.io/os": "linux",
          "kubernetes.io/arch": "amd64",
          "kubernetes.io/hostname": n.name,
          "kubernetes.io/os": "linux",
        },
        n.role === "control-plane" ? { "node-role.kubernetes.io/control-plane": "" } : {},
        this.flavor === "eks"
          ? {
              "topology.kubernetes.io/region": "ap-northeast-1",
              "topology.kubernetes.io/zone": "ap-northeast-1" + "ac"[(n.index + 1) % 2],
            }
          : this.openshift
            ? { "node-role.kubernetes.io/worker": "", "node.openshift.io/os_id": "rhel" }
            : {},
        n.labels,
      );
    }
    /** Do the terms of a node affinity (or of a volume) name this node? */
    nodeFits(terms, n) {
      const labels = this.nodeLabels(n);
      return terms.some((t) => {
        const all = (t.matchExpressions || []).concat(
          (t.matchFields || []).map((f) => Object.assign({}, f, { key: "\0" + f.key })),
        );
        const have = Object.assign({ "\0metadata.name": n.name }, labels);
        return (
          all.length > 0 &&
          all.every((e) =>
            e.operator === "Gt"
              ? Number(have[e.key]) > Number(e.values[0])
              : e.operator === "Lt"
                ? Number(have[e.key]) < Number(e.values[0])
                : selects({ matchExpressions: [e] }, have),
          )
        );
      });
    }
    /** Does a node have a pod that a term of an affinity means, in the same domain (host, zone)? */
    hasNear(pod, term, n) {
      const domain = this.nodeLabels(n)[term.topologyKey];
      if (domain === undefined) return false;
      const spaces = term.namespaces && term.namespaces.length ? term.namespaces : [pod.ns];
      return this.everyPod().some((p) => {
        const at = p !== pod && p.node && this.nodes.find((x) => x.name === p.node);
        return (
          !!at &&
          spaces.includes(p.ns) &&
          this.nodeLabels(at)[term.topologyKey] === domain &&
          selects(term.labelSelector || {}, p.labels)
        );
      });
    }
    claimsOf(pod) {
      return (pod.spec.volumes || [])
        .filter((v) => v[CLAIM])
        .map((v) => ({ name: v[CLAIM].claimName, o: this.get("PersistentVolumeClaim", pod.ns, v[CLAIM].claimName) }));
    }
    /** Why a pod cannot run on a node: {why: [texts], never: nobody could make room for it}, or null. */
    unfit(pod, n) {
      const { spec } = pod;
      const no = (why, never) => ({ why: [].concat(why), never });
      const st = this.nodeState(n);
      const mine = this.toleranceOf(pod);
      const { taints } = st;
      const closed = taints.find((t) => t.key === "node.kubernetes.io/unschedulable");
      if (closed && !tolerates(mine, closed)) return no("node(s) were unschedulable", true);
      if (taints.some((t) => t !== closed && /^No(Schedule|Execute)$/.test(t.effect) && !tolerates(mine, t)))
        return no("node(s) had untolerated taint(s)", true);
      if (pod.only && pod.only !== n.name) return no("node(s) didn't satisfy plugin(s) [NodeAffinity]", true);
      const { nodeAffinity, podAffinity, podAntiAffinity } = spec.affinity || {};
      const must = (a) => (a && a.requiredDuringSchedulingIgnoredDuringExecution) || null;
      const terms = must(nodeAffinity);
      if (
        !selects({ matchLabels: spec.nodeSelector || {} }, this.nodeLabels(n)) ||
        (terms && !this.nodeFits(terms.nodeSelectorTerms || [], n))
      )
        return no("node(s) didn't match Pod's node affinity/selector", true);
      const here = this.everyPod().filter((p) => p !== pod && p.node === n.name);
      const ports = (p) =>
        (p.spec.containers || []).flatMap((c) => (c.ports || []).map((x) => x.hostPort)).filter(Boolean);
      const taken = here.flatMap(ports);
      if (ports(pod).some((x) => taken.includes(x)))
        return no("node(s) didn't have free ports for the requested pod ports", false);
      const need = this.podRequests(spec);
      const used = this.nodeAllocated(n);
      const lack = [];
      if (need.cpu && used.cpu + need.cpu > n.cpu) lack.push("Insufficient cpu");
      if (need.mem && used.mem + need.mem > n.mem) lack.push("Insufficient memory");
      const gpu = Object.keys(this.need(spec)).filter((k) => k.includes("/"));
      lack.push(...gpu.map((k) => `Insufficient ${k}`));
      if (lack.length) return no(lack, need.cpu > n.cpu || need.mem > n.mem || gpu.length > 0);
      for (const { o } of this.claimsOf(pod)) {
        const pv = o && o.spec.volumeName && this.get("PersistentVolume", null, o.spec.volumeName);
        const where = pv && pv.spec.nodeAffinity && pv.spec.nodeAffinity.required;
        if (where && !this.nodeFits(where.nodeSelectorTerms || [], n))
          return no("node(s) didn't match PersistentVolume's node affinity", true);
        const { provisioner } = (o && this.get("StorageClass", null, o.spec.storageClassName)) || {};
        if (!pv && provisioner && !PROVISIONERS[provisioner] && !this.volumeFor(o))
          return no("node(s) didn't find available persistent volumes to bind", true);
      }
      for (const t of spec.topologySpreadConstraints || []) {
        if (t.whenUnsatisfiable === "ScheduleAnyway") continue;
        const labels = this.nodeLabels(n);
        const text = "node(s) didn't match pod topology spread constraints";
        if (!(t.topologyKey in labels)) return no(`${text} (missing required label)`, true);
        const count = {};
        for (const x of this.nodes) {
          const domain = this.nodeLabels(x)[t.topologyKey];
          if (domain === undefined || this.nodeState(x).taints.some((y) => !tolerates(mine, y))) continue;
          count[domain] =
            (count[domain] || 0) +
            this.home(pod.ns).filter(
              (p) => p !== pod && p.ns === pod.ns && p.node === x.name && selects(t.labelSelector || {}, p.labels),
            ).length;
        }
        const own = selects(t.labelSelector || {}, pod.labels) ? 1 : 0;
        if ((count[labels[t.topologyKey]] || 0) + own - Math.min(...Object.values(count)) > t.maxSkew)
          return no(text, false);
      }
      // the first of a group that wants to be together may go anywhere
      const near = must(podAffinity) || [];
      const alone = (t) =>
        selects(t.labelSelector || {}, pod.labels) && !this.nodes.some((x) => this.hasNear(pod, t, x));
      if (near.some((t) => !this.hasNear(pod, t, n) && !alone(t)))
        return no("node(s) didn't match pod affinity rules", true);
      if ((must(podAntiAffinity) || []).some((t) => this.hasNear(pod, t, n)))
        return no("node(s) didn't match pod anti-affinity rules", false);
      const others = this.everyPod().filter(
        (p) => p !== pod && p.node && must((p.spec.affinity || {}).podAntiAffinity),
      );
      const domainOf = (name, key) => this.nodeLabels(this.nodes.find((x) => x.name === name) || n)[key];
      if (
        others.some((p) =>
          must(p.spec.affinity.podAntiAffinity).some(
            (t) =>
              p.ns === pod.ns &&
              selects(t.labelSelector || {}, pod.labels) &&
              domainOf(p.node, t.topologyKey) === domainOf(n.name, t.topologyKey),
          ),
        )
      )
        return no("node(s) didn't satisfy existing pods anti-affinity rules", false);
      return null;
    }
    /** How much a pod would like a node: the weights of what it prefers. */
    liking(pod, n) {
      const { nodeAffinity, podAffinity, podAntiAffinity } = pod.spec.affinity || {};
      const soft = (a) => (a && a.preferredDuringSchedulingIgnoredDuringExecution) || [];
      const sum = (list, f) => list.reduce((s, x) => s + (f(x) ? x.weight : 0), 0);
      return (
        sum(soft(nodeAffinity), (x) => this.nodeFits([x.preference], n)) +
        sum(soft(podAffinity), (x) => this.hasNear(pod, x.podAffinityTerm, n)) -
        sum(soft(podAntiAffinity), (x) => this.hasNear(pod, x.podAffinityTerm, n))
      );
    }
    schedule(pod) {
      const all = this.nodes.length;
      const from = "default-scheduler";
      const waits = (text) => {
        if (pod.schedMsg !== text) this.note(pod, "Warning", "FailedScheduling", text, from);
        pod.schedMsg = text;
        pod.node = null;
        return false;
      };
      const place = (n) => {
        pod.node = n.name;
        pod.ip = pod.spec.hostNetwork ? n.ip : `10.244.${n.index}.${(this.seq++ % 250) + 3}`;
        pod.hostIP = n.ip;
        pod.scheduledAt = this.world.bootstrap ? pod.createdAt : this.world.now();
        pod.schedMsg = null;
        // the first pod of an image on a node waits until it has been pulled
        for (const { image } of (pod.spec.containers || []).concat(pod.spec.initContainers || []))
          if (!n.images[image]) n.images[image] = { at: pod.scheduledAt, pod: pod.uid };
        this.moves++;
        return true;
      };
      const wanted = pod.spec.nodeName && this.nodes.find((n) => n.name === pod.spec.nodeName);
      if (wanted) return place(wanted);
      const claims = this.claimsOf(pod);
      const lost = claims.find((c) => !c.o);
      const head = `0/${all} nodes are available:`;
      if (lost) return waits(`${head} persistentvolumeclaim "${lost.name}" not found. not found`);
      const open = claims.filter((c) => !this.isBound(c.o));
      if (open.some((c) => !this.comesLater(c.o) && !this.making[`${pod.ns}/${c.name}`]))
        return waits(`${head} pod has unbound immediate PersistentVolumeClaims. not found`);
      const looked = this.nodes.map((n) => ({ n, bad: this.unfit(pod, n) }));
      const fits = looked.filter((x) => !x.bad).map((x) => x.n);
      if (!fits.length) {
        const count = (texts) =>
          Object.entries(texts.reduce((o, t) => Object.assign(o, { [t]: (o[t] || 0) + 1 }), {}))
            .map(([t, n]) => `${n} ${t}`)
            .sort()
            .join(", ");
        const why = count(looked.flatMap((x) => x.bad.why));
        const room = count(
          looked.map((x) =>
            x.bad.never ? "Preemption is not helpful for scheduling" : "No preemption victims found for incoming pod",
          ),
        );
        return waits(`${head} ${why}. preemption: ${head} ${room}.`);
      }
      const on = (n) => this.pods.filter((p) => p.node === n.name).length;
      const free = (n) => n.cpu - this.nodeAllocated(n).cpu;
      const [best] = fits
        .map((n) => ({ n, like: this.liking(pod, n), on: on(n), free: free(n) }))
        .sort((a, b) => b.like - a.like || a.on - b.on || b.free - a.free);
      if (!open.length) return place(best.n);
      // its volumes are made first, on the node that it is going to
      for (const c of open) {
        const key = `${pod.ns}/${c.name}`;
        if (this.making[key]) continue;
        this.making[key] = { at: this.world.now(), node: best.n.name };
        this.moves++;
      }
      pod.schedMsg = null;
      return false;
    }

    /* ------------------------------------------------------------ claims and volumes */
    isBound(c) {
      return !!(c.status && c.status.phase === "Bound");
    }
    /** Does a claim wait for its first pod? */
    comesLater(c) {
      const sc = c.spec.storageClassName && this.get("StorageClass", null, c.spec.storageClassName);
      return !!sc && sc.volumeBindingMode === "WaitForFirstConsumer";
    }
    /** The pods that use a claim, also those that are about to end. */
    usersOf(c) {
      const { namespace: ns, name } = c.metadata;
      const uses = (p) => p.ns === ns && (p.spec.volumes || []).some((v) => v[CLAIM] && v[CLAIM].claimName === name);
      return this.home(ns)
        .filter((p) => uses(p) && !OVER.test(this.phaseOf(p)))
        .concat(this.leaving.filter(uses));
    }
    /** A free volume that is good enough for a claim: the smallest. */
    volumeFor(c) {
      const { spec: s } = c;
      const size = U.mem(s.resources.requests.storage);
      const [best] = this.list("PersistentVolume")
        .filter((v) => {
          const ref = v.spec.claimRef;
          if (ref && ref.uid) return ref.uid === c.metadata.uid;
          if (ref && (ref.name !== c.metadata.name || ref.namespace !== c.metadata.namespace)) return false;
          if (s.volumeName) return s.volumeName === v.metadata.name;
          return (
            !v.metadata.deletionTimestamp &&
            (v.spec.storageClassName || "") === (s.storageClassName || "") &&
            U.mem(v.spec.capacity.storage) >= size &&
            s.accessModes.every((m) => v.spec.accessModes.includes(m)) &&
            (!s.selector || selects(s.selector, v.metadata.labels))
          );
        })
        .sort((a, b) => U.mem(a.spec.capacity.storage) - U.mem(b.spec.capacity.storage));
      return best || null;
    }
    bind(c, v) {
      const { name, namespace, uid, resourceVersion } = c.metadata;
      const by = { "pv.kubernetes.io/bound-by-controller": "yes" };
      c.metadata.annotations = Object.assign({ "pv.kubernetes.io/bind-completed": "yes" }, by, c.metadata.annotations);
      c.spec.volumeName = v.metadata.name;
      c.status = { accessModes: v.spec.accessModes, capacity: { storage: v.spec.capacity.storage }, phase: "Bound" };
      this.memoOf(c).bound = this.world.now();
      if (!v.spec.claimRef || !v.spec.claimRef.uid)
        v.metadata.annotations = Object.assign({}, v.metadata.annotations, by);
      v.spec.claimRef = { apiVersion: "v1", kind: "PersistentVolumeClaim", name, namespace, resourceVersion, uid };
      v.status = { lastPhaseTransitionTime: iso(this.world.now()), phase: "Bound" };
      this.moves++;
    }
    /** The volume that a storage class makes for a claim. */
    provision(c, sc, node) {
      const { namespace: ns, name, uid } = c.metadata;
      const pv = `pvc-${uid}`;
      const kind = PROVISIONERS[sc.provisioner];
      const near = this.nodes.find((n) => n.name === node) || this.nodes[this.nodes.length - 1];
      const only = (key, value) => ({
        required: { nodeSelectorTerms: [{ matchExpressions: [{ key, operator: "In", values: [value] }] }] },
      });
      const zone = this.nodeLabels(near)["topology.kubernetes.io/zone"] || "ap-northeast-1a";
      const size = Math.ceil(U.mem(c.spec.resources.requests.storage) / 1024);
      return this.store({
        apiVersion: "v1",
        kind: "PersistentVolume",
        metadata: {
          name: pv,
          annotations: Object.assign(
            { "pv.kubernetes.io/provisioned-by": kind.driver || sc.provisioner },
            kind.local ? { "local.path.provisioner/selected-node": near.name } : {},
          ),
          finalizers: ["kubernetes.io/pv-protection"],
        },
        spec: Object.assign(
          {
            accessModes: c.spec.accessModes,
            capacity: { storage: kind.local ? String(c.spec.resources.requests.storage) : `${size}Gi` },
            claimRef: { apiVersion: "v1", kind: "PersistentVolumeClaim", name, namespace: ns, uid },
          },
          kind.local
            ? {
                local: { path: `/opt/local-path-provisioner/${pv}_${ns}_${name}` },
                nodeAffinity: only("kubernetes.io/hostname", near.name),
              }
            : {
                csi: { driver: kind.driver, fsType: "ext4", volumeHandle: "vol-0" + U.hex(pv, 16) },
                nodeAffinity: only("topology.kubernetes.io/zone", zone),
              },
          {
            persistentVolumeReclaimPolicy: sc.reclaimPolicy || "Delete",
            storageClassName: sc.metadata.name,
            volumeMode: c.spec.volumeMode || "Filesystem",
          },
        ),
      });
    }
    keepClaim(c) {
      const { namespace: ns, name } = c.metadata;
      const key = `${ns}/${name}`;
      const now = this.world.now();
      if (c.metadata.deletionTimestamp) {
        if (!this.usersOf(c).length) this.forget(c);
        return;
      }
      if (this.isBound(c)) return;
      if (!c.status) c.status = { phase: "Pending" };
      const say = (type, reason, text, from = "persistentvolume-controller") => this.note(c, type, reason, text, from);
      const free = this.volumeFor(c);
      const wanted = c.spec.storageClassName;
      const making = this.making[key];
      if (free && (!this.comesLater(c) || making)) {
        delete this.making[key];
        return this.bind(c, free);
      }
      if (c.spec.volumeName) return; // the volume that it names is not there or not free
      if (!wanted)
        return say(
          "Normal",
          "FailedBinding",
          "no persistent volumes available for this claim and no storage class is set",
        );
      const sc = this.get("StorageClass", null, wanted);
      if (!sc) return say("Warning", "ProvisioningFailed", `storageclass.storage.k8s.io "${wanted}" not found`);
      if (this.comesLater(c) && !making)
        return say("Normal", "WaitForFirstConsumer", "waiting for first consumer to be created before binding");
      const kind = PROVISIONERS[sc.provisioner];
      if (!making) this.making[key] = { at: now, node: null };
      const { at, node } = this.making[key];
      const maker = kind
        ? `${sc.provisioner}_${kind.local ? this.makerName() : "ebs-csi-controller-" + U.suffix(this.name + "ebs", 10)}_${this.uidOf("Pod", "", this.name)}`
        : "";
      if (kind && kind.local && c.spec.accessModes.some((m) => !/^ReadWriteOnce(Pod)?$/.test(m)))
        return say(
          "Warning",
          "ProvisioningFailed",
          `failed to provision volume with StorageClass "${wanted}": NodePath only supports ReadWriteOnce and ReadWriteOncePod (1.22+) access modes`,
          maker,
        );
      if (node)
        c.metadata.annotations = Object.assign({}, c.metadata.annotations, {
          "volume.beta.kubernetes.io/storage-provisioner": sc.provisioner,
          "volume.kubernetes.io/selected-node": node,
          "volume.kubernetes.io/storage-provisioner": sc.provisioner,
        });
      if (kind && now === at)
        say("Normal", "Provisioning", `External provisioner is provisioning volume for claim "${key}"`, maker);
      say(
        "Normal",
        "ExternalProvisioning",
        `Waiting for a volume to be created either by the external provisioner '${sc.provisioner}' or manually by the system administrator. If volume creation is delayed, please verify that the provisioner is running and correctly registered.`,
      );
      if (!kind) return;
      if (now < at + MAKING) return this.wake(at + MAKING);
      delete this.making[key];
      const v = this.provision(c, sc, node);
      say("Normal", "ProvisioningSucceeded", `Successfully provisioned volume ${v.metadata.name}`, maker);
      this.bind(c, v);
    }
    /** A volume whose claim is gone is released: what a storage class has made goes away with it. */
    keepVolume(v) {
      const ref = v.spec.claimRef;
      const now = this.world.now();
      if (!v.status) {
        v.status = { lastPhaseTransitionTime: iso(now), phase: "Available" };
        this.moves++;
      }
      const c = ref && ref.uid && this.get("PersistentVolumeClaim", ref.namespace, ref.name);
      const held = !!c && c.metadata.uid === ref.uid;
      if (ref && ref.uid && !held && v.status.phase === "Bound") {
        v.status = { lastPhaseTransitionTime: iso(now), phase: "Released" };
        this.memoOf(v).released = now;
        this.moves++;
      }
      const made = (v.metadata.annotations || {})["pv.kubernetes.io/provisioned-by"];
      if (v.status.phase === "Released" && made && v.spec.persistentVolumeReclaimPolicy === "Delete") {
        const at = (this.memoOf(v).released || 0) + 3000;
        if (now >= at) this.forget(v);
        else this.wake(at);
      } else if (v.metadata.deletionTimestamp && !held) this.forget(v);
    }
    /** The name of the pod that makes the local volumes. */
    makerName() {
      const maker = this.systemPods.find((p) => /^local-path-provisioner-/.test(p.name));
      return maker ? maker.name : "local-path-provisioner";
    }

    /* ------------------------------------------------------------ revisions */
    /** The revisions of a pod template: [{rev, hash, template, cause, at, want}], the newest at the end. */
    deployHistory(ns, name, kind = "Deployment") {
      const k = `${kind}/${ns}/${name}`;
      if (!this.history.has(k)) this.history.set(k, []);
      return this.history.get(k);
    }
    templateHash(tpl) {
      const text = stable(tpl);
      if (!hashes.has(text)) {
        if (hashes.size > 500) hashes.clear();
        hashes.set(text, U.suffix(text, 10));
      }
      return hashes.get(text);
    }
    /** The revision that an object asks for now. An older one that comes back gets a new number. */
    revise(o) {
      const { namespace: ns, name, annotations } = o.metadata;
      const list = this.deployHistory(ns, name, o.kind);
      const hash = this.templateHash(o.spec.template);
      const last = list[list.length - 1];
      if (last && o.kind === "Deployment" && o.spec.paused) return last;
      if (!last || last.hash !== hash) {
        const old = list.findIndex((h) => h.hash === hash);
        const before = old >= 0 ? list.splice(old, 1)[0] : { at: this.world.now(), want: 0 };
        list.push(Object.assign(before, { rev: (last ? last.rev : 0) + 1, hash, template: U.clone(o.spec.template) }));
        const kept = new Set(this.podsOf(o).map((p) => p.hash));
        const limit = (o.spec.revisionHistoryLimit ?? 10) + 1;
        for (let i = 0; i < list.length - 1 && list.length > limit;) kept.has(list[i].hash) ? i++ : list.splice(i, 1);
        this.moves++;
      }
      const now = list[list.length - 1];
      now.cause = (annotations || {})["kubernetes.io/change-cause"] || null;
      return now;
    }

    /* ------------------------------------------------------------ Deployment, ReplicaSet */
    keepDeployment(d) {
      const { namespace: ns, name } = d.metadata;
      const s = d.spec;
      const from = "deployment-controller";
      // a pod whose labels no longer fit belongs to nobody
      for (const p of this.podsOf(d)) if (!selects(s.selector, p.labels)) Object.assign(p, { owner: null, by: null });
      const mine = this.podsOf(d);
      const now = this.revise(d);
      const { hash } = now;
      const cur = mine.filter((p) => p.hash === hash);
      const old = mine.filter((p) => p.hash !== hash);
      const replicas = s.replicas ?? 1;
      const { type, rollingUpdate = {} } = s.strategy || {};
      const set = (h) => `${name}-${h}`;
      const own = { on: { kind: "ReplicaSet", metadata: { namespace: ns, name: set(hash) } } };
      const add = () =>
        this.podFor(
          Object.assign({}, d, { spec: { template: now.template } }),
          {
            by: { kind: "ReplicaSet", name: set(hash) },
            owner: name,
            hash,
            prefix: `${set(hash)}-`,
            labels: { "pod-template-hash": hash },
            on: own.on,
          },
          "replicaset-controller",
        );
      const list = this.deployHistory(ns, name);
      /** The controller sets how many pods a ReplicaSet is to have, and says so. */
      const scale = (r, n) => {
        const was = r.want || 0;
        r.want = n;
        if (was === n) return;
        this.moves++;
        this.note(
          d,
          "Normal",
          "ScalingReplicaSet",
          `Scaled ${n > was ? "up" : "down"} replica set ${set(r.hash)} from ${was} to ${n}`,
          from,
        );
      };
      let target = replicas,
        keep = 0;
      if (type === "Recreate" && old.length) {
        for (const r of list) if (r !== now) scale(r, 0);
        this.drop(old);
        old.length = 0;
      }
      if (type === "Recreate" && this.leaving.some((p) => p.ns === ns && p.owner === name && p.hash !== hash)) return;
      if (old.length && replicas > 0) {
        // the first new pod shows whether the version works
        if (!cur.length) {
          scale(now, 1);
          const first = add();
          if (first) cur.push(first);
        }
        const works = cur.length > 0 && !!cur[0].node && this.containerVerdict(cur[0]).ready;
        const good = old.filter((p) => this.podStatus(p, true).ready);
        if (!works && good.length) {
          const surge = share(rollingUpdate.maxSurge ?? "25%", replicas, true);
          const less = share(rollingUpdate.maxUnavailable ?? "25%", replicas, false) || (surge ? 0 : 1);
          keep = Math.min(good.length, Math.max(0, replicas - less));
          target = Math.max(0, Math.min(replicas, replicas + surge - keep));
        }
      }
      const ready = (p) => Number(this.podStatus(p, true).ready);
      const sorted = old.slice().sort((a, b) => ready(b) - ready(a));
      const away = sorted.slice(keep);
      scale(now, target);
      for (const r of list) if (r !== now) scale(r, sorted.slice(0, keep).filter((p) => p.hash === r.hash).length);
      if (cur.length > target)
        away.push(
          ...cur
            .slice()
            .sort((a, b) => (a.node ? 1 : 0) - (b.node ? 1 : 0) || ready(a) - ready(b) || b.createdAt - a.createdAt)
            .slice(0, cur.length - target),
        );
      for (const p of away)
        this.note(
          { kind: "ReplicaSet", metadata: { namespace: ns, name: set(p.hash) } },
          "Normal",
          "SuccessfulDelete",
          `Deleted pod: ${p.name}`,
          "replicaset-controller",
        );
      this.drop(away);
      now.refused = "";
      for (let i = cur.length; i < target; i++)
        if (!add()) {
          now.refused = this.refusal;
          break;
        }
    }
    keepReplicaSet(o) {
      const { namespace: ns, name } = o.metadata;
      for (const p of this.podsOf(o)) if (!selects(o.spec.selector, p.labels)) p.by = null;
      // pods without an owner that fit are taken in
      for (const p of this.home(ns))
        if (p.ns === ns && !p.by && selects(o.spec.selector, p.labels)) p.by = { kind: "ReplicaSet", name };
      const mine = this.podsOf(o).filter((p) => !OVER.test(this.phaseOf(p)));
      const want = o.spec.replicas ?? 1;
      const from = "replicaset-controller";
      const ready = (p) => Number(this.podStatus(p, true).ready);
      const away = mine
        .slice()
        .sort((a, b) => (a.node ? 1 : 0) - (b.node ? 1 : 0) || ready(a) - ready(b) || b.createdAt - a.createdAt)
        .slice(0, Math.max(0, mine.length - want));
      for (const p of away) this.note(o, "Normal", "SuccessfulDelete", `Deleted pod: ${p.name}`, from);
      this.drop(away);
      for (let i = mine.length; i < want; i++) if (!this.podFor(o, {}, from)) break;
    }

    /* ------------------------------------------------------------ StatefulSet */
    keepStatefulSet(o) {
      const { namespace: ns, name } = o.metadata;
      const s = o.spec;
      const from = "statefulset-controller";
      const now = this.revise(o);
      const list = this.deployHistory(ns, name, "StatefulSet");
      const first = (s.ordinals || {}).start || 0;
      const want = s.replicas ?? 1;
      const apart = s.podManagementPolicy === "Parallel";
      const mine = this.podsOf(o);
      const at = (i) => mine.find((p) => p.name === `${name}-${i}`);
      const { type, rollingUpdate = {} } = s.updateStrategy || {};
      const partition = type === "OnDelete" ? Infinity : rollingUpdate.partition || 0;
      const done = `in StatefulSet ${name} successful`;
      // the revision that the older pods have: one below the partition comes back as it was
      const older = list.filter((r) => r !== now && mine.some((p) => p.hash === r.hash)).pop();
      const memo = this.memoOf(o);
      if (!older && mine.length) memo.current = now.hash;
      const before = list.find((r) => r.hash === memo.current) || older || now;
      const create = (i) => {
        const r = i < partition ? before : now;
        const pod = `${name}-${i}`;
        for (const t of s.volumeClaimTemplates || []) this.claimFor(o, t, pod);
        const volumes = (s.volumeClaimTemplates || []).map((t) => ({
          name: t.metadata.name,
          [CLAIM]: { claimName: `${t.metadata.name}-${pod}` },
        }));
        const spec = Object.assign({}, r.template.spec, {
          volumes: (r.template.spec.volumes || [])
            .filter((v) => !volumes.some((x) => x.name === v.name))
            .concat(volumes),
          hostname: pod,
          subdomain: s.serviceName || undefined,
        });
        return this.podFor(
          Object.assign({}, o, { spec: { template: r.template } }),
          {
            name: pod,
            spec,
            hash: r.hash,
            index: i,
            labels: {
              "apps.kubernetes.io/pod-index": String(i),
              "controller-revision-hash": `${name}-${r.hash}`,
              "statefulset.kubernetes.io/pod-name": pod,
            },
          },
          from,
          (p) => `Create Pod ${p.name} ${done}`,
        );
      };
      const remove = (p) => {
        this.drop([p]);
        this.note(o, "Normal", "SuccessfulDelete", `Delete Pod ${p.name} ${done}`, from);
      };
      for (let i = first; i < first + want; i++) {
        const p = at(i);
        const gone = this.leaving.find((x) => x.ns === ns && x.name === `${name}-${i}`);
        if (gone) {
          this.wake(gone.gone.until);
          if (!apart) return;
        } else if (!p) {
          const made = create(i);
          if (made) this.awaitReady(made);
          if (!apart) return;
        } else if (!this.podStatus(p).ready) {
          this.awaitReady(p);
          if (!apart) return;
        }
      }
      // too many: from the highest number down
      const extra = mine.filter((p) => p.index < first || p.index >= first + want).sort((a, b) => b.index - a.index);
      if (extra.length) {
        if (this.leaving.some((p) => p.ns === ns && p.by && p.by.kind === "StatefulSet" && p.by.name === name)) return;
        for (const p of apart ? extra : extra.slice(0, 1)) {
          remove(p);
          if ((s.persistentVolumeClaimRetentionPolicy || {}).whenScaled === "Delete")
            for (const t of s.volumeClaimTemplates || [])
              this.remove("PersistentVolumeClaim", ns, `${t.metadata.name}-${p.name}`);
        }
        return;
      }
      if (type === "OnDelete") return;
      // an update: from the highest number down to the partition, one after another
      const rest = mine.slice().sort((a, b) => b.index - a.index);
      if (rest.some((p) => !this.podStatus(p).ready)) return;
      const next = rest.find((p) => p.index >= partition && p.hash !== now.hash);
      if (next) remove(next);
      else if (!partition) memo.current = now.hash;
    }
    /** The claim of a pod of a StatefulSet, from the template: it stays when the pod goes. */
    claimFor(o, t, pod) {
      const { namespace: ns, name: set } = o.metadata;
      const name = `${t.metadata.name}-${pod}`;
      if (this.get("PersistentVolumeClaim", ns, name)) return;
      const spec = U.clone(t.spec);
      if (spec.storageClassName === undefined) spec.storageClassName = this.defaultClass();
      this.store({
        apiVersion: "v1",
        kind: "PersistentVolumeClaim",
        metadata: {
          name,
          namespace: ns,
          labels: Object.assign({}, t.metadata.labels, (o.spec.selector || {}).matchLabels),
          annotations: Object.assign({}, t.metadata.annotations),
          finalizers: ["kubernetes.io/pvc-protection"],
        },
        spec,
        status: { phase: "Pending" },
      });
      this.moves++;
      this.note(
        o,
        "Normal",
        "SuccessfulCreate",
        `Create Claim ${name} Pod ${pod} in StatefulSet ${set} success`,
        "statefulset-controller",
      );
      this.keepClaim(this.get("PersistentVolumeClaim", ns, name));
    }
    /** The storage class for a claim that names none, or undefined. */
    defaultClass() {
      const sc = this.list("StorageClass").find(
        (x) => (x.metadata.annotations || {})["storageclass.kubernetes.io/is-default-class"] === "true",
      );
      return sc && sc.metadata.name;
    }

    /* ------------------------------------------------------------ DaemonSet */
    /** Does a DaemonSet want a pod on this node? One that is there already (stays) goes only for NoExecute. */
    belongs(o, n, stays) {
      const { spec } = o.spec.template;
      const all = (spec.tolerations || []).concat(STEADFAST);
      const terms = ((spec.affinity || {}).nodeAffinity || {}).requiredDuringSchedulingIgnoredDuringExecution;
      return (
        this.nodeState(n).taints.every(
          (t) => !(t.effect === "NoExecute" || (t.effect === "NoSchedule" && !stays)) || tolerates(all, t),
        ) &&
        selects({ matchLabels: spec.nodeSelector || {} }, this.nodeLabels(n)) &&
        (!terms || this.nodeFits(terms.nodeSelectorTerms || [], n))
      );
    }
    keepDaemonSet(o) {
      const from = "daemonset-controller";
      const { name } = o.metadata;
      const now = this.revise(o);
      const remove = (list) => {
        for (const p of list) this.note(o, "Normal", "SuccessfulDelete", `Deleted pod: ${p.name}`, from);
        this.drop(list);
      };
      const wanted = this.nodes.filter((n) => this.belongs(o, n));
      const place = (p) => p.only || p.node;
      const mine = this.podsOf(o);
      const fits = (p) => this.nodes.some((n) => n.name === place(p) && this.belongs(o, n, true));
      remove(mine.filter((p) => !fits(p) || OVER.test(this.phaseOf(p))));
      const busy = this.leaving.filter((p) => p.by && p.by.kind === "DaemonSet" && p.by.name === name);
      for (const n of wanted) {
        if (this.podsOf(o).some((p) => place(p) === n.name)) continue;
        const gone = busy.find((p) => place(p) === n.name);
        if (gone) {
          this.wake(gone.gone.until);
          continue;
        }
        const pod = this.podFor(
          o,
          {
            only: n.name,
            hash: now.hash,
            labels: { "controller-revision-hash": now.hash, "pod-template-generation": String(now.rev) },
          },
          from,
        );
        if (!pod) break;
      }
      const { type, rollingUpdate = {} } = o.spec.updateStrategy || {};
      if (type === "OnDelete") return;
      const all = this.podsOf(o);
      const old = all.filter((p) => p.hash !== now.hash);
      if (!old.length) return;
      // one after another: the next goes when all the others are ready
      const ready = (p) => this.podStatus(p).ready;
      const less = Math.max(1, share(rollingUpdate.maxUnavailable ?? 1, wanted.length, true));
      const down = wanted.length - all.filter(ready).length;
      const broken = old.filter((p) => !ready(p));
      for (const p of all) if (!ready(p)) this.awaitReady(p);
      remove(broken.length ? broken : old.slice(0, Math.max(0, less - down)));
    }

    /* ------------------------------------------------------------ Job */
    /** How a Job has ended: "Complete", "Failed" or "". */
    endOfJob(o) {
      const c = ((o.status || {}).conditions || []).find(
        (x) => /^(Complete|Failed)$/.test(x.type) && x.status === "True",
      );
      return c ? c.type : "";
    }
    keepJob(o) {
      const now = this.world.now();
      const { namespace: ns, name } = o.metadata;
      const s = o.spec;
      const from = "job-controller";
      const st = (o.status = o.status || { ready: 0, terminating: 0, uncountedTerminatedPods: {} });
      const of = (type) => (st.conditions || []).find((c) => c.type === type && c.status === "True");
      const set = (type, reason, message, status = "True") => {
        const at = iso(now);
        const c = { lastProbeTime: at, lastTransitionTime: at, message, reason, status, type };
        st.conditions = (st.conditions || []).filter((x) => x.type !== type).concat(c);
        this.moves++;
      };
      const ended = this.endOfJob(o);
      if (ended) {
        if (s.ttlSecondsAfterFinished === undefined) return;
        const at = Date.parse(of(ended).lastTransitionTime) + s.ttlSecondsAfterFinished * 1000;
        if (now >= at) this.remove("Job", ns, name);
        else this.wake(at);
        return;
      }
      const seen = this.memoOf(o, { fails: 0, at: 0 });
      if (!seen.pods) Object.assign(seen, { pods: new Set(), done: new Set() });
      const isMine = (p) => p.ns === ns && !!p.by && p.by.kind === "Job" && p.by.name === name;
      const remove = (list) => {
        for (const p of list) this.note(o, "Normal", "SuccessfulDelete", `Deleted pod: ${p.name}`, from);
        this.drop(list);
      };
      const count = () => {
        const mine = this.podsOf(o);
        const active = mine.filter((p) => !OVER.test(this.phaseOf(p)));
        st.terminating = this.leaving.filter(isMine).length;
        if (active.length) st.active = active.length;
        else delete st.active;
        st.ready = active.filter((p) => this.podStatus(p).ready).length;
        return active;
      };
      if (s.suspend) {
        if (!of("Suspended")) {
          remove(count());
          delete st.startTime;
          set("Suspended", "JobSuspended", "Job suspended");
          this.note(o, "Normal", "Suspended", "Job suspended", from);
        }
        count();
        return;
      }
      const resumed = !!of("Suspended");
      if (resumed) set("Suspended", "JobResumed", "Job resumed", "False");
      if (!st.startTime) {
        st.startTime = iso(now);
        this.moves++;
      }
      for (const p of this.podsOf(o).concat(this.leaving.filter(isMine))) {
        const phase = p.gone ? "Failed" : this.phaseOf(p);
        if (!OVER.test(phase) || seen.pods.has(p.uid)) continue;
        seen.pods.add(p.uid);
        this.moves++;
        if (phase === "Succeeded") {
          st.succeeded = (st.succeeded || 0) + 1;
          seen.fails = 0;
          if (p.index !== null) st.completedIndexes = spans(seen.done.add(p.index));
        } else if (!of("SuccessCriteriaMet")) {
          st.failed = (st.failed || 0) + 1;
          if (!p.gone) Object.assign(seen, { fails: seen.fails + 1, at: now });
        }
      }
      const active = count();
      const late = s.activeDeadlineSeconds ? Date.parse(st.startTime) + s.activeDeadlineSeconds * 1000 : Infinity;
      if (!of("FailureTarget") && !of("SuccessCriteriaMet")) {
        const again = active.reduce((n, p) => n + this.podStatus(p).restarts, 0);
        const inPlace = s.template.spec.restartPolicy === "OnFailure";
        const enough = s.completions === undefined ? 1 : s.completions;
        const tooOften =
          (st.failed || 0) > s.backoffLimit || (inPlace && (s.backoffLimit ? again >= s.backoffLimit : again > 0));
        if (now >= late) set("FailureTarget", "DeadlineExceeded", "Job was active longer than specified deadline");
        else if (tooOften) set("FailureTarget", "BackoffLimitExceeded", "Job has reached the specified backoff limit");
        else if ((st.succeeded || 0) >= enough && (s.completions !== undefined || !active.length))
          set("SuccessCriteriaMet", "CompletionsReached", "Reached expected number of succeeded pods");
      }
      const target = of("FailureTarget") || of("SuccessCriteriaMet");
      if (target) {
        remove(active);
        count();
        if (st.terminating) return;
        const good = target.type === "SuccessCriteriaMet";
        set(good ? "Complete" : "Failed", target.reason, target.message);
        if (good) st.completionTime = iso(now);
        this.note(
          o,
          good ? "Normal" : "Warning",
          good ? "Completed" : target.reason,
          good ? "Job completed" : target.message,
          from,
        );
        return;
      }
      this.wake(late);
      const left = s.completions === undefined ? Infinity : s.completions - (st.succeeded || 0);
      const want = s.completions === undefined && st.succeeded ? active.length : Math.min(s.parallelism, left);
      if (active.length > want) remove(active.slice(want));
      const again = seen.at + Math.min(360e3, 10e3 * 2 ** (seen.fails - 1));
      if (active.length < want && seen.fails && now < again) this.wake(again);
      else
        for (let n = active.length; n < want; n++) {
          const pod = this.podFor(o, s.completionMode === "Indexed" ? this.nextIndex(o, seen.done) : {}, from);
          if (!pod) break;
        }
      if (resumed) this.note(o, "Normal", "Resumed", "Job resumed", from);
      for (const p of count()) this.wake(this.nextChange(p));
    }
    /** What the next pod of an indexed Job gets. */
    nextIndex(o, done) {
      const { name } = o.metadata;
      const taken = new Set(
        this.podsOf(o)
          .filter((p) => !OVER.test(this.phaseOf(p)))
          .map((p) => p.index),
      );
      let i = 0;
      while (done.has(i) || taken.has(i)) i++;
      const key = "batch.kubernetes.io/job-completion-index";
      const spec = U.clone(o.spec.template.spec);
      spec.hostname = `${name}-${i}`;
      const env = { name: "JOB_COMPLETION_INDEX", valueFrom: { fieldRef: { fieldPath: `metadata.labels['${key}']` } } };
      for (const c of spec.containers.concat(spec.initContainers || [])) c.env = (c.env || []).concat(env);
      return {
        index: i,
        prefix: `${name}-${i}-`,
        spec,
        labels: { [key]: String(i) },
        annotations: { [key]: String(i) },
      };
    }

    /* ------------------------------------------------------------ CronJob */
    keepCronJob(o) {
      const now = this.world.now();
      const { namespace: ns, name, uid } = o.metadata;
      const s = o.spec;
      const from = "cronjob-controller";
      const st = (o.status = o.status || {});
      const say = (type, reason, text) => this.note(o, type, reason, text, from);
      const jobs = this.list("Job", ns).filter((j) => (j.metadata.ownerReferences || []).some((r) => r.uid === uid));
      for (const a of st.active || []) {
        const j = jobs.find((x) => x.metadata.uid === a.uid);
        const end = j && this.endOfJob(j);
        if (j && !end) continue;
        st.active = st.active.filter((x) => x !== a);
        this.moves++;
        if (!j) say("Normal", "MissingJob", `Active job went missing: ${a.name}`);
        else say("Normal", "SawCompletedJob", `Saw completed job: ${a.name}, condition: ${end}`);
        if (end === "Complete") st.lastSuccessfulTime = j.status.completionTime;
      }
      if (st.active && !st.active.length) delete st.active;
      const known = new Set((st.active || []).map((a) => a.uid));
      for (const j of jobs)
        if (!this.endOfJob(j) && !known.has(j.metadata.uid) && !this.memos[j.metadata.uid])
          say("Warning", "UnexpectedJob", `Saw a job that the controller did not create or forgot: ${j.metadata.name}`);
      for (const [end, limit] of [
        ["Complete", s.successfulJobsHistoryLimit ?? 3],
        ["Failed", s.failedJobsHistoryLimit ?? 1],
      ]) {
        const over = jobs
          .filter((j) => this.endOfJob(j) === end)
          .sort((a, b) => Date.parse(a.status.startTime) - Date.parse(b.status.startTime));
        for (const j of over.slice(0, Math.max(0, over.length - limit))) {
          this.remove("Job", ns, j.metadata.name);
          say("Normal", "SuccessfulDelete", `Deleted job ${j.metadata.name}`);
        }
      }
      if (s.suspend) return;
      const after = Math.max(Date.parse(st.lastScheduleTime || o.metadata.creationTimestamp), 0);
      let due = null;
      for (let t = nextTime(s.schedule, after, s.timeZone), i = 0; t && t <= now && i < 9000; i++) {
        due = t;
        t = nextTime(s.schedule, t, s.timeZone);
      }
      // of a long time only the last runs can still be seen
      const coming = [];
      for (let t = nextTime(s.schedule, now, s.timeZone), i = 0; t && t <= this.until && i < 9000; i++) {
        coming.push(t);
        if (coming.length > 60) coming.shift();
        t = nextTime(s.schedule, t, s.timeZone);
      }
      if (coming.length) this.wake(coming[0]);
      if (!due) return;
      const wait = s.startingDeadlineSeconds;
      if (wait !== undefined && wait !== null && now - due > wait * 1000) {
        const text = IG.strftime("%a, %d %b %Y %H:%M:%S +0000", due);
        return say("Warning", "MissSchedule", `Missed scheduled time to start a job: ${text}`);
      }
      if (st.active && s.concurrencyPolicy === "Forbid")
        return say(
          "Normal",
          "JobAlreadyActive",
          "Not starting job because prior execution is running and concurrency policy is Forbid",
        );
      if (st.active && s.concurrencyPolicy === "Replace")
        for (const a of st.active) {
          this.remove("Job", ns, a.name);
          say("Normal", "SuccessfulDelete", `Deleted job ${a.name}`);
          st.active = st.active.filter((x) => x !== a);
        }
      const { metadata: md = {}, spec } = s.jobTemplate;
      const job = this.admitted({
        apiVersion: "batch/v1",
        kind: "Job",
        metadata: {
          name: `${name}-${Math.floor(due / 60e3)}`,
          namespace: ns,
          labels: Object.assign({}, md.labels),
          annotations: Object.assign({ "batch.kubernetes.io/cronjob-scheduled-timestamp": iso(due) }, md.annotations),
          ownerReferences: [
            { apiVersion: "batch/v1", blockOwnerDeletion: true, controller: true, kind: "CronJob", name, uid },
          ],
        },
        spec: U.clone(spec),
      });
      const { name: made, uid: id, resourceVersion } = job.metadata;
      st.lastScheduleTime = iso(due);
      st.active = (st.active || []).concat({
        apiVersion: "batch/v1",
        kind: "Job",
        name: made,
        namespace: ns,
        resourceVersion,
        uid: id,
      });
      say("Normal", "SuccessfulCreate", `Created job ${made}`);
      this.moves++;
    }

    /* ------------------------------------------------------------ load and HorizontalPodAutoscaler */
    /** The thousandths of a CPU that endless requests of other pods (while true; do wget …) cost each pod. */
    loads() {
      const out = new Map();
      for (const p of this.everyPod()) {
        if (p.system) continue;
        const words = (p.spec.containers || []).map((c) => (c.command || []).concat(c.args || []).join(" ")).join(" ");
        const [, host, port] = /\b(?:while|for|until|hey|ab|wrk|siege)\b.*?https?:\/\/([\w.-]+)(?::(\d+))?/s.exec(
          words,
        ) || [null, ""];
        if (!host || !/\b(wget|curl|hey|ab|wrk|siege)\b/.test(words)) continue;
        if (this.podStatus(p).display !== "Running") continue;
        const svc = this.dnsLookup(host, p.ns);
        const ports = svc && (svc.spec.ports || []).map((x) => x.port);
        if (!svc || !ports.includes(Number(port || 80))) continue;
        const nap = /sleep (\d*\.?\d+)/.exec(words);
        const all = nap && Number(nap[1]) >= 1 ? 20 / Number(nap[1]) : 640;
        const to = this.endpoints(svc);
        for (const { pod } of to) out.set(pod, (out.get(pod) || 0) + all / to.length);
      }
      return out;
    }
    /** What a pod uses now: {cpu (thousandths), mem (MiB)}, or null while nobody has measured it. */
    usageOf(pod, loads = this.loads()) {
      const st = this.podStatus(pod);
      if (st.phase !== "Running" || this.world.now() - this.startOf(pod) < 20e3) return null;
      const image = ((pod.spec.containers || [])[0] || {}).image || "";
      const h = (what, n) => U.hash(pod.name + what) % n;
      const [cpu, mem] = /postgres|mysql|maria|mongo/.test(image)
        ? [4, 46]
        : /redis|valkey|memcached/.test(image)
          ? [3, 9]
          : /java|tomcat|jenkins|elastic|keycloak/.test(image)
            ? [6, 260]
            : /busybox|alpine|pause/.test(image)
              ? [0, 1]
              : [1, 8];
      const most = this.need(pod.spec, "limits");
      const all = cpu + h("cpu", 4) + Math.round(loads.get(pod) || 0);
      return {
        cpu: Math.min(all, most.cpu || Infinity),
        mem: Math.min(mem + h("mem", 6), most.memory ? most.memory * 0.9 : Infinity),
      };
    }
    keepHorizontalPodAutoscaler(o) {
      const now = this.world.now();
      const { namespace: ns } = o.metadata;
      const s = o.spec;
      const from = "horizontal-pod-autoscaler";
      const st = (o.status = o.status || { currentMetrics: null, desiredReplicas: 0 });
      const mine = this.memoOf(o, { at: -Infinity, high: [] });
      const EVERY = 15e3;
      if (now < mine.at + EVERY) {
        this.wake(mine.at + EVERY);
        return;
      }
      mine.at = now;
      const was = stable(st);
      const say = (type, status, reason, message) => {
        const old = (st.conditions || []).find((c) => c.type === type);
        const same = old && old.status === status;
        const c = {
          lastTransitionTime: same ? old.lastTransitionTime : iso(now),
          message,
          reason,
          status,
          type,
        };
        st.conditions = old ? st.conditions.map((x) => (x === old ? c : x)) : (st.conditions || []).concat(c);
      };
      const warn = (reason, text) => this.note(o, "Warning", reason, text, from);
      const ref = s.scaleTargetRef || {};
      const target = /^(Deployment|StatefulSet|ReplicaSet)$/.test(ref.kind) && this.get(ref.kind, ns, ref.name);
      if (!target) {
        const { full = `${String(ref.kind).toLowerCase()}s` } =
          Object.values(PLURALS).find((k) => k.kind === ref.kind) || {};
        const text = `${full} "${ref.name}" not found`;
        say(
          "AbleToScale",
          "False",
          "FailedGetScale",
          `the HPA controller was unable to get the target's current scale: ${text}`,
        );
        return warn("FailedGetScale", text);
      }
      const current = target.spec.replicas ?? 1;
      st.currentReplicas = this.podsOf(target).length;
      st.observedGeneration = o.metadata.generation;
      if (!current) {
        say(
          "AbleToScale",
          "True",
          "SucceededGetScale",
          "the HPA controller was able to get the target's current scale",
        );
        return say(
          "ScalingActive",
          "False",
          "ScalingDisabled",
          "scaling is disabled since the replica count of the target is zero",
        );
      }
      const same = ({ kind, name }) => kind === ref.kind && name === ref.name;
      const rivals = this.list("HorizontalPodAutoscaler", ns).filter((h) => same(h.spec.scaleTargetRef || {}));
      if (rivals.length > 1) {
        const which = rivals.map((h) => `${ns}/${h.metadata.name}`).join(" ");
        const text = `pods by selector ${IG.kubePrint.selector(target.spec.selector)} are controlled by more than one HPA (e.g. [${which}])`;
        say(
          "AbleToScale",
          "True",
          "SucceededGetScale",
          "the HPA controller was able to get the target's current scale",
        );
        say("ScalingActive", "False", "AmbiguousSelector", text);
        return warn("AmbiguousSelector", text);
      }
      const loads = this.loads();
      const pods = this.podsOf(target).filter((p) => !OVER.test(this.phaseOf(p)));
      const used = pods.map((p) => ({ p, u: this.usageOf(p, loads) })).filter((x) => x.u);
      let best = null,
        failed = null;
      st.currentMetrics = [];
      for (const m of s.metrics || []) {
        const { name, target: goal = {} } = m.resource || {};
        if (m.type !== "Resource" || !/^(cpu|memory)$/.test(name || "")) {
          const [what] = Object.values(m)
            .filter(U.isObj)
            .map((x) => (x.metric || {}).name);
          failed = failed || {
            reason: "FailedGet" + m.type + "Metric",
            text: `unable to get metric ${what}: unable to fetch metrics from ${m.type === "External" ? "external" : "custom"} metrics API: no known available metric versions found`,
          };
          st.currentMetrics.push({ type: "" });
          continue;
        }
        const ask = (p) => this.need(p.spec)[name];
        const lacks = goal.type === "Utilization" && pods.find((p) => !ask(p));
        const problem = !used.length
          ? `unable to get metrics for resource ${name}: no metrics returned from resource metrics API`
          : lacks
            ? `missing request for ${name} in container ${lacks.spec.containers[0].name} of Pod ${lacks.name}`
            : "";
        if (problem) {
          failed = failed || {
            reason: "FailedGetResourceMetric",
            text: `failed to get ${name} utilization: ${problem}`,
            name,
          };
          st.currentMetrics.push({ type: "" });
          continue;
        }
        const of = (u) => (name === "cpu" ? u.cpu : u.mem);
        const sum = used.reduce((n, x) => n + of(x.u), 0);
        const average = sum / used.length;
        const asked = used.reduce((n, x) => n + (ask(x.p) || 0), 0) / used.length;
        const share100 = Math.round((average / asked) * 100);
        const ratio =
          goal.type === "Utilization"
            ? share100 / goal.averageUtilization
            : average / IG.policy.amount(goal.averageValue, name);
        // pods without numbers count as idle, so that not too many are added
        const calm = ratio > 1 ? (ratio * used.length) / pods.length : ratio;
        const n = Math.abs(ratio - 1) <= 0.1 || (ratio > 1 && calm <= 1.1) ? current : Math.ceil(ratio * used.length);
        const now1 = { averageValue: IG.policy.amountText(Math.round(average), name) };
        if (goal.type === "Utilization") Object.assign(now1, { averageUtilization: share100 });
        st.currentMetrics.push({ resource: { current: now1, name }, type: "Resource" });
        if (!best || n > best.n) best = { n, name, goal };
      }
      say("AbleToScale", "True", "SucceededGetScale", "the HPA controller was able to get the target's current scale");
      if (!best) {
        const { reason, text } = failed;
        say("ScalingActive", "False", reason, `the HPA was unable to compute the replica count: ${text}`);
        warn(reason, text);
        warn(
          "FailedComputeMetricsReplicas",
          `invalid metrics (1 invalid out of 1), first error is: failed to get ${failed.name ? failed.name + " resource" : ""} metric value: ${text}`.replace(
            "get  ",
            "get ",
          ),
        );
        this.wake(now + EVERY);
        return;
      }
      const what = `${best.name} resource${best.goal.type === "Utilization" ? " utilization (percentage of request)" : ""}`;
      say(
        "ScalingActive",
        "True",
        "ValidMetricFound",
        `the HPA was able to successfully calculate a replica count from ${what}`,
      );
      const low = s.minReplicas ?? 1;
      mine.high = mine.high.filter((x) => now - x.at < 300e3).concat({ at: now, n: best.n });
      const recent = Math.max(...mine.high.map((x) => x.n));
      let n = best.n;
      say("AbleToScale", "True", "ReadyForNewScale", "recommended size matches current size");
      if (n < current && recent > n) {
        n = Math.min(recent, current);
        say(
          "AbleToScale",
          "True",
          "ScaleDownStabilized",
          "recent recommendations were higher than current one, applying the highest recent recommendation",
        );
      }
      const step = Math.min(n, Math.max(current + 4, current * 2));
      const end = Math.max(low, Math.min(s.maxReplicas, step));
      if (n > s.maxReplicas)
        say(
          "ScalingLimited",
          "True",
          "TooManyReplicas",
          "the desired replica count is more than the maximum replica count",
        );
      else if (n < low)
        say(
          "ScalingLimited",
          "True",
          "TooFewReplicas",
          "the desired replica count is less than the minimum replica count",
        );
      else if (step < n)
        say(
          "ScalingLimited",
          "True",
          "ScaleUpLimit",
          "the desired replica count is increasing faster than the maximum scale rate",
        );
      else say("ScalingLimited", "False", "DesiredWithinRange", "the desired count is within the acceptable range");
      st.desiredReplicas = end;
      if (end !== current) {
        target.spec.replicas = end;
        target.metadata.generation = (target.metadata.generation || 1) + 1;
        st.lastScaleTime = iso(now);
        this.moves++;
        const why = end > current ? `${what} above target` : "All metrics below target";
        say(
          "AbleToScale",
          "True",
          "SucceededRescale",
          `the HPA controller was able to update the target scale to ${end}`,
        );
        this.note(o, "Normal", "SuccessfulRescale", `New size: ${end}; reason: ${why}`, from);
      }
      // while something changes it looks again after 15 seconds; else when somebody asks
      if (stable(st) !== was || n !== best.n || recent > best.n || used.length < pods.length) this.wake(now + EVERY);
    }
  };
  IG.workloads = { iso, spans, tolerates, STEADFAST, SYSTEM, OVER, PROVISIONERS };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
