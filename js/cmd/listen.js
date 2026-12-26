/* Programs that wait for connections until somebody stops them: python3 -m http.server, nc -l, kubectl
 * port-forward and the tunnels of ssh. In the background (&) they stay as a job and listen on their host: ss shows
 * them, curl and nc reach them, a firewall may keep others out. In the foreground nothing else could be typed until
 * Ctrl+C. */
(function (IG) {
  "use strict";
  const { VFS } = IG;
  const fail = (stderr, code = 1) => ({ stdout: "", stderr: stderr + "\n", code });
  const inUse = (h, port) => h.sockets().some((s) => s.port === port && s.proto.startsWith("tcp"));
  const isPort = (s) => /^\d+$/.test(s) && Number(s) > 0 && Number(s) < 65536;

  /* Starts to listen. `proc` and `port` as ss shows them, `serve(req, from)` answers an HTTP request, `take(text)`
   * gets what nc sends; both may print with `say`. Returns the result of the command. */
  function listen(
    ctx,
    { ports, addr = "0.0.0.0", host = ctx.host, job = ctx.shell.job, proc, banner = "", bye = "", make },
  ) {
    const sh = ctx.shell;
    if (!job && sh.deadline === Infinity)
      return {
        stdout: `${banner}^C\n${bye}`,
        stderr: IG.t(
          "ℹ 待ち受けている間はほかのコマンドを打てないため、ここで Ctrl+C を押した扱いにしました。末尾に & を付けると待ち受けを続けます（例: {0} &）。止めるときは kill %1 です。\n",
          { 0: sh.history[sh.history.length - 1] || ctx.name },
        ),
        code: 130,
      };
    if (banner) ctx.out(banner);
    if (!job) return ""; // `timeout 5 nc -l 80`: nobody connects in the meantime
    let top = sh;
    while (top.parentShell) top = top.parentShell;
    // what it prints later: into its file, or on the terminal while the login that started it is in front
    const say = (fd, text) => {
      // a program in a container: its output is kept for `docker logs`
      if (job.log) return void job.log.push({ at: ctx.world.now(), text, err: fd === 2 });
      const sink = ctx.io.fd[fd];
      if (!sink || !sink.term || job.depth === top.stack.length) top.sinkWrite(sink, text);
    };
    const { frame } = sh;
    for (const port of ports) {
      const entry = Object.assign(
        { port, addr, proc, pid: job.pid, job, at: sh.inside || host },
        make({ port, job, say }),
      );
      const { serve } = entry;
      if (serve)
        entry.serve = (req, from) =>
          req.scheme === "https" && !entry.tls
            ? { error: "curl: (35) OpenSSL/3.0.13: error:0A00010B:SSL routines::wrong version number" }
            : sh.back(frame, () => serve(req, from));
      host.listen.push(entry);
    }
    return "";
  }
  IG.listen = listen;

  /* ================================================================ python3 -m http.server */
  const PAGE =
    '<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01//EN" "http://www.w3.org/TR/html4/strict.dtd">\n<html>\n<head>\n<meta http-equiv="Content-Type" content="text/html; charset=utf-8">\n';
  // the files of a folder over HTTP, with the log that http.server writes. ctx: {host, user, world, env}
  function fileServer(ctx, dir, say, version) {
    const fs = ctx.host.vfs;
    const may = (p) => ctx.host.canRead(ctx.user, p);
    const log = (from, text) =>
      say(
        2,
        `${from} - - [${IG.strftime("%d/%b/%Y %T", ctx.world.now(), IG.zoneFor(ctx, ctx.world.now()))}] ${text}\n`,
      );
    return (req, from) => {
      const file = decodeURIComponent(req.path.split("?")[0]);
      const at = VFS.norm("." + file, dir, dir);
      const index = fs.isDir(at) ? VFS.norm("index.html", at, at) : at;
      const server = `SimpleHTTP/0.6 Python/${version}`;
      let status = 200;
      let body;
      let type = "text/html; charset=utf-8";
      let modified;
      if (fs.isFile(index) && may(index)) {
        body = fs.read(index) || "";
        type = IG.nginx.TYPES[index.split(".").pop()] || "application/octet-stream";
        modified = fs.node(index).mtime;
      } else if (fs.isDir(at) && may(at)) {
        const names = fs.children(at).map((k) => IG.util.escapeHtml(k.name + (k.dir ? "/" : "")));
        body = `${PAGE}<title>Directory listing for ${file}</title>\n</head>\n<body>\n<h1>Directory listing for ${file}</h1>\n<hr>\n<ul>\n${names.map((n) => `<li><a href="${n}">${n}</a></li>\n`).join("")}</ul>\n<hr>\n</body>\n</html>\n`;
      } else {
        status = 404;
        log(from, "code 404, message File not found");
        body = `${PAGE}<title>Error response</title>\n</head>\n<body>\n<h1>Error response</h1>\n<p>Error code: 404</p>\n<p>Message: File not found.</p>\n<p>Error code explanation: HTTPStatus.NOT_FOUND - Nothing matches the given URI.</p>\n</body>\n</html>\n`;
      }
      log(from, `"${req.method} ${req.path} HTTP/1.1" ${status} -`);
      return {
        status,
        body: req.method === "HEAD" ? "" : body,
        length: IG.httpHead.bytes(body),
        type,
        modified,
        server,
      };
    };
  }
  IG.fileServer = fileServer;
  /* python3 -m json.tool: JSON with an indent of four, everything outside ASCII as \\uXXXX */
  function jsonTool(args, ctx) {
    const bad = (text) =>
      fail(
        `usage: python -m json.tool [-h] [--sort-keys] [--no-ensure-ascii] [--json-lines] [--indent INDENT | --tab | --no-indent | --compact] [infile] [outfile]\npython -m json.tool: error: ${text}`,
        2,
      );
    let indent = "    ";
    let ascii = true;
    let sort = false;
    let file = null;
    for (let i = 0; i < args.length; i++) {
      const [, opt, value] = /^(--[a-z-]+)=?(.*)$/.exec(args[i]) || [];
      if (!opt) file = args[i];
      else if (opt === "--indent") indent = " ".repeat(Math.min(10, Number(value || args[++i]) || 0));
      else if (opt === "--tab") indent = "\t";
      else if (opt === "--compact") indent = "";
      else if (opt === "--sort-keys") sort = true;
      else if (opt === "--no-ensure-ascii") ascii = false;
      else return bad(`unrecognized arguments: ${args[i]}`);
    }
    let text = ctx.stdin;
    if (file && file !== "-") {
      const p = ctx.resolve(file);
      const why = !ctx.vfs.isFile(p)
        ? "[Errno 2] No such file or directory"
        : ctx.shell.canRead(p)
          ? ""
          : "[Errno 13] Permission denied";
      if (why) return bad(`argument infile: can't open '${file}': ${why}: '${file}'`);
      text = ctx.vfs.read(p) || "";
    }
    const ordered = (v) =>
      Array.isArray(v)
        ? v.map(ordered)
        : v && typeof v === "object"
          ? Object.fromEntries(
              Object.keys(v)
                .sort()
                .map((k) => [k, ordered(v[k])]),
            )
          : v;
    try {
      const data = JSON.parse(text);
      const res = JSON.stringify(sort ? ordered(data) : data, null, indent);
      return (
        (ascii ? res.replace(/[\u0080-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")) : res) +
        "\n"
      );
    } catch (e) {
      const at = Math.min(text.length, Number((/position (\d+)/.exec(e.message) || [])[1] || 0));
      const what = /property name/.test(e.message)
        ? "Expecting property name enclosed in double quotes"
        : /',' or/.test(e.message)
          ? "Expecting ',' delimiter"
          : /':'/.test(e.message)
            ? "Expecting ':' delimiter"
            : /non-whitespace/.test(e.message)
              ? "Extra data"
              : "Expecting value";
      const before = text.slice(0, at).split("\n");
      return fail(`${what}: line ${before.length} column ${before[before.length - 1].length + 1} (char ${at})`);
    }
  }
  IG.jsonTool = jsonTool;
  /** python3 -m http.server [port]; me: the Python that runs it */
  IG.httpServer = (argv, ctx, me) => {
    const net = ctx.host.net || ctx.host;
    let port = "8000";
    let addr = "0.0.0.0";
    let dir = ctx.cwd;
    for (let i = 0; i < argv.length; i++) {
      const [, opt, value] = /^(-b|--bind|-d|--directory)=?(.*)$/.exec(argv[i]) || [];
      if (!opt) port = argv[i];
      else if (/b/.test(opt)) addr = value || argv[++i];
      else dir = ctx.resolve(value || argv[++i]);
    }
    if (!isPort(port))
      return fail(
        `usage: server.py [-h] [--cgi] [--bind ADDRESS] [--directory DIRECTORY] [port]\nserver.py: error: argument port: invalid int value: '${port}'`,
        2,
      );
    const why = inUse(net, +port)
      ? "OSError: [Errno 98] Address already in use"
      : +port < 1024 && !ctx.root && !ctx.inside
        ? "PermissionError: [Errno 13] Permission denied"
        : "";
    if (why)
      return fail(
        `Traceback (most recent call last):\n  File "<frozen runpy>", line 198, in _run_module_as_main\n  File "/usr/lib/python${me.short}/http/server.py", line 1307, in <module>\n    test(\n${why}`,
      );
    const r = listen(ctx, {
      ports: [+port],
      addr,
      host: net,
      proc: "python3",
      banner: `Serving HTTP on ${addr} port ${port} (http://${addr}:${port}/) ...\n`,
      bye: "Keyboard interrupt received, exiting.\n",
      make: ({ say }) => ({ serve: fileServer(ctx, dir, say, me.version) }),
    });
    return r || { stdout: "", endless: true };
  };

  /* ================================================================ nc -l (called by nc) */
  IG.ncListen = (ctx, flags, port) => {
    if (!isPort(port)) return fail(`nc: ${port ? `invalid port ${port}` : "missing port number"}`);
    if (inUse(ctx.host, +port)) return fail("nc: Address already in use");
    if (+port < 1024 && !ctx.root) return fail("nc: Permission denied");
    if (flags.has("v")) ctx.err(`Listening on 0.0.0.0 ${port}\n`);
    return listen(ctx, {
      ports: [+port],
      proc: "nc",
      make: ({ job, say }) => {
        // without -k the first connection is the last one
        const take = (text, from) => {
          if (flags.has("v")) say(2, `Connection received on ${from} ${40000 + (IG.util.hash(from + port) % 20000)}\n`);
          say(1, text);
          if (!flags.has("k")) job.finish();
        };
        const serve = (req, from) => {
          take(
            `${req.method} ${req.path} HTTP/1.1\nHost: ${req.host}:${req.port}\nUser-Agent: curl/7.81.0\nAccept: */*\n\n`,
            from,
          );
          return { error: "curl: (52) Empty reply from server" };
        };
        return { take, serve };
      },
    });
  };

  /* ================================================================ ssh -L, ssh -R (called by ssh) */
  /* -L 8080:db01:80 listens here and goes on from the server, -R 9000:localhost:3000 the other way round.
   * `detach` is ssh -f: it goes to the background by itself, and `jobs` does not know it. */
  IG.sshTunnel = (ctx, server, { L, R, words, detach }) => {
    const sh = ctx.shell;
    const tunnels = [];
    for (const [kind, specs, here, via] of [
      ["local", L, ctx.host, server],
      ["remote", R, server, ctx.host],
    ])
      for (const spec of specs) {
        const [, bind, port, name, to] = /^(?:([^:]*):)?(\d+):([^:]+):(\d+)$/.exec(spec) || [];
        if (!isPort(port || "") || !isPort(to)) return fail(`Bad ${kind} forwarding specification '${spec}'`, 255);
        const why = inUse(here, +port)
          ? "Address already in use"
          : +port < 1024 && !ctx.root
            ? "Permission denied"
            : "";
        if (why)
          return fail(
            kind === "local"
              ? `bind [127.0.0.1]:${port}: ${why}\nchannel_setup_fwd_listener_tcpip: cannot listen to port: ${port}\nCould not request local forwarding.`
              : `Error: remote port forwarding failed for listen port ${port}`,
            255,
          );
        tunnels.push({
          here,
          port: +port,
          addr: /^(\*|0\.0\.0\.0)$/.test(bind) ? "0.0.0.0" : "127.0.0.1",
          via,
          name,
          to: +to,
        });
      }
    let job = sh.job;
    if (detach && !job) {
      const last = sh.vars["!"];
      job = sh.addJob(words, words);
      job.ms = Infinity;
      job.disowned = true;
      if (last === undefined) delete sh.vars["!"];
      else sh.vars["!"] = last;
    }
    if (!tunnels.length) return listen(ctx, { ports: [], job, proc: "ssh", make: () => ({}) });
    let res = /** @type {any} */ ("");
    for (const t of tunnels) {
      const serve = (req) => {
        const r = ctx.world.route(Object.assign({}, req, { host: t.name, port: t.to }), {
          kind: "host",
          host: t.via.name,
        });
        if (r && !/^curl: \((6|7|28)\)/.test(r.error || "")) return r;
        const why = !r
          ? "Name or service not known"
          : /Timeout/.test(r.error)
            ? "Connection timed out"
            : /No route/.test(r.error)
              ? "No route to host"
              : "Connection refused";
        return { why, error: "curl: (52) Empty reply from server" };
      };
      res = listen(ctx, {
        ports: [t.port],
        addr: t.addr,
        host: t.here,
        job,
        proc: t.here === ctx.host ? "ssh" : "sshd",
        make: ({ say }) => ({
          tunnel: { from: t.via, host: t.name, port: t.to },
          serve: (req) => {
            const r = serve(req);
            if (r.why) say(2, `channel 2: open failed: connect failed: ${r.why}\n`);
            return r;
          },
        }),
      });
      if (res) break; // in the foreground: stopped with Ctrl+C
    }
    return res;
  };
  /** The other end of a tunnel that listens on a port of this host: {from: host, host: name, port}. */
  IG.tunnelAt = (h, port) => (h.sockets().find((s) => s.port === Number(port) && s.tunnel) || {}).tunnel || null;

  /* ================================================================ kubectl port-forward */
  IG.portForward = (ctx, cl, ns, target, specs, findPod) => {
    if (!target || !specs.length) return fail("error: TYPE/NAME and list of ports are required for port-forward");
    const [kind, name] = target.includes("/") ? target.split("/") : ["pod", target];
    let pod;
    let svc = null;
    if (/^(svc|service|services)$/.test(kind)) {
      svc = cl.get("Service", ns, name);
      if (!svc) return fail(`Error from server (NotFound): services "${name}" not found`);
      const eps = cl.endpoints(svc);
      if (!eps.length) return fail("error: timed out waiting for the condition"); // nothing ready behind it
      pod = eps[0].pod;
    } else {
      const r = findPod(cl, ns, target);
      if (r.error) return fail(r.error);
      pod = r.pod;
    }
    const state = cl.podStatus(pod);
    if (state.phase !== "Running")
      return fail(`error: unable to forward port because pod is not running. Current status=${state.phase}`);
    const pairs = [];
    for (const s of specs) {
      const [local, remote] = s.includes(":") ? s.split(":") : [s, s];
      if (!isPort(remote) || (local && !isPort(local)))
        return fail(`error: error parsing remote port string '${remote}'`);
      const entry = svc && svc.spec.ports.find((p) => p.port === +remote);
      if (svc && !entry) return fail(`error: Service ${name} does not have a service port ${remote}`);
      // ":80" lets kubectl choose a free local port
      const here = local ? +local : 40000 + (IG.util.hash(target + remote) % 20000);
      if (here < 1024 && !ctx.root)
        return fail(
          `Unable to listen on port ${here}: Listeners failed to create with the following errors: [unable to create listener: Error listen tcp4 127.0.0.1:${here}: bind: permission denied]\nerror: unable to listen on any of the requested ports: [{${here} ${remote}}]`,
        );
      if (inUse(ctx.host, here))
        return fail(
          `Unable to listen on port ${here}: Listeners failed to create with the following errors: [unable to create listener: Error listen tcp4 127.0.0.1:${here}: bind: address already in use]\nerror: unable to listen on any of the requested ports: [{${here} ${remote}}]`,
        );
      pairs.push({ here, there: entry ? cl.targetFor(pod, entry.targetPort) : +remote });
    }
    return listen(ctx, {
      ports: pairs.map((p) => p.here),
      addr: "127.0.0.1",
      proc: "kubectl",
      banner: pairs
        .map(
          (p) => `Forwarding from 127.0.0.1:${p.here} -> ${p.there}\nForwarding from [::1]:${p.here} -> ${p.there}\n`,
        )
        .join(""),
      make: ({ port, job, say }) => ({
        tls: true, // whatever comes goes on to the pod
        peer: () =>
          cl.pods.includes(pod)
            ? cl.peer("127.0.0.1", pairs.find((p) => p.here === port).there, {
                kind: "pod",
                cluster: cl.name,
                ns: pod.ns,
                pod: pod.name,
              })
            : { why: "refused" },
        serve: (req) => {
          const { there } = pairs.find((p) => p.here === port);
          say(1, `Handling connection for ${port}\n`);
          const r = cl.pods.includes(pod) && cl.podHttp(pod, there, req);
          if (r) return r;
          // nothing listens there, or the pod is gone: kubectl gives up
          say(
            2,
            `E${IG.strftime("%m%d %T", ctx.world.now())}.000000   ${job.pid} portforward.go:424] "Unhandled Error" err="an error occurred forwarding ${port} -> ${there}: error forwarding port ${there} to pod ${pod.name}: exit status 1: connect: Connection refused"\nerror: lost connection to pod\n`,
          );
          job.code = 1;
          job.finish();
          return { error: "curl: (52) Empty reply from server" };
        },
      }),
    });
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
