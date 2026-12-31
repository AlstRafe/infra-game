/* Programs that start another one with something changed around it: nice, renice, nohup, timeout, setsid, stdbuf, ionice,
 * taskset, chrt, flock. After coreutils 8.32 and util-linux 2.37. The other program runs through shell.launch. */
(function (IG) {
  "use strict";
  const C = (IG.commands = IG.commands || /** @type {any} */ ({}));
  const root = (ctx) => ctx.user === "root";
  const between = (n, least, most) => Math.min(most, Math.max(least, n));

  /** An error of the program itself. more: where to read how it is used. */
  const wrong = (ctx, why, code = 1, more = true) => ({
    stdout: "",
    stderr: `${ctx.name}: ${why}\n${more ? `Try '${ctx.name} --help' for more information.\n` : ""}`,
    code,
  });
  /** A whole number of a program from util-linux; null when it is none. */
  const whole = (text) => (/^\s*[-+]?\d+$/.test(String(text)) ? Number(text) : null);

  /* ---------------- how the system treats a process */
  /** @typedef {{nice: number, io: [number, number], cpus: number, policy: [string, number]}} Sched */
  /** @returns {Sched} */
  const usual = (h) => ({ nice: 0, io: [0, 0], cpus: 2 ** h.cpus - 1, policy: ["OTHER", 0] });
  /** What is set for a process: its niceness, its I/O class, its CPUs, its policy. */
  const schedOf = (h, pid) => ({ ...usual(h), ...(h.sched || {})[pid] });
  IG.schedOf = schedOf;
  const change = (h, pid, what) => {
    h.sched = { ...h.sched, [pid]: { ...schedOf(h, pid), ...what } };
  };
  /** A job begins with what the shell has. */
  IG.schedJob = (sh, job) => {
    const now = own({ shell: sh, host: sh.host });
    if (JSON.stringify(now) !== JSON.stringify(usual(sh.host))) change(sh.host, job.pid, now);
  };
  /** The same for the program that runs now: it takes over from the one that has started it. */
  function own({ shell: sh, host: h }) {
    const set = h.sched || {};
    for (let i = sh.stack.length - 1; i >= 0; i--) {
      // the last of them for which something is set: what it has started has it too
      if (sh.stack[i].sched) return { ...usual(h), ...sh.stack[i].sched };
      const p = sh.line().findLast((x) => x.frame === i && set[x.pid]);
      if (p) return schedOf(h, p.pid);
    }
    return usual(h);
  }
  IG.ownSched = own;
  /** Starts a program with something of this changed. words: "nice: ‘x’", said when there is no such program. */
  function* started(ctx, argv, words, what) {
    const sched = { ...own(ctx), ...what };
    const no = IG.notStarted(ctx, words);
    return { stdout: "", stderr: "", code: yield* ctx.shell.launch(argv, ctx.io, no, { sched, over: ctx.name }) };
  }
  /** The process with this number, as ps shows it. The shell itself is $$. */
  const processOf = (ctx, pid) =>
    pid === ctx.shell.pid
      ? { pid, user: ctx.user }
      : IG.allProcs(ctx, "__self__").find((p) => p.pid === pid && p.cmd !== "__self__");
  const schedAt = (ctx, pid) => (pid === ctx.shell.pid ? own(ctx) : schedOf(ctx.host, pid));

  C.nice = function* (argv, ctx) {
    const words = [];
    for (let i = 0; i < argv.length; i++) {
      if (/^-[-+]?\d/.test(argv[i]))
        words.push("-n", argv[i].slice(1)); // nice -5
      else if (/^(-n|--adjustment)$/.test(argv[i])) words.push(...argv.slice(i, ++i + 1));
      else if (/^-./.test(argv[i]) && argv[i] !== "--") words.push(argv[i]);
      else {
        words.push(...argv.slice(i));
        break;
      }
    }
    const { f, pos, bad } = IG.getopt(words, "n:", { adjustment: "n" }, { posix: true });
    if (bad) return wrong(ctx, bad, 125);
    if (f.n !== undefined && whole(f.n) === null) return wrong(ctx, `invalid adjustment ${IG.quote(f.n)}`, 125, false);
    if (!pos.length && f.n !== undefined) return wrong(ctx, "a command must be given with an adjustment", 125);
    const { nice } = own(ctx);
    if (!pos.length) return `${nice}\n`;
    let next = between(nice + between(whole(f.n ?? 10), -39, 39), -20, 19);
    if (next < nice && !root(ctx)) {
      ctx.err("nice: cannot set niceness: Permission denied\n");
      next = nice;
    }
    return yield* started(ctx, pos, `nice: ${IG.quote(pos[0])}`, { nice: next });
  };

  C.renice = (argv, ctx) => {
    const KINDS = { p: "process ID", g: "process group ID", u: "user ID" };
    const words = argv.slice();
    if (/^(-n|--priority)$/.test(words[0] || "")) words.shift();
    if (words.length < 2) return wrong(ctx, "not enough arguments");
    const value = words.shift();
    if (whole(value) === null) return wrong(ctx, `invalid priority '${value}'`);
    const h = ctx.host;
    let kind = "p";
    let code = 0;
    const no = (text) => {
      ctx.err(`renice: ${text}\n`);
      code = 1;
    };
    for (const word of words) {
      const [, k] = /^(?:-([pgu])|--(?:pid|pgrp|user))$/.exec(word) || [];
      if (k || /^--(pid|pgrp|user)$/.test(word)) {
        kind = k || { "--pid": "p", "--pgrp": "g", "--user": "u" }[word];
        continue;
      }
      const user = kind === "u" ? h.users[word] || Object.values(h.users).find((u) => String(u.uid) === word) : null;
      const id = user ? user.uid : whole(word);
      if (kind === "u" && id === null) no(`unknown user ${word}`);
      else if (id === null || id < 0) no(`bad ${KINDS[kind]} value: ${word}`);
      if (id === null || id < 0) continue;
      const all = IG.allProcs(ctx, "__self__").filter((p) => p.cmd !== "__self__");
      const who = Object.keys(h.users).find((n) => h.users[n].uid === id);
      const procs = all.filter((p) => (kind === "u" ? p.user === who : p.pid === id));
      if (!procs.length) {
        no(`failed to get priority for ${id} (${KINDS[kind]}): No such process`);
        continue;
      }
      const old = Math.min(...procs.map((p) => schedOf(h, p.pid).nice));
      const next = between(whole(value), -20, 19);
      const why = root(ctx)
        ? ""
        : procs.some((p) => p.user !== ctx.user)
          ? "Operation not permitted"
          : next < old
            ? "Permission denied"
            : "";
      if (why) {
        no(`failed to set priority for ${id} (${KINDS[kind]}): ${why}`);
        continue;
      }
      for (const p of procs) change(h, p.pid, { nice: next });
      ctx.out(`${id} (${KINDS[kind]}) old priority ${old}, new priority ${next}\n`);
    }
    return { stdout: "", stderr: "", code };
  };

  C.nohup = function* (argv, ctx) {
    const { pos, bad } = IG.getopt(argv, "", {}, { posix: true });
    if (bad) return wrong(ctx, bad, 125);
    if (!pos.length) return wrong(ctx, "missing operand", 125);
    const sh = ctx.shell;
    if (sh.job) sh.job.nohup = true;
    const { stdin } = ctx.io;
    const [was1, was2] = [ctx.io.fd[1], ctx.io.fd[2]];
    const [term1, term2] = [was1, was2].map((s) => !!(s && s.term));
    const deaf = !!(stdin && (stdin.tty || stdin.back)); // a terminal: the program gets nothing from it
    if (deaf && !term1 && !term2) ctx.err("nohup: ignoring input\n");
    let one = was1;
    if (term1) {
      const home = `${ctx.env.HOME || ""}/nohup.out`;
      let name = "nohup.out";
      one = sh.openFile(name, true);
      if (one.error && ctx.env.HOME) {
        const first = one.error;
        one = sh.openFile((name = home), true);
        if (one.error) ctx.err(`nohup: failed to open 'nohup.out': ${first.trim().split(": ").pop()}\n`);
      }
      if (one.error) return wrong(ctx, `failed to open '${name}': ${one.error.trim().split(": ").pop()}`, 125, false);
      if (!one.file) one = was1;
      else if (!ctx.vfs.fileSize(ctx.vfs.node(one.file))) ctx.vfs.chmod(one.file, 0o600);
      ctx.err(`nohup: ${deaf ? "ignoring input and " : ""}appending output to ${IG.quoteaf(name)}\n`);
    } else if (term2) ctx.err(`nohup: ${deaf ? "ignoring input and " : ""}redirecting stderr to stdout\n`);
    const fd = { ...ctx.io.fd, 1: one, 2: term2 ? one : was2 };
    const no = IG.notStarted(ctx, `nohup: failed to run command ${IG.quoteaf(pos[0])}`);
    const code = yield* sh.launch(
      pos,
      { stdin: deaf ? Object.assign(IG.bash.mkIn(""), { shut: true }) : stdin, fd },
      no,
      { over: "nohup" },
    );
    return { stdout: "", stderr: "", code };
  };

  /* ================================================================ timeout */
  C.timeout = function* (argv, ctx) {
    const long = { "foreground": "", "kill-after": "k", "preserve-status": "", "signal": "s", "verbose": "v" };
    const { f, pos, bad, said } = IG.getopt(argv, "k:s:v", long, { posix: true });
    if (bad) return wrong(ctx, bad, 125);
    for (const [k, v] of said) {
      if (k === "k" && IG.duration(v) === null) return wrong(ctx, `invalid time interval ${IG.quote(v)}`, 125);
      if (k === "s" && !IG.signalOf(v)) return wrong(ctx, `${IG.quote(v)}: invalid signal`, 125);
    }
    if (pos.length < 2) return { stdout: "", stderr: "Try 'timeout --help' for more information.\n", code: 125 };
    const ms = IG.duration(pos[0]);
    if (ms === null) return wrong(ctx, `invalid time interval ${IG.quote(pos[0])}`, 125);
    const sh = ctx.shell;
    const words = pos.slice(1);
    const limit = {
      at: ms ? sh.time() + ms : Infinity,
      signal: f.s === undefined ? "TERM" : IG.signalOf(f.s),
      kill: f.k === undefined ? 0 : IG.duration(f.k), // SIGKILL follows after so long
      struck: false,
      tell: (sig) => f.v && ctx.err(`timeout: sending signal ${sig} to command ${IG.quote(words[0])}\n`),
    };
    sh.limits.push(limit);
    let code;
    try {
      const no = IG.notStarted(ctx, `timeout: failed to run command ${IG.quote(words[0])}`);
      code = yield* sh.launch(words, ctx.io, no, { by: ["timeout", ...argv] });
    } catch (e) {
      if (!(e instanceof IG.bash.Flow) || e.limit !== limit) throw e;
      code = 128 + IG.signalNumber(e.signal);
    } finally {
      sh.limits.splice(sh.limits.indexOf(limit), 1);
    }
    // the signal goes to timeout as well, and nobody can take no notice of this one
    if (code === 137 && limit.struck) sh.tellDied(ctx.io, "Killed", ["timeout", ...argv]);
    else if (limit.struck && !f["preserve-status"]) code = 124;
    return { stdout: "", stderr: "", code };
  };

  /* ================================================================ setsid, stdbuf, ionice, taskset, chrt */
  C.setsid = function* (argv, ctx) {
    const { f, pos, bad } = IG.getopt(argv, "cfw", { ctty: "c", fork: "f", wait: "w" }, { posix: true });
    if (bad) return wrong(ctx, bad);
    if (!pos.length) return wrong(ctx, "no command specified");
    const words = `setsid: failed to execute ${pos[0]}`;
    // what was started at the prompt leads a group of its own: it has to fork, and nobody waits for the program
    if (f.w || !(f.f || ctx.shell.interactive)) return yield* started(ctx, pos, words, {});
    ctx.shell.detached(pos, ctx.io, IG.notStarted(ctx, words));
    return "";
  };

  C.stdbuf = function* (argv, ctx) {
    const { pos, bad, said } = IG.getopt(argv, "i:o:e:", { input: "i", output: "o", error: "e" }, { posix: true });
    if (bad) return wrong(ctx, bad, 125);
    for (const [k, v] of said) {
      const mode = String(v).trimStart();
      if (k === "i" && mode[0] === "L") return wrong(ctx, "line buffering stdin is meaningless", 125);
      if (mode !== "L" && !/^\+?\d+(?:[EGKMPTYZkmgt](?:i?B)?)?$/.test(mode))
        return wrong(ctx, `invalid mode ${IG.quote(mode)}`, 125, false);
    }
    if (!pos.length) return wrong(ctx, "missing operand", 125);
    if (!said.length) return wrong(ctx, "you must specify a buffering mode option", 125);
    return yield* started(ctx, pos, `stdbuf: failed to run command ${IG.quote(pos[0])}`, {});
  };

  const CLASSES = ["none", "realtime", "best-effort", "idle"];
  C.ionice = function* (argv, ctx) {
    const long = { class: "c", classdata: "n", pid: "p", pgid: "P", ignore: "t", uid: "u" };
    const { f, pos, bad, said } = IG.getopt(argv, "n:c:p:P:u:t", long, { posix: true });
    if (bad) return wrong(ctx, bad);
    const h = ctx.host;
    const kinds = said.filter(([k]) => /[pPu]/.test(k));
    if (kinds.length > 1) return wrong(ctx, "can handle only one of pid, pgid or uid at once", 1, false);
    if (f.n !== undefined && whole(f.n) === null) return wrong(ctx, `invalid class data argument: '${f.n}'`, 1, false);
    let cls = 2;
    if (f.c !== undefined) {
      const at = CLASSES.indexOf(String(f.c).toLowerCase());
      cls = whole(f.c) ?? (at < 0 ? null : at);
      if (cls === null) return wrong(ctx, `unknown scheduling class: '${f.c}'`, 1, false);
    }
    let data = f.n === undefined ? 4 : whole(f.n);
    const set = f.c !== undefined || f.n !== undefined;
    if (!f.t && f.n !== undefined && (cls === 0 || cls === 3))
      ctx.err(`ionice: ignoring given class data for ${CLASSES[cls]} class\n`);
    if (!f.t && !CLASSES[cls]) ctx.err(`ionice: unknown prio class ${cls}\n`);
    if (cls === 0) data = 0;
    if (cls === 3) data = 7;
    const show = ([c, n]) => (c === 3 ? "idle\n" : `${CLASSES[c] || "unknown"}: prio ${n}\n`);
    const denied = () => cls === 1 && !root(ctx);
    if (kinds.length) {
      const [[k, first]] = kinds;
      for (const text of [first, ...pos]) {
        const pid = whole(text);
        if (pid === null) return wrong(ctx, `invalid ${{ p: "PID", P: "PGID", u: "UID" }[k]} argument: '${text}'`, 1, false); // prettier-ignore
        const p = k === "u" ? IG.allProcs(ctx).find((x) => (h.users[x.user] || {}).uid === pid) : processOf(ctx, pid);
        if (!p) return wrong(ctx, `ioprio_${set ? "set" : "get"} failed: No such process`, 1, false);
        if (!set) ctx.out(show(schedAt(ctx, p.pid).io));
        else if (denied() || (p.user !== ctx.user && !root(ctx)))
          return wrong(ctx, "ioprio_set failed: Operation not permitted", 1, false); // prettier-ignore
        else change(h, p.pid, { io: [cls, data] });
      }
      return "";
    }
    if (!pos.length) return set ? wrong(ctx, "bad usage") : show(own(ctx).io);
    if (denied()) return wrong(ctx, "ioprio_set failed: Operation not permitted", 1, false);
    return yield* started(ctx, pos, `ionice: failed to execute ${pos[0]}`, { io: [cls, data] });
  };

  /** "0,2-3" or "0-7:2" as a mask; null when it cannot be read. */
  function cpuList(text) {
    let mask = 0;
    for (const part of text.split(",")) {
      const m = /^(\d+)(?:-(\d+)(?::(\d+))?)?$/.exec(part);
      if (!m) return null;
      const [from, to, step] = [Number(m[1]), Number(m[2] ?? m[1]), Number(m[3] ?? 1)];
      if (to < from || !step) return null;
      for (let n = from; n <= Math.min(to, 50); n += step) mask += Math.floor(mask / 2 ** n) % 2 ? 0 : 2 ** n;
    }
    return mask;
  }
  const cpuMask = (text) =>
    /^(0x)?[\da-f,]+$/i.test(text) ? parseInt(text.replace(/^0x|,/gi, ""), 16) % 2 ** 50 : null;
  /** The CPUs of a mask that this computer has. */
  const present = (h, mask) => [...Array(h.cpus).keys()].filter((n) => Math.floor(mask / 2 ** n) % 2);
  function listed(cpus) {
    const parts = [];
    for (const n of cpus) {
      const last = parts[parts.length - 1];
      if (last && last[1] === n - 1) last[1] = n;
      else parts.push([n, n]);
    }
    return parts.map(([a, b]) => (a === b ? a : b === a + 1 ? `${a},${b}` : `${a}-${b}`)).join(",");
  }
  C.taskset = function* (argv, ctx) {
    const { f, pos, bad } = IG.getopt(argv, "apc", { "all-tasks": "a", "pid": "p", "cpu-list": "c" }, { posix: true });
    if (bad) return wrong(ctx, bad);
    if (f.p ? pos.length < 1 || pos.length > 2 : pos.length < 2) return wrong(ctx, "bad usage");
    const h = ctx.host;
    let mask = null;
    if (pos.length > 1) {
      mask = f.c ? cpuList(pos[0]) : cpuMask(pos[0]);
      if (mask === null) return wrong(ctx, `failed to parse CPU ${f.c ? "list" : "mask"}: ${pos[0]}`, 1, false);
      mask = present(h, mask).reduce((a, n) => a + 2 ** n, 0);
    }
    const failed = (pid, why) => wrong(ctx, `failed to set pid ${pid}'s affinity: ${why}`, 1, false);
    if (!f.p) {
      if (!mask) return failed(ctx.shell.pid + 1, "Invalid argument");
      return yield* started(ctx, pos.slice(1), `taskset: failed to execute ${pos[1]}`, { cpus: mask });
    }
    const text = pos[pos.length - 1];
    const pid = whole(text);
    if (pid === null) return wrong(ctx, `invalid PID argument: '${text}'`, 1, false);
    const p = processOf(ctx, pid);
    if (!p) return failed(pid, "No such process");
    const show = (word) => {
      const cpus = present(h, schedAt(ctx, pid).cpus);
      const shown = f.c ? listed(cpus) : cpus.reduce((a, n) => a + 2 ** n, 0).toString(16);
      ctx.out(`pid ${pid}'s ${word} affinity ${f.c ? "list" : "mask"}: ${shown}\n`);
    };
    show("current");
    if (mask === null) return "";
    if (p.user !== ctx.user && !root(ctx)) return failed(pid, "Operation not permitted");
    if (!mask) return failed(pid, "Invalid argument");
    change(h, pid, { cpus: mask });
    show("new");
    return "";
  };

  const POLICIES = { o: "OTHER", b: "BATCH", i: "IDLE", f: "FIFO", r: "RR", d: "DEADLINE" };
  C.chrt = function* (argv, ctx) {
    const long = { "all-tasks": "a", "batch": "b", "deadline": "d", "fifo": "f", "idle": "i", "max": "m", "other": "o", "pid": "p", "reset-on-fork": "R", "rr": "r", "verbose": "v" }; // prettier-ignore
    const { f, pos, bad, said } = IG.getopt(argv, "abdfimopRrv", long, { posix: true });
    if (bad) return wrong(ctx, bad);
    const real = (name) => name === "FIFO" || name === "RR";
    if (f.m)
      return ["OTHER", "FIFO", "RR", "BATCH", "IDLE", "DEADLINE"]
        .map((name) => `SCHED_${name} min/max priority\t: ${real(name) ? "1/99" : "0/0"}\n`)
        .join("");
    if (f.p ? pos.length < 1 : pos.length < 2) return wrong(ctx, "bad usage");
    const h = ctx.host;
    const show = (pid) => {
      const [name, prio] = schedAt(ctx, pid).policy;
      ctx.out(
        `pid ${pid}'s current scheduling policy: SCHED_${name}\npid ${pid}'s current scheduling priority: ${prio}\n`,
      );
    };
    let pid = 0;
    let p;
    if (f.p) {
      const text = pos[pos.length - 1];
      if (whole(text) === null) return wrong(ctx, `invalid PID argument: '${text}'`, 1, false);
      pid = whole(text);
      p = processOf(ctx, pid);
      if (!p) return wrong(ctx, `failed to get pid ${pid}'s policy: No such process`, 1, false);
      if (f.v || pos.length === 1) show(pid);
      if (pos.length === 1) return "";
    }
    const policy = said.map(([k]) => POLICIES[k]).findLast(Boolean) || "RR";
    const prio = whole(pos[0]);
    if (prio === null) return wrong(ctx, `invalid priority argument: '${pos[0]}'`, 1, false);
    if (real(policy) ? prio < 1 || prio > 99 : prio)
      return wrong(ctx, `unsupported priority value for the policy: ${prio}: see --max for valid range`, 1, false);
    if (!root(ctx) && (real(policy) || (p && p.user !== ctx.user)))
      return wrong(ctx, `failed to set pid ${pid}'s policy: Operation not permitted`, 1, false);
    if (!f.p) return yield* started(ctx, pos.slice(1), `chrt: failed to execute ${pos[1]}`, { policy: [policy, prio] });
    change(h, pid, { policy: [policy, prio] });
    if (f.v) show(pid);
    return "";
  };

  /* ================================================================ flock */
  /* A lock belongs to a file that was opened (`on`: what stands behind a number like 9), not to a program: whoever has
   * this number too has the lock as well, and it is free again when the last of them has closed it. */
  /** When a lock is free again: now or earlier, later, or Infinity while the one who has it still runs. */
  function freeAt(lock) {
    const jobs = lock.jobs.filter((j) => !j.done).map((j) => j.started + j.ms);
    const mine = lock.job && lock.job.ended ? 0 : lock.closed;
    return Math.max(mine, ...jobs);
  }
  C.flock = function* (argv, ctx) {
    const long = { "shared": "s", "exclusive": "x", "unlock": "u", "nonblock": "n", "nb": "n", "timeout": "w", "wait": "w", "conflict-exit-code": "E", "close": "o", "no-fork": "F", "verbose": "" }; // prettier-ignore
    const { f, pos, bad, said } = IG.getopt(argv, "sexnoFuw:E:", long, { posix: true });
    if (bad) return wrong(ctx, bad, 64);
    const no = (why, code = 64) => wrong(ctx, why, code, false);
    if (!argv.length) return wrong(ctx, "not enough arguments", 64);
    let wait = Infinity;
    if (f.w !== undefined) {
      if (!/^-?\d+(\.\d*)?$|^-?\.\d+$/.test(f.w)) return no(`invalid timeout value: '${f.w}'`);
      wait = Number(f.w) * 1000;
    }
    if (f.E !== undefined && whole(f.E) === null) return no(`invalid exit code: '${f.E}'`);
    const taken = f.E === undefined ? 1 : whole(f.E);
    if (taken < 0 || taken > 255) return no("exit code out of range (expected 0 to 255)");
    if (f.F && f.o) return no("the --no-fork and --close options are incompatible");
    const sh = ctx.shell;
    const fs = ctx.vfs;
    let [name] = pos;
    let words = pos.slice(1);
    let on;
    let node;
    if (words.length) {
      if (/^(-c|--command)$/.test(words[0])) {
        if (words.length !== 2) return no(`${words[0]} requires exactly one command argument`);
        words = [ctx.env.SHELL || "/bin/sh", "-c", words[1]];
      }
      const path = ctx.resolve(name);
      node = fs.node(path);
      const why = node ? (ctx.shell.canRead(path) ? "" : "Permission denied") : IG.cannotWrite(ctx, path);
      if (why) return no(`cannot open lock file ${name}: ${why}`, 66);
      if (!node) {
        fs.write(path, "", { owner: ctx.user, group: ctx.group, mode: 0o666 & ~sh.mask() });
        node = fs.node(path);
      }
      on = { file: path, fs };
    } else if (name !== undefined) {
      const n = whole(name);
      if (n === null) return no(`bad file descriptor: '${name}'`);
      const to = n ? ctx.io.fd[n] : ctx.io.stdin;
      if (!to) return no(`${n}: Bad file descriptor`, 65);
      on = to.in || to;
      node = on.file && fs.node(on.file);
      name = "";
      if (!node) return ""; // a pipe, the terminal: nobody else can have it
    } else return no("requires file descriptor, file or directory");
    const [last] = said.map(([k]) => k).filter((k) => /[sxeu]/.test(k)).slice(-1); // prettier-ignore
    const shared = last === "s";
    const mine = () => fs.locks.find((l) => l.on === on && l.closed === Infinity);
    if (last === "u") {
      if (mine()) Object.assign(mine(), { closed: sh.time(), jobs: [] });
      if (!words.length) return "";
    }
    if (wait < 0) return no("cannot set up timer: Invalid argument", 71);
    // who has it now
    const from = sh.time();
    const others = () =>
      fs.locks.filter((l) => l.node === node && l.on !== on && !(l.shared && shared) && l.from <= sh.time() && freeAt(l) > sh.time()); // prettier-ignore
    const late = [];
    const tell = (text) => {
      if (!f.verbose) return;
      if (ctx.io.fd[1] && ctx.io.fd[1].term) ctx.out(`flock: ${text}\n`);
      else late.push(`flock: ${text}\n`); // into a pipe or a file it writes at its end
    };
    while (last !== "u" && others().length) {
      const left = from + wait - sh.time();
      const next = Math.min(...others().map(freeAt)) - sh.time();
      if (f.n || left <= 0) {
        if (f.verbose) ctx.err(`flock: ${f.n || !wait ? "failed to get lock" : "timeout while waiting to get lock"}\n`);
        return { stdout: "", stderr: "", code: taken };
      }
      sh.pass(Math.min(left, next));
      if (Math.min(left, next) !== Infinity) continue;
      ctx.err(
        IG.t(
          "ℹ {0} のロックは、いま動いているほかのコマンドが持っています。空くまで待ち続けるので Ctrl+C で止めました。-n なら待たずに終わり、-w 秒数 なら待つ時間を決められます。\n",
          { 0: name || on.file },
        ),
      );
      ctx.out("^C\n");
      throw Object.assign(new IG.bash.Flow("abort", 0, 130), { told: true });
    }
    tell(`getting lock took ${((sh.time() - from) / 1000 + 0.000002).toFixed(6)} seconds`);
    if (last !== "u") {
      if (mine()) Object.assign(mine(), { shared });
      else fs.locks.push({ node, on, shared, from: sh.time(), closed: Infinity, job: sh.job, jobs: [] });
    }
    // locks that have been free for long are of no use any more
    fs.locks = fs.locks.filter((l) => freeAt(l) > sh.time() - 60e3 || l.from > sh.time());
    if (!words.length) return "";
    tell(`executing ${words[0]}`);
    // the program gets the open file as well, so what it leaves behind in the background keeps the lock
    let free = 3;
    while (ctx.io.fd[free]) free++;
    const io = f.o ? ctx.io : { ...ctx.io, fd: { ...ctx.io.fd, [free]: on } };
    const lacks = (why) => (ctx.err(`flock: failed to execute ${words[0]}: ${why}\n`), 69);
    const lock = mine();
    let code;
    try {
      code = yield* sh.launch(words, io, lacks, { by: ["flock", ...argv] });
    } catch (e) {
      if (lock && !(sh.job && e instanceof IG.bash.Flow && e.kind === "endless")) lock.closed = sh.time();
      throw e;
    }
    if (lock && lock.closed === Infinity)
      Object.assign(lock, { closed: sh.time(), jobs: sh.jobs.filter((j) => !j.done && (j.fds || []).includes(on)) });
    for (const text of late) ctx.out(text);
    return { stdout: "", stderr: "", code };
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
