/* node, npm, npx, yarn and nodemon: a process is an IG.Node (sim/node.js), its JavaScript runs in sim/jslang.js. */
(function (IG) {
  "use strict";
  const C = (IG.commands = IG.commands || {});
  const { VFS } = IG;
  const U = IG.util;
  const fail = (stderr, code = 1) => ({ stdout: "", stderr: stderr + "\n", code });

  /* ================================================================ which Node.js */
  /** {version, npm}: that of the image, or the package of the system. */
  function nodeOf(h) {
    const meta = h.inside ? h.inside.image.meta : {};
    if (meta.runtime === "node") {
      const version = meta.runtimeVersion || meta.version || "20.18.0";
      const major = Number(version.split(".")[0]);
      return { version, npm: major >= 22 ? "10.9.0" : major >= 20 ? "10.8.2" : major >= 18 ? "10.8.2" : "8.19.4" };
    }
    if (h.system && h.system.applets) return { version: "20.15.1", npm: "10.8.0" };
    if (h.os === "rhel") return { version: "16.20.2", npm: "8.19.4" };
    const release = h.vfs.read("/etc/os-release") || "";
    if (/^VERSION_ID="?12/m.test(release)) return { version: "18.19.0", npm: "9.2.0" };
    if (/24\.04/.test(release)) return { version: "18.19.1", npm: "9.2.0" };
    return { version: "12.22.9", npm: "8.5.1" };
  }

  /* ================================================================ a process */
  function make(ctx, argv) {
    const sh = ctx.shell;
    const h = ctx.host;
    const state = { say: null, cwd: ctx.cwd }; // say: gets the output once a server listens
    const net = h.net || h;
    const node = new IG.Node({
      sh,
      host: h,
      env: Object.assign({}, ctx.env),
      argv,
      cwd: () => state.cwd,
      chdir: (d) => (state.cwd = VFS.norm(d, state.cwd)),
      version: nodeOf(h).version,
      room: IG.roomOf(h),
      full: () => h.inside && h.inside.full && h.inside.full(),
      pid: sh.job && sh.job.log ? 1 : sh.job ? sh.job.pid : 4243,
      tty: !!(ctx.io && ctx.io.fd && ctx.io.fd[1] && ctx.io.fd[1].term) && !ctx.hasStdin,
      stdin: ctx.stdin,
      rounds: sh.rounds || 10,
      out: (t) => (state.say ? state.say(1, t) : ctx.out(t)),
      err: (t) => (state.say ? state.say(2, t) : ctx.err(t)),
      now: () => (state.say ? ctx.world.now() : sh.time()),
      sleep: (ms) => {
        if (state.say) IG.clock.offset += Math.min(ms, 30e3);
        else sh.pass(ms);
      },
      taken: (port) => net.sockets().some((s) => s.port === port && s.proto.startsWith("tcp")),
      privileged: h.inside ? null : () => sh.user === "root",
      http: (url, how) => ctx.world.http(url, sh.from(), how),
      peer: (name, port) => ctx.world.peer(name === h.name ? "localhost" : name, port, sh.from()),
      ip: (name) => (ctx.world.peer(name, 1, sh.from()) || {}).ip || null,
      pg: (c) =>
        IG.pg.connect(ctx.world, h, Object.assign({ osUser: sh.user, env: ctx.env, home: sh.home(), vfs: h.vfs }, c)),
      exec: (cmd) => sh.runLine(cmd),
      down: (code) => {
        if (h.inside && sh.job && sh.job.log) h.inside.end(code);
        else if (sh.job) {
          sh.job.finish();
          sh.job.code = code || 0;
        }
      },
    });
    return { node, state };
  }
  /** What becomes of a program after its first run: r = {code}, {serving} or {endless}. */
  function finish(ctx, { node, state }, r) {
    const sh = ctx.shell;
    if (node.killed && !(sh.job && sh.job.log)) ctx.err("Killed\n");
    if (r.code !== undefined) return { stdout: "", code: r.code };
    const alone = !sh.job && sh.deadline === Infinity;
    if (sh.job)
      sh.job.server = {
        procs: [[sh.user, [ctx.name || "node"].concat(ctx.argv || []).join(" ")]],
        // process 1 ends at SIGTERM only when the program listens for it
        ask: (sig) => {
          const name = `SIG${sig}`;
          if (!node.process.listenerCount(name)) return undefined;
          const end = node.run(() => node.process.emit(name, name, sig === "INT" ? 2 : 15));
          return end.code === undefined ? null : end.code;
        },
      };
    if (!node.servers.length) {
      if (!alone) return { stdout: "", endless: true };
      ctx.err("^C\n");
      ctx.err(IG.t("ℹ 終わらないプログラムなので、ここで Ctrl+C を押した扱いにしました。\n"));
      return { stdout: "", code: 130 };
    }
    const [{ host }] = node.servers;
    const bad = IG.listen(ctx, {
      ports: node.servers.map((s) => s.port),
      addr: !host || /^(0\.0\.0\.0|::)$/.test(host) ? "0.0.0.0" : host === "localhost" ? "127.0.0.1" : host,
      host: ctx.host.net || ctx.host,
      proc: "node",
      make: ({ port, say }) => {
        state.say = say;
        return {
          at: ctx.host,
          serve: (req, src) => {
            const s = node.servers.find((x) => x.port === port);
            return s ? node.handle(s, req, src) : { error: "curl: (52) Empty reply from server" };
          },
        };
      },
    });
    if (bad) return bad;
    return { stdout: "", endless: !!sh.job };
  }

  /* ================================================================ node */
  const HELP = `Usage: node [options] [ script.js ] [arguments]
       node inspect [options] [ script.js | host:port ] [arguments]

Options:
  -                           script read from stdin (default if no
                              file name is provided, interactive mode
                              if a tty)
  -c, --check                 syntax check script without executing
  -e, --eval=...              evaluate script
  -h, --help                  print node command line options
      --input-type=...        set module type for string input
  -i, --interactive           always enter the REPL even if stdin
                              does not appear to be a terminal
  -p, --print [...]           evaluate script and print result
  -r, --require=...           CommonJS module to preload (option can
                              be repeated)
  -v, --version               print Node.js version
      --watch                 run in watch mode
      --env-file=...          set environment variables from supplied
                              file`;
  function repl(ctx, me) {
    const p = make(ctx, ["/usr/local/bin/node"]);
    const { node } = p;
    node.repl = true;
    let buf = "";
    return {
      name: "node",
      prompt: () => (buf ? "... " : "> "),
      stop() {
        const had = buf;
        buf = "";
        return had ? {} : { out: "(To exit, press Ctrl+C again or Ctrl+D or type .exit)\n" };
      },
      line(raw) {
        if (!buf && /^\.(exit|help|clear|editor|break)\s*$/.test(raw)) {
          if (/exit/.test(raw)) return { done: true };
          if (!/help/.test(raw)) return {};
          return {
            out: ".break    Sometimes you get stuck, this gets you out\n.clear    Alias for .break\n.editor   Enter editor mode\n.exit     Exit the REPL\n.help     Print this help message\n.load     Load JS from a file into the REPL session\n.save     Save all evaluated commands in this REPL session to a file\n\nPress Ctrl+C to abort current expression, Ctrl+D to exit the REPL\n",
          };
        }
        buf += (buf ? "\n" : "") + raw;
        if (!buf.trim()) {
          buf = "";
          return {};
        }
        let out = "";
        let err = "";
        Object.assign(node.o, { out: (t) => (out += t), err: (t) => (err += t) });
        const r = node.type(buf);
        if (r.more) return {};
        buf = "";
        return { out: out + (r.text || ""), err, done: r.code !== undefined, code: r.code || 0 };
      },
      version: me.version,
    };
  }
  C.node = (argv, ctx) => {
    ctx.argv = argv;
    const me = nodeOf(ctx.host);
    const exe =
      ctx.host.inside && ctx.host.inside.image.meta.runtime === "node" ? "/usr/local/bin/node" : "/usr/bin/node";
    const before = [];
    let i = 0;
    let code = null;
    let print = false;
    let check = false;
    let watch = false;
    let module = false;
    let stay = false;
    for (; i < argv.length && /^-./.test(argv[i]); i++) {
      const [, name, given] = /^(--?[^=]+)(?:=(.*))?$/s.exec(argv[i]);
      const value = () => (given === undefined ? argv[++i] : given);
      if (/^(-v|--version)$/.test(name)) return `v${me.version}`;
      if (/^(-h|--help)$/.test(name)) return HELP;
      if (/^(-e|--eval|-p|--print|-pe|-ep)$/.test(name)) {
        if (/p/.test(name.replace("--eval", ""))) print = true;
        code = value();
        if (code === undefined) return fail(`${exe}: ${name} requires an argument`, 9);
      } else if (/^(-c|--check)$/.test(name)) check = true;
      else if (/^(-i|--interactive)$/.test(name)) stay = true;
      else if (/^(-r|--require|--import)$/.test(name)) before.push(value());
      else if (name === "--input-type") module = value() === "module";
      else if (name === "--env-file") {
        const f = value();
        const text = ctx.vfs.read(ctx.resolve(f));
        if (!ctx.vfs.isFile(ctx.resolve(f))) return fail(`${exe}: ${f}: not found`, 9);
        for (const l of text.split("\n")) {
          const m = /^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*?)\s*$/.exec(l);
          if (m && ctx.env[m[1]] === undefined)
            ctx.env = Object.assign({}, ctx.env, { [m[1]]: m[2].replace(/^(["'`])(.*)\1$/, "$2") });
        }
      } else if (/^--watch/.test(name)) watch = true;
      else if (
        !/^--(inspect|max|trace|no-|enable|experimental|stack|unhandled|title|use|abort|disable|throw|dns|openssl|icu|redirect|heap|cpu)/.test(
          name,
        )
      )
        return fail(`${exe}: bad option: ${argv[i]}`, 9);
    }
    const rest = argv.slice(i);
    const [what] = rest;
    if (code !== null) {
      const p = make(ctx, [exe].concat(rest));
      return finish(ctx, p, p.node.evaluate(code, { print, module }));
    }
    if (what === undefined && !ctx.hasStdin) {
      if (!ctx.io || !ctx.io.fd[1] || !ctx.io.fd[1].term || (ctx.shell.job && !stay)) return { stdout: "", code: 0 };
      ctx.shell.repl = repl(ctx, me);
      return `Welcome to Node.js v${me.version}.\nType ".help" for more information.`;
    }
    if (what === undefined || what === "-") {
      const p = make(ctx, [exe, "-"].concat(rest.slice(1)));
      const src = ctx.stdin;
      p.node.o.stdin = "";
      return finish(ctx, p, p.node.evaluate(src, { module }));
    }
    const v = ctx.vfs;
    const at = ctx.resolve(what);
    const file = [at, `${at}.js`, `${at}.json`].find((x) => v.isFile(x)) || (v.isDir(at) && entry(v, at));
    const p = make(ctx, [exe, file || at].concat(rest.slice(1)));
    if (!file) {
      const text = `Cannot find module '${at}'`;
      return fail(
        `node:internal/modules/cjs/loader:1228\n  throw err;\n  ^\n\nError: ${text}\n    at Module._resolveFilename (node:internal/modules/cjs/loader:1225:15)\n    at Module._load (node:internal/modules/cjs/loader:1051:27)\n    at Function.executeUserEntryPoint [as runMain] (node:internal/modules/run_main:174:12)\n    at node:internal/main/run_main_module:28:49 {\n  code: 'MODULE_NOT_FOUND',\n  requireStack: []\n}\n\nNode.js v${me.version}`,
      );
    }
    if (!ctx.shell.canRead(file))
      return fail(
        `node:internal/modules/cjs/loader:1465\n  ...\nError: EACCES: permission denied, open '${file}'\n\nNode.js v${me.version}`,
      );
    if (check) {
      try {
        IG.js.parse(v.read(file), { module: p.node.isModule(file) });
        return "";
      } catch (e) {
        if (!(e instanceof IG.js.Bad)) throw e;
      }
    }
    if (watch)
      ctx.err(
        `(node:${p.node.o.pid}) ExperimentalWarning: Watch mode is an experimental feature and might change at any time\n(Use \`node --trace-warnings ...\` to show where the warning was created)\n`,
      );
    for (const b of before) p.node.o.preload = (p.node.o.preload || []).concat(b);
    return finish(ctx, p, p.node.runFile(file));
  };
  C.nodejs = C.node;
  /** The file that a folder stands for. */
  function entry(v, dir) {
    let main = "index.js";
    try {
      main = JSON.parse(v.read(`${dir}/package.json`) || "{}").main || main;
    } catch {
      /* index.js */
    }
    return (
      [`${dir}/${main}`, `${dir}/${main}.js`, `${dir}/index.js`].map((x) => VFS.norm(x)).find((x) => v.isFile(x)) ||
      null
    );
  }
  /* The commands of packages: scripts that begin with #!/usr/bin/env node, in node_modules/.bin or /usr/local/bin. */
  const BINS = {};
  /** A script for node: a command that this simulator knows, or a program of one's own. */
  IG.runNode = (path, argv, ctx) => {
    const name = VFS.base(path);
    if (/\/node_modules\/\.bin\//.test(path) || IG.Node.isStub(ctx.vfs.read(path))) {
      if (BINS[name]) return BINS[name](argv.slice(1), ctx);
      return { stdout: "", stderr: IG.t("ℹ {0} の実行はこのシミュレータでは未対応です。\n", { 0: name }), code: 1 };
    }
    return C.node([path].concat(argv.slice(1)), ctx);
  };
  BINS["cross-env"] = (argv, ctx) => {
    const i = argv.findIndex((a) => !/^\w+=/.test(a));
    if (i < 0) return "";
    return { stdout: "", code: ctx.shell.invoke(["env"].concat(argv), ctx.io) };
  };
  BINS.nodemon = (argv, ctx) => {
    if (/^(-v|--version)$/.test(argv[0] || "")) return "3.1.9";
    const own = [];
    const rest = argv.slice();
    while (/^-/.test(rest[0] || "")) {
      own.push(rest.shift());
      if (/^(-w|--watch|-e|--ext|-i|--ignore|-x|--exec|--delay)$/.test(own[own.length - 1])) own.push(rest.shift());
    }
    const x = own.findIndex((a) => /^(-x|--exec)$/.test(a));
    const file = rest.length || x >= 0 ? rest : [entry(ctx.vfs, ctx.cwd) || "index.js"].map((p) => VFS.base(p));
    const line = x >= 0 ? [own[x + 1]].concat(rest).join(" ") : `node ${file.join(" ")}`;
    ctx.out(
      `[nodemon] 3.1.9\n[nodemon] to restart at any time, enter \`rs\`\n[nodemon] watching path(s): *.*\n[nodemon] watching extensions: ${/\.ts/.test(line) ? "ts,json" : "js,mjs,cjs,json"}\n[nodemon] starting \`${line}\`\n`,
    );
    const code = ctx.shell.invoke(x >= 0 ? ["sh", "-c", line] : ["node"].concat(file), ctx.io);
    if (!ctx.shell.job || !ctx.shell.job.server)
      ctx.out(
        code
          ? "[nodemon] app crashed - waiting for file changes before starting...\n"
          : "[nodemon] clean exit - waiting for changes before restart\n",
      );
    return { stdout: "", code, endless: !!ctx.shell.job };
  };

  /* ================================================================ npm */
  // name: [version, how many packages come with it, its commands]
  const NPM = {
    "express": ["4.21.2", 69],
    "body-parser": ["1.20.3", 44],
    "cookie-parser": ["1.4.7", 3],
    "cors": ["2.8.5", 3],
    "helmet": ["8.0.0", 1],
    "compression": ["1.7.5", 9],
    "morgan": ["1.10.0", 8],
    "dotenv": ["16.4.7", 1],
    "pg": ["8.13.1", 14],
    "redis": ["4.7.0", 10],
    "ioredis": ["5.4.2", 10],
    "axios": ["1.7.9", 9],
    "node-fetch": ["3.3.2", 6],
    "uuid": ["11.0.5", 1, ["uuid"]],
    "nanoid": ["5.0.9", 1, ["nanoid"]],
    "ms": ["2.1.3", 1],
    "nodemon": ["3.1.9", 29, ["nodemon"]],
    "lodash": ["4.17.21", 1],
    "typescript": ["5.7.3", 1, ["tsc"]],
    "ts-node": ["10.9.2", 20, ["ts-node"]],
    "tsx": ["4.19.2", 6, ["tsx"]],
    "jest": ["29.7.0", 266, ["jest"]],
    "mocha": ["11.0.1", 94, ["mocha"]],
    "vitest": ["2.1.8", 51, ["vitest"]],
    "supertest": ["7.0.0", 23],
    "eslint": ["9.17.0", 86, ["eslint"]],
    "prettier": ["3.4.2", 1, ["prettier"]],
    "mysql2": ["3.12.0", 13],
    "mongoose": ["8.9.5", 17],
    "mongodb": ["6.12.0", 12],
    "sequelize": ["6.37.5", 23],
    "react": ["19.0.0", 1],
    "react-dom": ["19.0.0", 3],
    "next": ["15.1.4", 25, ["next"]],
    "vite": ["6.0.7", 12, ["vite"]],
    "vue": ["3.5.13", 22],
    "webpack": ["5.97.1", 77, ["webpack"]],
    "pm2": ["5.4.3", 138, ["pm2"]],
    "fastify": ["5.2.1", 49],
    "koa": ["2.15.3", 41],
    "socket.io": ["4.8.1", 21],
    "ws": ["8.18.0", 1],
    "bcrypt": ["5.1.1", 56],
    "bcryptjs": ["2.4.3", 1],
    "jsonwebtoken": ["9.0.2", 15],
    "winston": ["3.17.0", 24],
    "pino": ["9.6.0", 16],
    "chalk": ["5.4.1", 1],
    "commander": ["13.0.0", 1],
    "concurrently": ["9.1.2", 31, ["concurrently"]],
    "cross-env": ["7.0.3", 8, ["cross-env"]],
    "http-server": ["14.1.1", 48, ["http-server"]],
    "serve": ["14.2.4", 89, ["serve"]],
    "prom-client": ["15.1.3", 5],
    "@types/node": ["22.10.5", 2],
    "@types/express": ["5.0.0", 16],
  };
  // what stands in node_modules beside express
  const EXPRESS =
    "accepts array-flatten body-parser bytes call-bind-apply-helpers call-bound content-disposition content-type cookie cookie-signature debug depd destroy dunder-proto ee-first encodeurl es-define-property es-errors es-object-atoms escape-html etag finalhandler forwarded fresh function-bind get-intrinsic get-proto gopd has-symbols hasown http-errors iconv-lite inherits ipaddr.js math-intrinsics media-typer merge-descriptors methods mime mime-db mime-types ms negotiator object-inspect on-finished parseurl path-to-regexp proxy-addr qs range-parser raw-body safe-buffer safer-buffer send serve-static setprototypeof side-channel side-channel-list side-channel-map side-channel-weakmap statuses toidentifier type-is unpipe utils-merge vary".split(
      " ",
    );
  const VERSION_OF = { "debug": "2.6.9", "mime": "1.6.0", "ms": "2.0.0", "qs": "6.13.0", "body-parser": "1.20.3" };
  const spec = (t) => {
    const m = /^(@?[^@]+)(?:@(.*))?$/.exec(t);
    return { name: m[1], want: m[2] || "" };
  };
  const say = (version) => (Number(version.split(".")[0]) >= 10 ? "npm error" : "npm ERR!");
  /** An npm for one command: where the project is, what it says. */
  function npmOf(ctx) {
    const me = nodeOf(ctx.host);
    const v = ctx.vfs;
    const sh = ctx.shell;
    const tag = say(me.npm);
    // the project is where a package.json is, here or above
    let dir = ctx.cwd;
    for (let d = ctx.cwd; ; d = VFS.parent(d)) {
      if (v.isFile(VFS.norm("package.json", d)) || v.isDir(VFS.norm("node_modules", d))) {
        dir = d;
        break;
      }
      if (d === "/") break;
    }
    const file = VFS.norm("package.json", dir);
    const stop = (lines, code = 1) => {
      const at = IG.strftime("%Y-%m-%dT%H_%M_%S_000Z", sh.time());
      return fail(
        lines
          .concat(
            `A complete log of this run can be found in: ${sh.home() === "/" ? "" : sh.home()}/.npm/_logs/${at}-debug-0.log`,
          )
          .map((l) => (l ? `${tag} ${l}` : tag))
          .join("\n"),
        code,
      );
    };
    const missing = () =>
      stop(
        [
          "code ENOENT",
          "syscall open",
          `path ${VFS.norm("package.json", ctx.cwd)}`,
          "errno -2",
          `enoent Could not read package.json: Error: ENOENT: no such file or directory, open '${VFS.norm("package.json", ctx.cwd)}'`,
          "enoent This is related to npm not being able to find a file.",
          "enoent",
        ],
        254,
      );
    const read = () => {
      if (!v.isFile(file)) return { none: true };
      try {
        return { pkg: JSON.parse(v.read(file) || "") };
      } catch {
        const text = v.read(file) || "";
        const { at, text: why } = IG.Node.jsonError(text, Number(me.version.split(".")[0]) >= 22);
        const from = at <= 20 ? 0 : at - 20;
        const to = Math.min(at + 20, text.length);
        const part = `${from ? "..." : ""}${text.slice(from, to)}${to === text.length ? "" : "..."}`;
        const where = text ? `${part === text ? "" : "near "}${JSON.stringify(part)}` : "empty string";
        return {
          bad: stop([
            "code EJSONPARSE",
            `JSON.parse Invalid package.json: JSONParseError: ${why} while parsing ${where}`,
            "JSON.parse Failed to parse JSON data.",
            "JSON.parse Note: package.json must be actual JSON, not just JavaScript.",
          ]),
        };
      }
    };
    const own = { owner: ctx.user, group: ctx.host.primaryGroup(ctx.user), ownParents: true };
    const put = (p, value) =>
      v.write(
        p,
        typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`,
        Object.assign({ mkdirs: true }, own),
      );
    return { me, tag, dir, file, stop, missing, read, own, put, v, sh, ctx };
  }
  const online = (ctx) => IG.online(ctx.host);
  const caret = (v) => `^${v}`;
  /** Puts packages into node_modules; returns how many are new. */
  function lay(x, dir, list) {
    const { v, put, own } = x;
    let n = 0;
    for (const { name, version } of list) {
      const at = `${dir}/node_modules/${name}`;
      if (v.isDir(at)) continue;
      const known = NPM[name] || [version, 1];
      n += known[1];
      put(`${at}/package.json`, { name, version, main: "index.js", license: "MIT" });
      v.write(`${at}/index.js`, IG.Node.STUB, Object.assign({ size: 24000 + (U.hash(name) % 90000) }, own));
      for (const b of known[2] || []) {
        v.write(
          `${dir}/node_modules/.bin/${b}`,
          `#!/usr/bin/env node\nrequire('../${name}');\n`,
          Object.assign({ mkdirs: true, mode: 0o755 }, own),
        );
      }
      if (name === "express")
        for (const d of EXPRESS) {
          if (v.isDir(`${dir}/node_modules/${d}`)) continue;
          put(`${dir}/node_modules/${d}/package.json`, {
            name: d,
            version: VERSION_OF[d] || `1.0.${U.hash(d) % 9}`,
            main: "index.js",
            license: "MIT",
          });
          v.write(
            `${dir}/node_modules/${d}/index.js`,
            IG.Node.STUB,
            Object.assign({ size: 3000 + (U.hash(d) % 40000) }, own),
          );
        }
    }
    return n;
  }
  const count = (list) => list.reduce((a, p) => a + (NPM[p.name] || [0, 1])[1], 0);
  const wanted = (pkg, prod) =>
    Object.entries(Object.assign({}, pkg.dependencies, prod ? {} : pkg.devDependencies)).map(([name, want]) => ({
      name,
      version:
        (NPM[name] && (/^[\^~*]|^$|latest/.test(want) || !/^\d/.test(want))
          ? NPM[name][0]
          : want.replace(/^[^\d]*/, "")) || "1.0.0",
      want,
    }));
  function lockOf(pkg, dir) {
    const packages = {
      "": Object.assign(
        { name: pkg.name || VFS.base(dir), version: pkg.version },
        pkg.license ? { license: pkg.license } : {},
        pkg.dependencies ? { dependencies: pkg.dependencies } : {},
        pkg.devDependencies ? { devDependencies: pkg.devDependencies } : {},
      ),
    };
    const dev = Object.keys(pkg.devDependencies || {});
    for (const p of wanted(pkg))
      packages[`node_modules/${p.name}`] = Object.assign(
        {
          version: p.version,
          resolved: `https://registry.npmjs.org/${p.name}/-/${p.name.split("/").pop()}-${p.version}.tgz`,
          integrity: `sha512-${U.b64(U.hex(p.name + p.version, 64)).slice(0, 86)}==`,
        },
        dev.includes(p.name) ? { dev: true } : {},
        { license: "MIT" },
      );
    return { name: pkg.name || VFS.base(dir), version: pkg.version, lockfileVersion: 3, requires: true, packages };
  }
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  function install(args, x, ctx) {
    const flags = args.filter((a) => a.startsWith("-"));
    const list = args.filter((a) => !a.startsWith("-")).map(spec);
    const has = (re) => flags.some((f) => re.test(f));
    const global = has(/^(-g|--global|--location=global)$/);
    const quiet = has(/^(-s|--silent|--quiet|-q|--loglevel=(error|silent))$/);
    const prod = has(/^(--omit=dev|--production|--only=prod(uction)?)$/) || ctx.env.NODE_ENV === "production";
    const dir = global
      ? ctx.host.inside && ctx.host.inside.image.meta.runtime === "node"
        ? "/usr/local/lib"
        : "/usr/local/lib"
      : list.length && !ctx.vfs.isFile(x.file)
        ? ctx.cwd
        : x.dir;
    const { pkg = {}, bad } = global ? {} : x.read();
    if (bad) return bad;
    if (!global && !list.length && !ctx.vfs.isFile(x.file)) return x.missing();
    const target = `${dir}/node_modules`;
    if (!ctx.shell.canWrite(target))
      return x.stop(
        [
          "code EACCES",
          "syscall mkdir",
          `path ${target}${list[0] ? `/${list[0].name}` : ""}`,
          "errno -13",
          `Error: EACCES: permission denied, mkdir '${target}${list[0] ? `/${list[0].name}` : ""}'`,
          "    at async mkdir (node:internal/fs/promises:858:10)",
          "",
          "The operation was rejected by your operating system.",
          "It is likely you do not have the permissions to access this file as the current user",
          "",
          "If you believe this might be a permissions issue, please double-check the",
          "permissions of the file and its containing directories, or try running",
          "the command again as root/Administrator.",
        ],
        243,
      );
    const need = list.concat(global ? [] : wanted(pkg, prod)).filter((p) => !ctx.vfs.isDir(`${target}/${p.name}`));
    if (need.length && !online(ctx)) {
      ctx.shell.pass(70e3);
      return x.stop([
        "code EAI_AGAIN",
        "syscall getaddrinfo",
        "errno EAI_AGAIN",
        `request to https://registry.npmjs.org/${need[0].name} failed, reason: getaddrinfo EAI_AGAIN registry.npmjs.org`,
      ]);
    }
    const lost = need.find((p) => !NPM[p.name] && list.includes(p));
    if (lost) {
      ctx.shell.pass(600);
      const r = x.stop([
        "code E404",
        `404 Not Found - GET https://registry.npmjs.org/${lost.name.replace("/", "%2f")} - Not found`,
        "404",
        `404  '${lost.name}@${lost.want || "*"}' is not in this registry.`,
        "404",
        "404 Note that you can also install from a",
        "404 tarball, folder, http url, or git url.",
        "",
      ]);
      r.stderr += IG.t(
        "ℹ この訓練環境の npm にあるのは、よく使われるパッケージだけです（express、pg、redis、dotenv など）。\n",
      );
      return r;
    }
    const picked = list.map((p) => ({
      name: p.name,
      version: /^\d+\.\d+\.\d+/.test(p.want) ? p.want : NPM[p.name][0],
    }));
    const no = list.find(
      (p) =>
        /^\d+(\.\d+)*$/.test(p.want) &&
        p.want.split(".")[0] !== NPM[p.name][0].split(".")[0] &&
        Number(p.want.split(".")[0]) > Number(NPM[p.name][0].split(".")[0]) + 1,
    );
    if (no)
      return x.stop([
        "code ETARGET",
        `notarget No matching version found for ${no.name}@${no.want}.`,
        "notarget In most cases you or one of your dependencies are requesting",
        "notarget a package version that doesn't exist.",
      ]);
    let deps = picked;
    if (!global) {
      if (picked.length && !has(/^--no-save$/)) {
        const key = has(/^(-D|--save-dev)$/) ? "devDependencies" : "dependencies";
        const other = key === "dependencies" ? "devDependencies" : "dependencies";
        const next = Object.assign({}, pkg[key]);
        for (const p of picked) {
          next[p.name] = has(/^(-E|--save-exact)$/) ? p.version : caret(p.version);
          if (pkg[other]) delete pkg[other][p.name];
        }
        pkg[key] = Object.fromEntries(Object.entries(next).sort(([a], [b]) => (a < b ? -1 : 1)));
        x.put(VFS.norm("package.json", dir), pkg);
      }
      deps = wanted(pkg, prod);
    }
    const fresh = lay(x, dir, deps);
    if (global)
      for (const p of picked)
        for (const b of NPM[p.name][2] || [])
          ctx.vfs.write(`/usr/local/bin/${b}`, `#!/usr/bin/env node\nrequire('../lib/node_modules/${p.name}');\n`, {
            mode: 0o755,
          });
    else if (deps.length && !has(/^--no-package-lock$/)) x.put(VFS.norm("package-lock.json", dir), lockOf(pkg, dir));
    ctx.shell.pass(fresh ? 900 + fresh * 22 : 300);
    if (quiet) return "";
    return `\n${tell(fresh, count(deps), fresh ? 900 + fresh * 22 : 300, global)}`;
  }
  /** "added 69 packages, and audited 70 packages in 2s" and what follows it. */
  function tell(fresh, all, ms, global) {
    const time = ms < 1000 ? `${ms + 13}ms` : `${Math.round(ms / 1000)}s`;
    const fund = Math.round(all / 5);
    const head = fresh ? `added ${plural(fresh, "package")}` : "up to date";
    return `${head}${global ? ` in ${time}` : `, ${fresh ? "and " : ""}audited ${plural(all + 1, "package")} in ${time}`}\n${fund ? `\n${plural(fund, "package")} ${fund === 1 ? "is" : "are"} looking for funding\n  run \`npm fund\` for details\n` : ""}${global ? "" : "\nfound 0 vulnerabilities"}`;
  }
  const CI_HELP = [
    "Clean install a project",
    "",
    "Usage:",
    "npm ci",
    "",
    "Options:",
    "[--install-strategy <hoisted|nested|shallow|linked>] [--legacy-bundling]",
    "[--global-style] [--omit <dev|optional|peer> [--omit <dev|optional|peer> ...]]",
    "[--include <prod|dev|optional|peer> [--include <prod|dev|optional|peer> ...]]",
    "[--strict-peer-deps] [--foreground-scripts] [--ignore-scripts] [--no-audit]",
    "[--no-bin-links] [--no-fund] [--dry-run]",
    "[-w|--workspace <workspace-name> [-w|--workspace <workspace-name> ...]]",
    "[-ws|--workspaces] [--include-workspace-root] [--install-links]",
    "",
    "aliases: clean-install, ic, install-clean, isntall-clean",
    "",
    'Run "npm help ci" for more info',
  ];
  function ci(args, x, ctx) {
    const { pkg, none, bad } = x.read();
    if (bad) return bad;
    if (none) return x.missing();
    const text = x.v.read(VFS.norm("package-lock.json", x.dir));
    if (text === null || text === undefined)
      return x.stop(
        [
          "code EUSAGE",
          "",
          "The `npm ci` command can only install with an existing package-lock.json or",
          "npm-shrinkwrap.json with lockfileVersion >= 1. Run an install with npm@5 or",
          "later to generate a package-lock.json file, then try again.",
          "",
        ].concat(CI_HELP),
      );
    let lock = {};
    try {
      lock = JSON.parse(text);
    } catch {
      /* a broken lock file has no packages */
    }
    const prod =
      args.some((a) => /^(--omit=dev|--production|--only=prod(uction)?)$/.test(a)) || ctx.env.NODE_ENV === "production";
    const lost = wanted(pkg).filter((p) => !(lock.packages || {})[`node_modules/${p.name}`]);
    if (lost.length)
      return x.stop(
        [
          "code EUSAGE",
          "",
          "`npm ci` can only install packages when your package.json and package-lock.json or npm-shrinkwrap.json are in sync. Please update your lock file with `npm install` before continuing.",
          "",
        ].concat(
          lost.map((p) => `Missing: ${p.name}@${p.version} from lock file`),
          "",
          CI_HELP,
        ),
      );
    if (!online(ctx) && wanted(pkg).length) return install([], x, ctx);
    if (x.v.isDir(VFS.norm("node_modules", x.dir))) x.v.remove(VFS.norm("node_modules", x.dir), true);
    const deps = wanted(pkg, prod);
    const n = lay(x, x.dir, deps);
    const ms = 700 + n * 15;
    ctx.shell.pass(ms);
    return `\n${tell(n, count(deps), ms)}`;
  }
  /** Runs a line of package.json, with the commands of node_modules/.bin. */
  function script(line, args, x, ctx, name) {
    const { pkg = {} } = x.read();
    const text = [line]
      .concat(args.map((a) => (/^[\w./:=@-]+$/.test(a) ? a : `'${a.replace(/'/g, "'\\''")}'`)))
      .join(" ");
    if (name)
      ctx.out(`\n> ${pkg.name || VFS.base(x.dir)}${pkg.version ? `@${pkg.version}` : ""} ${name}\n> ${text}\n\n`);
    const { shell } = ctx;
    const was = shell.vars.PATH;
    const cwd = shell.frame.cwd;
    shell.vars.PATH = `${x.dir === "/" ? "" : x.dir}/node_modules/.bin:${was}`;
    shell.frame.cwd = x.dir;
    try {
      return { stdout: "", code: shell.invoke(["sh", "-c", text], ctx.io) };
    } finally {
      shell.vars.PATH = was;
      shell.frame.cwd = cwd;
    }
  }
  function run(args, x, ctx, name = null) {
    const { pkg, none, bad } = x.read();
    if (bad) return bad;
    if (none) return x.missing();
    const scripts = pkg.scripts || {};
    const [what, ...rest] = name
      ? [name].concat(args)
      : args.filter((a, i) => !/^--(silent|if-present)$|^-s$/.test(a) || i > args.indexOf("--"));
    const more = rest[0] === "--" ? rest.slice(1) : rest.filter((a) => a !== "--");
    if (!what) {
      const names = Object.keys(scripts);
      if (!names.length) return "";
      const life = names.filter((n) => /^(start|test|stop|restart|version|install)$/.test(n));
      const own = names.filter((n) => !life.includes(n));
      const show = (l) => l.map((n) => `  ${n}\n    ${scripts[n]}`).join("\n");
      const id = `${pkg.name || ""}${pkg.version ? `@${pkg.version}` : ""}`;
      return `${life.length ? `Lifecycle scripts included in ${id}:\n${show(life)}\n` : ""}${own.length ? `${life.length ? "\n" : ""}available via \`npm run-script\`:\n${show(own)}\n` : ""}`.replace(
        /\n$/,
        "",
      );
    }
    if (scripts[what] === undefined) {
      if (what === "start" && x.v.isFile(VFS.norm("server.js", x.dir)))
        return script("node server.js", more, x, ctx, "start");
      if (args.includes("--if-present")) return "";
      const near = Object.keys(scripts)
        .filter((s) => U.distance(s, what) <= 2)
        .map((s) => `run ${s} # run the "${s}" package script`)
        .concat(
          what === "start" ? ["star # Mark your favorite packages", "stars # View packages marked as favorites"] : [],
        );
      return x.stop(
        [`Missing script: "${what}"`]
          .concat(
            near.length
              ? ["", `Did you mean ${near.length > 1 ? "one of these" : "this"}?`, ...near.map((n) => `  npm ${n}`)]
              : [],
          )
          .concat("", "To see a list of scripts, run:", "  npm run"),
      );
    }
    for (const [n, a] of [
      [`pre${what}`, []],
      [what, more],
      [`post${what}`, []],
    ]) {
      if (scripts[n] === undefined) continue;
      const r = script(scripts[n], a, x, ctx, n);
      if (r.code || n === `post${what}`) return r;
      if (n === what && scripts[`post${what}`] === undefined) return r;
    }
    return "";
  }
  C.npm = (argv, ctx) => {
    const x = npmOf(ctx);
    const args = argv.slice();
    while (/^--?(prefix|loglevel|silent|s)\b/.test(args[0] || ""))
      args.splice(0, /^--(prefix|loglevel)$/.test(args[0]) ? 2 : 1);
    const [verb, ...rest] = args;
    const { v } = x;
    switch (verb) {
      case "-v":
      case "--version":
        return x.me.npm;
      case "version": {
        const { pkg } = x.read();
        return `{\n${pkg && pkg.version ? `  '${pkg.name}': '${pkg.version}',\n` : ""}  npm: '${x.me.npm}',\n  node: '${x.me.version}'\n}`;
      }
      case undefined:
      case "help":
      case "-h":
      case "--help":
        return {
          stdout: `npm <command>\n\nUsage:\n\nnpm install        install all the dependencies in your project\nnpm install <foo>  add the <foo> dependency to your project\nnpm test           run this project's tests\nnpm run <foo>      run the script named <foo>\nnpm <command> -h   quick help on <command>\nnpm -l             display usage info for all commands\nnpm help <term>    search for help on <term>\nnpm help npm       more involved overview\n\nAll commands:\n\n    access, adduser, audit, bugs, cache, ci, completion,\n    config, dedupe, deprecate, diff, dist-tag, docs, doctor,\n    edit, exec, explain, explore, find-dupes, fund, get, help,\n    help-search, hook, init, install, install-ci-test,\n    install-test, link, ll, login, logout, ls, org, outdated,\n    owner, pack, ping, pkg, prefix, profile, prune, publish,\n    query, rebuild, repo, restart, root, run-script, sbom,\n    search, set, shrinkwrap, star, stars, start, stop, team,\n    test, token, uninstall, unpublish, unstar, update, version,\n    view, whoami\n\nSpecify configs in the ini-formatted file:\n    ${ctx.shell.home()}/.npmrc\nor on the command line via: npm <command> --key=value\n\nMore configuration info: npm help config\nConfiguration fields: npm help 7 config\n\nnpm@${x.me.npm} /usr/local/lib/node_modules/npm\n`,
          code: verb ? 0 : 1,
        };
      case "init": {
        const file = VFS.norm("package.json", ctx.cwd);
        if (!ctx.shell.canWrite(file))
          return x.stop([
            "code EACCES",
            "syscall open",
            `path ${file}`,
            "errno -13",
            `Error: EACCES: permission denied, open '${file}'`,
          ]);
        if (!rest.some((a) => /^(-y|--yes)$/.test(a)))
          ctx.err(IG.t("ℹ npm init の質問には、すべて Enter で答えた扱いにしました（npm init -y と同じ）。\n"));
        const main = ["index.js", "server.js", "app.js"].find((f) => v.isFile(VFS.norm(f, ctx.cwd))) || "index.js";
        const scripts = Object.assign(
          { test: 'echo "Error: no test specified" && exit 1' },
          v.isFile(VFS.norm("server.js", ctx.cwd)) ? { start: "node server.js" } : {},
        );
        const old = v.isFile(file) ? JSON.parse(v.read(file) || "{}") : {};
        const pkg = Object.assign(
          {
            name:
              VFS.base(ctx.cwd)
                .toLowerCase()
                .replace(/[^a-z0-9._-]/g, "-") || "root",
            version: "1.0.0",
            description: "",
            main,
            scripts,
            keywords: [],
            author: "",
            license: "ISC",
          },
          old,
        );
        const text = `${JSON.stringify(pkg, null, 2)}\n`;
        x.put(file, text);
        return `Wrote to ${file}:\n\n${text}\n\n`;
      }
      case "install":
      case "i":
      case "add":
      case "in":
        return install(rest, x, ctx);
      case "ci":
      case "clean-install":
        return ci(rest, x, ctx);
      case "uninstall":
      case "remove":
      case "rm":
      case "un": {
        const { pkg, none, bad } = x.read();
        if (bad) return bad;
        if (none) return x.missing();
        const names = rest.filter((a) => !a.startsWith("-"));
        let n = 0;
        for (const name of names) {
          for (const k of ["dependencies", "devDependencies"]) if (pkg[k]) delete pkg[k][name];
          if (v.isDir(`${x.dir}/node_modules/${name}`)) {
            n += (NPM[name] || [0, 1])[1];
            v.remove(`${x.dir}/node_modules/${name}`, true);
          }
        }
        for (const k of ["dependencies", "devDependencies"]) if (pkg[k] && !Object.keys(pkg[k]).length) delete pkg[k];
        x.put(x.file, pkg);
        x.put(VFS.norm("package-lock.json", x.dir), lockOf(pkg, x.dir));
        return `\n${n ? `removed ${plural(n, "package")}, and ` : "up to date, "}audited ${plural(count(wanted(pkg)) + 1, "package")} in 412ms\n\nfound 0 vulnerabilities`;
      }
      case "run":
      case "run-script":
        return run(rest, x, ctx);
      case "start":
      case "test":
      case "stop":
      case "restart":
        return run(rest, x, ctx, verb);
      case "t":
        return run(rest, x, ctx, "test");
      case "exec":
        return C.npx(
          rest.filter((a) => a !== "--"),
          ctx,
        );
      case "ls":
      case "list": {
        const { pkg = {}, bad } = x.read();
        if (bad) return bad;
        const id = `${pkg.name ? `${pkg.name}@${pkg.version || ""} ` : ""}${x.dir}`;
        const list = wanted(pkg);
        // lines or letters: as the language settings allow
        const lines = /UTF-?8$/i.test(ctx.env.LC_ALL || ctx.env.LC_CTYPE || ctx.env.LANG || "");
        const [mid, end] = lines ? ["├──", "└──"] : ["+--", "`--"];
        if (!list.length) return `${id}\n${end} (empty)\n`;
        const gone = list.filter((p) => !v.isDir(`${x.dir}/node_modules/${p.name}`));
        const out = `${id}\n${list.map((p, i) => `${i === list.length - 1 ? end : mid} ${gone.includes(p) ? `UNMET DEPENDENCY ${p.name}@${p.want}` : `${p.name}@${p.version}`}`).join("\n")}\n\n`;
        if (!gone.length) return out.replace(/\n$/, "");
        const r = x.stop(
          ["code ELSPROBLEMS"].concat(
            gone.map((p) => `missing: ${p.name}@${p.want}, required by ${pkg.name}@${pkg.version}`),
          ),
        );
        return Object.assign(r, { stdout: out });
      }
      case "outdated":
      case "fund":
        return "";
      case "audit":
        return "found 0 vulnerabilities";
      case "cache":
        return rest[0] === "clean" && !rest.includes("--force")
          ? x.stop([
              "As of npm@5, the npm cache self-heals from corruption issues",
              "by treating integrity mismatches as cache misses.  As a result,",
              "data extracted from the cache is guaranteed to be valid.  If you",
              "want to make sure everything is consistent, use `npm cache verify`",
              "instead.  Deleting the cache can only make npm go slower, and is",
              "not likely to correct any problems you may be encountering!",
              "",
              "On the other hand, if you're debugging an issue with the installer,",
              "or race conditions that depend on the timing of writing to an empty",
              "cache, you can use `npm install --cache /tmp/empty-cache` to use a",
              "temporary cache instead of nuking the actual one.",
              "",
              "If you're sure you want to delete the entire cache, rerun this command",
              "with --force.",
            ])
          : rest[0] === "clean"
            ? { stdout: "", stderr: "npm warn using --force Recommended protections disabled.\n", code: 0 }
            : "";
      case "config":
        if (rest[0] === "get" && rest[1])
          return (
            { registry: "https://registry.npmjs.org/", prefix: "/usr/local", cache: `${ctx.shell.home()}/.npm` }[
              rest[1]
            ] || "undefined"
          );
        return "";
      case "root":
        return VFS.norm("node_modules", rest.includes("-g") ? "/usr/local/lib" : x.dir);
      case "prefix":
        return rest.includes("-g") ? "/usr/local" : x.dir;
      case "view":
      case "info":
      case "show": {
        const { name } = spec(rest[0] || "");
        if (!NPM[name]) return install([name || "undefined"], x, ctx);
        const version = NPM[name][0];
        return rest[1] === "version"
          ? version
          : `\n${name}@${version} | MIT | deps: ${NPM[name][1] - 1} | versions: ${20 + (U.hash(name) % 200)}\n\ndist\n.tarball: https://registry.npmjs.org/${name}/-/${name.split("/").pop()}-${version}.tgz\n\ndist-tags:\nlatest: ${version}\n`;
      }
      case "whoami":
        return x.stop([
          "code ENEEDAUTH",
          "need auth This command requires you to be logged in.",
          "need auth You need to authorize this machine using `npm adduser`",
        ]);
      case "prune":
      case "rebuild":
      case "update":
      case "up":
      case "dedupe":
        return `\nup to date, audited ${plural(count(wanted(x.read().pkg || {})) + 1, "package")} in 431ms\n\nfound 0 vulnerabilities`;
    }
    const all =
      "access adduser audit cache ci config exec help init install list login outdated pack prune publish root run-script start stop test uninstall update version view whoami".split(
        " ",
      );
    const near = all.filter((a) => U.distance(a, verb) <= 2).slice(0, 3);
    return {
      stdout: `Unknown command: "${verb}"\n\n${near.length ? `\nDid you mean ${near.length > 1 ? "one of these" : "this"}?\n${near.map((n) => `  npm ${n}`).join("\n")}\n` : ""}To see a list of supported npm commands, run:\n  npm help\n`,
      stderr: all.includes(verb) ? IG.t("ℹ npm {0} はこのシミュレータでは未対応です。\n", { 0: verb }) : "",
      code: 1,
    };
  };
  C.npx = (argv, ctx) => {
    const x = npmOf(ctx);
    const args = argv.slice();
    while (/^-/.test(args[0] || "")) {
      const a = args.shift();
      if (/^(-v|--version)$/.test(a)) return x.me.npm;
      if (/^(-p|--package)$/.test(a)) args.shift();
      if (/^(-c|--call)$/.test(a)) return script(args.join(" "), [], x, ctx);
    }
    if (!args.length) return fail("npm error could not determine executable to run");
    const { name } = spec(args[0]);
    const bin = [`${x.dir}/node_modules/.bin/${name}`, `/usr/local/bin/${name}`].find((p) => x.v.isFile(p));
    if (bin) return script(name, args.slice(1), x, ctx);
    const known = Object.keys(NPM).find((p) => p === name || (NPM[p][2] || []).includes(name));
    if (!known) return install([name], x, ctx);
    return {
      stdout: `Need to install the following packages:\n${known}@${NPM[known][0]}\nOk to proceed? (y) y\n\n`,
      stderr: IG.t("ℹ {0} の実行はこのシミュレータでは未対応です。\n", { 0: name }),
      code: 1,
    };
  };
  C.yarn = (argv, ctx) => {
    const x = npmOf(ctx);
    const V = "1.22.22";
    const [verb = "install", ...rest] = argv.filter(
      (a) => !/^(--(silent|frozen-lockfile|immutable|non-interactive)|-s)$/.test(a),
    );
    if (/^(-v|--version)$/.test(verb)) return V;
    const from = ctx.shell.time();
    const done = () => `Done in ${((ctx.shell.time() - from) / 1000 + 0.05).toFixed(2)}s.`;
    if (/^(install|add|remove|--production)$/.test(verb)) {
      const { none, bad } = x.read();
      if (bad) return bad;
      if (none && verb !== "add") {
        ctx.out(`yarn ${verb} v${V}\n`);
        ctx.err(`error Couldn't find a package.json file in "${ctx.cwd}"\n`);
        ctx.out("info Visit https://yarnpkg.com/en/docs/cli/install for documentation about this command.\n");
        return { stdout: "", code: 1 };
      }
      ctx.out(`yarn ${verb} v${V}\n`);
      const lock = x.v.isFile(VFS.norm("yarn.lock", x.dir));
      if (!lock) ctx.out("info No lockfile found.\n");
      const r =
        verb === "remove"
          ? C.npm(["uninstall"].concat(rest), ctx)
          : install((verb === "--production" ? ["--omit=dev"] : []).concat(rest, "--no-package-lock"), x, ctx);
      if (r && r.code) return r;
      ctx.out(
        `[1/4] Resolving packages...\n[2/4] Fetching packages...\n[3/4] Linking dependencies...\n[4/4] Building fresh packages...\n`,
      );
      if (!lock) {
        x.put(
          VFS.norm("yarn.lock", x.dir),
          "# THIS IS AN AUTOGENERATED FILE. DO NOT EDIT THIS FILE DIRECTLY.\n# yarn lockfile v1\n\n",
        );
        ctx.out("success Saved lockfile.\n");
      }
      return done();
    }
    if (
      /^(audit|cache|config|global|info|link|licenses|list|outdated|pack|publish|unlink|upgrade|version|why)$/.test(
        verb,
      )
    )
      return {
        stdout: "",
        stderr: IG.t("ℹ {0} の実行はこのシミュレータでは未対応です。\n", { 0: `yarn ${verb}` }),
        code: 1,
      };
    const { pkg = {} } = x.read();
    const name = verb === "run" ? rest[0] : verb;
    const args = verb === "run" ? rest.slice(1) : rest;
    const line =
      (pkg.scripts || {})[name] ||
      (name === "node" ? "node" : x.v.isFile(`${x.dir}/node_modules/.bin/${name}`) ? name : null);
    ctx.out(`yarn run v${V}\n`);
    if (line === null) {
      ctx.err(`error Command "${name}" not found.\n`);
      ctx.out("info Visit https://yarnpkg.com/en/docs/cli/run for documentation about this command.\n");
      return { stdout: "", code: 1 };
    }
    ctx.out(`$ ${[line].concat(args).join(" ")}\n`);
    const r = script(line, args, x, ctx);
    if (ctx.shell.job && ctx.shell.job.server) return r;
    if (r.code) {
      ctx.err(`error Command failed with exit code ${r.code}.\n`);
      ctx.out("info Visit https://yarnpkg.com/en/docs/cli/run for documentation about this command.\n");
      return r;
    }
    return done();
  };
  C.corepack = () => "";
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
