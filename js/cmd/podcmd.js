/* kubectl logs, exec, run, attach, cp and debug, and oc rsh and oc debug: the commands that reach into the containers
 * of pods. What is in there and what runs comes from js/sim/pods.js. */
(function (IG) {
  "use strict";
  const { VFS } = IG;
  const U = IG.util;
  const { Stop, oops, optionsOf, parse, seconds, nano, pack, unpack } = IG.dockerCli;

  const GLOBAL = optionsOf(`
      --as string   Username to impersonate for the operation.
      --cluster string   The name of the kubeconfig cluster to use
      --context string   The name of the kubeconfig context to use
      --kubeconfig string   Path to the kubeconfig file to use for CLI requests.
  -n, --namespace string   If present, the namespace scope for this CLI request
      --request-timeout string   The length of time to wait before giving up on a single server request.
  -s, --server string   The address and port of the Kubernetes API server
      --token string   Bearer token for authentication to the API server
      --user string   The name of the kubeconfig user to use
  -v, --v int   number for the log level verbosity`);

  /* ================================================================ which pod, which container */
  function podOf(x, target) {
    const r = x.findPod(x.cl, x.ns, target);
    if (r.error) oops(r.error);
    if (r.note && x.verb === "logs") x.err(r.note + "\n");
    return r.pod;
  }
  const names = (x, pod) =>
    x.cl
      .mainsOf(pod)
      .map((c) => c.name)
      .concat(x.cl.initsOf(pod).map((c) => c.name));
  /** The container that a command means: -c, or the first one with a word about the others. */
  function containerOf(x, pod, name) {
    const all = names(x, pod);
    if (name) return all.includes(name) ? name : oops(`error: container ${name} is not valid for pod ${pod.name}`);
    if (all.length > 1) {
      const inits = x.cl.initsOf(pod).map((c) => c.name);
      x.err(
        `Defaulted container "${all[0]}" out of: ${all.map((n) => (inits.includes(n) ? `${n} (init)` : n)).join(", ")}\n`,
      );
    }
    return all[0];
  }

  /* ================================================================ logs */
  function logs(x) {
    const { f, cl, ns, sh, w } = x;
    const [target, old] = x.pos;
    let pods;
    if (f.selector) {
      pods = cl.pods.filter((p) => p.ns === ns && x.selects(f.selector, p.labels));
      if (!pods.length) return x.err(`No resources found in ${ns} namespace.\n`);
    } else if (!target)
      oops(
        `error: expected 'logs [-f] [-p] (POD | TYPE/NAME) [-c CONTAINER]'.\nPOD or TYPE/NAME is a required argument for the logs command\nSee '${x.flavor} logs -h' for help and examples`,
      );
    else pods = [podOf(x, target)];
    const tail = f.tail !== undefined ? Number(f.tail) : f.selector ? 10 : -1;
    const from = f.since ? w.now() - seconds(f.since) : f["since-time"] ? Date.parse(f["since-time"]) : -Infinity;
    if (Number.isNaN(from)) oops(`error: --since-time must be a valid RFC3339 date`);
    let live = false;
    for (const pod of pods) {
      const list = f["all-containers"] ? names(x, pod) : [containerOf(x, pod, f.container || old)];
      for (const name of list) {
        const r = cl.podLogs(pod, name, f.previous);
        if (r.error) oops(r.error);
        let lines = r.lines.filter((l) => l.at >= from);
        if (tail >= 0) lines = tail ? lines.slice(-tail) : [];
        for (const l of lines)
          x.say(
            (f.prefix ? `[pod/${pod.name}/${name}] ` : "") +
              (f.timestamps ? nano(l.at) + " " : "") +
              l.text.replace(/\n?$/, "\n"),
          );
      }
      live = live || cl.podStatus(pod).display === "Running";
    }
    if (!f.follow || !live) return 0;
    if (!sh.job && sh.deadline === Infinity)
      x.err(
        IG.t(
          "ℹ ここまでのログです。新しい行はもう一度実行すると出ます（本物の -f は Ctrl+C を押すまで待ち続けます）。\n",
        ),
      );
    sh.pass(Infinity);
    return 0;
  }

  /* ================================================================ exec, attach */
  const exited = (x) => (code) => void (code && x.err(`command terminated with exit code ${code}\n`));
  /** Runs a program in a container that runs. o: {tty, input} */
  function enter(x, pod, name, argv, o) {
    const { cl, sh, ctx } = x;
    const st = cl.podStatus(pod);
    if (/^(Succeeded|Failed)$/.test(st.phase))
      oops(`error: cannot exec into a container in a completed pod; current phase is ${st.phase}`);
    if (!pod.node) oops(`Error from server (BadRequest): pod ${pod.name} does not have a host assigned`);
    const box = st.display === "ContainerCreating" ? null : cl.insideOf(pod, name);
    if (!box) oops(`error: unable to upgrade connection: container not found ("${name}")`);
    let { tty } = o;
    if (tty && !ctx.io.stdin.tty) {
      x.err("Unable to use a TTY - input is not a terminal or the right kind of file\n");
      tty = false;
    }
    const user = box.account(box.inside.user || "root") || "root";
    const cwd = box.inside.workdir;
    const no = box.refuses(argv[0], user, cwd, box.inside.env.PATH);
    const who = `${x.flavor} exec -it ${pod.name}${names(x, pod).length > 1 ? ` -c ${name}` : ""}`;
    if (no) {
      const hint = no.code === 127 && box.refusalHint(argv[0], `${who} -- sh`);
      oops(
        `error: Internal error occurred: error executing command in container: failed to exec in container: failed to start exec "${U.hex(pod.uid + argv.join(" ") + x.w.now(), 64)}": OCI runtime exec failed: exec failed: unable to start container process: ${no.text}: unknown${hint ? `\nℹ ${hint}` : ""}`,
      );
    }
    return sh.execIn(box, argv, ctx.io, {
      user,
      cwd,
      tty,
      input: o.input,
      onExit: exited(x),
      say: () =>
        x.err(IG.t("ℹ 中で続けてコマンドを打つには -it の両方が要ります: {0}\n", { 0: `${who} -- ${argv[0]}` })),
    });
  }
  function exec(x) {
    const { f } = x;
    const [target, ...old] = x.pos;
    if (!target) oops("error: pod, type/name or --filename must be specified");
    let argv = x.rest;
    if (!argv.length && old.length) {
      x.err(
        `${x.flavor} exec [POD] [COMMAND] is DEPRECATED and will be removed in a future version. Use ${x.flavor} exec [POD] -- [COMMAND] instead.\n`,
      );
      argv = old;
    }
    if (!argv.length) oops("error: you must specify at least one command for the container");
    const pod = podOf(x, target);
    return enter(x, pod, containerOf(x, pod, f.container), argv, { tty: f.tty, input: f.stdin });
  }
  const PROMPT = "If you don't see a command prompt, try pressing enter.\n";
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
  const resume = (x, pod, name) =>
    `Session ended, resume using '${x.flavor} attach ${pod.name} -c ${name} -i -t' command when the pod is running\n`;
  function attach(x) {
    const { f, cl, sh } = x;
    if (!x.pos[0]) oops("error: pod, type/name or --filename must be specified");
    const pod = podOf(x, x.pos[0]);
    const name = containerOf(x, pod, f.container);
    const st = cl.podStatus(pod);
    if (/^(Succeeded|Failed)$/.test(st.phase))
      oops(`error: cannot attach a container in a completed pod; current phase is ${st.phase}`);
    const box = st.display === "Running" ? cl.boxAt(pod, name) : null;
    if (!box) oops(`error: unable to upgrade connection: container ${name} not found in pod ${pod.name}_${pod.ns}`);
    if (box.job.typed && f.stdin && f.tty) {
      if (!f.quiet) x.err(PROMPT);
      return takeOver(x, pod, name, () => x.err(resume(x, pod, name)));
    }
    if (f.tty && !box.job.typed) x.err(`error: Unable to use a TTY - container ${name} did not allocate one\n`);
    if (!f.quiet) x.err(PROMPT);
    if (!sh.job && sh.deadline === Infinity)
      x.err(
        IG.t("ℹ ここから先の出力は {0} で見られます。シミュレータではすぐにプロンプトへ戻ります。\n", {
          0: `${x.flavor} logs -f ${pod.name}`,
        }),
      );
    sh.pass(Infinity);
    return 0;
  }

  /* ================================================================ run */
  const NAME = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/;
  const sorted = (v) =>
    Array.isArray(v)
      ? v.map(sorted)
      : U.isObj(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, sorted(v[k])]),
          )
        : v;
  function manifestOf(x, name, words) {
    const { f, ns } = x;
    const c = { name, image: f.image, resources: {} };
    if (words.length) c[f.command ? "command" : "args"] = words;
    if (f.env)
      c.env = f.env.map((e) => {
        const at = e.indexOf("=");
        if (at < 1) oops(`error: invalid env: ${e}`);
        return { name: e.slice(0, at), value: e.slice(at + 1) };
      });
    if (f.port) c.ports = [{ containerPort: Number(f.port) }];
    if (f["image-pull-policy"]) c.imagePullPolicy = f["image-pull-policy"];
    if (f.privileged) c.securityContext = { privileged: true };
    if (f.stdin) Object.assign(c, { stdin: true }, f["leave-stdin-open"] ? {} : { stdinOnce: true });
    if (f.tty) c.tty = true;
    const labels = {};
    for (const l of f.labels ? f.labels.split(",") : [`run=${name}`]) {
      const [k, v] = l.split("=");
      if (v === undefined) oops(`error: unexpected label spec: ${l}`);
      labels[k] = v;
    }
    const metadata = { name, namespace: f.namespace ? ns : undefined, labels };
    if (f.annotations) metadata.annotations = Object.fromEntries(f.annotations.map((a) => a.split("=")));
    let pod = {
      apiVersion: "v1",
      kind: "Pod",
      metadata: JSON.parse(JSON.stringify(metadata)),
      spec: { containers: [c], dnsPolicy: "ClusterFirst", restartPolicy: f.restart || "Always" },
    };
    if (f.overrides) {
      let more;
      try {
        more = JSON.parse(f.overrides);
      } catch (e) {
        oops(`error: Invalid JSON Patch`);
      }
      // a list replaces the list, as in a merge patch
      const merge = (a, b) =>
        U.isObj(a) && U.isObj(b)
          ? Object.fromEntries(
              [...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [k, k in b ? merge(a[k], b[k]) : a[k]]),
            )
          : b;
      pod = merge(pod, more);
    }
    return pod;
  }
  function run(x) {
    const { f, cl, ns } = x;
    const [name, ...more] = x.pos;
    const words = more.concat(x.rest);
    const see = `\nSee '${x.flavor} run -h' for help and examples`;
    if (!name) oops(`error: NAME is required for run${see}`);
    if (!f.image) oops('error: required flag(s) "image" not set');
    if (/[A-Z\s]/.test(f.image)) oops(`error: Invalid image name "${f.image}": invalid reference format`);
    if (f.restart && !/^(Always|OnFailure|Never)$/.test(f.restart))
      oops(`error: invalid restart policy: ${f.restart}${see}`);
    if (f.tty && !f.stdin) oops("error: -i/--stdin is required for containers with -t/--tty=true");
    const attached = f.attach || f.stdin;
    if (f.rm && !attached) oops("error: --rm should only be used for attached containers");
    if (f.expose && !f.port) oops("error: --port must be set when exposing a service");
    if (!NAME.test(name))
      oops(
        `The Pod "${name}" is invalid: metadata.name: Invalid value: "${name}": a lowercase RFC 1123 subdomain must consist of lower case alphanumeric characters, '-' or '.', and must start and end with an alphanumeric character (e.g. 'example.com', regex used for validation is '[a-z0-9]([-a-z0-9]*[a-z0-9])?(\\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*')`,
      );
    const pod = manifestOf(x, name, words);
    const service = f.expose && {
      apiVersion: "v1",
      kind: "Service",
      metadata: { name },
      spec: {
        ports: [{ port: Number(f.port), protocol: "TCP", targetPort: Number(f.port) }],
        selector: pod.metadata.labels,
      },
    };
    const all = service ? [service, pod] : [pod];
    if (f["dry-run"]) {
      const shown = all.map((m) => {
        const full = Object.assign({}, m, m.kind === "Service" ? { status: { loadBalancer: {} } } : { status: {} });
        full.metadata = Object.assign({ creationTimestamp: null }, m.metadata);
        return sorted(full);
      });
      if (f.output === "yaml") return x.say(shown.map((m) => IG.yaml.stringify(m)).join("---\n"));
      if (f.output === "json") return x.say(shown.map((m) => JSON.stringify(m, null, 4) + "\n").join(""));
      return x.say(all.map((m) => `${m.kind.toLowerCase()}/${name} created (dry run)\n`).join(""));
    }
    delete pod.spec.dnsPolicy;
    for (const m of all) {
      try {
        const said = cl.apply(m, ns, { create: true, user: x.user });
        if (!attached || m.kind !== "Pod") x.say(said + "\n");
      } catch (e) {
        if (!(e instanceof IG.k8s.ApiError)) throw e;
        oops(e.message.replace('error when creating "-": ', ""));
      }
    }
    const made = cl.pods.find((p) => p.ns === ns && p.name === name);
    if (!attached) return 0;
    return follow(x, made, name);
  }
  /** kubectl run -i and -it: with the output of the pod, or with a shell in it, until it ends. */
  function follow(x, pod, name) {
    const { f, cl, ns, ctx, sh, w } = x;
    if (f.stdin && !ctx.io.stdin.tty) pod.input = ctx.stdin;
    const done = (code) => {
      if (f.rm) {
        cl.remove("Pod", ns, pod.name);
        x.say(`pod "${pod.name}" deleted\n`);
      }
      if (code) x.err(`pod ${ns}/${pod.name} terminated (Error)\n`);
      return code;
    };
    x.pass(1600); // until its image is there and it runs
    const st = cl.podStatus(pod);
    const v = st.verdict && st.verdict.containers[0];
    if (!v || /^(pull|config|wait)$/.test(v.state)) {
      x.pass(58400);
      const why = pod.node ? v && v.message : pod.schedMsg;
      done(0);
      return oops(`error: timed out waiting for the condition${why ? `\nℹ ${cl.podStatus(pod).display}: ${why}` : ""}`);
    }
    const box = cl.boxAt(pod, name) || v.rt.box;
    if (box && box.job && box.job.typed) {
      if (!f.quiet) x.err(PROMPT);
      return takeOver(x, pod, name, (code) => (f.rm ? done(code) : x.err(resume(x, pod, name))));
    }
    const { lines = [], error } = cl.podLogs(pod, name);
    if (error) x.err(error + "\n");
    if (box && box.no) {
      done(0);
      return oops(`error: ${v.message}`, 128);
    }
    if (box && box.job.ms !== Infinity) {
      for (const l of box.log) x.say(l.text);
      x.pass(Math.max(0, box.at + box.job.ms - w.now()));
      return done(box.job.code);
    }
    for (const l of lines) x.say(l.text);
    if (!sh.job && sh.deadline === Infinity)
      x.err(
        IG.t("ℹ {0} は終わらないプログラムなので、ここで Ctrl+C を押した扱いにしました。\n", {
          0: pod.name,
        }),
      );
    if (f.rm) done(0);
    sh.pass(Infinity);
    return 0;
  }

  /* ================================================================ cp */
  function cp(x) {
    const { cl, ctx, sh, f } = x;
    if (x.pos.length !== 2) oops("error: source and destination are required");
    // ns/pod:/path, pod:/path or a path here
    const place = (a) => {
      const m = /^(?:([a-z0-9-]+)\/)?([a-z0-9][a-z0-9.-]*):([\s\S]*)$/.exec(a);
      if (!m) return { pod: null, path: a };
      if (!m[3]) oops("error: filepath can not be empty");
      return { ns: m[1] || x.ns, pod: m[2], path: m[3] };
    };
    const [from, to] = x.pos.map(place);
    if (from.pod && to.pod) oops("error: one of src or dest must be a local file specification");
    if (!from.pod && !to.pod) oops("error: one of src or dest must be a remote file specification");
    const there = from.pod ? from : to;
    const pod = podOf(Object.assign({}, x, { ns: there.ns }), there.pod);
    const name = containerOf(x, pod, f.container);
    const src = ctx.resolve(from.path);
    if (to.pod && !ctx.vfs.lexists(src)) oops(`error: ${from.path} doesn't exist in local filesystem`);
    const box = cl.podStatus(pod).display === "ContainerCreating" ? null : cl.insideOf(pod, name);
    if (!box) oops(`error: unable to upgrade connection: container not found ("${name}")`);
    const user = box.account(box.inside.user || "root") || "root";
    const cwd = box.inside.workdir;
    const no = box.refuses("tar", user, cwd, box.inside.env.PATH);
    if (no)
      oops(
        `error: Internal error occurred: error executing command in container: failed to exec in container: failed to start exec "${U.hex(pod.uid + "tar", 64)}": OCI runtime exec failed: exec failed: unable to start container process: ${no.text}: unknown\nℹ ${IG.t("kubectl cp はコンテナの中の tar を使います。tar の無いイメージでは使えません。")}`,
      );
    const busy = !!box.system.applets;
    const { vfs } = box;
    const failed = (text, code = busy ? 1 : 2) => {
      x.err(text + "\n");
      return oops(`command terminated with exit code ${code}`);
    };
    if (from.pod) {
      const at = VFS.norm(from.path, cwd);
      if (!vfs.lexists(at))
        failed(
          busy
            ? `tar: ${from.path}: No such file or directory\ntar: error exit delayed from previous errors`
            : `tar: ${from.path}: Cannot stat: No such file or directory\ntar: Exiting with failure status due to previous errors`,
        );
      if (from.path[0] === "/")
        x.err(busy ? "tar: removing leading '/' from member names\n" : "tar: Removing leading `/' from member names\n");
      const real = vfs.real(at) || at;
      const target = ctx.resolve(to.path);
      const folder = vfs.isDir(real);
      if (!folder && ctx.vfs.isDir(target)) oops(`error: open ${to.path}: is a directory`);
      if (!box.canRead(user, real))
        failed(
          `tar: ${from.path}: ${busy ? "" : "Cannot open: "}Permission denied${busy ? "\ntar: error exit delayed from previous errors" : "\ntar: Exiting with failure status due to previous errors"}`,
        );
      if (!ctx.vfs.isDir(VFS.parent(target))) ctx.vfs.mkdirp(VFS.parent(target), { owner: ctx.user });
      if (!sh.canWrite(target)) oops(`error: open ${to.path}: permission denied`);
      if (folder && !ctx.vfs.isDir(target)) ctx.vfs.mkdirp(target, { owner: ctx.user });
      const entries = pack(vfs, real, folder ? "" : VFS.base(target));
      unpack(ctx.vfs, folder ? target : VFS.parent(target), entries, {
        owner: ctx.user,
        group: ctx.host.primaryGroup(ctx.user),
      });
      return 0;
    }
    if (!sh.canRead(src)) oops(`error: open ${from.path}: permission denied`);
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
  }

  /* ================================================================ debug */
  /** A container beside those of a pod: it uses their network, and with a target it sees their processes. */
  function beside(x, pod, name, image, target) {
    const { cl, w } = x;
    const pull = w.pullImage(image, {});
    if (!pull.ok) {
      x.pass(60000);
      oops(`error: timed out waiting for the condition\nℹ ErrImagePull: ${pull.error}`);
    }
    const first = cl.insideOf(pod, cl.mainsOf(pod)[0].name);
    const seen = target && cl.insideOf(pod, target);
    const conf = IG.inside.config(pull.meta);
    const h = new IG.Inside(w, {
      name: pod.name,
      ip: pod.ip,
      pod: { cluster: cl.name, ns: pod.ns, pod: pod.name, container: name },
      image: { ref: image, meta: pull.meta },
      env: Object.assign({}, conf.env, { HOSTNAME: pod.name }),
      user: "",
      workdir: conf.workdir,
      mounts: [],
      hosts: [[pod.ip, pod.name]],
      resolv: `search ${pod.ns}.svc.cluster.local svc.cluster.local cluster.local\nnameserver 10.96.0.10\noptions ndots:5\n`,
      created: w.now(),
      procs: () => (seen ? seen.inside.procs() : [["root", "sh"]]),
      since: () => w.now(),
      job: () => (seen ? seen.inside.job() : null),
      end: (code) => seen && seen.inside.end(code),
    });
    h.net = first ? first.net || first : null;
    return { h, conf };
  }
  function debug(x) {
    const { f, cl, ns, w, sh, ctx } = x;
    const [target] = x.pos;
    const words = x.pos.slice(1).concat(x.rest);
    if (!target) oops(`error: NAME is required for debug\nSee '${x.flavor} debug -h' for help and examples`);
    const suffix = (n) => U.suffix("debug" + target + w.now(), n);
    const open = f.stdin && f.tty;
    if (/^(no|nodes?)\//.test(target)) {
      const [, wanted] = target.split("/");
      if (cl.openshift && !(cl.users[x.user] || {}).admin)
        oops(
          `Error from server (Forbidden): nodes "${wanted}" is forbidden: User "${x.user}" cannot get resource "nodes" in API group "" at the cluster scope`,
        );
      const node = cl.nodes.find((n) => n.name === wanted);
      if (!node) oops(`Error from server (NotFound): nodes "${wanted}" not found`);
      if (!f.image) oops("error: you must specify --image when not using --target container");
      const oc = x.flavor === "oc" && x.verb === "debug" && !!f.own;
      const name = oc
        ? `${node.name}-debug-${suffix(5)}`.replace(/\./g, "")
        : `node-debugger-${node.name}-${suffix(5)}`;
      const c = { name: "debugger", image: f.image, volumeMounts: [{ name: "host-root", mountPath: "/host" }] };
      if (cl.openshift) Object.assign(c, { securityContext: { privileged: true, runAsUser: 0 } });
      Object.assign(c, open ? { stdin: true, tty: true } : {}, words.length ? { command: words } : {});
      cl.apply(
        {
          apiVersion: "v1",
          kind: "Pod",
          metadata: { name },
          spec: {
            nodeName: node.name,
            hostNetwork: true,
            restartPolicy: "Never",
            containers: [c],
            volumes: [{ name: "host-root", hostPath: { path: "/" } }],
          },
        },
        ns,
        { create: true, user: x.user },
      );
      x.err(
        oc
          ? `Starting pod/${name} ...\nTo use host binaries, run \`chroot /host\`\n`
          : `Creating debugging pod ${name} with container debugger on node ${node.name}.\n`,
      );
      const pod = cl.pods.find((p) => p.ns === ns && p.name === name);
      if (!open) return 0;
      x.pass(1600);
      const box = cl.boxAt(pod, "debugger");
      if (!box) oops(`error: timed out waiting for the condition\nℹ ${cl.podStatus(pod).message}`);
      if (oc) x.err(`Pod IP: ${pod.ip}\n`);
      x.err(PROMPT);
      return takeOver(x, pod, "debugger", () => {
        if (!oc) return;
        cl.remove("Pod", ns, name);
        x.err("\nRemoving debug pod ...\n");
      });
    }
    const pod = podOf(x, target);
    if (f["copy-to"])
      oops(IG.t("ℹ --copy-to はこのシミュレータでは未対応です。Pod に入って調べるには --copy-to を外してください。"));
    if (!f.image) oops("error: you must specify --image, --copy-to or --set-image");
    if (f.target && !names(x, pod).includes(f.target))
      oops(`error: container ${f.target} is not valid for pod ${pod.name}`);
    if (f.target)
      x.err(
        `Targeting container "${f.target}". If you don't see processes from this container it may be because the container runtime doesn't support this feature.\n`,
      );
    const name = f.container || `debugger-${suffix(5)}`;
    if (!f.container) x.err(`Defaulting debug container name to ${name}.\n`);
    const { h, conf } = beside(x, pod, name, f.image, f.target);
    pod.spec.ephemeralContainers = (pod.spec.ephemeralContainers || []).concat(
      Object.assign(
        { name, image: f.image, imagePullPolicy: "IfNotPresent", resources: {} },
        f.stdin ? { stdin: true } : {},
        f.target ? { targetContainerName: f.target } : {},
        f.tty ? { tty: true } : {},
      ),
    );
    if (!open && !f.stdin) return 0;
    x.pass(1200);
    const argv = IG.inside.commandLine(
      h.inside.image.meta,
      h,
      words.length ? words : conf.entry,
      words.length ? [] : conf.cmd,
    );
    const user = h.account(conf.user || "root") || "root";
    const no = argv.length
      ? h.refuses(argv[0], user, conf.workdir, h.inside.env.PATH)
      : { text: "no command specified" };
    if (no) oops(`error: failed to create containerd task: OCI runtime create failed: ${no.text}: unknown`);
    x.err(PROMPT);
    return sh.execIn(h, argv, ctx.io, { user, cwd: conf.workdir, tty: f.tty, input: f.stdin });
  }

  /* ================================================================ oc rsh, oc debug */
  function rsh(x) {
    const { f } = x;
    const [target, ...more] = x.pos;
    if (!target) oops("error: rsh requires a single Pod to connect to");
    const pod = podOf(x, target);
    const words = more.concat(x.rest);
    const argv = words.length ? words : [f.shell || "/bin/sh"];
    return enter(x, pod, containerOf(x, pod, f.container), argv, {
      tty: !f["no-tty"] && !!x.ctx.io.stdin.tty,
      input: true,
    });
  }
  /** oc debug deploy/web: a copy of the pod with a shell in place of its program. */
  function ocDebug(x) {
    const { f, cl, ns, w } = x;
    const [target] = x.pos;
    const words = x.pos.slice(1).concat(x.rest);
    if (!target) oops("error: you must identify a resource with a pod template to debug");
    if (/^(no|nodes?)\//.test(target)) {
      Object.assign(f, {
        image: f.image || "registry.access.redhat.com/ubi9/ubi:latest",
        stdin: true,
        tty: true,
        own: true, // the words and the clean-up of oc
      });
      return debug(x);
    }
    const [type, name] = target.includes("/") ? target.split("/") : ["pod", target];
    const d = /^deploy/.test(type) ? cl.get("Deployment", ns, name) : null;
    if (/^deploy/.test(type) && !d) oops(`Error from server (NotFound): deployments.apps "${name}" not found`);
    const spec = U.clone(d ? d.spec.template.spec : podOf(x, target).spec);
    const c = spec.containers.find((y) => y.name === f.container) || spec.containers[0];
    if (f.image) c.image = f.image;
    const pull = w.pullImage(c.image, cl.pullAuths(ns, spec));
    if (!pull.ok) oops(`error: unable to create the debug pod: ${pull.error}`);
    const conf = IG.inside.config(pull.meta);
    const was = [].concat(c.command || conf.entry, c.args || (c.command ? [] : conf.cmd)).join(" ");
    Object.assign(c, { command: words.length ? words : ["/bin/sh"], stdin: true, tty: true });
    for (const k of ["args", "readinessProbe", "livenessProbe", "startupProbe"]) delete c[k];
    if (f["as-root"]) c.securityContext = Object.assign({}, c.securityContext, { runAsUser: 0 });
    Object.assign(spec, { containers: [c], restartPolicy: "Never" });
    const made = `${name}-debug-${U.suffix("debug" + target + w.now(), 5)}`;
    cl.apply({ apiVersion: "v1", kind: "Pod", metadata: { name: made }, spec }, ns, { create: true, user: x.user });
    const pod = cl.pods.find((p) => p.ns === ns && p.name === made);
    x.err(`Starting pod/${made}, command was: ${was}\n`);
    x.pass(1600);
    const end = () => {
      cl.remove("Pod", ns, made);
      x.err("\nRemoving debug pod ...\n");
    };
    const { rt, state } = cl.containerVerdict(pod).containers[0];
    const { box } = rt || {};
    if (!box || !box.job) {
      const why = cl.podStatus(pod).message || state;
      end();
      return oops(`error: ${why}`);
    }
    x.err(`Pod IP: ${pod.ip}\n`);
    if (!box.job.typed) {
      for (const l of box.log) x.say(l.text);
      end();
      return box.job.code;
    }
    x.err(PROMPT);
    return takeOver(x, pod, c.name, end);
  }

  /* ================================================================ the table */
  const verb = (names, use, about, examples, options, fn, only) => ({
    names: names.split("|"),
    use,
    about,
    examples: examples.trim(),
    options: optionsOf(options),
    fn,
    only,
  });
  const VERBS = [
    verb(
      "logs|log",
      "logs [-f] [-p] (POD | TYPE/NAME) [-c CONTAINER] [options]",
      "Print the logs for a container in a pod or specified resource. If the pod has only one container, the container name is optional.",
      `
  # Return snapshot logs from pod nginx with only one container
  kubectl logs nginx

  # Return snapshot logs from all containers in pods defined by label app=nginx
  kubectl logs -l app=nginx --all-containers=true

  # Return snapshot of previous terminated ruby container logs from pod web-1
  kubectl logs -p -c ruby web-1

  # Display only the most recent 20 lines of output in pod nginx
  kubectl logs --tail=20 nginx

  # Show all logs from pod nginx written in the last hour
  kubectl logs --since=1h nginx`,
      `
      --all-containers   Get all containers' logs in the pod(s).
  -c, --container string   Print the logs of this container
  -f, --follow   Specify if the logs should be streamed.
      --ignore-errors   If watching / following pod logs, allow for any errors that occur to be non-fatal
      --limit-bytes int   Maximum bytes of logs to return. Defaults to no limit.
      --max-log-requests int   Specify maximum number of concurrent logs to follow when using by a selector. Defaults to 5.
      --pod-running-timeout string   The length of time (like 5s, 2m, or 3h, higher than zero) to wait until at least one pod is running
      --prefix   Prefix each log line with the log source (pod name and container name)
  -p, --previous   If true, print the logs for the previous instance of the container in a pod if it exists.
  -l, --selector string   Selector (label query) to filter on, supports '=', '==', and '!='.(e.g. -l key1=value1,key2=value2).
      --since string   Only return logs newer than a relative duration like 5s, 2m, or 3h. Defaults to all logs.
      --since-time string   Only return logs after a specific date (RFC3339). Defaults to all logs.
      --tail int   Lines of recent log file to display. Defaults to -1 with no selector, showing all log lines otherwise 10, if a selector is provided.
      --timestamps   Include timestamps on each line in the log output`,
      logs,
    ),
    verb(
      "exec",
      "exec (POD | TYPE/NAME) [-c CONTAINER] [flags] -- COMMAND [args...] [options]",
      "Execute a command in a container.",
      `
  # Get output from running the 'date' command from pod mypod, using the first container by default
  kubectl exec mypod -- date

  # Get output from running the 'date' command in ruby-container from pod mypod
  kubectl exec mypod -c ruby-container -- date

  # Switch to raw terminal mode; sends stdin to 'bash' in ruby-container from pod mypod
  # and sends stdout/stderr from 'bash' back to the client
  kubectl exec mypod -c ruby-container -i -t -- bash -il

  # Get output from running 'date' command from the first pod of the deployment mydeployment, using the first container by default
  kubectl exec deploy/mydeployment -- date`,
      `
  -c, --container string   Container name. If omitted, use the kubectl.kubernetes.io/default-container annotation for selecting the container to be attached or the first container in the pod will be chosen
  -f, --filename strings   to use to exec into the resource
      --pod-running-timeout string   The length of time (like 5s, 2m, or 3h, higher than zero) to wait until at least one pod is running
  -q, --quiet   Only print output from the remote session
  -i, --stdin   Pass stdin to the container
  -t, --tty   Stdin is a TTY`,
      exec,
    ),
    verb(
      "attach",
      "attach (POD | TYPE/NAME) -c CONTAINER [options]",
      "Attach to a process that is already running inside an existing container.",
      `
  # Get output from running pod mypod; use the first container by default
  kubectl attach mypod

  # Switch to raw terminal mode; sends stdin to 'bash' in ruby-container from pod mypod
  # and sends stdout/stderr from 'bash' back to the client
  kubectl attach mypod -c ruby-container -i -t`,
      `
  -c, --container string   Container name. If omitted, use the kubectl.kubernetes.io/default-container annotation for selecting the container to be attached or the first container in the pod will be chosen
      --pod-running-timeout string   The length of time (like 5s, 2m, or 3h, higher than zero) to wait until at least one pod is running
  -q, --quiet   Only print output from the remote session
  -i, --stdin   Pass stdin to the container
  -t, --tty   Stdin is a TTY`,
      attach,
    ),
    verb(
      "run",
      'run NAME --image=image [--env="key=value"] [--port=port] [--dry-run=server|client] [--overrides=inline-json] [--command] -- [COMMAND] [args...] [options]',
      "Create and run a particular image in a pod.",
      `
  # Start a nginx pod
  kubectl run nginx --image=nginx

  # Start a hazelcast pod and let the container expose port 5701
  kubectl run hazelcast --image=hazelcast/hazelcast --port=5701

  # Start a hazelcast pod and set environment variables "DNS_DOMAIN=cluster" and "POD_NAMESPACE=default" in the container
  kubectl run hazelcast --image=hazelcast/hazelcast --env="DNS_DOMAIN=cluster" --env="POD_NAMESPACE=default"

  # Dry run; print the corresponding API objects without creating them
  kubectl run nginx --image=nginx --dry-run=client

  # Start a busybox pod and keep it in the foreground, don't restart it if it exits
  kubectl run -i -t busybox --image=busybox --restart=Never

  # Start the nginx pod using a different command and custom arguments
  kubectl run nginx --image=nginx --command -- <cmd> <arg1> ... <argN>`,
      `
      --annotations strings   Annotations to apply to the pod.
      --attach   If true, wait for the Pod to start running, and then attach to the Pod as if 'kubectl attach ...' were called.  Default false, unless '-i/--stdin' is set, in which case the default is true.
      --command   If true and extra arguments are present, use them as the 'command' field in the container, rather than the 'args' field which is the default.
      --dry-run   Must be "none", "server", or "client". If client strategy, only print the object that would be sent, without sending it.
      --env strings   Environment variables to set in the container.
      --expose   If true, create a ClusterIP service associated with the pod.  Requires \`--port\`.
      --image string   The image for the container to run.
      --image-pull-policy string   The image pull policy for the container.  If left empty, this value will not be specified by the client and defaulted by the server.
  -l, --labels string   Comma separated labels to apply to the pod. Will override previous values.
      --leave-stdin-open   If the pod is started in interactive mode or with stdin, leave stdin open after the first attach completes. By default, stdin will be closed after the first attach completes.
  -o, --output string   Output format. One of: (json, yaml, name, go-template, go-template-file, template, templatefile, jsonpath, jsonpath-as-json, jsonpath-file).
      --overrides string   An inline JSON override for the generated object. If this is non-empty, it is used to override the generated object. Requires that the object supply a valid apiVersion field.
      --pod-running-timeout string   The length of time (like 5s, 2m, or 3h, higher than zero) to wait until at least one pod is running
      --port string   The port that this container exposes.
      --privileged   If true, run the container in privileged mode.
  -q, --quiet   If true, suppress prompt messages.
      --restart string   The restart policy for this Pod.  Legal values [Always, OnFailure, Never].
      --rm   If true, delete the pod after it exits.  Only valid when attaching to the container, e.g. with '--attach' or with '-i/--stdin'.
  -i, --stdin   Keep stdin open on the container in the pod, even if nothing is attached.
  -t, --tty   Allocate a TTY for the container in the pod.`,
      run,
    ),
    verb(
      "cp",
      "cp <file-spec-src> <file-spec-dest> [options]",
      "Copy files and directories to and from containers.",
      `
  # Copy /tmp/foo_dir local directory to /tmp/bar_dir in a remote pod in the default namespace
  kubectl cp /tmp/foo_dir <some-pod>:/tmp/bar_dir

  # Copy /tmp/foo local file to /tmp/bar in a remote pod in a specific container
  kubectl cp /tmp/foo <some-pod>:/tmp/bar -c <specific-container>

  # Copy /tmp/foo local file to /tmp/bar in a remote pod in namespace <some-namespace>
  kubectl cp /tmp/foo <some-namespace>/<some-pod>:/tmp/bar

  # Copy /tmp/foo from a remote pod to /tmp/bar locally
  kubectl cp <some-namespace>/<some-pod>:/tmp/foo /tmp/bar`,
      `
  -c, --container string   Container name. If omitted, use the kubectl.kubernetes.io/default-container annotation for selecting the container to be attached or the first container in the pod will be chosen
      --no-preserve   The copied file/directory's ownership and permissions will not be preserved in the container
      --retries int   Set number of retries to complete a copy operation from a container.`,
      cp,
    ),
    verb(
      "debug",
      "debug (POD | TYPE[[.VERSION].GROUP]/NAME) [ -- COMMAND [args...] ] [options]",
      "Debug cluster resources using interactive debugging containers.",
      `
  # Create an interactive debugging session in pod mypod and immediately attach to it.
  kubectl debug mypod -it --image=busybox

  # Create an interactive debugging session that sees the processes of the container web
  kubectl debug mypod -it --image=busybox --target=web

  # Create an interactive debugging session on a node and immediately attach to it.
  # The container will run in the host namespaces and the host's filesystem will be mounted at /host
  kubectl debug node/mynode -it --image=busybox`,
      `
      --arguments-only   If specified, everything after -- will be passed to the new container as Args instead of Command.
      --attach   If true, wait for the container to start running, and then attach as if 'kubectl attach ...' were called.
  -c, --container string   Container name to use for debug container.
      --copy-to string   Create a copy of the target Pod with this name.
      --env strings   Environment variables to set in the container.
      --image string   Container image to use for debug container.
      --image-pull-policy string   The image pull policy for the container.
      --profile string   Options are "legacy", "general", "baseline", "netadmin", "restricted" or "sysadmin".
  -q, --quiet   If true, suppress informational messages.
      --same-node   When used with '--copy-to', schedule the copy of target Pod on the same node.
      --share-processes   When used with '--copy-to', enable process namespace sharing in the copy.
  -i, --stdin   Keep stdin open on the container(s) in the pod, even if nothing is attached.
      --target string   When using an ephemeral container, target processes in this container name.
  -t, --tty   Allocate a TTY for the debugging container.`,
      debug,
      "kubectl",
    ),
    verb(
      "debug",
      "debug RESOURCE/NAME [ENV1=VAL1 ...] [-c CONTAINER] [flags] [-- COMMAND] [options]",
      "Launch a command shell to debug a running application.",
      `
  # Start a shell session into a pod using the OpenShift tools image
  oc debug

  # Debug a currently running deployment by creating a new pod
  oc debug deploy/test

  # Debug a node as an administrator
  oc debug node/master-1`,
      `
      --as-root   If true, try to run the container as the root user
  -c, --container string   Container name; defaults to first container
      --image string   Override the image used by the targeted container.
  -I, --no-tty   Force the debug container to not use a TTY.
  -T, --tty   Force a pseudo-terminal to be allocated`,
      ocDebug,
      "oc",
    ),
    verb(
      "rsh",
      "rsh [-c CONTAINER] [flags] (POD | TYPE/NAME) COMMAND [args...] [options]",
      "Open a remote shell session to a container.",
      `
  # Open a shell session on the first container in pod 'foo'
  oc rsh foo

  # Run the command 'cat /etc/resolv.conf' inside pod 'foo'
  oc rsh foo cat /etc/resolv.conf

  # Open a shell session on the container named 'index' inside a pod of your job
  oc rsh -c index job/scheduled`,
      `
  -c, --container string   Container name; defaults to first container
  -f, --filename strings   to use to rsh into the resource
  -T, --no-tty   Disable pseudo-terminal allocation
      --shell string   Path to the shell command
      --timeout int   Request timeout for obtaining a pod from the server; defaults to 10 seconds
  -t, --tty   Force a pseudo-terminal to be allocated`,
      rsh,
      "oc",
    ),
  ];
  const DEFAULTS = { int: "0", strings: "[]" };
  const helpOf = (v, flavor) =>
    `${v.about}\n\nExamples:\n  ${v.examples.replace(/kubectl /g, flavor + " ")}\n\nOptions:\n${v.options
      .map(
        (o) =>
          `    ${o.short ? `-${o.short}, ` : ""}--${o.long}=${o.type ? DEFAULTS[o.type] || "''" : "false"}:\n\t${o.text}`,
      )
      .join(
        "\n\n",
      )}\n\nUsage:\n  ${flavor} ${v.use}\n\nUse "${flavor} options" for a list of global command-line options (applies to all commands).\n`;

  /** One of these verbs, with x: {cl, ns, user, findPod, selects, flavor}. Null: it is another one. */
  IG.podCommand = (word, argv, ctx, x) => {
    const v = VERBS.find((c) => c.names.includes(word) && (!c.only || c.only === x.flavor));
    if (!v) return null;
    const { shell: sh, world: w } = ctx;
    const to = (write) => (text) => {
      if (text) write(text);
      return 0;
    };
    Object.assign(x, { ctx, sh, w, verb: v.names[0], say: to(ctx.out), err: to(ctx.err) });
    x.pass = (ms) => void (ms > 0 && sh.pass(ms));
    const cut = argv.indexOf("--");
    x.rest = cut < 0 ? [] : argv.slice(cut + 1);
    const refuse = (text) => oops(`error: ${text}\nSee '${x.flavor} ${v.names[0]} --help' for usage.`);
    try {
      const c = { options: v.options.concat(GLOBAL), refuse };
      // what follows the pod of `oc rsh pod ls -la` belongs to the command in it
      if (v.names[0] === "rsh") c.stops = true;
      Object.assign(x, parse(c, cut < 0 ? argv : argv.slice(0, cut)));
      if (x.f.help) return { code: x.say(helpOf(v, x.flavor)) };
      if (!x.cl) return null;
      if (x.f.namespace) x.ns = x.f.namespace;
      return { code: v.fn(x) || 0 };
    } catch (e) {
      if (!(e instanceof Stop)) throw e;
      if (e.message) x.err(e.message + "\n");
      return { code: e.code };
    }
  };
  IG.podVerbs = [...new Set(VERBS.flatMap((v) => v.names))];
  IG.podCommandOptions = (word) =>
    (VERBS.find((c) => c.names.includes(word)) || { options: [] }).options.map((o) => "--" + o.long);
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
