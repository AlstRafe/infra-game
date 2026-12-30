/* crictl: the containers of a node as its engine (containerd or CRI-O) knows them. It asks the engine and not the API
 * server, so it also answers where kubectl does not. The words are those of crictl v1.37. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const { Stop, tabbed } = IG.dockerCli;
  const { duration, size } = IG.docker;
  const VERSION = "v1.37.0";
  /** The options of a command: short/long, a colon where a value follows. */
  const OPTIONS = {
    exec: "e/env: i/interactive s/sync timeout: t/tty r/transport:",
    images: "digests f/filter: no-trunc o/output: q/quiet v/verbose",
    inspect: "name: o/output: q/quiet template:",
    inspectp: "name: o/output: q/quiet template:",
    logs: "f/follow limit-bytes: p/previous since: s/stream: tail: t/timestamps",
    pods: "id: label: n/last: l/latest name: namespace: no-trunc o/output: q/quiet s/state: v/verbose",
    ps: "a/all id: image: label: n/last: l/latest name: namespace: no-trunc o/output: p/pod: q/quiet r/resolve-image-path s/state: v/verbose",
    pull: "a/annotation: auth: creds:",
    rm: "a/all f/force",
    rmi: "a/all q/prune",
    stats: "a/all id: label: o/output: p/pod: w/watch",
    stop: "a/all t/timeout:",
    version: "",
  };
  const ALIAS = { image: "images", img: "images" };
  /** What the real one has too. */
  const OTHERS =
    /^(attach|checkpoint|completion|config|create|events?|imagefsinfo|info|inspecti|metricdescs|metricsp|port-forward|rmp|run|runp|runtime-config|start|statsp|stopp|update|update-runtime-config)$/;
  const HELP = `NAME:
   crictl - client for CRI

USAGE:
   crictl [global options] command [command options]

VERSION:
   ${VERSION}

COMMANDS:
   exec                Run a command in a running container
   images, image, img  List images
   inspect             Display the status of one or more containers
   inspectp            Display the status of one or more pods
   logs                Fetch the logs of a container
   pods                List pods
   ps                  List containers
   pull                Pull an image from a registry
   rm                  Remove one or more containers
   rmi                 Remove one or more images
   stats               List container(s) resource usage statistics
   stop                Stop one or more running containers
   version             Display runtime version information
   help, h             Shows a list of commands or help for one command
`;
  const quoted = (s) => JSON.stringify(String(s));
  const short = (id) => id.replace(/^sha256:/, "").slice(0, 13);
  const wide = (rows) => tabbed(rows, 20).replace(/ +$/gm, "");
  const stop = (text, code = 1) => {
    throw new Stop(text, code);
  };
  /** The time as the engine writes it. */
  const iso = (ms) => (ms ? new Date(ms).toISOString().replace("Z", "000000Z") : "0001-01-01T00:00:00Z");

  /** The whole ID of an image, as `docker images` shows its beginning. */
  function imageOf(w, ref) {
    const p = IG.images.parse(ref);
    const name = `${p.host ? "" : "docker.io/"}${p.host || p.name.includes("/") ? "" : "library/"}${p.host ? p.host + "/" : ""}${p.name}`;
    const id = IG.images.id(p.host ? p.full : p.short);
    const { meta } = w.lookupImage(ref);
    return {
      name,
      tag: p.tag || "<none>",
      id: id + U.hex("sha" + id, 64 - id.length),
      digest: `sha256:${U.hex("digest" + ref, 64)}`,
      bytes: IG.images.packed(ref, meta),
    };
  }

  class Crictl {
    constructor(ctx, cl, node, crio) {
      this.ctx = ctx;
      this.w = ctx.world;
      this.cl = cl;
      this.node = node;
      this.crio = crio;
    }
    /** A line of its log: short on a terminal. */
    log(text, level = "error") {
      const { term } = this.ctx.io.fd[2] || {};
      this.ctx.err(
        term
          ? `${level === "error" ? "ERRO" : "WARN"}[0000] ${text}\n`
          : `time="${new Date(this.w.now()).toISOString().replace(/\.\d+/, "")}" level=${level} msg=${quoted(text)}\n`,
      );
    }
    fail(text) {
      this.log(text);
      stop("");
    }
    /** What the library for the engine writes before the error itself. */
    klog(level, at, text) {
      const now = this.w.now();
      const us = String(U.hash(text + now) % 1e6).padStart(6, "0");
      const pid = String(2000 + (U.hash(at + now) % 30000)).padStart(7);
      this.ctx.err(`${level}${IG.strftime("%m%d %T", now)}.${us} ${pid} ${at}] ${text}\n`);
    }
    pods() {
      return this.cl
        .everyPod()
        .filter((p) => p.node === this.node.name)
        .map((pod) => ({ pod, o: this.cl.podObject(pod), id: U.hex(pod.uid + "sandbox", 64), at: pod.createdAt }))
        .sort((a, b) => b.at - a.at);
    }
    /** The containers that run, and the last one that has ended of each: the kubelet clears the older ones away. */
    containers() {
      const out = [];
      for (const { pod, o, id: sandbox } of this.pods()) {
        const { status } = o;
        for (const s of (status.initContainerStatuses || []).concat(
          status.containerStatuses || [],
          status.ephemeralContainerStatuses || [],
        )) {
          const waits = !!s.state.waiting;
          for (const [state, n] of [
            [s.state, s.restartCount],
            [s.lastState || {}, waits ? s.restartCount : s.restartCount - 1],
          ]) {
            const t = state.running || state.terminated;
            if (!t) continue;
            const image = imageOf(this.w, s.image);
            out.push({
              pod,
              sandbox,
              name: s.name,
              n,
              image,
              ref: s.imageID,
              id: (t.containerID || s.containerID || "").replace(/^.*:\/\//, ""),
              runs: !!state.running,
              at: Date.parse(t.startedAt),
              end: t.finishedAt ? Date.parse(t.finishedAt) : 0,
              code: t.exitCode || 0,
              reason: t.reason || "",
              user: s.user,
              latest: state === s.state || waits,
            });
          }
        }
      }
      return out.sort((a, b) => b.at - a.at);
    }
    container(word, doing = "") {
      if (!word) return this.fail("ID cannot be empty");
      const c = this.containers().find((x) => x.id.startsWith(word));
      if (c) return c;
      const why = `rpc error: code = NotFound desc = an error occurred when try to find container "${word}": not found`;
      this.klog(
        "E",
        "remote_runtime.go:657",
        `"ContainerStatus from runtime service failed" err=${quoted(why)} containerID=${quoted(word)}`,
      );
      return this.fail(doing + why);
    }
    ago(at) {
      return `${duration(this.w.now() - at)} ago`;
    }
    /** Answers --output json and yaml. */
    shown(o, f) {
      return f.output === "yaml"
        ? IG.kubePrint.yaml(o)
        : JSON.stringify(o, null, 2).replace(/[<>&]/g, (ch) => "\\u00" + ch.charCodeAt(0).toString(16)) + "\n";
    }
  }
  /** What -o, --name and the other filters of ps and pods leave. */
  function filtered(x, list, f, nameOf, spaceOf) {
    const test = (text) => {
      try {
        return new RegExp(text);
      } catch (e) {
        return x.fail(`invalid regular expression: ${text}`);
      }
    };
    if (f.name) list = list.filter((c) => test(f.name).test(nameOf(c)));
    if (f.namespace) list = list.filter((c) => test(f.namespace).test(spaceOf(c)));
    if (f.id) list = list.filter((c) => c.id.startsWith(f.id));
    const last = f.latest ? 1 : Number(f.last) || 0;
    return last ? list.slice(0, last) : list;
  }

  const COMMANDS = {
    ps(x, f) {
      const states = { created: () => false, running: (c) => c.runs, exited: (c) => !c.runs, unknown: () => false };
      if (f.state && !states[f.state.toLowerCase()])
        x.fail("listing containers: list containers: --state should be one of created, running, exited or unknown");
      let list = x.containers();
      if (f.state) list = list.filter(states[f.state.toLowerCase()]);
      else if (!f.all && !f.latest && !f.last) list = list.filter((c) => c.runs);
      if (f.pod) list = list.filter((c) => c.sandbox.startsWith(f.pod));
      if (f.image)
        list = list.filter((c) => c.image.id.startsWith(f.image) || `${c.image.name}:${c.image.tag}`.endsWith(f.image));
      list = filtered(
        x,
        list,
        f,
        (c) => c.name,
        (c) => c.pod.ns,
      );
      if (f.quiet) return list.map((c) => c.id + "\n").join("");
      const named = (c) => (f["resolve-image-path"] ? `${c.image.name}:${c.image.tag}` : short(c.image.id));
      if (f.output && f.output !== "table")
        return x.shown(
          {
            containers: list.map((c) => ({
              id: c.id,
              podSandboxId: c.sandbox,
              metadata: { name: c.name, attempt: c.n },
              image: { image: `sha256:${c.image.id}`, annotations: {}, userSpecifiedImage: "", runtimeHandler: "" },
              imageRef: `sha256:${c.image.id}`,
              state: c.runs ? "CONTAINER_RUNNING" : "CONTAINER_EXITED",
              createdAt: `${c.at}000000`,
              labels: labelsOf(c),
              annotations: {},
              imageId: `sha256:${c.image.id}`,
            })),
          },
          f,
        );
      return wide(
        [["CONTAINER", "IMAGE", "CREATED", "STATE", "NAME", "ATTEMPT", "POD ID", "POD", "NAMESPACE"]].concat(
          list.map((c) => [
            f["no-trunc"] ? c.id : short(c.id),
            f["no-trunc"] && !f["resolve-image-path"] ? `sha256:${c.image.id}` : named(c),
            x.ago(c.at),
            c.runs ? "Running" : "Exited",
            c.name,
            String(c.n),
            f["no-trunc"] ? c.sandbox : short(c.sandbox),
            c.pod.name,
            c.pod.ns,
          ]),
        ),
      );
    },
    pods(x, f) {
      if (f.state && !/^(ready|notready)$/i.test(f.state))
        x.fail("listing pod sandboxes: list pod sandboxes: --state should be ready or notready");
      let list = x.pods();
      if (f.state) list = /^notready$/i.test(f.state) ? [] : list;
      list = filtered(
        x,
        list,
        f,
        (p) => p.pod.name,
        (p) => p.pod.ns,
      );
      if (f.quiet) return list.map((p) => p.id + "\n").join("");
      if (f.output && f.output !== "table") return x.shown({ items: list.map((p) => sandboxOf(p)) }, f);
      return wide(
        [["POD ID", "CREATED", "STATE", "NAME", "NAMESPACE", "ATTEMPT", "RUNTIME"]].concat(
          list.map((p) => [
            f["no-trunc"] ? p.id : short(p.id),
            x.ago(p.at),
            "Ready",
            p.pod.name,
            p.pod.ns,
            "0",
            "(default)",
          ]),
        ),
      );
    },
    images(x, f) {
      const refs = new Set(
        Object.keys(x.node.images || {}).concat(x.containers().map((c) => c.image.name + ":" + c.image.tag)),
      );
      const pause = {
        name: "registry.k8s.io/pause",
        tag: "3.10.2",
        id: U.hex("pause:3.10.2", 64),
        digest: `sha256:${U.hex("digest pause:3.10.2", 64)}`,
        bytes: 320448,
      };
      const all = new Map([["pause", pause]]);
      for (const ref of refs) {
        const i = imageOf(x.w, ref);
        all.set(`${i.name}:${i.tag}`, i);
      }
      const list = [...all.values()].sort((a, b) => (`${a.name}:${a.tag}` < `${b.name}:${b.tag}` ? -1 : 1));
      if (f.quiet) return list.map((i) => `sha256:${i.id}\n`).join("");
      if (f.output && f.output !== "table")
        return x.shown(
          {
            images: list.map((i) => ({
              id: `sha256:${i.id}`,
              repoTags: [`${i.name}:${i.tag}`],
              repoDigests: [`${i.name}@${i.digest}`],
              size: String(i.bytes),
              username: "",
              pinned: i === pause,
            })),
          },
          f,
        );
      const id = (i) => (f["no-trunc"] ? `sha256:${i.id}` : short(i.id));
      return wide(
        [["IMAGE", "TAG"].concat(f.digests ? ["DIGEST"] : [], "IMAGE ID", "SIZE")].concat(
          list.map((i) => [i.name, i.tag].concat(f.digests ? [i.digest.slice(7, 20)] : [], id(i), size(i.bytes))),
        ),
      );
    },
    logs(x, f, [word]) {
      const c = x.container(word);
      const { lines = [] } = x.cl.podLogs(c.pod, c.name, !c.latest || !!f.previous);
      const text = (l) => (f.timestamps ? iso(l.at) + " " : "") + l.text;
      const n = f.tail === undefined ? -1 : Number(f.tail);
      const out = (n >= 0 ? lines.slice(lines.length - Math.min(n, lines.length)) : lines).map(text).join("");
      return f.follow && c.runs ? { stdout: out, endless: true } : out;
    },
    exec(x, f, [word, ...argv]) {
      const { ctx } = x;
      if (!word || !argv.length)
        stop(
          "NAME:\n   crictl exec - Run a command in a running container\n\nUSAGE:\n   crictl exec [command options] [CONTAINER-ID] COMMAND [ARG...]",
        );
      const c = x.container(word, "execing command in container " + word + ": ");
      const failed = (why) => x.fail(`execing command in container ${c.id}: ${why}`);
      if (f.tty && f.interactive && !ctx.io.stdin.tty) failed("input is not a terminal");
      const box = c.runs && x.cl.insideOf(c.pod, c.name);
      if (!box)
        return failed(
          "rpc error: code = Unknown desc = failed to exec in container: container is in CONTAINER_EXITED state",
        );
      const user = box.account(box.inside.user || "root") || "root";
      const cwd = box.inside.workdir;
      const no = box.refuses(argv[0], user, cwd, box.inside.env.PATH);
      if (no)
        failed(
          `Internal error occurred: error executing command in container: failed to exec in container: failed to start exec "${U.hex(c.id + argv.join(" "), 64)}": OCI runtime exec failed: exec failed: unable to start container process: ${no.text}`,
        );
      const code = ctx.shell.execIn(box, argv, ctx.io, {
        user,
        cwd,
        tty: !!f.tty,
        input: f.interactive,
        onExit: (code) =>
          void (code && x.log(`execing command in container ${c.id}: command terminated with exit code ${code}`)),
        say: () =>
          ctx.err(
            IG.t("ℹ 中で続けてコマンドを打つには -it の両方が要ります: {0}\n", {
              0: `crictl exec -it ${short(c.id)} ${argv[0]}`,
            }),
          ),
      });
      return { stdout: "", code: code ? 1 : 0 };
    },
    inspect(x, f, words) {
      const list = words.length
        ? words.map((w) => x.container(w, "get the status of containers: get container status: "))
        : x.containers();
      const all = list.map((c) => {
        const { spec } = c.pod;
        const own = (spec.initContainers || []).concat(spec.containers, spec.ephemeralContainers || []);
        const { limits = {}, requests = {} } = (own.find((k) => k.name === c.name) || {}).resources || {};
        const cpu = (n) => Math.round(U.cpu(n) * 1000);
        return {
          info: { pid: c.runs ? 2000 + (U.hash(c.id) % 28000) : 0, sandboxID: c.sandbox },
          status: {
            annotations: { "io.kubernetes.container.restartCount": String(c.n) },
            createdAt: iso(c.at),
            exitCode: c.code,
            finishedAt: iso(c.end),
            id: c.id,
            image: {
              annotations: {},
              image: `${c.image.name}:${c.image.tag}`,
              runtimeHandler: "",
              userSpecifiedImage: "",
            },
            imageId: `sha256:${c.image.id}`,
            imageRef: c.ref,
            labels: labelsOf(c),
            logPath: `/var/log/pods/${c.pod.ns}_${c.pod.name}_${c.pod.uid}/${c.name}/${c.n}.log`,
            message: "",
            metadata: { attempt: c.n, name: c.name },
            reason: c.reason,
            resources: {
              linux: {
                cpuQuota: limits.cpu ? String(cpu(limits.cpu) * 100) : "0",
                cpuShares: String(Math.max(2, Math.floor(((requests.cpu ? cpu(requests.cpu) : 0) * 1024) / 1000))),
                memoryLimitInBytes: limits.memory ? String(U.mem(limits.memory)) : "0",
              },
            },
            startedAt: iso(c.at),
            state: c.runs ? "CONTAINER_RUNNING" : "CONTAINER_EXITED",
          },
        };
      });
      return x.shown(words.length === 1 ? all[0] : all, f);
    },
    inspectp(x, f, words) {
      const pods = x.pods();
      const list = words.length
        ? words.map(
            (w) =>
              pods.find((p) => p.id.startsWith(w)) ||
              x.fail(
                `getting the status of the pod sandbox ${quoted(w)}: rpc error: code = NotFound desc = an error occurred when try to find sandbox: not found`,
              ),
          )
        : pods;
      const all = list.map((p) => {
        const { labels, annotations, metadata, id, state } = sandboxOf(p);
        return {
          info: { image: "registry.k8s.io/pause:3.10.2" },
          status: {
            annotations,
            createdAt: iso(p.at),
            id,
            labels,
            linux: {
              namespaces: {
                options: { ipc: "POD", network: p.pod.spec.hostNetwork ? "NODE" : "POD", pid: "CONTAINER" },
              },
            },
            metadata,
            network: { additionalIps: [], ip: p.o.status.podIP || "" },
            runtimeHandler: "",
            state,
          },
        };
      });
      return x.shown(words.length === 1 ? all[0] : all, f);
    },
    stats(x, f, [word]) {
      const loads = x.cl.loads();
      const list = x
        .containers()
        .filter((c) => c.runs && (!word || c.id.startsWith(word)) && (!f.id || c.id.startsWith(f.id)))
        .filter((c) => !f.pod || c.sandbox.startsWith(f.pod))
        .sort((a, b) => (a.id < b.id ? -1 : 1));
      return wide(
        [["CONTAINER", "NAME", "CPU %", "MEM", "DISK", "INODES", "SWAP"]].concat(
          list.map((c) => {
            const all = x.cl.usageOf(c.pod, loads) || { cpu: 0, mem: 0 };
            const n = x.cl.mainsOf(c.pod).length;
            const files = 12 + (U.hash(c.id) % 30);
            return [
              short(c.id),
              c.name,
              (all.cpu / n / 10).toFixed(2),
              size((all.mem / n) * 1048576, 4),
              size(4096 * files, 4),
              String(files),
              "0B",
            ];
          }),
        ),
      );
    },
    stop(x, f, words) {
      if (!words.length && !f.all) stop("you must specify at least one CONTAINER-ID or use --all");
      const list = f.all
        ? x.containers().filter((c) => c.runs)
        : words.map((w) => ({ word: w, c: x.containers().find((c) => c.id.startsWith(w)) }));
      let out = "";
      for (const one of list) {
        const c = f.all ? one : one.c;
        if (c && c.runs) x.cl.renew(c.pod, c.name); // the kubelet starts another one
        out += (f.all ? short(one.id) : one.word) + "\n";
      }
      x.w.reconcile();
      return out;
    },
    rm(x, f, words) {
      if (!words.length && !f.all) stop("you must specify at least one CONTAINER-ID or use --all");
      const list = words.map((w) => ({ w, c: x.container(w, `getting container status ${quoted(w)}: `) }));
      for (const { c } of list)
        if (c.runs && !f.force) x.fail(`container ${quoted(c.id)} is running, please stop it first`);
      return list.map(({ w }) => w + "\n").join("");
    },
    pull(x, f, [ref]) {
      if (!ref) x.fail("image name cannot be empty");
      const r = x.w.pullImage(ref);
      if (!r.ok) {
        const why = /^rpc error/.test(r.error) ? r.error : `rpc error: code = Unknown desc = ${r.error}`;
        x.klog(
          "E",
          "remote_image.go:334",
          `"PullImage from image service failed" err=${quoted(why)} image=${quoted(ref)}`,
        );
        x.fail(`pulling image: ${why.replace(/^rpc error: code = Unknown desc = /, "")}`);
      }
      x.node.images = Object.assign({}, x.node.images, { [ref]: { at: x.w.now() } });
      return `Image is up to date for sha256:${imageOf(x.w, ref).id}\n`;
    },
    rmi(x, f, words) {
      if (!words.length && !f.all && !f.prune)
        stop(
          "NAME:\n   crictl rmi - Remove one or more images\n\nUSAGE:\n   crictl rmi [command options] IMAGE-ID [IMAGE-ID...]",
        );
      const used = new Set(x.containers().map((c) => c.image.id));
      const have = Object.keys(x.node.images || {}).map((ref) => ({ ref, i: imageOf(x.w, ref) }));
      const list = words.length
        ? words.map((w) => {
            const at = imageOf(x.w, w);
            const hit = have.find(({ i }) => i.id.startsWith(w.replace(/^sha256:/, "")) || i.id === at.id);
            return hit || x.fail(`no such image ${w}`);
          })
        : have.filter(({ i }) => f.all || !used.has(i.id));
      const left = Object.assign({}, x.node.images);
      for (const { ref } of list) delete left[ref];
      x.node.images = left;
      return list.map(({ i }) => `Deleted: ${i.name}:${i.tag}\n`).join("");
    },
    version: (x) =>
      `Version:  0.1.0\nRuntimeName:  ${x.crio ? "cri-o" : "containerd"}\nRuntimeVersion:  ${x.crio ? "1.36.4" : "v2.3.8"}\nRuntimeApiVersion:  v1\n`,
  };
  const labelsOf = (c) => ({
    "io.kubernetes.container.name": c.name,
    "io.kubernetes.pod.name": c.pod.name,
    "io.kubernetes.pod.namespace": c.pod.ns,
    "io.kubernetes.pod.uid": c.pod.uid,
  });
  const sandboxOf = ({ pod, o, id, at }) => ({
    id,
    metadata: { name: pod.name, uid: pod.uid, namespace: pod.ns, attempt: 0 },
    state: "SANDBOX_READY",
    createdAt: `${at}000000`,
    labels: Object.assign({}, o.metadata.labels, {
      "io.kubernetes.pod.name": pod.name,
      "io.kubernetes.pod.namespace": pod.ns,
      "io.kubernetes.pod.uid": pod.uid,
    }),
    annotations: Object.assign({}, o.metadata.annotations, {
      "kubernetes.io/config.seen": iso(at),
      "kubernetes.io/config.source": pod.system ? "file" : "api",
    }),
    runtimeHandler: "",
  });

  /** Reads options and words; the words of `crictl exec` that follow the container belong to its command. */
  function parsed(x, verb, words) {
    const known = OPTIONS[verb].split(" ").map((w) => {
      const [names, value] = w.split(":");
      const [a, b] = names.split("/");
      return { short: b ? a : "", long: b || a, value: value !== undefined };
    });
    const f = {};
    const pos = [];
    const wrong = (text) => {
      x.ctx.err(`Incorrect Usage: ${text}\n\n`);
      x.log(text);
      throw new Stop("");
    };
    for (let i = 0; i < words.length; i++) {
      const s = words[i];
      if (s[0] !== "-" || s === "-" || (verb === "exec" && pos.length)) {
        pos.push(s);
        continue;
      }
      const [, dashes, name, , value] = /^(--?)([^=]*)(=(.*))?$/s.exec(s);
      const one = known.find((o) => o.long === name || o.short === name);
      const each = one ? [one] : dashes === "-" ? [...name].map((ch) => known.find((o) => o.short === ch)) : [null];
      for (const o of each) {
        if (!o) throw wrong(`flag provided but not defined: -${name}`);
        if (!o.value) f[o.long] = value === undefined || value === "true";
        else if (value !== undefined) f[o.long] = value;
        else if (i + 1 < words.length) f[o.long] = words[++i];
        else throw wrong(`flag needs an argument: -${name}`);
      }
    }
    return { f, pos };
  }

  IG.commands.crictl = (argv, ctx) => {
    const h = ctx.host;
    const w = ctx.world;
    const args = argv.slice();
    let endpoint = "";
    while (args.length && args[0][0] === "-") {
      const [, name, , value] = /^--?([^=]*)(=(.*))?$/s.exec(args.shift());
      if (/^(version|v)$/.test(name)) return `crictl version ${VERSION}\n`;
      if (/^(help|h)$/.test(name)) return HELP;
      if (/^(debug|D|enable-tracing)$/.test(name)) continue;
      const v = value === undefined ? args.shift() || "" : value;
      if (/^(runtime-endpoint|r)$/.test(name)) endpoint = v;
    }
    const verb = ALIAS[args[0]] || args[0];
    if (!verb || /^(help|h)$/.test(verb)) return HELP;
    if (OTHERS.test(verb))
      return {
        stdout: "",
        stderr: IG.t("ℹ crictl {0} はこのシミュレータでは未対応です。", { 0: verb }) + "\n",
        code: 1,
      };
    if (!COMMANDS[verb]) return { stdout: "", stderr: `No help topic for '${verb}'\n`, code: 3 };
    const [cl, node] = Object.values(w.clusters)
      .flatMap((c) => c.nodes.map((n) => [c, n]))
      .find(([c, n]) => n.host === h.name || (c.machines || {})[n.name] === h) || [null, null];
    const crio = h.svcState("crio") !== "unknown" && h.pkgs.has("cri-o");
    const x = new Crictl(ctx, cl, node, crio);
    try {
      // sudo is needed, and a node of a cluster: elsewhere nothing answers at the socket
      const own = crio ? "unix:///var/run/crio/crio.sock" : "unix:///run/containerd/containerd.sock";
      const socket = endpoint || own;
      const there = !!cl && socket.replace("/var/run/", "/run/") === own.replace("/var/run/", "/run/");
      if (!there || ctx.user !== "root") {
        const at = socket.replace(/^unix:\/\//, "");
        const why = `connection error: desc = "transport: Error while dialing: dial unix ${at}: connect: ${there ? "permission denied" : "no such file or directory"}"`;
        x.klog(
          "W",
          "logging.go:55",
          `[core] [Channel #1 SubChannel #2] grpc: addrConn.createTransport failed to connect to {Addr: "${at}", ServerName: "localhost", }. Err: ${why}`,
        );
        x.fail(
          `validate service connection: validate CRI v1 runtime API for endpoint "${socket}": rpc error: code = Unavailable desc = ${why}`,
        );
      }
      const { f, pos } = parsed(x, verb, args.slice(1));
      return COMMANDS[verb](x, f, pos);
    } catch (e) {
      if (!(e instanceof Stop)) throw e;
      return { stdout: "", stderr: e.message ? e.message + "\n" : "", code: e.code || 1 };
    }
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
