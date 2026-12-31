/* Shell session: login stack (ssh/su/sudo -i), variables, functions, aliases, jobs, history,
 * shell builtins, command dispatch (PATH, packages, scripts, permissions) and Tab completion.
 * Parsing/expansion/execution live in bash.js; Linux commands in coreutils.js / sysutils.js. */
(function (IG) {
  "use strict";
  const VFS = IG.VFS;
  const B = IG.bash;
  IG.commands = IG.commands || {};
  const C = IG.commands;

  const nl = (t) => (t && !t.endsWith("\n") ? t + "\n" : t || "");
  // Normalize any command result to {stdout, stderr, code, ...extras}
  function norm(r) {
    if (r === undefined || r === null) return { stdout: "", stderr: "", code: 0 };
    if (typeof r === "string") return { stdout: nl(r), stderr: "", code: 0 };
    if ("stdout" in r || "stderr" in r) return Object.assign({ stdout: "", stderr: "", code: 0 }, r);
    const text = nl(r.out || "");
    return Object.assign({}, r, r.err ? { stdout: "", stderr: text } : { stdout: text, stderr: "" }, {
      code: r.code || 0,
    });
  }
  IG.shellNorm = norm;

  // `--version` of the commands that have no answer of their own
  const VERSION = {
    awk: "GNU Awk 5.1.0, API: 3.0",
    bash: "",
    find: "find (GNU findutils) 4.8.0",
    grep: "grep (GNU grep) 3.7",
    gzip: "gzip 1.10",
    less: "less 590 (GNU regular expressions)\nCopyright (C) 1984-2021  Mark Nudelman",
    nano: " GNU nano, version 6.2\n (C) 1999-2011, 2013-2022 Free Software Foundation, Inc.",
    sed: "sed (GNU sed) 4.8",
    ssh: "OpenSSH_8.9p1 Ubuntu-3ubuntu0.10, OpenSSL 3.0.2 15 Mar 2022",
    systemctl: "systemd 249 (249.11-0ubuntu3.12)",
    tar: "tar (GNU tar) 1.34",
    vi: "VIM - Vi IMproved 8.2 (2019 Dec 12)\nIncluded patches: 1-3995",
    xargs: "xargs (GNU findutils) 4.8.0",
  };
  const PACKAGE_VERSION = {
    "coreutils": "(GNU coreutils) 8.32",
    "diffutils": "(GNU diffutils) 3.8",
    "procps": "from procps-ng 3.3.17",
    "psmisc": "(PSmisc) 23.4",
    "util-linux": "from util-linux 2.37.2",
  };
  function versionOf(name) {
    const same =
      { gawk: "awk", journalctl: "systemctl", hostnamectl: "systemctl", vim: "vi", view: "vi" }[name] || name;
    if (same in VERSION) return VERSION[same];
    const pkg = PACKAGE_VERSION[IG.linux.CMD_PKG[name]];
    return pkg ? `${name} ${pkg}` : "";
  }

  /* Commands that go on until somebody stops them. In the foreground the terminal shows what they print and comes
   * back; in the background they stay, and `timeout` ends them. */
  const has = (re) => (a) => a.some((x) => re.test(x));
  const not = (re) => (a) => !a.some((x) => re.test(x));
  const lone = (a) => a.filter((x) => /^\d+$/.test(x)).length === 1; // vmstat 1: an interval without a count
  const ENDLESS = {
    cat: has(/^\/dev\/(zero|u?random)$/),
    dd: (a) => a.some((x) => /^if=\/dev\/(zero|u?random)$/.test(x)) && !a.some((x) => x.startsWith("count=")),
    iostat: lone,
    journalctl: has(/^(-\w*f|--follow)$/),
    mpstat: lone,
    nc: has(/^-\w*l/),
    pidstat: lone,
    ping: not(/^-\w*[cw]/),
    ssh: (a) => has(/^-\w*N\w*$/)(a) && not(/^-\w*f\w*$/)(a), // -f goes to the background by itself
    tail: has(/^(-\w*[fF]|--follow.*)$/),
    tcpdump: not(/^-(\w*c|\w*r|D|h)/),
    top: not(/^-?\w*n\d*$/),
    vmstat: lone,
    watch: () => true,
    yes: () => true,
  };
  ENDLESS.netcat = ENDLESS.nc;

  /* A command in the background (cmd &). `ms` is the time it needs: Infinity for one that never ends by itself;
   * `later` holds what it prints after a sleep, `ended` how a signal ended it. */
  class Job {
    constructor(n, cmd, proc, shell) {
      this.n = n;
      this.cmd = cmd;
      this.proc = proc; // the process, as ps shows it
      this.pid = 5000 + Math.floor(IG.util.random() * 4000);
      this.shell = shell;
      this.host = shell.host.name;
      this.user = shell.user;
      this.depth = shell.stack.length;
      this.started = shell.time();
      this.log = null; // of a program in a container: all that it prints, {at, text, err}
      // of a server: {procs, stops (its exit code at SIGTERM)}, or ask(signal): the code, null when it goes on
      this.server = null;
      this.ms = 0;
      this.code = 0;
      this.later = [];
      this.again = false; // started again by its restart policy
      this.refused = null; // why the kernel did not start the program (startError)
      this.ended = null;
      this.stopped = false;
    }
    get done() {
      return !!this.ended || (!this.stopped && this.shell.time() >= this.started + this.ms);
    }
    get state() {
      if (this.ended) return this.ended;
      if (this.stopped) return "Stopped";
      return !this.done ? "Running" : this.code ? `Exit ${this.code}` : "Done";
    }
    // what `wait` returns
    get result() {
      if (!this.ended) return this.code;
      return 128 + ({ Killed: 9, Interrupt: 2, Hangup: 1, Quit: 3 }[this.ended] || 15);
    }
    // it ends by itself now
    finish() {
      this.ms = Math.max(0, this.shell.time() - this.started);
    }
    // a signal: STOP and CONT hold it and let it go on, the others end it
    signal(sig) {
      if (sig === "STOP" || sig === "TSTP") this.stopped = true;
      else if (sig === "CONT") this.stopped = false;
      else if (sig !== 0 && !["CHLD", "WINCH", "URG"].includes(sig)) {
        const own = this.asks(sig);
        if (own === null) return;
        if (own !== undefined) {
          this.finish();
          this.code = own;
          return;
        }
        this.ended = { KILL: "Killed", HUP: "Hangup", INT: "Interrupt", QUIT: "Quit" }[sig] || "Terminated";
      }
    }
    // what the program itself does at a signal: its exit code, null when it goes on, undefined when it does nothing
    asks(sig) {
      return /^(TERM|INT)$/.test(sig) && this.server && this.server.ask ? this.server.ask(sig) : undefined;
    }
    line(mark, long = false) {
      return `[${this.n}]${mark}  ${long ? this.pid + " " : ""}${this.state.padEnd(24)}${this.cmd}${this.state === "Running" ? " &" : ""}\n`;
    }
  }

  /** Where the lines of here-documents stand: [from, to] of each. An ! in them is only a character. */
  function hereTexts(src) {
    const out = [];
    const wait = [];
    let at = 0;
    for (const l of src.split("\n")) {
      const [doc] = wait;
      if (doc) {
        if (l) out.push([at, at + l.length]);
        if ((doc.strip ? l.replace(/^\t+/, "") : l) === doc.end) wait.shift();
      } else
        for (const m of l.matchAll(/(?<!<)<<(-?)\s*(?:'([^']+)'|"([^"]+)"|\\?([\w.+-]+))/g))
          wait.push({ strip: !!m[1], end: m[2] || m[3] || m[4] });
      at += l.length + 1;
    }
    return out;
  }

  // what a login on a host starts with (~/.profile, ~/.bashrc)
  const LOGIN = {
    PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin",
    SHELL: "/bin/bash",
    LANG: "C.UTF-8",
    TERM: "xterm-256color",
    HISTSIZE: "1000",
    EDITOR: "vi",
    PS1: "\\u@\\h:\\w\\$ ",
  };
  const ALIASES = {
    ls: "ls --color=auto",
    grep: "grep --color=auto",
    ll: "ls -alF",
    la: "ls -A",
    l: "ls -CF",
    k: "kubectl",
  };
  /** A table of names: one like "constructor" is in it only when somebody put it there. */
  const table = (...from) => Object.assign(Object.create(null), ...from);
  // the state of a shell of its own (see enter)
  const fresh = (vars, exported, aliases) => ({
    vars: table(PRESET, vars),
    exported: new Set(exported),
    readonly: new Set(),
    arrays: table(), // name → an array, or a Map for declare -A
    attrs: table(), // name → letters of declare: i, l, u, n, a, A; "" for a name that has no value yet
    funcs: table(),
    exportedFuncs: new Set(), // export -f
    aliases: table(aliases),
    completions: new Map(), // of the builtin `complete`
    opts: table({ extglob: true }), // of set and shopt; the bash-completion of Ubuntu turns extglob on
    traps: table(), // signal → commands
    heldTraps: null, // of the shell around a ( ) or $( ): only for `trap -p`
    umask: undefined,
    calls: [], // the functions that run now: {name, line and from (where it was called), file}
    where: "", // the script that runs now, as error messages name it
    posStack: [[]],
    localStack: [],
    dirStack: [],
    lastCode: 0,
    euid: null, // set by sudo during a command
    homeOverride: false,
    scriptName: undefined,
  });

  /** Variables that every shell has without anybody setting them. */
  const PRESET = table({
    BASH: "/bin/bash",
    PS2: "> ",
    PS4: "+ ",
    IFS: " \t\n",
    OPTIND: "1",
    OPTERR: "1",
    HOSTTYPE: "x86_64",
    MACHTYPE: "x86_64-pc-linux-gnu",
    OSTYPE: "linux-gnu",
  });
  // what the terminal sends for Ctrl+D and Ctrl+C
  const KEYS = { "\x04": "eof", "\x03": "stop" };
  /* Programs that read the terminal when no file is named: how many words (besides options) they take before a file,
   * and the options that have a value of their own. */
  const READERS = {
    cat: [0],
    tac: [0],
    nl: [0],
    rev: [0],
    wc: [0],
    uniq: [0],
    sort: [0, /^-[kt]$/],
    head: [0, /^-[nc]$/],
    tail: [0, /^-[nc]$/],
    cut: [0, /^-[dfcb]$/],
    base64: [0, /^-w$/],
    md5sum: [0],
    sha1sum: [0],
    sha256sum: [0],
    grep: [1, /^-[ABCm]$/],
    sed: [1],
    awk: [1, /^-[Fv]$/],
    jq: [1],
    tr: [2],
    tee: [Infinity],
    xargs: [Infinity],
  };
  // options with which they read a file, or nothing at all
  const FILE_OR_NONE = {
    grep: /^(-[a-zA-Z]*[rRef]|--recursive|--(file|regexp)\b.*)$/,
    sed: /^(-[nErsz]*[ief].*|--(in-place|expression|file)\b.*)$/,
    awk: /^(-f.*|--file\b.*)$/,
    jq: /^(-[a-zA-Z]*[nfh][a-zA-Z]*|--(null-input|from-file|args|jsonargs)\b.*)$/,
  };
  /** The words of `read`: {names, r, s, p (the prompt) …}; bad: [letter, true when its value is missing]. */
  function readOptions(words) {
    /** @type {any} */
    const f = { names: [] };
    let i = 0;
    for (; i < words.length && /^-./.test(words[i]) && words[i] !== "--"; i++)
      for (let k = 1; k < words[i].length; k++) {
        const c = words[i][k];
        if ("adinNptu".includes(c)) {
          f[c] = words[i].slice(k + 1) || words[++i];
          if (f[c] === undefined) return { bad: [c, true] };
          break;
        }
        if (!"ers".includes(c)) return { bad: [c, false] };
        f[c] = true;
      }
    f.names = words.slice(words[i] === "--" ? i + 1 : i);
    return f;
  }
  IG.readOptions = readOptions;
  /** Does this line start with a program that waits for what is typed? {name, echo, one (one line is enough), prompt} */
  function waitsForInput(ast) {
    let n = ast;
    let piped = false;
    while (n && n.type !== "simple") {
      if (n.type === "pipe") piped = true;
      n =
        n.type === "list" && n.items[0]
          ? n.items[0].node
          : n.type === "andor"
            ? n.first
            : n.type === "pipe"
              ? n.cmds[0]
              : null;
    }
    if (!n || n.redirs.some((r) => r.op.startsWith("<"))) return null;
    let [name, ...args] = n.words;
    while (name === "sudo" && args.length && !args[0].startsWith("-")) [name, ...args] = args;
    if (/^(kubectl|k|oc)$/.test(name)) return /(^| )(-f|--filename)[ =]?-( |$)/.test(args.join(" ")) ? { name } : null;
    if (name === "docker") return args.includes("--password-stdin") ? { name } : null;
    if (name === "crontab") return args.join() === "-" ? { name } : null;
    if (name === "read") {
      const f = readOptions(args);
      return f.bad ? null : { name, prompt: f.p, one: f.s ? "hidden" : "line" };
    }
    if (!Object.keys(READERS).includes(name)) return null;
    const [takes, valued] = READERS[name];
    if (FILE_OR_NONE[name] && args.some((a) => FILE_OR_NONE[name].test(a))) return null;
    const at = valued ? args.findIndex((a) => valued.test(a)) : -1;
    if (at >= 0 && (args[at + 1] === undefined || (args[at] === "-v" && !args[at + 1].includes("=")))) return null;
    const words = args.filter((a, i) => !(/^-./.test(a) || (valued && i && valued.test(args[i - 1]))) && a !== "-");
    if (name === "awk" && /^['"]?\s*BEGIN\b/.test(words[0] || "") && !/\}\s*[^\s'"]/.test(words[0])) return null;
    if (args.some((a) => /^--(help|version)$/.test(a)) || words.length > takes || (takes < 3 && words.length < takes))
      return null;
    const bare = !piped && !args.length && !n.redirs.length && ast.type === "list" && ast.items.length === 1;
    return { name, echo: name === "cat" && bare };
  }

  class Shell {
    constructor(world, opt = {}) {
      this.world = world;
      const h = world.hosts.bastion;
      /* The shells that wait for this one to end: after ssh, su, sudo -i, bash, docker exec -it … sh. A frame says
       * where it runs: host, the container on it (inside), user, cwd; `kept` is the state of the one before. */
      this.stack = [{ host: "bastion", user: h.user, cwd: h.home, prev: h.home }];
      this.begin(fresh(LOGIN, ["PATH", "SHELL", "LANG", "TERM", "EDITOR"], ALIASES));
      this.history = [];
      this.interactive = true;
      this.columns = 100; // how many letters fit on a line of the terminal (ui/app.js measures it)
      this.jobs = [];
      this.job = null; // the job that this (sub)shell works for
      this.waited = {}; // process id → exit code of jobs that have ended
      this.deadline = Infinity; // set by `timeout`
      this.pipeCodes = ["0"]; // $PIPESTATUS
      this.lastWord = ""; // $_
      this.testIo = null; // of the [ ] that is asked now, for -t
      this.depth = 0; // $BASH_SUBSHELL
      this.chunks = [];
      this.interp = new B.Interp(this);
      this.started = world.now();
      Object.assign(this.vars, opt.env || {});
    }
    /* ---------------- identity & location */
    get frame() {
      return this.stack[this.stack.length - 1];
    }
    /** The container or pod that this shell runs in: a small host of its own (sim/inside.js), or null. */
    get inside() {
      return this.frame.inside || null;
    }
    get host() {
      return this.inside || this.frame.machine || this.world.hosts[this.frame.host];
    }
    get cwd() {
      return this.frame.cwd;
    }
    get user() {
      return this.euid || this.frame.user;
    }
    get root() {
      return this.user === "root";
    }
    set root(v) {
      this.euid = v ? "root" : null;
    }
    home(user = this.user) {
      const u = this.host.users[user];
      return u ? u.home : "/";
    }
    /* Another shell reads the commands from now on. frame: {host, inside, user, cwd, shell ("sh"), via, onExit};
     * state: its variables and so on, by default those of a login. */
    /** What belongs to one shell (see fresh); the shell below it gets its own back when this one ends. */
    begin(s) {
      this.vars = s.vars;
      this.exported = s.exported;
      this.readonly = s.readonly;
      this.arrays = s.arrays;
      this.attrs = s.attrs;
      this.traps = s.traps;
      this.heldTraps = s.heldTraps;
      this.calls = s.calls;
      this.where = s.where;
      this.funcs = s.funcs;
      this.exportedFuncs = s.exportedFuncs;
      this.completions = s.completions;
      this.aliases = s.aliases;
      this.opts = s.opts;
      this.posStack = s.posStack;
      this.localStack = s.localStack;
      this.dirStack = s.dirStack;
      this.umask = s.umask;
      this.lastCode = s.lastCode;
      this.euid = s.euid;
      this.homeOverride = s.homeOverride;
      this.scriptName = s.scriptName;
    }
    enter(frame, state) {
      const next = state || fresh(LOGIN, ["PATH", "SHELL", "LANG", "TERM", "EDITOR"], ALIASES);
      const kept = {};
      for (const k of Object.keys(next)) kept[k] = this[k];
      const here = frame.host ? {} : { host: this.frame.host, machine: this.frame.machine };
      this.stack.push(Object.assign(here, { prev: this.cwd, since: this.history.length }, frame, { kept }));
      this.begin(next);
    }
    /** Another machine: ssh, or a task of Ansible. */
    login(host, user) {
      const { home } = host.users[user] || { home: "/" };
      this.enter({ host: host.name, user, cwd: home, prev: home });
    }
    leave() {
      const f = this.stack.pop();
      if (f.kept) this.begin(f.kept);
      return f;
    }
    // bash without a script, su user, sudo -s: a shell in the same place, with the exported variables
    enterChild(frame) {
      const vars = Object.fromEntries([...this.exported].filter((k) => k in this.vars).map((k) => [k, this.vars[k]]));
      const aliases = this.inside || frame.shell === "sh" ? {} : ALIASES;
      this.enter(Object.assign({ inside: this.inside }, frame), fresh(vars, this.exported, aliases));
    }
    /* A container or a pod: env is what its programs get. o: {user, cwd, env, tty, shell, onExit, main (the shell is its
     * process 1: docker run -it)} */
    enterInside(inside, o = {}) {
      const user = inside.account(o.user || inside.inside.user || "root") || "root";
      const env = Object.assign(
        { PATH: "", HOSTNAME: inside.name },
        o.tty ? { TERM: "xterm" } : {},
        inside.inside.env,
        o.env,
      );
      if (env.HOME === undefined) env.HOME = this.homeIn(inside, user);
      const frame = { inside, user, cwd: o.cwd || inside.inside.workdir || "/", prev: undefined, shell: o.shell };
      this.enter(
        Object.assign(frame, { tty: o.tty, main: o.main, onExit: o.onExit }),
        fresh(env, Object.keys(env), {}),
      );
    }
    homeIn(h, user) {
      const u = h.users[user];
      return u ? u.home : "/";
    }
    /* One command in a container: runs `fn` there and comes back, unless the command waits for more input
     * (docker exec -it db psql): then the shell stays until that program ends. */
    within(inside, o, fn) {
      const before = this.repl;
      this.enterInside(inside, o);
      const depth = this.stack.length;
      let code;
      try {
        code = fn();
      } finally {
        if (this.stack.length > depth || (this.repl && this.repl !== before)) this.stack[depth - 1].through = true;
        else {
          const { onExit } = this.leave();
          if (onExit && code !== undefined) onExit(code);
        }
      }
      return code;
    }
    /* docker exec, kubectl exec: a program in a container that runs. Without `input` it gets none, and without `tty` it
     * does not write to a terminal; an interactive shell stays open. o: {user, cwd, env, tty, input, onExit, say (what
     * to tell somebody who gave -i without -t)} */
    execIn(inside, argv, io, o) {
      const place = { user: o.user, cwd: o.cwd, env: o.env, tty: !!o.tty, onExit: o.onExit };
      if (o.tty && o.input && io.stdin.tty && IG.inside.reads(argv)) {
        if (!IG.inside.isShell(argv)) return this.within(inside, place, () => this.invoke(argv, io)) || 0;
        this.enterInside(inside, Object.assign(place, { shell: /bash$/.test(argv[0]) ? "bash" : "sh" }));
        return 0;
      }
      const pipe = (to) => (to && to.term && !o.tty ? { say: to.term } : to);
      const inner = {
        stdin: o.input && !io.stdin.tty ? io.stdin : B.mkIn(""),
        fd: { 1: pipe(io.fd[1]), 2: pipe(io.fd[2]) },
      };
      if (IG.inside.isShell(argv) && !inner.stdin.data) {
        if (o.input && !o.tty && o.say) o.say();
        return 0;
      }
      return this.within(inside, place, () => this.invoke(argv, inner));
    }
    /** What a program does later, when it is asked (a server): it runs where it was started. */
    back(frame, fn) {
      if (this.stack.includes(frame)) return fn();
      this.stack.push(frame);
      try {
        return fn();
      } finally {
        this.stack.pop();
      }
    }
    /** Which program reads the commands: bash, dash (Debian's sh) or ash (busybox). */
    get shellKind() {
      const { inside, shell } = this.frame;
      if (inside && inside.system.applets && shell !== "bash") return "ash";
      return shell === "sh" && this.host.os !== "rhel" ? "dash" : "bash";
    }
    // a message of bash in the words of the shell that runs. In a script it says which line went wrong.
    inWords(text) {
      const kind = this.shellKind;
      const { where } = this;
      const line = where && this.interp.now();
      if (kind === "bash") return where ? text.replace(/^bash: /gm, () => `${where}: line ${line}: `) : text;
      return text
        .replace(
          /^bash: cd: (.*): ((?:No such|Not a|Permission).*)$/gm,
          `bash: cd: can't cd to $1${kind === "ash" ? ": $2" : ""}`,
        )
        .replace(/^bash: (.*): command not found$/gm, "bash: $1: not found")
        .replace(/^bash: /gm, () =>
          kind === "dash"
            ? `${where || "sh"}: ${line || 1}: `
            : where && where !== "sh"
              ? `${where}: line ${line}: `
              : "sh: ",
        );
    }
    prompt() {
      if (this.repl) return this.repl.prompt();
      const f = this.frame,
        h = this.host;
      const home = this.home(f.user);
      const p =
        f.cwd === home ? "~" : f.cwd.startsWith(home + "/") && home !== "/" ? "~" + f.cwd.slice(home.length) : f.cwd;
      const mark = f.user === "root" ? "#" : "$";
      const kind = this.shellKind;
      if (kind === "ash") return `${home === "/" ? f.cwd : p} ${mark}`;
      if (kind === "dash") return mark;
      if (h.os === "rhel") {
        // without the ~/.bashrc of an account bash shows its name and version
        const plain = f.shell === "sh" || (f.inside && (h.users[f.user] || {}).nameless);
        if (plain) return `${f.shell === "sh" ? "sh" : "bash"}-5.1${mark}`;
        return `[${f.user}@${h.name} ${p === "~" ? "~" : VFS.base(f.cwd)}]${mark}`;
      }
      const nameless = f.inside && (h.users[f.user] || {}).nameless;
      return `${nameless ? "I have no name!" : f.user}@${h.name}:${home === "/" ? f.cwd : p}${mark}`;
    }
    resolve(p) {
      return VFS.norm(p, this.cwd, this.home());
    }
    vfs() {
      return this.host.vfs;
    }
    canRead(p) {
      return this.host.canRead(this.user, p);
    }
    canWrite(p) {
      return this.host.canWriteFile(this.user, p);
    }
    canDelete(p) {
      return this.host.canDelete(this.user, p);
    }
    /** Why a path cannot be written: a container may have it read-only. */
    refusal(p) {
      return this.host.refusal ? this.host.refusal(p) : "Permission denied";
    }
    writable(p) {
      return this.canWrite(p);
    } // legacy name

    /* ---------------- variables */
    special(name) {
      const f = this.frame;
      if (name in this.attrs && this.attrs[name].includes("n")) {
        const to = this.real(name);
        const m = /^(\w+)\[(.*)\]$/s.exec(to);
        if (to !== name) return m ? this.interp.element(m[1], m[2]) : this.special(to);
      }
      switch (name) {
        case "?":
          return String(this.lastCode);
        case "$":
          return String(4242 + this.stack.length);
        case "_":
          return this.lastWord;
        case "#":
          return String(this.positional().length);
        case "0":
          return /** @type {any} */ (this).scriptName || f.shell || (f.inside ? "bash" : "-bash");
        case "-":
          return this.flags();
        case "RANDOM":
          return String(Math.floor(IG.util.random() * 32768));
        case "SECONDS":
          return String(Math.floor((this.world.now() - this.started) / 1000));
        case "PWD":
          return this.cwd;
        case "OLDPWD":
          return f.prev;
        case "HOME":
          return this.vars.HOME !== undefined && (this.homeOverride || (f.inside && !f.via))
            ? this.vars.HOME
            : this.home(f.user);
        case "USER":
        case "LOGNAME":
          return f.inside && !f.via ? this.vars[name] : f.user; // nobody logs in to a container
        case "HOSTNAME":
          return this.host.name;
        case "UID":
          return String((this.host.users[f.user] || { uid: 0 }).uid);
        case "EUID":
          return String((this.host.users[this.user] || { uid: 0 }).uid);
        case "BASH_VERSION":
          return "5.1.16(1)-release";
        case "SHLVL":
          return String(this.stack.length);
        case "PPID":
          return "4211";
        case "BASHPID":
          return String(4242 + this.stack.length + this.depth);
        case "BASH_SUBSHELL":
          return String(this.depth);
        case "LINENO":
          return String(this.interp.now());
        case "BASH_COMMAND":
          return this.interp.shownCommand();
        case "EPOCHSECONDS":
          return String(Math.floor(this.world.now() / 1000));
        case "EPOCHREALTIME":
          return (this.world.now() / 1000).toFixed(6);
        case "FUNCNAME":
        case "BASH_SOURCE":
        case "BASH_LINENO":
        case "PIPESTATUS":
        case "DIRSTACK":
        case "GROUPS":
        case "BASH_VERSINFO":
          return this.arrayGet(name)[0];
        case "COLUMNS":
          if (this.interactive && !(name in this.vars)) return String(this.columns);
      }
      if (/^\d+$/.test(name)) return this.positional()[Number(name) - 1];
      if (name in this.arrays) {
        const arr = this.arrays[name];
        return arr instanceof Map ? arr.get("0") : arr[0];
      }
      return this.vars[name];
    }
    /** $-: the options of set as letters. */
    flags() {
      const on = (o) => !!this.opts[o];
      const i = this.interactive;
      const letters = [
        ["a", on("allexport")],
        ["b", on("notify")],
        ["e", on("errexit")],
        ["f", on("noglob")],
        ["h", true],
        ["i", i],
        ["m", i || on("monitor")],
        ["n", on("noexec")],
        ["u", on("nounset")],
        ["v", on("verbose")],
        ["x", on("xtrace")],
        ["B", true],
        ["C", on("noclobber")],
        ["E", on("errtrace")],
        ["H", i],
        ["T", on("functrace")],
        ["s", i],
      ];
      return letters.map(([c, yes]) => (yes ? c : "")).join("");
    }
    getVar(n) {
      return this.special(n);
    }
    /** The variable that a reference (declare -n) stands for. */
    real(n) {
      for (let k = 0; k < 10 && n in this.attrs && this.attrs[n].includes("n") && this.vars[n]; k++) n = this.vars[n];
      return n;
    }
    setVar(name, v) {
      const n = this.real(name);
      if (n.includes("[")) {
        this.interp.assign({ ...B.assignment(`${n}=`), value: String(v) });
        return;
      }
      if (this.readonly.has(n)) throw new B.Fault(`${n}: readonly variable`);
      if (n === "HOME") this.homeOverride = true;
      if (n === "OPTIND") this.optAt = null;
      if (n === "SECONDS") this.started = this.world.now() - (Number(v) || 0) * 1000;
      const arr = this.arrays[n];
      if (arr) {
        // a=x for an array is a[0]=x
        const next = arr instanceof Map ? new Map(arr) : arr.slice();
        if (next instanceof Map) next.set("0", String(v));
        else next[0] = String(v);
        this.arrays[n] = next;
        return;
      }
      if (this.attrs[n] === "") delete this.attrs[n];
      this.vars[n] = String(v);
      if (this.opts.allexport) this.exported.add(n);
    }
    /** The array with this name (never changed in place: a copy is set with arraySet). A plain value is its number 0. */
    arrayGet(name) {
      const n = this.real(name);
      switch (n) {
        case "PIPESTATUS":
          return this.pipeCodes;
        case "FUNCNAME":
          return this.calls.some((c) => c.name !== "source")
            ? [...this.calls.map((c) => c.name).reverse(), "main"]
            : [];
        case "BASH_SOURCE":
          return this.where
            ? [...this.calls.map((c) => c.file || c.from).reverse(), this.scriptName || this.where]
            : [];
        case "BASH_LINENO":
          return [...this.calls.map((c) => String(c.line)).reverse(), "0"];
        case "DIRSTACK":
          return [this.cwd, ...this.dirStack];
        case "GROUPS":
          return this.host.groupsOf ? this.host.groupsOf(this.user).map((g) => String(g.gid ?? g)) : ["1000"];
        case "BASH_VERSINFO":
          return ["5", "1", "16", "1", "release", "x86_64-pc-linux-gnu"];
      }
      if (this.arrays[n]) return this.arrays[n];
      const one = this.special(n);
      return one !== undefined ? [one] : [];
    }
    arraySet(name, vals) {
      const n = this.real(name);
      if (this.readonly.has(n)) throw new B.Fault(`${n}: readonly variable`);
      this.arrays[n] = vals instanceof Map ? vals : vals.slice();
      delete this.vars[n];
    }
    /* A variable with all that belongs to it: kept before a command or a function gives the name another value. */
    keep(n) {
      return { v: this.vars[n], a: this.arrays[n], t: this.attrs[n], x: this.exported.has(n), r: this.readonly.has(n) };
    }
    restore(n, { v, a, t, x, r }) {
      this.forget(n);
      if (v !== undefined) this.vars[n] = v;
      if (a) this.arrays[n] = a;
      if (t !== undefined) this.attrs[n] = t;
      if (x) this.exported.add(n);
      if (r) this.readonly.add(n);
    }
    forget(n) {
      delete this.vars[n];
      delete this.arrays[n];
      delete this.attrs[n];
      this.exported.delete(n);
      this.readonly.delete(n);
    }
    /** The attributes of a variable as declare -p lists them. */
    attrsOf(n) {
      const own = this.attrs[n] || "";
      const arr = this.arrays[n];
      const has = {
        a: arr ? !(arr instanceof Map) : own.includes("a"),
        A: arr ? arr instanceof Map : own.includes("A"),
        r: this.readonly.has(n),
        x: this.exported.has(n),
      };
      return [..."aAinrxlu"].filter((c) => (c in has ? has[c] : own.includes(c))).join("");
    }
    /** declare -a a=([0]="x"): the line of `declare -p`; "" for a name that nobody has declared. */
    declared(n) {
      const flags = this.attrsOf(n);
      const arr = this.arrays[n];
      const v = this.attrs[n] && this.attrs[n].includes("n") ? this.vars[n] : this.special(n);
      if (!arr && v === undefined && !(n in this.attrs) && !flags) return "";
      const value = arr ? (B.valuesOf(arr).length || !(n in this.attrs) ? "=" + B.listed(arr) : "=()") : v === undefined ? "" : "=" + B.inQuotes(v); // prettier-ignore
      return `declare -${flags || "-"} ${n}${value}`;
    }
    /** a='x y': the line of `set`. */
    setLine(n) {
      const arr = this.arrays[n];
      if (arr) return `${n}=${B.listed(arr)}\n`;
      const v = this.vars[n];
      return v === undefined ? "" : `${n}=${v === "" ? "" : B.shellWord(v)}\n`;
    }
    /** What `trap -p` shows: in $( ) the traps of the shell around it, until one is set here. */
    shownTraps() {
      return this.heldTraps || this.traps;
    }
    ownTraps() {
      this.heldTraps = null;
    }
    /** ~1, ~-0: a directory of the stack of pushd. */
    stackAt(word) {
      const all = [this.cwd, ...this.dirStack];
      const n = Number(word.replace(/^[-+]/, ""));
      return all[word[0] === "-" ? all.length - 1 - n : n];
    }
    /** A line as this shell reads it. */
    parse(text) {
      return B.parse(text, { extglob: !!this.opts.extglob });
    }
    /** ${x@P}: a text with \\u, \\h, \\w as in PS1. */
    promptText(text) {
      const f = this.frame;
      const home = this.home(f.user);
      const dir =
        f.cwd === home ? "~" : f.cwd.startsWith(home + "/") && home !== "/" ? "~" + f.cwd.slice(home.length) : f.cwd;
      const said = {
        "u": f.user,
        "h": this.host.name.split(".")[0],
        "H": this.host.name,
        "w": dir,
        "W": dir === "~" ? "~" : VFS.base(f.cwd),
        "$": this.root ? "#" : "$",
        "s": this.scriptName || "bash",
        "n": "\n",
        "r": "\r",
        "e": "\x1b",
        "a": "\x07",
        "t": IG.strftime("%H:%M:%S", this.world.now()),
        "A": IG.strftime("%H:%M", this.world.now()),
        "d": IG.strftime("%a %b %d", this.world.now()),
        "v": "5.1",
        "V": "5.1.16",
        "j": String(this.jobs.length),
        "[": "",
        "]": "",
        "\\": "\\",
      };
      return this.interp.expandText(text.replace(/\\([a-zA-Z$[\]\\])/g, (m, c) => said[c] ?? m));
    }
    positional() {
      return this.posStack[this.posStack.length - 1];
    }
    envObj() {
      const e = {};
      for (const k of this.exported) {
        const v = this.arrays[k] ? undefined : this.special(k); // an array is not handed on
        if (v !== undefined) e[k] = v;
      }
      if (this.inside) {
        // docker exec web env: what the container was given; a shell adds its own
        if (this.frame.shell) Object.assign(e, { PWD: this.cwd, SHLVL: "1" });
        return e;
      }
      for (const k of ["HOME", "USER", "LOGNAME", "PWD", "HOSTNAME", "SHLVL", "OLDPWD"]) {
        const v = this.special(k);
        if (v !== undefined) e[k] = v;
      }
      e.SSH_CONNECTION = "198.51.100.20 51522 " + this.host.ip + " 22";
      return e;
    }

    /* ---------------- time */
    time() {
      if (!this.job) return this.world.now();
      return this.job.started + (Number.isFinite(this.job.ms) ? this.job.ms : 0);
    }
    /* Time passes: for everybody in the foreground, only for the job in the background. Infinity stands for a
     * command that never ends by itself: a job goes on with it, `timeout` stops it, else nothing happens here. */
    pass(ms) {
      const left = this.deadline - this.time();
      const step = Math.min(ms, left);
      if (this.job) {
        if (step === Infinity) throw new B.Flow("endless");
        this.job.ms += step;
      } else if (step !== Infinity) {
        IG.clock.offset += Math.min(step, 3600e3); // the missions' world is not made for more than an hour at once
        this.world.reconcile();
        if (!this.interactive) this.tellJobs();
      }
      if (ms > left) throw new B.Flow("timeout");
    }
    // what `time` says about a command that took `ms`
    timing(ms, posix) {
      const cpu = () => IG.util.random() * 0.008;
      const all = [ms / 1000 + 0.002 + IG.util.random() * 0.01, cpu(), cpu()];
      const say = (s) => (posix ? s.toFixed(2) : `${Math.floor(s / 60)}m${(s % 60).toFixed(3)}s`);
      const rows = ["real", "user", "sys"].map((name, i) => name + (posix ? " " : "\t") + say(all[i]));
      return (posix ? "" : "\n") + rows.join("\n") + "\n";
    }

    /* ---------------- output */
    say(text, stream) {
      if (this.job && this.job.log) this.job.log.push({ at: this.time(), text, err: stream === "err" });
      else if (this.job && this.job.ms > 0) this.job.later.push({ at: this.job.started + this.job.ms, text, stream });
      else this.chunks.push({ text, stream });
    }
    sinkWrite(sink, text) {
      if (!text) return;
      if (!sink || sink.term || sink.say) {
        this.say(text, sink && (sink.term || sink.say) === "err" ? "err" : "out");
        return;
      }
      if (sink.null) return;
      if (sink.late && sink.late.ms > 0) {
        const { late: job, buf } = sink;
        job.later.push({ at: job.started + job.ms, text, stream: "out", sink: { buf } });
        return;
      }
      if (sink.buf) {
        sink.buf.text += text;
        if (sink.buf.text.length > 2e6) throw new B.Flow("abort", 0, 1);
        return;
      }
      if (sink.file) {
        const fs = sink.fs;
        const n = fs.node(sink.file);
        if (n && !n.dev) {
          n.content += text;
          n.size = undefined;
          n.mtime = this.world.now();
        }
      }
    }
    writeTo(io, fd, text) {
      this.sinkWrite((io && io.fd && io.fd[fd]) || { term: fd === 2 ? "err" : "out" }, text);
    }
    writeErr(text) {
      this.say(text, "err");
    }
    /** The umask. */
    mask() {
      return this.umask ?? (this.user === "root" ? 0o022 : 0o002);
    }
    openFile(target, append, overwrite = true) {
      if (target === "/dev/null") return { null: true };
      if (target === "/dev/stdout" || target === "/dev/tty") return { term: "out" };
      if (target === "/dev/stderr") return { term: "err" };
      const p = this.resolve(target);
      const fs = this.vfs();
      const why = (text) => {
        const kind = this.shellKind;
        if (kind === "bash") return { error: `bash: ${target}: ${text}\n` };
        const lost = kind === "ash" ? "nonexistent directory" : "Directory nonexistent";
        const cannot = kind === "ash" ? "can't" : "cannot";
        return { error: `bash: ${cannot} create ${target}: ${text.replace(/^No such file.*/, lost)}\n` };
      };
      if (fs.isDir(p)) return why("Is a directory");
      const real = fs.real(p) || p;
      if (real === "/dev/stdout" || /^\/proc\/self\/fd\/1$/.test(real)) return { term: "out" };
      if (real === "/dev/stderr" || /^\/proc\/self\/fd\/2$/.test(real)) return { term: "err" };
      if (!fs.isDir(VFS.parent(real))) return why("No such file or directory");
      if (!overwrite && !append && (fs.node(real) || {}).type === "f") return why("cannot overwrite existing file");
      const attrs = (fs.lnode(real) || {}).attrs || "";
      if (/i/.test(attrs) || (/a/.test(attrs) && !append)) return why("Operation not permitted"); // chattr +i / +a
      if (!this.canWrite(real)) return why(this.refusal(real));
      if (!fs.exists(real) || !append)
        fs.write(
          real,
          "",
          fs.exists(real)
            ? {}
            : { owner: this.user, group: this.host.primaryGroup(this.user), mode: 0o666 & ~this.mask() },
        );
      return { file: real, fs };
    }

    /* ---------------- top level */
    // Run a full command line. Returns {out, code, err, chunks, clear?, editor?, incomplete?}
    exec(line) {
      const raw = String(line);
      const key = KEYS[raw];
      // an interactive client (psql) reads the line instead of bash
      if (this.repl) {
        const { repl } = this;
        if (raw.trim() && !key && !repl.secret) this.pushHistory(raw);
        const prev = this.chunks;
        this.chunks = [];
        const r = key ? (repl[key] ? repl[key]() : { done: key === "eof" }) : repl.line(raw);
        if (r.out) this.chunks.push({ text: r.out, stream: "out" });
        if (r.err) this.chunks.push({ text: r.err, stream: "err" });
        const code = r.code || 0;
        if (r.done) {
          if (this.repl === repl) this.repl = null;
          this.endThrough(code);
        }
        this.lastCode = code;
        return this.finish(prev, code);
      }
      if (!raw.trim() || key === "stop") return { out: "", code: key ? 130 : 0, chunks: [] };
      const prev = this.chunks;
      this.chunks = [];
      this.pendingClear = false;
      this.pendingEditor = null;
      this.reportJobs();
      const ended = raw.endsWith("\n\x04"); // Ctrl+D in the middle of a command
      const h = this.histExpand(key ? "exit" : ended ? raw.slice(0, -2) : raw);
      if (h.error) {
        this.chunks.push({ text: h.error + "\n", stream: "err" });
        return this.finish(prev, 1);
      }
      if (h.changed) this.chunks.push({ text: h.line + "\n", stream: "out" });
      let src = h.line;
      let ast;
      try {
        ast = this.parse(src);
      } catch (e) {
        const [, end] = (ended && /<<-?\s*(['"]?)(\w+)\1/.exec(src) && /<<-?\s*['"]?(\w+)/.exec(src)) || [];
        try {
          if (end) ast = this.parse((src += `\n${end}`));
        } catch (again) {
          ast = null;
        }
        if (ast)
          this.chunks.push({
            text: `bash: warning: here-document at line 1 delimited by end-of-file (wanted \`${end}')\n`,
            stream: "err",
          });
        else if (e instanceof B.Incomplete && ended) {
          this.chunks.push({ text: "bash: syntax error: unexpected end of file\n", stream: "err" });
          return this.finish(prev, 2);
        } else if (e instanceof B.Incomplete) {
          this.chunks = prev;
          return { incomplete: true, out: "", code: 0, chunks: [] };
        } else {
          this.pushHistory(src);
          const text = [e.before, e.message].filter(Boolean).map((x) => `bash: ${x}\n`).join(""); // prettier-ignore
          this.chunks.push({ text: this.inWords(text), stream: "err" });
          return this.finish(prev, 2);
        }
      }
      if (!key) this.pushHistory(src);
      return this.finish(prev, key ? this.play(ast, B.mkIn("", true)) : this.proceed(ast));
    }
    /** Does this command go on in the next line (an open quote, a here-document, `for … do`)? */
    unfinished(text) {
      try {
        this.parse(text);
      } catch (e) {
        return e instanceof B.Incomplete;
      }
      return false;
    }
    /* Runs a line up to the first program that waits for what is typed (echo "Your name?"; read name). That one gets the
     * terminal; what stands after it runs when it has ended. */
    proceed(ast) {
      const tty = () => B.mkIn("", true);
      const items = ast.type === "list" ? ast.items : [];
      const at = items.findIndex((x) => x.op !== "&" && waitsForInput({ type: "list", items: [x] }));
      if (at < 0) {
        const asks = !items.length && waitsForInput(ast);
        if (!asks) return this.play(ast, tty());
        this.repl = this.reader(ast, asks);
        return 0;
      }
      const depth = this.stack.length;
      if (at) this.play({ type: "list", items: items.slice(0, at) }, tty());
      if (this.stack.length < depth || this.repl) return this.lastCode; // exit; psql
      const node = { type: "list", items: [items[at]] };
      const rest = items.slice(at + 1);
      this.repl = this.reader(node, waitsForInput(node), rest.length ? { type: "list", items: rest } : null);
      return 0;
    }
    /* A program that reads what is typed (cat > memo.txt): it runs when that has ended. */
    reader(ast, /** @type {any} */ { name, prompt, one, echo }, rest = null) {
      let text = "";
      const shown = prompt ? this.interp.text(prompt) : ""; // read -p "Delete $file? " answer
      const run = () => {
        this.repl = null;
        // cat has shown every line when it was typed
        const code = echo ? 0 : this.play(ast, B.mkIn(text));
        return { code: rest ? this.proceed(rest) : code, done: true };
      };
      if (!one)
        this.chunks.push({
          text: IG.t("ℹ 入力を待っています。1 行ずつ打って Enter。終わりは Ctrl+D、やめるときは Ctrl+C です。\n"),
          stream: "err",
        });
      return {
        name,
        secret: true, // not a command: it does not go into the history
        hidden: one === "hidden",
        prompt: () => shown,
        line: (raw) => {
          text += raw + "\n";
          return one ? run() : { out: echo ? raw + "\n" : "" };
        },
        eof: run,
        stop: () => ({ done: true, code: 130 }),
      };
    }
    tellStopped() {
      const text = IG.t("ℹ 実行ステップ数か出力量の上限に達したため中断しました（無限ループの可能性）。\n");
      this.chunks.push({ text, stream: "err" });
    }
    /** Runs a parsed line. Returns its exit code. */
    play(ast, stdin) {
      let code;
      const old = this.jobs.slice();
      this.interp.steps = 0;
      try {
        code = this.interp.lines(ast, { stdin, fd: { 1: { term: "out" }, 2: { term: "err" } } });
      } catch (e) {
        if (e instanceof B.Flow) {
          if (e.kind === "exit") {
            code = this.interp.atExit({ stdin: B.mkIn(""), fd: { 1: { term: "out" }, 2: { term: "err" } } }, e.code);
            this.logoutFrame(code);
          } else if (e.kind === "abort") {
            if (!e.told) this.tellStopped();
            code = e.told ? e.code : 130;
          } else if (e.kind === "return") code = e.code;
          else code = 0;
        } else {
          this.chunks.push({ text: `bash: ${e.message}\n`, stream: "err" });
          if (typeof console !== "undefined" && !(e instanceof B.BashSyntax)) console.error(e);
          code = 1;
        }
      }
      this.lastCode = code;
      this.euid = null;
      this.reportJobs(old);
      return code;
    }
    finish(prev, code) {
      const chunks = this.chunks;
      this.chunks = prev;
      const text = chunks.map((c) => c.text).join("");
      const res = {
        out: text.replace(/\n$/, ""),
        code,
        err: chunks.length > 0 && chunks.every((c) => c.stream === "err"),
        chunks,
      };
      if (this.pendingClear) res.clear = true;
      if (this.pendingEditor) res.editor = this.pendingEditor;
      this.pendingClear = false;
      this.pendingEditor = null;
      return res;
    }
    pushHistory(line) {
      const l = line.trim();
      if (!l || l.startsWith(" ")) return;
      if (this.history[this.history.length - 1] !== l) this.history.push(l);
    }
    histExpand(line) {
      if (!line.includes("!")) return { line, changed: false };
      let changed = false,
        err = null,
        q = null;
      let out = "";
      const texts = hereTexts(line);
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (texts.length && i === texts[0][0]) {
          const [from, to] = texts.shift();
          out += line.slice(from, to);
          i = to - 1;
          continue;
        }
        if (c === "'" && q !== '"') q = q === "'" ? null : "'";
        else if (c === '"' && q !== "'") q = q === '"' ? null : '"';
        if (
          c !== "!" ||
          q === "'" ||
          i + 1 >= line.length ||
          /[\s=(]/.test(line[i + 1]) ||
          line[i - 1] === "\\" ||
          line[i - 1] === "[" ||
          line[i - 1] === "$" || // $!
          (line[i - 1] === "{" && line[i - 2] === "$") // ${!name}
        ) {
          out += c;
          continue;
        }
        const rest = line.slice(i + 1);
        let m, rep, len;
        const H = this.history;
        if (rest[0] === "!") {
          rep = H[H.length - 1];
          len = 1;
        } else if (rest[0] === "$") {
          const last = H[H.length - 1] || "";
          rep = last.trim().split(/\s+/).pop();
          len = 1;
        } else if ((m = rest.match(/^-?\d+/))) {
          const n = Number(m[0]);
          rep = n < 0 ? H[H.length + n] : H[n - 1];
          len = m[0].length;
        } else if ((m = rest.match(/^[A-Za-z_][\w./-]*/))) {
          rep = [...H].reverse().find((h) => h.startsWith(m[0]));
          len = m[0].length;
        } else {
          out += c;
          continue;
        }
        if (rep === undefined || rep === null) {
          err = `bash: !${rest.slice(0, len)}: event not found`;
          break;
        }
        out += rep;
        i += len;
        changed = true;
      }
      return err ? { error: err } : { line: out, changed };
    }
    // `exit` or Ctrl+D: back to the shell below
    logoutFrame(code = 0) {
      if (this.stack.length < 2) {
        this.chunks.push({ text: IG.t("ℹ 踏み台（bastion）からはログアウトできません。\n"), stream: "err" });
        return;
      }
      const quiet = this.shellKind !== "bash";
      const f = this.leave();
      const inner = f.shell || f.via === "bash" || f.via === "chroot";
      const bye = inner ? (quiet ? "" : "exit\n") : "logout\n";
      const text = f.host !== this.frame.host && !inner ? `logout\nConnection to ${f.host} closed.\n` : bye;
      if (text) this.chunks.push({ text, stream: "out" });
      if (f.onExit) f.onExit(code);
      this.endThrough(code);
    }
    // the frames that only held the program that has just ended: docker exec -it web sh, docker exec -it db psql
    endThrough(code) {
      while (this.frame.through) {
        const { onExit } = this.leave();
        if (onExit) onExit(code);
      }
    }
    // child=true models a new process (bash script / bash -c): only exported variables survive,
    // functions and aliases are not inherited. child=false is a ( ) / $( ) subshell.
    subshell(child = false) {
      const s = Object.create(Shell.prototype);
      Object.assign(s, this);
      s.stack = this.stack.map((f) => Object.assign({}, f));
      const given = (names, from) => Object.fromEntries([...names].filter((k) => k in from).map((k) => [k, from[k]]));
      s.vars = child ? table(PRESET, given(this.exported, this.vars)) : table(this.vars);
      s.exported = new Set(this.exported);
      s.readonly = new Set(child ? [] : this.readonly);
      s.arrays = table(child ? {} : this.arrays);
      s.attrs = table(child ? {} : this.attrs);
      s.funcs = table(child ? given(this.exportedFuncs, this.funcs) : this.funcs);
      s.exportedFuncs = new Set(this.exportedFuncs);
      s.aliases = table(child ? {} : this.aliases);
      s.opts = table(child ? {} : this.opts);
      // only signals that are ignored stay so; ERR and DEBUG with set -E and set -T
      const kept = Object.entries(this.traps).filter(
        ([k, v]) => v === "" || (!child && ((k === "ERR" && this.opts.errtrace) || (/^(DEBUG|RETURN)$/.test(k) && this.opts.functrace))), // prettier-ignore
      );
      s.traps = table(Object.fromEntries(kept));
      s.heldTraps = child ? null : table(this.shownTraps());
      s.calls = child ? [] : this.calls.slice();
      s.depth = child ? 0 : this.depth + 1;
      if (child)
        Object.assign(s, { lastCode: 0, pipeCodes: ["0"], traced: 1, lastWord: "", optAt: null, readonlyFuncs: null });
      s.posStack = [this.positional().slice()];
      s.localStack = child ? [] : this.localStack.map((o) => table(o));
      s.dirStack = child ? [] : this.dirStack.slice();
      s.jobs = [];
      s.interactive = false;
      s.parentShell = this;
      s.interp = new B.Interp(s);
      s.interp.steps = this.interp.steps;
      s.interp.inTrap = this.interp.inTrap;
      Object.defineProperty(s, "chunks", {
        get: () => this.chunks,
        set: (v) => {
          this.chunks = v;
        },
        configurable: true,
      });
      return s;
    }
    /* ---------------- jobs */
    addJob(cmd, proc) {
      const job = new Job(Math.max(0, ...this.myJobs().map((j) => j.n)) + 1, cmd, proc, this);
      this.jobs.push(job);
      this.vars["!"] = String(job.pid);
      return job;
    }
    // the jobs of this login (after ssh or sudo -i another shell reads the commands), without disowned ones
    myJobs() {
      return this.jobs.filter((j) => j.depth === this.stack.length && !j.disowned);
    }
    // + stands for the current job, - for the one before it
    jobMark(job) {
      const all = this.myJobs();
      return job === all[all.length - 1] ? "+" : job === all[all.length - 2] ? "-" : " ";
    }
    // %1, %%, %+, %-, %name, %?text, or a process id
    findJob(spec) {
      const all = this.myJobs();
      const word = spec.replace(/^%/, "");
      if (/^[%+]?$/.test(word)) return all[all.length - 1];
      if (word === "-") return all[all.length - 2] || all[all.length - 1];
      if (/^\d+$/.test(word)) return all.find((j) => (spec[0] === "%" ? j.n : j.pid) === Number(word));
      return all.find((j) => (word[0] === "?" ? j.cmd.includes(word.slice(1)) : j.cmd.startsWith(word)));
    }
    // before the next prompt: what jobs have printed since, and the ones (of `jobs`) that have ended
    reportJobs(jobs = this.jobs) {
      const now = this.time();
      const due = [];
      // the login they belong to is over: only nohup and disown keep a job
      for (const j of this.jobs.filter((x) => x.depth > this.stack.length))
        if (j.nohup) j.disowned = true;
        else if (!j.disowned) j.signal("HUP");
      for (const j of jobs) {
        if (!this.jobs.includes(j)) continue; // told already
        const end = j.ended || j.stopped ? now : j.started + j.ms;
        due.push(...j.later.filter((x) => x.at <= Math.min(now, end)));
        j.later = j.later.filter((x) => x.at > now && !j.ended);
        if (j.done && (j.disowned || j.depth > this.stack.length)) this.jobs = this.jobs.filter((x) => x !== j);
        else if (j.done && j.depth === this.stack.length)
          due.push({ at: end, text: this.interactive ? j.line(this.jobMark(j)) : "", stream: "out", job: j });
      }
      due.sort((a, b) => a.at - b.at);
      for (const x of due) {
        if (x.job) this.waited[x.job.pid] = x.job.result; // `wait` may still ask for it
        this.sayLater(x);
      }
      this.jobs = this.jobs.filter((j) => !due.some((x) => x.job === j));
    }
    sayLater({ text, stream, sink }) {
      if (sink) this.sinkWrite(sink, text);
      else if (text) this.say(text, stream);
    }
    /** What the jobs of a script have printed until now, or (Infinity) all that they still print when it is over. */
    tellJobs(until = this.time()) {
      const due = [];
      for (const j of this.jobs) {
        if (j.shell !== this) continue;
        due.push(...j.later.filter((x) => x.at <= until));
        j.later = j.later.filter((x) => x.at > until);
      }
      for (const x of due.sort((a, b) => a.at - b.at)) this.sayLater(x);
    }

    /* ---------------- one command for another program (xargs, find -exec, watch) */
    // {stdout, stderr, code}, and `out` with both
    runArgv(argv, stdin = "") {
      const prevChunks = this.chunks;
      this.chunks = [];
      const b1 = { text: "" },
        b2 = { text: "" };
      let code, extra;
      try {
        code = this.invoke(argv, { stdin: B.mkIn(stdin), fd: { 1: { buf: b1 }, 2: { buf: b2 } } });
      } catch (e) {
        if (e instanceof B.Flow && B.STOPS.has(e.kind)) throw e;
        if (e instanceof B.Flow) code = e.code;
        else {
          b2.text += `${argv[0]}: ${e.message}\n`;
          code = 1;
        }
      } finally {
        extra = this.chunks.map((c) => c.text).join("");
        this.chunks = prevChunks;
      }
      const out = (b1.text + b2.text + extra).replace(/\n$/, "");
      return { out, stdout: b1.text, stderr: b2.text + extra, code, err: !b1.text && !!(b2.text || extra) };
    }
    /** A command line for `sh -c`: awk's system(), watch. */
    runLine(src, stdin = "") {
      return this.runArgv(["sh", "-c", src], stdin);
    }

    /* ---------------- dispatch */
    invoke(argv, io) {
      const [name, ...args] = argv;
      if (name === undefined) return 0;
      this.lastWord = argv[argv.length - 1];
      if (this.funcs[name] && !name.includes("/")) return this.callFunc(name, args, io);
      if (BUILTINS[name]) return BUILTINS[name](args, io, this);
      const served = this.inside ? IG.servers.run(this, argv, io) : null;
      if (served !== null) return served;
      // explicit path → script or /usr/bin/<cmd>
      if (name.includes("/")) return this.execPath(name, args, io);
      // PATH lookup for user scripts (e.g. ~/bin, /usr/local/bin)
      const found = this.which(name);
      if (found && !found.registered) return this.execPath(found.path, args, io, name);
      const fn = C[name];
      if (!fn || !this.host.hasCommand(name)) {
        const code = this.notFound(name, io);
        this.outside(name, io);
        return code;
      }
      return this.runCommand(name, fn, args, io, found && found.path);
    }
    /** What a command gets: its words, files, input and output, and the machine it runs on. */
    contextOf(name, args, io, path = null) {
      const self = this;
      const stdin = io.stdin;
      return {
        world: this.world,
        shell: this,
        host: this.host,
        vfs: this.vfs(),
        cwd: this.cwd,
        io,
        name,
        exe: path,
        argv: args,
        get stdin() {
          return B.readAll(stdin);
        },
        hasStdin: !!(stdin && !stdin.tty && stdin.data.length > stdin.pos),
        env: this.envObj(),
        resolve: (p) => this.resolve(p),
        inside: this.inside, // the container or pod that the command runs in
        pod: this.inside && this.inside.inside.pod,
        root: this.root,
        user: this.user,
        from: this.from(),
        euid: this.user,
        editor: (req) => {
          self.pendingEditor = req;
        },
        clear: () => {
          self.pendingClear = true;
        },
        out: (t) => this.writeTo(io, 1, t),
        err: (t) => this.writeTo(io, 2, t),
      };
    }
    // path: of the file that runs, where it is known (a Python of its own has other packages)
    runCommand(name, fn, args, io, path) {
      const ctx = this.contextOf(name, args, io, path);
      let r;
      const selfHelp = [
        "kubectl",
        "k",
        "oc",
        "docker",
        "docker-compose",
        "aws",
        "harbor",
        "bash",
        "sh",
        "helm",
        "kustomize",
        "terraform",
        "ansible",
        "ansible-playbook",
        "ansible-inventory",
        "ansible-doc",
        "promtool",
        "psql",
      ];
      if (args.includes("--help") && !selfHelp.includes(name) && IG.manpages) {
        const help = IG.manpages.help(name);
        this.writeTo(
          io,
          1,
          (help ||
            IG.t(`Usage: {0} [OPTION]... [ARG]...\nℹ このシミュレータには {1} の詳しいヘルプを収録していません。`, {
              0: name,
              1: name,
            })) + "\n",
        );
        return 0;
      }
      const version = args.includes("--version") && versionOf(name);
      if (version) {
        this.writeTo(io, name === "ssh" ? 2 : 1, version + "\n");
        return 0;
      }
      const busy = !!this.inside && !!this.inside.system.applets && !this.host.pkgs.has("coreutils");
      try {
        r = (!busy && IG.badOption(name, args)) || fn(args, ctx);
      } catch (e) {
        if (e instanceof B.Flow) throw e;
        if (typeof console !== "undefined") console.error(e);
        r = { stdout: "", stderr: `${name}: internal simulator error: ${e.message}\n`, code: 1 };
      }
      const n = norm(r);
      // files with chattr +i / +a fail with EPERM ("Operation not permitted"), not EACCES
      if (n.stderr && n.stderr.includes("Permission denied"))
        n.stderr = n.stderr.replace(/'?([^\s':]+)'?: Permission denied/g, (m, p) =>
          /[ia]/.test((this.vfs().lnode(this.resolve(p)) || {}).attrs || "")
            ? m.replace("Permission denied", "Operation not permitted")
            : m.replace("Permission denied", this.refusal(this.resolve(p))),
        );
      if (n.stderr && busy) n.stderr = IG.inside.busyWords(name, n.stderr);
      if (n.stdout) this.writeTo(io, 1, n.stdout);
      if (n.stderr) this.writeTo(io, 2, n.stderr);
      if (n.editor) this.pendingEditor = n.editor;
      if (n.clear) this.pendingClear = true;
      if (n.endless || (n.code === 0 && ENDLESS[name] && ENDLESS[name](args))) this.pass(Infinity);
      return n.code;
    }
    from() {
      return this.inside ? this.inside.from : { kind: "host", host: this.host.name };
    }
    notFound(name, io) {
      const h = this.host;
      const handler = this.funcs.command_not_found_handle;
      if (handler) return this.callFunc("command_not_found_handle", [name], io);
      if (this.inside) {
        const hint = h.missing(name);
        this.writeTo(io, 2, this.inWords(`bash: ${B.shown(name)}: command not found\n`) + (hint ? `ℹ ${hint}\n` : ""));
        return 127;
      }
      const pkg = IG.linux.packageOf(name, h.os);
      // the help of Ubuntu ("can be installed with") is only for somebody who types
      if (h.os === "rhel" || this.where) {
        this.writeTo(io, 2, this.inWords(`bash: ${B.shown(name)}: command not found\n`));
        return 127;
      }
      if (pkg) {
        const snap = {
          kubectl: "sudo snap install kubectl  # version 1.37.4, or\n",
          tree: "sudo snap install tree  # version 2.1.3+pkg-5852, or\n",
        }[name];
        this.writeTo(
          io,
          2,
          `Command '${name}' not found, but can be installed with:\n${snap || ""}sudo apt install ${pkg}\n`,
        );
        return 127;
      }
      const all = Object.keys(Object.assign({}, BUILTINS, C)).filter((c) => h.hasCommand(c));
      const near = all.filter((c) => c.length > 1 && IG.util.distance(c, name) === 1).slice(0, 3);
      if (near.length)
        this.writeTo(
          io,
          2,
          `Command '${name}' not found, did you mean:\n${near.map((c) => `  command '${c}' from deb ${IG.linux.packageOf(c, h.os) || "coreutils"}`).join("\n")}\nTry: sudo apt install <deb name>\n`,
        );
      else this.writeTo(io, 2, `${name}: command not found\n`);
      return 127;
    }
    // pip install without sudo puts its programs into a folder of the user
    outside(name, io) {
      const p = `${this.home()}/.local/bin/${name}`;
      if (this.vfs().isFile(p))
        this.writeTo(
          io,
          2,
          IG.t(
            'ℹ {0} は ~/.local/bin に入っていますが、PATH にありません。export PATH="$HOME/.local/bin:$PATH" を実行するか、python3 -m {0} で動かします。\n',
            { 0: name },
          ),
        );
    }
    which(name) {
      const fs = this.vfs();
      for (const dir of (this.special("PATH") || "").split(":")) {
        if (!dir) continue;
        const p = dir.replace(/\/$/, "") + "/" + name;
        const n = fs.node(p);
        if (n && n.type === "f" && n.mode & 0o111)
          return { path: p, registered: !!C[name] && n.content === "\x7fELF" && this.host.hasCommand(name) };
      }
      return null;
    }
    execPath(path, args, io, asName) {
      const fs = this.vfs();
      const p = this.resolve(path);
      const n = fs.node(p);
      const shown = asName || path;
      if (!n) {
        this.writeTo(io, 2, this.inWords(`bash: ${shown}: No such file or directory\n`));
        return 127;
      }
      if (n.type === "d") {
        this.writeTo(io, 2, this.inWords(`bash: ${shown}: Is a directory\n`));
        return 126;
      }
      if (!this.host.allowed(this.user, n, "x")) {
        this.writeTo(io, 2, this.inWords(`bash: ${shown}: Permission denied\n`));
        return 126;
      }
      const base = VFS.base(p);
      if (n.content === "\x7fELF") {
        const fn = C[base] || (BUILTINS[base] && ((a, ctx) => ({ code: BUILTINS[base](a, ctx.io, this) })));
        if (fn) return C[base] ? this.runCommand(base, fn, args, io, p) : BUILTINS[base](args, io, this);
        // installed, but the lab has nothing that does its work
        this.writeTo(
          io,
          2,
          IG.t("ℹ {0} はこのシミュレータでは動きません（インストールの手順だけ練習できます）。\n", { 0: base }),
        );
        return 126;
      }
      const why = IG.startError(this.host, n);
      if (why && why.text !== NOEXEC) {
        if (this.shellKind !== "bash") {
          this.writeTo(io, 2, this.inWords(`bash: ${shown}: command not found\n`));
          return 127;
        }
        const seen = why.interp && why.interp.replace(/\r$/, "^M");
        this.writeTo(
          io,
          2,
          this.inWords(
            seen
              ? `bash: ${shown}: ${seen}: bad interpreter: No such file or directory\n`
              : `bash: ${shown}: cannot execute: required file not found\n`,
          ),
        );
        return seen ? 126 : 127;
      }
      if (/^\x7fELF\ngo:/.test(n.content))
        return this.runCommand(base, (a, ctx) => IG.runGo(p, [shown, ...args], ctx), args, io, p);
      if (!this.host.allowed(this.user, n, "r")) {
        this.writeTo(io, 2, `/bin/bash: ${shown}: Permission denied\n`);
        return 126;
      }
      return this.runScript(n.content, [shown, ...args], io, { path: p });
    }
    runScript(text, argv, io, opt = {}) {
      const first = text.split("\n")[0] || "";
      const wanted = /^#!\s*(\S*\/env)\s+(?:-S\s+)?([^ \t]+)/.exec(opt.path ? first : "");
      if (wanted && !this.which(wanted[2])) {
        const small = this.shellKind === "ash";
        const name = wanted[2].replace(/\r$/, small ? "\r" : "\\r");
        this.writeTo(
          io,
          2,
          small
            ? `env: can't execute '${name}': No such file or directory\n`
            : `${wanted[1]}: ‘${name}’: No such file or directory\n`,
        );
        return 127;
      }
      if (/^#!/.test(first) && !/\b(ba)?sh\b/.test(first)) {
        const interp = first
          .replace(/^#!\s*/, "")
          .replace(/^\/usr\/bin\/env\s+(-S\s+)?/, "")
          .split(/\s+/)[0];
        const name = VFS.base(interp);
        if (/^python[\d.]*$/.test(name) && opt.path) {
          if (!interp.includes("/") && !this.which(name)) {
            this.writeTo(io, 2, `/usr/bin/env: ‘${name}’: No such file or directory\n`);
            return 127;
          }
          return this.runCommand("python3", (a, ctx) => IG.runPython(opt.path, argv, ctx), argv.slice(1), io);
        }
        if (name === "node" && opt.path) {
          if (!interp.includes("/") && !this.which(name)) {
            this.writeTo(io, 2, `/usr/bin/env: ‘${name}’: No such file or directory\n`);
            return 127;
          }
          return this.runCommand("node", (a, ctx) => IG.runNode(opt.path, argv, ctx), argv.slice(1), io);
        }
        this.writeTo(
          io,
          2,
          IG.t(`ℹ {0} スクリプトの実行はこのシミュレータでは未対応です（bash / sh スクリプトのみ実行できます）。\n`, {
            0: VFS.base(interp),
          }),
        );
        return 126;
      }
      const { ast, fault } = B.parseScript(text, argv[0], { extglob: opt.source && this.opts.extglob });
      if (opt.noexec) {
        if (fault) this.writeTo(io, 2, fault);
        return fault ? 2 : 0;
      }
      const sub = opt.source ? this : this.subshell(true);
      const it = sub.interp;
      const kept = { scriptName: sub.scriptName, where: sub.where };
      const { line, base, read } = it;
      sub.where = argv[0];
      it.base = 0;
      it.read = { lines: text.replace(/\n$/, "").split("\n"), shown: 0 };
      const args = argv.slice(1);
      const own = !opt.source || args.length > 0; // `. lib.sh` alone keeps $1
      if (own) sub.posStack.push(args);
      if (opt.source) sub.calls.push({ name: "source", line, from: kept.where || "bash", file: argv[0] });
      else {
        sub.scriptName = argv[0];
        sub.interactive = false;
        Object.assign(sub.opts, opt.set);
      }
      /** What was wrong in the text is said when the commands before it have run. */
      const last = () => {
        if (!fault) return null;
        this.writeTo(io, 2, sub.inFile(fault));
        return 2;
      };
      try {
        if (!opt.source) return it.whole(ast, io, last);
        const code = it.lines(ast, io);
        return last() ?? code;
      } catch (e) {
        if (!(e instanceof B.Flow) || !(e.kind === "return" || (e.kind === "exit" && !opt.source))) throw e;
        return e.code;
      } finally {
        if (opt.source) sub.calls.pop();
        if (own) sub.posStack.pop();
        Object.assign(sub, kept);
        Object.assign(it, { line, base, read });
        if (!opt.source) this.lastCode = sub.lastCode;
      }
    }
    /** Another shell says that a script is wrong: `sh: 2: Syntax error: "(" unexpected` */
    inFile(text) {
      const kind = this.shellKind;
      return kind === "dash" ? text.replace(/^(.*?): line (\d+): syntax error near unexpected token `(.*)'\n.*\n/gm, "$1: $2: Syntax error: \"$3\" unexpected\n").replace(/^(.*?): line (\d+): syntax error: unexpected end of file/gm, "$1: $2: Syntax error: end of file unexpected") : text; // prettier-ignore
    }
    /** A function that calls itself without an end: bash would be killed when its memory is full. */
    tooDeep(name, io) {
      this.writeTo(io, 2, IG.t("ℹ 関数 {0} が自分を呼び続けたため、中断しました。\n", { 0: name }));
      throw Object.assign(new B.Flow("abort", 0, 139), { told: true });
    }
    callFunc(name, args, io) {
      const it = this.interp;
      const body = this.funcs[name];
      const kept = { line: it.line, base: it.base, loops: it.loops };
      const { where } = this;
      if (this.calls.length >= 400) this.tooDeep(name, io);
      const all = this.opts.functrace;
      const held = { DEBUG: all, RETURN: all, ERR: this.opts.errtrace };
      const traps = Object.entries(held).filter(([k, stays]) => !stays && this.traps[k] !== undefined);
      const outer = traps.map(([k]) => [k, this.traps[k]]);
      for (const [k] of outer) delete this.traps[k];
      this.posStack.push(args);
      this.localStack.push(table());
      this.calls.push({ name, line: it.now(), from: where || "main", file: body.from });
      Object.assign(it, { base: 0, loops: 0 });
      if (body.from) this.where = body.from;
      let code;
      try {
        if (all) it.trapped("DEBUG", io, this.lastCode);
        try {
          code = it.exec(body, io);
        } catch (e) {
          // the browser's own limit; the message needs some room below it
          if (e instanceof RangeError && this.calls.length < 50) this.tooDeep(name, io);
          if (!(e instanceof B.Flow) || e.kind !== "return") throw e;
          code = e.code;
        }
        it.trapped("RETURN", io, code);
        return code;
      } finally {
        this.posStack.pop();
        this.calls.pop();
        this.where = where;
        Object.assign(it, kept);
        for (const [k, was] of Object.entries(this.localStack.pop())) this.restore(k, was);
        for (const [k, was] of outer) if (this.traps[k] === undefined) this.traps[k] = was;
      }
    }

    /* ---------------- tests ([ ], [[ ]]) */
    unaryTest(op, a, io = this.testIo) {
      const fs = this.vfs();
      const p = this.resolve(a);
      const n = fs.node(p);
      switch (op) {
        case "-e":
        case "-a":
          return !!n;
        case "-f":
          return !!n && n.type === "f";
        case "-d":
          return !!n && n.type === "d";
        case "-L":
        case "-h":
          return fs.isLink(p);
        case "-s":
          return !!n && fs.fileSize(n) > 0;
        case "-r":
          return !!n && this.canRead(p);
        case "-w":
          return !!n && this.host.allowed(this.user, n, "w") && !(this.host.readOnly && this.host.readOnly(p));
        case "-x":
          return !!n && this.host.allowed(this.user, n, "x");
        case "-z":
          return a === "";
        case "-n":
          return a !== "";
        case "-b":
        case "-c":
          return !!n && !!n.dev && op === "-c";
        case "-p":
        case "-S":
          return false;
        case "-t":
          return a === "0" ? !!io && !!io.stdin && !!io.stdin.tty : !!io && !!(io.fd[a] || {}).term;
        case "-O":
          return !!n && n.owner === this.user;
        case "-G":
          return !!n && this.host.inGroup(this.user, n.group);
        case "-v": {
          const m = /^([A-Za-z_]\w*)\[(.*)\]$/s.exec(a);
          if (m && /^[@*]$/.test(m[2])) return B.valuesOf(this.arrayGet(m[1])).length > 0;
          return (m ? this.interp.element(m[1], m[2]) : this.special(a)) !== undefined;
        }
        case "-R":
          return (this.attrs[a] || "").includes("n");
        case "-o":
          return !!this.opts[a];
        case "-N":
          return !!n && n.type === "f" && n.mtime > (n.atime ?? 0);
        case "-k":
          return !!n && !!(n.mode & 0o1000);
        case "-u":
          return !!n && !!(n.mode & 0o4000);
        case "-g":
          return !!n && !!(n.mode & 0o2000);
      }
      throw new Error(`${op}: unary operator expected`);
    }
    binaryTest(op, a, b) {
      const num = (x) => {
        if (!/^\s*-?\d+\s*$/.test(x)) throw new Error(`${x}: integer expression expected`);
        return Number(x);
      };
      switch (op) {
        case "=":
        case "==":
          return a === b;
        case "!=":
          return a !== b;
        case "<":
          return a < b;
        case ">":
          return a > b;
        case "-eq":
          return num(a) === num(b);
        case "-ne":
          return num(a) !== num(b);
        case "-lt":
          return num(a) < num(b);
        case "-le":
          return num(a) <= num(b);
        case "-gt":
          return num(a) > num(b);
        case "-ge":
          return num(a) >= num(b);
        case "-nt":
        case "-ot": {
          const fs = this.vfs();
          const x = fs.node(this.resolve(a)),
            y = fs.node(this.resolve(b));
          if (!x || !y) return op === "-nt" ? !!x : !!y;
          return op === "-nt" ? x.mtime > y.mtime : x.mtime < y.mtime;
        }
        case "-ef":
          return this.vfs().real(this.resolve(a)) === this.vfs().real(this.resolve(b));
      }
      throw new Error(`${op}: binary operator expected`);
    }
    /** test and [: what they take depends on the number of words, as POSIX says. */
    test(args) {
      const binary = (w) => /^(=|==|!=|<|>|-(eq|ne|lt|le|gt|ge|nt|ot|ef))$/.test(w);
      const unary = (w) => /^-[a-hknoprstuvwxzGLNORS]$/.test(w);
      const need = (w, kind) => {
        throw new Error(`${w}: ${kind} operator expected`);
      };
      const one = (w) => w !== "";
      const two = ([a, b]) => (a === "!" ? b === "" : unary(a) ? this.unaryTest(a, b) : need(a, "unary"));
      const three = ([a, op, b]) => {
        if (binary(op)) return this.binaryTest(op, a, b);
        if (op === "-a") return one(a) && one(b);
        if (op === "-o") return one(a) || one(b);
        if (a === "!") return !two([op, b]);
        if (a === "(" && b === ")") return one(op);
        return need(op, "binary");
      };
      if (args.length < 2) return args.length === 1 && one(args[0]);
      if (args.length === 2) return two(args);
      if (args.length === 3) return three(args);
      if (args.length === 4 && args[0] === "!") return !three(args.slice(1));
      if (args.length === 4 && args[0] === "(" && args[3] === ")") return two(args.slice(1, 3));
      let i = 0;
      const many = () => {
        throw new Error("too many arguments");
      };
      const term = () => {
        if (i >= args.length) throw new Error("argument expected");
        if (args[i] === "!") {
          i++;
          return !term();
        }
        if (args[i] === "(" && !(i + 2 < args.length && binary(args[i + 1]))) {
          i++;
          const v = or();
          if (args[i] === undefined) throw new Error("`)' expected");
          if (args[i] !== ")") throw new Error(`\`)' expected, found ${args[i]}`);
          i++;
          return v;
        }
        if (i + 3 <= args.length && binary(args[i + 1])) {
          i += 3;
          return this.binaryTest(args[i - 2], args[i - 3], args[i - 1]);
        }
        if (i + 2 <= args.length && unary(args[i])) {
          i += 2;
          return this.unaryTest(args[i - 2], args[i - 1]);
        }
        return one(args[i++]);
      };
      const and = () => {
        let v = term();
        while (args[i] === "-a") {
          i++;
          v = term() && v;
        }
        return v;
      };
      const or = () => {
        let v = and();
        while (args[i] === "-o") {
          i++;
          v = and() || v;
        }
        return v;
      };
      const v = or();
      return i < args.length ? many() : v;
    }

    /* ---------------- completion */
    complete(line) {
      if (this.repl) return { line, options: [] };
      const endsSpace = /\s$/.test(line);
      const parts = line.trim() ? line.trim().split(/\s+/) : [];
      const cur = endsSpace ? "" : parts.pop() || "";
      let prev = parts;
      // complete after a pipe / && / ;
      const sep = prev
        .map((p, k) => (/^(\||&&|\|\||;|sudo)$/.test(p) ? k : -1))
        .filter((k) => k >= 0)
        .pop();
      if (sep !== undefined) prev = prev.slice(sep + 1);
      let cands;
      let whole = false; // the program itself has said what may come
      const w = this.world;
      if (!prev.length) {
        if (cur.includes("/")) cands = this.pathCands(cur, true);
        else
          cands = Object.keys(BUILTINS)
            .concat(
              Object.keys(C).filter((c) => this.host.hasCommand(c) && !c.includes("_")),
              Object.keys(this.aliases),
              Object.keys(this.funcs),
            )
            .filter((c) => !/^(k|\[)$/.test(c) || c === "k");
      } else {
        const spec = this.completions.get(prev[0]);
        const cmd = (spec && { __start_kubectl: "kubectl", __start_oc: "oc" }[spec.F]) || prev[0];
        const pos = prev
          .slice(1)
          .filter(
            (p, i, arr) =>
              !p.startsWith("-") && !["-n", "--namespace", "-o", "-f", "-l", "-c", "-u"].includes(arr[i - 1]),
          );
        if (spec && !spec.F) {
          cands = this.wordsOf(spec, cur);
          if (spec.o && !cands.some((c) => c.startsWith(cur))) cands = null; // -o default: files
          whole = true;
        } else if (cmd === "kubectl" || cmd === "k" || cmd === "oc") {
          const ctx = this.contextOf(cmd, prev.slice(1), { stdin: B.mkIn(""), fd: {} });
          cands = IG.kubeWords(prev.slice(1), cur, ctx, cmd === "oc" ? "oc" : "kubectl");
          whole = true;
        } else if (cmd === "docker" || cmd === "docker-compose") {
          const ctx = this.contextOf(cmd, prev.slice(1), { stdin: B.mkIn(""), fd: {} });
          cands = IG.dockerWords((cmd === "docker" ? [] : ["compose"]).concat(prev.slice(1)), cur, ctx);
          if (cands && !cands.some((c) => c.startsWith(cur))) cands = null;
        } else if (cmd === "aws" && !cur.startsWith("-")) {
          const ops = {
            ec2: [
              "describe-instances",
              "describe-security-groups",
              "authorize-security-group-ingress",
              "revoke-security-group-ingress",
              "start-instances",
              "stop-instances",
            ],
            s3: ["ls", "cp", "mb"],
            s3api: [
              "get-public-access-block",
              "put-public-access-block",
              "get-bucket-policy",
              "get-bucket-policy-status",
              "delete-bucket-policy",
              "list-buckets",
            ],
            eks: ["list-clusters", "describe-cluster", "update-kubeconfig"],
            sts: ["get-caller-identity"],
            configure: ["list", "get", "set"],
          };
          cands = !pos.length ? Object.keys(ops) : pos.length === 1 ? ops[pos[0]] || [] : null;
        } else if (cmd === "harbor") {
          const sub = {
            project: ["list", "create", "view"],
            repo: ["list"],
            artifact: ["list", "scan", "vulnerabilities"],
            robot: ["create", "list"],
          };
          cands = !pos.length
            ? ["login", "project", "repo", "artifact", "robot"]
            : pos.length === 1
              ? sub[pos[0]] || []
              : null;
        } else if (cmd === "systemctl" || cmd === "service") {
          const acts = [
            "status",
            "start",
            "stop",
            "restart",
            "reload",
            "enable",
            "disable",
            "is-active",
            "is-enabled",
            "list-units",
            "list-unit-files",
            "daemon-reload",
            "cat",
            "show",
            "mask",
            "unmask",
          ];
          cands =
            cmd === "service"
              ? pos.length
                ? ["status", "start", "stop", "restart", "reload"]
                : Object.keys(this.host.services)
              : !pos.length
                ? acts
                : Object.keys(this.host.services).map((s) => s + (cur.endsWith(".") ? ".service" : ""));
        } else if (cmd === "journalctl" && prev[prev.length - 1] === "-u") cands = Object.keys(this.host.services);
        else if (cmd === "apt" || cmd === "apt-get")
          cands = !pos.length
            ? ["update", "upgrade", "install", "remove", "purge", "list", "search", "show", "autoremove"]
            : ["install", "show"].includes(pos[0])
              ? Object.keys(IG.linux.PKG)
              : pos[0] === "remove" || pos[0] === "purge"
                ? [...this.host.pkgs]
                : null;
        else if (cmd === "ssh" || cmd === "scp")
          cands = cur.includes(":")
            ? null
            : Object.values(w.hosts)
                .filter((h) => h.sshable && h.name !== this.host.name)
                .map((h) => h.name + (cmd === "scp" ? ":" : ""));
        else if (["su", "id", "groups", "usermod", "userdel", "passwd", "chage"].includes(cmd))
          cands = Object.keys(this.host.users).filter((u) => this.host.users[u].uid >= 1000 || u === "root");
        else if (["kill", "pkill", "killall"].includes(cmd))
          cands =
            cmd === "kill"
              ? null
              : [...new Set(this.host.processes().map((p) => p.cmd.split(/[\s:]/)[0].split("/").pop()))];
        else if (["man", "which", "type", "help", "whatis", "whereis", "info"].includes(cmd))
          cands = Object.keys(BUILTINS).concat(Object.keys(C));
        else if (cmd === "cd" || cmd === "pushd" || cmd === "rmdir")
          cands = this.pathCands(cur).filter((c) => c.endsWith("/"));
        else cands = null;
      }
      // Options (-l, --all…) of any command, from its manual page and the dictionary's examples;
      // the first word after a command with subcommands (ip addr, nmcli con, firewall-cmd --reload…)
      const cmd0 = prev.length && !whole ? prev[0] : "";
      const value = /^([\w-]+=)(.*)$/s.exec(cur); // dd if=/dev/…, --from-file=…
      if (cmd0 && cur.startsWith("-")) {
        const more = this.optionCands(cmd0, prev);
        if (more.length) cands = (cands || []).concat(more);
      } else if (cmd0 && cands === null && !cur.includes("/")) {
        const subs = this.subCands(cmd0, prev);
        if (subs.length) cands = subs.concat(this.pathCands(cur));
      } else if (cmd0 === "sudo" && prev.length === 1) {
        cands = Object.keys(C).filter((c) => this.host.hasCommand(c) && !c.includes("_"));
      }
      if (value && (cands === null || !cands.some((c) => c.startsWith(cur))))
        cands = this.pathCands(value[2]).map((c) => value[1] + c);
      else if (cands === null || (!whole && cands.length === 0 && prev.length)) cands = this.pathCands(cur);
      let opts = [...new Set(cands)].filter((c) => c.startsWith(cur)).sort();
      if (!opts.length && cur.startsWith("$"))
        opts = Object.keys(this.vars)
          .concat(["HOME", "USER", "PWD", "HOSTNAME"])
          .map((v) => "$" + v)
          .filter((v) => v.startsWith(cur));
      if (!opts.length) return { line, options: [] };
      const prefix = opts.reduce((p, c) => {
        while (!c.startsWith(p)) p = p.slice(0, -1);
        return p;
      }, opts[0]);
      const base = line.slice(0, line.length - cur.length);
      if (opts.length === 1)
        return { line: base + opts[0] + (opts[0].endsWith("/") || opts[0].endsWith(":") ? "" : " "), options: [] };
      return {
        line: base + prefix,
        options: opts.map((o) =>
          o.includes("/") && !o.endsWith("/")
            ? o.slice(o.lastIndexOf("/", o.length - 2) + 1)
            : o.endsWith("/") && o.slice(0, -1).includes("/")
              ? o.slice(o.slice(0, -1).lastIndexOf("/") + 1)
              : o,
        ),
      };
    }
    /** The words that `complete` and `compgen` mean by -W, -c, -b, -a, -d, -f, -u, -g, -v … */
    wordsOf(o, start) {
      const has = (ch, action) => o[ch] || o.A === action;
      const { host } = this;
      return [].concat(
        o.W ? o.W.split(/\s+/).filter(Boolean) : [],
        has("b", "builtin") || o.c ? Object.keys(BUILTINS) : [],
        has("c", "command") ? Object.keys(C).filter((c) => host.hasCommand(c) && !c.includes("_")) : [],
        has("a", "alias") ? Object.keys(this.aliases) : [],
        o.A === "function" ? Object.keys(this.funcs) : [],
        has("f", "file") ? this.pathCands(start).map((c) => c.replace(/\/$/, "")) : [],
        has("d", "directory")
          ? this.pathCands(start)
              .filter((c) => c.endsWith("/"))
              .map((c) => c.slice(0, -1))
          : [],
        has("u", "user") ? Object.keys(host.users) : [],
        has("g", "group") ? Object.keys(host.groups) : [],
        has("v", "variable") ? Object.keys(this.vars) : [],
        has("s", "service") ? Object.keys(host.services) : [],
      );
    }
    // "-a, --all" / "--sort=WORD" / "-n NUM" in a manual page → -a --all --sort=; plus the options its examples use
    optionCands(cmd, prev) {
      const out = new Set();
      for (const [o] of (IG.manpages && IG.manpages.opts(cmd)) || [])
        for (const part of String(o).split(/,\s*/)) {
          const m = part.match(/^(--?[\w][\w-]*)(=)?/);
          if (m) out.add(m[1] + (m[2] ? "=" : ""));
        }
      // with a subcommand (kubectl get, docker run), only the examples of that subcommand
      const sub = prev.slice(1).find((w) => !w.startsWith("-"));
      const pos0 = (l) =>
        l
          .split(/\s+/)
          .slice(1)
          .find((w) => !w.startsWith("-"));
      let lines = this.exampleLines(cmd);
      if (sub && lines.some((l) => pos0(l) === sub)) lines = lines.filter((l) => pos0(l) === sub);
      for (const line of lines)
        for (const w of line.split(/\s+/).slice(1)) {
          const m = w.match(/^(-[a-zA-Z]|--[a-z][\w-]*)(=|$)/); // -hT (two at once) is not one option
          if (m) out.add(m[1] + (m[2] ? "=" : ""));
        }
      // an option already given is not offered again (short ones can repeat: -v -v)
      return [...out].filter((o) => !(o.startsWith("--") && prev.includes(o)));
    }
    // the words that follow `cmd [sub ...]` in the dictionary's examples: ip → addr link route…
    subCands(cmd, prev) {
      const words = prev.slice(1).filter((w) => !w.startsWith("-"));
      if (words.length > 1) return [];
      const out = new Set();
      for (const line of this.exampleLines(cmd)) {
        const ws = line
          .split(/\s+/)
          .slice(1)
          .filter((w) => !w.startsWith("-"));
        if (words.length && ws[0] !== words[0]) continue;
        const w = ws[words.length];
        if (w && /^[a-z][a-z0-9-]*$/.test(w) && !/^(sudo|grep|head|tail|less|wc)$/.test(w)) out.add(w);
      }
      // only when the examples show real subcommands (two or more), not file names
      return out.size >= 2 ? [...out] : [];
    }
    exampleLines(cmd) {
      const R = IG.cmdref;
      const e = R && R.get && R.get(cmd);
      if (!e) return [];
      const name = e.alias || e.name;
      const lines = (e.ex || []).map(([c]) => String(c));
      for (const t of R.tasks || []) for (const [c] of t.do || []) lines.push(String(c));
      return lines
        .flatMap((l) => l.split(/\s*(?:\||&&|;)\s*/))
        .map((l) => l.replace(/^sudo\s+/, "").trim())
        .filter((l) => l.split(/\s+/)[0] === cmd || l.split(/\s+/)[0] === name);
    }
    pathCands(cur, execOnly) {
      const fs = this.vfs();
      const dirPart = cur.includes("/") ? cur.slice(0, cur.lastIndexOf("/") + 1) : "";
      const dir = this.resolve(dirPart || ".");
      if (!fs.isDir(dir)) return [];
      const base = cur.slice(dirPart.length);
      return fs
        .children(dir)
        .filter(
          (c) =>
            (!c.name.startsWith(".") || base.startsWith(".")) &&
            (!execOnly || c.dir || fs.isDir(c.path) || c.node.mode & 0o111),
        )
        .map((c) => dirPart + c.name + (c.dir || (c.link && fs.isDir(c.path)) ? "/" : ""));
    }
  }

  /* ================================================================ builtins */
  const ok = (sh, io, text) => {
    sh.writeTo(io, 1, text);
    return 0;
  };
  const er = (sh, io, text, code = 1) => {
    sh.writeTo(io, 2, sh.inWords(text.endsWith("\n") ? text : text + "\n"));
    return code;
  };
  /* fg and wait: the time passes until the jobs have ended, and what they print appears. A job without an end
   * keeps the terminal until Ctrl+C: fg ends the job with it, wait only the waiting. */
  function waitFor(sh, jobs, io, waiting = false) {
    for (const j of jobs) {
      if (!j.done && (j.stopped || j.ms === Infinity)) {
        sh.writeTo(io, 1, "^C\n");
        if (waiting) return 130;
        j.signal("INT");
      } else if (!j.done) sh.pass(j.started + j.ms - sh.time());
    }
    const last = jobs[jobs.length - 1];
    if (waiting) sh.reportJobs(jobs);
    else {
      for (const j of jobs) for (const x of j.later.splice(0)) sh.sayLater(x);
      sh.jobs = sh.jobs.filter((j) => !jobs.includes(j));
    }
    for (const j of jobs) sh.waited[j.pid] = j.result;
    return last ? last.result : 0;
  }

  /** The words of `complete` and `compgen`: {opts: {o: [], F: "…"}, names}, or {bad} with the option that is unknown. */
  function completionWords(a) {
    const opts = {};
    const wrong = (bad, short) => ({ opts, names: [], bad, short });
    const right = (names) => ({ opts, names, bad: "", short: false });
    for (let i = 0; i < a.length; i++) {
      const s = a[i];
      if (s === "--") return right(a.slice(i + 1));
      if (s[0] !== "-" || s === "-") return right(a.slice(i));
      for (let j = 1; j < s.length; j++) {
        const ch = s[j];
        if (/[abcdefgjksuvprDEI]/.test(ch)) opts[ch] = true;
        else if (/[oAGWFCXPS]/.test(ch)) {
          const value = s.slice(j + 1) || a[++i];
          if (value === undefined) return wrong(ch, true);
          if (ch === "o") (opts.o = opts.o || []).push(value);
          else opts[ch] = value;
          break;
        } else return wrong(ch, false);
      }
    }
    return right([]);
  }
  const ACTIONS =
    "[-abcdefgjksuv] [-o option] [-A action] [-G globpat] [-W wordlist] [-F function] [-C command] [-X filterpat] [-P prefix] [-S suffix]";
  const badCompletion = (sh, io, name, { bad, short }) =>
    er(
      sh,
      io,
      `bash: ${name}: -${bad}: ${short ? "option requires an argument" : "invalid option"}\n${name}: usage: ${name} ${
        name === "complete" ? ACTIONS.replace(" ", " [-pr] [-DEI] ") + " [name ...]" : ACTIONS + " [word]"
      }`,
      2,
    );
  /** What bash says about a text that it cannot read: the mistake and the line with it. */
  const mistake = (e, src) => {
    const line = src.slice(0, e.at || 0).split("\n").length - 1;
    const said = [e.before, e.message].filter(Boolean);
    return e instanceof B.BashSyntax ? [...said, `\`${src.split("\n")[line]}'`] : said;
  };
  function leaveLoop(name, a, io, sh) {
    const n = Number(a[0] ?? 1);
    if (!sh.interp.loops)
      return er(sh, io, `bash: ${name}: only meaningful in a \`for', \`while', or \`until' loop`, 0);
    if (!Number.isInteger(n)) {
      er(sh, io, `bash: ${name}: ${a[0]}: numeric argument required`);
      throw new B.Flow("exit", 0, 128);
    }
    if (n < 1) return er(sh, io, `bash: ${name}: ${a[0]}: loop count out of range`);
    throw new B.Flow(name, Math.min(n, sh.interp.loops));
  }
  const KEYWORDS =
    "if then elif else fi for while until do done case esac function select time in { } ! [[ ]] coproc".split(" ");
  const BUILTINS = {
    "cd"(a, io, sh) {
      a = a.filter((x) => x !== "-P" && x !== "-L" && x !== "--");
      if (a.length > 1) return er(sh, io, "bash: cd: too many arguments");
      let target = a[0];
      if (target === undefined || target === "~") target = sh.special("HOME");
      if (target === "-") target = sh.frame.prev;
      const p = sh.resolve(target);
      const fs = sh.vfs();
      if (!fs.exists(p)) return er(sh, io, `bash: cd: ${B.shown(a[0])}: No such file or directory`);
      if (!fs.isDir(p)) return er(sh, io, `bash: cd: ${a[0]}: Not a directory`);
      const n = fs.node(p);
      if (!sh.host.traversable(sh.user, p + "/x") || !sh.host.allowed(sh.user, n, "x"))
        return er(sh, io, `bash: cd: ${a[0]}: Permission denied`);
      sh.frame.prev = sh.frame.cwd;
      sh.frame.cwd = fs.isLink(p) ? p : p;
      if (a[0] === "-") ok(sh, io, sh.frame.cwd + "\n");
      return 0;
    },
    "pwd"(a, io, sh) {
      return ok(sh, io, (a.includes("-P") ? sh.vfs().real(sh.cwd) : sh.cwd) + "\n");
    },
    "shift"(a, io, sh) {
      const n = Number(a[0] ?? 1);
      const p = sh.positional();
      if (!Number.isInteger(n)) return er(sh, io, `bash: shift: ${a[0]}: numeric argument required`);
      if (n < 0) return er(sh, io, `bash: shift: ${a[0]}: shift count out of range`);
      if (n > p.length) return 1;
      sh.posStack[sh.posStack.length - 1] = p.slice(n);
      return 0;
    },
    "return"(a, io, sh) {
      const wrong = a[0] !== undefined && !/^[-+]?\d+$/.test(a[0]);
      if (!sh.calls.length)
        return er(sh, io, "bash: return: can only `return' from a function or sourced script", sh.where ? 2 : 1);
      if (wrong) er(sh, io, `bash: return: ${a[0]}: numeric argument required`);
      throw new B.Flow("return", 1, wrong ? 2 : a[0] !== undefined ? Number(a[0]) & 255 : sh.lastCode);
    },
    "exit"(a, io, sh) {
      const wrong = a[0] !== undefined && !/^[-+]?\d+$/.test(a[0]);
      if (wrong) er(sh, io, `bash: exit: ${a[0]}: numeric argument required`);
      else if (a.length > 1) return er(sh, io, "bash: exit: too many arguments");
      throw new B.Flow("exit", 1, wrong ? 2 : a[0] !== undefined ? Number(a[0]) & 255 : sh.lastCode);
    },
    "logout"(a, io, sh) {
      return BUILTINS.exit(a, io, sh);
    },
    "break"(a, io, sh) {
      return leaveLoop("break", a, io, sh);
    },
    "continue"(a, io, sh) {
      return leaveLoop("continue", a, io, sh);
    },
    "source"(a, io, sh) {
      if (a[0] === "--") a = a.slice(1);
      if (!a[0])
        return er(sh, io, "bash: source: filename argument required\nsource: usage: source filename [arguments]", 2);
      const fs = sh.vfs();
      // a name without a / is looked for in $PATH first
      const inPath = a[0].includes("/") ? undefined : (sh.special("PATH") || "").split(":").map((d) => `${d}/${a[0]}`).find((x) => fs.isFile(x)); // prettier-ignore
      const p = inPath || sh.resolve(a[0]);
      if (!fs.isFile(p)) return er(sh, io, `bash: ${B.shown(a[0])}: No such file or directory`);
      if (!sh.canRead(p)) return er(sh, io, `bash: ${a[0]}: Permission denied`);
      return sh.runScript(fs.read(p) || "", a, io, { source: true });
    },
    "alias"(a, io, sh) {
      if (!a.length || a[0] === "-p")
        return ok(
          sh,
          io,
          Object.entries(sh.aliases)
            .sort()
            .map(([k, v]) => `alias ${k}='${v}'`)
            .join("\n") + "\n",
        );
      let code = 0;
      for (const d of a) {
        const i = d.indexOf("=");
        if (i > 0) sh.aliases[d.slice(0, i)] = d.slice(i + 1);
        else if (sh.aliases[d]) ok(sh, io, `alias ${d}='${sh.aliases[d]}'\n`);
        else {
          er(sh, io, `bash: alias: ${d}: not found`);
          code = 1;
        }
      }
      return code;
    },
    "unalias"(a, io, sh) {
      if (a[0] === "-a") {
        sh.aliases = {};
        return 0;
      }
      for (const k of a) {
        if (!sh.aliases[k]) return er(sh, io, `bash: unalias: ${k}: not found`);
        delete sh.aliases[k];
      }
      return 0;
    },
    "history"(a, io, sh) {
      if (a[0] === "-c") {
        sh.history.length = 0;
        return 0;
      }
      const n = Number(a[0]) || sh.history.length;
      const start = Math.max(0, sh.history.length - n);
      return ok(
        sh,
        io,
        sh.history
          .slice(start)
          .map((h, i) => `${String(start + i + 1).padStart(5)}  ${h}`)
          .join("\n") + "\n",
      );
    },
    "type"(a, io, sh) {
      let code = 0;
      const has = (c) => a.some((y) => /^-[afptP]+$/.test(y) && y.includes(c));
      const tflag = has("t"),
        all = has("a");
      for (const x of a.filter((y) => !y.startsWith("-"))) {
        const lines = [];
        if (has("p") || has("P")) {
          const w = sh.which(x);
          if (w && (has("P") || !(sh.aliases[x] || sh.funcs[x] || BUILTINS[x]))) ok(sh, io, w.path + "\n");
          else if (!w) code = 1;
          continue;
        }
        if (sh.aliases[x]) lines.push(tflag ? "alias" : `${x} is aliased to \`${sh.aliases[x]}'`);
        if (KEYWORDS.includes(x)) lines.push(tflag ? "keyword" : `${x} is a shell keyword`);
        if (sh.funcs[x])
          lines.push(tflag ? "function" : `${x} is a function\n${B.printed(sh.funcs[x], x).replace(/\n$/, "")}`);
        if (BUILTINS[x]) lines.push(tflag ? "builtin" : `${x} is a shell builtin`);
        const w = sh.which(x);
        if (w && (!w.registered || sh.host.hasCommand(x))) lines.push(tflag ? "file" : `${x} is ${w.path}`);
        if (!lines.length) {
          if (!tflag) er(sh, io, `bash: type: ${x}: not found`);
          code = 1;
          continue;
        }
        ok(sh, io, (all ? lines : lines.slice(0, 1)).join("\n") + "\n");
      }
      return code;
    },
    "command"(a, io, sh) {
      if (a[0] === "-v" || a[0] === "-V") {
        let code = 0;
        for (const x of a.slice(1)) {
          if (sh.aliases[x]) {
            ok(sh, io, a[0] === "-v" ? `alias ${x}='${sh.aliases[x]}'\n` : `${x} is aliased to \`${sh.aliases[x]}'\n`);
            continue;
          }
          if (a[0] === "-V") {
            code = BUILTINS.type([x], io, sh) || code;
            continue;
          }
          if (KEYWORDS.includes(x) || BUILTINS[x] || sh.funcs[x]) {
            ok(sh, io, x + "\n");
            continue;
          }
          const w = sh.which(x);
          if (w && (!w.registered || sh.host.hasCommand(x)))
            ok(sh, io, a[0] === "-v" ? w.path + "\n" : `${x} is ${w.path}\n`);
          else code = 1;
        }
        return code;
      }
      const [name, ...rest] = a;
      if (!name) return 0;
      if (BUILTINS[name]) return BUILTINS[name](rest, io, sh);
      const saved = sh.funcs[name];
      delete sh.funcs[name];
      try {
        return sh.invoke(a, io);
      } finally {
        if (saved) sh.funcs[name] = saved;
      }
    },
    "builtin"(a, io, sh) {
      if (!a.length) return 0;
      const f = BUILTINS[a[0]];
      if (!f) return er(sh, io, `bash: builtin: ${a[0]}: not a shell builtin`);
      return f(a.slice(1), io, sh);
    },
    "test"(a, io, sh) {
      try {
        sh.testIo = io;
        return sh.test(a) ? 0 : 1;
      } catch (e) {
        return er(sh, io, `bash: test: ${e.message}`, 2);
      }
    },
    "["(a, io, sh) {
      if (a[a.length - 1] !== "]") return er(sh, io, "bash: [: missing `]'", 2);
      try {
        sh.testIo = io;
        return sh.test(a.slice(0, -1)) ? 0 : 1;
      } catch (e) {
        return er(sh, io, `bash: [: ${e.message}`, 2);
      }
    },
    "true"() {
      return 0;
    },
    "false"() {
      return 1;
    },
    ":"() {
      return 0;
    },
    "eval"(a, io, sh) {
      const src = a.join(" ");
      if (!src.trim()) return 0;
      const it = sh.interp;
      const { line, base } = it;
      const { traced } = sh;
      it.base = line - 1;
      sh.traced = (traced || 1) + 1;
      try {
        return it.exec(sh.parse(src), io);
      } catch (e) {
        if (e instanceof B.Flow || !(e instanceof B.Incomplete || e instanceof B.BashSyntax)) throw e;
        for (const text of mistake(e, src)) er(sh, io, `bash: ${sh.where ? "" : "eval: line 1: "}${text}`);
        return 2;
      } finally {
        Object.assign(it, { line, base });
        sh.traced = traced;
      }
    },
    "exec"(a, io, sh) {
      while (/^-[cl]$/.test(a[0] || "")) a = a.slice(1);
      if (a[0] === "-a") a = a.slice(2);
      if (!a.length) return 0;
      const code = sh.invoke(a, io);
      throw new B.Flow("exit", 1, code);
    },
    "jobs"(a, io, sh) {
      const has = (c) => a.some((x) => /^-\w/.test(x) && x.includes(c));
      let all = sh.myJobs();
      const spec = a.find((x) => !x.startsWith("-"));
      if (spec) {
        const one = sh.findJob(spec);
        if (!one) return er(sh, io, `bash: jobs: ${spec}: no such job`);
        all = [one];
      }
      if (has("r")) all = all.filter((j) => j.state === "Running");
      if (has("s")) all = all.filter((j) => j.state === "Stopped");
      const text = all.map((j) => (has("p") ? j.pid + "\n" : j.line(sh.jobMark(j), has("l")))).join("");
      sh.jobs = sh.jobs.filter((j) => !j.done || !all.includes(j)); // an ended job is told once
      return ok(sh, io, text);
    },
    "fg"(a, io, sh) {
      const j = sh.findJob(a[0] || "%+");
      if (!j) return er(sh, io, `bash: fg: ${a[0] || "current"}: no such job`);
      sh.writeTo(io, 1, j.cmd + "\n");
      j.stopped = false;
      return waitFor(sh, [j], io);
    },
    "bg"(a, io, sh) {
      const j = sh.findJob(a[0] || "%+");
      if (!j) return er(sh, io, `bash: bg: ${a[0] || "current"}: no such job`);
      if (!j.stopped) return er(sh, io, `bash: bg: job ${j.n} already in background`, 0);
      j.stopped = false;
      return ok(sh, io, `[${j.n}]${sh.jobMark(j)} ${j.cmd} &\n`);
    },
    "wait"(a, io, sh) {
      const specs = a.filter((x) => !x.startsWith("-"));
      let code = 0;
      if (a.includes("-n")) {
        const next = sh.myJobs().sort((x, y) => x.started + x.ms - (y.started + y.ms))[0];
        return next ? waitFor(sh, [next], io, true) : 127;
      }
      if (!specs.length) {
        waitFor(sh, sh.myJobs(), io, true);
        return sh.myJobs().length ? 130 : 0;
      }
      for (const spec of specs) {
        const j = sh.findJob(spec);
        if (j) code = waitFor(sh, [j], io, true);
        else if (spec in sh.waited) code = sh.waited[spec];
        else if (/^\d+$/.test(spec)) code = er(sh, io, `bash: wait: pid ${spec} is not a child of this shell`, 127);
        else if (spec[0] === "%") code = er(sh, io, `bash: wait: ${spec}: no such job`, 127);
        else code = er(sh, io, `bash: wait: \`${spec}': not a pid or valid job spec`, 1);
      }
      return code;
    },
    "disown"(a, io, sh) {
      const specs = a.filter((x) => !x.startsWith("-"));
      const all = a.includes("-a") ? sh.myJobs() : (specs.length ? specs : ["%+"]).map((x) => sh.findJob(x));
      const at = all.indexOf(undefined);
      if (at >= 0) return er(sh, io, `bash: disown: ${specs[at] || "current"}: no such job`);
      for (const j of all) j.disowned = !a.includes("-h");
      return 0;
    },
    "let"(a, io, sh) {
      if (!a.length) return er(sh, io, "bash: let: expression expected");
      let v = 0;
      try {
        for (const e of a) v = sh.interp.arith(e, "let");
      } catch (e) {
        if (!(e instanceof B.Fault)) throw e;
        return er(sh, io, `bash: ${e.message}`);
      }
      return v ? 0 : 1;
    },
    "complete"(a, io, sh) {
      const specs = sh.completions;
      const read = completionWords(a);
      if (read.bad) return badCompletion(sh, io, "complete", read);
      const { opts, names } = read;
      const lost = (n) => er(sh, io, `bash: complete: ${n}: no completion specification`);
      if (opts.r) {
        if (!names.length) specs.clear();
        return names.reduce((code, n) => (specs.delete(n) ? code : lost(n)), 0);
      }
      if (opts.p || !a.length) {
        const text = (n) => {
          const o = specs.get(n);
          const flags = Object.keys(o).filter((k) => o[k] === true);
          const words = "AGWFCXPS".split("").filter((k) => typeof o[k] === "string");
          const word = (k) => ` -${k} ${/[^\w./-]/.test(o[k]) ? `'${o[k]}'` : o[k]}`;
          return `complete${(o.o || []).map((v) => " -o " + v).join("")}${flags.map((k) => " -" + k).join("")}${words.map(word).join("")} ${n}\n`;
        };
        return (names.length ? names : [...specs.keys()]).reduce(
          (code, n) => (specs.has(n) ? ok(sh, io, text(n)) || code : lost(n)),
          0,
        );
      }
      for (const n of names) specs.set(n, opts);
      return 0;
    },
    "compgen"(a, io, sh) {
      const read = completionWords(a);
      if (read.bad) return badCompletion(sh, io, "compgen", read);
      const { opts, names } = read;
      const start = names[0] || "";
      const found = sh.wordsOf(opts, start).filter((c) => c.startsWith(start));
      return found.length ? ok(sh, io, found.map((c) => (opts.P || "") + c + (opts.S || "") + "\n").join("")) : 1;
    },
    "times"(a, io, sh) {
      return ok(sh, io, "0m0.012s 0m0.008s\n0m0.104s 0m0.061s\n");
    },
    "ulimit"(a, io, sh) {
      if (a.includes("-a"))
        return ok(
          sh,
          io,
          "real-time non-blocking time  (microseconds, -R) unlimited\ncore file size              (blocks, -c) 0\ndata seg size               (kbytes, -d) unlimited\nscheduling priority                 (-e) 0\nfile size                   (blocks, -f) unlimited\npending signals                     (-i) 31335\nmax locked memory           (kbytes, -l) 1009212\nmax memory size             (kbytes, -m) unlimited\nopen files                          (-n) 1024\npipe size                (512 bytes, -p) 8\nPOSIX message queues         (bytes, -q) 819200\nreal-time priority                  (-r) 0\nstack size                  (kbytes, -s) 8192\ncpu time                   (seconds, -t) unlimited\nmax user processes                  (-u) 31335\nvirtual memory              (kbytes, -v) unlimited\nfile locks                          (-x) unlimited\n",
        );
      return ok(sh, io, a.includes("-n") ? "1024\n" : "unlimited\n");
    },
    "help"(a, io, sh) {
      if (a[0]) {
        const e = IG.cmdref && IG.cmdref.get(a[0]);
        if (e && (e.builtin || BUILTINS[a[0]])) return ok(sh, io, IG.manpages.help(a[0]) + "\n");
        return er(
          sh,
          io,
          `bash: help: no help topics match \`${a[0]}'.  Try \`help help' or \`man -k ${a[0]}' or \`info ${a[0]}'.`,
        );
      }
      return ok(
        sh,
        io,
        IG.manpages ? IG.manpages.overview(sh.world.features) : "GNU bash, version 5.1.16(1)-release\n",
      );
    },
  };
  // the shells have it, so that it is there in images without procps
  BUILTINS.kill = (a, io, sh) => sh.runCommand("kill", C.kill, a, io);
  BUILTINS["."] = BUILTINS.source;

  /* A program in a container, as a process of its own: it runs at once while the clock of the lab stands still. The
   * job that comes back knows what it printed (log: {at, text, err}), after how many milliseconds it ends by itself
   * (Infinity: never) and its exit code. o: {at, user, cwd, env, tty, stdin, log, again} */
  IG.processOf = (world, inside, argv, o = {}) => {
    const sh = new Shell(world);
    const line = argv.join(" ");
    const job = new Job(0, line, line, sh);
    if (o.at !== undefined) job.started = o.at;
    job.pid = 1;
    job.log = o.log || [];
    job.again = !!o.again;
    Object.assign(sh, { interactive: false, job, rounds: 300 });
    const kind = o.tty ? "term" : "say";
    const io = { stdin: B.mkIn(o.stdin || ""), fd: { 1: { [kind]: "out" }, 2: { [kind]: "err" } } };
    /** The first program is started without a shell: what the kernel refuses ends the container. */
    const start = () => {
      const at = argv[0].includes("/") ? sh.resolve(argv[0]) : (sh.which(argv[0]) || {}).path;
      const n = at && inside.vfs.node(at);
      const why = n && n.type === "f" ? IG.startError(inside, n) : null;
      if (!why) return sh.invoke(argv, io);
      job.refused = why;
      sh.writeTo(io, 2, `exec ${argv[0].includes("/") ? argv[0] : at}: ${why.text}\n`);
      return 255;
    };
    try {
      job.code = sh.within(inside, o, start);
    } catch (e) {
      if (!(e instanceof B.Flow)) throw e;
      if (e.kind === "exit") job.code = e.code;
      else job.ms = Infinity; // it goes on until somebody stops it
    }
    return job;
  };
  const NOEXEC = "exec format error";
  /** Why the kernel does not start a file: {text, interp}. The program that its first line names must be there, and the
   * libraries that a compiled program asks for. */
  IG.startError = (h, n) => {
    const c = typeof n.content === "string" ? n.content : "";
    const text = "no such file or directory";
    if (/^\x7fELF/.test(c)) {
      const go = /^\x7fELF\ngo:.*"dynamic":true/s.test(c);
      return go && h.inside && !h.system.pkgs ? { text, libc: true } : null;
    }
    const m = /^#![ \t]*([^ \t\n]*)/.exec(c);
    if (!m) return { text: NOEXEC };
    return h.vfs.isFile(m[1]) ? null : { text, interp: m[1] };
  };
  /** The same for a beginner. */
  IG.startHint = (why, path) =>
    why.libc
      ? IG.t(
          "このプログラムは glibc を使うので、Alpine や scratch では動きません。CGO_ENABLED=0 を付けてビルドすると、どのイメージでも動きます。",
        )
      : !why.interp
        ? IG.t("{0} の 1 行目に #!/bin/sh がありません。", { 0: path })
        : /\r$/.test(why.interp)
          ? IG.t("{0} の改行が Windows の形式（CRLF）です。sed -i 's/\\r$//' で直して、イメージを作り直します。", {
              0: path,
            })
          : IG.t("{0} の 1 行目にある {1} が、このイメージにありません。#!/bin/sh に変えるか、{1} を入れます。", {
              0: path,
              1: why.interp,
            });
  /** A program that goes on in the background of a container, without a terminal (nginx, service redis-server start). */
  IG.daemonOf = (sh, line) => {
    const { daemons } = sh.inside;
    const job = new Job(0, line, line, sh);
    daemons.push(Object.assign(job, { ms: Infinity, log: [], pid: 61 + 24 * daemons.length }));
    return job;
  };
  Object.setPrototypeOf(BUILTINS, null);
  Shell.BUILTINS = BUILTINS; // read by tests/run-ref.js (every command has a dictionary entry)
  IG.Shell = Shell;
  /** "Ctrl+D" for the character that the terminal sends for it; "" for a line of text. */
  IG.keyName = (line) => (/\x04$/.test(line) ? "Ctrl+D" : line === "\x03" ? "Ctrl+C" : "");
  IG.shellBuiltins = BUILTINS;
  IG.shellWords = (line) => {
    try {
      const ast = B.parse(line);
      const n = ast.items[0] && ast.items[0].node;
      if (n && n.type === "simple") {
        return n.words.map((w) => w.replace(/^'(.*)'$/s, "$1").replace(/^"(.*)"$/s, "$1"));
      }
    } catch (e) {
      /* fallthrough */
    }
    return line.split(/\s+/).filter(Boolean);
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
