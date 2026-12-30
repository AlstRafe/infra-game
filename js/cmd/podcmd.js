/* kubectl logs, exec, attach, run, cp, debug, port-forward and proxy, and oc rsh and oc debug: the commands that reach
 * into the containers of pods. What is in there and what runs comes from js/sim/pods.js. */
(function (IG) {
  "use strict";
  const { VFS } = IG;
  const U = IG.util;
  const { KINDS, selectorOf, selects } = IG.kinds;
  const { ApiError, refusal } = IG.k8s;
  const { nano, oops, pack, unpack } = IG.dockerCli;
  const M = IG.kubeMake;
  const { COMMANDS, allow, create, done, dryOf, no, objects, overridden, podsBehind, quoted, usage, watch } =
    IG.kubectl;

  /* ================================================================ which container */
  /** The containers of a pod as kubectl counts them: [{name, as}] */
  const boxesOf = (x, pod) =>
    (pod.spec.containers || [])
      .map((c) => ({ name: c.name, as: "" }))
      .concat(
        (pod.spec.initContainers || []).map((c) => ({ name: c.name, as: " (init)" })),
        x.cl.latesOf(pod).map((c) => ({ name: c.name, as: " (ephem)" })),
      );
  /** The container that a command means: -c, or the first one with a word about the others. */
  function containerOf(x, pod, name, refused = no) {
    const all = boxesOf(x, pod);
    const list = all.map((c) => c.name + c.as).join(", ");
    const has = (n) => all.some((c) => c.name === n);
    if (name) return has(name) ? name : refused(`container ${name} is not valid for pod ${pod.name} out of: ${list}`);
    const usual = (pod.annotations || {})["kubectl.kubernetes.io/default-container"];
    if (usual && has(usual)) return usual;
    if (all.length > 1 && !x.f.quiet) x.err(`Defaulted container "${all[0].name}" out of: ${list}\n`);
    return all[0].name;
  }
  const OVER = /^(Succeeded|Failed)$/;
  const phaseOf = (x, pod) => x.cl.podStatus(pod).phase;
  /** How long a command waits for a pod (--pod-running-timeout). */
  const ofRunning = (x, ms) => (x.f["pod-running-timeout"] === undefined ? ms : x.f["pod-running-timeout"]);
  /** The connection to a container goes through the API server and the node: may the user, and is there a node? */
  function upgrade(x, pod, sub, before = "") {
    try {
      allow(x, "create", KINDS.Pod, pod.ns, pod.name, sub);
    } catch (e) {
      no(`${before}unable to upgrade connection: ${e.why}`);
    }
    if (!pod.node) no(`${before}unable to upgrade connection: pod ${pod.name} does not have a host assigned`);
  }
  /** How a container stands now: {state: {is, …}, …} as lookAt() in js/sim/kubelive.js says it, or undefined. */
  function stateOf(x, pod, name) {
    const { look } = x.cl.podStatus(pod);
    return look ? look.inits.concat(look.mains, look.lates).find((s) => s.c.name === name) : undefined;
  }
  /** The small host of a container that runs, or null. */
  function boxAt(x, pod, name) {
    const s = pod.node ? stateOf(x, pod, name) : null;
    return s && s.state.is === "running" ? x.cl.boxAt(pod, name) : null;
  }
  const insideOf = (x, pod, name) => {
    const box = boxAt(x, pod, name);
    return box && box.h;
  };

  /* ================================================================ logs */
  const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/;
  /** What a container has printed from a time on. A mistake of the API server is thrown. */
  function linesOf(x, pod, name, previous) {
    const r = x.cl.podLogs(pod, name, previous);
    if (r.error)
      throw refusal("BadRequest", r.error.replace(/^Error from server \(BadRequest\): /, "").replace(/\n$/, ""));
    return r.lines;
  }
  COMMANDS.logs = (x) => {
    const { f, pos } = x;
    if (pos.length > 2 || (!pos.length && !f.selector))
      usage(
        x,
        "expected 'logs [-f] [-p] (POD | TYPE/NAME) [-c CONTAINER]'.\nPOD or TYPE/NAME is a required argument for the logs command",
      );
    if (pos.length === 1 && f.selector) usage(x, "only a selector (-l) or a POD name is allowed");
    const [target, word] = pos;
    const time = f["since-time"];
    if (time && !TIME.test(time))
      no(`parsing time ${quoted(time)} as "2006-01-02T15:04:05Z07:00": cannot parse ${quoted(time)} as "2006"`);
    const cl = x.connect(4);
    let pods;
    if (f.selector) {
      if (target) no("selectors and the all flag cannot be used when passing resource/name arguments");
      allow(x, "list", KINDS.Pod, x.ns);
      const sel = selectorOf(f.selector);
      pods = cl.everyPod().filter((p) => p.ns === x.ns && selects(sel, p.labels || {}));
      if (!pods.length) x.err(`No resources found in ${x.ns} namespace.\n`);
    } else
      try {
        ({ pods } = podsBehind(x, target, { what: "cannot get the logs from", ms: ofRunning(x, 20e3) }));
      } catch (e) {
        if (!(e instanceof ApiError) || e.reason !== "NotFound") throw e;
        no(`error from server (NotFound): ${e.why} in namespace ${quoted(x.ns)}`);
      }
    if (time && f.since) no("at most one of `sinceTime` or `sinceSeconds` may be specified");
    if (f.since < 0) no("--since must be greater than 0");
    if (f["limit-bytes"] < 0) no("--limit-bytes must be greater than 0");
    if (f.tail < -1) no("--tail must be greater than or equal to -1");
    const tail = f.tail === undefined ? (f.selector ? 10 : -1) : f.tail;
    const from = f.since ? x.now() - f.since : time ? Date.parse(time) : -Infinity;
    const everyPod = !!f["all-pods"] && !f.selector;
    if (!f.selector && !everyPod && pods.length > 1) x.err(`Found ${pods.length} pods, using pod/${pods[0].name}\n`);
    if (!f.selector && !everyPod) pods = pods.slice(0, 1);
    const prefix = f.prefix || everyPod;
    const parts = pods.flatMap((pod) =>
      (f["all-containers"]
        ? boxesOf(x, pod)
            .sort((a, b) => Number(b.as === " (init)") - Number(a.as === " (init)"))
            .map((c) => c.name)
        : [containerOf(x, pod, f.container || word)]
      ).map((name) => ({ pod, name, at: -Infinity })),
    );
    const most = f["max-log-requests"] === undefined ? 5 : f["max-log-requests"];
    if (f.follow && parts.length > most)
      no(
        `you are attempting to follow ${parts.length} log streams, but maximum allowed concurrency is ${most}, use --max-log-requests to increase the limit`,
      );
    const write = (part, lines) => {
      let text = lines.map((l) => (f.timestamps ? nano(l.at) + " " : "") + l.text.replace(/\n?$/, "\n")).join("");
      if (f["limit-bytes"]) text = text.slice(0, f["limit-bytes"]);
      if (prefix) text = text.replace(/^(?=.)/gm, `[pod/${part.pod.name}/${part.name}] `);
      x.say(text);
    };
    /** What is new in a part since the last time. */
    const fresh = (part) => {
      const now = x.now();
      const lines = linesOf(x, part.pod, part.name, f.previous).filter((l) => l.at > part.at && l.at <= now);
      part.at = now;
      return lines;
    };
    for (const part of parts)
      try {
        allow(x, "get", KINDS.Pod, part.pod.ns, part.pod.name, "log");
        const lines = fresh(part).filter((l) => l.at >= from);
        write(part, tail < 0 ? lines : tail ? lines.slice(-tail) : []);
      } catch (e) {
        if (!f["ignore-errors"] || !(e instanceof ApiError)) throw e;
        x.say(`error: ${e.why}\n`);
        part.lost = true;
      }
    if (!f.follow) return 0;
    return stream(x, parts, fresh, write);
  };
  /** Shows what containers print, until they end or until somebody would press Ctrl+C. */
  function stream(x, parts, fresh, write) {
    const runs = (p) => {
      const s = p.lost || !x.cl.podNamed(p.pod.ns, p.pod.name) ? null : stateOf(x, p.pod, p.name);
      return !!s && s.state.is === "running";
    };
    let on = parts.filter(runs);
    if (!on.length) return 0;
    watch(
      x,
      () => {
        let news = false;
        for (const p of on) {
          const lines = p.lost ? [] : fresh(p);
          write(p, lines);
          news = news || lines.length > 0;
        }
        on = on.filter(runs);
        return on.length ? news : "end";
      },
      { most: 60, quiet: 12 },
    );
    return 0;
  }

  /* ================================================================ exec, attach */
  const RECORDED =
    "All commands and output from this session will be recorded in container logs, including credentials and sensitive information passed through the command prompt.\n";
  const PROMPT = "If you don't see a command prompt, try pressing enter.\n";
  const NO_TTY = "Unable to use a TTY - input is not a terminal or the right kind of file\n";
  /** The words of the container engine about a program that it cannot start in a container. */
  const unstarted = (x, pod, argv, no1) =>
    `Internal error occurred: Internal error occurred: error executing command in container: failed to exec in container: failed to start exec "${U.hex(pod.uid + argv.join(" ") + x.now(), 64)}": OCI runtime exec failed: exec failed: unable to start container process: ${no1.text}`;
  /** Runs a program in a container that runs. o: {tty, input} */
  function enter(x, pod, name, argv, o) {
    const { sh, ctx } = x;
    const phase = phaseOf(x, pod);
    if (OVER.test(phase)) no(`cannot exec into a container in a completed pod; current phase is ${phase}`);
    const box = name && insideOf(x, pod, name);
    upgrade(x, pod, "exec");
    let { tty } = o;
    if (tty && !ctx.io.stdin.tty) {
      x.err(NO_TTY);
      tty = false;
    }
    if (!box) no(`unable to upgrade connection: container not found (${quoted(name)})`);
    const user = box.account(box.inside.user || "root") || "root";
    const cwd = box.inside.workdir;
    const no1 = box.refuses(argv[0], user, cwd, box.inside.env.PATH);
    const who = `${x.flavor} exec -it ${pod.name}${boxesOf(x, pod).length > 1 ? ` -c ${name}` : ""}`;
    if (no1) {
      const hint = no1.code === 127 && box.refusalHint(argv[0], `${who} -- sh`);
      no(unstarted(x, pod, argv, no1) + (hint ? `\nℹ ${hint}` : ""));
    }
    return sh.execIn(box, argv, ctx.io, {
      user,
      cwd,
      tty,
      input: o.input,
      onExit: (code) => void (code && x.err(`command terminated with exit code ${code}\n`)),
      say: () =>
        x.err(IG.t("ℹ 中で続けてコマンドを打つには -it の両方が要ります: {0}\n", { 0: `${who} -- ${argv[0]}` })),
    });
  }
  /** The pod of a command that takes a name or -f. */
  function podFrom(x, target) {
    x.connect();
    const files = (x.f.filename || []).length;
    const [i] = files ? found(objects(x, [], {})) : [];
    const { pods } = podsBehind(x, i ? `${i.K.plural}/${i.name}` : target, { ms: ofRunning(x, 60e3) });
    return pods[0];
  }
  const found = ({ items, errors }) => {
    if (errors.length) throw errors[0];
    return items;
  };
  COMMANDS.exec = (x) => {
    const { f, pos, rest, after } = x;
    const files = (f.filename || []).length;
    if (after === null && (pos.length > 1 || (pos.length && files)))
      usage(x, "exec [POD] [COMMAND] is not supported anymore. Use exec [POD] -- [COMMAND] instead");
    if (!pos.length && !files) no("pod, type/name or --filename must be specified");
    if (!rest.length) no("you must specify at least one command for the container");
    const pod = podFrom(x, pos[0]);
    const phase = phaseOf(x, pod);
    if (OVER.test(phase)) no(`cannot exec into a container in a completed pod; current phase is ${phase}`);
    return enter(x, pod, containerOf(x, pod, f.container), rest, { tty: f.tty && f.stdin, input: f.stdin });
  };
  COMMANDS.exec.rest = true;
  /** The main program of a pod that reads the terminal (kubectl run -it … -- sh). finish(code) when it has ended. */
  function takeOver(x, pod, name, finish) {
    const { cl, sh, ctx, w } = x;
    const { h, job, from } = cl.boxAt(pod, name);
    const { user, workdir } = h.inside;
    const o = {
      user: h.account(user || "root") || "root",
      cwd: workdir,
      tty: true,
      main: true,
      onExit(code) {
        Object.assign(job, { code, ms: w.now() - from });
        finish(code);
      },
    };
    if (IG.inside.isShell(job.argv)) {
      sh.enterInside(h, Object.assign(o, { shell: /bash$/.test(job.argv[0]) ? "bash" : "sh" }));
      return 0;
    }
    return sh.within(h, o, () => sh.invoke(job.argv, ctx.io)) || 0;
  }
  /** The last words of a session: how to come back to it. */
  function resume(x, pod, name) {
    const again = `'${x.flavor} attach ${pod.name} -c ${name} -i -t'`;
    if ((pod.spec.restartPolicy || "Always") !== "Always" || x.f.quiet) return "";
    return x.cl.latesOf(pod).some((c) => c.name === name)
      ? `Session ended, the ephemeral container will not be restarted but may be reattached using ${again} if it is still running\n`
      : `Session ended, resume using ${again} command when the pod is running\n`;
  }
  COMMANDS.attach = (x) => {
    const { f, pos, ctx } = x;
    const files = (f.filename || []).length;
    if (!pos.length && !files) no("at least 1 argument is required for attach");
    if (pos.length > 2)
      no(`expected POD, TYPE/NAME, or TYPE NAME, (at most 2 arguments) saw ${pos.length}: [${pos.join(" ")}]`);
    const pod = podFrom(x, pos.join("/"));
    const phase = phaseOf(x, pod);
    if (OVER.test(phase)) no(`cannot attach a container in a completed pod; current phase is ${phase}`);
    const name = containerOf(x, pod, f.container, (why) => no(`cannot attach to the container: ${why}`));
    const box = boxAt(x, pod, name);
    const { tty: open } = pod.spec.containers.concat(x.cl.latesOf(pod)).find((c) => c.name === name) || {};
    if (f.tty && f.stdin && !open && !f.quiet)
      x.err(`error: Unable to use a TTY - container ${name} did not allocate one\n`);
    else if (f.tty && f.stdin && !ctx.io.stdin.tty) x.err(NO_TTY);
    if (!f.quiet) x.err(RECORDED + PROMPT);
    upgrade(x, pod, "attach");
    if (!box) no(`unable to upgrade connection: container ${name} not found in pod ${pod.name}_${pod.ns}`);
    if (box.job && box.job.typed && f.stdin && f.tty && ctx.io.stdin.tty)
      return takeOver(x, pod, name, () => x.say(resume(x, pod, name)));
    return follows(x, pod, name);
  };
  /** Shows what a container prints from now on. */
  const follows = (x, pod, name, at = x.now()) =>
    stream(
      x,
      [{ pod, name, at }],
      (part) => {
        const now = x.now();
        const lines = linesOf(x, pod, name).filter((l) => l.at > part.at && l.at <= now);
        part.at = now;
        return lines;
      },
      (part, lines) => x.say(lines.map((l) => l.text.replace(/\n?$/, "\n")).join("")),
    );
  /** Waits until a container has begun, at most ms. Returns its state, or null; why(): what holds it up. */
  function begun(x, pod, name, ms) {
    return x.until(ms, () => {
      const s = pod.node ? stateOf(x, pod, name) : null;
      return s && s.state.is !== "waiting" ? s : null;
    });
  }
  const heldUp = (x, pod) => {
    const { display, message } = x.cl.podStatus(pod);
    return message ? `\nℹ ${display}: ${message}` : "";
  };
  /** The terminal or the output of a container that has just been made. finish(code): it has ended (null: it goes on).
   * Returns the exit code of the command. */
  function join(x, pod, name, s, finish) {
    const { f, ctx, cl } = x;
    const box = cl.boxAt(pod, name);
    const { tty } = s.c;
    if (tty && !ctx.io.stdin.tty) x.err(NO_TTY);
    // a program that is over already: only what it has printed
    if (s.state.is === "running" && !f.quiet) x.err(RECORDED + PROMPT);
    if (box && box.job && box.job.typed && ctx.io.stdin.tty)
      return takeOver(x, pod, name, (code) => {
        x.say(resume(x, pod, name));
        finish(code);
      });
    const shown = () => {
      const { lines = [] } = cl.podLogs(pod, name);
      return lines;
    };
    if (s.state.is === "running" && box && box.job && box.job.ms === Infinity) {
      const now = x.now();
      for (const l of shown()) if (l.at <= now) x.say(l.text.replace(/\n?$/, "\n"));
      follows(x, pod, name, now);
      if (stateOf(x, pod, name).state.is === "running") {
        finish(null);
        return 0;
      }
    } else {
      const end = box && box.job ? cl.endOfBox(box) : x.now();
      if (x.sh.job) x.sh.pass(Math.max(0, end - x.now()));
      let at = -Infinity;
      for (;;) {
        const now = x.now();
        for (const l of shown()) if (l.at > at && l.at <= now) x.say(l.text.replace(/\n?$/, "\n"));
        at = now;
        if (now >= end) break;
        x.pass(Math.min(1000, end - now));
      }
    }
    const { state, last } = stateOf(x, pod, name) || s;
    const over = state.is === "terminated" ? state : last || { code: 0 };
    return finish(over.code || 0, over);
  }

  /* ================================================================ run */
  const IMAGE =
    /^((localhost|[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)*(:\d+)?|\[[a-fA-F0-9:]+\](:\d+)?)\/)?[a-z0-9]+((\.|_|__|-+)[a-z0-9]+)*(\/[a-z0-9]+((\.|_|__|-+)[a-z0-9]+)*)*(:\w[\w.-]{0,127})?(@[A-Za-z][A-Za-z0-9]*([-_+.][A-Za-z][A-Za-z0-9]*)*:[0-9a-fA-F]{32,})?$/;
  const PULLS = "Always, IfNotPresent, Never";
  COMMANDS.run = (x) => {
    const { f, pos } = x;
    const [name, ...more] = pos;
    if (!name) no("NAME is required for run");
    if (!f.image) no("--image is required");
    if (!IMAGE.test(f.image)) no(`invalid image name ${quoted(f.image)}: invalid reference format`);
    if (f.tty && !f.stdin) no("-i/--stdin is required for containers with -t/--tty=true");
    if (f.expose && !f.port) no("--port must be set when exposing a service");
    if (f.restart && !/^(Always|OnFailure|Never)$/.test(f.restart))
      no(`invalid restart policy: ${f.restart}, valid values are: Always, OnFailure, Never`);
    const attached = f.attach === undefined ? !!f.stdin : f.attach;
    if (f.rm && !attached) no("--rm should only be used for attached containers");
    x.dry = dryOf(x);
    if (attached && x.dry)
      no("--dry-run=[server|client] can't be used with attached containers options (--attach, --stdin, or --tty)");
    const pull = f["image-pull-policy"];
    if (pull && !PULLS.split(", ").includes(pull)) no(`invalid image pull policy: ${pull}, valid values are: ${PULLS}`);
    x.rest = more.concat(x.rest);
    const pod = overridden(x, M.pod(x, name));
    if (x.dry !== "client") x.connect(1);
    const show = (made) => done(x, made.K, made.o, "created", { own: x.dry === "client" });
    const made = create(x, pod);
    if (!attached) show(made);
    if (f.expose) {
      const service = {
        kind: "Service",
        apiVersion: "v1",
        metadata: { name },
        spec: {
          ports: [{ protocol: "TCP", port: Number(f.port), targetPort: Number(f.port) }],
          selector: made.o.metadata.labels,
        },
        status: { loadBalancer: {} },
      };
      const second = create(x, service);
      if (!attached) show(second);
    }
    if (!attached) return 0;
    return follow(x, x.cl.podNamed(made.o.metadata.namespace, made.o.metadata.name));
  };
  COMMANDS.run.rest = true;
  /** kubectl run -i and -it: with the output of the pod, or with a shell in it, until it ends. */
  function follow(x, pod) {
    const { f, cl, ctx } = x;
    const { name } = pod.spec.containers[0];
    if (f.stdin && !ctx.io.stdin.tty) pod.input = ctx.stdin;
    const never = pod.spec.restartPolicy === "Never";
    const drop = () => {
      if (!f.rm) return;
      cl.remove("Pod", pod.ns, pod.name);
      if (!f.quiet) x.say(`pod "${pod.name}" deleted from ${pod.ns} namespace\n`);
    };
    const s = begun(x, pod, name, ofRunning(x, 60e3));
    if (!s || (s.state.reason === "StartError" && !never)) {
      const why = heldUp(x, pod);
      drop();
      no("timed out waiting for the condition" + why);
    }
    return join(x, pod, name, s, (code, end = {}) => {
      drop();
      if (!code || !never) return 0;
      x.err(
        `pod ${pod.ns}/${pod.name} terminated (${end.reason || "Error"})\n${end.message ? end.message + "\n" : ""}`,
      );
      return code;
    });
  }

  /* ================================================================ cp */
  COMMANDS.cp = (x) => {
    const { ctx, sh, f, pos } = x;
    if (pos.length !== 2) no("source and destination are required");
    // ns/pod:/path, pod:/path or a path here
    const place = (a) => {
      const at = a.indexOf(":");
      const [pod, ns, more] = a.slice(0, Math.max(at, 0)).split("/").reverse();
      if (at === 0 || more !== undefined) no("filespec must match the canonical format: [[namespace/]pod:]file/path");
      return at < 0 ? { ns: "", pod: "", path: a } : { ns, pod, path: a.slice(at + 1) };
    };
    const [from, to] = pos.map(place);
    if (from.pod && to.pod) no("one of src or dest must be a local file specification");
    if (!from.pod && !to.pod) no("one of src or dest must be a remote file specification");
    if (!from.path || !to.path) no("filepath can not be empty");
    const src = ctx.resolve(from.path);
    if (to.pod && !ctx.vfs.lexists(src)) no(`${from.path} doesn't exist in local filesystem`);
    const cl = x.connect();
    const there = from.pod ? from : to;
    const ns = there.ns || x.ns;
    allow(x, "get", KINDS.Pod, ns, there.pod);
    const pod = cl.podNamed(ns, there.pod);
    if (!pod) throw refusal("NotFound", `pods "${there.pod}" not found`);
    if (!pod.node) no(`unable to upgrade connection: pod ${pod.name} does not have a host assigned`);
    const phase = phaseOf(x, pod);
    if (OVER.test(phase)) no(`cannot exec into a container in a completed pod; current phase is ${phase}`);
    const name = containerOf(x, pod, f.container);
    upgrade(x, pod, "exec");
    const box = insideOf(x, pod, name);
    if (!box) no(`unable to upgrade connection: container not found (${quoted(name)})`);
    const user = box.account(box.inside.user || "root") || "root";
    const cwd = box.inside.workdir;
    const no1 = box.refuses("tar", user, cwd, box.inside.env.PATH);
    if (no1)
      no(
        `${unstarted(x, pod, ["tar"], no1)}\nℹ ${IG.t("kubectl cp はコンテナの中の tar を使います。tar の無いイメージでは使えません。")}`,
      );
    const busy = !!box.system.applets;
    const { vfs } = box;
    const failed = (text, code = busy ? 1 : 2) => {
      x.err(text + "\n");
      return oops(`command terminated with exit code ${code}`, code);
    };
    if (from.pod) {
      const at = VFS.norm(from.path, cwd);
      if (!vfs.lexists(at)) {
        x.err(
          IG.t("ℹ {0} はコンテナ {1} の中にありません（本物の kubectl cp は、何も言わずに終わります）。\n", {
            0: from.path,
            1: name,
          }),
        );
        return 0;
      }
      if (from.path[0] === "/")
        x.err(busy ? "tar: removing leading '/' from member names\n" : "tar: Removing leading `/' from member names\n");
      const real = vfs.real(at) || at;
      const target = ctx.resolve(to.path);
      const folder = vfs.isDir(real);
      if (!folder && ctx.vfs.isDir(target)) no(`open ${to.path}: is a directory`);
      if (!box.canRead(user, real))
        failed(
          `tar: ${from.path}: ${busy ? "" : "Cannot open: "}Permission denied${busy ? "\ntar: error exit delayed from previous errors" : "\ntar: Exiting with failure status due to previous errors"}`,
        );
      if (!ctx.vfs.isDir(VFS.parent(target))) ctx.vfs.mkdirp(VFS.parent(target), { owner: ctx.user });
      if (!sh.canWrite(target)) no(`open ${to.path}: permission denied`);
      if (folder && !ctx.vfs.isDir(target)) ctx.vfs.mkdirp(target, { owner: ctx.user });
      const entries = pack(vfs, real, folder ? "" : VFS.base(target));
      unpack(ctx.vfs, folder ? target : VFS.parent(target), entries, {
        owner: ctx.user,
        group: ctx.host.primaryGroup(ctx.user),
      });
      return 0;
    }
    if (!sh.canRead(src)) no(`open ${from.path}: permission denied`);
    let target = VFS.norm(to.path, cwd);
    if (vfs.isDir(target)) target = VFS.norm(VFS.base(src), target);
    const dir = VFS.parent(target);
    if (!vfs.isDir(dir))
      failed(
        busy
          ? `tar: can't change directory to '${dir}': No such file or directory`
          : `tar: ${dir}: Cannot open: No such file or directory\ntar: Error is not recoverable: exiting now`,
      );
    if (!box.canWriteFile(user, target)) {
      const why = box.refusal(target);
      failed(
        busy
          ? `tar: can't open '${VFS.base(target)}': ${why}`
          : `tar: ${VFS.base(target)}: Cannot open: ${why}\ntar: Exiting with failure status due to previous errors`,
      );
    }
    const real = ctx.vfs.real(src) || src;
    // root keeps the number of the owner, which has no name in there
    const uid = String((ctx.host.users[(ctx.vfs.nodes.get(real) || {}).owner] || { uid: 0 }).uid);
    const owner = user === "root" ? box.account(uid) || uid : user;
    unpack(vfs, dir, pack(ctx.vfs, real, VFS.base(target)), { owner, group: owner });
    return 0;
  };

  /* ================================================================ debug */
  /** What --profile gives the container. */
  const PROFILES = {
    general: { capabilities: { add: ["SYS_PTRACE"] } },
    legacy: undefined,
    baseline: undefined,
    netadmin: { capabilities: { add: ["NET_ADMIN", "NET_RAW"] } },
    restricted: {
      allowPrivilegeEscalation: false,
      capabilities: { drop: ["ALL"] },
      runAsNonRoot: true,
      seccompProfile: { type: "RuntimeDefault" },
    },
    sysadmin: { privileged: true },
  };
  const { given } = M;
  COMMANDS.debug = (x) => {
    const { f, pos, rest, ctx } = x;
    const { "copy-to": copy, image, profile = "general", target } = f;
    if (!(profile in PROFILES)) no(`unknown profile: ${profile}`);
    const attach = f.attach === undefined ? !!f.stdin : f.attach;
    const images = Object.fromEntries(
      (f["set-image"] || []).map((p) => {
        const at = p.indexOf("=");
        return at < 0
          ? no(`invalid argument ${quoted(p)} for "--set-image" flag: ${p} must be formatted as key=value`)
          : [p.slice(0, at), p.slice(at + 1)];
      }),
    );
    const some = Object.keys(images).length > 0;
    if (f.attach && !image && !f.container)
      no("you must specify --container or create a new container using --image in order to attach.");
    if (copy) {
      if (!image && !some && !rest.length) no("you must specify --image, --set-image or command arguments.");
      if (rest.length && !f.container && !image)
        no("you must specify an existing container or a new image when specifying args.");
    } else {
      for (const k of ["replace", "same-node"]) if (f[k]) no(`--${k} may only be used with --copy-to.`);
      if (some) no("--set-image may only be used with --copy-to.");
      if (!image) no("you must specify --image when not using --copy-to.");
    }
    if (image && !IMAGE.test(image)) no(`invalid image name ${quoted(image)}: invalid reference format`);
    if (!pos.length && !(f.filename || []).length) no("NAME or filename is required for debug");
    const pull = f["image-pull-policy"];
    if (pull && !PULLS.split(", ").includes(pull)) no(`invalid image pull policy: ${pull}`);
    for (const [k, v] of Object.entries(images))
      if (!IMAGE.test(v)) no(`invalid image name ${quoted(v)} for container ${quoted(k)}: invalid reference format`);
    if (target && copy) no("--target is incompatible with --copy-to. Use --share-processes instead.");
    if (target && !f.quiet)
      x.say(
        `Targeting container "${target}". If you don't see processes from this container it may be because the container runtime doesn't support this feature.\n`,
      );
    if (f.tty && !f.stdin) no("-i/--stdin is required for containers with -t/--tty=true");
    if (profile === "legacy")
      x.err(
        '--profile=legacy is deprecated and planned to be removed in v1.39. It is recommended to specify other profile, for example "--profile=general".\n',
      );
    const cl = x.connect();
    const words = pos.map((p) => (p.includes("/") ? p : `pods/${p}`));
    const suffix = () => U.suffix(["debug", ...words, x.now(), cl.seq].join("/"), 5);
    const env = (f.env || []).map((e) => {
      const at = e.indexOf("=");
      return at < 1
        ? no(`invalid argument ${quoted(e)} for "--env" flag: ${e} must be formatted as key=value`)
        : given({ name: e.slice(0, at), value: e.slice(at + 1) || undefined });
    });
    const box = (name, more) =>
      given(
        Object.assign(
          {
            name,
            image,
            command: rest.length && !f["arguments-only"] ? rest : undefined,
            args: rest.length && f["arguments-only"] ? rest : undefined,
            env: env.length ? env : undefined,
            imagePullPolicy: pull,
            securityContext: PROFILES[profile],
            stdin: f.stdin || undefined,
            tty: f.tty || undefined,
          },
          more,
        ),
      );
    const newName = () => {
      const name = f.container || `debugger-${suffix()}`;
      if (!f.container && !f.quiet) x.say(`Defaulting debug container name to ${name}.\n`);
      return name;
    };
    let code = 0;
    for (const i of found(objects(x, words, {}))) {
      const { K, name, o } = i;
      if (K.kind === "Node") {
        const pod = onNode(x, name, `node-debugger-${name}-${suffix()}`, box(f.container || "debugger", {}), profile);
        if (attach) code = session(x, pod, pod.spec.containers[0].name);
        continue;
      }
      if (K.kind !== "Pod") no(`"${K.group ? K.group : ""}/${K.version}, Kind=${K.kind}" not supported by debug`);
      const pod = cl.podNamed(x.ns, name);
      if (copy) {
        const [made, c] = copied(x, o, { copy, box, images, newName, profile });
        if (attach && c) code = session(x, made, c);
        continue;
      }
      const c = box(newName(), target ? { targetContainerName: target } : {});
      allow(x, "patch", KINDS.Pod, pod.ns, pod.name, "ephemeralcontainers");
      if (f.stdin && !ctx.io.stdin.tty) pod.input = ctx.stdin;
      cl.addLate(pod, c);
      if (attach) code = session(x, pod, c.name);
    }
    return code;
  };
  COMMANDS.debug.rest = true;
  /** The terminal or the output of a container that kubectl debug has made. */
  function session(x, pod, name) {
    const s = begun(x, pod, name, 60e3);
    if (!s) {
      const { state } = stateOf(x, pod, name) || { state: {} };
      if (state.message) x.warn(`container ${name}: ${state.message}`);
      no("timed out waiting for the condition" + (state.message ? "" : heldUp(x, pod)));
    }
    if (s.state.message) no(`${s.state.message}`);
    return join(x, pod, name, s, () => 0);
  }
  /** A pod on a node, with the files of the node under /host. */
  function onNode(x, node, name, c, profile) {
    const root = profile !== "restricted" && profile !== "baseline";
    if (!x.f.quiet) x.say(`Creating debugging pod ${name} with container ${c.name} on node ${node}.\n`);
    if (profile === "general") delete c.securityContext;
    const near = profile === "legacy" || profile === "general" || profile === "sysadmin" || profile === "netadmin";
    const spec = Object.assign(
      { containers: [Object.assign({ volumeMounts: [{ mountPath: "/host", name: "host-root" }] }, c)] },
      near ? { hostIPC: true, hostNetwork: true, hostPID: true } : {},
      {
        nodeName: node,
        restartPolicy: "Never",
        tolerations: [{ operator: "Exists" }],
        volumes: [{ hostPath: { path: "/" }, name: "host-root" }],
      },
    );
    if (!root) {
      delete spec.volumes;
      delete spec.containers[0].volumeMounts;
    }
    create(x, {
      apiVersion: "v1",
      kind: "Pod",
      metadata: { name, labels: { "app.kubernetes.io/managed-by": "kubectl-debug" } },
      spec,
    });
    return x.cl.podNamed(x.ns, name);
  }
  /** --copy-to: a copy of a pod with another container, another image or another program. Returns [pod, container]. */
  function copied(x, o, { copy, box, images, newName, profile }) {
    const { f, rest, cl } = x;
    const spec = U.clone(o.spec);
    const own = (c) => {
      // what the API server has put in comes again by itself
      if (c.volumeMounts) c.volumeMounts = c.volumeMounts.filter((m) => !/^kube-api-access-/.test(m.name));
      if (c.volumeMounts && !c.volumeMounts.length) delete c.volumeMounts;
    };
    spec.containers.concat(spec.initContainers || []).forEach(own);
    if (spec.volumes) spec.volumes = spec.volumes.filter((v) => !/^kube-api-access-/.test(v.name));
    delete spec.ephemeralContainers;
    if (f["share-processes"] !== undefined) spec.shareProcessNamespace = f["share-processes"];
    else if (profile !== "legacy") spec.shareProcessNamespace = true;
    else delete spec.shareProcessNamespace;
    if (!f["same-node"]) delete spec.nodeName;
    if (!f["keep-init-containers"] && f["keep-init-containers"] !== undefined) delete spec.initContainers;
    for (const c of spec.containers) {
      const image = images[c.name] || images["*"];
      if (image) c.image = image;
      for (const k of ["liveness", "readiness", "startup"]) if (!f[`keep-${k}`]) delete c[`${k}Probe`];
    }
    let name = f.container || "";
    const c = spec.containers.find((y) => y.name === name);
    const alone = !c && !f.image; // only --set-image
    if (!alone) {
      if (!c) {
        name = newName();
        spec.containers.push(box(name, {}));
      } else {
        const more = box(name, {});
        if (rest.length) {
          delete c.args;
          delete c.command;
        }
        if (!f.image) delete more.image;
        Object.assign(c, more);
      }
    }
    if (f.replace) {
      allow(x, "delete", KINDS.Pod, x.ns, o.metadata.name);
      cl.remove("Pod", x.ns, o.metadata.name);
    }
    const metadata = { name: copy };
    if (f["keep-labels"] && o.metadata.labels) metadata.labels = o.metadata.labels;
    if (o.metadata.annotations && f["keep-annotations"]) metadata.annotations = o.metadata.annotations;
    create(x, { apiVersion: "v1", kind: "Pod", metadata, spec });
    return [cl.podNamed(x.ns, copy), alone ? "" : name];
  }

  /* ================================================================ port-forward, proxy */
  const isNumber = (s) => /^[+-]?\d+$/.test(s);
  /** "8080:80" → ["8080", "80"], "80" → ["80", "80"]; what has more colons counts as its first part. */
  const pairOf = (spec) => {
    const parts = spec.split(":");
    return parts.length === 2 ? parts : [parts[0], parts[0]];
  };
  /** The port of a pod that has this name. */
  function namedPort(x, pod, name) {
    const p = (pod.spec.containers || []).flatMap((c) => c.ports || []).find((y) => y.name === name);
    return p ? p.containerPort : no(`Pod '${pod.name}' does not have a named port '${name}'`);
  }
  /** The ports of a Service stand for those of the pod behind it. */
  function behindService(x, svc, pod, [local, remote]) {
    const { name } = svc.metadata;
    const ports = svc.spec.ports || [];
    let from = local;
    let number = Number(remote);
    if (!isNumber(remote)) {
      const named = ports.find((p) => p.name === remote);
      if (!named) no(`Service '${name}' does not have a named port '${remote}'`);
      number = named.port;
      if (local === remote) from = String(number);
    }
    const sp = ports.find((p) => p.port === number) || no(`Service ${name} does not have a service port ${number}`);
    const to = svc.spec.clusterIP === "None" ? number : (sp.targetPort ?? number);
    return [from, String(isNumber(String(to)) ? to : namedPort(x, pod, to))];
  }
  const portNumber = (text, which) => {
    if (/^\d+$/.test(text) && Number(text) < 65536) return Number(text);
    const why = /^\d+$/.test(text) ? "value out of range" : "invalid syntax";
    return no(`error parsing ${which} port '${text}': strconv.ParseUint: parsing ${quoted(text)}: ${why}`);
  };
  const isIp = (s) => (/^\d{1,3}(\.\d{1,3}){3}$/.test(s) && s.split(".").every((n) => Number(n) < 256)) || /:/.test(s);
  COMMANDS["port-forward"] = (x) => {
    const { ctx, f, pos } = x;
    const [target, ...specs] = pos;
    if (!specs.length) usage(x, "TYPE/NAME and list of ports are required for port-forward");
    const cl = x.connect();
    const {
      K,
      o,
      pods: [pod],
    } = podsBehind(x, target, { ms: ofRunning(x, 60e3) });
    const pairs = specs.map(pairOf).map((p) => {
      if (K.kind === "Service") return behindService(x, o, pod, p);
      const [local, remote] = p;
      const to = isNumber(remote) ? remote : String(namedPort(x, pod, remote));
      return [local === remote ? to : local, to];
    });
    const phase = phaseOf(x, pod);
    if (phase !== "Running") no(`unable to forward port because pod is not running. Current status=${phase}`);
    // where it listens: 127.0.0.1 and ::1 unless --address says something else
    const addresses = [...new Set(f.address || ["localhost"])].flatMap((a) =>
      a === "localhost" ? ["127.0.0.1", "::1"] : isIp(a) ? [a] : no(`${a} is not a valid IP`),
    );
    const ports = pairs.map(([local, remote]) => {
      const here = portNumber(local || "0", "local");
      const there = portNumber(remote, "remote");
      if (!there) no("remote port must be > 0");
      return { here, there };
    });
    upgrade(x, pod, "portforward", "error upgrading connection: ");
    const mine = new Set(["0.0.0.0", "127.0.0.1", "::1", "::", ctx.host.ip]);
    const open = [];
    let banner = "";
    for (const p of ports) {
      // ":80" lets kubectl choose a free port
      if (!p.here) p.here = 32768 + (U.hash(target + p.there + open.length) % 28000);
      const taken =
        open.some((y) => y.here === p.here) ||
        ctx.host.sockets().some((s) => s.port === p.here && s.proto.startsWith("tcp"));
      const bad = addresses.flatMap((a) => {
        const why = !mine.has(a)
          ? "cannot assign requested address"
          : taken
            ? "address already in use"
            : p.here < 1024 && !ctx.root
              ? "permission denied"
              : "";
        const six = a.includes(":");
        return why
          ? `unable to create listener: Error listen tcp${six ? 6 : 4} ${six ? `[${a}]` : a}:${p.here}: bind: ${why}`
          : [];
      });
      if (bad.length) {
        x.err(
          `Unable to listen on port ${p.here}: Listeners failed to create with the following errors: [${bad.join(" ")}]\n`,
        );
        continue;
      }
      open.push(p);
      banner += addresses
        .map((a) => `Forwarding from ${a.includes(":") ? `[${a}]` : a}:${p.here} -> ${p.there}\n`)
        .join("");
    }
    if (!open.length)
      no(`unable to listen on any of the requested ports: [${ports.map((p) => `{${p.here} ${p.there}}`).join(" ")}]`);
    const there = (port) => open.find((p) => p.here === port).there;
    const lives = () => cl.everyPod().includes(pod);
    const ended = IG.listen(ctx, {
      ports: open.map((p) => p.here),
      addr: addresses.find((a) => !a.includes(":")) || "127.0.0.1",
      proc: "kubectl",
      banner,
      make: ({ port, job, say }) => ({
        tls: true, // whatever comes goes on to the pod
        peer: () =>
          lives()
            ? cl.peer("127.0.0.1", there(port), { kind: "pod", cluster: cl.name, ns: pod.ns, pod: pod.name })
            : { why: "refused" },
        serve: (req) => {
          say(1, `Handling connection for ${port}\n`);
          const r = lives() && cl.podHttp(pod, there(port), Object.assign({}, req, { src: "127.0.0.1" }));
          if (r) return r;
          // nothing listens there, or the pod is gone: kubectl gives up
          const box = U.hex(pod.uid + "sandbox", 64);
          const [us] = String((x.now() % 1000) * 1000 + 1e6).match(/\d{6}$/);
          say(
            2,
            `E${IG.strftime("%m%d %T", x.now())}.${us} ${String(job.pid).padStart(7)} portforward.go:549] "An error occurred forwarding" err="error forwarding port ${there(port)} to pod ${box}, uid : failed to execute portforward in network namespace \\"/var/run/netns/cni-${U.uuid ? U.uuid(box) : box.slice(0, 32)}\\": failed to connect to localhost:${there(port)} inside namespace \\"${box}\\", IPv4: dial tcp4 127.0.0.1:${there(port)}: connect: connection refused IPv6 dial tcp6: address localhost: no suitable address found " localPort=${port} remotePort=${there(port)}\nerror: lost connection to pod\n`,
          );
          job.code = 1;
          job.finish();
          return { error: "curl: (52) Empty reply from server" };
        },
      }),
    });
    return ended || { stdout: "", endless: true };
  };
  COMMANDS.proxy = (x) => {
    const { ctx, f } = x;
    const cl = x.connect();
    const { port = 8001, address = "127.0.0.1" } = f;
    if (f.www && !ctx.vfs.exists(ctx.resolve(f.www)))
      x.log(
        "E",
        "proxy.go:203",
        `Failed to stat static file directory ${f.www}: stat ${f.www}: no such file or directory`,
      );
    if (port < 0 || port > 65535) no(`listen tcp: address ${port}: invalid port`);
    if (!isIp(address) && address !== "localhost") no(`listen tcp: lookup ${address} on 127.0.0.53:53: no such host`);
    const addr = address === "localhost" ? "127.0.0.1" : address;
    const at = port || 32768 + (U.hash(`proxy${x.now()}`) % 28000);
    const taken = ctx.host.sockets().some((s) => s.port === at && s.proto.startsWith("tcp"));
    const why = taken ? "address already in use" : at < 1024 && !ctx.root ? "permission denied" : "";
    if (why) no(`listen tcp ${addr}:${at}: bind: ${why}`);
    const ended = IG.listen(ctx, {
      ports: [at],
      addr,
      proc: "kubectl",
      banner: `Starting to serve on ${addr}:${at}\n`,
      make: () => ({
        serve: (req) =>
          // kubectl proxy lets nobody through who wants to run something in a pod
          /^\/api\/.*\/pods\/.*\/(exec|attach)/.test(req.path)
            ? { status: 403, body: "Forbidden\n", type: "text/plain; charset=utf-8" }
            : cl.apiHttp(req, x.who),
      }),
    });
    return ended || { stdout: "", endless: true };
  };

  /* ================================================================ oc rsh, oc debug */
  COMMANDS["oc rsh"] = (x) => {
    const { f, pos } = x;
    const [target, ...more] = pos;
    if (!target && !(f.filename || []).length) no("pod, type/name or --filename must be specified");
    const pod = podFrom(x, target);
    const words = more.concat(x.rest);
    const argv = words.length ? words : [f.shell || "/bin/sh"];
    return enter(x, pod, containerOf(x, pod, f.container), argv, {
      tty: !f["no-tty"] && !!x.ctx.io.stdin.tty,
      input: true,
    });
  };
  // what follows the pod of `oc rsh pod ls -la` belongs to the command in it
  Object.assign(COMMANDS["oc rsh"], { rest: true, stops: true });
  const TOOLS = "registry.redhat.io/rhel9/support-tools:latest";
  const NODE_HINT =
    "To use host binaries, run `chroot /host`. Instead, if you need to access host namespaces, run `nsenter -a -t 1`.\n";
  /** oc debug deploy/web: a copy of the pod with a shell in place of its program. oc debug node/x: a pod that sees the
   * files of the node. */
  COMMANDS["oc debug"] = (x) => {
    const { f, pos, rest, ctx } = x;
    // KEY=value and KEY- belong to the environment
    const isVar = (a) => a.includes("=") || a.endsWith("-");
    const cut = pos.findIndex(isVar);
    const targets = cut < 0 ? pos : pos.slice(0, cut);
    const vars = cut < 0 ? [] : pos.slice(cut);
    if (!vars.every(isVar))
      usage(x, `all resources must be specified before environment changes: ${pos.concat(rest).join(" ")}`);
    if (f.tty && f["no-tty"]) no("you may not specify -t and -T together");
    if (f.tty && f["no-stdin"]) no("you may not specify -I and -t together");
    if (f["as-root"] && f["as-user"] !== undefined)
      no(`you may not specify --as-root and --as-user=${f["as-user"]} at the same time`);
    x.dry = dryOf(x);
    const cl = x.connect();
    if (targets.length > 1 && targets.some((a) => a.includes("/"))) no("you may only specify a single resource type");
    const list = targets.map((a) => (a.includes("/") ? a : `pods/${a}`));
    const [{ K, o }] = list.length
      ? found(objects(x, list, {}))
      : [{ K: KINDS.Pod, o: { metadata: { name: "image" }, spec: { containers: [{ name: "debug", image: TOOLS }] } } }];
    const { name } = o.metadata;
    const isNode = K.kind === "Node";
    if (isNode && f["node-name"]) no("cannot debug " + name + ": you may not set --node-name when debugging a node");
    if (isNode && (f["as-root"] === false || f["as-user"]))
      no(`cannot debug ${name}: can't debug nodes without running as the root user`);
    const { spec: own = {} } = o;
    const template = K.kind === "Pod" ? o : K.kind === "CronJob" ? own.jobTemplate.spec.template : own.template;
    if (!isNode && !(template && template.spec)) no(`cannot debug ${name}: *v1.${K.kind} is not supported by debug`);
    const spec = isNode
      ? {
          nodeName: name,
          hostIPC: true,
          hostNetwork: true,
          hostPID: true,
          containers: [
            {
              name: "container-00",
              image: TOOLS,
              env: [{ name: "HOST", value: "/host" }],
              securityContext: { privileged: true, runAsUser: 0 },
              volumeMounts: [{ name: "host", mountPath: "/host" }],
            },
          ],
          volumes: [{ name: "host", hostPath: { path: "/", type: "Directory" } }],
        }
      : U.clone(template.spec);
    const pod = `${name.toLowerCase().replace(/[^a-z0-9-]/g, "")}-debug-${U.suffix("debug" + name + x.now(), 5)}`;
    const all = spec.containers.map((c) => c.name);
    if (all.length > 1 && !f.container && !f.quiet)
      x.err(
        `Defaulting container name to ${all[0]}.\nUse 'oc describe pod/${pod} -n ${x.ns}' to see all of the containers in this pod.\n\n`,
      );
    const c = spec.containers.find((y) => y.name === (f.container || all[0]));
    if (!c) no(`the container ${quoted(f.container)} is not a valid container name; must be one of [${all.join(" ")}]`);
    // the program of the container, as far as the object names it
    const was = (c.command || []).concat(c.args || []).join(" ");
    const input = !f["no-stdin"];
    const tty = input && !f["no-tty"] && (f.tty === undefined ? !rest.length && !!ctx.io.stdin.tty : f.tty);
    c.command = rest.length ? rest : ["/bin/sh"];
    if (f.image) c.image = f.image;
    for (const k of ["args", "tty", "stdin", "stdinOnce"]) delete c[k];
    if (input) Object.assign(c, { stdin: true, stdinOnce: true });
    if (tty) c.tty = true;
    for (const k of ["readiness", "liveness", "startup"]) if (!f[`keep-${k}`]) delete c[`${k}Probe`];
    for (const v of vars) {
      const [key] = v.split("=");
      const isNew = v.includes("=");
      c.env = (c.env || []).filter((e) => e.name !== (isNew ? key : v.slice(0, -1)));
      if (isNew) c.env.push({ name: key, value: v.slice(key.length + 1) });
    }
    if (f["one-container"]) spec.containers = [c];
    if (f["keep-init-containers"] === false) delete spec.initContainers;
    delete spec.ephemeralContainers;
    // what the API server has put in for the service account
    const isToken = (v) => /^kube-api-access-/.test(v.name);
    for (const y of spec.containers.concat(spec.initContainers || []))
      if (y.volumeMounts) y.volumeMounts = y.volumeMounts.filter((m) => !isToken(m));
    if (spec.volumes) spec.volumes = spec.volumes.filter((v) => !isToken(v));
    c.securityContext = Object.assign({}, c.securityContext);
    const user = f["as-root"] ? 0 : f["as-user"];
    if (user !== undefined) {
      delete c.securityContext.runAsNonRoot;
      c.securityContext.runAsUser = user;
    } else if (f["as-root"] === false) c.securityContext.runAsNonRoot = true;
    if (!isNode) delete spec.nodeName;
    if (f["node-name"]) spec.nodeName = f["node-name"];
    Object.assign(spec, { restartPolicy: "Never", securityContext: spec.securityContext || {} });
    const { labels, annotations } = (template || {}).metadata || {};
    const metadata = given({
      name: pod,
      labels: f["keep-labels"] ? labels : undefined,
      annotations: Object.assign({}, f["keep-annotations"] ? annotations : {}, {
        "debug.openshift.io/source-container": c.name,
        "debug.openshift.io/source-resource": `${K.api.includes("/") ? K.api : "/" + K.api}, Resource=${K.plural}/${name}`,
      }),
    });
    const manifest = { apiVersion: "v1", kind: "Pod", metadata, spec };
    if (x.dry || f.output || f["show-labels"]) {
      metadata.namespace = x.ns;
      done(x, KINDS.Pod, Object.assign({ status: {} }, manifest), "created", { own: true });
      return 0;
    }
    // a pod that may do everything on a node gets a project of its own
    let temporary = "";
    if (f["to-namespace"]) x.ns = f["to-namespace"];
    else if (isNode) {
      const now = cl.every("Namespace").find((n) => n.metadata.name === x.ns);
      const level = "pod-security.kubernetes.io/enforce";
      if (((now || { metadata: {} }).metadata.labels || {})[level] !== "privileged") {
        temporary = `openshift-debug-${U.suffix("space" + name + x.now(), 5)}`;
        const free = { audit: "privileged", enforce: "privileged", warn: "privileged" };
        create(x, {
          apiVersion: "v1",
          kind: "Namespace",
          metadata: {
            name: temporary,
            labels: Object.fromEntries(Object.entries(free).map(([k, v]) => [`pod-security.kubernetes.io/${k}`, v])),
            annotations: { "openshift.io/node-selector": "" },
          },
        });
        x.err(`Temporary namespace ${temporary} is created for debugging node...\n`);
        x.ns = temporary;
        delete x.f.namespace;
      }
    }
    const { ns } = x;
    const leave = () => {
      if (!temporary) return;
      cl.remove("Namespace", null, temporary);
      x.err(`Temporary namespace ${temporary} was removed.\n`);
    };
    try {
      create(x, manifest);
    } catch (e) {
      leave();
      throw e;
    }
    /** Deletes the pod again. */
    const end = () => {
      if (!f["preserve-pod"]) {
        x.err("\nRemoving debug pod ...\n");
        cl.remove("Pod", ns, pod);
      }
      leave();
    };
    const made = cl.podNamed(ns, pod);
    if (!f.quiet) {
      x.err(was ? `Starting pod/${pod}, command was: ${was}\n` : `Starting pod/${pod} ...\n`);
      if (isNode) x.err(NODE_HINT);
    }
    const s = begun(x, made, c.name, 60e3);
    if (!s) {
      const why = heldUp(x, made);
      end();
      return no(
        `unable to create the debug pod ${quoted(pod)}${spec.nodeName ? ` on node ${quoted(spec.nodeName)}` : ""}${why}`,
      );
    }
    const run = cl.boxAt(made, c.name);
    if (s.state.is === "running" && run && run.job && (run.job.typed || run.job.ms > 2000)) {
      x.err(`Pod IP: ${made.ip}\n`);
      if (tty && !ctx.io.stdin.tty) x.err(NO_TTY);
      if (!f.quiet) x.err(RECORDED + PROMPT);
      if (run.job.typed && ctx.io.stdin.tty)
        return takeOver(x, made, c.name, () => {
          end();
        });
    }
    if (run && run.job && run.job.ms !== Infinity) x.pass(Math.max(0, cl.endOfBox(run) - x.now()));
    for (const l of (cl.podLogs(made, c.name) || {}).lines || []) x.say(l.text.replace(/\n?$/, "\n"));
    const { state } = stateOf(x, made, c.name) || {};
    const code = (state && state.code) || 0;
    const why = s.state.message ? `\nℹ ${s.state.message}` : "";
    end();
    return code ? no("non-zero exit code from debug container" + why) : 0;
  };
  COMMANDS["oc debug"].rest = true;
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
