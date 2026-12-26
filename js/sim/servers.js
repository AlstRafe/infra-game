/* The servers that images are made for (nginx, Apache, Redis, PostgreSQL, MySQL, whoami, the lab's apps), as programs in
 * a container: what they check and print when they start, where they listen, what they answer and log.
 * IG.servers.run is asked for every command in a container; null: the command starts no server. */
(function (IG) {
  "use strict";
  const { VFS } = IG;
  const accessLine = (h, req, src, r, more = "") =>
    `${src} - - [${IG.strftime("%d/%b/%Y:%T %z", h.world.now())}] "${req.method} ${req.path} HTTP/1.1" ${r.status} ${req.method === "HEAD" ? 0 : String(r.body || "").length}${more}\n`;

  /** Writes a line to a log file; /dev/stdout and /dev/stderr are the output of the container. */
  function write(h, file, text, say) {
    const p = h.vfs.real(file) || file;
    if (/^\/(dev\/stdout|proc\/self\/fd\/1)$/.test(p)) say(1, text);
    else if (/^\/(dev\/stderr|proc\/self\/fd\/2)$/.test(p)) say(2, text);
    else if (h.vfs.isDir(VFS.parent(p))) h.vfs.write(p, text, { append: true });
  }

  /* ---------------------------------------------------------------- nginx */
  // why it does not start: its message, or null
  function nginxProblem(h) {
    const bad = IG.nginx.check(h);
    if (bad) return bad[0].replace(/^nginx: /, "");
    const lost = IG.nginx.upstreams(h).find((u) => !h.finds(u.name));
    return lost ? `[emerg] host not found in upstream "${lost.name}" in ${lost.file}:${lost.line}` : null;
  }
  const nginxStamp = (h, at) => IG.strftime("%Y/%m/%d %T", at === undefined ? h.world.now() : at);
  const nginx = {
    stops: 0,
    check(p, at) {
      const why = nginxProblem(p.h);
      return why && [`${nginxStamp(p.h, at)} ${why.replace("] ", "] 1#1: ")}`, `nginx: ${why}`];
    },
    ports: (p) => IG.nginx.ports(p.h),
    busy: (port) => [`nginx: [emerg] bind() to 0.0.0.0:${port} failed (98: Address already in use)`],
    tls: (h, port) => IG.nginx.tls(h, port),
    make({ h, meta, say }) {
      h.conf = IG.nginx.load(h);
      return (req, src) => {
        const r = IG.nginx.serve(h, Object.assign({}, req, { src }), {
          conf: h.conf,
          server: meta.server,
          readable: (f) => h.canRead(["nginx", "www-data"].find((u) => h.users[u]) || "nobody", f),
          upstream: (q) => h.reach(q),
          log: (text) => write(h, "/var/log/nginx/error.log", text + "\n", say),
        });
        const agent = ` "-" "${req.agent || "curl/8.5.0"}" "-"`;
        if (r.access) write(h, r.access, accessLine(h, req, src, r, agent), say);
        return r;
      };
    },
    /** nginx -s reload: the master reads the files again. */
    reload(h) {
      const old = up(h, "nginx");
      if (old.job.server.log) return void nginx.reread(h, old); // an installed one writes to its own log
      const { say } = old;
      const line = (text, pid = 1) => `${nginxStamp(h)} [notice] ${pid}#${pid}: ${text}\n`;
      const was = h.worker || 30;
      h.worker = was + 13;
      say(
        2,
        [
          line(`signal 1 (SIGHUP) received from ${was + 6}, reconfiguring`),
          line("reconfiguring"),
          line('using the "epoll" event method'),
          line("start worker processes"),
          line(`start worker process ${h.worker}`),
          line("gracefully shutting down", was),
          line("exiting", was),
          line("exit", was),
          line(`signal 17 (SIGCHLD) received from ${was}`),
          line(`worker process ${was} exited with code 0`),
        ].join(""),
      );
      nginx.reread(h, old);
    },
    reread(h, old) {
      h.conf = IG.nginx.load(h);
      const ports = IG.nginx.ports(h);
      h.listen = h.listen.filter((l) => l.svc !== "nginx" || ports.includes(l.port));
      for (const port of ports)
        if (!h.listen.some((l) => l.port === port)) h.listen.push(Object.assign({}, old, { port }));
    },
  };

  /* ---------------------------------------------------------------- Apache */
  const APACHE = (code, name, text) =>
    `<!DOCTYPE HTML PUBLIC "-//IETF//DTD HTML 2.0//EN">\n<html><head>\n<title>${code} ${name}</title>\n</head><body>\n<h1>${name}</h1>\n<p>${text}</p>\n</body></html>\n`;
  const directive = (h, name, or) => {
    const conf = [
      "/usr/local/apache2/conf/httpd.conf",
      "/etc/apache2/ports.conf",
      "/etc/apache2/sites-enabled/000-default.conf",
    ];
    const text = conf.map((p) => h.vfs.read(p) || "").join("\n");
    return (new RegExp(`^\\s*${name}\\s+"?([^"\\s]+)`, "m").exec(text) || [0, or])[1];
  };
  const httpd = {
    stops: 0,
    ports: (p) => [Number(directive(p.h, "Listen", "80")) || 80],
    busy: (port) => [
      `(98)Address already in use: AH00072: make_sock: could not bind to address 0.0.0.0:${port}`,
      "no listening sockets available, shutting down",
      "AH00015: Unable to open logs",
    ],
    make({ h, meta, say }) {
      const root = directive(h, "DocumentRoot", "/usr/local/apache2/htdocs");
      const respond = (req) => {
        const uri = VFS.norm(req.path.split("?")[0], "/");
        const at = VFS.norm("." + uri, root);
        const file = h.vfs.isDir(at) ? VFS.norm("index.html", at) : at;
        const answer = (status, body, type = "text/html; charset=iso-8859-1") => ({
          status,
          body,
          type,
          server: meta.server,
        });
        if (h.vfs.isFile(file))
          return h.canRead("www-data", file)
            ? Object.assign(answer(200, h.vfs.read(file), IG.nginx.TYPES[file.split(".").pop()] || "text/plain"), {
                modified: h.vfs.node(file).mtime,
              })
            : answer(403, APACHE(403, "Forbidden", "You don't have permission to access this resource."));
        if (!h.vfs.isDir(at))
          return answer(404, APACHE(404, "Not Found", "The requested URL was not found on this server."));
        const names = h.vfs.children(at).map((c) => c.name + (c.dir ? "/" : ""));
        return answer(
          200,
          `<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 3.2 Final//EN">\n<html>\n <head>\n  <title>Index of ${uri}</title>\n </head>\n <body>\n<h1>Index of ${uri}</h1>\n<ul>${names.map((n) => `<li><a href="${n}"> ${n}</a></li>\n`).join("")}</ul>\n</body></html>\n`,
        );
      };
      const file = h.vfs.isDir("/var/log/apache2") ? "/var/log/apache2/access.log" : "/dev/stdout";
      return (req, src) => {
        const r = respond(req);
        write(h, file, accessLine(h, req, src, r), say);
        return r;
      };
    },
  };

  /* ---------------------------------------------------------------- Redis */
  const option = (argv, name, or) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : or);
  const redis = {
    stops: 0,
    ports: (p) => [Number(option(p.argv, "--port", 6379)) || 6379],
    busy: (port) => [
      `Warning: Could not create server TCP listening socket *:${port}: bind: Address already in use`,
      `Failed listening on port ${port} (tcp), aborting.`,
    ],
    make({ h, argv }) {
      const conf = {};
      argv.forEach((a, i) => {
        if (a.startsWith("--")) conf[a.slice(2)] = argv[i + 1] || "";
      });
      IG.redis.open(h, conf);
      return null;
    },
    bye: (h) => IG.redis.keep(h), // on SIGTERM
  };

  /* ---------------------------------------------------------------- databases */
  const postgres = {
    stops: 0,
    ports: (p) => [Number(option(p.argv, "-p", 5432)) || 5432],
    busy: () => ['FATAL:  could not create lock file "postmaster.pid": File exists'],
    check({ h }) {
      const { data } = IG.pg.paths(h);
      if (IG.pg.known(h) || !h.vfs.isDir(data) || !h.vfs.children(data).length) return null;
      return [
        `initdb: error: directory "${data}" exists but is not empty`,
        `initdb: hint: If you want to create a new database system, either remove or empty the directory "${data}" or run initdb with an argument other than "${data}".`,
      ];
    },
    /* The database of the first start, with the files of /docker-entrypoint-initdb.d.
     * Returns the lines that they print and, when one has failed, the exit code. */
    first({ h, sh, env }) {
      const { first, conn } = IG.pg.boot(h, env);
      const dir = "/docker-entrypoint-initdb.d";
      const files =
        first && h.vfs.isDir(dir)
          ? h.vfs
              .children(dir)
              .map((c) => c.name)
              .sort()
          : [];
      const lines = first ? ["CREATE DATABASE", "", ""].slice(env.POSTGRES_DB || env.POSTGRES_USER ? 0 : 1) : [];
      if (first && !files.length) lines.push(`/usr/local/bin/docker-entrypoint.sh: ignoring ${dir}/*`);
      for (const f of files) {
        const p = `${dir}/${f}`;
        const text = h.vfs.read(p) || "";
        if (/\.sql$/.test(f)) {
          lines.push(`/usr/local/bin/docker-entrypoint.sh: running ${p}`);
          let at = 0;
          for (const st of IG.pg.split(text)) {
            at = text.indexOf(st, at) + st.length;
            const [r] = IG.pg.run(conn, st, { stop: true });
            if (!r) continue;
            if (r.error)
              return {
                lines: lines.concat(`psql:${p}:${text.slice(0, at).split("\n").length}: ERROR:  ${r.error}`),
                code: 3,
              };
            lines.push(...(IG.pg.format(r) || "").replace(/\n$/, "").split("\n"));
          }
          lines.push("", "");
        } else if (/\.sh$/.test(f)) {
          const can = h.vfs.node(p).mode & 0o111;
          lines.push(`/usr/local/bin/docker-entrypoint.sh: ${can ? "running" : "sourcing"} ${p}`);
          h.runs("postgresql");
          h.listen.push({ port: 5432, addr: "127.0.0.1", proto: "tcp", svc: "postgresql" });
          const r = sh.runArgv(["bash", p]);
          h.listen.pop();
          lines.push(...(r.stdout + r.stderr).replace(/\n$/, "").split("\n"), "");
          if (r.code) return { lines, code: r.code };
        } else lines.push(`/usr/local/bin/docker-entrypoint.sh: ignoring ${p}`);
      }
      return { lines };
    },
    make({ h, say }) {
      h.pg.say = (line) => say(2, line);
      return null;
    },
    known: (h) => IG.pg.known(h), // a volume with a database in it
  };
  const mysql = { stops: 0, ports: () => [3306], make: () => null };

  /* ---------------------------------------------------------------- whoami and the lab's apps */
  const http = {
    ports: (p, port) => [port],
    make: ({ h, meta, say }) => {
      return (req, src) => {
        const r = IG.runtime.respond(meta, req.path, { instance: h.name, ip: h.ip, src, host: req.host });
        if (r && meta.kind === "app") say(1, accessLine(h, req, src, r, ` "-" "${req.agent || "curl/8.5.0"}"`));
        return r || { error: "curl: (52) Empty reply from server" };
      };
    },
  };
  const whoami = Object.assign({ stops: 2 }, http);
  const app = Object.assign({ stops: null }, http);
  const registry = {
    stops: 2,
    ports: (p) => [
      Number(
        String(p.env.REGISTRY_HTTP_ADDR || ":5000")
          .split(":")
          .pop(),
      ) || 5000,
    ],
    busy: (port) => [`time="…" level=fatal msg="listen tcp :${port}: bind: address already in use"`],
    make:
      ({ h, say }) =>
      (req, src) => {
        const r = IG.registry.serve(h, req);
        say(1, accessLine(h, req, src, r, ` "" "${req.agent || "curl/8.5.0"}"`));
        return r;
      },
  };
  const KINDS = { nginx, httpd, redis, postgres, mysql, whoami, registry, app };
  // what goes to the standard error of the server, the rest to its standard output
  const STDERR = {
    nginx: /\[(notice|warn|emerg)\]|^nginx:/,
    httpd: /./,
    postgres: /^[\d-]+ \S+ UTC \[1\]|^initdb: /, // the server that only prepares the data writes to stdout
    mysql: /\[Server\]/,
    whoami: /./,
    registry: /./,
  };

  /* ---------------------------------------------------------------- servers that somebody installed */
  /* apt-get install nginx in an Ubuntu container or an image of one's own: the server writes to its files in /var/log,
   * and without `daemon off;` it goes on in the background, as after `service nginx start`. */
  const isUbuntu = (h) => /^ID=ubuntu/m.test(h.vfs.read("/etc/os-release") || "");
  const INSTALLED = {
    nginx: {
      pkg: "nginx",
      service: "nginx",
      starts: /^\S*\bnginx( -[gc] .+)*$/,
      front: (h, line) =>
        /\bdaemon\s+off\b/.test(line + (h.vfs.read("/etc/nginx/nginx.conf") || "").replace(/#.*/g, "")),
      server: (h) => (isUbuntu(h) ? "nginx/1.24.0 (Ubuntu)" : "nginx/1.22.1"),
      procs: (line) => [
        ["root", `nginx: master process ${line}`],
        ["www-data", "nginx: worker process", 2],
      ],
    },
    httpd: {
      pkg: "apache2",
      service: "apache2",
      starts:
        /^\S*\b(apache2ctl|apachectl)( (-k )?(start|restart|graceful))?( -D ?FOREGROUND)?$|^\S*\bapache2 -D ?FOREGROUND$/,
      front: (h, line) => /-D ?FOREGROUND/.test(line),
      server: (h) => (isUbuntu(h) ? "Apache/2.4.58 (Ubuntu)" : "Apache/2.4.62 (Debian)"),
      says: (h) => [
        `AH00558: apache2: Could not reliably determine the server's fully qualified domain name, using ${h.ip}. Set the 'ServerName' directive globally to suppress this message`,
      ],
      procs: (line, front) => [
        ["root", `/usr/sbin/apache2 ${front ? "-D FOREGROUND" : "-k start"}`],
        ["www-data", `/usr/sbin/apache2 ${front ? "-D FOREGROUND" : "-k start"}`, 2],
      ],
    },
    redis: {
      pkg: "redis-server",
      service: "redis-server",
      starts: /^\S*\bredis-server\b/,
      front: (h, line) => !/--daemonize yes/.test(line),
      logs: { kind: "cache", version: "7.0.15" },
      server: () => "",
      procs: (line, front) => [[front ? "root" : "redis", "redis-server 127.0.0.1:6379"]],
    },
  };
  /** The server of an installed package that a command line starts, or null. */
  function installed(h, argv) {
    const line = argv.join(" ");
    const name = Object.keys(INSTALLED).find((n) => {
      const it = INSTALLED[n];
      return it.starts.test(line) && h.pkgs.has(it.pkg) && IG.inside.programName(h.inside.image.meta) !== n;
    });
    if (!name) return null;
    const it = INSTALLED[name];
    const front = it.front(h, line);
    const meta = Object.assign({ server: it.server(h) }, it.logs);
    return { name, front, meta, prog: { service: it.service, procs: it.procs(line, front) }, says: it.says };
  }
  /** The listener of a server that is up, or undefined. */
  const up = (h, service) => h.listen.find((l) => l.svc === service && !(l.job && l.job.done));
  /** Ends it: the program of the container itself, or one in the background. */
  function stop(h, service, code = 0) {
    const { job } = up(h, service);
    if (job.pid === 1) return void h.inside.end(code);
    if (job.server.bye) job.server.bye();
    job.signal("TERM");
    delete h.services[service];
  }

  function start(sh, argv, io, own = null) {
    const h = sh.inside;
    const { meta } = own || h.inside.image;
    const name = own ? own.name : IG.inside.programName(meta);
    const kind = KINDS[name];
    const prog = own ? own.prog : IG.inside.programOf(meta);
    const behind = !!own && !own.front;
    const job = behind ? IG.daemonOf(sh, argv.join(" ")) : sh.job;
    const env = sh.envObj();
    const at = sh.time();
    const p = { h, sh, argv, meta, env };
    const again = !!(job && job.again) || !!(kind.known && kind.known(h));
    const print = (list, failed) => {
      for (const l of list) sh.writeTo(io, failed || (STDERR[name] && STDERR[name].test(l)) ? 2 : 1, l + "\n");
    };
    const rt =
      own && (behind || !meta.kind)
        ? { ok: true, logs: own.says ? own.says(h) : [], port: 80 }
        : IG.runtime.evaluate(meta, {
            env,
            at,
            again,
            read: (p) => h.vfs.read(p),
            kernel: h.kernel,
            resolveHost: (x) => !!h.finds(x),
            openshift: meta.kind === "web" && sh.user !== "root",
          });
    if (!rt.ok) {
      print(rt.logs, true);
      return rt.exitCode;
    }
    const why = kind.check && kind.check(p, at);
    const ports = why ? [] : kind.ports(p, rt.port);
    const net = h.net || h; // --network host, --network container:…
    const busy = ports.find((port) => net.sockets().some((s) => s.port === port && s.proto.startsWith("tcp")));
    if (why || busy) {
      if (name === "nginx") print(rt.logs.filter((l) => l.includes(".sh")));
      print(why || (kind.busy ? kind.busy(busy) : ["OSError: [Errno 98] Address already in use"]), true);
      if (behind) h.daemons.pop();
      return 1;
    }
    const made = kind.first && kind.first(p);
    if (made) {
      const at1 = rt.logs.findIndex((l) => /ignoring \/docker-entrypoint-initdb/.test(l));
      if (at1 >= 0) rt.logs.splice(at1, 1, ...made.lines);
      if (made.code) {
        print(rt.logs.slice(0, at1 + made.lines.length));
        return made.code;
      }
    }
    print(rt.logs);
    const ctx = { shell: sh, world: sh.world, host: net, io, name: argv[0], out: (t) => sh.writeTo(io, 1, t) };
    const r = IG.listen(ctx, {
      ports,
      job,
      proc: VFS.base(argv[0] === "httpd-foreground" ? "httpd" : argv[0]),
      make: ({ port, say }) => ({
        svc: prog.service || "app",
        tls: !!kind.tls && kind.tls(h, port),
        at: h,
        serve: kind.make({ h, sh, argv, meta, env, again, say }),
        say,
      }),
    });
    if (r) {
      sh.writeTo(io, 1, r.stdout);
      sh.writeTo(io, 2, r.stderr);
      return r.code;
    }
    if (prog.service) h.runs(prog.service);
    if (job)
      job.server = {
        procs: prog.procs || [[sh.user, argv.join(" ")]],
        stops: kind.stops,
        bye: kind.bye && (() => kind.bye(h)),
        log: !!own,
      };
    if (!behind) sh.pass(Infinity);
    return 0;
  }
  /** The command starts the server of the image: its exit code. Null: it is another command. */
  function run(sh, argv, io) {
    const { meta } = sh.inside.inside.image;
    if (argv[0] === "/hello" && meta.prog === "hello") {
      sh.writeTo(io, 1, IG.inside.HELLO);
      return 0;
    }
    // docker exec web nginx, while one is running: the command itself says why it cannot start (cmd/sysutils.js)
    if (VFS.base(argv[0]) === "nginx" && up(sh.inside, "nginx")) return null;
    const own = installed(sh.inside, argv);
    if (own) return start(sh, argv, io, own);
    return IG.inside.isServer(meta, argv) && !(meta.kind === "app" && meta.files) ? start(sh, argv, io) : null;
  }

  IG.servers = { run, up, stop, isUbuntu, nginxReload: nginx.reload, nginxProblem, nginxStamp };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
