/* What can be seen of a cluster: the state of its pods as the kubelet says it, the events that follow from it, and every
 * object as the API server gives it out, with its status. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const { iso, OVER, STEADFAST } = IG.workloads;
  const { KINDS, LIST, selects } = IG.kinds;
  const { LATE } = IG;
  const WORD = { readinessProbe: "Readiness", livenessProbe: "Liveness", startupProbe: "Startup" };
  const TOKEN_DIR = "/var/run/secrets/kubernetes.io/serviceaccount";
  const AGAIN = 1000; // the kubelet starts a container again at once after its first end
  const HOUR = 3600e3;
  /** groupPriorityMinimum of the groups that the API server itself answers for. */
  const PRIORITY = {
    "core": 18000,
    "apps": 17800,
    "events.k8s.io": 17750,
    "authentication.k8s.io": 17700,
    "authorization.k8s.io": 17600,
    "autoscaling": 17500,
    "batch": 17400,
    "certificates.k8s.io": 17300,
    "networking.k8s.io": 17200,
    "policy": 17100,
    "rbac.authorization.k8s.io": 17000,
    "storage.k8s.io": 16800,
    "apiextensions.k8s.io": 16700,
    "admissionregistration.k8s.io": 16700,
    "apiregistration.k8s.io": 18000,
    "scheduling.k8s.io": 16600,
    "coordination.k8s.io": 16500,
    "node.k8s.io": 16300,
    "discovery.k8s.io": 16200,
    "flowcontrol.apiserver.k8s.io": 16100,
    "resource.k8s.io": 15700,
    "storagemigration.k8s.io": 15600,
  };
  const isSide = (c) => c.restartPolicy === "Always"; // an init container that goes on beside the others
  const waiting = (reason, message) => ({ is: "waiting", reason, message });
  const running = (from) => ({ is: "running", from });
  /** end: {exitCode, reason, from, to, message} */
  const ended = (end) => ({
    is: "terminated",
    code: end.exitCode,
    reason: end.reason,
    message: end.message,
    from: end.from,
    to: end.to,
  });
  /** 10000 → "10s", 160000 → "2m40s", 731 → "731ms", 1246 → "1.246s": as Go writes a duration. */
  function goTime(ms) {
    if (ms < 1000) return `${Math.round(ms)}ms`;
    const s = ms / 1000;
    const text = (n) => `${Math.round(n * 1000) / 1000}s`;
    if (s < 60) return text(s);
    return `${s >= 3600 ? Math.floor(s / 3600) + "h" : ""}${Math.floor(s / 60) % 60}m${text(s % 60)}`;
  }

  /** The phase of a pod, from the states of its containers (as the kubelet finds it). */
  function phaseFrom(pod, inits, mains) {
    const policy = pod.spec.restartPolicy || "Always";
    let pending = 0;
    let failed = 0;
    for (const { state, last } of inits)
      if (state.is === "terminated") failed += state.code ? 1 : 0;
      else if (state.is === "waiting" && last) failed += last.code ? 1 : 0;
      else pending++;
    let on = 0;
    let stopped = 0;
    let good = 0;
    for (const { c, state, last } of mains)
      if (state.is === "running") on++;
      else if (state.is === "terminated" || last) {
        if (isSide(c)) continue;
        stopped++;
        if (state.is === "terminated" && !state.code) good++;
      } else pending++;
    if (failed && policy === "Never") return "Failed";
    if (pending || failed) return "Pending";
    if (on || policy === "Always") return "Running";
    if (stopped === good) return "Succeeded";
    return policy === "Never" ? "Failed" : "Running";
  }
  /** What kubectl get shows of a pod: {reason (STATUS), n (RESTARTS), last (the last end), ready (READY)}. */
  function shownAs(pod, phase, inits, mains) {
    const all = pod.spec.initContainers || [];
    const entry = (c) => inits.concat(mains).find((s) => s.c === c);
    let reason = phase;
    let n = 0;
    let last = 0;
    let ready = 0;
    const count = (s) => {
      n += s.n;
      if (s.last && s.last.to > last) last = s.last.to;
    };
    for (const [i, c] of all.entries()) {
      const s = entry(c);
      if (!s) continue;
      count(s);
      if (s.state.is === "terminated" && !s.state.code) continue;
      if (isSide(c) && s.started) {
        if (s.ready) ready++;
        continue;
      }
      if (s.state.is === "terminated") reason = `Init:${s.state.reason}`;
      else if (s.state.is === "waiting" && s.state.reason !== "PodInitializing") reason = `Init:${s.state.reason}`;
      else reason = `Init:${i}/${all.length}`;
      return { reason, n, last, ready };
    }
    n = 0;
    last = 0;
    for (const s of mains.filter((x) => isSide(x.c))) count(s);
    let on = false;
    for (const s of mains.filter((x) => !isSide(x.c)).reverse()) {
      count(s);
      if (s.state.is !== "running") reason = s.state.reason || reason;
      else if (s.ready) {
        on = true;
        ready++;
      }
    }
    if (reason === "Completed" && on) reason = mains.every((s) => s.ready) ? "Running" : "NotReady";
    return { reason, n, last, ready };
  }

  /** The part of a cluster (sim/k8s.js) that shows itself. */
  IG.Live = class extends /** @type {any} */ (IG.Workloads) {
    /* ------------------------------------------------------------ what a container needs */
    pullAuths(ns, spec) {
      const auths = {};
      for (const ref of spec.imagePullSecrets || []) {
        const s = this.get("Secret", ns, ref.name);
        if (!s || s.type !== "kubernetes.io/dockerconfigjson" || !s.data || !s.data[".dockerconfigjson"]) continue;
        try {
          const cfg = JSON.parse(U.unb64(s.data[".dockerconfigjson"]));
          for (const [host, a] of Object.entries(cfg.auths || {})) {
            let { username, password } = a;
            if ((!username || !password) && a.auth) {
              const dec = U.unb64(a.auth) || "";
              const i = dec.indexOf(":");
              username = dec.slice(0, i);
              password = dec.slice(i + 1);
            }
            auths[host.replace(/^https?:\/\//, "").replace(/\/.*$/, "")] = { username, password };
          }
        } catch (e) {
          /* malformed secret: ignored like kubelet does */
        }
      }
      return auths;
    }
    /** The value of a resourceFieldRef: limits.memory in bytes, requests.cpu in whole CPUs … */
    amountOf(pod, own, ref) {
      const [part, what] = String(ref.resource || "").split(".");
      const c = this.mainsOf(pod).find((x) => x.name === ref.containerName) || own;
      const node = this.nodes.find((n) => n.name === pod.node) || { cpu: 0, mem: 0 };
      const set = ((c.resources || {})[part] || {})[what];
      const all = part === "limits" ? { cpu: `${node.cpu}m`, memory: `${node.mem}Mi` }[what] : "0";
      const value = set ?? all ?? "0";
      const of = (q) => (what === "cpu" ? U.cpu(q) / 1000 : U.mem(q) * 1048576);
      return String(Math.ceil(of(value) / (of(ref.divisor && ref.divisor !== "0" ? ref.divisor : "1") || 1)));
    }
    resolveEnv(c, ns, pod) {
      const env = {};
      for (const ef of c.envFrom || []) {
        const add = (data) => {
          for (const [k, v] of Object.entries(data || {})) env[(ef.prefix || "") + k] = v;
        };
        if (ef.configMapRef) {
          const cm = this.get("ConfigMap", ns, ef.configMapRef.name);
          if (!cm && !ef.configMapRef.optional) return { error: `configmap "${ef.configMapRef.name}" not found` };
          if (cm) add(cm.data);
        }
        if (ef.secretRef) {
          const s = this.get("Secret", ns, ef.secretRef.name);
          if (!s && !ef.secretRef.optional) return { error: `secret "${ef.secretRef.name}" not found` };
          if (s) add(Object.fromEntries(Object.entries(s.data || {}).map(([k, v]) => [k, U.unb64(v)])));
        }
      }
      for (const e of c.env || []) {
        if (!e || !e.name) continue;
        if (e.value !== undefined) {
          // $(NAME) stands for a variable that comes before
          env[e.name] = String(e.value).replace(/\$\(([\w.-]+)\)/g, (m, k) => (k in env ? env[k] : m));
          continue;
        }
        const vf = e.valueFrom || {};
        const ref = vf.configMapKeyRef || vf.secretKeyRef;
        if (ref) {
          const [kind, word] = vf.configMapKeyRef ? ["ConfigMap", "configmap"] : ["Secret", "secret"];
          const o = this.get(kind, ns, ref.name);
          const has = o && o.data && ref.key in o.data;
          if (!has && ref.optional) continue;
          if (!o) return { error: `${word} "${ref.name}" not found` };
          if (!has) return { error: `couldn't find key ${ref.key} in ${kind} ${ns}/${ref.name}` };
          env[e.name] = vf.configMapKeyRef ? o.data[ref.key] : U.unb64(o.data[ref.key]);
        } else if (vf.fieldRef) env[e.name] = this.fieldOf(pod, vf.fieldRef);
        else if (vf.resourceFieldRef) env[e.name] = this.amountOf(pod, c, vf.resourceFieldRef);
        else env[e.name] = "";
      }
      return { env };
    }

    /* ------------------------------------------------------------ what becomes of the containers */
    /** Final ("settled") verdict for a pod's containers, independent of time. */
    containerVerdict(pod) {
      const out = { containers: [], inits: [], ready: false, failing: null };
      const inits = this.initsOf(pod);
      const mains = this.mainsOf(pod);
      const wait = (list, reason, message) =>
        list.map((c) => ({ name: c.name, image: c.image, state: "wait", reason, message }));
      const auths = this.pullAuths(pod.ns, pod.spec);
      const [lost] = pod.good ? [] : this.volumeProblems(pod);
      if (lost) {
        pod.held = this.world.now();
        out.inits = wait(inits, "PodInitializing", lost);
        out.containers = wait(mains, inits.length ? "PodInitializing" : "ContainerCreating", lost);
        out.failing = out.containers[0];
        return out;
      }
      for (const c of inits) {
        const v = this.verdictOf(pod, c, auths, true);
        out.inits.push(v);
        if (v.state === "done") continue;
        out.inits.push(...wait(inits.slice(out.inits.length), "PodInitializing", ""));
        out.containers = wait(mains, "PodInitializing", "");
        out.failing = v;
        out.init = true;
        return out;
      }
      out.containers = mains.map((c) => this.verdictOf(pod, c, auths, false));
      out.ready = out.containers.length > 0 && out.containers.every((c) => c.state === "running" && c.ready);
      out.failing = out.containers.find((c) => c.state !== "running") || null;
      return out;
    }
    verdictOf(pod, c, auths, init) {
      const now = this.world.now();
      const v = { name: c.name, image: c.image };
      if (pod.system) return Object.assign(v, { state: "running", ready: true, meta: {}, rt: { ok: true, logs: [] } });
      const kept = (pod.good || {})[c.name]; // what a container that runs has got stays as it was
      const pull = this.world.pullImage(c.image, auths);
      const env = this.resolveEnv(c, pod.ns, pod);
      const waits = (state, reason, message) => {
        if (init !== LATE) pod.held = now;
        return Object.assign(v, { state, reason, message });
      };
      if (!pull.ok && !kept) return waits("pull", "ImagePullBackOff", pull.error);
      v.meta = pull.ok ? pull.meta : kept.meta;
      if (env.error && !kept) return waits("config", "CreateContainerConfigError", env.error);
      v.env = env.error ? kept.env : env.env;
      // it has waited for something that is there now
      if (init !== LATE) {
        if (pod.held !== undefined && pod.held >= this.beginsAt(pod)) pod.freed = now;
        delete pod.held;
      }
      // a program of the spec or of an image that was built here runs (pods.js); those of the lab are only judged
      const rt =
        this.programRuns(pod, c, v, init) ||
        IG.runtime.evaluate(v.meta, {
          env: v.env,
          at: Number.isFinite(pod.createdAt) ? pod.createdAt : 0,
          openshift: this.openshift,
          anyuid: this.freeUser(pod),
          resolveHost: (h) => !!this.dnsLookup(h, pod.ns),
        });
      v.rt = rt;
      if (!rt.ok)
        return Object.assign(
          v,
          rt.completed
            ? { state: "done", reason: "Completed", message: "" }
            : {
                state: "crash",
                reason: "CrashLoopBackOff",
                message: rt.message || `back-off restarting failed container ${c.name}`,
                first: rt.reason,
                exitCode: rt.exitCode,
              },
        );
      v.state = "running";
      if (now >= this.beginsAt(pod)) pod.good = Object.assign({}, pod.good, { [c.name]: { meta: v.meta, env: v.env } });
      const why = init ? null : this.ask(pod, c, v, "readinessProbe");
      v.ready = !why;
      if (why) v.message = why;
      if (!init) v.sick = this.sickness(pod, c, v);
      return v;
    }
    /** A container whose liveness or startup probe fails: {why, run: how long it runs until the kubelet stops it, kind,
     * code}, or null. */
    sickness(pod, c, v) {
      const { box } = v.rt;
      if (box) return box.sick ? Object.assign({ run: box.kill.at - box.at, code: box.kill.code }, box.sick) : null;
      for (const kind of ["startupProbe", "livenessProbe"]) {
        const why = c[kind] && this.ask(pod, c, v, kind);
        if (!why) continue;
        const { initialDelaySeconds: delay = 0, periodSeconds: every = 10, failureThreshold: times = 3 } = c[kind];
        return { why, kind, run: (delay + every * (times - 1)) * 1000 + 200, code: 0 };
      }
      return null;
    }
    probePort(c, port) {
      if (typeof port === "string" && !/^\d+$/.test(port)) {
        const p = (c.ports || []).find((x) => x.name === port);
        return p ? p.containerPort : NaN;
      }
      return Number(port);
    }
    /** What a probe says about a container that runs, or null when it is content. Asked once for every moment of the
     * lab's clock. */
    ask(pod, c, v, kind, box = v.rt && v.rt.box) {
      if (!c[kind]) return null;
      const now = this.world.now();
      if (box) {
        if (box.told[kind] && box.told[kind].at === now) return box.told[kind].text;
        // a program that asks the pod itself (curl localhost) comes back here: it gets the last answer
        box.told[kind] = { at: now, text: box.told[kind] ? box.told[kind].text : null };
      }
      const why = this.answerTo(pod, c, v, c[kind], box);
      const text = why && `${WORD[kind]} probe failed: ${why}`;
      if (box) box.told[kind] = { at: now, text };
      return text;
    }
    answerTo(pod, c, v, pr, box) {
      if (pr.exec) {
        const { h } = box || this.boxOf(pod, c, v);
        const words = (pr.exec.command || []).map(String);
        const job = IG.processOf(this.world, h, words, { user: this.userOf(pod, c, v.meta) });
        const most = pr.timeoutSeconds || 1;
        if (job.ms > most * 1000) return `command timed out: "${words.join(" ")}" timed out after ${most}s`;
        return job.code ? job.log.map((l) => l.text).join("") : null;
      }
      const how = pr.httpGet || pr.tcpSocket || pr.grpc;
      if (!how) return null;
      const port = this.probePort(c, how.port);
      const ip = pod.ip || "10.244.0.0";
      const path = (pr.httpGet && pr.httpGet.path) || "/";
      const scheme = pr.httpGet && pr.httpGet.scheme === "HTTPS" ? "https" : "http";
      const url = `${scheme}://${ip}:${port}${path}`;
      let res = null;
      let open = !!v.rt && v.rt.port === port;
      if (box) {
        const sock = (box.h.net || box.h).sockets().find((s) => s.port === port);
        open = !!sock;
        const lines = box.log.length; // its own lines in the log would hide the others
        const headers = Object.fromEntries((how.httpHeaders || []).map((x) => [x.name, x.value]));
        if (sock && sock.serve && pr.httpGet)
          res = sock.serve(
            { method: "GET", scheme, host: ip, port, path, headers, agent: `kube-probe/${this.minor}` },
            "10.244.0.1",
          );
        box.log.length = lines;
      } else if (open && pr.httpGet) res = IG.runtime.respond(v.meta, path);
      if (!open && pr.grpc)
        return `timeout: failed to connect service "${ip}:${port}" within ${pr.timeoutSeconds || 1}s: context deadline exceeded`;
      if (!open) return `${pr.httpGet ? `Get "${url}": ` : ""}dial tcp ${ip}:${port}: connect: connection refused`;
      if (!pr.httpGet || (res && res.status < 400)) return null;
      return res && res.status ? `HTTP probe failed with statuscode: ${res.status}` : `Get "${url}": EOF`;
    }

    /* ------------------------------------------------------------ the state of a pod */
    /** What the kubelet says about the containers now, or (settled) how it will be in the end: {inits, mains, lates,
     * verdict};
     * each: {c, v, ready, started, n (restarts), state, last, why}. state, last: {is: "waiting" | "running" |
     * "terminated", reason, message, code, from, to}. */
    lookAt(pod, settled) {
      const now = this.world.now();
      const begin = this.beginsAt(pod);
      const inits = this.initsOf(pod);
      const mains = this.mainsOf(pod);
      const lates = this.latesOf(pod);
      /** @type {(c: any) => any} */
      const blank = (c) => ({
        c,
        v: null,
        ready: false,
        started: false,
        n: 0,
        last: null,
        state: waiting(inits.length && !lates.includes(c) ? "PodInitializing" : "ContainerCreating"),
        why: "",
      });
      if (pod.system)
        return {
          inits: [],
          mains: mains.map((c) => Object.assign(blank(c), { ready: true, started: true, state: running(begin) })),
          lates: lates.map(blank),
          verdict: null,
        };
      if (!settled && now < begin)
        return { inits: inits.map(blank), mains: mains.map(blank), lates: lates.map(blank), verdict: null };
      const verdict = this.containerVerdict(pod);
      const of = (c, v, init) => {
        const age = settled ? HOUR : now - ((init === LATE && pod.added[c.name]) || begin);
        const never = init === LATE || pod.spec.restartPolicy === "Never";
        const s = Object.assign(blank(c), { v, why: v.message || "" });
        const { box } = v.rt || {};
        const again = (code) => !never && (code !== 0 || (!init && pod.spec.restartPolicy !== "OnFailure"));
        const backoff = (n) =>
          waiting(
            "CrashLoopBackOff",
            `back-off ${goTime(IG.crashLoop.wait(n))} restarting failed container=${c.name} pod=${pod.name}_${pod.ns}(${pod.uid})`,
          );
        /** It has ended for good, or it waits for its next turn. */
        const over = (end, n) => {
          if (!again(end.exitCode))
            return Object.assign(s, { n, state: ended(end), ready: init === true && !end.exitCode });
          s.n = n;
          if (!n && !settled && now < end.to + AGAIN) return Object.assign(s, { state: ended(end) });
          return Object.assign(s, { state: backoff(n), last: ended(end) });
        };
        const goesOn = (from) => {
          const { readinessProbe: r } = c;
          const wait = ((r && r.initialDelaySeconds) || 0) * 1000;
          s.state = running(from);
          s.started = !c.startupProbe || (box ? !!box.up : !v.sick);
          const fine = v.state === "running" ? v.ready : !r;
          s.ready = !init && fine && s.started && (settled ? !v.sick : now >= from + wait);
          return s;
        };
        if (v.state === "wait") return Object.assign(s, { state: waiting(v.reason) });
        if (v.state === "config") return Object.assign(s, { state: waiting(v.reason, v.message) });
        if (v.state === "pull")
          return Object.assign(s, {
            state:
              age < 4500
                ? waiting("ErrImagePull", v.message)
                : waiting("ImagePullBackOff", `Back-off pulling image "${c.image}": ErrImagePull: ${v.message}`),
          });
        if (box && box.no) {
          const loop = IG.crashLoop(settled ? HOUR : Math.max(0, now - box.at), 0);
          const end = { exitCode: 128, reason: "StartError", message: v.message, from: null, to: box.at + loop.to };
          if (never) return Object.assign(s, { state: ended(end) });
          const soon = !settled && now - end.to < 10e3;
          Object.assign(s, { n: loop.n, last: ended(end) });
          s.state = soon || !loop.n ? waiting("RunContainerError", v.message) : backoff(loop.n);
          return s;
        }
        if (box && box.job) {
          s.n = box.n;
          s.last = box.last && ended(box.last);
          if (!settled && now < box.at) return Object.assign(s, { state: blank(c).state }); // its turn comes
          const to = this.endOfBox(box);
          if (v.state === "running" || (!settled && now < to)) return goesOn(box.at);
          return over(box.end, box.n);
        }
        if (v.state === "crash" || v.state === "done") {
          const loop = IG.crashLoop(age, 500);
          const word = v.state === "done" ? "Completed" : v.first || "Error";
          const end = (x) => ({ exitCode: v.exitCode || 0, reason: word, from: begin + x.from, to: begin + x.to });
          if (!again(v.exitCode || 0)) return over(end({ from: 0, to: 500 }), 0);
          if (settled || !loop.on) return over(end(loop), loop.n);
          return Object.assign(goesOn(begin + loop.from), { n: loop.n, last: loop.before && ended(end(loop.before)) });
        }
        if (v.sick && !settled) {
          const loop = IG.crashLoop(age, v.sick.run);
          const end = (x) => ({ exitCode: v.sick.code, reason: "Completed", from: begin + x.from, to: begin + x.to });
          if (!loop.on) return over(end(loop), loop.n);
          return Object.assign(goesOn(begin + loop.from), { n: loop.n, last: loop.before && ended(end(loop.before)) });
        }
        return goesOn(begin);
      };
      const out = {
        inits: inits.map((c, i) => of(c, verdict.inits[i], true)),
        mains: mains.map((c, i) => of(c, verdict.containers[i], false)),
        lates: lates.map((c) => of(c, this.lateVerdict(pod, c), LATE)),
        verdict,
      };
      // a Job is over when its own containers are: the ones beside them are stopped then
      const own = out.mains.filter((s) => !isSide(s.c));
      if (own.length < out.mains.length && own.every((s) => s.state.is === "terminated"))
        for (const s of out.mains)
          if (isSide(s.c) && s.state.is === "running") {
            const { box } = s.v.rt || {};
            const code = box ? (this.termOf(box) ?? 137) : 0;
            const to = Math.min(now, Math.max(...own.map((x) => x.state.to)) + (code === 137 ? 30e3 : 500));
            const end = { exitCode: code, reason: code ? "Error" : "Completed", from: s.state.from, to };
            Object.assign(s, { state: ended(end), ready: false, started: false });
          }
      return out;
    }
    /** {phase, display (the STATUS of kubectl get), reason (the cause of it), message, readyN, total, ready, restarts, end
     * (the last end of a container), look (lookAt), verdict}. settled: how it will be in the end. */
    podStatus(pod, settled = false) {
      const total = this.mainsOf(pod).length;
      const out = { total, readyN: 0, ready: false, restarts: 0, verdict: null, look: null, end: null, message: "" };
      if (!pod.node)
        return Object.assign(out, {
          phase: "Pending",
          display: pod.gone ? "Terminating" : "Pending",
          reason: "Unschedulable",
          message: pod.schedMsg || "",
        });
      const look = this.lookAt(pod, settled);
      const phase = phaseFrom(pod, look.inits, look.mains);
      const shown = shownAs(pod, phase, look.inits, look.mains);
      const over = OVER.test(phase);
      const bad =
        look.inits.find((s) => s.state.is !== "terminated" || s.state.code) ||
        look.mains.find((s) => s.state.is !== "running" || (s.v && s.v.state !== "running"));
      const reasonOf = ({ v, state }) => {
        if (!v) return look.verdict ? "Running" : "ContainerCreating";
        if (v.state === "running") return "PodInitializing"; // an init container that goes on
        if (v.state === "crash" || v.state === "done")
          return over ? state.reason : v.first === "RunContainerError" && !v.rt.box.n ? v.first : "CrashLoopBackOff";
        return v.reason;
      };
      const unready = look.mains.find((s) => !s.ready);
      return Object.assign(out, {
        phase,
        display: pod.gone && !over ? "Terminating" : shown.reason,
        reason: bad ? reasonOf(bad) : "Running",
        message: (bad || unready || { why: "" }).why || ((unready && unready.v && unready.v.sick) || { why: "" }).why,
        readyN: shown.ready,
        ready: phase === "Running" && shown.ready === total,
        restarts: shown.n,
        end: shown.last ? { to: shown.last } : null,
        verdict: look.verdict,
        look,
      });
    }
    /** How the pictures show a pod: "ok", "warn" (on its way), "bad", or "off" for one that has done its work. */
    lampOf(pod) {
      const { phase, ready, display } = this.podStatus(pod);
      if (phase === "Succeeded") return "off";
      if (ready) return "ok";
      return /^(Pending|ContainerCreating|PodInitializing|Running|Terminating|Init:\d+\/\d+)$/.test(display)
        ? "warn"
        : "bad";
    }
    /** When a pod that is ready became so. */
    readySince(pod) {
      const { look } = this.podStatus(pod);
      if (!look) return pod.createdAt;
      const wait = ({ c }) => ((c.readinessProbe || {}).initialDelaySeconds || 0) * 1000;
      return Math.max(...look.mains.map((s) => (s.state.from || pod.createdAt) + wait(s)));
    }
    /** What a container has printed until now, as whole lines: {lines: [{at, text}]} or {error}. */
    podLogs(pod, container, previous) {
      const [first] = pod.spec.containers;
      const name = container || first.name;
      if (!pod.node) return { lines: [] };
      if (pod.system) return { lines: pod.logs || [] };
      const { look } = this.podStatus(pod);
      const s = look.inits.concat(look.mains, look.lates).find((x) => x.c.name === name);
      const refused = (text) => ({ error: `Error from server (BadRequest): ${text}` });
      const none = `previous terminated container "${name}" in pod "${pod.name}" not found`;
      const { v } = s;
      if (!v || /^(pull|config|wait)$/.test(v.state)) {
        const why = v && v.state === "pull" ? "trying and failing to pull image" : s.state.reason;
        return refused(`container "${name}" in pod "${pod.name}" is waiting to start: ${why}`);
      }
      const { box } = v.rt;
      if (box) {
        if (previous && !box.before) return refused(none);
        return { lines: IG.inside.linesOf(previous ? box.before : box.log, this.world.now()) };
      }
      if (previous && !s.last) return refused(none);
      const at = this.beginsAt(pod);
      return {
        lines: (v.rt.logs || [])
          .map((l) => ({ at, text: l + "\n" }))
          .concat(previous ? [] : pod.access.map((l) => ({ at: l.at, text: l.text + "\n" }))),
      };
    }

    /* ------------------------------------------------------------ events */
    /** What has happened to a pod, as far as it follows from its state: [{kind, ns, name, type, reason, message, from, sub
     * (the container), first, at, count}] like the ones that note() keeps. */
    podEvents(pod) {
      const out = [];
      if (!pod.node || pod.system) return out;
      const now = this.world.now();
      const say = (type, reason, message, first, more = {}) =>
        first <= now &&
        out.push(
          Object.assign(
            { kind: "Pod", ns: pod.ns, name: pod.name, type, reason, message, from: "kubelet", sub: "", first },
            { at: first, count: 1 },
            more,
          ),
        );
      const start = this.startOf(pod);
      if (!pod.spec.nodeName)
        say("Normal", "Scheduled", `Successfully assigned ${pod.ns}/${pod.name} to ${pod.node}`, start, {
          from: "default-scheduler",
        });
      const { look } = this.podStatus(pod);
      const lost = look.mains[0].v && look.mains[0].v.state === "wait" && look.mains[0].why;
      const last = pod.held === undefined ? now : Math.min(now, pod.held);
      if (lost) {
        // it tries again after half a second, one, two … and at most two minutes
        let n = 1;
        let at = start + 200;
        for (let wait = 500; at + wait <= last; wait = Math.min(wait * 2, 122e3), n++) at += wait;
        for (const why of new Set([lost, ...this.volumeProblems(pod)]))
          say("Warning", "FailedMount", why, start + 200, { at, count: n });
        return out;
      }
      const node = this.nodes.find((n) => n.name === pod.node) || {};
      for (const s of look.inits.concat(look.mains, look.lates)) {
        const { c, v } = s;
        if (!v || (s.state.is === "waiting" && /^(PodInitializing|ContainerCreating)$/.test(s.state.reason))) continue;
        const late = look.lates.includes(s);
        const sub = `spec.${late ? "ephemeralContainers" : look.inits.includes(s) || isSide(c) ? "initContainers" : "containers"}{${c.name}}`;
        const { box } = v.rt || {};
        const usual = (late ? pod.added[c.name] : this.beginsAt(pod)) - 1000;
        const begin = Math.max(start + 400, box ? box.at - 1000 : usual);
        const first0 = Math.max(start + 400, box && box.first ? box.first - 1000 : usual);
        const pulled = ((node.images || {})[c.image] || {}).pod === pod.uid;
        const always = c.imagePullPolicy === "Always";
        const size = IG.images.packed(c.image, v.meta);
        const got = (nth) => {
          const took = goTime(280 + (U.hash(c.image + pod.uid + (nth || "")) % 900));
          return `Successfully pulled image "${c.image}" in ${took} (${took} including waiting). Image size: ${size} bytes.`;
        };
        /** So often in the time from first until now: every so many ms. */
        const often = (first, every) => {
          const count = 1 + Math.max(0, Math.floor((now - first) / every));
          return { at: first + (count - 1) * every, count };
        };
        if (v.state === "pull") {
          let n = 1;
          let at = begin;
          for (let wait = 14e3; at + wait <= last; wait = Math.min(wait * 2, 300e3), n++) at += wait;
          const more = { sub, count: n };
          say("Normal", "Pulling", `Pulling image "${c.image}"`, begin, Object.assign({ at }, more));
          say(
            "Warning",
            "Failed",
            `Failed to pull image "${c.image}": ${v.message}`,
            begin + 900,
            Object.assign({ at: at + 900 }, more),
          );
          say("Warning", "Failed", "Error: ErrImagePull", begin + 900, Object.assign({ at: at + 900 }, more));
          const idle = Object.assign({ sub }, often(begin + 1500, 13e3));
          say("Normal", "BackOff", `Back-off pulling image "${c.image}"`, begin + 1500, idle);
          say("Warning", "Failed", "Error: ImagePullBackOff", begin + 1500, idle);
          continue;
        }
        const runs = s.n + 1;
        const newest = s.state.from || (s.last && s.last.from) || (s.last && s.last.to) || begin + 1000;
        const times = { sub, at: Math.max(first0, newest - 100), count: runs };
        if (pulled || always) {
          say("Normal", "Pulling", `Pulling image "${c.image}"`, first0 - 300, {
            sub,
            at: always ? times.at - 300 : first0 - 300,
            count: always ? runs : 1,
          });
          say("Normal", "Pulled", got(0), first0 + 400, { sub, at: first0 + 400 });
          // every pull takes another time, so each one is an event of its own
          let { at } = times;
          const ran = s.last && s.last.from ? s.last.to - s.last.from : 500;
          for (let nth = always ? s.n : 0; nth > 0 && nth > s.n - 12; nth--) {
            say("Normal", "Pulled", got(nth), at, { sub, at });
            at = Math.max(first0 + 400, at - IG.crashLoop.wait(nth - 1) - ran);
          }
        }
        if (!always && (!pulled || runs > 1))
          say(
            "Normal",
            "Pulled",
            `Container image "${c.image}" already present on machine and can be accessed by the pod`,
            first0 + 400,
            { sub, at: times.at, count: pulled ? runs - 1 : runs },
          );
        if (v.state === "config") {
          const turns = Object.assign({ sub }, often(first0 + 500, 12e3));
          say("Warning", "Failed", `Error: ${v.message}`, first0 + 500, turns);
          continue;
        }
        say("Normal", "Created", "Container created", first0 + 600, times);
        if (box && box.no) say("Warning", "Failed", `Error: ${v.message}`, first0 + 700, times);
        else say("Normal", "Started", "Container started", first0 + 700, times);
        const { sick } = v;
        if (sick) {
          const { periodSeconds: every = 10, failureThreshold: most = 3 } = c[sick.kind];
          const from = first0 + 1000 + (c[sick.kind].initialDelaySeconds || 0) * 1000;
          const fails = Math.floor((now - (s.state.from || now)) / (every * 1000));
          const count = s.n * most + Math.max(0, Math.min(most, fails));
          if (count) say("Warning", "Unhealthy", sick.why, from, { sub, at: Math.max(from, now - 1000), count });
          const word = sick.kind === "startupProbe" ? "startup" : "liveness";
          if (s.n)
            say(
              "Normal",
              "Killing",
              `Container ${c.name} failed ${word} probe, will be restarted`,
              from + every * (most - 1) * 1000,
              { sub, at: Math.max(from, times.at - 1000), count: s.n },
            );
        }
        if (s.state.is === "running" && v.state === "running" && !v.ready && v.message) {
          const from = s.state.from + ((c.readinessProbe || {}).initialDelaySeconds || 0) * 1000;
          const every = ((c.readinessProbe || {}).periodSeconds || 10) * 1000;
          say("Warning", "Unhealthy", v.message, from, Object.assign({ sub }, often(from, every)));
        }
        // the kubelet says it again every twelve seconds or so while it waits
        if (s.state.reason === "CrashLoopBackOff" || (s.n && s.last && s.state.is === "waiting"))
          say(
            "Warning",
            "BackOff",
            `Back-off restarting failed container ${c.name} in pod ${pod.name}_${pod.ns}(${pod.uid})`,
            first0 + 2500,
            Object.assign({ sub }, often(first0 + 2500, 12e3)),
          );
      }
      return out;
    }
    nodeEvents(n) {
      const s = this.nodeState(n);
      const at = this.world.now() - 20e3;
      const of = (type, reason, message, from = "kubelet") => ({
        kind: "Node",
        ns: "default",
        name: n.name,
        type,
        reason,
        message,
        from,
        sub: "",
        first: at,
        at,
        count: 1,
      });
      return [
        ...(s.diskPressure
          ? [
              of("Warning", "EvictionThresholdMet", "Attempting to reclaim ephemeral-storage"),
              of("Normal", "NodeHasDiskPressure", `Node ${n.name} status is now: NodeHasDiskPressure`),
            ]
          : []),
        ...(s.ready ? [] : [of("Normal", "NodeNotReady", `Node ${n.name} status is now: NodeNotReady`)]),
      ];
    }
    /** All events of a namespace (or, with null, of the cluster) of the last hour, the oldest first. */
    eventsOf(ns) {
      const since = this.world.now() - HOUR;
      return this.events
        .concat(this.everyPod().flatMap((p) => (!ns || p.ns === ns ? this.podEvents(p) : [])))
        .concat(!ns || ns === "default" ? this.nodes.flatMap((n) => this.nodeEvents(n)) : [])
        .filter((e) => (!ns || e.ns === ns) && e.at >= Math.max(since, this.hushed[e.ns] || 0))
        .map((e) => (e.first < since ? Object.assign({}, e, { first: since, born: e.first }) : e))
        .sort((a, b) => a.at - b.at);
    }
    eventObject(e) {
      const { api = "v1" } = KINDS[e.kind] || {};
      const o = this.get(e.kind, e.ns, e.name);
      const uid = o ? o.metadata.uid : this.uidOf(e.kind, e.ns, e.name);
      const { resourceVersion } = (o && o.metadata) || { resourceVersion: "1000" };
      const at = iso(e.first);
      const exact = (t) =>
        new Date(t).toISOString().replace("Z", String(U.hash(e.name + t) % 1000).padStart(3, "0") + "Z");
      const planner = e.from === "default-scheduler"; // the only one here that writes events in the newer form
      const [host] = this.nodes.filter((n) => n.role === "control-plane").concat({ name: "master-0" });
      // the name ends with the time in nanoseconds, so that the events of an object stand in their order
      const born = BigInt(Math.floor(e.born || e.first)) * 1000000n + BigInt(U.hash(e.reason + e.message) % 1000000);
      const times = planner
        ? Object.assign(
            { action: e.reason === "Scheduled" ? "Binding" : "Scheduling" },
            { eventTime: exact(e.first), firstTimestamp: null, lastTimestamp: null },
            e.count > 1 ? { series: { count: e.count, lastObservedTime: exact(e.at) } } : {},
          )
        : { count: e.count, eventTime: null, firstTimestamp: at, lastTimestamp: iso(e.at) };
      return {
        apiVersion: "v1",
        kind: "Event",
        ...times,
        involvedObject: Object.assign(
          { apiVersion: api, kind: e.kind, name: e.name },
          e.sub ? { fieldPath: e.sub } : {},
          e.kind === "Node" ? {} : { namespace: e.ns, resourceVersion },
          { uid },
        ),
        message: e.message,
        metadata: {
          creationTimestamp: at,
          name: `${e.name}.${born.toString(16)}`,
          namespace: e.ns,
          resourceVersion: String(1000 + (U.hash(e.name + e.reason) % 90000)),
          uid: this.uidOf("Event", e.ns, e.name + e.reason + e.message),
        },
        reason: e.reason,
        reportingComponent: e.from,
        reportingInstance: e.from === "kubelet" ? this.nodeOf(e) : planner ? `${e.from}-${host.name}` : "",
        source: planner
          ? {}
          : Object.assign({ component: e.from }, e.from === "kubelet" ? { host: this.nodeOf(e) } : {}),
        type: e.type,
      };
    }
    /** The node whose kubelet speaks in an event. */
    nodeOf(e) {
      if (e.kind === "Node") return e.name;
      const pod = this.podNamed(e.ns, e.name) || this.leaving.find((p) => p.ns === e.ns && p.name === e.name);
      return (pod && pod.node) || this.nodes[this.nodes.length - 1].name;
    }

    /* ------------------------------------------------------------ objects as the API server gives them out */
    /** The owner of an object, for its metadata. */
    refTo(kind, space, name) {
      const ns = (KINDS[kind] || {}).ns ? space : "";
      const o = this.get(kind, ns, name);
      return {
        apiVersion: (KINDS[kind] || {}).api,
        blockOwnerDeletion: true,
        controller: true,
        kind,
        name,
        uid: o ? o.metadata.uid : this.uidOf(kind, ns, name),
      };
    }
    podObject(pod) {
      const at = iso(pod.createdAt);
      const st = this.podStatus(pod);
      const { look } = st;
      const spec = U.clone(pod.spec);
      const token = `kube-api-access-${U.suffix(pod.uid, 5)}`;
      const auto = spec.automountServiceAccountToken !== false;
      const own = { mountPath: TOKEN_DIR, name: token, readOnly: true };
      const boxes = (spec.containers || []).concat(spec.initContainers || []);
      if (auto) for (const c of boxes) c.volumeMounts = (c.volumeMounts || []).concat(own);
      const { value: priority = 0, preemptionPolicy = "PreemptLowerPriority" } =
        (spec.priorityClassName && this.get("PriorityClass", null, spec.priorityClassName)) || {};
      const sa = spec.serviceAccountName || "default";
      const daemon = pod.by && pod.by.kind === "DaemonSet";
      const away = ["not-ready", "unreachable"].map((k) => ({
        effect: "NoExecute",
        key: `node.kubernetes.io/${k}`,
        operator: "Exists",
        tolerationSeconds: 300,
      }));
      const mine = spec.tolerations || [];
      const covers = (t) => mine.some((x) => x.operator === "Exists" && (!x.key || x.key === t.key) && !x.value);
      if (daemon && pod.only)
        spec.affinity = {
          nodeAffinity: {
            requiredDuringSchedulingIgnoredDuringExecution: {
              nodeSelectorTerms: [{ matchFields: [{ key: "metadata.name", operator: "In", values: [pod.only] }] }],
            },
          },
        };
      Object.assign(spec, {
        enableServiceLinks: spec.enableServiceLinks ?? true,
        nodeName: pod.node || undefined,
        preemptionPolicy,
        priority,
        serviceAccount: sa,
        serviceAccountName: sa,
        tolerations: mine.concat((daemon ? STEADFAST : away).filter((t) => !covers(t))),
      });
      if (auto)
        spec.volumes = (spec.volumes || []).concat({
          name: token,
          projected: {
            defaultMode: 420,
            sources: [
              { serviceAccountToken: { expirationSeconds: 3607, path: "token" } },
              { configMap: { items: [{ key: "ca.crt", path: "ca.crt" }], name: "kube-root-ca.crt" } },
              {
                downwardAPI: {
                  items: [{ fieldRef: { apiVersion: "v1", fieldPath: "metadata.namespace" }, path: "namespace" }],
                },
              },
            ],
          },
        });
      const metadata = { name: pod.name, namespace: pod.ns, creationTimestamp: at, generation: 1, uid: pod.uid };
      metadata.resourceVersion = String(pod.version || 1000);
      if (pod.prefix) metadata.generateName = pod.prefix;
      if (Object.keys(pod.labels || {}).length) metadata.labels = Object.assign({}, pod.labels);
      if (Object.keys(pod.annotations || {}).length) metadata.annotations = Object.assign({}, pod.annotations);
      if (pod.by) metadata.ownerReferences = [this.refTo(pod.by.kind, pod.ns, pod.by.name)];
      if (pod.gone) {
        metadata.deletionGracePeriodSeconds = pod.gone.grace;
        metadata.deletionTimestamp = iso(pod.gone.asked + pod.gone.grace * 1000);
        metadata.generation = 2;
      }
      const out = { apiVersion: "v1", kind: "Pod", metadata, spec, status: { phase: st.phase } };
      this.podOf.set(out, pod);
      const { status } = out;
      Object.assign(status, { observedGeneration: metadata.generation, qosClass: this.qosOf(pod.spec) });
      const cond = (type, yes, when, more = {}) =>
        Object.assign({ lastProbeTime: null, lastTransitionTime: iso(when), observedGeneration: 1 }, more, {
          status: yes ? "True" : "False",
          type,
        });
      if (!pod.node) {
        const more = { message: pod.schedMsg || "", reason: "Unschedulable" };
        status.conditions = [cond("PodScheduled", false, pod.createdAt, pod.schedMsg ? more : {})];
        return out;
      }
      const start = this.startOf(pod);
      const begin = this.beginsAt(pod);
      const over = OVER.test(st.phase);
      // without its volumes a pod has no network yet
      const held = look.mains[0].v && look.mains[0].v.state === "wait";
      const made = (!!look.verdict && !held) || pod.system;
      const passed = look.inits.every((s) => s.state.is === "terminated" && !s.state.code);
      const lastInit = look.inits.reduce((t, s) => Math.max(t, s.state.to || 0), start);
      const names = (list) => `[${list.map((s) => s.c.name).join(" ")}]`;
      const unready = look.mains.filter((s) => !s.ready && !isSide(s.c));
      const notYet = over
        ? { reason: st.phase === "Failed" ? "PodFailed" : "PodCompleted" }
        : { message: `containers with unready status: ${names(unready)}`, reason: "ContainersNotReady" };
      const changed = st.ready
        ? this.readySince(pod)
        : Math.max(start, ...look.mains.map((s) => s.state.to || (s.last && s.last.to) || 0));
      const done = over ? { reason: "PodCompleted" } : {};
      status.conditions = [
        cond("PodReadyToStartContainers", made && !over, made ? begin - 500 : start),
        passed
          ? cond("Initialized", true, lastInit, over && st.phase === "Succeeded" ? done : {})
          : cond("Initialized", false, start, {
              message: `containers with incomplete status: ${names(look.inits.filter((s) => s.state.is !== "terminated" || s.state.code))}`,
              reason: "ContainersNotInitialized",
            }),
        cond("Ready", st.ready, changed, st.ready ? {} : notYet),
        cond("ContainersReady", st.ready, changed, st.ready ? {} : notYet),
        cond("PodScheduled", true, start),
      ];
      const { asks, all } = this.sums(pod.spec);
      if (asks) status.allocatedResources = asks;
      const inInit = (s) => (spec.initContainers || []).some((c) => c.name === s.c.name);
      const every = look.inits.concat(look.mains);
      const statuses = (list, from) =>
        list.map((c) =>
          this.containerStatus(
            pod,
            every.find((s) => s.c.name === c.name),
            from.find((x) => x.name === c.name),
          ),
        );
      const firsts = every.filter(inInit);
      if (firsts.length) status.initContainerStatuses = statuses(spec.initContainers, spec.initContainers);
      status.containerStatuses = statuses(spec.containers, spec.containers);
      if (look.lates.length)
        status.ephemeralContainerStatuses = look.lates
          .map((s) => this.containerStatus(pod, s, s.c))
          .sort((a, b) => (a.name < b.name ? -1 : 1));
      Object.assign(status, { hostIP: pod.hostIP, hostIPs: [{ ip: pod.hostIP }] });
      if (made) Object.assign(status, { podIP: pod.ip, podIPs: [{ ip: pod.ip }] });
      if (all) status.resources = all;
      status.startTime = iso(start);
      return out;
    }
    /** What the containers of a pod ask for and may use, as the status says it: {asks, all}, null when there is nothing. */
    sums(spec) {
      const text = (part) =>
        Object.fromEntries(Object.entries(this.need(spec, part)).map(([k, v]) => [k, IG.policy.amountText(v, k)]));
      const requests = text("requests");
      const limits = text("limits");
      const has = (o) => Object.keys(o).length > 0;
      const all = Object.assign({}, has(limits) ? { limits } : {}, has(requests) ? { requests } : {});
      return { asks: has(requests) ? requests : null, all: has(all) ? all : null };
    }
    qosOf(spec) {
      const list = (spec.containers || []).concat(spec.initContainers || []);
      const parts = list.map((c) => Object.assign({ requests: {}, limits: {} }, c.resources));
      const part = (o, k) => (o || {})[k];
      if (parts.every((r) => !["cpu", "memory"].some((k) => part(r.requests, k) || part(r.limits, k))))
        return "BestEffort";
      const same = (r, k) =>
        part(r.limits, k) !== undefined &&
        IG.policy.amount(part(r.requests, k) ?? part(r.limits, k), k) === IG.policy.amount(part(r.limits, k), k);
      return parts.every((r) => same(r, "cpu") && same(r, "memory")) ? "Guaranteed" : "Burstable";
    }
    /** The full name of an image as the container engine says it: docker.io/library/nginx:1.27. */
    imageName(ref) {
      const x = IG.images.parse(ref);
      const host = x.host || "docker.io";
      const name = x.host || x.name.includes("/") ? x.name : `library/${x.name}`;
      return { full: `${host}/${name}:${x.tag}`, repo: `${host}/${name}` };
    }
    containerStatus(pod, s, c) {
      const { full, repo } = this.imageName(c.image);
      const pulled = !!s.v && !/^(pull|wait)$/.test(s.v.state);
      const there = pulled || pod.system;
      const digest = IG.images.digest(full);
      const id = (n) => `${this.openshift ? "cri-o" : "containerd"}://${U.hex(pod.uid + c.name + n, 64)}`;
      const time = (t) => iso(t || 0);
      const shape = (x, n) => {
        if (!x) return {};
        if (x.is === "waiting")
          return { waiting: Object.assign(x.message ? { message: x.message } : {}, { reason: x.reason }) };
        if (x.is === "running") return { running: { startedAt: time(x.from) } };
        return {
          terminated: Object.assign(
            { containerID: id(n), exitCode: x.code, finishedAt: time(x.to) },
            x.message ? { message: x.message } : {},
            { reason: x.reason, startedAt: time(x.from) },
          ),
        };
      };
      const began = there && (s.state.is !== "waiting" || !!s.last);
      const known = began || pod.system;
      const out = { name: c.name, image: known ? full : c.image, imageID: known ? `${repo}@${digest}` : "" };
      const r = c.resources || {};
      if (r.requests && there) out.allocatedResources = U.clone(r.requests);
      // while it waits for its next turn, the last one is the one that the count means
      const before = s.state.is === "waiting" ? s.n : s.n - 1;
      Object.assign(out, { lastState: shape(s.last, before), ready: !!s.ready, restartCount: s.n });
      if (!this.latesOf(pod).includes(c)) out.started = s.started;
      out.state = shape(s.state, s.n);
      if (began) {
        out.containerID = id(s.n);
        out.resources = U.clone(r);
        const [uid, gid] = pod.system ? ["0", "0"] : this.userOf(pod, c, s.v.meta || {}).split(":");
        const n = Number(uid) || 0;
        const groups = [Number(gid) || 0].concat(n ? [] : /alpine|busybox/.test(c.image) ? [10] : []);
        out.user = { linux: { gid: Number(gid) || 0, supplementalGroups: groups, uid: n } };
      }
      if (c.volumeMounts)
        out.volumeMounts = c.volumeMounts.map((m) =>
          Object.assign({ mountPath: m.mountPath, name: m.name }, m.readOnly ? { readOnly: true } : {}, {
            recursiveReadOnly: m.readOnly ? "Disabled" : undefined,
          }),
        );
      return out;
    }

    /** The ReplicaSet of a revision of a Deployment. */
    setOf(d, r) {
      const { namespace, name } = d.metadata;
      const pods = this.podsOf(d).filter((p) => p.hash === r.hash);
      const replicas = d.spec.replicas ?? 1;
      const surge = ((d.spec.strategy || {}).rollingUpdate || {}).maxSurge ?? 0;
      const more = /%$/.test(String(surge)) ? Math.ceil((parseFloat(surge) / 100) * replicas) : +surge;
      const hash = { "pod-template-hash": r.hash };
      const labels = Object.assign({}, (r.template.metadata || {}).labels, hash);
      const notes = Object.fromEntries(
        Object.entries(d.metadata.annotations || {}).filter(([k]) => !/last-applied|deployment\.kubernetes/.test(k)),
      );
      if (r.cause) notes["kubernetes.io/change-cause"] = r.cause;
      const D = "deployment.kubernetes.io/";
      return {
        apiVersion: "apps/v1",
        kind: "ReplicaSet",
        metadata: {
          annotations: Object.assign(notes, {
            [D + "desired-replicas"]: String(replicas),
            [D + "max-replicas"]: String(replicas + more),
            [D + "revision"]: String(r.rev),
          }),
          creationTimestamp: iso(r.at),
          generation: r.want === replicas ? 1 : 2,
          labels,
          name: `${name}-${r.hash}`,
          namespace,
          ownerReferences: [this.refTo("Deployment", namespace, name)],
          resourceVersion: d.metadata.resourceVersion,
          uid: this.uidOf("ReplicaSet", namespace, `${name}-${r.hash}`),
        },
        spec: {
          replicas: r.want,
          selector: Object.assign({}, d.spec.selector, {
            matchLabels: Object.assign({}, (d.spec.selector || {}).matchLabels, hash),
          }),
          template: { metadata: Object.assign({}, r.template.metadata, { labels }), spec: U.clone(r.template.spec) },
        },
        status: this.countsOf(pods, r.want, r.refused, r.at),
      };
    }
    countsOf(pods, want, refused, since) {
      const live = pods.filter((p) => !OVER.test(this.phaseOf(p)));
      const ready = live.filter((p) => this.podStatus(p).ready).length;
      const some = (o) => Object.fromEntries(Object.entries(o).filter(([, n]) => n));
      return Object.assign(
        some({ availableReplicas: ready, fullyLabeledReplicas: live.length }),
        { observedGeneration: 1 },
        some({ readyReplicas: ready }),
        { replicas: live.length, terminatingReplicas: 0 },
        refused && live.length < want
          ? {
              conditions: [
                {
                  lastTransitionTime: iso(since),
                  message: refused,
                  reason: "FailedCreate",
                  status: "True",
                  type: "ReplicaFailure",
                },
              ],
            }
          : {},
      );
    }
    /** All ReplicaSets of a namespace: those of the Deployments and the ones that somebody has made. */
    replicaSets(ns) {
      const own = this.list("Deployment", ns).flatMap((d) =>
        this.deployHistory(d.metadata.namespace, d.metadata.name).map((r) => this.setOf(d, r)),
      );
      return own.concat(this.list("ReplicaSet", ns).map((o) => this.alive(o)));
    }
    /** The revisions of a StatefulSet or DaemonSet. */
    revisions(ns) {
      return ["StatefulSet", "DaemonSet"].flatMap((kind) =>
        this.list(kind, ns).flatMap((o) =>
          this.deployHistory(o.metadata.namespace, o.metadata.name, kind).map((r) => ({
            apiVersion: "apps/v1",
            kind: "ControllerRevision",
            data: { spec: { template: Object.assign({ $patch: "replace" }, U.clone(r.template)) } },
            metadata: {
              annotations: Object.assign(
                kind === "DaemonSet" ? { "deprecated.daemonset.template.generation": String(r.rev) } : {},
                o.metadata.annotations,
              ),
              creationTimestamp: iso(r.at),
              labels: Object.assign({}, (r.template.metadata || {}).labels, { "controller-revision-hash": r.hash }),
              name: `${o.metadata.name}-${r.hash}`,
              namespace: o.metadata.namespace,
              ownerReferences: [this.refTo(kind, o.metadata.namespace, o.metadata.name)],
              resourceVersion: o.metadata.resourceVersion,
              uid: this.uidOf("ControllerRevision", o.metadata.namespace, o.metadata.name + r.hash),
            },
            revision: r.rev,
          })),
        ),
      );
    }

    /** The addresses behind a Service: {subsets, slices: [{ip, pod, ready, port …}]} from its pods. */
    behindAll(svc) {
      const { namespace: ns } = svc.metadata;
      const sel = svc.spec.selector;
      if (!sel || !Object.keys(sel).length) return null;
      const pods = this.home(ns).filter(
        (p) => p.ns === ns && p.node && p.ip && selects({ matchLabels: sel }, p.labels) && !OVER.test(this.phaseOf(p)),
      );
      return pods
        .filter((p) => this.podStatus(p).look.verdict || p.system)
        .map((pod) => ({ pod, ready: this.podStatus(pod).ready || !!svc.spec.publishNotReadyAddresses }));
    }
    refToPod(p) {
      return { kind: "Pod", name: p.name, namespace: p.ns, uid: p.uid };
    }
    /** Where the API servers listen: the addresses behind the Service "kubernetes". */
    apiServers() {
      if (this.flavor === "eks") return { port: 443, ips: ["10.0.1.213", "10.0.2.87"] };
      const ips = this.nodes.filter((n) => n.role === "control-plane").map((n) => n.ip);
      return { port: 6443, ips: ips.length ? ips : ["10.0.3.10"] };
    }
    /** The Endpoints and the EndpointSlice that the API server writes for itself. */
    apiEndpoints(svc, slice) {
      const { port, ips } = this.apiServers();
      const { namespace, name, creationTimestamp } = svc.metadata;
      const kind = slice ? "EndpointSlice" : "Endpoints";
      const ports = [{ name: "https", port, protocol: "TCP" }];
      const label = slice
        ? { "kubernetes.io/service-name": name }
        : { "endpointslice.kubernetes.io/skip-mirror": "true" };
      const metadata = Object.assign(
        { creationTimestamp, labels: label, name, namespace, resourceVersion: "206" },
        slice ? { generation: 1 } : {},
        { uid: this.uidOf(kind, namespace, name) },
      );
      const addresses = ips.map((ip) => ({ ip }));
      if (!slice) return { apiVersion: "v1", kind, metadata, subsets: [{ addresses, ports }] };
      const endpoints = ips.map((ip) => ({ addresses: [ip], conditions: { ready: true } }));
      return { addressType: "IPv4", apiVersion: "discovery.k8s.io/v1", endpoints, kind, metadata, ports };
    }
    endpointsObject(svc) {
      if (svc.metadata.name === "kubernetes" && svc.metadata.namespace === "default") return this.apiEndpoints(svc);
      const all = this.behindAll(svc);
      if (!all) return null;
      const { metadata: md } = svc;
      // pods whose ports have other numbers (a named port) get a subset of their own
      const groups = new Map();
      for (const x of all) {
        const ports = (svc.spec.ports || []).map((p) =>
          Object.assign(p.name ? { name: p.name } : {}, {
            port: this.targetFor(x.pod, p.targetPort ?? p.port),
            protocol: p.protocol || "TCP",
          }),
        );
        const key = JSON.stringify(ports);
        if (!groups.has(key)) groups.set(key, { ports, good: [], bad: [] });
        groups.get(key)[x.ready ? "good" : "bad"].push({
          ip: x.pod.ip,
          nodeName: x.pod.node,
          targetRef: this.refToPod(x.pod),
        });
      }
      const sorted = (l) => l.sort((a, b) => (a.ip < b.ip ? -1 : 1));
      const subsets = [...groups.values()].map((g) =>
        Object.assign(
          {},
          g.good.length ? { addresses: sorted(g.good) } : {},
          g.bad.length ? { notReadyAddresses: sorted(g.bad) } : {},
          { ports: g.ports.filter((p) => p.port) },
        ),
      );
      return Object.assign(
        {
          apiVersion: "v1",
          kind: "Endpoints",
          metadata: {
            name: md.name,
            namespace: md.namespace,
            creationTimestamp: md.creationTimestamp,
            labels: Object.assign({}, md.labels, { "endpoints.kubernetes.io/managed-by": "endpoint-controller" }),
            resourceVersion: md.resourceVersion,
            uid: this.uidOf("Endpoints", md.namespace, md.name),
          },
        },
        subsets.length ? { subsets } : {},
      );
    }
    sliceObject(svc) {
      if (svc.metadata.name === "kubernetes" && svc.metadata.namespace === "default")
        return this.apiEndpoints(svc, true);
      const all = this.behindAll(svc);
      if (!all) return null;
      const { metadata: md } = svc;
      return {
        addressType: "IPv4",
        apiVersion: "discovery.k8s.io/v1",
        endpoints: all.length
          ? all.map(({ pod, ready }) => ({
              addresses: [pod.ip],
              conditions: { ready, serving: ready, terminating: false },
              nodeName: pod.node,
              targetRef: this.refToPod(pod),
            }))
          : null,
        kind: "EndpointSlice",
        metadata: {
          annotations: { "endpoints.kubernetes.io/last-change-trigger-time": md.creationTimestamp },
          creationTimestamp: md.creationTimestamp,
          generateName: `${md.name}-`,
          generation: 1,
          labels: Object.assign({}, md.labels, {
            "endpointslice.kubernetes.io/managed-by": "endpointslice-controller.k8s.io",
            "kubernetes.io/service-name": md.name,
          }),
          name: `${md.name}-${U.suffix(md.uid || md.name, 5)}`,
          namespace: md.namespace,
          ownerReferences: [this.refTo("Service", md.namespace, md.name)],
          resourceVersion: md.resourceVersion,
          uid: this.uidOf("EndpointSlice", md.namespace, md.name),
        },
        ports: all.length
          ? (svc.spec.ports || []).map((p) => ({
              name: p.name || "",
              port: this.targetFor(all[0].pod, p.targetPort ?? p.port),
              protocol: p.protocol || "TCP",
            }))
          : null,
      };
    }

    /** The versions of the API, as kubectl api-versions shows them. */
    versions() {
      const all = new Set(LIST.filter((K) => !K.openshift || this.openshift).map((K) => K.api));
      return [...all.add("autoscaling/v1").add("events.k8s.io/v1").add("metrics.k8s.io/v1beta1")].sort();
    }
    /** Who answers for a version of the API: the API server itself or a Service. */
    apiServiceObject(api) {
      const [version, group = ""] = api.split("/").reverse();
      const name = `${version}.${group}`;
      const own = this.openshift && /\.openshift\.io$/.test(group);
      const service =
        group === "metrics.k8s.io"
          ? { name: "metrics-server", namespace: this.openshift ? "openshift-monitoring" : "kube-system", port: 443 }
          : own && !/^(config|console|machineconfiguration|operator)\./.test(group)
            ? {
                name: "api",
                namespace: `openshift-${/^(oauth|user)\./.test(group) ? "oauth-" : ""}apiserver`,
                port: 443,
              }
            : null;
      const priority = PRIORITY[group || "core"] || (service ? (own ? 9900 : 100) : 1000);
      return {
        apiVersion: "apiregistration.k8s.io/v1",
        kind: "APIService",
        metadata: Object.assign(
          { creationTimestamp: iso(this.created) },
          service
            ? {}
            : { labels: { "kube-aggregator.kubernetes.io/automanaged": priority > 1000 ? "onstart" : "true" } },
          { name, resourceVersion: "20", uid: this.uidOf("APIService", "", name) },
        ),
        spec: Object.assign(
          group ? { group } : {},
          { groupPriorityMinimum: priority },
          service ? { insecureSkipTLSVerify: true, service } : {},
          {
            version,
            versionPriority: { v2: 30, v1beta1: 100 }[version] || (priority > 1000 && group ? 15 : group ? 100 : 1),
          },
        ),
        status: {
          conditions: [
            {
              lastTransitionTime: iso(this.created),
              message: service ? "all checks passed" : "Local APIServices are always available",
              reason: service ? "Passed" : "Local",
              status: "True",
              type: "Available",
            },
          ],
        },
      };
    }

    nodeObject(n) {
      const s = this.nodeState(n);
      const beat = iso(this.world.now() - (s.ready ? 12e3 : 95e3));
      const since = iso(n.created);
      const eks = this.flavor === "eks";
      const disk = 98831908; // Ki
      const amounts = (cpu, mem, room) => ({
        "cpu": IG.policy.amountText(cpu, "cpu"),
        "ephemeral-storage": room,
        "hugepages-1Gi": "0",
        "hugepages-2Mi": "0",
        "memory": `${mem * 1024}Ki`,
        "pods": "110",
      });
      const cond = (type, bad, good, sick) => {
        const lost = !s.ready;
        const [reason, message] = bad ? sick : good;
        return {
          lastHeartbeatTime: beat,
          lastTransitionTime: lost ? iso(this.world.now() - 50e3) : since,
          message: lost ? "Kubelet stopped posting node status." : message,
          reason: lost ? "NodeStatusUnknown" : reason,
          status: lost ? "Unknown" : bad === (type !== "Ready") ? "True" : "False",
          type,
        };
      };
      const metadata = {
        annotations: Object.assign(
          { "node.alpha.kubernetes.io/ttl": "0" },
          this.flavor === "kubernetes" ? { "projectcalico.org/IPv4Address": `${n.ip}/24` } : {},
          { "volumes.kubernetes.io/controller-managed-attach-detach": "true" },
          n.annotations,
        ),
        creationTimestamp: since,
        labels: this.nodeLabels(n),
        name: n.name,
        resourceVersion: String(1000 + n.index),
        uid: this.uidOf("Node", "", n.name),
      };
      const zone = (n.index + 1) % 2 ? "c" : "a";
      const taints = s.taints.map((t) => Object.assign({}, t));
      return {
        apiVersion: "v1",
        kind: "Node",
        metadata,
        spec: Object.assign(
          eks ? {} : { podCIDR: `10.244.${n.index}.0/24`, podCIDRs: [`10.244.${n.index}.0/24`] },
          eks ? { providerID: `aws:///ap-northeast-1${zone}/i-0${U.hex(n.name, 16)}` } : {},
          taints.length ? { taints } : {},
          n.cordoned ? { unschedulable: true } : {},
        ),
        status: {
          addresses: [
            { address: n.ip, type: "InternalIP" },
            { address: n.name, type: "Hostname" },
          ],
          allocatable: amounts(n.cpu, n.mem, String(Math.floor(disk * 0.9 * 1024))),
          capacity: amounts(n.cpu, n.mem + 100, `${disk}Ki`),
          conditions: [
            cond(
              "MemoryPressure",
              false,
              ["KubeletHasSufficientMemory", "kubelet has sufficient memory available"],
              [],
            ),
            cond(
              "DiskPressure",
              s.diskPressure,
              ["KubeletHasNoDiskPressure", "kubelet has no disk pressure"],
              ["KubeletHasDiskPressure", "kubelet has disk pressure"],
            ),
            cond("PIDPressure", false, ["KubeletHasSufficientPID", "kubelet has sufficient PID available"], []),
            cond("Ready", false, ["KubeletReady", "kubelet is posting ready status"], []),
          ],
          daemonEndpoints: { kubeletEndpoint: { Port: 10250 } },
          nodeInfo: {
            architecture: "amd64",
            bootID: this.uidOf("Boot", "", n.name),
            containerRuntimeVersion: this.engine,
            kernelVersion: this.kernelOf(n.name),
            kubeletVersion: this.version,
            machineID: U.hex("machine" + n.name + this.name, 32),
            operatingSystem: "linux",
            osImage: this.osImage,
            systemUUID: this.uidOf("System", "", n.name),
          },
        },
      };
    }

    /** An object of the store as the API server gives it out. */
    alive(o) {
      const out = U.clone(o);
      const f = STATUS[o.kind];
      if (f) f.call(this, out, o);
      return out;
    }
    /** Every object of a kind as the API server gives it out, by namespace and name. */
    every(kind, ns) {
      const inside = (list) => list.filter((o) => !ns || o.metadata.namespace === ns);
      const DERIVED = {
        Pod: () =>
          this.everyPod()
            .concat(this.leaving)
            .filter((p) => !ns || p.ns === ns)
            .map((p) => this.podObject(p)),
        ReplicaSet: () => this.replicaSets(ns),
        ControllerRevision: () => this.revisions(ns),
        Endpoints: () =>
          this.list("Service", ns)
            .map((s) => this.endpointsObject(s))
            .filter(Boolean)
            .concat(this.list("Endpoints", ns).map((o) => this.alive(o))),
        EndpointSlice: () =>
          this.list("Service", ns)
            .map((s) => this.sliceObject(s))
            .filter(Boolean)
            .concat(this.list("EndpointSlice", ns).map((o) => this.alive(o))),
        Event: () => this.eventsOf(ns).map((e) => this.eventObject(e)),
        APIService: () => this.versions().map((api) => this.apiServiceObject(api)),
        Node: () => this.nodes.map((n) => this.nodeObject(n)),
        Project: () =>
          this.list("Namespace").map((o) => ({
            apiVersion: "project.openshift.io/v1",
            kind: "Project",
            metadata: U.clone(o.metadata),
            spec: { finalizers: ["kubernetes"] },
            status: { phase: o.metadata.deletionTimestamp ? "Terminating" : "Active" },
          })),
        Lease: () =>
          inside(
            this.nodes.map((n) => ({
              apiVersion: "coordination.k8s.io/v1",
              kind: "Lease",
              metadata: {
                creationTimestamp: iso(n.created),
                name: n.name,
                namespace: "kube-node-lease",
                ownerReferences: [
                  { apiVersion: "v1", kind: "Node", name: n.name, uid: this.uidOf("Node", "", n.name) },
                ],
                resourceVersion: "1000",
                uid: this.uidOf("Lease", "", n.name),
              },
              spec: {
                holderIdentity: n.name,
                leaseDurationSeconds: 40,
                renewTime: new Date(this.world.now() - (this.nodeState(n).ready ? 4e3 : 95e3))
                  .toISOString()
                  .replace("Z", "000Z"),
              },
            })),
          ),
        CSINode: () =>
          this.nodes.map((n) => ({
            apiVersion: "storage.k8s.io/v1",
            kind: "CSINode",
            metadata: { creationTimestamp: iso(n.created), name: n.name, uid: this.uidOf("CSINode", "", n.name) },
            spec: {
              drivers:
                this.flavor === "kubernetes"
                  ? null
                  : [{ name: "ebs.csi.aws.com", nodeID: `i-0${U.hex(n.name, 16)}`, topologyKeys: [] }],
            },
          })),
      };
      const list = DERIVED[kind] ? DERIVED[kind]() : this.list(kind, ns).map((o) => this.alive(o));
      if (kind === "Event") return list;
      const N = (o) => o.metadata.namespace || "";
      return list.sort((a, b) => {
        if (N(a) !== N(b)) return N(a) < N(b) ? -1 : 1;
        return a.metadata.name < b.metadata.name ? -1 : a.metadata.name > b.metadata.name ? 1 : 0;
      });
    }
    /** One object as the API server gives it out, or null. */
    object(kind, ns, name) {
      if (kind === "Pod") {
        const pod = this.podNamed(ns, name) || this.leaving.find((p) => p.ns === ns && p.name === name);
        return pod ? this.podObject(pod) : null;
      }
      const o = this.get(kind, ns, name);
      if (o && kind !== "Project") return this.alive(o);
      return this.every(kind, (KINDS[kind] || {}).ns ? ns : null).find((x) => x.metadata.name === name) || null;
    }
    /** A condition of an object with the time since when it is so. */
    condition(o, type, status, reason, message, more = {}, at = this.world.now()) {
      const seen = (this.memoOf(o, {}).conditions = this.memoOf(o).conditions || {});
      if (!seen[type] || seen[type].status !== status) seen[type] = { status, at };
      return Object.assign({ lastTransitionTime: iso(seen[type].at) }, more, { message, reason, status, type });
    }
  };

  /* ================================================================ the status of each kind */
  const some = (o) => Object.fromEntries(Object.entries(o).filter(([, n]) => n));
  const share = (v, of, up) => (/%$/.test(String(v)) ? Math[up ? "ceil" : "floor"]((parseFloat(v) / 100) * of) : +v);
  const STATUS = {
    Deployment(out, d) {
      const { namespace: ns, name } = d.metadata;
      const list = this.deployHistory(ns, name);
      const now = list[list.length - 1];
      const pods = this.podsOf(d).filter((p) => !OVER.test(this.phaseOf(p)));
      const want = d.spec.replicas ?? 1;
      const hash = d.spec.paused && now ? now.hash : this.templateHash(d.spec.template);
      const ready = pods.filter((p) => this.podStatus(p).ready);
      const updated = pods.filter((p) => p.hash === this.templateHash(d.spec.template)).length;
      const ru = (d.spec.strategy || {}).rollingUpdate || {};
      const few =
        want - (d.spec.strategy && d.spec.strategy.type === "Recreate" ? want : share(ru.maxUnavailable ?? 0, want));
      const enough = ready.length >= few;
      if (now)
        out.metadata.annotations = Object.assign({}, out.metadata.annotations, {
          "deployment.kubernetes.io/revision": String(now.rev),
        });
      const times = ready.map((p) => this.readySince(p)).sort((a, b) => a - b);
      const ok = enough && times.length ? times[Math.max(0, Math.min(few, times.length) - 1)] : undefined;
      const since = now ? now.at : Date.parse(d.metadata.creationTimestamp);
      const full = updated === want && ready.length >= want && pods.length === want;
      const latest = times.length ? times[times.length - 1] : since;
      const late = (d.spec.progressDeadlineSeconds ?? 600) * 1000;
      const slow = !full && this.world.now() - since > late;
      const set = `ReplicaSet "${name}-${hash}"`;
      const cond = (type, status, reason, message, at, seen = at) =>
        this.condition(d, type, status, reason, message, { lastUpdateTime: iso(seen ?? this.world.now()) }, at);
      const conditions = [
        enough
          ? cond("Available", "True", "MinimumReplicasAvailable", "Deployment has minimum availability.", ok)
          : cond(
              "Available",
              "False",
              "MinimumReplicasUnavailable",
              "Deployment does not have minimum availability.",
              since,
            ),
      ];
      if (now && now.refused) conditions.push(cond("ReplicaFailure", "True", "FailedCreate", now.refused, since));
      if (d.spec.paused)
        conditions.push(cond("Progressing", "Unknown", "DeploymentPaused", "Deployment is paused", since));
      else if (slow)
        conditions.push(
          cond("Progressing", "False", "ProgressDeadlineExceeded", `${set} has timed out progressing.`, since + late),
        );
      else
        conditions.push(
          full
            ? cond(
                "Progressing",
                "True",
                "NewReplicaSetAvailable",
                `${set} has successfully progressed.`,
                since,
                latest,
              )
            : cond("Progressing", "True", "ReplicaSetUpdated", `${set} is progressing.`, since, latest),
        );
      out.status = Object.assign(
        some({ availableReplicas: ready.length }),
        { conditions, observedGeneration: d.metadata.generation || 1 },
        some({ readyReplicas: ready.length, replicas: pods.length }),
        { terminatingReplicas: this.leaving.filter((p) => p.ns === ns && p.owner === name).length },
        some({
          unavailableReplicas: Math.max(0, Math.max(want, pods.length) - ready.length),
          updatedReplicas: updated,
        }),
      );
    },
    ReplicaSet(out, o) {
      out.status = this.countsOf(this.podsOf(o), o.spec.replicas ?? 1, "", Date.parse(o.metadata.creationTimestamp));
    },
    StatefulSet(out, o) {
      const { namespace: ns, name } = o.metadata;
      const list = this.deployHistory(ns, name, "StatefulSet");
      const now = list[list.length - 1];
      const pods = this.podsOf(o);
      const { current } = this.memoOf(o, {});
      const ready = pods.filter((p) => this.podStatus(p).ready).length;
      const hash = now ? now.hash : this.templateHash(o.spec.template);
      const before = current || hash;
      out.status = Object.assign(
        { availableReplicas: ready, collisionCount: 0 },
        some({ currentReplicas: pods.filter((p) => p.hash === before).length }),
        { currentRevision: `${name}-${before}`, observedGeneration: o.metadata.generation || 1 },
        some({ readyReplicas: ready }),
        { replicas: pods.length, updateRevision: `${name}-${hash}` },
        some({ updatedReplicas: pods.filter((p) => p.hash === hash).length }),
      );
    },
    DaemonSet(out, o) {
      const { namespace: ns, name } = o.metadata;
      const list = this.deployHistory(ns, name, "DaemonSet");
      const now = list[list.length - 1];
      const pods = this.podsOf(o);
      const want = this.nodes.filter((n) => this.belongs(o, n)).length;
      const on = (p) => this.nodes.some((n) => n.name === (p.node || p.only) && this.belongs(o, n));
      const ready = pods.filter((p) => this.podStatus(p).ready).length;
      out.metadata.annotations = Object.assign(
        { "deprecated.daemonset.template.generation": String(now ? now.rev : 1) },
        out.metadata.annotations,
      );
      out.status = Object.assign(
        { currentNumberScheduled: pods.filter(on).length, desiredNumberScheduled: want },
        some({ numberAvailable: ready }),
        { numberMisscheduled: pods.filter((p) => !on(p)).length, numberReady: ready },
        some({ numberUnavailable: Math.max(0, want - ready) }),
        { observedGeneration: o.metadata.generation || 1 },
        some({ updatedNumberScheduled: pods.filter((p) => now && p.hash === now.hash).length }),
      );
    },
    /** Since Kubernetes 1.37 a claim says whether a pod uses it. */
    PersistentVolumeClaim(out, o) {
      const age = this.world.now() - Date.parse(o.metadata.creationTimestamp);
      if (Number(this.minor.split(".")[1]) < 37 || age < 2500) return;
      const [status, reason, who] = this.usersOf(o).length
        ? ["False", "PodUsingPVC", "A pod is"]
        : ["True", "NoPodsUsingPVC", "No pods are"];
      const text = `${who} currently referencing this PVC`;
      const c = this.condition(o, "Unused", status, reason, text, { lastProbeTime: null });
      out.status = Object.assign({}, out.status, { conditions: [c] });
    },
    Service(out, o) {
      const at = this.loadBalancer(o);
      out.status = { loadBalancer: at ? { ingress: at } : {} };
    },
    Ingress(out, o) {
      const at = this.ingressAt(o);
      out.status = { loadBalancer: at.length ? { ingress: at } : {} };
    },
    Namespace(out, o) {
      out.spec = { finalizers: ["kubernetes"] };
      out.status = { phase: o.metadata.deletionTimestamp ? "Terminating" : "Active" };
    },
    PodDisruptionBudget(out, o) {
      const { healthy, desired, total, allowed } = this.budget(o);
      const generation = o.metadata.generation || 1;
      const condition = this.condition(
        o,
        "DisruptionAllowed",
        allowed ? "True" : "False",
        allowed ? "SufficientPods" : "InsufficientPods",
        "",
        { observedGeneration: generation },
        Date.parse(o.metadata.creationTimestamp),
      );
      out.status = {
        conditions: [condition],
        currentHealthy: healthy,
        desiredHealthy: desired,
        disruptionsAllowed: allowed,
        expectedPods: total,
        observedGeneration: generation,
      };
    },
    ResourceQuota(out, o) {
      const { hard = {} } = o.spec || {};
      const used = Object.fromEntries(
        Object.keys(hard).map((k) => [k, IG.policy.amountText(this.usage(o.metadata.namespace, k), k)]),
      );
      out.status = { hard: U.clone(hard), used };
    },
    Route(out, o) {
      out.status = {
        ingress: [
          {
            conditions: [{ lastTransitionTime: o.metadata.creationTimestamp, status: "True", type: "Admitted" }],
            host: o.spec.host,
            routerCanonicalHostname: `router-default.${this.appsDomain}`,
            routerName: "default",
            wildcardPolicy: "None",
          },
        ],
      };
    },
  };

  IG.live = { goTime, isSide };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
