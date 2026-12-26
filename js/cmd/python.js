/* python3, pip, venv and the commands that pip brings along (flask, uvicorn, gunicorn, fastapi): the interpreter is
 * sim/python.js, its library sim/pylib.js and sim/pyweb.js. */
(function (IG) {
  "use strict";
  const C = (IG.commands = IG.commands || {});
  const { VFS } = IG;
  const fail = (stderr, code = 1) => ({ stdout: "", stderr: stderr + "\n", code });

  /* ================================================================ which Python */
  // the version that a system's own package has
  function systemVersion(h) {
    if (h.python) return h.python;
    if (!h.inside) return h.os === "rhel" ? "3.9.18" : "3.10.12";
    const { system } = h;
    if (h.os === "rhel") return "3.9.18";
    if (system.applets) return "3.12.7";
    const release = h.vfs.read("/etc/os-release") || "";
    return /22\.04/.test(release) ? "3.10.12" : /24\.04/.test(release) ? "3.12.3" : "3.11.2";
  }
  /** The Python that a command runs: {version, exe, site (where pip writes), sites (where modules are), venv}. */
  function pythonOf(ctx) {
    const h = ctx.host;
    const exe = ctx.exe || ctx.shell.which("python3")?.path || "/usr/bin/python3";
    const top = VFS.parent(VFS.parent(exe));
    const venv = h.vfs.isFile(`${top}/pyvenv.cfg`) ? top : null;
    const meta = h.inside ? h.inside.image.meta : {};
    const own = h.inside && (meta.runtime === "python" || meta.kind === "app") && !/^\/usr\/bin\//.test(exe);
    const version = own ? meta.runtimeVersion || (meta.runtime ? meta.version : "") || "3.12.7" : systemVersion(h);
    const short = version.split(".").slice(0, 2).join(".");
    const home = ctx.shell.home();
    const user = `${home}/.local/lib/python${short}/site-packages`;
    if (venv) {
      const site = `${venv}/lib/python${short}/site-packages`;
      return { version, short, exe, venv, site, sites: [site], bin: `${venv}/bin` };
    }
    const apt = !own && h.os !== "rhel" && !(h.system && h.system.applets);
    const site = own
      ? `/usr/local/lib/python${short}/site-packages`
      : apt
        ? `/usr/local/lib/python${short}/dist-packages`
        : h.system && h.system.applets
          ? `/usr/lib/python${short}/site-packages`
          : `/usr/local/lib/python${short}/site-packages`;
    const sites = [user, site].concat(apt ? ["/usr/lib/python3/dist-packages"] : []);
    // a system that keeps its Python for itself (PEP 668)
    const managed = !own && apt && Number(short.split(".")[1]) > 10;
    return {
      version,
      short,
      exe,
      venv: null,
      site,
      user,
      sites,
      bin: own || apt ? "/usr/local/bin" : "/usr/bin",
      managed,
    };
  }
  const norm = (n) => n.toLowerCase().replace(/[-_.]+/g, "-");
  const folder = (n) => norm(n).replace(/-/g, "_");
  // what Ubuntu's packages bring for the Python of the system
  const DIST = "/usr/lib/python3/dist-packages";
  const APT = {
    "python3-flask":
      "Flask 2.0.1 Werkzeug 2.0.2 Jinja2 3.0.3 click 8.0.3 itsdangerous 2.1.0 MarkupSafe 2.0.1 colorama 0.4.4",
    "gunicorn": "gunicorn 20.1.0",
    "uvicorn": "uvicorn 0.15.0 click 8.0.3 h11 0.13.0 colorama 0.4.4",
  };
  /** The packages in the folders of a Python: {name: {version, site}}. */
  function installed(h, sites) {
    const out = {};
    for (const site of sites)
      for (const k of h.vfs.isDir(site) ? h.vfs.children(site) : []) {
        const m = /^(.+)-([^-]+)\.dist-info$/.exec(k.name);
        if (m && !out[norm(m[1])]) out[norm(m[1])] = { name: m[1].replace(/_/g, "-"), version: m[2], site };
      }
    if (!h.inside && sites.includes(DIST))
      for (const [pkg, list] of Object.entries(APT))
        if (h.pkgs.has(pkg))
          for (const [, name, version] of list.matchAll(/(\S+) (\S+)/g))
            out[norm(name)] = out[norm(name)] || { name, version, site: DIST };
    return out;
  }

  /* ================================================================ running a program */
  /* o: {file (as tracebacks name it), argv, code, py (pythonOf), dir (where its modules are), pid} */
  function program(ctx, o) {
    const sh = ctx.shell;
    const h = ctx.host;
    const lab = h.inside && h.inside.image.meta.kind === "app" && !h.inside.image.meta.files;
    const state = { say: null }; // gets the output once a server listens
    const has = o.py.has || (o.py.has = installed(h, o.py.sites));
    const py = new IG.Py({
      file: o.file,
      argv: o.argv,
      version: o.py.version,
      exe: o.py.exe,
      sites: o.py.sites,
      env: ctx.env,
      tty: !!(ctx.io && ctx.io.fd && ctx.io.fd[1] && ctx.io.fd[1].term) && !ctx.hasStdin,
      stdin: ctx.stdin,
      site: (has.flask || has.fastapi || {}).site || o.py.site,
      pid: sh.job && sh.job.log ? 1 : sh.job ? sh.job.pid : 4243,
      rounds: sh.rounds || 10,
      room: IG.roomOf(h),
      out: (t) => (state.say ? state.say(1, t) : ctx.out(t)),
      err: (t) => (state.say ? state.say(2, t) : ctx.err(t)),
      sleep: (ms) => {
        if (state.say) IG.clock.offset += Math.min(ms, 30e3);
        else sh.pass(ms);
      },
      now: () => (state.say ? ctx.world.now() : sh.time()),
      installed: (name) => (lab ? /^(flask|requests|psycopg|psycopg2-binary|redis)$/.test(name) : norm(name) in has),
      library: IG.pylib(sh),
      find: (name) => {
        const rel = name.replace(/\./g, "/");
        for (const d of [o.dir || ctx.cwd]) {
          const p = [`${d}/${rel}.py`, `${d}/${rel}/__init__.py`].map((x) => VFS.norm(x)).find((x) => h.vfs.isFile(x));
          if (p) return { file: p, code: h.vfs.read(p) };
          if (h.vfs.isDir(VFS.norm(`${d}/${rel}`))) return { file: VFS.norm(`${d}/${rel}`), code: "" };
        }
        return null;
      },
    });
    return { py, state };
  }
  /** Runs `go` (the program) to its end, or as a server or an endless loop until somebody stops it. */
  function finish(ctx, { py, state }, go, proc = "python3") {
    const sh = ctx.shell;
    const { Endless, Full } = IG.python;
    let code;
    try {
      code = go();
    } catch (e) {
      if (e instanceof Full) {
        const { err, code: c } = IG.killedFull(ctx);
        ctx.err(err);
        return { stdout: "", code: c };
      }
      if (!(e instanceof Endless)) throw e;
      const alone = !sh.job && sh.deadline === Infinity;
      /* SIGTERM (docker stop, kill) and SIGINT: the exit code when the program ends in its own way, null when it goes on,
         undefined when it has nothing of its own for that */
      const ask = (sig) => {
        const f = py.signals[sig === "INT" ? 2 : 15];
        if (!f) return e.server && e.server.ask ? e.server.ask(sig) : undefined;
        if (f === 1) return null; // SIG_IGN
        const known = () => (py.globals ? [...py.globals.v.values()].map((v) => py.repr(v)).join("\n") : "");
        const was = known();
        py.steps = 0;
        try {
          py.call(f, [sig === "INT" ? 2 : 15, null]);
        } catch (x) {
          if (x instanceof Endless) return null;
          return py.report(x);
        }
        return known() === was ? null : 0; // running = False: its loop ends
      };
      if (sh.job) sh.job.server = { procs: [[sh.user, [ctx.name].concat(ctx.argv).join(" ")]], ask };
      if (!e.server) {
        if (!alone) return { stdout: "", endless: true };
        ctx.err(`^C${py.traceback(py.err("KeyboardInterrupt"))}`);
        ctx.err(IG.t("ℹ 終わらないプログラムなので、ここで Ctrl+C を押した扱いにしました。\n"));
        return { stdout: "", code: 130 };
      }
      const { host: addr, port, handle, take } = e.server;
      const r = IG.listen(ctx, {
        ports: [port],
        addr: /^(0\.0\.0\.0|::|)$/.test(addr) ? "0.0.0.0" : addr === "localhost" ? "127.0.0.1" : addr,
        host: ctx.host.net || ctx.host,
        proc,
        make: ({ say }) => {
          state.say = say;
          const serve = (...a) => {
            try {
              return handle(...a);
            } catch (x) {
              if (!(x instanceof Full)) throw x;
              IG.killedFull(ctx, true);
              return { error: "curl: (52) Empty reply from server" };
            }
          };
          return { at: ctx.host, serve, take };
        },
      });
      if (r) return r;
      return { stdout: "", endless: !!sh.job };
    }
    return { stdout: "", code };
  }

  /* ================================================================ python3 */
  const USAGE = (name) =>
    `usage: ${name} [option] ... [-c cmd | -m mod | file | -] [arg] ...\nTry \`python -h' for more information.`;
  function repl(ctx, me) {
    const run = program(ctx, { file: "<stdin>", argv: [""], py: me });
    let buf = "";
    return {
      name: "python3",
      prompt: () => (buf ? "... " : ">>> "),
      stop() {
        buf = "";
        return { err: "KeyboardInterrupt\n" };
      },
      line(raw) {
        if (!buf && /^(exit|quit)\s*$/.test(raw))
          return Number(me.version.split(".")[1]) > 12
            ? { done: true }
            : { out: `Use ${raw.trim()}() or Ctrl-D (i.e. EOF) to exit\n` };
        buf += (buf ? "\n" : "") + raw;
        if (!buf.trim()) {
          buf = "";
          return {};
        }
        let out = "";
        let err = "";
        Object.assign(run.py.o, { out: (t) => (out += t), err: (t) => (err += t) });
        let code;
        try {
          code = run.py.entry(buf);
        } catch (e) {
          if (e instanceof IG.python.Full) return Object.assign({ out, done: true }, IG.killedFull(ctx));
          if (!(e instanceof IG.python.Endless)) throw e;
          err += `^C${run.py.traceback(run.py.err("KeyboardInterrupt"))}`;
          code = null;
        }
        if (code === "more") return {};
        buf = "";
        return { out, err, done: code !== null, code: code || 0 };
      },
    };
  }
  C.python3 = (argv, ctx) => {
    const name = ctx.name || "python3";
    const me = pythonOf(ctx);
    ctx.argv = argv;
    let i = 0;
    let stay = false;
    for (; i < argv.length && /^-[A-Za-z-]/.test(argv[i]) && !/^-[cm]/.test(argv[i]); i++) {
      if (/^(-V+|--version)$/.test(argv[i])) return `Python ${me.version}`;
      if (/^(-h|--help)$/.test(argv[i])) return IG.manpages ? IG.manpages.help("python3") || USAGE(name) : USAGE(name);
      if (argv[i] === "-i") stay = true;
      else if (/^-[WX]$/.test(argv[i])) i++;
      else if (!/^-[uBOOsSEIqbdvx]+$/.test(argv[i])) return fail(`Unknown option: ${argv[i]}\n${USAGE(name)}`, 2);
    }
    const [what] = argv.slice(i);
    if (what === undefined && !ctx.hasStdin) {
      if (!ctx.io || !ctx.io.fd[1] || !ctx.io.fd[1].term || (ctx.shell.job && !stay)) return { stdout: "", code: 0 };
      ctx.shell.repl = repl(ctx, me);
      return `Python ${me.version} (main, ${ctx.host.inside ? "Oct 17 2024, 02:22:47) [GCC 12.2.0]" : "Sep 11 2024, 15:47:36) [GCC 11.4.0]"} on linux\nType "help", "copyright", "credits" or "license" for more information.`;
    }
    if (what === undefined || what === "-") {
      const run = program(ctx, { file: "<stdin>", argv: ["-"].concat(argv.slice(i + 1)), py: me });
      run.py.o.stdin = "";
      const src = ctx.stdin;
      return finish(ctx, run, () => run.py.main(src), name);
    }
    if (/^-c/.test(what)) {
      const src = what === "-c" ? argv[i + 1] : what.slice(2);
      if (src === undefined) return fail(`Argument expected for the -c option\n${USAGE(name)}`, 2);
      const run = program(ctx, {
        file: "<string>",
        argv: ["-c"].concat(argv.slice(i + (what === "-c" ? 2 : 1))),
        py: me,
      });
      return finish(ctx, run, () => run.py.main(src), name);
    }
    if (/^-m/.test(what)) {
      const mod = what === "-m" ? argv[i + 1] : what.slice(2);
      if (mod === undefined) return fail(`Argument expected for the -m option\n${USAGE(name)}`, 2);
      return module(mod, argv.slice(i + (what === "-m" ? 2 : 1)), ctx, me);
    }
    const p = ctx.resolve(what);
    const real = ctx.vfs.isDir(p) ? VFS.norm("__main__.py", p) : p;
    if (!ctx.vfs.exists(p))
      return fail(`${me.exe.split("/").pop() || name}: can't open file '${p}': [Errno 2] No such file or directory`, 2);
    if (!ctx.vfs.isFile(real)) return fail(`${me.exe}: can't find '__main__' module in '${p}'`);
    if (!ctx.shell.canRead(real)) return fail(`${name}: can't open file '${p}': [Errno 13] Permission denied`, 2);
    return file(ctx, real, [what].concat(argv.slice(i + 1)), me);
  };
  function file(ctx, path, argv, me = pythonOf(ctx)) {
    const run = program(ctx, { file: path, argv, py: me, dir: VFS.parent(path) });
    return finish(ctx, run, () => run.py.main(ctx.vfs.read(path) || ""), ctx.name || "python3");
  }
  /** A script that begins with #!/usr/bin/env python3. */
  IG.runPython = (path, argv, ctx) => {
    ctx.argv = argv;
    ctx.exe = null;
    return file(ctx, path, argv);
  };
  function module(mod, args, ctx, me) {
    if (mod === "json.tool") return IG.jsonTool(args, ctx);
    if (mod === "http.server") return IG.httpServer(args, ctx, me);
    if (mod === "venv") return venv(args, ctx, me);
    if (mod === "pip" || mod === "ensurepip") {
      if (!hasPip(ctx, me)) return fail(`${me.exe}: No module named ${mod}`);
      return pip(args, ctx, me);
    }
    if (/^(flask|uvicorn|gunicorn|fastapi)$/.test(mod) && norm(mod) in installed(ctx.host, me.sites))
      return TOOLS[mod](args, ctx, me);
    const rel = mod.replace(/\./g, "/");
    const p = [`${rel}/__main__.py`, `${rel}.py`].map((x) => ctx.resolve(x)).find((x) => ctx.vfs.isFile(x));
    if (!p) return fail(`${me.exe}: No module named ${mod}`);
    const run = program(ctx, { file: p, argv: [p].concat(args), py: me, dir: ctx.cwd });
    return finish(ctx, run, () => run.py.main(ctx.vfs.read(p) || ""), ctx.name);
  }
  C.python = (argv, ctx) => {
    if (ctx.host.inside || pythonOf(ctx).venv || ctx.host.pkgs.has("python-is-python3")) return C.python3(argv, ctx);
    return fail(
      ctx.host.os === "ubuntu"
        ? "Command 'python' not found, did you mean:\n  command 'python3' from deb python3\n  command 'python' from deb python-is-python3"
        : "bash: python: command not found",
      127,
    );
  };

  /* ================================================================ venv */
  const ACTIVATE = (dir) => `# This file must be used with "source bin/activate" *from bash*
# You cannot run it directly

deactivate () {
    # reset old environment variables
    if [ -n "\${_OLD_VIRTUAL_PATH:-}" ] ; then
        PATH="\${_OLD_VIRTUAL_PATH:-}"
        export PATH
        unset _OLD_VIRTUAL_PATH
    fi
    unset VIRTUAL_ENV
    unset VIRTUAL_ENV_PROMPT
    if [ ! "\${1:-}" = "nondestructive" ] ; then
        # Self destruct!
        unset -f deactivate
    fi
}

# unset irrelevant variables
deactivate nondestructive

VIRTUAL_ENV="${dir}"
export VIRTUAL_ENV
VIRTUAL_ENV_PROMPT="(${VFS.base(dir)}) "
export VIRTUAL_ENV_PROMPT

_OLD_VIRTUAL_PATH="$PATH"
PATH="$VIRTUAL_ENV/bin:$PATH"
export PATH
`;
  function venv(args, ctx, me) {
    const dirs = args.filter((a) => !a.startsWith("-"));
    if (!dirs.length)
      return fail(
        "usage: venv [-h] [--system-site-packages] [--symlinks | --copies] [--clear] [--upgrade] [--without-pip] [--prompt PROMPT] [--upgrade-deps] ENV_DIR [ENV_DIR ...]\nvenv: error: the following arguments are required: ENV_DIR",
        2,
      );
    const dir = ctx.resolve(dirs[0]);
    const own = { owner: ctx.user, group: ctx.host.primaryGroup(ctx.user), ownParents: true };
    if (!ctx.shell.canWrite(dir)) return fail(`Error: [Errno 13] Permission denied: '${dir}'`);
    const debian =
      !/^\/usr\/local\//.test(me.exe) && ctx.host.os !== "rhel" && !(ctx.host.system && ctx.host.system.applets);
    ctx.vfs.mkdirp(`${dir}/bin`, own);
    const elf = (n) => ctx.vfs.write(`${dir}/bin/${n}`, "\x7fELF", Object.assign({ mode: 0o755, size: 5900000 }, own));
    if (
      debian &&
      !["python3-venv", "python3.10-venv"].some((p) => ctx.host.pkgs.has(p)) &&
      !args.includes("--without-pip")
    )
      return fail(
        `The virtual environment was not created successfully because ensurepip is not\navailable.  On Debian/Ubuntu systems, you need to install the python3-venv\npackage using the following command.\n\n    apt install python${me.short}-venv\n\nYou may need to use sudo with that command.  After installing the python3-venv\npackage, recreate your virtual environment.\n\nFailing command: ${dir}/bin/python3\n`,
      );
    for (const n of ["python", "python3", `python${me.short}`, "pip", "pip3"]) elf(n);
    ctx.vfs.write(`${dir}/bin/activate`, ACTIVATE(dir), own);
    ctx.vfs.write(
      `${dir}/pyvenv.cfg`,
      `home = ${VFS.parent(me.exe)}\ninclude-system-site-packages = false\nversion = ${me.version}\n`,
      own,
    );
    ctx.vfs.mkdirp(`${dir}/lib/python${me.short}/site-packages`, own);
    ctx.shell.pass(2400);
    return "";
  }

  /* ================================================================ pip */
  // name: [version, size of the wheel in kB, what it needs, {mod: its folder, bin: its commands}]
  const PACKAGES = {
    "flask": [
      "3.1.0",
      103,
      ["werkzeug>=3.1", "jinja2>=3.1.2", "itsdangerous>=2.2", "click>=8.1.3", "blinker>=1.9"],
      { bin: ["flask"] },
    ],
    "werkzeug": ["3.1.3", 224, ["markupsafe>=2.1.1"]],
    "jinja2": ["3.1.5", 134, ["markupsafe>=2.0"]],
    "markupsafe": ["3.0.2", 23, []],
    "itsdangerous": ["2.2.0", 16, []],
    "click": ["8.1.8", 98, []],
    "blinker": ["1.9.0", 9, []],
    "flask-cors": ["5.0.0", 14, ["flask>=0.9"]],
    "gunicorn": ["23.0.0", 85, ["packaging"], { bin: ["gunicorn"] }],
    "packaging": ["24.2", 65, []],
    "redis": ["5.2.1", 261, []],
    "requests": [
      "2.32.3",
      65,
      ["charset-normalizer<4,>=2", "idna<4,>=2.5", "urllib3<3,>=1.21.1", "certifi>=2017.4.17"],
    ],
    "charset-normalizer": ["3.4.0", 144, []],
    "idna": ["3.10", 70, []],
    "urllib3": ["2.3.0", 128, []],
    "certifi": ["2024.12.14", 165, []],
    "fastapi": [
      "0.115.6",
      95,
      ["starlette<0.42.0,>=0.40.0", "pydantic<3.0.0,>=1.7.4", "typing-extensions>=4.8.0"],
      {
        extra: { standard: ["fastapi-cli>=0.0.5", "uvicorn>=0.12.0"], all: ["fastapi-cli>=0.0.5", "uvicorn>=0.12.0"] },
      },
    ],
    "fastapi-cli": ["0.0.7", 11, ["uvicorn>=0.15.0"], { bin: ["fastapi"] }],
    "starlette": ["0.41.3", 73, ["anyio<5,>=3.4.0"]],
    "anyio": ["4.7.0", 93, ["idna>=2.8", "sniffio>=1.1"]],
    "sniffio": ["1.3.1", 10, []],
    "pydantic": ["2.10.4", 432, ["annotated-types>=0.6.0", "pydantic-core==2.27.2", "typing-extensions>=4.12.2"]],
    "pydantic-core": ["2.27.2", 2000, ["typing-extensions!=4.7.0,>=4.6.0"]],
    "annotated-types": ["0.7.0", 14, []],
    "typing-extensions": ["4.12.2", 37, []],
    "uvicorn": ["0.34.0", 62, ["click>=7.0", "h11>=0.8"], { bin: ["uvicorn"] }],
    "h11": ["0.14.0", 58, []],
    "httpx": ["0.28.1", 73, ["anyio", "certifi", "httpcore==1.*", "idna"]],
    "httpcore": ["1.0.7", 78, ["certifi", "h11<0.15,>=0.13"]],
    "psycopg2-binary": ["2.9.10", 3000, [], { mod: "psycopg2" }],
    "psycopg2": ["2.9.10", 385, []],
    "psycopg": ["3.2.3", 197, ["typing-extensions>=4.6"], { extra: { binary: ["psycopg-binary==3.2.3"] } }],
    "psycopg-binary": ["3.2.3", 4200, []],
    "pyyaml": ["6.0.2", 767, [], { mod: "yaml" }],
    "python-dotenv": ["1.0.1", 19, [], { mod: "dotenv" }],
    "numpy": ["2.2.1", 16100, []],
    "pandas": ["2.2.3", 12700, ["numpy>=1.26.0", "python-dateutil>=2.8.2", "pytz>=2020.1", "tzdata>=2022.7"]],
    "python-dateutil": ["2.9.0.post0", 229, ["six>=1.5"], { mod: "dateutil" }],
    "pytz": ["2024.2", 508, []],
    "tzdata": ["2024.2", 346, []],
    "six": ["1.17.0", 11, []],
    "django": ["5.1.4", 8300, ["asgiref<4,>=3.8.1", "sqlparse>=0.3.1"], { bin: ["django-admin"] }],
    "asgiref": ["3.8.1", 23, []],
    "sqlparse": ["0.5.3", 44, []],
    "sqlalchemy": ["2.0.36", 3200, ["typing-extensions>=4.6.0", "greenlet!=0.4.17"]],
    "greenlet": ["3.1.1", 613, []],
    "boto3": ["1.35.87", 139, ["botocore<1.36.0,>=1.35.87", "jmespath<2.0.0,>=0.7.1", "s3transfer<0.11.0,>=0.10.0"]],
    "botocore": [
      "1.35.87",
      13300,
      ["jmespath<2.0.0,>=0.7.1", "python-dateutil<3.0.0,>=2.1", "urllib3!=2.2.0,<3,>=1.25.4"],
    ],
    "jmespath": ["1.0.1", 20, []],
    "s3transfer": ["0.10.4", 83, []],
    "pytest": ["8.3.4", 343, ["iniconfig", "packaging", "pluggy<2,>=1.5"], { bin: ["pytest"] }],
    "iniconfig": ["2.0.0", 6, []],
    "pluggy": ["1.5.0", 20, []],
    "psutil": ["6.1.1", 288, []],
    "prometheus-client": ["0.21.1", 55, []],
    "beautifulsoup4": ["4.12.3", 148, ["soupsieve>1.2"], { mod: "bs4" }],
    "soupsieve": ["2.6", 37, []],
    "pillow": ["11.0.0", 4400, [], { mod: "PIL" }],
    "matplotlib": ["3.10.0", 8600, ["numpy>=1.23", "packaging>=20.0", "pillow>=8"]],
    "scikit-learn": ["1.6.0", 13100, ["numpy>=1.19.5"], { mod: "sklearn" }],
    "aiohttp": ["3.11.11", 1700, []],
    "celery": ["5.4.0", 426, ["click>=8.1.2"], { bin: ["celery"] }],
    "paramiko": ["3.5.0", 227, ["cryptography>=3.3"]],
    "cryptography": ["44.0.0", 4200, []],
    "pymysql": ["1.1.1", 45, []],
    "pymongo": ["4.10.1", 1400, []],
    "rich": ["13.9.4", 242, []],
    "tqdm": ["4.67.1", 78, []],
    "ruff": ["0.8.4", 11500, [], { bin: ["ruff"] }],
    "black": ["24.10.0", 1800, ["click>=8.0.0", "packaging>=22.0"], { bin: ["black"] }],
    "pip": ["24.3.1", 1800, []],
    "setuptools": ["75.6.0", 1200, []],
    "wheel": ["0.45.1", 72, []],
  };
  const TITLES = {
    "flask": "Flask",
    "werkzeug": "Werkzeug",
    "jinja2": "Jinja2",
    "markupsafe": "MarkupSafe",
    "pyyaml": "PyYAML",
    "django": "Django",
    "sqlalchemy": "SQLAlchemy",
    "flask-cors": "Flask-Cors",
  };
  const title = (n) => TITLES[n] || n;
  const parts = (v) => v.split(/[.+-]|(?=[a-z])/).map((x) => (/^\d+$/.test(x) ? Number(x) : -1));
  const compare = (a, b) => {
    const [x, y] = [parts(a), parts(b)];
    for (let i = 0; i < Math.max(x.length, y.length); i++)
      if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
    return 0;
  };
  // does a version fulfil ">=3.0,<4"?
  const fits = (v, spec) =>
    spec
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .every((s) => {
        const [, op, want] = /^(===?|!=|~=|<=|>=|<|>)\s*(.+)$/.exec(s) || [];
        if (!op) return true;
        if (/\*$/.test(want)) return op === "!=" ? !v.startsWith(want.slice(0, -1)) : v.startsWith(want.slice(0, -1));
        const d = compare(v, want);
        if (op === "~=") return d >= 0 && v.startsWith(want.split(".").slice(0, -1).join("."));
        return { "==": d === 0, "===": d === 0, "!=": d !== 0, "<=": d <= 0, ">=": d >= 0, "<": d < 0, ">": d > 0 }[op];
      });
  const REQ = /^([A-Za-z0-9][\w.-]*)\s*(?:\[([^\]]*)\])?\s*((?:===?|!=|~=|<=|>=|<|>)[^;#]*)?\s*(?:;.*)?$/;
  function hasPip(ctx, me) {
    return (
      !!me.venv || /^\/usr\/local\//.test(me.exe) || ctx.host.pkgs.has("python3-pip") || ctx.host.pkgs.has("py3-pip")
    );
  }
  const kb = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)} MB` : `${n} kB`);
  function pip(argv, ctx, me = pythonOf(Object.assign({}, ctx, { exe: pythonBeside(ctx) }))) {
    const own = /^\/usr\/local\//.test(me.exe) || me.venv;
    const pipVersion = own
      ? me.version.startsWith("3.12")
        ? "24.2"
        : "24.0"
      : { "3.10": "22.0.2", "3.11": "23.0.1", "3.12": "24.0", "3.9": "21.2.3" }[me.short];
    const [cmd, ...rest] = argv.filter((a) => a !== "--disable-pip-version-check" && a !== "--no-input");
    const has = installed(ctx.host, me.sites);
    const at = own ? me.site : "/usr/lib/python3/dist-packages";
    if (cmd === "--version" || cmd === "-V") return `pip ${pipVersion} from ${at}/pip (python ${me.short})`;
    if (!cmd || /^(-h|--help|help)$/.test(cmd))
      return "\nUsage:   \n  pip <command> [options]\n\nCommands:\n  install                     Install packages.\n  uninstall                   Uninstall packages.\n  freeze                      Output installed packages in requirements format.\n  list                        List installed packages.\n  show                        Show information about installed packages.\n  check                       Verify installed packages have compatible dependencies.";
    const tools = Object.assign({ pip: { name: "pip", version: pipVersion } }, has);
    const names = Object.keys(tools).sort();
    if (cmd === "list") {
      if (rest.some((a) => /^--format[= ]?freeze$/.test(a)))
        return names.map((n) => `${title(n)}==${tools[n].version}`).join("\n");
      const w = Math.max(7, ...names.map((n) => title(n).length));
      const v = Math.max(7, ...names.map((n) => tools[n].version.length));
      return `${"Package".padEnd(w)} Version\n${"-".repeat(w)} ${"-".repeat(v)}\n${names.map((n) => `${title(n).padEnd(w)} ${tools[n].version}`).join("\n")}`;
    }
    if (cmd === "freeze")
      return names
        .filter((n) => n !== "pip" && n !== "setuptools" && n !== "wheel")
        .map((n) => `${title(n)}==${tools[n].version}`)
        .join("\n");
    if (cmd === "check") return "No broken requirements found.";
    if (cmd === "show") {
      const out = [];
      let lost = "";
      for (const n of rest.filter((a) => !a.startsWith("-")).map(norm)) {
        if (!has[n]) {
          lost += `WARNING: Package(s) not found: ${n}\n`;
          continue;
        }
        const p = PACKAGES[n] || [null, 0, []];
        out.push(
          `Name: ${title(n)}\nVersion: ${has[n].version}\nLocation: ${has[n].site}\nRequires: ${p[2].map((d) => REQ.exec(d)[1]).join(", ")}\nRequired-by: ${Object.keys(
            has,
          )
            .filter((k) => ((PACKAGES[k] || [])[2] || []).some((d) => norm(REQ.exec(d)[1]) === n))
            .map(title)
            .join(", ")}`,
        );
      }
      return { stdout: out.length ? out.join("\n---\n") + "\n" : "", stderr: lost, code: out.length ? 0 : 1 };
    }
    if (cmd === "uninstall") {
      const list = rest.filter((a) => !a.startsWith("-")).map(norm);
      if (!list.length)
        return fail('ERROR: You must give at least one requirement to uninstall (see "pip help uninstall")');
      let out = "";
      let warn = "";
      for (const n of list) {
        if (!has[n]) {
          warn += `WARNING: Skipping ${n} as it is not installed.\n`;
          continue;
        }
        const { site, version } = has[n];
        const mod = ((PACKAGES[n] || [])[3] || {}).mod || folder(n);
        for (const p of [`${site}/${mod}`, `${site}/${folder(n)}`, `${site}/${folder(n)}-${version}.dist-info`])
          if (ctx.vfs.exists(p)) ctx.vfs.remove(p, true);
        for (const b of ((PACKAGES[n] || [])[3] || {}).bin || [])
          if (ctx.vfs.exists(`${me.bin}/${b}`)) ctx.vfs.remove(`${me.bin}/${b}`);
        out += `Found existing installation: ${title(n)} ${version}\nUninstalling ${title(n)}-${version}:\n  Successfully uninstalled ${title(n)}-${version}\n`;
      }
      return { stdout: out, stderr: warn, code: 0 };
    }
    if (cmd !== "install") return fail(`ERROR: unknown command "${cmd}"`);
    return install(rest, ctx, me, { has, pipVersion });
  }
  const pythonBeside = (ctx) => {
    // the pip of a virtual environment installs into it
    const exe = ctx.exe || ctx.shell.which(ctx.name || "pip")?.path || "";
    const p = exe && `${VFS.parent(exe)}/python3`;
    return p && ctx.vfs.isFile(p) ? p : undefined;
  };
  function install(args, ctx, me, { has, pipVersion }) {
    const vfs = ctx.vfs;
    const wants = [];
    let quiet = false;
    let upgrade = false;
    let toUser = false;
    let force = false;
    const bad = (text) => ({ stdout: "", stderr: `ERROR: ${text}\n`, code: 1 });
    const readList = (name) => {
      const p = ctx.resolve(name);
      if (!vfs.isFile(p))
        return bad(`Could not open requirements file: [Errno 2] No such file or directory: '${name}'`);
      if (!ctx.shell.canRead(p))
        return bad(`Could not open requirements file: [Errno 13] Permission denied: '${name}'`);
      const lines = (vfs.read(p) || "").split("\n");
      for (const [i, raw] of lines.entries()) {
        const l = raw
          .replace(/(^|\s)#.*$/, "")
          .replace(/\s*\\$/, "")
          .trim();
        if (!l || /^--(hash|index-url|extra-index-url|trusted-host|find-links|no-binary)/.test(l) || /^-i\b/.test(l))
          continue;
        const more = /^(?:-r|--requirement)[ =]?(.+)$/.exec(l);
        if (more) {
          const r = readList(VFS.norm(more[1].trim(), VFS.parent(p)));
          if (r) return r;
          continue;
        }
        if (!REQ.test(l))
          return bad(
            `Invalid requirement: '${l}': Expected end or semicolon (after name and no valid version specifier) (from line ${i + 1} of ${name})\n    ${l}\n    ${" ".repeat((/^[\w.-]+/.exec(l) || [""])[0].length)}^`,
          );
        wants.push({ req: l, from: `-r ${name} (line ${i + 1})` });
      }
      return null;
    };
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      const r = /^(?:-r|--requirement)(?:=?(.+))?$/.exec(a);
      if (r) {
        const no = readList(r[1] || args[++i] || "");
        if (no) return no;
      } else if (
        /^(-i|--index-url|--extra-index-url|-t|--target|--trusted-host|-c|--constraint|--root-user-action|--prefix|--timeout)$/.test(
          a,
        )
      )
        i++;
      else if (/^(-q+|--quiet)$/.test(a)) quiet = true;
      else if (/^(-U|--upgrade)$/.test(a)) upgrade = true;
      else if (a === "--user") toUser = true;
      else if (a === "--break-system-packages") force = true;
      else if (/^(-e|--editable)$/.test(a))
        return bad(
          `file://${ctx.resolve(args[i + 1] || "")} does not appear to be a Python project: neither 'setup.py' nor 'pyproject.toml' found.`,
        );
      else if (a.startsWith("-")) {
        if (
          !/^--?(no-cache-dir|no-deps|pre|force-reinstall|no-warn-script-location|only-binary.*|prefer-binary|progress-bar.*|root-user-action=.*|index-url=.*|extra-index-url=.*|trusted-host=.*|v+|verbose|no-build-isolation|compile|no-compile|ignore-installed|I|upgrade-strategy.*|target=.*|timeout=.*)$/.test(
            a,
          )
        )
          return {
            stdout: "",
            stderr: `\nUsage:   \n  pip install [options] <requirement specifier> [package-index-options] ...\n\nno such option: ${a}\n`,
            code: 2,
          };
      } else if (a === "." || a.startsWith("./") || a.startsWith("/"))
        return bad(`Directory '${a}' is not installable. Neither 'setup.py' nor 'pyproject.toml' found.`);
      else if (!REQ.test(a))
        return bad(
          `Invalid requirement: '${a}'${/^=/.test(a) ? "" : ": Expected end or semicolon (after name and no valid version specifier)"}`,
        );
      else wants.push({ req: a, from: "" });
    }
    if (!wants.length) return bad('You must give at least one requirement to install (see "pip help install")');
    if (me.managed && !force)
      return fail(
        `error: externally-managed-environment\n\n× This environment is externally managed\n╰─> To install Python packages system-wide, try apt install\n    python3-xyz, where xyz is the package you are trying to\n    install.\n    \n    If you wish to install a non-Debian-packaged Python package,\n    create a virtual environment using python3 -m venv path/to/venv.\n    Then use path/to/venv/bin/python and path/to/venv/bin/pip. Make\n    sure you have python3-full installed.\n    \n    If you wish to install a non-Debian packaged Python application,\n    it may be easiest to use pipx install xyz, which will manage a\n    virtual environment for you. Make sure you have pipx installed.\n    \n    See /usr/share/doc/python${me.short}/README.venv for more information.\n\nnote: If you believe this is a mistake, please contact your Python installation or OS distribution provider. You can override this, at the risk of breaking your Python installation or OS, by passing --break-system-packages.\nhint: See PEP 668 for the detailed specification.`,
      );
    const lines = [];
    const say = (l) => void (quiet || lines.push(l));
    const system = ctx.shell.canWrite(`${me.site}/x`) || (!vfs.exists(me.site) && ctx.root);
    const user = !me.venv && (toUser || !system);
    if (user && !toUser) say("Defaulting to user installation because normal site-packages is not writeable");
    const site = user ? me.user : me.site;
    const bin = user ? `${ctx.shell.home()}/.local/bin` : me.bin;
    const picked = {};
    const order = [];
    const todo = wants.map((w) => Object.assign({ by: null }, w));
    let problem = null;
    // breadth first, as pip asks for them
    for (let i = 0; i < todo.length && !problem; i++) {
      const w = todo[i];
      const [, raw, extras, spec = ""] = REQ.exec(w.req);
      const n = norm(raw);
      const why = w.by ? ` (from ${w.by})` : w.from ? ` (from ${w.from})` : "";
      const label = `${raw}${extras ? `[${extras}]` : ""}${spec.trim().replace(/\s/g, "")}`;
      const known = PACKAGES[n];
      if (picked[n]) continue;
      if (has[n] && fits(has[n].version, spec) && !(upgrade && !w.by)) {
        say(`Requirement already satisfied: ${label} in ${has[n].site}${why} (${has[n].version})`);
        picked[n] = { version: has[n].version, old: true };
      } else {
        const exact = /^===?\s*([\w.]+)$/.exec(spec.trim());
        const version = !known
          ? null
          : fits(known[0], spec)
            ? known[0]
            : exact && compare(exact[1], known[0]) < 0
              ? exact[1]
              : /[<~]/.test(spec)
                ? below(known[0], spec)
                : null;
        if (!version) {
          const list = known ? older(known[0]).concat(known[0]).join(", ") : "none";
          problem = `ERROR: Could not find a version that satisfies the requirement ${label}${why} (from versions: ${list})\nERROR: No matching distribution found for ${label}${why ? "" : ""}\n`;
          if (!known)
            problem += IG.t(
              "ℹ この訓練環境の PyPI にあるのは、よく使われるパッケージだけです（flask、fastapi、requests、redis など）。\n",
            );
          break;
        }
        say(`Collecting ${label}${why}`);
        const wheel = `${folder(n)}-${version}-${known[1] > 280 && !/^(django|pip|flask|pytest|botocore|setuptools|pydantic|celery)$/.test(n) ? `cp${me.short.replace(".", "")}-cp${me.short.replace(".", "")}-manylinux_2_17_x86_64.manylinux2014_x86_64` : "py3-none-any"}.whl`;
        say(
          `  Downloading ${wheel}${Number(pipVersion.split(".")[0]) >= 23 ? `.metadata (${(1.5 + (IG.util.hash(n) % 80) / 10).toFixed(1)} kB)` : ` (${kb(known[1])})`}`,
        );
        picked[n] = { version, wheel, known };
        order.push(n);
        const pkgExtras = (known[3] || {}).extra || {};
        const more = known[2].concat((extras || "").split(",").flatMap((e) => pkgExtras[e.trim()] || []));
        const parent = w.by ? w.by : title(n) === raw ? raw : raw;
        for (const d of more)
          todo.push({
            req: d,
            by: w.by ? `${parent}->${raw}` : `${label}${w.from ? `->${w.from}` : ""}`.replace(/^(.*)->(.*)$/, "$1->$2"),
          });
      }
      const p = picked[n];
      if (p.old && known) for (const d of known[2]) todo.push({ req: d, by: raw });
    }
    if (problem) return { stdout: lines.map((l) => l + "\n").join(""), stderr: problem, code: 1 };
    const fresh = order.map((n) => [n, picked[n]]);
    let kbytes = 0;
    if (Number(pipVersion.split(".")[0]) >= 23)
      for (const [, p] of fresh) say(`Downloading ${p.wheel} (${kb(p.known[1])})`);
    for (const [, p] of fresh) kbytes += p.known[1];
    ctx.shell.pass(700 + fresh.length * 120 + kbytes / 12);
    if (fresh.length) {
      const last = fresh.map(([n]) => n).reverse();
      say(`Installing collected packages: ${last.map(title).join(", ")}`);
      const own = { owner: ctx.user, group: ctx.host.primaryGroup(ctx.user) };
      const make = (p, text, size, mode) => {
        if (!vfs.isDir(VFS.parent(p))) vfs.mkdirp(VFS.parent(p), Object.assign({ ownParents: true }, own));
        vfs.write(p, text, Object.assign({ size, mode }, own));
      };
      const bins = [];
      for (const [n, p] of fresh) {
        const more = p.known[3] || {};
        if (has[n]) {
          say(
            `  Attempting uninstall: ${title(n)}\n    Found existing installation: ${title(n)} ${has[n].version}\n    Uninstalling ${title(n)}-${has[n].version}:\n      Successfully uninstalled ${title(n)}-${has[n].version}`,
          );
          const old = `${has[n].site}/${folder(n)}-${has[n].version}.dist-info`;
          if (vfs.exists(old)) vfs.remove(old, true);
        }
        make(
          `${site}/${more.mod || folder(n)}/__init__.py`,
          `# ${title(n)} ${p.version}\n`,
          Math.round(p.known[1] * 3200),
          0o644,
        );
        if (more.mod) make(`${site}/${folder(n)}/__init__.py`, "", 0, 0o644);
        make(
          `${site}/${folder(n)}-${p.version}.dist-info/METADATA`,
          `Metadata-Version: 2.1\nName: ${title(n)}\nVersion: ${p.version}\n`,
          undefined,
          0o644,
        );
        for (const b of more.bin || []) {
          make(`${bin}/${b}`, "\x7fELF", 230, 0o755);
          if (ctx.host.commands) ctx.host.commands.add(b);
          bins.push(b);
        }
      }
      if (user && !(ctx.env.PATH || "").split(":").includes(bin))
        for (const b of bins)
          lines.push(
            `  WARNING: The script ${b} is installed in '${bin}' which is not on PATH.\n  Consider adding this directory to PATH or, if you prefer to suppress this warning, use --no-warn-script-location.`,
          );
      say(
        `Successfully installed ${fresh
          .map(([n, p]) => `${title(n)}-${p.version}`)
          .sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1))
          .join(" ")}`,
      );
    }
    const root = ctx.root && !me.venv && !args.some((a) => /^--root-user-action/.test(a));
    const warn = root
      ? "WARNING: Running pip as the 'root' user can result in broken permissions and conflicting behaviour with the system package manager, possibly rendering your system unusable. It is recommended to use a virtual environment instead: https://pip.pypa.io/warnings/venv. Use the --root-user-action option if you know what you are doing and want to suppress this warning.\n"
      : "";
    const news =
      ctx.host.inside && /^\/usr\/local\//.test(me.exe) && !quiet
        ? `\n[notice] A new release of pip is available: ${pipVersion} -> 24.3.1\n[notice] To update, run: pip install --upgrade pip\n`
        : "";
    return { stdout: lines.map((l) => l + "\n").join(""), stderr: warn + news, code: 0 };
  }
  // the newest version below the limit of "<3" or "~=2.1": made up from the limit
  function below(latest, spec) {
    const m = /<\s*(\d+)(?:\.(\d+))?/.exec(spec);
    const same = /~=\s*([\d.]+)/.exec(spec);
    if (same) return same[1];
    if (!m) return null;
    const low = /(?:>=|>)\s*([\d.]+)/.exec(spec);
    if (low) return low[1].split(".").length < 3 ? low[1] + ".0" : low[1];
    const [a, b] = [Number(m[1]), Number(m[2] || 0)];
    return b ? `${a}.${b - 1}.0` : a ? `${a - 1}.0.0` : null;
  }
  const older = (v) => {
    const [a, b] = v.split(".").map(Number);
    const out = [];
    for (let i = Math.max(0, a - 2); i < a; i++) out.push(`${i}.0.0`, `${i}.1.0`);
    for (let i = 0; i < Math.min(b, 4); i++) out.push(`${a}.${i}.0`);
    return out;
  };
  C.pip = (argv, ctx) => pip(argv, ctx);
  C.pip3 = C.pip;

  /* ================================================================ flask run, uvicorn, gunicorn, fastapi */
  // --host 0.0.0.0, --host=0.0.0.0, -h…: {opts, rest}
  function options(argv, short, flags) {
    const o = {};
    const rest = [];
    for (let i = 0; i < argv.length; i++) {
      const [, name, value] = /^(--?[A-Za-z][\w-]*)(?:=([\s\S]*))?$/.exec(argv[i]) || [];
      if (!name) {
        rest.push(argv[i]);
        continue;
      }
      const key = short[name] || name.replace(/^-+/, "");
      if (flags.includes(key)) o[key] = true;
      else o[key] = value !== undefined ? value : argv[++i];
    }
    return { o, rest };
  }
  /** Finds the app of a module ("main:app") and hands it to `serve`. first: what the server does before that;
   *  broken: what it says when the module cannot be read. */
  function withApp(ctx, me, spec, serve, notFound, { first = null, broken = null } = {}) {
    const run = program(ctx, { file: `${me.bin}/${ctx.name}`, argv: [ctx.name], py: me, dir: ctx.cwd });
    const { py } = run;
    return finish(
      ctx,
      run,
      () =>
        py.within(() => {
          const web = py.library.__web;
          const file = spec.split(":")[0].replace(/\.py$/, "").replace(/\//g, ".");
          if (first) first(web);
          if (!py.o.find(file)) return notFound(file, web);
          let found;
          try {
            found = web.find(`${file}:${spec.split(":")[1] || ""}`.replace(/:$/, ""));
          } catch (e) {
            if (!broken || !(e instanceof IG.python.PyErr)) throw e;
            return broken(web, e);
          }
          return serve(web, found);
        }),
      ctx.name,
    );
  }
  const TOOLS = {
    flask(argv, ctx, me = pythonOf(Object.assign({}, ctx, { exe: pythonBeside(ctx) }))) {
      ctx.argv = argv;
      const { o, rest } = options(argv, { "-h": "host", "-p": "port", "-A": "app" }, [
        "debug",
        "reload",
        "no-debug",
        "no-reload",
        "version",
        "help",
        "with-threads",
      ]);
      if (o.version)
        return `Python ${me.version}\nFlask ${(installed(ctx.host, me.sites).flask || {}).version}\nWerkzeug ${(installed(ctx.host, me.sites).werkzeug || {}).version}`;
      if (!rest.length)
        return "Usage: flask [OPTIONS] COMMAND [ARGS]...\n\n  A general utility script for Flask applications.\n\nOptions:\n  -e, --env-file FILE   Load environment variables from this file.\n  -A, --app IMPORT      The Flask application or factory function to load, in\n                        the form 'module:name'.\n  --debug / --no-debug  Set debug mode.\n  --version             Show the Flask version.\n  --help                Show this message and exit.\n\nCommands:\n  routes  Show the routes for the app.\n  run     Run a development server.\n  shell   Run a shell in the app context.";
      const [cmd] = rest;
      if (!/^(run|routes)$/.test(cmd))
        return fail(
          `Usage: flask [OPTIONS] COMMAND [ARGS]...\nTry 'flask --help' for help.\n\nError: No such command '${cmd}'.`,
          2,
        );
      const given = o.app || ctx.env.FLASK_APP;
      const spec = given || ["wsgi.py", "app.py"].find((f) => ctx.vfs.isFile(ctx.resolve(f)));
      const usage = "Usage: flask run [OPTIONS]\nTry 'flask run --help' for help.\n\n";
      if (!spec)
        return fail(
          `${usage}Error: Could not locate a Flask application. Use the 'flask --app' option, 'FLASK_APP' environment variable, or a 'wsgi.py' or 'app.py' file in the current directory.`,
          2,
        );
      return withApp(
        ctx,
        me,
        spec,
        (web, { app, m, mod }) => {
          const found = app && app.app ? app : Object.values(m.attrs).find((v) => v && v.app && !v.app.asgi);
          if (!found) {
            const make = m.attrs.create_app || m.attrs.make_app;
            const made = make && web.py.call(make, []);
            if (!made) {
              ctx.err(
                `${usage}Error: Failed to find Flask application or factory in module '${mod}'. Use '${mod}:name' to specify one.\n`,
              );
              return 2;
            }
            return web.flaskRun(made, o);
          }
          if (cmd === "routes") {
            const list = found.app.rules
              .map((r) => [r.endpoint, r.methods.join(", "), r.path])
              .concat([["static", "GET", "/static/<path:filename>"]]);
            const w = [0, 1, 2].map((i) =>
              Math.max(["Endpoint", "Methods", "Rule"][i].length, ...list.map((r) => r[i].length)),
            );
            const row = (r) =>
              r
                .map((x, i) => x.padEnd(w[i]))
                .join("  ")
                .trimEnd() + "\n";
            ctx.out(row(["Endpoint", "Methods", "Rule"]) + row(w.map((n) => "-".repeat(n))) + list.map(row).join(""));
            return 0;
          }
          found.app.shown = spec.split(":")[0].replace(/\.py$/, "") + (given && /\.py$/.test(given) ? ".py" : "");
          return web.flaskRun(
            found,
            Object.assign({}, o, {
              host: o.host || ctx.env.FLASK_RUN_HOST,
              port: o.port || ctx.env.FLASK_RUN_PORT,
              debug: o.debug || /^(1|true)$/i.test(ctx.env.FLASK_DEBUG || ""),
            }),
          );
        },
        (mod) => {
          ctx.err(`${usage}Error: Could not import '${mod}'.\n`);
          return 2;
        },
      );
    },
    uvicorn(argv, ctx, me = pythonOf(Object.assign({}, ctx, { exe: pythonBeside(ctx) }))) {
      ctx.argv = argv;
      const { o, rest } = options(argv, {}, ["reload", "version", "help", "proxy-headers", "factory", "no-access-log"]);
      const v = (installed(ctx.host, me.sites).uvicorn || {}).version;
      if (o.version) return `Running uvicorn ${v} with CPython ${me.version} on Linux`;
      if (!rest[0])
        return fail(
          "Usage: uvicorn [OPTIONS] APP\nTry 'uvicorn --help' for help.\n\nError: Missing argument 'APP'.",
          2,
        );
      if (!rest[0].includes(":")) {
        ctx.err(
          `ERROR:    Error loading ASGI app. Import string "${rest[0]}" must be in format "<module>:<attribute>".\n`,
        );
        return { stdout: "", code: 1 };
      }
      return withApp(
        ctx,
        me,
        rest[0],
        (web, { app, mod, name }) => {
          if (!app) {
            ctx.err(`ERROR:    Error loading ASGI app. Attribute "${name}" not found in module "${mod}".\n`);
            return 1;
          }
          return web.uvicornRun(app, o.host || "127.0.0.1", Number(o.port || 8000));
        },
        (mod) => {
          ctx.err(`ERROR:    Error loading ASGI app. Could not import module "${mod}".\n`);
          return 1;
        },
      );
    },
    gunicorn(argv, ctx, me = pythonOf(Object.assign({}, ctx, { exe: pythonBeside(ctx) }))) {
      ctx.argv = argv;
      const { o, rest } = options(
        argv,
        { "-b": "bind", "-w": "workers", "-k": "worker-class", "-t": "timeout", "-c": "config" },
        ["version", "help", "reload", "preload", "daemon", "D"],
      );
      if (o.version) return `gunicorn (version ${(installed(ctx.host, me.sites).gunicorn || {}).version})`;
      if (!rest[0])
        return fail("usage: gunicorn [OPTIONS] [APP_MODULE]\ngunicorn: error: No application module specified.", 1);
      const bind = o.bind || (ctx.env.PORT ? `0.0.0.0:${ctx.env.PORT}` : "127.0.0.1:8000");
      const [addr, port] = bind.includes(":")
        ? [bind.slice(0, bind.lastIndexOf(":")) || "0.0.0.0", bind.slice(bind.lastIndexOf(":") + 1)]
        : [bind, "8000"];
      const spec = rest[0].includes(":") ? rest[0] : `${rest[0]}:application`;
      const workers = Number(o.workers || ctx.env.WEB_CONCURRENCY || 1);
      return withApp(
        ctx,
        me,
        spec,
        (web, { app, mod, name }) => {
          if (!app) return web.gunicornFails(`Failed to find attribute '${name}' in '${mod}'.`, me.site);
          return web.gunicornRun(app, addr, Number(port), { access: o["access-logfile"] === "-", workers });
        },
        (mod, web) => web.gunicornFails(web.py.err("ModuleNotFoundError", `No module named '${mod}'`), me.site),
        {
          first: (web) =>
            web.gunicornStart(addr, Number(port), {
              workers,
              worker: o["worker-class"],
            }),
          broken: (web, e) => web.gunicornFails(e, me.site),
        },
      );
    },
    fastapi(argv, ctx, me = pythonOf(Object.assign({}, ctx, { exe: pythonBeside(ctx) }))) {
      ctx.argv = argv;
      const { o, rest } = options(argv, {}, ["reload", "version", "help", "proxy-headers", "no-reload"]);
      if (o.version) return `FastAPI CLI version: ${(installed(ctx.host, me.sites)["fastapi-cli"] || {}).version}`;
      const [cmd, path] = rest;
      if (!/^(run|dev)$/.test(cmd || ""))
        return fail(
          "Usage: fastapi [OPTIONS] COMMAND [ARGS]...\nTry 'fastapi --help' for help.\n\nError: Missing command.",
          2,
        );
      const file = path || ["main.py", "app.py", "api.py", "app/main.py"].find((f) => ctx.vfs.isFile(ctx.resolve(f)));
      if (!file || !ctx.vfs.isFile(ctx.resolve(file)))
        return fail(
          `ERROR: ${path ? `Path does not exist ${path}` : "Could not find a default file to run, please provide an explicit path"}`,
        );
      const host = o.host || (cmd === "dev" ? "127.0.0.1" : "0.0.0.0");
      return withApp(
        ctx,
        me,
        file,
        (web, { m }) => {
          const name = Object.keys(m.attrs).find((k) => m.attrs[k] && m.attrs[k].app && m.attrs[k].app.asgi);
          if (!name) {
            ctx.err("ERROR: Could not find FastAPI app in module, try using --app\n");
            return 1;
          }
          ctx.out(
            `\n   FastAPI   Starting ${cmd === "dev" ? "development" : "production"} server 🚀\n\n    server   Server started at http://${host}:${o.port || 8000}\n    server   Documentation at http://${host}:${o.port || 8000}/docs\n\n       tip   ${cmd === "dev" ? "Running in development mode, for production use: fastapi run" : "Logs will be written below"}\n\n`,
          );
          return web.uvicornRun(m.attrs[name], host, Number(o.port || 8000));
        },
        () => 1,
      );
    },
  };
  for (const [n, f] of Object.entries(TOOLS)) C[n] = (argv, ctx) => f(argv, ctx);

  IG.py = { pythonOf, installed, folder, PACKAGES };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
