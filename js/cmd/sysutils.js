/* System administration commands: sudo su users/groups, processes (ps top kill ...),
 * systemd (systemctl journalctl hostnamectl timedatectl), packages (apt dpkg dnf rpm),
 * storage (df lsblk mount mkfs blkid fdisk swapon), kernel (sysctl dmesg lsmod), logging
 * (logger logrotate), cron, archives (tar gzip zip), and misc (time watch nohup ...). */
(function (IG) {
  "use strict";
  const U = IG.util;
  const VFS = IG.VFS;
  const L = IG.linux;
  const C = (IG.commands = IG.commands || {});
  const opts = (...a) => IG.cliOpts(...a);
  const out = () => IG.cliOut();
  const lines = (t) => {
    const l = String(t).split("\n");
    if (l[l.length - 1] === "") l.pop();
    return l;
  };
  const join = (l) => (l.length ? l.join("\n") + "\n" : "");
  const human = (n, si) => IG.humanSize(n, si);
  const root = (ctx) => ctx.user === "root";
  const need = (ctx, msg) => (root(ctx) ? null : { stdout: "", stderr: msg + "\n", code: 1 });
  const stamp = (t) => {
    const d = new Date(t);
    return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, "0")} ${d.toISOString().slice(11, 19)}`;
  };

  /* ================================================================ users & groups */
  C.getent = (argv, ctx) => {
    const [db, key] = argv;
    const v = ctx.vfs;
    if (!db)
      return {
        stdout: "",
        stderr: "getent: wrong number of arguments\nTry `getent --help' or `getent --usage' for more information.\n",
        code: 1,
      };
    if (db === "passwd" || db === "group") {
      const l = lines(v.read("/etc/" + db) || "");
      const sel = key ? l.filter((x) => x.split(":")[0] === key || x.split(":")[2] === key) : l;
      return { stdout: join(sel), stderr: "", code: sel.length ? 0 : 2 };
    }
    if (db === "shadow")
      return root(ctx)
        ? join(lines(v.read("/etc/shadow")).filter((x) => !key || x.startsWith(key + ":")))
        : { stdout: "", stderr: "", code: 2 };
    if (db === "hosts" || db === "ahosts") {
      if (!key)
        return v
          .read("/etc/hosts")
          .split("\n")
          .filter((l) => l.trim() && !l.startsWith("#"))
          .join("\n");
      const ip = ctx.world.resolveName(key, ctx.from);
      return ip ? `${ip.padEnd(15)} ${key}` : { stdout: "", stderr: "", code: 2 };
    }
    if (db === "services") {
      const S = {
        ssh: "22/tcp",
        http: "80/tcp",
        https: "443/tcp",
        domain: "53/tcp",
        mysql: "3306/tcp",
        postgresql: "5432/tcp",
      };
      return key
        ? S[key]
          ? `${key.padEnd(21)} ${S[key]}`
          : { stdout: "", stderr: "", code: 2 }
        : join(Object.entries(S).map(([k, x]) => `${k.padEnd(21)} ${x}`));
    }
    return {
      stdout: "",
      stderr: `Unknown database: ${db}\nTry \`getent --help' or \`getent --usage' for more information.\n`,
      code: 1,
    };
  };
  C.who = (argv, ctx) => {
    const h = ctx.host;
    const sess = ctx.shell.stack.filter((s) => s.host === h.name && !s.via);
    if (argv.includes("-b")) return `         system boot  ${IG.strftime("%F %R", h.bootAt)}`;
    if (argv.includes("-r")) return `         run-level 5  ${IG.strftime("%F %R", h.bootAt)}`;
    return join(
      sess.map(
        (s, i) =>
          `${s.user.padEnd(8)} pts/${i}        ${IG.strftime("%F %R", ctx.world.now() - 600e3)} (198.51.100.20)`,
      ),
    );
  };
  C.w = (argv, ctx) => {
    const up = C.uptime([], ctx);
    const sess = ctx.shell.stack.filter((s) => s.host === ctx.host.name && !s.via);
    return `${up}\nUSER     TTY      FROM             LOGIN@   IDLE   JCPU   PCPU WHAT\n${sess.map((s, i) => `${s.user.padEnd(8)} pts/${i}    198.51.100.20    ${IG.strftime("%R", ctx.world.now() - 600e3)}    0.00s  0.03s  0.00s w`).join("\n")}`;
  };
  C.users = (argv, ctx) =>
    ctx.shell.stack
      .filter((s) => s.host === ctx.host.name && !s.via)
      .map((s) => s.user)
      .join(" ");
  C.last = (argv, ctx) => {
    const h = ctx.host;
    const u = h.user;
    const { f, pos } = opts(argv, "nf", ["limit"]);
    const most = Number(f.n || f.limit || (argv.find((a) => /^-\d+$/.test(a)) || "").slice(1)) || Infinity;
    const all = [
      `${u.padEnd(8)} pts/0        198.51.100.20    ${IG.strftime("%a %b %e %R", ctx.world.now() - 600e3)}   still logged in`,
      `${u.padEnd(8)} pts/0        198.51.100.20    ${IG.strftime("%a %b %e %R", ctx.world.now() - 86400e3)} - ${IG.strftime("%R", ctx.world.now() - 80000e3)}  (01:46)`,
      `reboot   system boot  ${h.kernel.padEnd(16)} ${IG.strftime("%a %b %e %R", h.bootAt)}   still running`,
    ];
    const rows = all.filter((l) => !pos.length || pos.includes(l.split(" ")[0])).slice(0, most);
    return (
      rows.map((l) => l + "\n").join("") + `\nwtmp begins ${IG.strftime("%a %b %e %T %Y", h.bootAt - 30 * 86400e3)}`
    );
  };
  C.lastlog = (argv, ctx) =>
    "Username         Port     From             Latest\n" +
    Object.keys(ctx.host.users)
      .map((u) =>
        u === ctx.host.user
          ? `${u.padEnd(16)} pts/0    198.51.100.20    ${IG.strftime("%a %b %e %T +0000 %Y", ctx.world.now() - 600e3)}`
          : `${u.padEnd(16)}                            **Never logged in**`,
      )
      .join("\n");

  /* ================================================================ processes */
  function sessionProcs(ctx) {
    const h = ctx.host;
    const res = [];
    const now = ctx.world.now();
    const sh = ctx.shell;
    const line = sh.line();
    // bash -c "ps": the last command takes the place of the shell
    if (sh.interp.tail && sh.interp.tail === sh.interp.current) line.pop();
    // docker run -it: the shell is process 1 of the container, which lists it itself
    let last = ctx.inside ? 0 : h.pids.ssh || h.pids.sshd || 812;
    const jobs = sh.allJobs().filter((j) => !j.done && j.host === h.name);
    let front = false; // in front of the terminal: what the last interactive shell has started
    for (const p of line) {
      const known = (ctx.inside && p.pid === 1) || jobs.some((j) => j.pid === p.pid);
      const age = p.login || p.pts === "?" ? 600e3 : 0;
      if (!known) res.push({ pid: p.pid, ppid: last, user: p.user, cmd: p.cmd, tty: ctx.inside ? terminal(ctx) : p.pts, stat: `S${p.login || p.cmd.endsWith("[priv]") ? "s" : ""}${front && !sh.job ? "+" : ""}`, start: IG.strftime("%R", now - age), nice: p.sched ? p.sched.nice : undefined }); // prettier-ignore
      last = p.pid;
      front = front || (!!p.shell && p === line.findLast((x) => x.shell && !x.script));
    }
    for (const j of jobs)
      res.push({
        pid: j.pid,
        ppid: j.parent,
        user: j.user,
        cmd: j.proc,
        tty: ctx.inside ? terminal(ctx) : j.tty,
        stat: j.stopped ? "T" : "S",
        start: IG.strftime("%R", j.started),
      });
    return { list: res, parent: last };
  }
  // the terminal of the shell: pts/0, pts/1 … a container has its own, and none without docker exec -t
  const terminal = (ctx) =>
    !ctx.inside ? ctx.shell.pts : ctx.shell.stack.some((s) => s.inside === ctx.inside && s.tty) ? "pts/0" : "?";
  function allProcs(ctx, self = [ctx.name, ...ctx.argv].join(" ")) {
    const { list, parent } = sessionProcs(ctx);
    const sp = list.map((p) => Object.assign({ cpu: 0, mem: 0.1, vsz: 8900, rss: 5400, time: "0:00" }, p));
    const all = ctx.host.processes(
      sp.concat([
        {
          pid: ctx.pid,
          ppid: parent,
          user: ctx.user,
          cmd: self,
          tty: terminal(ctx),
          stat: terminal(ctx) === "?" ? "Rs" : ctx.shell.job ? "R" : "R+",
          nice: IG.ownSched(ctx).nice,
          start: IG.strftime("%R", ctx.world.now()),
          cpu: 0,
          mem: 0,
          vsz: 10100,
          rss: 3500,
          time: "0:00",
        },
      ]),
    );
    return all.map((p) => {
      const nice = p.nice ?? IG.schedOf(ctx.host, p.pid).nice;
      const mark = nice > 0 ? "N" : nice < 0 ? "<" : "";
      return { ...p, nice, stat: mark ? String(p.stat).replace(/^./, (c) => c + mark) : p.stat };
    });
  }
  IG.allProcs = allProcs;
  const COLS = {
    "pid": ["PID", (p) => String(p.pid), 7],
    "ppid": ["PPID", (p) => String(p.ppid), 7],
    "user": ["USER", (p) => p.user, -8],
    "uid": ["UID", (p) => p.user, -8],
    "%cpu": ["%CPU", (p) => p.cpu.toFixed(1), 4],
    "pcpu": ["%CPU", (p) => p.cpu.toFixed(1), 4],
    "%mem": ["%MEM", (p) => p.mem.toFixed(1), 4],
    "pmem": ["%MEM", (p) => p.mem.toFixed(1), 4],
    "vsz": ["VSZ", (p) => String(p.vsz), 6],
    "rss": ["RSS", (p) => String(p.rss), 5],
    "tty": ["TTY", (p) => p.tty, -8],
    "stat": ["STAT", (p) => p.stat, -4],
    "start": ["START", (p) => p.start, -5],
    "time": ["TIME", (p) => p.time.padStart(5, "0").replace(/^0(\d):/, "$1:"), 8],
    "cmd": ["CMD", (p) => p.cmd, 0],
    "command": ["COMMAND", (p) => p.cmd, 0],
    "args": ["COMMAND", (p) => p.cmd, 0],
    "comm": ["COMMAND", (p) => p.cmd.replace(/^-/, "").split(/[\s:]/)[0].split("/").pop(), -15],
    "etime": ["ELAPSED", () => "12-03:22:10", 11],
    "nice": ["NI", (p) => String(p.nice), 3],
    "ni": ["NI", (p) => String(p.nice), 3],
    "pri": ["PRI", (p) => String(19 - p.nice), 3],
  };
  C.ps = (argv, ctx) => {
    const a = argv.join(" ");
    const bsd = argv.length && !argv[0].startsWith("-");
    const f = new Set(
      (bsd
        ? argv[0]
        : argv
            .filter((x) => /^-[a-zA-Z]+$/.test(x))
            .join("")
            .replace(/-/g, "")
      ).split(""),
    );
    let procs = allProcs(ctx);
    if (ctx.inside && ctx.inside.system.applets && !ctx.inside.pkgs.has("procps")) {
      // busybox: all processes, and only -o
      const no = (text) => ({ stdout: "", stderr: `ps: ${text}\n`, code: 1 });
      const size = (kb) => (kb >= 10000 ? `${Math.round(kb / 1024)}m` : String(kb));
      const wrong = argv.find((x) => /^-/.test(x) && !/^-[oTef]+$/.test(x) && x !== "aux");
      if (wrong) return no(`unrecognized option: ${wrong.replace(/^-+/, "")}`);
      const at = argv.indexOf("-o");
      const COL = {
        pid: ["PID", (p) => String(p.pid).padStart(5)],
        ppid: ["PPID", (p) => String(p.ppid).padStart(5)],
        user: ["USER", (p) => p.user.padEnd(8)],
        time: ["TIME", () => " 0:00"],
        vsz: ["VSZ", (p) => size(p.vsz).padStart(4)],
        rss: ["RSS", (p) => size(p.rss).padStart(4)],
        stat: ["STAT", (p) => p.stat.replace("+", "").padEnd(4)],
        comm: ["COMMAND", (p) => p.cmd.split(" ")[0].split("/").pop()],
        args: ["COMMAND", (p) => p.cmd],
      };
      const cols = (at < 0 ? "pid,user,time,args" : argv[at + 1] || "").split(",");
      const bad = cols.find((c) => !COL[c]);
      if (bad !== undefined) return no(`bad -o argument '${bad}', supported arguments: ${Object.keys(COL).join(",")}`);
      const head = { pid: "PID  ", ppid: "PPID ", user: "USER    ", time: "TIME " };
      return [cols.map((c) => head[c] || COL[c][0]).join(" ")]
        .concat(procs.map((p) => cols.map((c) => COL[c][1](p)).join(" ")))
        .join("\n");
    }
    const valOf = (flag) => {
      const i = argv.indexOf(flag);
      return i >= 0 ? argv[i + 1] : (argv.find((x) => x.startsWith(flag + "=")) || "").split("=")[1];
    };
    const all = f.has("e") || f.has("A") || (bsd && (f.has("a") || f.has("x")));
    const userSel = valOf("-u") || valOf("-U") || valOf("--user");
    const pidSel = valOf("-p") || valOf("--pid");
    const cmdSel = valOf("-C");
    if (pidSel) procs = procs.filter((p) => pidSel.split(",").includes(String(p.pid)));
    else if (cmdSel) procs = procs.filter((p) => p.cmd.replace(/^-/, "").split(/[\s:]/)[0].split("/").pop() === cmdSel);
    else if (userSel) procs = procs.filter((p) => userSel.split(",").includes(p.user));
    else if (!all)
      procs = procs.filter(
        (p) => (p.tty === terminal(ctx) && p.user === ctx.user) || (p.cmd === "ps" && p.user === ctx.user),
      );
    const sort = valOf("--sort");
    if (sort) {
      const desc = sort.startsWith("-");
      const key = sort.replace(/^[-+]/, "");
      const fn = {
        "%mem": (p) => p.mem,
        "pmem": (p) => p.mem,
        "%cpu": (p) => p.cpu,
        "pcpu": (p) => p.cpu,
        "pid": (p) => p.pid,
        "rss": (p) => p.rss,
        "vsz": (p) => p.vsz,
      }[key];
      if (fn) procs.sort((x, y) => (desc ? fn(y) - fn(x) : fn(x) - fn(y)));
    }
    const custom =
      valOf("-o") ||
      valOf("--format") ||
      (argv.find((x) => /^-\w*o$/.test(x)) ? argv[argv.indexOf(argv.find((x) => /^-\w*o$/.test(x))) + 1] : null);
    let cols;
    if (custom)
      cols = custom
        .split(/[,\s]+/)
        .map((c) => {
          const [k, h] = c.split("=");
          return COLS[k] ? [h ?? COLS[k][0], COLS[k][1], COLS[k][2]] : null;
        })
        .filter(Boolean);
    else if (bsd && f.has("u"))
      cols = ["user", "pid", "%cpu", "%mem", "vsz", "rss", "tty", "stat", "start", "time", "command"].map(
        (k) => COLS[k],
      );
    else if (f.has("f"))
      cols = [
        ["UID", (p) => p.user, -8],
        ["PID", (p) => String(p.pid), 7],
        ["PPID", (p) => String(p.ppid), 7],
        ["C", () => "0", 1],
        ["STIME", (p) => p.start, -5],
        ["TTY", (p) => p.tty, -8],
        ["TIME", (p) => "00:00:" + String(p.time.split(":")[1] || "00").padStart(2, "0"), 8],
        ["CMD", (p) => p.cmd, 0],
      ];
    else if (bsd)
      cols = [
        ["PID", (p) => String(p.pid), 7],
        ["TTY", (p) => p.tty, -8],
        ["STAT", (p) => p.stat, -4],
        ["TIME", (p) => p.time, 6],
        ["COMMAND", (p) => p.cmd, 0],
      ];
    else
      cols = [
        ["PID", (p) => String(p.pid), 7],
        ["TTY", (p) => p.tty, -8],
        ["TIME", (p) => "00:00:00", 8],
        ["CMD", (p) => p.cmd.replace(/^-/, "").split(" ")[0].split("/").pop(), 0],
      ];
    // -Z / --context: each process's SELinux domain first (RHEL hosts)
    if ((f.has("Z") || /(^|\s)--context\b/.test(a)) && IG.selinux && IG.selinux.on(ctx.host))
      cols.unshift(["LABEL", (p) => IG.selinux.procLabel(p), -40]);
    if (/--no-headers?/.test(a))
      return join(
        procs.map((p) =>
          cols.map(([, fn, w]) => (w > 0 ? fn(p).padStart(w) : w < 0 ? fn(p).padEnd(-w) : fn(p))).join(" "),
        ),
      );
    const rows = [cols.map(([h, , w]) => (w > 0 ? h.padStart(w) : w < 0 ? h.padEnd(-w) : h)).join(" ")].concat(
      procs.map((p) =>
        cols.map(([, fn, w]) => (w > 0 ? fn(p).padStart(w) : w < 0 ? fn(p).padEnd(-w) : fn(p))).join(" "),
      ),
    );
    return join(rows.map((r) => r.replace(/\s+$/, "")));
  };
  function memInfo(h, procs = h.processes()) {
    const total = h.memMiB * 1024;
    const used = Math.min(
      total * 0.9,
      380000 +
        procs.reduce((s, p) => s + (p.rss || 0), 0) +
        h.extraProcs.reduce((s, p) => s + ((p.mem || 0) * total) / 100, 0),
    );
    const buff = Math.round(total * 0.28);
    return {
      total,
      used: Math.round(used),
      free: Math.round(total - used - buff),
      shared: 2048,
      buff,
      avail: Math.round(total - used),
    };
  }
  IG.memInfo = memInfo;
  C.top = (argv, ctx) => {
    const h = ctx.host;
    const procs = allProcs(ctx).sort((a, b) => b.cpu - a.cpu || b.mem - a.mem);
    const m = memInfo(h);
    const load = h.loadavg();
    const cpuSum = Math.min(100, procs.reduce((s, p) => s + p.cpu, 0) / h.cpus);
    const up = ctx.world.now() - h.bootAt;
    const head = `top - ${IG.strftime("%T", ctx.world.now())} up ${Math.floor(up / 86400e3)} days, ${String(Math.floor((up % 86400e3) / 3600e3)).padStart(2)}:${String(Math.floor((up % 3600e3) / 60e3)).padStart(2, "0")},  ${ctx.shell.stack.filter((s) => s.host === h.name).length} user,  load average: ${load.map((x) => x.toFixed(2)).join(", ")}\nTasks: ${procs.length + 96} total,   1 running, ${procs.length + 95} sleeping,   0 stopped,   0 zombie\n%Cpu(s):  ${cpuSum.toFixed(1)} us,  0.3 sy,  0.0 ni, ${Math.max(0, 99.5 - cpuSum).toFixed(1)} id,  0.1 wa,  0.0 hi,  0.0 si,  0.1 st\nMiB Mem :   ${(m.total / 1024).toFixed(1)} total,   ${(m.free / 1024).toFixed(1)} free,   ${(m.used / 1024).toFixed(1)} used,   ${(m.buff / 1024).toFixed(1)} buff/cache\nMiB Swap: ${((IG.swapKiB ? IG.swapKiB(h) : 0) / 1024).toFixed(1).padStart(8)} total, ${((IG.swapKiB ? IG.swapKiB(h) : 0) / 1024).toFixed(1).padStart(8)} free,      0.0 used.   ${(m.avail / 1024).toFixed(1)} avail Mem\n\n    PID USER      PR  NI    VIRT    RES    SHR S  %CPU  %MEM     TIME+ COMMAND\n`;
    const rows = procs
      .slice(0, argv.includes("-b") ? procs.length : 20)
      .map(
        (p) =>
          `${String(p.pid).padStart(7)} ${p.user.slice(0, 8).padEnd(8)}  ${String(20 + p.nice).padStart(2)} ${String(p.nice).padStart(3)} ${String(p.vsz).padStart(7)} ${String(p.rss).padStart(6)} ${String(Math.round(p.rss / 3)).padStart(6)} ${p.stat[0]} ${p.cpu.toFixed(1).padStart(5)} ${p.mem.toFixed(1).padStart(5)} ${("  " + p.time + ".12").slice(-9)} ${p.cmd.replace(/^-/, "").split(/\s/)[0].split("/").pop().replace(/:$/, "")}`,
      );
    const note = argv.includes("-b")
      ? ""
      : IG.t("ℹ top は対話型のため、1 回分のスナップショットを表示しました（q で終了する操作は不要です）。\n");
    return { stdout: head + rows.join("\n") + "\n", stderr: note, code: 0 };
  };
  C.htop = (argv, ctx) => {
    const r = C.top(["-b"], ctx);
    r.stderr = IG.t("ℹ htop は対話型のため、top -b 相当のスナップショットを表示しました。\n");
    return r;
  };
  const SIGS = [
    "HUP",
    "INT",
    "QUIT",
    "ILL",
    "TRAP",
    "ABRT",
    "BUS",
    "FPE",
    "KILL",
    "USR1",
    "SEGV",
    "USR2",
    "PIPE",
    "ALRM",
    "TERM",
    "STKFLT",
    "CHLD",
    "CONT",
    "STOP",
    "TSTP",
    "TTIN",
    "TTOU",
    "URG",
    "XCPU",
    "XFSZ",
    "VTALRM",
    "PROF",
    "WINCH",
    "POLL",
    "PWR",
    "SYS",
  ];
  function signal(ctx, pid, sig) {
    const h = ctx.host;
    const p = allProcs(ctx).find((x) => x.pid === pid);
    if (!p) return `(${pid}) - No such process`;
    if (ctx.user !== "root" && p.user !== ctx.user) return `(${pid}) - Operation not permitted`;
    if (pid === 1 && ctx.inside) {
      // process 1 of a container only gets the signals that it is made for, and never SIGKILL from inside
      const { server } = ctx.inside.inside.job() || {};
      const code = !/^(TERM|INT|QUIT)$/.test(sig) || !server ? null : server.ask ? server.ask(sig) : server.stops;
      if (code !== null && code !== undefined) ctx.inside.inside.end(code);
      if (sig === "HUP" && IG.servers.up(ctx.inside, "nginx")) IG.servers.nginxReload(ctx.inside);
      return null;
    }
    if (p.daemon) {
      const l = ctx.inside.listen.find((x) => x.job === p.daemon);
      if (sig === "HUP" && l && l.svc === "nginx") IG.servers.nginxReload(ctx.inside);
      else if (l && pid === p.daemon.pid && /^(TERM|INT|QUIT|KILL|HUP)$/.test(sig)) IG.servers.stop(ctx.inside, l.svc);
      return null;
    }
    if (pid === 1) return null;
    if (sig === 0 || sig === "CONT" || sig === "STOP" || sig === "WINCH" || sig === "USR1" || sig === "USR2")
      return null;
    const svc = p.svc;
    if (svc) {
      const def = L.SVC[svc] || {};
      const master = h.pids[svc] === pid;
      if (sig === "HUP" && def.reload) {
        h.log(svc, `${svc}[${pid}]: signal 1 (SIGHUP) received, reconfiguring`);
        return null;
      }
      if (!master) {
        h.log(svc, `${svc}[${h.pids[svc]}]: worker process ${pid} exited on signal ${sig === "KILL" ? 9 : 15}`);
        return null;
      }
      if (def.restart) {
        h.log(
          svc,
          `systemd[1]: ${svc}.service: Main process exited, code=killed, status=${sig === "KILL" ? "9/KILL" : "15/TERM"}`,
        );
        h.log(svc, `systemd[1]: ${svc}.service: Scheduled restart job, restart counter is at 1.`);
        h.setSvc(svc, "active");
        h.log(svc, `systemd[1]: Started ${svc}.service - ${def.desc}.`);
      } else {
        h.setSvc(svc, sig === "KILL" ? "failed" : "inactive");
        h.log(
          svc,
          `systemd[1]: ${svc}.service: ${sig === "KILL" ? "Main process exited, code=killed, status=9/KILL" : "Deactivated successfully."}`,
        );
      }
      ctx.world.reconcile();
      return null;
    }
    const idx = h.extraProcs.findIndex((x) => x.pid === pid);
    if (idx >= 0) {
      if (h.extraProcs[idx].ignoreTerm && sig === "TERM") return null;
      h.extraProcs.splice(idx, 1);
      return null;
    }
    const job = ctx.shell.allJobs().find((j) => j.pid === pid);
    if (job) {
      job.signal(sig);
      return null;
    }
    if (/bash|sshd: /.test(p.cmd)) return null;
    return null;
  }
  /** TERM, SIGTERM or 15 as "TERM"; null for no signal at all. */
  IG.signalOf = (text) => parseSig(String(text)) || null;
  IG.signalNumber = (name) => SIGS.indexOf(name) + 1;
  function parseSig(a) {
    if (!a) return "TERM";
    const s = a.replace(/^-/, "").replace(/^s\s*/, "").replace(/^SIG/i, "").toUpperCase();
    if (/^\d+$/.test(s)) return Number(s) === 0 ? 0 : SIGS[Number(s) - 1] || null;
    return SIGS.includes(s) ? s : null;
  }
  // chroot /host in the container of `oc debug node/…` and `kubectl debug node/…`: a shell on the node itself
  C.chroot = function* (argv, ctx) {
    const say = (text, code) => ({ stdout: "", stderr: `chroot: ${text}\n`, code });
    const [dir, ...words] = argv.filter(
      (a, i) => !(a[0] === "-" && i < argv.length - 1 && !argv[i + 1].startsWith("/")),
    );
    if (!dir) return say("missing operand\nTry 'chroot --help' for more information.", 125);
    if (!ctx.root) return say(`cannot change root directory to '${dir}': Operation not permitted`, 125);
    const at = ctx.resolve(dir);
    if (!ctx.vfs.isDir(at)) return say(`cannot change root directory to '${dir}': No such file or directory`, 125);
    const m = ctx.inside && ctx.inside.vfs.nodes.on(ctx.vfs.real(at) || at);
    if (!m || !m.host || m.src !== "/") {
      const shell = words[0] || "/bin/bash";
      return say(`failed to run command '${shell}': No such file or directory`, 127);
    }
    const sh = ctx.shell;
    sh.enter({ host: m.host.name, machine: m.host, user: "root", cwd: "/", prev: undefined, via: "chroot" });
    if (!words.length || IG.inside.isShell(words)) return "";
    try {
      return { stdout: "", stderr: "", code: yield* sh.invoking(words, ctx.io) };
    } finally {
      sh.leave();
    }
  };
  C.kill = (argv, ctx) => {
    const o = out();
    if (argv[0] === "-l" || argv[0] === "-L")
      return join(
        SIGS.map((s, i) => `${String(i + 1).padStart(2)}) SIG${s}`).reduce(
          (acc, x, i) => (i % 5 ? ((acc[acc.length - 1] += "\t" + x), acc) : acc.concat(x)),
          [],
        ),
      );
    let sig = "TERM";
    const pids = [];
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (a === "-s" || a === "-n") {
        sig = parseSig(argv[++i]);
        continue;
      }
      if ((/^-/.test(a) && !/^-\d+$/.test(a)) || (/^-\d+$/.test(a) && i === 0 && argv.length > 1)) {
        sig = parseSig(a);
        if (sig === null) {
          o.e(`bash: kill: ${a.slice(1)}: invalid signal specification`);
          return o.r();
        }
        continue;
      }
      pids.push(a);
    }
    if (!pids.length) {
      o.e("kill: usage: kill [-s sigspec | -n signum | -sigspec] pid | jobspec ... or kill -l [sigspec]", 2);
      return o.r();
    }
    for (const p of pids) {
      if (p.startsWith("%")) {
        const j = ctx.shell.findJob(p);
        if (j) j.signal(sig);
        else o.e(`bash: kill: ${p}: no such job`);
        continue;
      }
      if (!/^-?\d+$/.test(p)) {
        o.e(`bash: kill: ${p}: arguments must be process or job IDs`);
        continue;
      }
      const err = signal(ctx, Number(p), sig);
      if (err) o.e(`bash: kill: ${err}`);
    }
    return o.r();
  };
  const procName = (p) => p.cmd.replace(/^-/, "").split(/[\s:]/)[0].split("/").pop();
  // null when the pattern is not a valid regular expression
  function matchProcs(ctx, pattern, full, user, exact) {
    let re;
    try {
      const src = IG.posixRe(pattern.replace(/^(\^?)\*/, "$1\\*"), true);
      re = new RegExp(exact ? `^(?:${src})$` : src);
    } catch (e) {
      return null;
    }
    return allProcs(ctx, "__self__").filter(
      (p) => p.cmd !== "__self__" && (!user || p.user === user) && re.test(full ? p.cmd : procName(p).slice(0, 15)), // the kernel keeps 15 letters of a name
    );
  }
  const badRegex = (cmd, pattern) => ({
    stdout: "",
    stderr: `${cmd}: ${pattern.endsWith("\\") ? "Trailing backslash" : "Invalid regular expression"}\n`,
    code: 2,
  });
  C.pgrep = (argv, ctx) => {
    const { f, pos } = opts(argv, "u", ["signal"]);
    if (!pos[0])
      return {
        stdout: "",
        stderr: "pgrep: no matching criteria specified\nTry `pgrep --help' for more information.\n",
        code: 2,
      };
    const ps = matchProcs(ctx, pos[0], f.f, f.u, f.x);
    if (!ps) return badRegex("pgrep", pos[0]);
    return {
      stdout: f.c
        ? ps.length + "\n"
        : join(ps.map((p) => (f.a ? `${p.pid} ${p.cmd}` : f.l ? `${p.pid} ${procName(p)}` : String(p.pid)))),
      stderr: "",
      code: ps.length ? 0 : 1,
    };
  };
  C.pidof = (argv, ctx) => {
    const names = argv.filter((a) => !a.startsWith("-"));
    const ps = allProcs(ctx, "__self__").filter((p) => p.cmd !== "__self__" && names.includes(procName(p)));
    return {
      stdout: ps.length
        ? ps
            .map((p) => p.pid)
            .reverse()
            .join(" ") + "\n"
        : "",
      stderr: "",
      code: ps.length ? 0 : 1,
    };
  };
  C.pkill = (argv, ctx) => {
    const sigArg = argv.find((a) => /^-(\d+|[A-Z]+)$/.test(a) || /^--signal=/.test(a));
    const sig = parseSig(sigArg ? sigArg.replace("--signal=", "") : null);
    const { f, pos } = opts(
      argv.filter((a) => a !== sigArg),
      "u",
    );
    if (!pos[0])
      return {
        stdout: "",
        stderr: "pkill: no matching criteria specified\nTry `pkill --help' for more information.\n",
        code: 2,
      };
    const ps = matchProcs(ctx, pos[0], f.f, f.u, f.x);
    if (!ps) return badRegex("pkill", pos[0]);
    const o = out();
    for (const p of ps) {
      const e = signal(ctx, p.pid, sig);
      if (e) o.e(`pkill: killing pid ${p.pid} failed: Operation not permitted`);
    }
    if (!ps.length) o.code = 1;
    return o.r();
  };
  C.killall = (argv, ctx) => {
    const sigArg = argv.find((a) => /^-(\d+|[A-Z]+)$/.test(a));
    const sig = parseSig(sigArg || null);
    const names = argv.filter((a) => !a.startsWith("-"));
    const o = out();
    for (const n of names) {
      const ps = matchProcs(ctx, n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), false, null, true);
      if (!ps.length) {
        o.e(`${n}: no process found`);
        continue;
      }
      for (const p of ps) {
        const e = signal(ctx, p.pid, sig);
        if (e) o.e(`${n}(${p.pid}): Operation not permitted`);
      }
    }
    return o.r();
  };
  C.pstree = (argv, ctx) => {
    const ps = allProcs(ctx);
    const name = (p) =>
      p.cmd.replace(/^-/, "").split(/[\s:]/)[0].split("/").pop() + (argv.includes("-p") ? `(${p.pid})` : "");
    const kids = (pid) => ps.filter((p) => p.ppid === pid && p.pid !== pid);
    const outl = [];
    const walk = (p, pre, last, top) => {
      const label = name(p);
      outl.push(top ? label : pre + (last ? "└─" : "├─") + label);
      const k = kids(p.pid);
      k.forEach((c, i) => walk(c, top ? "" : pre + (last ? "  " : "│ "), i === k.length - 1, false));
    };
    const rootp = ps.find((p) => p.pid === 1);
    walk(rootp, "", true, true);
    return join(outl);
  };
  C.watch = (argv, ctx) => {
    let i = 0,
      every = 2,
      title = true;
    for (; argv[i] && argv[i].startsWith("-"); i++) {
      const [, value] = /^(?:-\w*n|--interval=?)(.*)$/.exec(argv[i]) || [];
      if (value !== undefined) every = Number(value || argv[++i]);
      else if (/^(-\w*t|--no-title)/.test(argv[i])) title = false;
    }
    if (!(every >= 0)) return { stdout: "", stderr: `watch: failed to parse argument: '${argv[i - 1]}'\n`, code: 1 };
    const n = Math.max(0.1, every).toFixed(1);
    const cmd = argv.slice(i).join(" ");
    if (!cmd) return { stdout: "", stderr: "Usage:\n watch [options] command\n", code: 1 };
    const r = ctx.shell.runLine(cmd);
    return {
      stdout:
        (title
          ? `Every ${n}s: ${cmd}${" ".repeat(Math.max(1, 60 - cmd.length))}${ctx.host.hostname}: ${IG.strftime("%a %b %e %T %Y", ctx.world.now(), IG.zoneFor(ctx, ctx.world.now()))}\n\n`
          : "") + `${r.out}\n`,
      stderr: IG.t(
        "ℹ watch は画面を更新し続けるコマンドです。シミュレータでは 1 回分を表示しました（もう一度実行すると最新状態になります）。\n",
      ),
      code: 0,
    };
  };
  C.time = function* (argv, ctx) {
    const from = ctx.shell.time();
    const no = IG.notStarted(ctx, `time: cannot run ${argv[0]}`);
    const code = argv.length ? yield* ctx.shell.launch(argv, ctx.io, no, { by: ["time", ...argv] }) : 0;
    return { stdout: "", stderr: ctx.shell.timing(ctx.shell.time() - from), code };
  };
  C.lsof = (argv, ctx) => {
    const h = ctx.host;
    const { f, pos } = opts(argv, "iuptc", []);
    let socks = h.sockets();
    const header = "COMMAND    PID     USER   FD   TYPE DEVICE SIZE/OFF NODE NAME";
    if (f.i !== undefined || argv.some((a) => a.startsWith("-i"))) {
      const spec = argv.find((a) => a.startsWith("-i")).slice(2) || (typeof f.i === "string" ? f.i : "");
      const port = (spec.match(/:(\d+)/) || [])[1];
      if (port) socks = socks.filter((s) => String(s.port) === port);
      if (!root(ctx)) socks = socks.filter((s) => s.job && s.job.user === ctx.user);
      const rows = socks.map(
        (s) =>
          `${s.proc.slice(0, 9).padEnd(9)} ${String(s.pid).padStart(5)} ${(s.job ? s.job.user : "root").slice(0, 8).padStart(8)}    6u  IPv${s.proto === "tcp6" ? 6 : 4} ${String(20000 + s.port).padStart(6)}      0t0  ${s.proto.startsWith("udp") ? "UDP" : "TCP"} ${s.addr === "0.0.0.0" ? "*" : s.addr}:${s.port}${s.proto.startsWith("udp") ? "" : " (LISTEN)"}`,
      );
      return { stdout: rows.length ? join([header].concat(rows)) : "", stderr: "", code: rows.length ? 0 : 1 };
    }
    if (pos[0]) {
      const p = ctx.resolve(pos[0]);
      const n = ctx.vfs.node(p);
      if (!n) return { stdout: "", stderr: `lsof: status error on ${pos[0]}: No such file or directory\n`, code: 1 };
      const holders = /\/var\/log\/(syslog|auth\.log|messages|kern\.log)/.test(p)
        ? [["rsyslogd", h.pids.rsyslog || 701, "syslog"]]
        : /nginx\/(access|error)\.log/.test(p)
          ? [["nginx", h.pids.nginx || 813, "root"]]
          : /\/var\/log\/app\//.test(p)
            ? [["app", 2210, "root"]]
            : [];
      if (!holders.length) return { stdout: "", stderr: "", code: 1 };
      return join(
        [header].concat(
          holders.map(
            ([c, pid, u]) =>
              `${c.padEnd(9)} ${String(pid).padStart(5)} ${u.padStart(8)}    7w   REG  259,1 ${String(ctx.vfs.fileSize(n)).padStart(8)} ${100000 + (U.hash(p) % 900000)} ${p}`,
          ),
        ),
      );
    }
    return join(
      [header].concat(
        allProcs(ctx, "lsof")
          .slice(0, 30)
          .map(
            (p) =>
              `${p.cmd.replace(/^-/, "").split(/[\s:]/)[0].split("/").pop().slice(0, 9).padEnd(9)} ${String(p.pid).padStart(5)} ${p.user.padStart(8)}  cwd    DIR  259,1     4096    2 /`,
          ),
      ),
    );
  };
  C.fuser = (argv, ctx) => {
    const t = argv.filter((a) => !a.startsWith("-"))[0] || "";
    const m = t.match(/^(\d+)\/(tcp|udp)$/);
    if (m) {
      const s = ctx.host.sockets().find((x) => String(x.port) === m[1]);
      return s ? { stdout: ` ${s.pid}\n`, stderr: `${t}:`, code: 0 } : { stdout: "", stderr: "", code: 1 };
    }
    return { stdout: "", stderr: "", code: 1 };
  };

  /* ================================================================ memory / cpu / kernel */
  /* Files of /proc that tell the state of the moment: the same figures as free, uptime and mount. */
  IG.linux.PROC = {
    "/proc/cmdline": (h) =>
      `BOOT_IMAGE=/boot/vmlinuz-${h.kernel} root=PARTUUID=${U.hex("root" + h.name, 8)}-01 ro console=tty1 console=ttyS0 nvme_core.io_timeout=4294967295 panic=-1\n`,
    "/proc/loadavg": (h) => {
      const n = h.processes().length;
      const load = h.loadavg().map((x) => x.toFixed(2));
      return `${load.join(" ")} 1/${n + 96} ${4300 + n}\n`;
    },
    "/proc/meminfo": (h) => {
      const m = memInfo(h);
      const swap = IG.swapKiB ? IG.swapKiB(h) : 0;
      const buffers = Math.round(m.buff * 0.11);
      const rows = {
        MemTotal: m.total,
        MemFree: m.free,
        MemAvailable: m.avail,
        Buffers: buffers,
        Cached: m.buff - buffers,
        SwapCached: 0,
        SwapTotal: swap,
        SwapFree: swap,
        Dirty: 84,
        Writeback: 0,
        Shmem: m.shared,
      };
      return join(Object.entries(rows).map(([k, v]) => `${(k + ":").padEnd(16)}${String(v).padStart(8)} kB`));
    },
    "/proc/sys/kernel/random/uuid": () => U.uuid() + "\n",
    "/proc/mounts": (h) =>
      join((IG.mounts ? IG.mounts(h) : []).map((m) => `${m.src} ${m.target} ${m.type} ${m.opts} 0 0`)),
    "/proc/uptime": (h) => {
      const s = (h.vfs.clock() - h.bootAt) / 1000;
      return `${s.toFixed(2)} ${(s * h.cpus * 0.98).toFixed(2)}\n`;
    },
  };
  C.free = (argv, ctx) => {
    const m = memInfo(ctx.host);
    const sw = IG.swapKiB ? IG.swapKiB(ctx.host) : 0;
    const k = argv.join(" ");
    const fmt = (v) =>
      /-h|--human/.test(k)
        ? human(v * 1024)
            .replace(/([KMGT])$/, "$1i")
            .replace(/^(\d+)$/, "$1B")
        : /-g/.test(k)
          ? String(Math.floor(v / 1048576))
          : /-m|--mega/.test(k)
            ? String(Math.floor(v / 1024))
            : /-b/.test(k)
              ? String(v * 1024)
              : String(v);
    const rows = [
      ["", "total", "used", "free", "shared", "buff/cache", "available"],
      ["Mem:", fmt(m.total), fmt(m.used), fmt(m.free), fmt(m.shared), fmt(m.buff), fmt(m.avail)],
      ["Swap:", fmt(sw), fmt(0), fmt(sw)],
    ];
    if (/-t/.test(k)) rows.push(["Total:", fmt(m.total), fmt(m.used), fmt(m.free)]);
    const w = [IG.isBusybox(ctx) ? 7 : 8, 12, 12, 12, 12, 12, 12];
    return join(
      rows.map((r) =>
        r
          .map((c, i) => (i === 0 ? c.padEnd(w[0]) : c.padStart(w[i])))
          .join("")
          .replace(/\s+$/, ""),
      ),
    );
  };
  C.vmstat = (argv, ctx) => {
    const m = memInfo(ctx.host);
    const n = Math.min(10, Number(argv.filter((a) => /^\d+$/.test(a))[1] || 1));
    const row = () =>
      ` 0  0      0 ${String(m.free).padStart(6)} ${String(Math.round(m.buff * 0.1)).padStart(6)} ${String(Math.round(m.buff * 0.9)).padStart(6)}    0    0     2     9   52  101  1  0 99  0  0`;
    return `procs -----------memory---------- ---swap-- -----io---- -system-- ------cpu-----\n r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st\n${Array.from({ length: n }, row).join("\n")}`;
  };
  C.iostat = (argv, ctx) =>
    `Linux ${ctx.host.kernel} (${ctx.host.hostname}) \t${IG.strftime("%m/%d/%Y", ctx.world.now())} \t_x86_64_\t(${ctx.host.cpus} CPU)\n\navg-cpu:  %user   %nice %system %iowait  %steal   %idle\n           0.94    0.00    0.31    0.05    0.02   98.68\n\nDevice             tps    kB_read/s    kB_wrtn/s    kB_dscd/s    kB_read    kB_wrtn    kB_dscd\nnvme0n1           3.12        21.40        48.77         0.00    2310421    5263022          0`;
  C.mpstat = (argv, ctx) =>
    `Linux ${ctx.host.kernel} (${ctx.host.hostname}) \t${IG.strftime("%m/%d/%Y", ctx.world.now())} \t_x86_64_\t(${ctx.host.cpus} CPU)\n\n${IG.strftime("%T", ctx.world.now())}     CPU    %usr   %nice    %sys %iowait    %irq   %soft  %steal  %guest  %gnice   %idle\n${IG.strftime("%T", ctx.world.now())}     all    0.94    0.00    0.31    0.05    0.00    0.02    0.02    0.00    0.00   98.66`;
  C.lscpu = (argv, ctx) =>
    `Architecture:            x86_64\n  CPU op-mode(s):        32-bit, 64-bit\n  Address sizes:         46 bits physical, 48 bits virtual\n  Byte Order:            Little Endian\nCPU(s):                  ${ctx.host.cpus}\n  On-line CPU(s) list:   0-${ctx.host.cpus - 1}\nVendor ID:               GenuineIntel\n  Model name:            Intel(R) Xeon(R) Platinum 8259CL CPU @ 2.50GHz\n    CPU family:          6\n    Model:               85\n    Thread(s) per core:  2\n    Core(s) per socket:  ${ctx.host.cpus / 2 || 1}\n    Socket(s):           1\nVirtualization features: \n  Hypervisor vendor:     KVM\n  Virtualization type:   full\nCaches (sum of all):     \n  L1d:                   32 KiB (1 instance)\n  L2:                    1 MiB (1 instance)\n  L3:                    35.8 MiB (1 instance)`;
  C.sysctl = (argv, ctx) => {
    const h = ctx.host;
    const o = out();
    const sync = (k, v) => {
      h.sysctl[k] = v;
      const p = "/proc/sys/" + k.replace(/\./g, "/");
      if (ctx.vfs.exists(p)) ctx.vfs.write(p, v + "\n");
    };
    if (argv.includes("-a") || argv.includes("--all") || !argv.length)
      return join(
        Object.entries(h.sysctl)
          .sort()
          .map(([k, v]) => `${k} = ${v}`),
      );
    if (argv.includes("-p") || argv.includes("--load") || argv.includes("--system")) {
      if (!root(ctx))
        return { stdout: "", stderr: `sysctl: permission denied on key "${Object.keys(h.sysctl)[0]}"\n`, code: 255 };
      const files = argv.includes("--system")
        ? ["/etc/sysctl.conf", ...ctx.vfs.walk("/etc/sysctl.d").filter((x) => x.endsWith(".conf"))]
        : [
            argv[argv.indexOf("-p") + 1] && !argv[argv.indexOf("-p") + 1].startsWith("-")
              ? argv[argv.indexOf("-p") + 1]
              : "/etc/sysctl.conf",
          ];
      for (const fp of files)
        for (const l of lines(ctx.vfs.read(ctx.resolve(fp)) || "")) {
          const m = l.match(/^\s*([\w.]+)\s*=\s*(.*)$/);
          if (m) {
            sync(m[1], m[2].trim());
            o.o(`${m[1]} = ${m[2].trim()}\n`);
          }
        }
      return o.r();
    }
    for (const a of argv.filter((x) => x !== "-w" && x !== "-n" && x !== "-q")) {
      const m = a.match(/^([\w.]+)=(.*)$/);
      if (m) {
        if (!root(ctx)) {
          o.e(`sysctl: permission denied on key "${m[1]}"`, 255);
          continue;
        }
        if (!(m[1] in h.sysctl)) {
          o.e(`sysctl: cannot stat /proc/sys/${m[1].replace(/\./g, "/")}: No such file or directory`, 255);
          continue;
        }
        sync(m[1], m[2]);
        if (!argv.includes("-q")) o.o(`${m[1]} = ${m[2]}\n`);
        continue;
      }
      if (!(a in h.sysctl)) {
        o.e(`sysctl: cannot stat /proc/sys/${a.replace(/\./g, "/")}: No such file or directory`, 255);
        continue;
      }
      o.o(argv.includes("-n") ? h.sysctl[a] + "\n" : `${a} = ${h.sysctl[a]}\n`);
    }
    return o.r();
  };
  C.dmesg = (argv, ctx) => {
    const h = ctx.host;
    if (!root(ctx) && h.os === "ubuntu")
      return { stdout: "", stderr: "dmesg: read kernel buffer failed: Operation not permitted\n", code: 1 };
    /** @type {any[]} */
    const base = [
      [0.0, h.kernelVersion()],
      [
        0.0,
        `Command line: BOOT_IMAGE=/boot/vmlinuz-${h.kernel} root=PARTUUID=8d6b5a4e-01 ro console=tty1 console=ttyS0 nvme_core.io_timeout=4294967295 panic=-1`,
      ],
      [0.12, `Memory: ${h.memMiB * 1024 - 210000}K/${h.memMiB * 1024}K available`],
      [1.84, "nvme nvme0: 2/0/0 default/read/poll queues"],
      [1.9, " nvme0n1: p1 p14 p15"],
      [3.2, "EXT4-fs (nvme0n1p1): mounted filesystem with ordered data mode. Quota mode: none."],
      [6.4, "ena 0000:00:05.0 eth0: renamed from ens5"],
    ].concat(h.kmsg || []);
    const f = argv.join(" ");
    return join(
      base
        .filter(([, m]) => !/-l\s*err/.test(f) || /error|fail|oom|killed/i.test(m))
        .map(([t, m]) =>
          /-T/.test(f)
            ? `[${IG.strftime("%a %b %e %T %Y", h.bootAt + t * 1000)}] ${m}`
            : `[${t.toFixed(6).padStart(12)}] ${m}`,
        ),
    );
  };
  C.lsmod = () =>
    "Module                  Size  Used by\ntls                   151552  0\nnf_conntrack          196608  2 nf_nat,xt_conntrack\nbr_netfilter           32768  0\noverlay               192512  0\nena                   147456  0\nnvme                   61440  2\nnvme_core             208896  3 nvme";
  C.modprobe = (argv, ctx) =>
    need(
      ctx,
      "modprobe: ERROR: could not insert '" +
        (argv.filter((a) => !a.startsWith("-"))[0] || "") +
        "': Operation not permitted",
    ) || "";

  /* storage (df lsblk mount mkfs lvm swap ...) lives in storage.js */

  /* ================================================================ systemd */
  function unitPath(h, s) {
    for (const d of ["/etc/systemd/system/", h.os === "ubuntu" ? "/lib/systemd/system/" : "/usr/lib/systemd/system/"])
      if (h.vfs.exists(d + s + ".service")) return d + s + ".service";
    return null;
  }
  function unitInfo(h, s) {
    const p = unitPath(h, s);
    const txt = p ? h.vfs.read(p) : "";
    const get = (k) => ((txt.match(new RegExp(`^${k}=(.*)$`, "m")) || [])[1] || "").trim();
    return {
      path: p,
      desc: get("Description") || (L.SVC[s] || {}).desc || s,
      exec: get("ExecStart"),
      type: get("Type"),
      user: get("User"),
      restart: get("Restart"),
      text: txt,
      mtime: p ? h.vfs.node(p).mtime : 0,
    };
  }
  function changedOnDisk(h, s) {
    const i = unitInfo(h, s);
    h.unitLoaded = h.unitLoaded || {};
    return h.unitLoaded[s] !== undefined && i.mtime > h.unitLoaded[s];
  }
  function startService(ctx, h, s, verb) {
    const info = unitInfo(h, s);
    h.unitLoaded = h.unitLoaded || {};
    if (h.unitLoaded[s] === undefined) h.unitLoaded[s] = info.mtime;
    // custom unit: check ExecStart target
    if (!(s in L.SVC) && info.exec) {
      const bin = info.exec.replace(/^[-@+!]+/, "").split(/\s+/)[0];
      if (!h.vfs.exists(bin)) {
        h.setSvc(s, "failed");
        h.log(s, `systemd[1]: ${s}.service: Failed to locate executable ${bin}: No such file or directory`);
        h.log(s, `systemd[1]: ${s}.service: Failed at step EXEC spawning ${bin}: No such file or directory`);
        h.log(s, `systemd[1]: ${s}.service: Main process exited, code=exited, status=203/EXEC`);
        h.log(s, `systemd[1]: ${s}.service: Failed with result 'exit-code'.`);
        return `Job for ${s}.service failed because the control process exited with error code.`;
      }
      if (!(h.vfs.node(bin).mode & 0o111)) {
        h.setSvc(s, "failed");
        h.log(s, `systemd[1]: ${s}.service: Failed to execute ${bin}: Permission denied`);
        h.log(s, `systemd[1]: ${s}.service: Main process exited, code=exited, status=203/EXEC`);
        return `Job for ${s}.service failed because the control process exited with error code.`;
      }
      h.extraProcs = h.extraProcs.filter((p) => p.svcCustom !== s);
      const pid = 3000 + (U.hash(s + ctx.world.now()) % 900);
      h.pids[s] = pid;
      h.extraProcs.push({
        pid,
        ppid: 1,
        user: info.user || "root",
        cmd: info.exec.replace(/^[-@+!]+/, ""),
        cpu: 0,
        mem: 0.2,
        stat: "Ss",
        svc: s,
        svcCustom: s,
      });
    }
    const err = svcCheck(h, s) || pgCheck(h, s);
    if (err) {
      h.setSvc(s, "failed");
      for (const l of err) h.log(s, `${s}[${2400 + (U.hash(l) % 99)}]: ${l}`);
      h.log(s, `systemd[1]: ${s}.service: Control process exited, code=exited, status=1/FAILURE`);
      h.log(s, `systemd[1]: ${s}.service: Failed with result 'exit-code'.`);
      h.log(s, `systemd[1]: Failed to start ${s}.service - ${info.desc}.`);
      ctx.world.emit(`${h.hostname}: ${s} failed to ${verb}`, "WARN");
      return `Job for ${s}.service failed because the control process exited with error code.`;
    }
    h.log(s, `systemd[1]: Starting ${s}.service - ${info.desc}...`);
    h.setSvc(s, "active");
    h.log(s, `systemd[1]: Started ${s}.service - ${info.desc}.`);
    ctx.world.emit(`${h.hostname}: systemctl ${verb} ${s}`);
    return null;
  }
  // why a service would fail to start: the mission's own check, nginx's configuration, or SELinux
  // refusing the port it listens on (each line goes to its journal)
  function svcCheck(h, s) {
    const err = h.checks[s] ? h.checks[s](h) : s === "nginx" && !h.web ? nginxCheck(h) : null;
    if (err) return err;
    const def = L.SVC[s];
    if (IG.selinux && h.os === "rhel" && def && def.ports && def.ports[0]) {
      const port = h.webPort(s) || def.ports[0].port;
      if (!IG.selinux.canBind(h, s, port)) {
        if (s === "httpd")
          return [
            `(13)Permission denied: AH00072: make_sock: could not bind to address [::]:${port}`,
            `(13)Permission denied: AH00072: make_sock: could not bind to address 0.0.0.0:${port}`,
            "no listening sockets available, shutting down",
            "AH00015: Unable to open logs",
          ];
        if (s === "nginx") return [`[emerg] bind() to 0.0.0.0:${port} failed (13: Permission denied)`];
        if (s === "sshd")
          return [
            `error: Bind to port ${port} on 0.0.0.0 failed: Permission denied.`,
            "fatal: Cannot bind any address.",
          ];
        return [`could not bind IPv4 address "0.0.0.0": Permission denied`];
      }
    }
    return null;
  }
  // PostgreSQL does not start with a pg_hba.conf it cannot read
  function pgCheck(h, s) {
    if (s !== "postgresql" || !IG.pg) return null;
    const text = h.vfs.read(IG.pg.paths(h).hba);
    if (text == null) return null;
    const r = IG.pg.parseHba(text);
    return r.error
      ? [`LOG:  ${r.error}`, "FATAL:  could not load pg_hba.conf", "LOG:  database system is shut down"]
      : null;
  }
  function nginxCheck(h) {
    const files = IG.nginx.files(h).filter((p) => !p.endsWith("mime.types"));
    for (const p of files) {
      // statement tokenizer: words up to ';' '{' or '}', tracking line numbers and block nesting
      const txt = h.vfs.read(p).replace(/#[^\n]*/g, "");
      const stack = [];
      let buf = "",
        line = 1,
        startLine = 1;
      for (let i = 0; i < txt.length; i++) {
        const c = txt[i];
        if (c === "\n") line++;
        if (c !== ";" && c !== "{" && c !== "}") {
          if (!buf.trim()) startLine = line;
          buf += c;
          continue;
        }
        const words = buf.trim().split(/\s+/).filter(Boolean);
        buf = "";
        if (c === "}") {
          if (words.length) return [`nginx: [emerg] directive "${words[0]}" is not terminated by ";" in ${p}:${line}`];
          if (!stack.length) return [`nginx: [emerg] unexpected "}" in ${p}:${line}`];
          stack.pop();
          continue;
        }
        if (!words.length) {
          if (c === "{") return [`nginx: [emerg] unexpected "{" in ${p}:${line}`];
          continue;
        }
        const inTypes = stack[stack.length - 1] === "types";
        if (!inTypes && !NGINX_DIRECTIVES.has(words[0]))
          return [`nginx: [emerg] unknown directive "${words[0]}" in ${p}:${startLine}`];
        if (!inTypes && words[0] === "listen" && !/^(\[?[\d.:\]*]*:)?\d+$/.test(words[1] || ""))
          return [`nginx: [emerg] invalid port in "${words[1] || ""}" of the "listen" directive in ${p}:${startLine}`];
        if (c === "{") stack.push(words[0]);
      }
      if (buf.trim()) return [`nginx: [emerg] unexpected end of file, expecting ";" or "}" in ${p}:${line}`];
      if (stack.length) return [`nginx: [emerg] unexpected end of file, expecting "}" in ${p}:${line}`];
    }
    const ports = new Set();
    for (const p of files)
      for (const m of (h.vfs.read(p) || "").matchAll(/^\s*listen\s+(\d+)/gm)) ports.add(Number(m[1]));
    for (const port of ports) {
      const other = h.sockets().find((s) => s.port === port && s.svc !== "nginx");
      if (other) return [`nginx: [emerg] bind() to 0.0.0.0:${port} failed (98: Address already in use)`];
    }
    return null;
  }
  IG.nginx.check = nginxCheck;
  const NGINX_DIRECTIVES = new Set(
    "user worker_processes pid include events worker_connections http sendfile tcp_nopush types_hash_max_size default_type access_log error_log gzip server listen server_name root index location try_files return proxy_pass proxy_set_header add_header types upstream keepalive_timeout client_max_body_size ssl_certificate ssl_certificate_key ssl_protocols rewrite alias autoindex deny allow expires charset log_format server_tokens limit_req proxy_read_timeout fastcgi_pass error_page if set ssl_ciphers proxy_http_version".split(
      " ",
    ),
  );
  /** A line of the journal with its time in the zone of the command (the journal is kept in UTC). */
  function local(ctx, line) {
    const t = U.stampTime(line, ctx.world.now());
    const zone = IG.zoneFor(ctx, t || 0);
    return isNaN(t) || !zone.off ? line : IG.strftime("%b %d %T", t, zone) + line.replace(/^\w{3} +\d+ [\d:]{8}/, "");
  }
  // a time span as systemd writes it: 5s, 4min 10s, 12min, 3h 12min, 9h, 5 days, 1 week 5 days
  function spanText(ms) {
    const t = Math.max(0, Math.round(ms / 1000));
    const many = (n, word) => (n ? ` ${n} ${word}${n > 1 ? "s" : ""}` : "");
    const d = Math.floor(t / 86400);
    if (d >= 30) return (many(Math.floor(d / 30), "month") + many(d % 30, "day")).trim();
    if (d >= 7) return (many(Math.floor(d / 7), "week") + many(d % 7, "day")).trim();
    if (d >= 2) return `${d} days`;
    if (t >= 25 * 3600) return `1 day ${Math.floor(t / 3600) - 24}h`;
    if (t >= 6 * 3600) return `${Math.floor(t / 3600)}h`;
    if (t >= 3600) return `${Math.floor(t / 3600)}h ${Math.floor((t % 3600) / 60)}min`;
    if (t >= 300) return `${Math.floor(t / 60)}min`;
    if (t >= 60) return `${Math.floor(t / 60)}min ${t % 60}s`;
    return `${t}s`;
  }
  const agoText = (ms) => `${spanText(ms)} ago`;
  /** systemctl list-timers: the server's two daily timers, at their next and last times */
  // the timers of a server: the time of the day they run at
  const timers = (h) => [
    { at: 0, unit: "logrotate" },
    { at: (6 * 60 + 41) * 60e3 + 12e3, unit: h.os === "rhel" ? "dnf-makecache" : "apt-daily-upgrade" },
  ];
  function timersTable(h, now, zone) {
    const day = (t) => IG.strftime("%a %F %T %Z", t, zone(t));
    const rows = timers(h)
      .map(({ at, unit }) => {
        const next = now - ((now - at) % 86400e3) + 86400e3;
        return { next, unit };
      })
      .sort((a, b) => a.next - b.next)
      .map(({ next, unit }) => [
        day(next),
        `${spanText(next - now)} left`,
        day(next - 86400e3),
        agoText(now - next + 86400e3),
        `${unit}.timer`,
        `${unit}.service`,
      ]);
    const all = [["NEXT", "LEFT", "LAST", "PASSED", "UNIT", "ACTIVATES"], ...rows];
    const wide = all[0].map((_, i) => Math.max(...all.map((r) => r[i].length)));
    return (
      all.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(wide[i]))).join(" ")).join("\n") +
      "\n\n2 timers listed.\nPass --all to see loaded but inactive timers, too."
    );
  }
  function svcStatus(ctx, h, s) {
    const st = h.svcState(s);
    const info = unitInfo(h, s);
    const def = L.SVC[s] || {};
    const enabled = h.enabled[s] !== false;
    const lines2 = [];
    const dot = st === "active" ? "●" : st === "failed" ? "×" : "○";
    lines2.push(`${dot} ${s}.service - ${info.desc}`);
    lines2.push(
      `     Loaded: ${h.masked.has(s) ? "masked (Reason: Unit " + s + ".service is masked.)" : `loaded (${info.path || "/lib/systemd/system/" + s + ".service"}; ${enabled ? "enabled" : "disabled"}; vendor preset: enabled)`}`,
    );
    // a state from before the mission began at the service's last line in the journal
    const told = U.stampTime((h.journal[s] || []).slice(-1)[0] || "", ctx.world.now());
    const t0 = (h.since || {})[s] ?? (st === "active" ? h.bootAt + 2000 : told || h.bornAt - 240e3);
    const since = `${IG.strftime("%a %F %T %Z", t0, IG.zoneFor(ctx, t0))}; ${agoText(ctx.world.now() - t0)}`;
    lines2.push(
      `     Active: ${st === "active" ? `active (running) since ${since}` : st === "failed" ? `failed (Result: exit-code) since ${since}` : `inactive (dead)${h.journal[s] || (h.since || {})[s] ? " since " + since : ""}`}`,
    );
    if (st === "active" && !def.oneshot) {
      const procs = h.processes().filter((p) => p.svc === s);
      const main = procs.find((p) => p.pid === h.pids[s]) || procs[0];
      if (main) {
        lines2.push(
          `   Main PID: ${main.pid} (${main.cmd.split(/[\s:]/)[0].split("/").pop()})`,
          `      Tasks: ${procs.length + (/kubelet|dockerd|containerd/.test(main.cmd) ? 14 : 0)} (limit: 9387)`,
          `     Memory: ${(main.rss / 1024).toFixed(1)}M`,
          `        CPU: ${main.time.replace(":", "min ")}s`,
          `     CGroup: /system.slice/${s}.service`,
        );
        // a program that has written its own title (nginx: master process …) is shown in quotes
        const title = (cmd) => (/^[\w.-]+: /.test(cmd) ? `"${cmd}"` : cmd);
        procs.forEach((p, i) =>
          lines2.push(`             ${i === procs.length - 1 ? "└─" : "├─"}${p.pid} ${title(p.cmd)}`),
        );
      }
    }
    const j = unitLines(h, s).slice(-10);
    if (j.length) lines2.push("", ...j.map((l) => local(ctx, l)));
    if (changedOnDisk(h, s))
      lines2.splice(
        1,
        0,
        `Warning: The unit file, source configuration file or drop-ins of ${s}.service changed on disk. Run 'systemctl daemon-reload' to reload units.`,
      );
    return { text: lines2.join("\n") + "\n", code: st === "active" ? 0 : 3 };
  }
  C.systemctl = (argv, ctx) => {
    if (ctx.inside)
      return {
        stdout: "",
        stderr:
          "System has not been booted with systemd as init system (PID 1). Can't operate.\nFailed to connect to bus: Host is down\n",
        code: 1,
      };
    const h = ctx.host;
    const o = out();
    const flags = [];
    const pos = [];
    const props = []; // -p ActiveState,SubState · --property=MainPID
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      const [, name, value] = /^(-p|-P|--property)=?(.*)$/.exec(a) || [];
      if (name) {
        props.push(...(value || argv[++i] || "").split(","));
        if (name === "-P") flags.push("--value");
      } else if (/^(-[ntoH]|--(lines|type|state|output|host|signal|kill-whom|job-mode|what|root))$/.test(a))
        flags.push(`${a}=${argv[++i] ?? ""}`);
      else (a.startsWith("-") ? flags : pos).push(a);
    }
    const [verb, ...units] = pos;
    if (!verb || verb === "list-units") {
      const failedOnly = flags.includes("--failed") || flags.some((f) => /--state=failed/.test(f));
      const all = Object.keys(h.services)
        .concat(h.name === "bastion" ? ["docker", "containerd"] : [])
        .filter((x, i, a) => a.indexOf(x) === i)
        .sort();
      const rows = all
        .map((s) => ({ s, st: h.svcState(s) }))
        .filter(
          (r) =>
            (failedOnly ? r.st === "failed" : flags.includes("--all") || r.st !== "inactive") &&
            !(flags.some((f) => /--state=running/.test(f)) && r.st !== "active"),
        );
      o.o(
        `  UNIT${" ".repeat(36)}LOAD   ACTIVE   SUB     DESCRIPTION\n` +
          rows
            .map(
              (r) =>
                `${r.st === "failed" ? "●" : " "} ${(r.s + ".service").padEnd(39)} loaded ${{ active: "active  ", failed: "failed  ", inactive: "inactive" }[r.st]} ${{ active: "running", failed: "failed ", inactive: "dead   " }[r.st]} ${unitInfo(h, r.s).desc}`,
            )
            .join("\n") +
          `\n\nLOAD   = Reflects whether the unit definition was properly loaded.\nACTIVE = The high-level unit activation state, i.e. generalization of SUB.\nSUB    = The low-level unit activation state, values depend on unit type.\n${rows.length} loaded units listed.\n`,
      );
      return o.r();
    }
    if (verb === "list-unit-files" && flags.some((x) => /=timer$/.test(x)))
      return join([
        "UNIT FILE                STATE   VENDOR PRESET",
        ...timers(h).map((t) => `${(t.unit + ".timer").padEnd(24)} enabled enabled`),
        "",
        `${timers(h).length} unit files listed.`,
      ]);
    if (verb === "list-unit-files")
      return join(
        ["UNIT FILE                              STATE           VENDOR PRESET"].concat(
          Object.keys(h.services)
            .sort()
            .map(
              (s) =>
                `${(s + ".service").padEnd(38)} ${h.masked.has(s) ? "masked " : h.enabled[s] === false ? "disabled" : "enabled "}         enabled`,
            ),
          ["", `${Object.keys(h.services).length} unit files listed.`],
        ),
      );
    if (verb === "daemon-reload") {
      if (!root(ctx)) {
        o.e("Failed to reload daemon: Access denied");
        return o.r();
      }
      h.systemdFstab = ctx.world.now();
      h.unitLoaded = h.unitLoaded || {};
      for (const s of Object.keys(h.services)) h.unitLoaded[s] = unitInfo(h, s).mtime;
      for (const p of ctx.vfs.walk("/etc/systemd/system").filter((x) => x.endsWith(".service"))) {
        const s = VFS.base(p).replace(/\.service$/, "");
        h.unitLoaded[s] = ctx.vfs.node(p).mtime;
        if (!(s in h.services)) {
          h.services[s] = "inactive";
          h.enabled[s] = false;
        }
      }
      return o.r();
    }
    if (verb === "list-timers") return timersTable(h, ctx.world.now(), (t) => IG.zoneFor(ctx, t));
    if (["reboot", "poweroff", "halt"].includes(verb)) return C.reboot([], ctx);
    if (["get-default"].includes(verb)) return "multi-user.target";
    if (!units.length) {
      o.e(`Too few arguments.`);
      return o.r();
    }
    for (const u of units) {
      const s = h.svcName(u);
      const known = h.knownService(s) || !!unitPath(h, s);
      if (!known) {
        if (verb === "status") o.e(`Unit ${s}.service could not be found.`, 4);
        else if (verb === "is-active") {
          o.o("inactive\n");
          o.code = 3;
        } else if (verb === "is-enabled") {
          o.e(`Failed to get unit file state for ${s}.service: No such file or directory`, 1);
        } else o.e(`Failed to ${verb} ${s}.service: Unit ${s}.service not found.`, 5);
        continue;
      }
      if (!(s in h.services) && s !== "docker" && s !== "containerd") {
        h.services[s] = "inactive";
        h.enabled[s] = false;
      }
      const authFail = () =>
        o.e(
          IG.t(
            `Failed to {0} {1}.service: Interactive authentication required.\nSee system logs and 'systemctl status {2}.service' for details.\nℹ サービスの操作には sudo が必要です。`,
            { 0: verb, 1: s, 2: s },
          ),
        );
      switch (verb) {
        case "status": {
          const r = svcStatus(ctx, h, s);
          o.o(r.text);
          o.code = Math.max(o.code, r.code);
          break;
        }
        case "is-active":
          o.o((h.svcState(s) === "active" ? "active" : h.svcState(s) === "failed" ? "failed" : "inactive") + "\n");
          if (h.svcState(s) !== "active") o.code = 3;
          break;
        case "is-enabled":
          o.o((h.masked.has(s) ? "masked" : h.enabled[s] === false ? "disabled" : "enabled") + "\n");
          if (h.enabled[s] === false || h.masked.has(s)) o.code = 1;
          break;
        case "is-failed":
          o.o((h.svcState(s) === "failed" ? "failed" : h.svcState(s)) + "\n");
          if (h.svcState(s) !== "failed") o.code = 1;
          break;
        case "cat": {
          const i = unitInfo(h, s);
          o.o(`# ${i.path}\n${i.text}`);
          break;
        }
        case "show": {
          const i = unitInfo(h, s);
          const all = {
            Id: s + ".service",
            Description: i.desc,
            LoadState: "loaded",
            ActiveState: h.svcState(s),
            SubState: h.svcState(s) === "active" ? "running" : "dead",
            MainPID: h.svcState(s) === "active" ? h.pids[s] || 0 : 0,
            UnitFileState: h.enabled[s] === false ? "disabled" : "enabled",
            ExecStart: `{ path=${i.exec.split(" ")[0]} ; argv[]=${i.exec} }`,
            Restart: i.restart || "no",
            User: i.user || "",
          };
          // in systemd's own order, whatever order they were asked in
          const keys = Object.keys(all).filter((k) => !props.length || props.includes(k));
          o.o(join(keys.map((k) => (flags.includes("--value") ? String(all[k]) : `${k}=${all[k]}`))));
          break;
        }
        case "start":
        case "restart":
        case "try-restart":
        case "reload-or-restart": {
          if (!root(ctx)) {
            authFail();
            break;
          }
          if (h.masked.has(s)) {
            o.e(`Failed to ${verb} ${s}.service: Unit ${s}.service is masked.`);
            break;
          }
          if (verb === "try-restart" && h.svcState(s) !== "active") break;
          if (changedOnDisk(h, s))
            o.e(
              `Warning: The unit file, source configuration file or drop-ins of ${s}.service changed on disk. Run 'systemctl daemon-reload' to reload units.`,
              0,
            );
          if (verb === "start" && h.svcState(s) === "active") break;
          if (verb !== "start" && h.svcState(s) === "active")
            h.log(s, `systemd[1]: Stopping ${s}.service - ${unitInfo(h, s).desc}...`);
          const err = startService(ctx, h, s, verb);
          if (err) o.e(`${err}\nSee "systemctl status ${s}.service" and "journalctl -xeu ${s}.service" for details.`);
          ctx.world.reconcile();
          break;
        }
        case "stop":
          if (!root(ctx)) {
            authFail();
            break;
          }
          if (h.svcState(s) === "active") {
            h.log(s, `systemd[1]: Stopping ${s}.service - ${unitInfo(h, s).desc}...`);
            h.setSvc(s, "inactive");
            h.log(s, `systemd[1]: ${s}.service: Deactivated successfully.`);
            h.log(s, `systemd[1]: Stopped ${s}.service - ${unitInfo(h, s).desc}.`);
            ctx.world.emit(`${h.hostname}: systemctl stop ${s}`, "WARN");
          }
          ctx.world.reconcile();
          break;
        case "reload": {
          if (!root(ctx)) {
            authFail();
            break;
          }
          if (h.svcState(s) !== "active") {
            o.e(`${s}.service is not active, cannot reload.`);
            break;
          }
          if (!(L.SVC[s] || {}).reload && !/ExecReload/.test(unitInfo(h, s).text)) {
            o.e(`Failed to reload ${s}.service: Job type reload is not applicable for unit ${s}.service.`);
            break;
          }
          const err = svcCheck(h, s);
          if (err) {
            for (const l of err) h.log(s, `${s}[${h.pids[s]}]: ${l}`);
            h.log(s, `systemd[1]: ${s}.service: Control process exited, code=exited, status=1/FAILURE`);
            h.log(s, `systemd[1]: Reload failed for ${s}.service - ${unitInfo(h, s).desc}.`);
            o.e(
              `Job for ${s}.service failed because the control process exited with error code.\nSee "systemctl status ${s}.service" and "journalctl -xeu ${s}.service" for details.`,
            );
            break;
          }
          h.log(s, `systemd[1]: Reloading ${s}.service - ${unitInfo(h, s).desc}...`);
          h.log(s, `systemd[1]: Reloaded ${s}.service - ${unitInfo(h, s).desc}.`);
          // PostgreSQL reads pg_hba.conf again (a broken file is logged and the old rules stay)
          if (s === "postgresql" && IG.pg) IG.pg.load(h, false);
          break;
        }
        case "enable":
        case "disable": {
          if (!root(ctx)) {
            o.e(`Failed to ${verb} unit: Interactive authentication required.`);
            break;
          }
          const was = h.enabled[s] !== false;
          h.enabled[s] = verb === "enable";
          if (verb === "enable" && !was)
            o.e(
              `Created symlink /etc/systemd/system/multi-user.target.wants/${s}.service → ${unitInfo(h, s).path || "/lib/systemd/system/" + s + ".service"}.`,
              0,
            );
          if (verb === "disable" && was) o.e(`Removed "/etc/systemd/system/multi-user.target.wants/${s}.service".`, 0);
          if (flags.includes("--now")) {
            if (verb === "enable") {
              const err = startService(ctx, h, s, "start");
              if (err) o.e(err);
            } else {
              h.setSvc(s, "inactive");
            }
            ctx.world.reconcile();
          }
          break;
        }
        case "mask":
          if (!root(ctx)) {
            authFail();
            break;
          }
          h.masked.add(s);
          o.e(`Created symlink /etc/systemd/system/${s}.service → /dev/null.`, 0);
          break;
        case "unmask":
          if (!root(ctx)) {
            authFail();
            break;
          }
          h.masked.delete(s);
          o.e(`Removed "/etc/systemd/system/${s}.service".`, 0);
          break;
        case "edit":
          o.e(
            IG.t(
              "ℹ systemctl edit の代わりに sudo vi /etc/systemd/system/<name>.service.d/override.conf を作成し、sudo systemctl daemon-reload を実行してください。",
            ),
          );
          break;
        default:
          o.e(`Unknown command verb '${verb}'.`);
      }
    }
    return o.r();
  };
  C.service = (argv, ctx) => {
    if (ctx.inside) return IG.initScript(argv, ctx);
    if (argv[0] === "--status-all")
      return join(
        Object.keys(ctx.host.services)
          .sort()
          .map((s) => ` [ ${ctx.host.svcState(s) === "active" ? "+" : "-"} ]  ${s}`),
      );
    const [name, action] = argv;
    if (!name || !action)
      return {
        stdout: "",
        stderr: "Usage: service < option > | --status-all | [ service_name [ command | --full-restart ] ]\n",
        code: 1,
      };
    return C.systemctl([action, name], ctx);
  };
  /* journalctl: what the stored lines can't answer by themselves is done here — priorities (-p err,
   * -p warning..err), --until, -t/--identifier, FIELD=VALUE matches (_SYSTEMD_UNIT= _PID= _COMM=
   * SYSLOG_IDENTIFIER=), output formats (-o short-iso / cat / json / json-pretty / verbose), --list-boots,
   * -b, --disk-usage, --vacuum-*. The lines themselves come from journalBase() below. */
  const PRIO = ["emerg", "alert", "crit", "err", "warning", "notice", "info", "debug"];
  const prioOf = (msg) =>
    /kernel panic|\bcrit(ical)?\b|\bfatal\b/i.test(msg)
      ? 2
      : /\[emerg\]|error|fail|denied|refused|exited|cannot|unable|segfault|out of memory|oom-kill/i.test(msg)
        ? 3
        : /warn/i.test(msg)
          ? 4
          : /^(Starting|Stopping|Reloading) /.test(msg)
            ? 5
            : 6;
  const prioLevel = (v) => {
    const t = String(v).toLowerCase();
    if (/^[0-7]$/.test(t)) return Number(t);
    const i = PRIO.indexOf(t === "error" ? "err" : t === "warn" ? "warning" : t === "panic" ? "emerg" : t);
    return i;
  };
  C.journalctl = (argv, ctx) => {
    const a = argv.slice();
    const take = (names, hasValue = true) => {
      const out = [];
      for (let i = 0; i < a.length; i++) {
        const w = a[i];
        const eq = names.find((n) => n.startsWith("--") && w.startsWith(n + "="));
        if (eq) {
          out.push(w.slice(eq.length + 1));
          a.splice(i--, 1);
        } else if (names.includes(w)) {
          out.push(hasValue ? a[i + 1] : true);
          a.splice(i--, hasValue ? 2 : 1);
        } else if (hasValue && names.some((n) => /^-\w$/.test(n) && w.startsWith(n) && w.length > 2)) {
          out.push(w.slice(2));
          a.splice(i--, 1);
        }
      }
      return out;
    };
    const h = ctx.host;
    if (take(["--list-boots"], false).length)
      return ` 0 ${U.hex(h.name + "boot", 32)} ${new Date(h.bootAt || ctx.world.now() - 36e5).toUTCString().replace(" GMT", " UTC")}—${new Date(ctx.world.now()).toUTCString().replace(" GMT", " UTC")}\n`;
    if (take(["--disk-usage"], false).length) return "Archived and active journals take up 24.0M in the file system.\n";
    const vac = take(["--vacuum-size", "--vacuum-time", "--vacuum-files"]);
    if (vac.length) {
      if (!root(ctx)) return { stderr: "Failed to open directory: Permission denied\n", code: 1 };
      return "Vacuuming done, freed 0B of archived journals from /var/log/journal.\n";
    }
    const boot = take(["-b", "--boot"], false);
    // -b -1: the simulator keeps one boot
    if (boot.length && /^-[1-9]$/.test(a[0] || "")) {
      const off = a.shift();
      return {
        stderr: `Data from the specified boot (${off}) is not available: No such boot ID in journal\n`,
        code: 1,
      };
    }
    const out = (take(["-o", "--output"]).pop() || "short").toLowerCase();
    const OUTS = [
      "short",
      "short-iso",
      "short-precise",
      "short-full",
      "cat",
      "json",
      "json-pretty",
      "verbose",
      "with-unit",
    ];
    if (!OUTS.includes(out)) return { stderr: `Unknown output format '${out}'.\n`, code: 1 };
    const prioArg = take(["-p", "--priority"]).pop();
    let pmin = 0,
      pmax = 7;
    if (prioArg !== undefined) {
      const [x, y] = String(prioArg).split("..");
      const lx = prioLevel(x),
        ly = y === undefined ? null : prioLevel(y);
      if (lx < 0 || ly === -1) return { stderr: `Failed to parse log level '${prioArg}'.\n`, code: 1 };
      if (ly === null) pmax = lx;
      else [pmin, pmax] = [Math.min(lx, ly), Math.max(lx, ly)];
    }
    const until = take(["-U", "--until"]).pop();
    const idents = take(["-t", "--identifier"]);
    const n = take(["-n", "--lines"]).pop();
    const reverse = take(["-r", "--reverse"], false).length > 0;
    const end = take(["-e", "--pager-end"], false).length > 0;
    take(["--no-pager", "-q", "--quiet", "--utc", "-a", "--all", "--no-hostname", "-l", "--full"], false);
    const matches = [];
    for (let i = 0; i < a.length; i++)
      if (/^[A-Z_]+=/.test(a[i])) {
        const [k, ...v] = a[i].split("=");
        matches.push([k, v.join("=")]);
        a.splice(i--, 1);
      }
    // _SYSTEMD_UNIT=nginx.service is -u nginx
    for (const [k, v] of matches) if (k === "_SYSTEMD_UNIT" || k === "UNIT") a.push("-u", v);
    const base = journalBase(a, ctx);
    if (typeof base !== "object" || !base.stdout) return base;
    const unitOf = [].concat(...a.map((w, i) => (a[i - 1] === "-u" || a[i - 1] === "--unit" ? [w] : [])));
    let rows = base.stdout
      .replace(/\n$/, "")
      .split("\n")
      .filter((l) => l !== "-- No entries --")
      .map((l) => {
        const m = l.match(/^(\w{3} +\d+ \d\d:\d\d:\d\d) (\S+) ([^\s:[]+)(?:\[(\d+)\])?: (.*)$/);
        if (!m) return { raw: l };
        const t = U.stampTime(l, ctx.world.now());
        return { l, t, host: m[2], ident: m[3], pid: m[4] || "", msg: m[5], prio: prioOf(m[5]) };
      });
    rows = rows.filter((r) => r.raw !== undefined || (r.prio >= pmin && r.prio <= pmax));
    if (until) {
      const t = journalTime(until, ctx);
      if (isNaN(t)) return { stderr: `Failed to parse timestamp: ${until}\n`, code: 1 };
      rows = rows.filter((r) => r.raw !== undefined || isNaN(r.t) || r.t <= t);
    }
    if (idents.length) rows = rows.filter((r) => r.raw === undefined && idents.includes(r.ident));
    for (const [k, v] of matches) {
      if (k === "_PID") rows = rows.filter((r) => r.pid === v);
      else if (k === "_COMM") rows = rows.filter((r) => r.ident.toLowerCase() === v.toLowerCase());
      else if (k === "SYSLOG_IDENTIFIER") rows = rows.filter((r) => r.ident === v);
      else if (k === "PRIORITY") rows = rows.filter((r) => String(r.prio) === v);
      else if (k === "_HOSTNAME") rows = rows.filter((r) => r.host === v);
    }
    if (reverse) rows.reverse();
    if (n !== undefined) {
      const k = n === true || n === undefined ? 10 : String(n) === "all" ? Infinity : Number(n);
      if (!Number.isFinite(k) && String(n) !== "all") return { stderr: `Failed to parse lines '${n}'.\n`, code: 1 };
      rows = reverse ? rows.slice(0, k) : rows.slice(-k);
    } else if (end) rows = rows.slice(-1000);
    if (!rows.length) return Object.assign({}, base, { stdout: "-- No entries --\n" });
    const iso = (t) => IG.strftime("%FT%T%z", t, IG.zoneFor(ctx, t));
    const unit = (r) =>
      unitOf[0] ? unitOf[0].replace(/(\.service)?$/, ".service") : r.ident === "systemd" ? "init.scope" : "";
    const json = (r) => {
      const o = {
        __REALTIME_TIMESTAMP: String((r.t || 0) * 1000),
        PRIORITY: String(r.prio),
        _HOSTNAME: r.host,
        SYSLOG_IDENTIFIER: r.ident,
        MESSAGE: r.msg,
      };
      if (r.pid) o._PID = r.pid;
      if (unit(r)) o._SYSTEMD_UNIT = unit(r);
      return o;
    };
    const text = rows
      .map((r) => {
        if (r.raw !== undefined) return out === "short" ? r.raw : null;
        switch (out) {
          case "cat":
            return r.msg;
          case "short-iso":
            return `${iso(r.t)} ${r.host} ${r.ident}${r.pid ? `[${r.pid}]` : ""}: ${r.msg}`;
          case "json":
            return JSON.stringify(json(r));
          case "json-pretty":
            return JSON.stringify(json(r), null, "\t");
          case "verbose":
            return [
              `${new Date(r.t).toUTCString().replace(" GMT", " UTC")} [s=${U.hex(r.host, 32)};i=${(r.t / 1000).toString(16)}]`,
              ...Object.entries(json(r)).map(([k, v]) => `    ${k}=${v}`),
            ].join("\n");
          default:
            return local(ctx, r.l);
        }
      })
      .filter((x) => x !== null)
      .join("\n");
    return Object.assign({}, base, { stdout: text + "\n" });
  };
  /** A time as --since and --until take it (man systemd.time): "today" and "yesterday" begin at midnight, "09:30" is
   *  today's, "-1h" and "1 hour ago" count back. */
  const journalTime = (text, ctx) => {
    const now = ctx.world.now();
    const zone = IG.zoneFor(ctx, now);
    const t = String(text).trim();
    const midnight = IG.parseDate("midnight", now, zone);
    const days = { yesterday: -1, today: 0, tomorrow: 1 }[t];
    if (days !== undefined) return midnight + days * 86400e3;
    const clock = /^(\d\d?):(\d\d)(?::(\d\d))?$/.exec(t);
    if (clock) return midnight + ((+clock[1] * 60 + +clock[2]) * 60 + +(clock[3] || 0)) * 1000;
    const span =
      /^([-+]?)(\d+) ?(s|sec|seconds?|m|min|minutes?|h|hr|hours?|d|days?|w|weeks?|months?|y|years?)( ago)?$/.exec(t);
    if (span) {
      const unit = /^mo/.test(span[3])
        ? 30 * 86400
        : { s: 1, m: 60, h: 3600, d: 86400, w: 604800, y: 31536000 }[span[3][0]];
      return now + (span[1] === "-" || span[4] ? -1 : 1) * Number(span[2]) * unit * 1000;
    }
    return IG.parseDate(t, now, zone);
  };
  /* What the journal has about a unit: its own lines, and what syslog and the log of the logins tell about it
   * (every server starts with a few lines of ssh and cron there). */
  function unitLines(h, unit) {
    const own = h.journal[unit === "sshd" && h.journal.ssh ? "ssh" : unit] || [];
    const proc = ((L.SVC[unit] || {}).proc || unit).split(/[\s:]/)[0].split("/").pop().toLowerCase();
    const files =
      h.os === "ubuntu" ? ["/var/log/syslog", "/var/log/auth.log"] : ["/var/log/messages", "/var/log/secure"];
    const told = files
      .flatMap((f) => lines(h.vfs.read(f) || ""))
      .filter((l) => {
        const m = /^\w{3} +\d+ [\d:]+ \S+ ([^\s:[]+)(?:\[\d+\])?: (.*)$/.exec(l);
        if (!m || own.includes(l)) return false;
        return m[1] === "systemd" ? m[2].includes(` ${unit}.service`) : m[1].toLowerCase() === proc;
      });
    return told.length ? inOrder(h, own.concat(told)) : own;
  }
  // log lines in the order of the clock (a line without a time stays with the line before it)
  function inOrder(h, ls) {
    let t = 0;
    return ls
      .map((l) => ({ l, t: (t = U.stampTime(l, h.vfs.clock()) || t) }))
      .sort((a, b) => a.t - b.t)
      .map((x) => x.l);
  }
  const journalBase = (argv, ctx) => {
    const h = ctx.host;
    const { f } = opts(argv, "unpSUt", ["unit", "lines", "priority", "since", "until", "identifier", "output"]);
    if (
      !root(ctx) &&
      !h.inGroup(ctx.user, "systemd-journal") &&
      !h.inGroup(ctx.user, "adm") &&
      !h.inGroup(ctx.user, "wheel")
    ) {
      return {
        stdout: "-- No entries --\n",
        stderr:
          "Hint: You are currently not seeing messages from other users and the system.\n      Users in groups 'adm', 'systemd-journal' can see all messages.\n      Pass -q to turn off this notice.\n",
        code: 0,
      };
    }
    const units = [].concat(f.u || f.unit || []).map((u) => String(u).replace(/\.service$/, ""));
    let entries;
    if (units.length) entries = units.flatMap((u) => unitLines(h, u).map((l) => ({ l, u })));
    else if (f.k || f.dmesg)
      entries = lines(C.dmesg([], { host: h, user: "root", world: ctx.world }).toString()).map((l) => ({
        l: `${stamp(h.bootAt)} ${h.hostname} kernel: ${l.replace(/^\[[\d.\s]+\]\s*/, "")}`,
        u: "kernel",
      }));
    else {
      const file = ctx.vfs.read(h.os === "ubuntu" ? "/var/log/syslog" : "/var/log/messages") || "";
      // what a service has said since the mission began stands in the file too (Host.log): once is enough
      const own = Object.entries(h.journal).flatMap(([u, ls]) =>
        ls.filter((l) => !file.includes(l)).map((l) => ({ l, u })),
      );
      entries = lines(file)
        .map((l) => ({ l, u: "" }))
        .concat(own);
    }
    // dynamic kubelet eviction messages
    if (units.includes("kubelet") && h.diskPct() >= 85)
      entries.push(
        {
          l: `${stamp(ctx.world.now() - 30e3)} ${h.hostname} kubelet[1290]: I${IG.strftime("%m%d %T", ctx.world.now() - 30e3)}.512 eviction_manager.go:366] "Eviction manager: attempting to reclaim" resourceName="ephemeral-storage"`,
        },
        {
          l: `${stamp(ctx.world.now() - 29e3)} ${h.hostname} kubelet[1290]: I${IG.strftime("%m%d %T", ctx.world.now() - 29e3)}.513 eviction_manager.go:377] "Eviction manager: must evict pod(s) to reclaim" resourceName="ephemeral-storage" usage="${h.diskPct()}%" threshold="85%"`,
        },
      );
    if (units.length && h.svcState(units[0]) === undefined && !h.knownService(units[0])) return "-- No entries --";
    if (units.length !== 1) {
      // several sources: in the order of the clock (a line without a time stays with the line before it)
      let t = 0;
      entries = entries
        .map((e) => ({ e, t: (t = U.stampTime(e.l, ctx.world.now()) || t) }))
        .sort((a, b) => a.t - b.t)
        .map((x) => x.e);
    }
    const prio = f.p || f.priority;
    if (prio)
      entries = entries.filter(
        (e) =>
          /error|fail|emerg|crit|denied|refused|exited|cannot|unable/i.test(e.l) ||
          (/warn/i.test(e.l) && /warning|4/.test(prio)),
      );
    const grep = argv[argv.indexOf("-g") + 1];
    if (argv.includes("-g") && grep) entries = entries.filter((e) => new RegExp(grep, "i").test(e.l));
    if (f.since || f.S) {
      const since = f.since || f.S;
      const t = journalTime(since, ctx);
      if (isNaN(t)) return { stderr: `Failed to parse timestamp: ${since}\n`, code: 1 };
      entries = entries.filter((e) => {
        const d = U.stampTime(e.l, ctx.world.now());
        return isNaN(d) || d >= t;
      });
    }
    let ls = entries.map((e) => e.l);
    if (f.r || f.reverse) ls.reverse();
    const n = f.n || f.lines;
    if (n !== undefined) ls = ls.slice(-Number(n === true ? 10 : n));
    if (f.e && n === undefined) ls = ls.slice(-1000);
    if (f.x)
      ls = ls.concat(
        ls.some((l) => /Failed|failed/.test(l))
          ? [
              `░░ Subject: A start job for unit ${units[0] || "unit"}.service has failed`,
              "░░ Defined-By: systemd",
              "░░ Support: http://www.ubuntu.com/support",
              "░░",
              `░░ A start job for unit ${units[0] || "unit"}.service has finished with a failure.`,
              "░░",
              "░░ The job identifier is 1924 and the job result is failed.",
            ]
          : [],
      );
    const text = ls.length ? join(ls) : "-- No entries --\n";
    return {
      stdout: text,
      stderr: f.f || f.follow ? IG.t("ℹ -f（追従）は継続表示できないため、現在までのログを表示しました。\n") : "",
      code: 0,
    };
  };
  C.logger = (argv, ctx) => {
    const { f, pos } = opts(argv, "tp", ["tag", "priority"]);
    const msg = pos.join(" ") || ctx.stdin.trim();
    const tag = f.t || f.tag || ctx.user;
    ctx.host.log(tag, `${tag}: ${msg}`);
    return "";
  };
  C.hostnamectl = (argv, ctx) => {
    const h = ctx.host;
    if (argv[0] === "set-hostname" || (argv[0] === "hostname" && argv[1])) {
      if (!root(ctx)) return { stdout: "", stderr: "Could not set static hostname: Access denied\n", code: 1 };
      h.displayName = argv[1];
      ctx.vfs.write("/etc/hostname", argv[1] + "\n");
      return "";
    }
    return ` Static hostname: ${h.hostname}\n       Icon name: computer-vm\n         Chassis: vm 🖴\n      Machine ID: ${U.hex("mid" + h.name, 32)}\n         Boot ID: ${U.hex("boot" + h.name, 32)}\n  Virtualization: amazon\nOperating System: ${h.osPretty}\n          Kernel: Linux ${h.kernel}\n    Architecture: x86-64\n Hardware Vendor: Amazon EC2\n  Hardware Model: t3.large\nFirmware Version: 1.0`;
  };
  C.lsb_release = (argv, ctx) => {
    const h = ctx.host;
    const { f } = opts(argv);
    const release = /24\.04/.test(h.osPretty) ? "24.04" : "22.04";
    const rows = [
      ["i", "id", "Distributor ID", "Ubuntu"],
      ["d", "description", "Description", h.osPretty],
      ["r", "release", "Release", release],
      ["c", "codename", "Codename", release === "24.04" ? "noble" : "jammy"],
    ].filter(([k, long]) => f.a || f.all || f[k] || f[long]);
    if (f.a || f.all || !rows.length) ctx.err("No LSB modules are available.\n");
    return join(rows.map(([, , name, value]) => (f.s || f.short ? value : `${name}:\t${value}`)));
  };
  C.timedatectl = (argv, ctx) => {
    const h = ctx.host;
    const now = ctx.world.now();
    if (argv[0] === "list-timezones") return join(IG.zoneNames());
    if (argv[0] === "set-timezone") {
      if (argv.length !== 2)
        return { stdout: "", stderr: `${argv.length < 2 ? "Too few" : "Too many"} arguments.\n`, code: 1 };
      if (!root(ctx)) return { stdout: "", stderr: "Failed to set time zone: Access denied\n", code: 1 };
      if (!IG.zone(argv[1], now) || !/^[A-Z]/.test(argv[1]) || /\d$/.test(argv[1]))
        return {
          stdout: "",
          stderr: `Failed to set time zone: Invalid or not installed time zone '${argv[1]}'\n`,
          code: 1,
        };
      h.tz = argv[1];
      ctx.vfs.write("/etc/timezone", argv[1] + "\n");
      if (ctx.vfs.lexists("/etc/localtime")) ctx.vfs.remove("/etc/localtime");
      ctx.vfs.symlink("/usr/share/zoneinfo/" + argv[1], "/etc/localtime");
      return "";
    }
    if (argv[0] === "set-ntp") return need(ctx, "Failed to set ntp: Access denied") || "";
    const zone = IG.zone(h.tz || "Etc/UTC", now);
    return `               Local time: ${IG.strftime("%a %F %T %Z", now, zone)}\n           Universal time: ${IG.strftime("%a %F %T", now)} UTC\n                 RTC time: ${IG.strftime("%a %F %T", now)}\n                Time zone: ${h.tz || "Etc/UTC"} (${zone.abbr}, ${IG.zoneOffset(zone.off)})\nSystem clock synchronized: yes\n              NTP service: active\n          RTC in local TZ: no`;
  };
  C["systemd-analyze"] = (argv, ctx) =>
    argv[0] === "blame"
      ? "6.214s cloud-init.service\n2.882s snapd.service\n1.204s systemd-networkd-wait-online.service\n 411ms ssh.service"
      : `Startup finished in 3.904s (kernel) + 14.212s (userspace) = 18.116s\ngraphical.target reached after 13.841s in userspace`;
  C.reboot = (argv, ctx) => {
    const h = ctx.host;
    if (!root(ctx))
      return {
        stdout: "",
        stderr:
          "Failed to set wall message, ignoring: Interactive authentication required.\nCall to Reboot failed: Interactive authentication required.\n",
        code: 1,
      };
    if (h.name === "bastion")
      return { stdout: "", stderr: IG.t("ℹ 踏み台（作業端末）の再起動は訓練環境では行いません。\n"), code: 1 };
    h.bootAt = ctx.world.now();
    // SELinux comes back as /etc/selinux/config says, with only the booleans set with -P
    if (IG.selinux && h.os === "rhel") {
      const se = IG.selinux.state(h);
      const m = /^\s*SELINUX\s*=\s*(enforcing|permissive|disabled)\s*$/m.exec(h.vfs.read("/etc/selinux/config") || "");
      se.config = m ? m[1] : "enforcing";
      se.mode = se.config;
      se.modeAt = ctx.world.now();
      se.bools = Object.assign({}, se.boolsP);
    }
    h.extraProcs = h.extraProcs.filter((p) => p.persistent);
    for (const s of Object.keys(h.services))
      h.setSvc(s, h.enabled[s] === false || h.masked.has(s) ? "inactive" : "active");
    for (const s of Object.keys(h.services))
      if (h.services[s] === "active") {
        // a unit of one's own runs its ExecStart again (it may still fail with 203/EXEC)
        if (!(s in L.SVC) && unitInfo(h, s).exec) {
          startService(ctx, h, s, "start");
          continue;
        }
        const err = svcCheck(h, s);
        if (err) h.setSvc(s, "failed");
      }
    // firewalld comes back with its permanent configuration; runtime-only changes are gone
    const fw = h.firewall.firewalld;
    if (fw.perm) {
      fw.ports = fw.perm.ports.slice();
      fw.services = fw.perm.services.slice();
    }
    const bad = IG.storageBoot ? IG.storageBoot(h) : [];
    ctx.world.reconcile();
    ctx.world.emit(`${h.hostname} rebooted`, "WARN");
    const warn = bad.length
      ? IG.t(
          `ℹ /etc/fstab の次の行をマウントできませんでした: {0}\n  実機では nofail の無い行が失敗すると emergency mode で起動が止まり、SSH できなくなります（EC2 ならボリュームを別インスタンスに付け替えて修復）。\n  sudo findmnt --verify で事前に確認し、追加ディスクには nofail を付けましょう。\n`,
          { 0: bad.join(", ") },
        )
      : "";
    ctx.shell.cutOff(`Connection to ${h.name} closed by remote host.\nConnection to ${h.name} closed.\n${warn}`);
  };
  C.shutdown = (argv, ctx) =>
    argv.includes("-r")
      ? C.reboot(argv, ctx)
      : {
          stdout: "",
          stderr: root(ctx)
            ? IG.t(
                "ℹ 停止（shutdown -h / poweroff）は訓練環境では実行しません。再起動は shutdown -r now / reboot です。\n",
              )
            : "Failed to set wall message, ignoring: Interactive authentication required.\nFailed to call ScheduleShutdown in logind, proceeding with immediate shutdown: Interactive authentication required.\n",
          code: 1,
        };
  C.poweroff = C.shutdown;
  C.halt = C.shutdown;

  /* ================================================================ cron */
  function cronValidate(text) {
    const ls = lines(text);
    for (let i = 0; i < ls.length; i++) {
      const l = ls[i].trim();
      if (!l || l.startsWith("#") || /^\w+=/.test(l)) continue;
      if (/^@(reboot|yearly|annually|monthly|weekly|daily|midnight|hourly)\s+\S/.test(l)) continue;
      const parts = l.split(/\s+/);
      if (parts.length < 6) return `"-":${i + 1}: bad command`;
      const names = ["minute", "hour", "day-of-month", "month", "day-of-week"];
      const ranges = [
        [0, 59],
        [0, 23],
        [1, 31],
        [1, 12],
        [0, 7],
      ];
      for (let k = 0; k < 5; k++) {
        if (
          !/^(\*|\d+(-\d+)?)(\/\d+)?(,(\*|\d+(-\d+)?)(\/\d+)?)*$/i.test(parts[k]) &&
          !(k === 3 && /^[a-z]{3}$/i.test(parts[k])) &&
          !(k === 4 && /^[a-z]{3}(-[a-z]{3})?$/i.test(parts[k]))
        )
          return `"-":${i + 1}: bad ${names[k]}`;
        for (const n of parts[k].match(/\d+/g) || [])
          if (!parts[k].includes("/") && (Number(n) < ranges[k][0] || Number(n) > ranges[k][1]))
            return `"-":${i + 1}: bad ${names[k]}`;
      }
    }
    return null;
  }
  /* The editor of somebody who has no $EDITOR: Ubuntu's crontab asks once (sensible-editor), and select-editor again.
   * The answer stands in ~/.selected_editor. */
  const EDITORS = ["/bin/nano", "/usr/bin/vim.basic", "/usr/bin/vim.tiny", "/bin/ed"];
  function* chosenEditor(ctx, again = false) {
    const file = `${ctx.env.HOME || ctx.host.users[ctx.user].home}/.selected_editor`;
    const [, known] = /SELECTED_EDITOR="?([^"\n]*)/.exec(ctx.vfs.read(file) || "") || [];
    if ((known && !again) || !ctx.io.stdin.tty) return known || "nano";
    const list = EDITORS.map((e, k) => `  ${k + 1}. ${e}${k ? "" : "        <---- easiest"}\n`).join("");
    ctx.out(`\nSelect an editor.  To change later, run 'select-editor'.\n${list}\n`);
    for (;;) {
      const typed = yield* ctx.ask(`Choose 1-${EDITORS.length} [1]: `);
      const editor = EDITORS[(typeof typed === "string" && typed.trim() ? Number(typed) : 1) - 1];
      if (!editor) continue;
      ctx.vfs.write(file, `# Generated by /usr/bin/select-editor\nSELECTED_EDITOR="${editor}"\n`, {
        owner: ctx.user,
        group: ctx.group,
      });
      return editor;
    }
  }
  C["select-editor"] = function* (argv, ctx) {
    yield* chosenEditor(ctx, true);
    return "";
  };
  C.crontab = function* (argv, ctx) {
    const h = ctx.host;
    const uIdx = argv.indexOf("-u");
    const user = uIdx >= 0 ? argv[uIdx + 1] : ctx.user;
    if (uIdx >= 0 && !root(ctx) && user !== ctx.user)
      return { stdout: "", stderr: "must be privileged to use -u\n", code: 1 };
    const path = (h.os === "ubuntu" ? "/var/spool/cron/crontabs/" : "/var/spool/cron/") + user;
    const fs = ctx.vfs;
    const flags = argv.filter((a, i) => a.startsWith("-") && a !== "-" && (uIdx < 0 || i !== uIdx + 1));
    const file = argv.filter((a, i) => (a === "-" || !a.startsWith("-")) && (uIdx < 0 || i !== uIdx + 1))[0];
    const install = (text) => {
      const err = cronValidate(text);
      if (err) return { stdout: "", stderr: `${err}\nerrors in crontab file, can't install.\n`, code: 1 };
      fs.write(path, text, { owner: user, group: h.os === "ubuntu" ? "crontab" : user, mode: 0o600, mkdirs: true });
      return { stdout: "", stderr: "", code: 0 };
    };
    if (flags.includes("-l")) {
      const t = fs.read(path);
      return t ? t : { stdout: "", stderr: `no crontab for ${user}\n`, code: 1 };
    }
    if (flags.includes("-r")) {
      if (!fs.exists(path)) return { stdout: "", stderr: `no crontab for ${user}\n`, code: 1 };
      fs.remove(path);
      return "";
    }
    if (flags.includes("-e")) {
      const debian = h.os !== "rhel";
      const tmp = `/tmp/crontab.${U.hex(String(ctx.world.now()), 6)}${debian ? "/crontab" : ""}`;
      const none = debian
        ? "# Edit this file to introduce tasks to be run by cron.\n#\n# m h  dom mon dow   command\n"
        : "";
      const before = fs.read(path) || none;
      if (!fs.exists(path)) ctx.err(`no crontab for ${user} - using an empty one\n`);
      fs.write(tmp, before, { mkdirs: true, owner: ctx.user, mode: 0o600 });
      const away = () => fs.remove(debian ? VFS.parent(tmp) : tmp, true);
      const usual = debian && !ctx.env.VISUAL && !ctx.env.EDITOR ? yield* chosenEditor(ctx) : undefined;
      for (;;) {
        yield* ctx.editor(tmp, undefined, usual);
        const now = fs.read(tmp) || "";
        if (now === before) {
          ctx.err(debian ? "No modification made\n" : "crontab: no changes made to crontab\n");
          away();
          return "";
        }
        ctx.err("crontab: installing new crontab\n");
        const r = install(now);
        if (!r.code) {
          away();
          return r;
        }
        ctx.err(r.stderr);
        for (let answer = ""; answer !== "y";) {
          const typed = yield* ctx.ask(`Do you want to retry the same edit? ${debian ? "(y/n)" : "(Y/N)"} `);
          answer = typeof typed === "string" ? typed.trim().charAt(0).toLowerCase() : "n";
          if (answer === "n") return { stdout: "", stderr: `crontab: edits left in ${tmp}\n`, code: 1 };
          if (answer !== "y") ctx.err("Enter Y or N\n");
        }
      }
    }
    if (file) {
      const t = file === "-" ? ctx.stdin : fs.read(ctx.resolve(file));
      if (t === undefined) return { stdout: "", stderr: `${file}: No such file or directory\n`, code: 1 };
      return install(t);
    }
    return { stdout: "", stderr: "crontab: usage error: file name or - (for stdin) must be specified\n", code: 1 };
  };

  /* ================================================================ packages */
  const DEPS = {
    "nginx": ["nginx-common", "libnginx-mod-http-geoip2"],
    "apache2": ["apache2-bin", "apache2-data", "apache2-utils"],
    "postgresql": ["postgresql-16", "postgresql-client-16", "postgresql-common"],
    "redis-server": ["redis-tools", "libjemalloc2"],
    "htop": ["libnl-3-200"],
    "sysstat": [],
    "nmap": ["nmap-common", "liblinear4"],
    "nodejs": ["libc-ares2", "libnode72", "nodejs-doc"],
    "golang-go": ["golang-1.18-go", "golang-1.18-src", "golang-src"],
  };
  /** apt asks before it takes more than it was told to: Enter means yes, the end of the input means no. */
  function* goesOn(ctx, plan, yes) {
    ctx.out(plan);
    if (yes) return true;
    const typed = yield* ctx.ask("Do you want to continue? [Y/n] ");
    const sure = typeof typed === "string" && /^(y|$)/i.test(typed.trim());
    if (!sure) ctx.out("Abort.\n");
    return sure;
  }
  IG.aptGoesOn = goesOn;
  /** dnf always asks, and again after anything that is neither yes nor no. */
  function* isOk(ctx, plan, yes) {
    ctx.out(plan);
    for (;;) {
      const typed = yes ? "y" : yield* ctx.ask("Is this ok [y/N]: ");
      const said = typeof typed === "string" ? typed.trim().toLowerCase() : "n";
      if (/^(y|yes)$/.test(said)) return true;
      if (!/^(n|no|)$/.test(said)) continue;
      ctx.out("Operation aborted.\n");
      return false;
    }
  }
  function* aptInstall(ctx, list, yes, rhel) {
    // npm needs the program that runs it; some names stand for others
    const names = [
      ...new Set(list.flatMap((n) => (L.BRINGS[n] && ctx.host.os !== "rhel" ? L.BRINGS[n].concat(n) : [n]))),
    ];
    const h = ctx.host;
    const o = out();
    const unknown = names.filter((n) => !L.knows(n, h.os) && !L.SERVICE_OF_PKG[n]);
    if (unknown.length) {
      if (rhel) {
        const at = IG.strftime("%a %d %b %Y %T %p UTC", ctx.world.now());
        o.o(`Last metadata expiration check: 0:12:44 ago on ${at}.\n`);
        for (const n of unknown) o.o(`No match for argument: ${n}\n`);
        o.e(`Error: Unable to find a match: ${unknown.join(" ")}`);
      } else {
        o.o("Reading package lists... Done\nBuilding dependency tree... Done\nReading state information... Done\n");
        for (const n of unknown) o.e(`E: Unable to locate package ${n}`, 100);
      }
      return o.r();
    }
    const fresh = names.filter((n) => !h.pkgs.has(n));
    const already = names.filter((n) => h.pkgs.has(n));
    if (rhel) {
      if (!fresh.length) {
        o.o(
          `Last metadata expiration check: 0:12:44 ago.\n${already.map((n) => `Package ${n}-${L.versionOf(n, h.os)}.x86_64 is already installed.`).join("\n")}\nDependencies resolved.\nNothing to do.\nComplete!\n`,
        );
        return o.r();
      }
      const deps = fresh.flatMap((n) => DEPS[n] || []);
      const plan = `Last metadata expiration check: 0:12:44 ago on ${IG.strftime("%a %d %b %Y %T %p UTC", ctx.world.now())}.\nDependencies resolved.\n${"=".repeat(80)}\n Package          Architecture   Version              Repository                Size\n${"=".repeat(80)}\nInstalling:\n${fresh.map((n) => ` ${n.padEnd(16)} x86_64         ${L.versionOf(n, h.os).slice(0, 20).padEnd(20)} rhel-9-for-x86_64-appstream-rpms  412 k`).join("\n")}\n${deps.length ? "Installing dependencies:\n" + deps.map((n) => ` ${n.padEnd(16)} x86_64         1.0-1.el9            rhel-9-for-x86_64-appstream-rpms   88 k`).join("\n") + "\n" : ""}\nTransaction Summary\n${"=".repeat(80)}\nInstall  ${fresh.length + deps.length} Package${fresh.length + deps.length > 1 ? "s" : ""}\n\nTotal download size: 1.2 M\nInstalled size: 3.4 M\n`;
      if (!(yield* isOk(ctx, plan, yes))) return 1;
      o.o(
        `Downloading Packages:\nRunning transaction check\nTransaction check succeeded.\nRunning transaction test\nTransaction test succeeded.\nRunning transaction\n${fresh.map((n, i) => `  Installing       : ${n}  ${i + 1}/${fresh.length}`).join("\n")}\n\nInstalled:\n  ${fresh.join(" ")}\n\nComplete!\n`,
      );
    } else {
      if (!fresh.length) {
        o.o(
          `Reading package lists... Done\nBuilding dependency tree... Done\nReading state information... Done\n${already.map((n) => `${n} is already the newest version (${L.versionOf(n, h.os)}).`).join("\n")}\n0 upgraded, 0 newly installed, 0 to remove and 14 not upgraded.\n`,
        );
        return o.r();
      }
      const deps = fresh.flatMap((n) => DEPS[n] || []);
      const all = deps.concat(fresh);
      const plan = `Reading package lists... Done\nBuilding dependency tree... Done\nReading state information... Done\n${deps.length ? `The following additional packages will be installed:\n  ${deps.join(" ")}\n` : ""}The following NEW packages will be installed:\n  ${all.join(" ")}\n0 upgraded, ${all.length} newly installed, 0 to remove and 14 not upgraded.\nNeed to get ${(all.reduce((t, n) => t + 100 + (U.hash(n) % 900), 0) / 1000).toFixed(1)} MB of archives.\nAfter this operation, ${(all.length * 1.2).toFixed(1)} MB of additional disk space will be used.\n`;
      if (!(yield* goesOn(ctx, plan, yes || !deps.length))) return 1;
      o.o(
        all
          .map(
            (n, i) =>
              `Get:${i + 1} http://ap-northeast-1.ec2.archive.ubuntu.com/ubuntu jammy-updates/main amd64 ${n} amd64 ${L.versionOf(n, h.os)} [${100 + (U.hash(n) % 900)} kB]`,
          )
          .join("\n") +
          `\nFetched ${(all.reduce((t, n) => t + 100 + (U.hash(n) % 900), 0) / 1000).toFixed(1)} MB in 1s (2,418 kB/s)\n` +
          all
            .map(
              (n) =>
                `Selecting previously unselected package ${n}.\nPreparing to unpack .../${n}_${L.versionOf(n, h.os)}_amd64.deb ...\nUnpacking ${n} (${L.versionOf(n, h.os)}) ...`,
            )
            .join("\n") +
          "\n" +
          all
            .map(
              (n) =>
                `Setting up ${n} (${L.versionOf(n, h.os)}) ...` +
                (n === "plocate" ? "\nInitializing plocate database; this may take some time... done" : ""),
            )
            .join("\n") +
          "\nProcessing triggers for man-db (2.10.2-1) ...\n",
      );
    }
    for (const n of fresh) {
      h.pkgs.add(n);
      const svc = L.SERVICE_OF_PKG[n];
      if (svc) {
        const name = rhel && /^(ssh|mysql)$/.test(svc) ? svc + "d" : svc;
        h.services[name] = rhel ? "inactive" : "active";
        if (!rhel) (h.since = h.since || {})[name] = ctx.world.now();
        h.enabled[name] = !rhel;
        h.pids[name] = 3500 + (U.hash(name) % 400);
        h.addServiceUser(name);
        h.writeUnit(name);
        if (name === "nginx") h.installNginxFiles();
        if (name === "postgresql" && IG.pg && h.os === "ubuntu") IG.pg.install(h);
        if (name === "apache2") h.installApacheFiles();
        if (name === "httpd") {
          h.vfs.write("/var/www/html/index.html", "", { mkdirs: true });
          h.vfs.write("/var/log/httpd/access_log", "", { mkdirs: true });
        }
        if (!rhel) {
          h.log(name, `systemd[1]: Starting ${name}.service - ${(L.SVC[name] || {}).desc || name}...`);
          h.log(name, `systemd[1]: Started ${name}.service - ${(L.SVC[name] || {}).desc || name}.`);
        }
      }
      ctx.vfs.write(
        "/var/log/dpkg.log",
        `${IG.strftime("%F %T", ctx.world.now())} install ${n}:amd64 <none> ${L.versionOf(n, h.os)}\n`,
        { append: true },
      );
    }
    h.syncBins();
    if (fresh.includes("plocate")) C.updatedb([], ctx); // Ubuntu makes the list at once, Red Hat waits for updatedb
    ctx.world.emit(`${h.hostname}: installed ${fresh.join(", ")}`);
    ctx.world.reconcile();
    return o.r();
  }
  function* aptRemove(ctx, names, purge, rhel, yes) {
    const h = ctx.host;
    const o = out();
    const essential = [
      "bash",
      "coreutils",
      "systemd",
      "apt",
      "dpkg",
      "sudo",
      "dnf",
      "rpm",
      "passwd",
      "login",
      "util-linux",
      "grep",
      "sed",
      "findutils",
      "tar",
      "gzip",
    ];
    const bad = names.find((n) => essential.includes(n));
    if (bad) {
      o.e(
        rhel
          ? `Error: \n Problem: The operation would result in removing the following protected packages: ${bad}`
          : `E: Removing essential system-critical packages is not permitted. This might break the system.`,
        100,
      );
      return o.r();
    }
    if (rhel && !names.length) {
      o.e("Error: Need to pass a list of pkgs to remove", 1);
      return o.r();
    }
    const present = names.filter((n) => h.pkgs.has(n));
    if (!present.length) {
      const missing = names.map((n) => `Package '${n}' is not installed, so not removed\n`).join("");
      o.o(
        rhel
          ? `No match for argument: ${names[0]}\nNo packages marked for removal.\nDependencies resolved.\nNothing to do.\nComplete!\n`
          : `Reading package lists... Done\nBuilding dependency tree... Done\nReading state information... Done\n${missing}0 upgraded, 0 newly installed, 0 to remove and 14 not upgraded.\n`,
      );
      return o.r();
    }
    const size = present.reduce((t, n) => t + 200 + (U.hash(n) % 3000), 0);
    const line = "=".repeat(80);
    const row = (n) =>
      ` ${n.padEnd(16)} x86_64         ${L.versionOf(n, h.os).slice(0, 20).padEnd(20)} @rhel-9-for-x86_64-appstream-rpms ${String(200 + (U.hash(n) % 3000)).padStart(5)} k\n`;
    const agreed = rhel
      ? yield* isOk(
          ctx,
          `Dependencies resolved.\n${line}\n Package          Architecture   Version              Repository                Size\n${line}\nRemoving:\n${present.map(row).join("")}\nTransaction Summary\n${line}\nRemove  ${present.length} Package${present.length > 1 ? "s" : ""}\n\nFreed space: ${size < 1000 ? `${size} k` : `${(size / 1000).toFixed(1)} M`}\n`,
          yes,
        )
      : yield* goesOn(
          ctx,
          `Reading package lists... Done\nBuilding dependency tree... Done\nReading state information... Done\nThe following packages will be REMOVED:\n  ${present.map((n) => n + (purge ? "*" : "")).join(" ")}\n0 upgraded, 0 newly installed, ${present.length} to remove and 14 not upgraded.\nAfter this operation, ${size < 10000 ? `${size} kB` : `${(size / 1000).toFixed(1)} MB`} disk space will be freed.\n`,
          yes,
        );
    if (!agreed) return 1;
    o.o(
      rhel
        ? `Running transaction check\nTransaction check succeeded.\nRunning transaction test\nTransaction test succeeded.\nRunning transaction\n${present.map((n, k) => `  Erasing          : ${n}-${L.versionOf(n, h.os)}.x86_64`.padEnd(74) + `${k + 1}/${present.length}\n`).join("")}\nRemoved:\n  ${present.map((n) => `${n}-${L.versionOf(n, h.os)}.x86_64`).join(" ")}\n\nComplete!\n`
        : `${present.map((n) => `Removing ${n} (${L.versionOf(n, h.os)}) ...`).join("\n")}\n${purge ? present.map((n) => `Purging configuration files for ${n} (${L.versionOf(n, h.os)}) ...`).join("\n") + "\n" : ""}`,
    );
    for (const n of present) {
      h.pkgs.delete(n);
      for (const c of L.commandsIn(n, h.os))
        for (const d of ["/usr/bin/", "/usr/sbin/"]) if (ctx.vfs.lexists(d + c)) ctx.vfs.remove(d + c);
      const svc = L.SERVICE_OF_PKG[n];
      if (svc && h.services[svc]) {
        delete h.services[svc];
        const up = unitPath(h, svc);
        if (up) ctx.vfs.remove(up);
      }
      if (purge && n === "nginx" && ctx.vfs.exists("/etc/nginx")) ctx.vfs.remove("/etc/nginx", true);
    }
    ctx.world.reconcile();
    return o.r();
  }
  /** apt-get -qq: only what dpkg says is left. */
  const DPKG = /^(Selecting|\(Reading|Preparing to|Unpacking|Setting up|Processing|Removing|Purging) /;
  const quietly = (run) =>
    function* (argv, ctx) {
      if (!argv.some((a) => /^-[a-z]*qq|^-q=[2-9]/.test(a))) return yield* run(argv, ctx);
      let said = "";
      const r = yield* run(["-y", ...argv], { ...ctx, out: (text) => (said += text) }); // -qq means -y too
      const { stdout, stderr, code } = IG.shellNorm(r);
      const left = (said + stdout).split("\n").filter((l) => DPKG.test(l));
      return { stdout: left.map((l) => l + "\n").join(""), stderr, code };
    };
  C.apt = quietly(function* (argv, ctx) {
    const h = ctx.host;
    if (h.os === "rhel")
      return {
        stdout: "",
        stderr: IG.t("bash: apt: command not found\nℹ RHEL 系では dnf（または yum）を使います。\n"),
        code: 127,
      };
    const { f, pos } = opts(argv, "o", []);
    const [verb, ...pkgs] = pos;
    const lockErr = {
      stdout: "",
      stderr: `E: Could not open lock file /var/lib/dpkg/lock-frontend - open (13: Permission denied)\nE: Unable to acquire the dpkg frontend lock (/var/lib/dpkg/lock-frontend), are you root?\n`,
      code: 100,
    };
    const yes = f.y || f.yes || f["assume-yes"];
    const inside = ctx.inside && (yield* IG.aptInside(ctx, verb || "", pkgs, yes));
    if (inside) return inside;
    if (ctx.name === "apt" && !(ctx.io.fd[1] && ctx.io.fd[1].term) && /^(list|search|show|policy)$/.test(verb))
      ctx.err("\nWARNING: apt does not have a stable CLI interface. Use with caution in scripts.\n\n");
    switch (verb) {
      case "update":
        if (!root(ctx))
          return {
            stdout: "",
            stderr:
              "Reading package lists... Done\nE: Could not open lock file /var/lib/apt/lists/lock - open (13: Permission denied)\nE: Unable to lock directory /var/lib/apt/lists/\n",
            code: 100,
          };
        h.aptUpdated = true;
        return `Hit:1 http://ap-northeast-1.ec2.archive.ubuntu.com/ubuntu jammy InRelease\nGet:2 http://ap-northeast-1.ec2.archive.ubuntu.com/ubuntu jammy-updates InRelease [128 kB]\nHit:3 http://ap-northeast-1.ec2.archive.ubuntu.com/ubuntu jammy-backports InRelease\nGet:4 http://security.ubuntu.com/ubuntu jammy-security InRelease [129 kB]\nFetched 257 kB in 1s (285 kB/s)\nReading package lists... Done\nBuilding dependency tree... Done\nReading state information... Done\n14 packages can be upgraded. Run 'apt list --upgradable' to see them.`;
      case "upgrade":
      case "full-upgrade":
      case "dist-upgrade":
        if (!root(ctx)) return lockErr;
        if (
          !(yield* goesOn(
            ctx,
            "Reading package lists... Done\nBuilding dependency tree... Done\nReading state information... Done\nCalculating upgrade... Done\nThe following packages will be upgraded:\n  curl libcurl4 openssl libssl3 ...\n14 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.\nNeed to get 12.4 MB of archives.\nAfter this operation, 41.0 kB of additional disk space will be used.\n",
            yes,
          ))
        )
          return 1;
        return IG.t("ℹ シミュレータではパッケージの実バージョンは変化しません。");
      case "install":
      case "reinstall":
        if (!pkgs.length) return "0 upgraded, 0 newly installed, 0 to remove and 14 not upgraded.";
        if (!root(ctx)) return lockErr;
        return yield* aptInstall(
          ctx,
          pkgs.map((p) => p.replace(/=.*$/, "")),
          yes,
          false,
        );
      case "remove":
      case "purge":
      case "autoremove":
        if (!root(ctx)) return lockErr;
        if (verb === "autoremove")
          return "Reading package lists... Done\nBuilding dependency tree... Done\nReading state information... Done\n0 upgraded, 0 newly installed, 0 to remove and 14 not upgraded.";
        return yield* aptRemove(ctx, pkgs, verb === "purge" || f.purge, false, yes);
      case "list": {
        if (f.upgradable)
          return "Listing... Done\ncurl/jammy-updates 7.81.0-1ubuntu1.18 amd64 [upgradable from: 7.81.0-1ubuntu1.17]\nopenssl/jammy-updates 3.0.2-0ubuntu1.18 amd64 [upgradable from: 3.0.2-0ubuntu1.17]";
        const names = f.installed
          ? [...h.pkgs].sort()
          : Object.keys(L.PKG)
              .filter((n) => L.knows(n, h.os))
              .sort();
        const pat = pkgs[0] ? IG.bash.globRe(pkgs[0]) : null;
        return (
          "Listing... Done\n" +
          join(
            names
              .filter((n) => !pat || pat.test(n))
              .map(
                (n) =>
                  `${n}/jammy-updates${h.pkgs.has(n) ? ",now" : ""} ${L.versionOf(n, h.os)} amd64${h.pkgs.has(n) ? " [installed]" : ""}`,
              ),
          )
        );
      }
      case "search": {
        let re;
        try {
          re = new RegExp(pkgs[0] || ".", "i");
        } catch (e) {
          return { stdout: "", stderr: "E: Regex compilation error - Invalid regular expression\n", code: 100 };
        }
        return (
          "Sorting... Done\nFull Text Search... Done\n" +
          Object.keys(L.PKG)
            .filter((n) => L.knows(n, h.os))
            .filter((n) => re.test(n) || re.test(L.PKG[n]))
            .map((n) => `${n}/jammy ${L.versionOf(n, h.os)} amd64\n  provides: ${L.PKG[n]}\n`)
            .join("\n")
        );
      }
      case "show":
      case "policy": {
        const n = pkgs[0];
        if (!n) return { stdout: "", stderr: "E: No packages found\n", code: 100 };
        if (!L.knows(n, h.os))
          return { stdout: "", stderr: `N: Unable to locate package ${n}\nE: No packages found\n`, code: 100 };
        if (verb === "policy")
          return `${n}:\n  Installed: ${h.pkgs.has(n) ? L.versionOf(n, h.os) : "(none)"}\n  Candidate: ${L.versionOf(n, h.os)}\n  Version table:\n     ${L.versionOf(n, h.os)} 500\n        500 http://ap-northeast-1.ec2.archive.ubuntu.com/ubuntu jammy-updates/main amd64 Packages`;
        return `Package: ${n}\nVersion: ${L.versionOf(n, h.os)}\nPriority: optional\nSection: utils\nOrigin: Ubuntu\nMaintainer: Ubuntu Developers <ubuntu-devel-discuss@lists.ubuntu.com>\nInstalled-Size: ${200 + (U.hash(n) % 3000)} kB\nDescription: provides ${L.PKG[n]}`;
      }
      default:
        return { stdout: "", stderr: `E: Invalid operation ${verb || ""}\n`, code: 100 };
    }
  });
  C["apt-get"] = (argv, ctx) => C.apt(argv, Object.assign({}, ctx, { name: "apt-get" }));
  C["apt-cache"] = function* (argv, ctx) {
    if (!argv.length)
      return {
        stdout: "",
        stderr:
          "apt 2.4.13 (amd64)\nUsage: apt-cache [options] command\n       apt-cache [options] show pkg1 [pkg2 ...]\n",
        code: 1,
      };
    return yield* C.apt(
      argv[0] === "search" || argv[0] === "show" || argv[0] === "policy" ? argv : ["show"].concat(argv),
      ctx,
    );
  };
  C.dpkg = (argv, ctx) => {
    const h = ctx.host;
    const a = argv[0];
    if (a === "-l" || a === "--list") {
      const pat = argv[1] ? IG.bash.globRe(argv[1]) : null;
      const rows = [...h.pkgs].sort().filter((n) => !pat || pat.test(n));
      if (!rows.length) return { stdout: "", stderr: `dpkg-query: no packages found matching ${argv[1]}\n`, code: 1 };
      return (
        "Desired=Unknown/Install/Remove/Purge/Hold\n| Status=Not/Inst/Conf-files/Unpacked/halF-conf/Half-inst/trig-aWait/Trig-pend\n|/ Err?=(none)/Reinst-required (Status,Err: uppercase=bad)\n||/ Name                 Version                  Architecture Description\n+++-====================-========================-============-=================================\n" +
        join(
          rows.map(
            (n) =>
              `ii  ${n.padEnd(20)} ${L.versionOf(n, h.os).padEnd(24)} amd64        provides ${(L.PKG[n] || n).split(" ").slice(0, 3).join(" ")}`,
          ),
        )
      );
    }
    if (a === "-L") {
      const n = argv[1];
      if (!h.pkgs.has(n)) return { stdout: "", stderr: `dpkg-query: package '${n}' is not installed\n`, code: 1 };
      return join(
        ["/.", "/usr", "/usr/bin"].concat(L.commandsIn(n, h.os).map(L.binPath), [
          `/usr/share/doc/${n}`,
          `/usr/share/doc/${n}/copyright`,
        ]),
      );
    }
    if (a === "-S") {
      const c = VFS.base(argv[1] || "");
      const p = L.packageOf(c, h.os);
      return p && h.pkgs.has(p)
        ? `${p}: ${L.binPath(c)}`
        : { stdout: "", stderr: `dpkg-query: no path found matching pattern ${argv[1]}\n`, code: 1 };
    }
    if (a === "-s" || a === "--status") {
      const n = argv[1];
      return h.pkgs.has(n)
        ? `Package: ${n}\nStatus: install ok installed\nVersion: ${L.versionOf(n, h.os)}`
        : {
            stdout: "",
            stderr: `dpkg-query: package '${n}' is not installed and no information is available\n`,
            code: 1,
          };
    }
    if (a === "-i")
      return (
        need(ctx, "dpkg: error: requested operation requires superuser privilege") || {
          stdout: "",
          stderr: IG.t(
            "ℹ .deb ファイルの直接インストールは未対応です。apt install <パッケージ名> を使ってください。\n",
          ),
          code: 1,
        }
      );
    return {
      stdout: "",
      stderr:
        "dpkg: need an action option\n\nType dpkg --help for help about installing and deinstalling packages [*];\nUse 'apt' or 'aptitude' for user-friendly package management;\n",
      code: 2,
    };
  };
  C.dnf = function* (argv, ctx) {
    const h = ctx.host;
    if (h.os !== "rhel")
      return {
        stdout: "",
        stderr: IG.t(
          `Command 'dnf' not found, but can be installed with:\nsudo apt install dnf\nℹ Ubuntu では apt を使います。\n`,
        ),
        code: 127,
      };
    const { f, pos } = opts(argv);
    const [verb, ...pkgs] = pos;
    const nonroot = {
      stdout: "",
      stderr: "Error: This command has to be run with superuser privileges (under the root user on most systems).\n",
      code: 1,
    };
    switch (verb) {
      case "install":
      case "reinstall":
        if (!root(ctx)) return nonroot;
        return yield* aptInstall(ctx, pkgs, f.y || f.assumeyes, true);
      case "remove":
      case "erase":
        if (!root(ctx)) return nonroot;
        return yield* aptRemove(ctx, pkgs, false, true, f.y || f.assumeyes);
      case "update":
      case "upgrade":
        if (!root(ctx)) return nonroot;
        return "Last metadata expiration check: 0:12:44 ago.\nDependencies resolved.\nNothing to do.\nComplete!";
      case "check-update":
        return "\nopenssl.x86_64              1:3.0.7-28.el9_4              rhel-9-for-x86_64-baseos-rpms";
      case "repolist":
        return "repo id                                              repo name\nrhel-9-for-x86_64-appstream-rpms                     Red Hat Enterprise Linux 9 for x86_64 - AppStream (RPMs)\nrhel-9-for-x86_64-baseos-rpms                        Red Hat Enterprise Linux 9 for x86_64 - BaseOS (RPMs)";
      case "list":
        return (
          "Installed Packages\n" +
          join(
            [...h.pkgs]
              .sort()
              .filter((n) => !pkgs[0] || IG.bash.globRe(pkgs[0]).test(n))
              .map(
                (n) =>
                  `${(n + ".x86_64").padEnd(40)} ${L.versionOf(n, h.os).padEnd(28)} @rhel-9-for-x86_64-baseos-rpms`,
              ),
          )
        );
      case "search":
        return (
          "========================= Name Matched: " +
          (pkgs[0] || "") +
          " =========================\n" +
          Object.keys(L.PKG)
            .filter((n) => L.knows(n, h.os))
            .filter((n) => n.includes(pkgs[0] || ""))
            .map((n) => `${n}.x86_64 : provides ${L.PKG[n]}`)
            .join("\n")
        );
      case "info":
        return L.knows(pkgs[0] || "", h.os)
          ? `Name         : ${pkgs[0]}\nVersion      : ${L.versionOf(pkgs[0], h.os).replace("-", "\nRelease      : ")}\nArchitecture : x86_64\nRepository   : ${h.pkgs.has(pkgs[0]) ? "@System" : "rhel-9-for-x86_64-appstream-rpms"}\nSummary      : provides ${L.PKG[pkgs[0]]}`
          : { stdout: "", stderr: "Error: No matching Packages to list\n", code: 1 };
      case "provides":
      case "whatprovides": {
        const c = VFS.base(pkgs[0] || "");
        const p = L.packageOf(c, h.os);
        return p
          ? `${p}-1.0-1.el9.x86_64 : provides ${L.commandsIn(p, h.os).join(" ")}\nRepo        : rhel-9-for-x86_64-baseos-rpms\nMatched from:\nFilename    : ${L.binPath(c)}`
          : { stdout: "", stderr: `Error: No matches found.\n`, code: 1 };
      }
      default:
        return { stdout: "", stderr: `No such command: ${verb}. Please use /usr/bin/dnf --help\n`, code: 1 };
    }
  };
  C.yum = C.dnf;
  C.rpm = (argv, ctx) => {
    const h = ctx.host;
    const a = argv[0];
    if (a === "-qa") return join([...h.pkgs].sort().map((n) => `${n}-${L.versionOf(n, h.os)}.x86_64`));
    if (a === "-q")
      return h.pkgs.has(argv[1])
        ? `${argv[1]}-${L.versionOf(argv[1], h.os)}.x86_64`
        : { stdout: `package ${argv[1]} is not installed\n`, stderr: "", code: 1 };
    if (a === "-qf") {
      const p = L.packageOf(VFS.base(argv[1] || ""), h.os);
      return p && h.pkgs.has(p)
        ? `${p}-1.0-1.el9.x86_64`
        : { stdout: `file ${argv[1]} is not owned by any package\n`, stderr: "", code: 1 };
    }
    if (a === "-ql")
      return h.pkgs.has(argv[1])
        ? join(L.commandsIn(argv[1], h.os).map(L.binPath))
        : { stdout: `package ${argv[1]} is not installed\n`, stderr: "", code: 1 };
    if (a === "-qi")
      return h.pkgs.has(argv[1])
        ? `Name        : ${argv[1]}\nVersion     : ${L.versionOf(argv[1], h.os).replace("-", "\nRelease     : ")}\nArchitecture: x86_64\nInstall Date: ${IG.strftime("%a %d %b %Y %T %p UTC", h.bootAt)}\nSummary     : provides ${L.PKG[argv[1]]}`
        : { stdout: `package ${argv[1]} is not installed\n`, stderr: "", code: 1 };
    return {
      stdout: "",
      stderr: IG.t("RPM version 4.16.1.3\nℹ rpm -qa / -q / -qf / -ql / -qi に対応しています。\n"),
      code: 1,
    };
  };

  /* ================================================================ misc tools / honest stubs */
  C.perl = (argv) =>
    argv[0] === "-v" || argv[0] === "--version"
      ? "\nThis is perl 5, version 34, subversion 0 (v5.34.0) built for x86_64-linux-gnu-thread-multi\n"
      : {
          stdout: "",
          stderr: IG.t(
            "ℹ Perl の実行はこのシミュレータでは未対応です（bash スクリプトや sed / awk は実行できます）。\n",
          ),
          code: 1,
        };
  C.git = (argv) =>
    argv[0] === "--version"
      ? "git version 2.34.1"
      : { stdout: "", stderr: IG.t("ℹ git の操作はこのシミュレータでは未対応です。\n"), code: 1 };
  C.tmux = () => ({
    stdout: "",
    stderr: IG.t("ℹ tmux / screen のような端末多重化はブラウザのシミュレータでは再現できません。\n"),
    code: 1,
  });
  C.screen = C.tmux;
  C.strace = () => ({ stdout: "", stderr: IG.t("ℹ strace（システムコールのトレース）は未対応です。\n"), code: 1 });
  /* nginx as the images have it: no systemd, the errors of a test also go to its log (/dev/stderr) */
  function nginxInside(argv, ctx) {
    const h = ctx.host;
    const say = (stderr, code = 0) => ({ stdout: "", stderr, code });
    const own = !h.system.applets && IG.inside.programName(h.inside.image.meta) !== "nginx"; // installed with apt-get
    const build = own
      ? IG.servers.isUbuntu(h)
        ? "1.24.0 (Ubuntu)"
        : "1.22.1"
      : h.inside.image.meta.version || "1.27.3";
    const version = `nginx version: nginx/${build}\n`;
    if (argv.includes("-v")) return say(version);
    if (argv.includes("-V"))
      return say(
        `${version}built by gcc 12.2.0 (Debian 12.2.0-14)\nbuilt with OpenSSL 3.0.15 3 Sep 2024\nTLS SNI support enabled\nconfigure arguments: --prefix=/etc/nginx --sbin-path=/usr/sbin/nginx --modules-path=/usr/lib/nginx/modules --conf-path=/etc/nginx/nginx.conf --error-log-path=/var/log/nginx/error.log --http-log-path=/var/log/nginx/access.log --pid-path=/var/run/nginx.pid --lock-path=/var/run/nginx.lock --user=nginx --group=nginx --with-compat --with-file-aio --with-threads --with-http_ssl_module --with-http_v2_module --with-http_v3_module\n`,
      );
    const pid = `${41 + (Math.floor(ctx.world.now() / 1000) % 50)}`;
    const why = IG.servers.nginxProblem(h);
    const bad = why && `${IG.servers.nginxStamp(h)} ${why.replace("] ", `] ${pid}#${pid}: `)}\nnginx: ${why}\n`;
    if (argv.includes("-t") || argv.includes("-T")) {
      if (bad) return say(`${bad}nginx: configuration file /etc/nginx/nginx.conf test failed\n`, 1);
      return {
        stdout: argv.includes("-T")
          ? IG.nginx
              .files(h)
              .map((p) => `# configuration file ${p}:\n${h.vfs.read(p)}\n`)
              .join("")
          : "",
        stderr:
          "nginx: the configuration file /etc/nginx/nginx.conf syntax is ok\nnginx: configuration file /etc/nginx/nginx.conf test is successful\n",
        code: 0,
      };
    }
    const running = !!IG.servers.up(h, "nginx");
    if (argv.includes("-s")) {
      const sig = argv[argv.indexOf("-s") + 1];
      if (!/^(stop|quit|reopen|reload)$/.test(sig || ""))
        return say(sig ? `nginx: invalid option: "-s ${sig}"\n` : 'nginx: option "-s" requires parameter\n', 1);
      if (bad) return say(bad, 1);
      if (!running) return say('nginx: [error] invalid PID number "" in "/var/run/nginx.pid"\n', 1);
      if (sig === "reload") IG.servers.nginxReload(h);
      if (sig === "stop" || sig === "quit") IG.servers.stop(h, "nginx");
      return say(`${IG.servers.nginxStamp(h)} [notice] ${pid}#${pid}: signal process started\n`);
    }
    const [port] = IG.nginx.ports(h);
    const taken = `nginx: [emerg] bind() to 0.0.0.0:${port} failed (98: Address already in use)\n`;
    return say(
      bad || (running ? `${taken.repeat(5)}nginx: [emerg] still could not bind()\n` : ""),
      bad || running ? 1 : 0,
    );
  }
  C.nginx = (argv, ctx) => {
    if (ctx.inside) return nginxInside(argv, ctx);
    const h = ctx.host;
    if (argv.includes("-v")) return { stdout: "", stderr: "nginx version: nginx/1.24.0 (Ubuntu)\n", code: 0 };
    if (argv.includes("-V"))
      return {
        stdout: "",
        stderr:
          "nginx version: nginx/1.24.0 (Ubuntu)\nbuilt with OpenSSL 3.0.13 30 Jan 2024\nTLS SNI support enabled\nconfigure arguments: --with-cc-opt='-g -O2' --prefix=/usr/share/nginx --conf-path=/etc/nginx/nginx.conf --http-log-path=/var/log/nginx/access.log --error-log-path=stderr --lock-path=/var/lock/nginx.lock --pid-path=/run/nginx.pid\n",
        code: 0,
      };
    const err = h.checks.nginx ? h.checks.nginx(h) : nginxCheck(h);
    if (argv.includes("-t") || argv.includes("-T")) {
      if (!root(ctx))
        return {
          stdout: "",
          stderr: IG.t(
            '{0} [warn] 2412#2412: the "user" directive makes sense only if the master process runs with super-user privileges, ignored in /etc/nginx/nginx.conf:1\nnginx: [alert] could not open error log file: open() "/var/log/nginx/error.log" failed (13: Permission denied)\nnginx: the configuration file /etc/nginx/nginx.conf syntax is ok\n{0} [emerg] 2412#2412: open() "/run/nginx.pid" failed (13: Permission denied)\nnginx: configuration file /etc/nginx/nginx.conf test failed\nℹ sudo nginx -t で実行してください。\n',
            { 0: IG.strftime("%Y/%m/%d %T", ctx.world.now()) },
          ),
          code: 1,
        };
      if (err)
        return {
          stdout: "",
          stderr: err.join("\n") + "\nnginx: configuration file /etc/nginx/nginx.conf test failed\n",
          code: 1,
        };
      const dump = argv.includes("-T")
        ? IG.nginx
            .files(ctx.host)
            .map((p) => `# configuration file ${p}:\n${ctx.vfs.read(p)}`)
            .join("\n")
        : "";
      return {
        stdout: dump,
        stderr:
          "nginx: the configuration file /etc/nginx/nginx.conf syntax is ok\nnginx: configuration file /etc/nginx/nginx.conf test is successful\n",
        code: 0,
      };
    }
    if (argv.includes("-s")) {
      const sig = argv[argv.indexOf("-s") + 1];
      if (!root(ctx))
        return { stdout: "", stderr: "nginx: [alert] kill(813, 1) failed (1: Operation not permitted)\n", code: 1 };
      if (h.svcState("nginx") !== "active")
        return { stdout: "", stderr: 'nginx: [error] invalid PID number "" in "/run/nginx.pid"\n', code: 1 };
      if (sig === "reload" && err) return { stdout: "", stderr: err.join("\n") + "\n", code: 1 };
      if (sig === "stop" || sig === "quit") h.setSvc("nginx", "inactive");
      return "";
    }
    return {
      stdout: "",
      stderr: IG.t(
        "ℹ nginx は systemctl で操作します（sudo systemctl restart nginx）。設定テストは sudo nginx -t です。\n",
      ),
      code: 1,
    };
  };
  C.logrotate = (argv, ctx) => {
    const conf = argv.filter((a) => !a.startsWith("-"))[0] || "/etc/logrotate.conf";
    const debug = argv.includes("-d") || argv.includes("--debug");
    const force = argv.includes("-f") || argv.includes("--force");
    if (!root(ctx) && !debug)
      return {
        stdout: "",
        stderr: `error: error setting owner of /var/lib/logrotate/status.tmp to uid 0 and gid 0: Operation not permitted\n`,
        code: 1,
      };
    const fs = ctx.vfs;
    const files = [];
    const read = (p) => {
      const t = fs.read(ctx.resolve(p));
      if (!t) return;
      for (const m of t.matchAll(/^([^\s{}#][^{]*?)\s*\{([\s\S]*?)\}/gm))
        for (const f of m[1].trim().split(/\s+/)) files.push({ f, body: m[2] });
      for (const m of t.matchAll(/^include\s+(\S+)/gm))
        for (const k of fs.walk(m[1]).filter((x) => fs.isFile(x))) read(k);
    };
    read(conf);
    const o = out();
    for (const { f, body } of files) {
      for (const p of IG.bash.globRe ? [f] : [f]) {
        const abs = ctx.resolve(p);
        if (!fs.exists(abs)) {
          if (debug) o.e(`considering log ${p}\n  log ${p} does not exist -- skipping`, 0);
          continue;
        }
        if (debug) {
          o.e(
            `rotating pattern: ${p}  ${/weekly/.test(body) ? "weekly" : "daily"} (${(body.match(/rotate (\d+)/) || [0, 4])[1]} rotations)\nconsidering log ${p}\n  log needs rotating: ${force ? "yes (forced)" : "no"}`,
            0,
          );
          continue;
        }
        if (!force) continue;
        const n = fs.node(abs);
        const comp = /\bcompress\b/.test(body) && !/delaycompress/.test(body);
        if (/copytruncate/.test(body)) {
          fs.write(abs + ".1" + (comp ? ".gz" : ""), (comp ? IG.compressMarks.gzip : "") + n.content, {
            owner: n.owner,
            group: n.group,
            mode: n.mode,
            size: comp ? IG.squeezedSize("gzip", n.content, n.size) : n.size,
          });
          n.content = "";
          n.size = undefined;
        } else {
          fs.rename(abs, abs + ".1");
          fs.write(abs, "", { owner: n.owner, group: n.group, mode: n.mode });
          if (comp) {
            const r = fs.node(abs + ".1");
            fs.write(abs + ".1.gz", IG.compressMarks.gzip + r.content, {
              owner: n.owner,
              group: n.group,
              mode: n.mode,
              size: IG.squeezedSize("gzip", r.content, r.size),
            });
            fs.remove(abs + ".1");
          }
        }
      }
    }
    ctx.world.reconcile();
    return o.r();
  };
  C.man = (argv, ctx) => {
    if (argv[0] === "-k") return C.apropos(argv.slice(1), ctx);
    if (argv[0] === "-f") return C.whatis(argv.slice(1), ctx);
    const name = argv.filter((a) => !a.startsWith("-") && !/^\d[a-z]?$/.test(a))[0]; // `man 5 crontab`
    if (!name) return { stdout: "", stderr: "What manual page do you want?\nFor example, try 'man man'.\n", code: 1 };
    const page = IG.manpages && IG.manpages.man(name);
    if (!page)
      return {
        stdout: "",
        stderr: IG.t(
          `No manual entry for {0}\nℹ 名前が分からないときは apropos <やりたいこと> で探せます（例: apropos ディスク 空き）。\n`,
          { 0: name },
        ),
        code: 16,
      };
    return page;
  };
  C.info = C.man;
  C.whatis = (argv) => {
    const names = argv.filter((a) => !a.startsWith("-"));
    if (!names.length) return { stdout: "", stderr: "whatis what?\n", code: 1 };
    const found = names.filter((n) => IG.manpages.has(n));
    return {
      stdout: join(found.map((n) => IG.manpages.line(n))),
      stderr: join(names.filter((n) => !found.includes(n)).map((n) => `${n}: nothing appropriate.`)),
      code: found.length === names.length ? 0 : 16,
    };
  };
  // Real apropos searches names and NAME lines; this one also takes 「やりたいこと」 in plain words and adds the matching recipes.
  C.apropos = (argv) => {
    const words = argv.filter((a) => !a.startsWith("-"));
    if (!words.length)
      return { stdout: "", stderr: IG.t("apropos what?\nℹ 例: apropos socket / apropos ポート 使用中\n"), code: 1 };
    const r = IG.cmdref.apropos(words);
    if (!r.cmds.length && !r.tasks.length)
      return { stdout: "", stderr: `${words.join(" ")}: nothing appropriate.\n`, code: 16 };
    const out = r.cmds.map((e) => IG.manpages.line(e.name, r.plain ? IG.cmdref.lead(e.ja) : e.en));
    if (r.tasks.length) {
      out.push("", IG.t("ℹ やりたいこと別のレシピ（コマンド辞典より）:"));
      for (const t of r.tasks) out.push(`  ■ ${t.q}`, ...t.do.slice(0, 3).map(([c, n]) => `      $ ${c}    # ${n}`));
    }
    return join(out);
  };
  C.whereis = (argv, ctx) =>
    join(
      argv.map((n) => {
        const w = ctx.shell.which(n);
        return `${n}:${w ? " " + w.path : ""}${IG.manpages && IG.manpages.desc(n) ? ` /usr/share/man/man1/${n}.1.gz` : ""}`;
      }),
    );
  C.which = (argv, ctx) => {
    const all = argv.includes("-a");
    const names = argv.filter((a) => !a.startsWith("-"));
    const res = names.map((n) => {
      const w = ctx.shell.which(n);
      return w && (!w.registered || ctx.host.hasCommand(n))
        ? all && w.path.startsWith("/usr/bin/")
          ? `${w.path}\n/bin/${n}`
          : w.path
        : null;
    });
    return { stdout: join(res.filter(Boolean)), stderr: "", code: res.every(Boolean) ? 0 : 1 };
  };
  C.bash = (argv, ctx) => {
    const sh = ctx.shell;
    const LONG = { x: "xtrace", n: "noexec", e: "errexit", u: "nounset", v: "verbose", f: "noglob", C: "noclobber", a: "allexport", E: "errtrace", T: "functrace" }; // prettier-ignore
    const set = {};
    let inline = false; // -c
    let reads = false; // -s: the commands come from the input
    let i = 0;
    for (; argv[i] && /^[-+]./.test(argv[i]); i++) {
      if (argv[i] === "--") {
        i++;
        break;
      }
      if (/^--(norc|noprofile|login|posix|restricted|noediting)$/.test(argv[i])) continue;
      if (argv[i] === "--version")
        return "GNU bash, version 5.1.16(1)-release (x86_64-pc-linux-gnu)\nCopyright (C) 2020 Free Software Foundation, Inc.\nLicense GPLv3+: GNU GPL version 3 or later <http://gnu.org/licenses/gpl.html>\n\nThis is free software; you are free to change and redistribute it.\nThere is NO WARRANTY, to the extent permitted by law.";
      const on = argv[i][0] === "-";
      for (const c of argv[i].slice(1)) {
        if (c === "c") inline = true;
        else if (c === "s") reads = true;
        else if (c === "o" || c === "O") set[argv[++i]] = on;
        else if (LONG[c]) set[LONG[c]] = on;
        else if (!"ilrBhmp".includes(c)) {
          const text = `${ctx.name}: ${argv[i]}: invalid option\n`;
          return { stdout: "", stderr: text + "Usage:\tbash [GNU long option] [option] ...\n\tbash [GNU long option] [option] script-file ...\n", code: 2 }; // prettier-ignore
        }
      }
    }
    const { noexec } = set;
    // what goes wrong in a script is said in the words of the shell that reads it
    const run = function* (text, words) {
      const { frame } = sh;
      const was = frame.shell;
      frame.shell = ctx.name === "sh" ? "sh" : "bash";
      try {
        return { stdout: "", stderr: "", code: yield* sh.runScript(text, words, ctx.io, { set, noexec, inline, words: [ctx.typed, ...argv] }) }; // prettier-ignore
      } finally {
        frame.shell = was;
      }
    };
    if (inline) {
      if (argv[i] === undefined)
        return { stdout: "", stderr: `${ctx.name}: -c: option requires an argument\n`, code: 2 };
      return run(argv[i], [argv[i + 1] || ctx.typed, ...argv.slice(i + 2)]);
    }
    if (argv[i] && !reads) {
      const p = ctx.resolve(argv[i]);
      const n = ctx.vfs.node(p);
      if (!n) return { stdout: "", stderr: `${ctx.name}: ${argv[i]}: No such file or directory\n`, code: 127 };
      if (n.type === "d") return { stdout: "", stderr: `${ctx.name}: ${argv[i]}: Is a directory\n`, code: 126 };
      if (!ctx.shell.canRead(p))
        return { stdout: "", stderr: `${ctx.name}: ${argv[i]}: Permission denied\n`, code: 126 };
      return run(n.content, [argv[i], ...argv.slice(i + 1)]);
    }
    if (ctx.hasStdin) return run(ctx.stdin, [ctx.name, ...argv.slice(i)]);
    // nothing to read: a shell in the shell, until `exit` (without a terminal it ends at once)
    if (ctx.io.stdin && ctx.io.stdin.tty) {
      const login = argv.some((a) => /^(-l|--login)$/.test(a));
      const via = ctx.inside ? undefined : "bash";
      if (login && ctx.name === "bash")
        sh.open(ctx.user, { login, env: sh.loginEnv(ctx.user, sh.handedOn()), via, cwd: ctx.cwd }); // prettier-ignore
      else sh.open(ctx.user, { via, shell: ctx.name === "bash" ? "bash" : "sh" });
    }
    return "";
  };
  C.sh = C.bash;
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
