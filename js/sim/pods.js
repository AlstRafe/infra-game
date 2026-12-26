/* What is inside the containers of a pod: their files with what the volumes bring, and the program that runs in them.
 * k8s.js decides from the spec where a pod is and whether it is ready; it asks here about programs that a spec or an
 * image brings itself, and here the servers of pods answer (HTTP, psql, redis-cli). */
(function (IG) {
  "use strict";
  const { VFS } = IG;
  const U = IG.util;
  const { stable } = U;
  const START = 1500; // from the creation of a pod until its containers run, in ms (podStatus)
  /** @type {WeakMap<any, any>} pod → {name of a container: its box (boxOf)} */
  const BOXES = new WeakMap();
  /** @type {WeakMap<any, any>} pod → {name of a volume: {vfs, seen}} */
  const VOLUMES = new WeakMap();
  const kept = (map, key) => map.get(key) || (map.set(key, {}), map.get(key));

  /* ---------------------------------------------------------------- volumes */
  const TOKEN_DIR = "/var/run/secrets/kubernetes.io/serviceaccount";
  const pick = (data, items) =>
    items
      ? Object.fromEntries(items.filter((i) => i.key in data).map((i) => [i.path, data[i.key]]))
      : Object.assign({}, data);
  /** The files that a ConfigMap, a Secret or the pod itself brings: {name: text}, or {missing: why}. */
  function texts(cl, pod, v) {
    if (v.configMap) {
      const o = cl.get("ConfigMap", pod.ns, v.configMap.name);
      if (!o) return v.configMap.optional ? {} : { missing: `configmap "${v.configMap.name}" not found` };
      return { files: pick(o.data || {}, v.configMap.items) };
    }
    if (v.secret) {
      const name = v.secret.secretName || v.secret.name;
      const o = cl.get("Secret", pod.ns, name);
      if (!o) return v.secret.optional ? {} : { missing: `secret "${name}" not found` };
      const plain = Object.fromEntries(Object.entries(o.data || {}).map(([k, b]) => [k, U.unb64(b)]));
      return { files: pick(plain, v.secret.items) };
    }
    if (v.downwardAPI)
      return { files: Object.fromEntries((v.downwardAPI.items || []).map((i) => [i.path, fieldOf(pod, i.fieldRef)])) };
    if (v.serviceAccountToken) return { files: { [v.serviceAccountToken.path || "token"]: tokenOf(cl, pod) } };
    if (v.projected) {
      const all = (v.projected.sources || []).map((s) => texts(cl, pod, s));
      const bad = all.find((s) => s.missing);
      return bad || { files: Object.assign({}, ...all.map((s) => s.files)) };
    }
    return {};
  }
  const LIST = (o) =>
    Object.entries(o || {})
      .map(([k, v]) => `${k}="${v}"`)
      .join("\n");
  /** The value of a fieldRef: metadata.name, status.podIP, metadata.labels['app'] … */
  function fieldOf(pod, ref) {
    const path = (ref && ref.fieldPath) || "";
    const [, kind, key] = /^metadata\.(labels|annotations)\['([^']+)'\]$/.exec(path) || [];
    const meta = { labels: pod.labels, annotations: pod.annotations };
    if (kind) return String((meta[kind] || {})[key] ?? "");
    const of = {
      "metadata.name": pod.name,
      "metadata.namespace": pod.ns,
      "metadata.uid": pod.uid,
      "metadata.labels": LIST(pod.labels),
      "metadata.annotations": LIST(pod.annotations),
      "spec.nodeName": pod.node,
      "spec.serviceAccountName": pod.spec.serviceAccountName || "default",
      "status.podIP": pod.ip,
      "status.podIPs": pod.ip,
      "status.hostIP": pod.hostIP,
      "status.hostIPs": pod.hostIP,
    };
    return String(of[path] ?? "");
  }
  const part = (o) => U.b64(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  function tokenOf(cl, pod) {
    const sa = pod.spec.serviceAccountName || "default";
    const at = Math.floor(pod.createdAt / 1000);
    return `${part({ alg: "RS256", kid: U.hex(cl.name, 20) })}.${part({
      "aud": ["https://kubernetes.default.svc.cluster.local"],
      "exp": at + 31536000,
      "iat": at,
      "iss": "https://kubernetes.default.svc.cluster.local",
      "kubernetes.io": { namespace: pod.ns, pod: { name: pod.name }, serviceaccount: { name: sa } },
      "sub": `system:serviceaccount:${pod.ns}:${sa}`,
    })}.${U.hex(pod.uid + "sig", 86)}`;
  }
  const isText = (v) => !!(v.configMap || v.secret || v.downwardAPI || v.projected || v.serviceAccountToken);
  /* The kubelet writes the texts to a folder with the time in its name; ..data points there and every file to ..data,
   * so that a change of the ConfigMap appears at once. */
  function writeTexts(cl, store, files) {
    const v = store.vfs;
    const at = cl.world.now();
    const dir = `/..${IG.strftime("%Y_%m_%d_%H_%M_%S", at)}.${String(U.hash(stable(files) + at)).padStart(10, "0")}`;
    for (const { name } of v.children("/")) v.remove("/" + name, true);
    v.mkdirp(dir);
    for (const [p, text] of Object.entries(files)) v.write(VFS.norm(p, dir), text, { mkdirs: true, mode: 0o644 });
    v.symlink(dir.slice(1), "/..data");
    for (const p of new Set(Object.keys(files).map((k) => k.split("/")[0]))) v.symlink("..data/" + p, "/" + p);
  }
  /** The machine of a node: one of the lab's hosts, or one that is made when somebody looks at it. */
  function nodeHost(cl, name) {
    const n = cl.nodes.find((x) => x.name === name) || {};
    if (n.host && cl.world.hosts[n.host]) return cl.world.hosts[n.host];
    const all = (cl.machines = cl.machines || {});
    const spec = {
      ip: n.ip,
      os: cl.openshift ? "rhel" : "ubuntu",
      services: Object.assign({ kubelet: "active" }, cl.openshift ? { crio: "active" } : {}),
      pkgs: ["kubelet", "cri-tools", cl.openshift ? "cri-o" : "containerd.io"],
    };
    return all[name] || (all[name] = new IG.Host(name || "node", spec, cl.world));
  }
  /** The files of a volume of the pod. */
  function storeOf(cl, pod, v) {
    const now = () => cl.world.now();
    const fresh = () => ({ vfs: new VFS({ clock: now }) });
    if (v.persistentVolumeClaim) {
      const key = `${pod.ns}/${v.persistentVolumeClaim.claimName}`;
      return (cl.disks = cl.disks || {})[key] || (cl.disks[key] = fresh());
    }
    if (v.hostPath) {
      const { vfs } = nodeHost(cl, pod.node);
      if (!vfs.exists(v.hostPath.path)) vfs.mkdirp(v.hostPath.path);
      return { vfs, from: v.hostPath.path, host: nodeHost(cl, pod.node) };
    }
    const all = kept(VOLUMES, pod);
    const had = all[v.name];
    if (!isText(v)) {
      if (had) return had;
      all[v.name] = fresh();
      all[v.name].vfs.node("/").mode = 0o777; // emptyDir
      return all[v.name];
    }
    const { files = {} } = texts(cl, pod, v);
    const seen = stable(files);
    if (had && had.seen === seen) return had;
    const store = had || (all[v.name] = fresh());
    store.seen = seen;
    Object.assign(store.vfs.nodes.get("/"), { mode: v.secret ? 0o1777 : 0o777, mtime: cl.world.now() });
    writeTexts(cl, store, files);
    return store;
  }
  /** The volumes of a pod with the token of its service account, which every pod gets. */
  const volumesOf = (pod) =>
    (pod.spec.volumes || []).concat(
      pod.spec.automountServiceAccountToken === false
        ? []
        : { name: "kube-api-access", projected: { sources: [{ serviceAccountToken: { path: "token" } }] }, own: true },
    );
  const mountsOf = (pod, c) =>
    (c.volumeMounts || []).concat(
      pod.spec.automountServiceAccountToken === false
        ? []
        : { name: "kube-api-access", mountPath: TOKEN_DIR, readOnly: true },
    );
  function storeNamed(cl, pod, name) {
    const v = volumesOf(pod).find((x) => x.name === name);
    if (!v) return null;
    const store = storeOf(cl, pod, v);
    if (v.own && !store.more) {
      store.more = true;
      const dir = store.vfs.real("/..data");
      for (const [k, text] of [
        [
          "ca.crt",
          `-----BEGIN CERTIFICATE-----\nMIIDBTCCAe2gAwIBAgII${U.hex(cl.name + "ca", 44)}\n-----END CERTIFICATE-----\n`,
        ],
        ["namespace", pod.ns],
      ]) {
        store.vfs.write(`${dir}/${k}`, text);
        store.vfs.symlink("..data/" + k, "/" + k);
      }
    }
    return store;
  }
  function mounts(cl, pod, c) {
    return mountsOf(pod, c).flatMap((m) => {
      const v = volumesOf(pod).find((x) => x.name === m.name);
      const store = v && storeNamed(cl, pod, m.name);
      if (!store) return [];
      const ro = !!m.readOnly || isText(v);
      const from = store.from || "/";
      if (!m.subPath)
        return [{ at: m.mountPath, nodes: store.vfs.nodes, src: from, ro, type: "bind", host: store.host }];
      const at = VFS.norm(m.subPath, from);
      if (!isText(v)) {
        if (!store.vfs.exists(at)) store.vfs.mkdirp(at);
        return [{ at: m.mountPath, nodes: store.vfs.nodes, src: at, ro, type: "bind" }];
      }
      // one file of a ConfigMap: a copy, which later changes do not reach
      const one = new VFS({ clock: () => cl.world.now() });
      const real = store.vfs.real(at);
      if (real && store.vfs.isFile(real)) one.write("/file", store.vfs.read(real) || "");
      else one.mkdirp("/file");
      return [{ at: m.mountPath, nodes: one.nodes, src: "/file", ro, type: "bind" }];
    });
  }

  /* ---------------------------------------------------------------- a container */
  /** The variables of the Services that were there when the pod was made. */
  function serviceEnv(cl, pod) {
    const env = {};
    const list = [{ name: "kubernetes", ip: "10.96.0.1", ports: [{ name: "https", port: 443 }] }];
    if (pod.spec.enableServiceLinks !== false)
      for (const s of cl.list("Service", pod.ns))
        if (s.spec.clusterIP && s.spec.clusterIP !== "None")
          list.push({ name: s.metadata.name, ip: s.spec.clusterIP, ports: s.spec.ports || [] });
    for (const { name, ip, ports } of list) {
      const N = name.toUpperCase().replace(/-/g, "_");
      if (!ports.length) continue;
      const [first] = ports;
      env[`${N}_SERVICE_HOST`] = ip;
      env[`${N}_SERVICE_PORT`] = String(first.port);
      for (const p of ports)
        if (p.name) env[`${N}_SERVICE_PORT_${p.name.toUpperCase().replace(/-/g, "_")}`] = String(p.port);
      env[`${N}_PORT`] = `tcp://${ip}:${first.port}`;
      for (const p of ports) {
        const at = `${N}_PORT_${p.port}_TCP`;
        Object.assign(env, {
          [at]: `tcp://${ip}:${p.port}`,
          [at + "_PROTO"]: "tcp",
          [at + "_PORT"]: String(p.port),
          [at + "_ADDR"]: ip,
        });
      }
    }
    return env;
  }
  // $(NAME) in command and args
  const filled = (words, env) =>
    words.map((w) =>
      String(w).replace(/\$\$|\$\(([\w.-]+)\)/g, (all, k) => (all === "$$" ? "$" : k in env ? env[k] : all)),
    );
  /** On OpenShift every project has its own range of user numbers, and the containers run as the first. */
  const projectUser = (ns) => String(1000600000 + (U.hash("uid" + ns) % 9000) * 10000);
  const FIRST_WAIT = 1000; // until a container that has ended starts again; then 10, 20, 40 … seconds
  const WAIT = 10000;
  const LONGEST = 300000;
  const QUICK = 10000; // a program of a Deployment that ends within that time never counted as running
  /** Init containers that go on beside the others (restartPolicy: Always). */
  const isSidecar = (c) => c.restartPolicy === "Always";
  const initsOf = (pod) => (pod.spec.initContainers || []).filter((c) => !isSidecar(c));
  const mainsOf = (pod) => (pod.spec.containers || []).concat((pod.spec.initContainers || []).filter(isSidecar));
  const readsOf = (cl, pod, v) =>
    stable([v.env, (pod.spec.volumes || []).map((x) => (isText(x) ? texts(cl, pod, x) : null))]);
  /** When the program of a box ends, or has ended. */
  function endOf(box, now) {
    const { job } = box;
    if (job.ended) return box.gone === undefined ? (box.gone = now) : box.gone; // by a signal
    return box.from + job.ms;
  }
  const codeOf = (job) => (job.ended ? job.result : job.code);
  /** How the program of a box has ended: {exitCode, reason, from, to}. */
  function endingOf(box, now) {
    const code = codeOf(box.job);
    const reason = !code ? "Completed" : box.full && code === 137 ? "OOMKilled" : "Error";
    return { exitCode: code, reason, from: box.at, to: Math.min(endOf(box, now), now) };
  }
  function comesBack(pod, code, init) {
    const policy = pod.owner ? "Always" : pod.spec.restartPolicy || "Always";
    if (init) return code !== 0 && policy !== "Never";
    return policy === "Always" || (policy === "OnFailure" && code !== 0);
  }
  /** The init containers run one after another, then the others start together. */
  function beginOf(pod, c, init, now) {
    const list = initsOf(pod);
    const boxes = kept(BOXES, pod);
    const before = (init ? list.slice(0, list.indexOf(c)) : list).map((x) => boxes[x.name]).filter((b) => b && b.job);
    const last = before.length ? endOf(before[before.length - 1], now) : 0;
    return last ? last + 500 : Math.max(pod.createdAt, pod.scheduledAt || 0, 0) + START;
  }
  /* OpenShift: a number without an account gets a line in /etc/passwd (CRI-O writes it), and the group of the project's
   * volumes, which has the same number. */
  function enroll(h, user) {
    const u = h.users[h.account(user || "root") || "root"];
    if (!u || !u.nameless) return;
    const n = String(u.uid);
    Object.assign(u, { nameless: false, gecos: `${n} user`, shell: "/sbin/nologin" });
    h.groups[n] = { gid: u.uid, members: new Set([n]) };
    const file = "/etc/passwd";
    if (h.vfs.exists(file))
      h.vfs.write(file, `${h.vfs.read(file)}${n}:x:${n}:${u.gid}:${n} user:/:/sbin/nologin\n`, { mode: 0o644 });
  }
  function launch(cl, pod, c, v, at, old) {
    const { world } = cl;
    const all = kept(BOXES, pod);
    const box = (all[c.name] = {
      at,
      from: at, // the program: later than the container when it has been asked again (lookAgain)
      n: old ? old.n + 1 : 0,
      reads: readsOf(cl, pod, v),
      log: [],
      before: old ? old.log : null,
      last: old && old.job ? endingOf(old, at) : null,
      full: false, // the memory was
      h: null,
      job: null,
      no: null,
      looked: at,
      run: null,
    });
    const conf = IG.inside.config(v.meta);
    const env = Object.assign({}, conf.env, serviceEnv(cl, pod), v.env, { HOSTNAME: pod.name });
    const user = cl.userOf(pod, c, v.meta);
    const workdir = c.workingDir || conf.workdir;
    let argv = [];
    const h = (box.h = new IG.Inside(world, {
      name: pod.spec.hostNetwork ? pod.node : pod.name,
      ip: pod.ip || "10.244.0.2",
      pod: { cluster: cl.name, ns: pod.ns, pod: pod.name, container: c.name },
      image: { ref: v.image, meta: v.meta },
      env,
      user,
      workdir,
      mounts: mounts(cl, pod, c),
      on: Object.assign({}, world.hosts.bastion, { kernel: cl.kernelOf(pod.node) }),
      hosts: [[pod.ip || "10.244.0.2", pod.name]].concat(
        (pod.spec.hostAliases || []).flatMap((a) => (a.hostnames || []).map((n) => [a.ip, n])),
      ),
      resolv: `search ${pod.ns}.svc.cluster.local svc.cluster.local cluster.local\nnameserver 10.96.0.10\noptions ndots:5\n`,
      readOnly: !!(c.securityContext || {}).readOnlyRootFilesystem,
      created: at,
      procs: () =>
        box.job && box.job.server ? box.job.server.procs : [[h.account(user || "root") || "root", argv.join(" ")]],
      since: () => at,
      job: () => box.job,
      end: (code) => Object.assign(box.job, { code, ms: world.now() - box.from }),
      room: () => U.mem(((c.resources || {}).limits || {}).memory) * 1048576,
      full: () => (box.full = true),
    }));
    if (cl.openshift) enroll(h, user);
    if (!h.vfs.exists(workdir)) h.vfs.mkdirp(workdir);
    // the containers of a pod share its network: the first one holds the sockets
    const [first] = pod.spec.containers;
    if (first.name !== c.name) h.net = all[first.name] ? all[first.name].h : null;
    else
      for (const [name, b] of Object.entries(all))
        if (name !== c.name && b.h && b.h.net) {
          h.listen.push(...b.h.net.listen.filter((l) => l.at === b.h));
          b.h.net = h;
        }
    const entry = c.command ? filled(c.command, env) : conf.entry;
    const cmd = c.args ? filled(c.args, env) : c.command ? [] : conf.cmd;
    argv = IG.inside.commandLine(v.meta, h, entry, cmd);
    box.no = argv.length
      ? h.refuses(argv[0], h.account(user || "root") || "root", workdir, env.PATH)
      : { code: 128, text: "no command specified" };
    if (box.no) return box;
    box.run = (from, log) =>
      IG.processOf(world, h, argv, { at: from, user, cwd: workdir, log, stdin: pod.input, tty: !!c.tty, again: !!old });
    // kubectl run -it … -- sh: the terminal reads what is typed, the program goes on until then
    if (c.stdin && c.tty && IG.inside.reads(argv)) box.job = { ms: Infinity, code: 0, typed: true, argv };
    else box.job = box.run(at, box.log);
    if (!old) box.log.push(...pod.access.map((l) => ({ at: l.at, text: l.text + "\n" }))); // what was answered before
    return box;
  }
  /* An init container that waits for something (until nc -z db 5432; do sleep 1; done): its loop ran while the clock of
   * the lab stood still, so it is asked again how it goes on from now. */
  function lookAgain(box, now) {
    if (now <= box.looked) return;
    box.looked = now;
    const log = [];
    const job = box.run(now, log);
    if (job.ms === Infinity) return;
    box.log = box.log.filter((l) => l.at < now).concat(log);
    Object.assign(box, { job, from: now });
  }
  /** A program that ends at once, again and again, `age` ms after its pod was made: {n (restarts), from, to (its last
   * run)}. The kubelet waits 10 s, 20 s, 40 s … and at most five minutes. */
  IG.crashLoop = (age) => {
    const RUN = 500;
    const wait = (n) => (n ? Math.min(LONGEST, WAIT * 2 ** (n - 1)) : FIRST_WAIT);
    let n = 0;
    let from = START;
    while (from + RUN + wait(n) <= age && wait(n) < LONGEST) from += RUN + wait(n++);
    if (wait(n) === LONGEST) {
      const more = Math.max(0, Math.floor((age - from) / (RUN + LONGEST)));
      n += more;
      from += more * (RUN + LONGEST);
    }
    return { n, from, to: Math.min(from + RUN, Math.max(from, age)) };
  };
  /** The part of a cluster (sim/k8s.js) that knows what is inside of the pods. */
  IG.PodBoxes = class extends /** @type {any} */ (Object) {
    /** The kernel of a node: what runs in its pods sees it too. */
    kernelOf(name) {
      const { host } = this.nodes.find((n) => n.name === name) || {};
      const machine = this.world.hosts[host];
      if (machine) return machine.kernel;
      return this.openshift
        ? "5.14.0-427.13.1.el9_4.x86_64"
        : this.flavor === "eks"
          ? "6.1.109-118.189.amzn2023.x86_64"
          : "5.15.0-1066-aws";
    }
    /** The user that a container runs as: "1000:0", or "" for the one of the image. */
    userOf(pod, c, meta) {
      const s = Object.assign({}, pod.spec.securityContext, c.securityContext);
      if (s.runAsUser !== undefined) return `${s.runAsUser}:${s.runAsGroup ?? 0}`;
      const sa = pod.spec.serviceAccountName || "default";
      if (this.openshift && !this.anyuid.has(`${pod.ns}/${sa}`)) return `${projectUser(pod.ns)}:0`;
      const { user } = IG.inside.config(meta);
      return user === "root" ? "" : user;
    }
    /** Why a volume cannot be there: the message of the kubelet, or null. */
    volumeProblem(pod) {
      for (const v of pod.spec.volumes || []) {
        const { missing } = isText(v) ? texts(this, pod, v) : {};
        if (missing) return `MountVolume.SetUp failed for volume "${v.name}" : ${missing}`;
      }
      return null;
    }
    initsOf(pod) {
      return initsOf(pod);
    }
    mainsOf(pod) {
      return mainsOf(pod);
    }
    /** A container with its program: {h (its small host), job, no (why the program does not start), at, n (restarts)}. */
    boxOf(pod, c, v, init) {
      const now = this.world.now();
      let box = kept(BOXES, pod)[c.name] || launch(this, pod, c, v, beginOf(pod, c, init, now), null);
      if (!box.job) return box; // refused, or it is just being started and asks for itself
      if (init && box.job.ms === Infinity) lookAgain(box, now);
      for (let turn = 0; box.job; turn++) {
        const end = endOf(box, now);
        if (now < end || !comesBack(pod, codeOf(box.job), init)) break;
        const wait = box.n ? Math.min(LONGEST, WAIT * 2 ** (box.n - 1)) : FIRST_WAIT;
        let next = end + wait;
        if (now < next) {
          // what the program reads has been changed: the visitor need not wait for its next turn
          if (box.reads === readsOf(this, pod, v)) break;
          next = now;
        } else if (turn > 12) {
          // it has been failing for long: the same again and again until now
          const round = LONGEST + Math.max(0, end - box.at);
          const n = Math.floor((now - next) / round);
          next += n * round;
          box.n += n;
        }
        box = launch(this, pod, c, v, next, box);
      }
      for (const m of c.volumeMounts || []) storeNamed(this, pod, m.name); // a change of a ConfigMap arrives
      return box;
    }
    /** What becomes of a program that the spec or the image brings itself: as IG.runtime.evaluate answers. Null: the
     * image is one of the lab, and nobody has looked inside yet. */
    programRuns(pod, c, v, init) {
      const own =
        init ||
        c.command ||
        c.args ||
        c.tty ||
        v.meta.files ||
        v.meta.snap ||
        (c.volumeMounts && v.meta.kind === "web") ||
        kept(BOXES, pod)[c.name];
      if (!own) return null;
      const box = this.boxOf(pod, c, v, init);
      const { job, no } = box;
      if (no)
        return {
          ok: false,
          box,
          exitCode: no.code === 127 ? 127 : 128,
          reason: "RunContainerError",
          message: `failed to create containerd task: failed to create shim task: OCI runtime create failed: runc create failed: unable to start container process: ${no.text}: unknown`,
        };
      if (!job) return { ok: true, box, port: null };
      const now = this.world.now();
      if (now >= endOf(box, now) || ((pod.owner || now < box.at) && job.ms < QUICK)) {
        const end = (box.end = endingOf(box, now));
        return { ok: false, box, completed: !end.exitCode, exitCode: end.exitCode, reason: end.reason };
      }
      const mine = (box.h.net || box.h).sockets().find((s) => s.at === box.h);
      return { ok: true, box, port: mine ? mine.port : null };
    }
    /** The small host of a running container, or null. */
    insideOf(pod, name) {
      const box = this.boxAt(pod, name);
      return box && box.h;
    }
    /** The container of a pod with its program (boxOf), while that runs. */
    boxAt(pod, name) {
      const list = mainsOf(pod);
      const { containers } = this.containerVerdict(pod);
      const at = Math.max(
        list.findIndex((c) => c.name === name),
        0,
      );
      if (!containers[at] || containers[at].state !== "running") return null;
      if (at && containers[0].state === "running") this.boxOf(pod, list[0], containers[0]);
      return this.boxOf(pod, list[at], containers[at]);
    }
    /** Who answers a connection to a port of the pod: {h, port, sock}, or null. */
    socketOf(pod, port, own) {
      for (const c of mainsOf(pod)) {
        const h = this.insideOf(pod, c.name);
        const net = h && (h.net || h);
        const sock =
          net &&
          net
            .sockets()
            .find((s) => s.port === port && s.proto.startsWith("tcp") && (own || !/^(127\.|\[?::1)/.test(s.addr)));
        if (sock) return { h: sock.at || net, port, sock };
      }
      return null;
    }
    /** Who answers a TCP connection from a pod: as World.peer says it, or null for a name outside of the cluster. */
    peer(name, port, from) {
      const me = this.pods.find((p) => p.ns === from.ns && p.name === from.pod);
      const src = (me && me.ip) || "10.244.0.1";
      const to = (pod, p, ip, own) => {
        const hit = pod && (own || this.podStatus(pod).display === "Running") && this.socketOf(pod, p, own);
        return hit ? Object.assign({ ip, src: own ? "127.0.0.1" : src }, hit) : { why: "refused", ip };
      };
      if (/^(localhost|127(\.\d+){3}|0\.0\.0\.0|\[?::1\]?)$/.test(name)) return to(me, port, "127.0.0.1", true);
      const svc = this.dnsLookup(name, from.ns) || this.list("Service").find((s) => s.spec.clusterIP === name);
      if (svc) {
        const ip = svc.spec.clusterIP;
        const sp = (svc.spec.ports || []).find((p) => p.port === port);
        const eps = sp ? this.endpoints(svc) : [];
        if (!eps.length) return { why: "refused", ip };
        const { pod } = eps[this.rr++ % eps.length];
        return to(pod, this.targetFor(pod, sp.targetPort ?? sp.port), ip);
      }
      const pod = this.pods.find((p) => p.ip === name);
      if (pod) return to(pod, port, name);
      if (/\.svc(\.cluster\.local)?$/.test(name)) return { why: "name" };
      return null;
    }
    fieldOf(pod, ref) {
      return fieldOf(pod, ref);
    }
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
