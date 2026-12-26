/* redis-cli: one command, commands from a file or a pipe, or a prompt of its own. The server is a container, a pod or a
 * service of a host; its data is in js/sim/redis.js. */
(function (IG) {
  "use strict";
  const { commands: C } = IG;
  const fail = (stderr, code = 1) => ({ stdout: "", stderr: stderr + "\n", code });

  /* ---------------------------------------------------------------- answers as the terminal and as a pipe get them */
  // "text" with everything but ASCII as bytes, the way redis-cli writes it
  const quoted = (s) =>
    `"${Array.from(new TextEncoder().encode(s), (b) => {
      const c = String.fromCharCode(b);
      if (c === '"' || c === "\\") return "\\" + c;
      if (c === "\n") return "\\n";
      if (c === "\r") return "\\r";
      if (c === "\t") return "\\t";
      return b < 32 || b > 126 ? "\\x" + b.toString(16).padStart(2, "0") : c;
    }).join("")}"`;
  function pretty(r, prefix = "") {
    if (r === null) return "(nil)\n";
    if (typeof r === "number") return `(integer) ${r}\n`;
    if (typeof r === "string") return quoted(r) + "\n";
    if (r.ok) return r.ok + "\n";
    if (r.error) return `(error) ${r.error}\n`;
    if (!r.length) return "(empty array)\n";
    const width = String(r.length).length;
    const inner = prefix + " ".repeat(width + 2);
    return r.map((v, i) => `${i ? prefix : ""}${String(i + 1).padStart(width)}) ${pretty(v, inner)}`).join("");
  }
  const plain = (r) =>
    r === null ? "\n" : Array.isArray(r) ? r.map(plain).join("") : `${r.ok || (r.error ? r.error + "\n" : r)}\n`;
  // these answer with a text of several lines, which is never quoted
  const AS_IS = /^(info|client list|memory doctor)\b/i;

  /** The words of a line: quotes and escapes as redis-cli reads them. Null: the quotes do not match. */
  function words(line) {
    const out = [];
    const re = /\s*(?:"((?:[^"\\]|\\[\s\S])*)"|'((?:[^'\\]|\\[\s\S])*)'|([^\s"']\S*))(?=\s|$)|\s+$/y;
    while (re.lastIndex < line.length) {
      const m = re.exec(line);
      if (!m) return null;
      if (m[1] !== undefined)
        out.push(
          m[1].replace(/\\(x([0-9a-f]{2})|[\s\S])/gi, (_, c, hex) =>
            hex ? String.fromCharCode(parseInt(hex, 16)) : ({ n: "\n", r: "\r", t: "\t" }[c] ?? c),
          ),
        );
      else if (m[2] !== undefined) out.push(m[2].replace(/\\'/g, "'"));
      else if (m[3] !== undefined) out.push(m[3]);
    }
    return out;
  }

  /* ---------------------------------------------------------------- the connection */
  const WHY = { refused: "Connection refused", timeout: "Connection timed out", unreachable: "No route to host" };
  class Client {
    constructor(ctx, o) {
      this.ctx = ctx;
      this.o = o;
      this.me = { db: o.db };
    }
    /** The host that runs the server, or why there is none. */
    server() {
      const { host, port } = this.o;
      const hole = IG.tunnelAt(this.ctx.host, String(port)); // ssh -L 6379:localhost:6379
      const from = hole ? { kind: "host", host: hole.from.name } : this.ctx.from;
      const to = this.ctx.world.peer(hole ? hole.host : host, hole ? Number(hole.port) || 6379 : port, from);
      const lost = (text) => ({ why: `Could not connect to Redis at ${host}:${port}: ${text}` });
      if (to.why === "name")
        return lost(
          this.ctx.inside && this.ctx.inside.system.applets ? "Name does not resolve" : "Name or service not known",
        );
      if (to.why === "reset") return { why: "Error: Server closed the connection" };
      if (to.why) return lost(WHY[to.why]);
      if (to.sock.svc !== "redis-server")
        return {
          why: to.sock.serve
            ? 'Error: Protocol error, got "H" as reply type byte'
            : "Error: Server closed the connection",
        };
      return { h: to.c ? to.c.inside : to.h, c: to.c };
    }
    /** One command: {out} or {err}. */
    ask(argv) {
      const { h, c, why } = this.server();
      if (why) return { err: why + "\n", lost: true };
      if (!h.redis) IG.redis.open(h);
      if (this.o.password && this.me.password === undefined) {
        const r = IG.redis.call(h, ["AUTH", this.o.password], this.me);
        this.me.password = this.me.password || "";
        if (r.error) this.ctx.err(`AUTH failed: ${r.error}\n`);
      }
      const name = argv[0].toLowerCase();
      if (name === "shutdown") {
        if (!/^nosave$/i.test(argv[1] || "")) IG.redis.keep(h);
        if (c) this.ctx.world.docker.stop(c);
        else h.runSystemctl ? h.runSystemctl("stop", "redis-server") : null;
        return { out: "" };
      }
      if (/^(subscribe|psubscribe|monitor|blpop|brpop)$/.test(name)) {
        const first = name === "monitor" ? { ok: "OK" } : /subscribe/.test(name) ? [name, argv[1] || "", 1] : null;
        this.ctx.shell.pass(Infinity);
        return {
          out: first ? this.text(first, argv) : "",
          note: IG.t("ℹ 終わらないプログラムなので、ここで Ctrl+C を押した扱いにしました。\n"),
        };
      }
      const r = IG.redis.call(h, argv, this.me);
      return { out: this.text(r, argv), failed: !!(r && r.error) };
    }
    text(r, argv) {
      if (this.o.raw || (typeof r === "string" && AS_IS.test(argv.join(" ")))) return plain(r);
      return pretty(r);
    }
    /* the prompt */
    get name() {
      return "redis-cli";
    }
    stop() {
      return { done: true };
    }
    prompt() {
      if (this.server().why) return "not connected> ";
      const { db, multi } = this.me;
      return `${this.o.host}:${this.o.port}${db ? `[${db}]` : ""}${multi ? "(TX)" : ""}> `;
    }
    line(raw) {
      if (!raw.trim()) return {};
      const argv = words(raw);
      if (!argv) return { out: "Invalid argument(s)\n" };
      const name = argv[0].toLowerCase();
      if (name === "exit" || name === "quit") return { done: true };
      if (name === "clear") {
        this.ctx.clear();
        return {};
      }
      if (name === "help" || name === "?") return { out: help(this.o.version, argv[1]) };
      if (name === "connect" && argv[2]) {
        Object.assign(this.o, { host: argv[1], port: Number(argv[2]) });
        this.me = { db: 0 };
        const { why } = this.server();
        return why ? { err: why + "\n" } : {};
      }
      const r = this.ask(argv);
      return { out: r.out || "", err: (r.err || "") + (r.note || "") };
    }
  }
  const help = (version, about) =>
    about && !about.startsWith("@")
      ? IG.redis.commands().includes(about.toLowerCase())
        ? `\n  ${about.toUpperCase()}\n\n`
        : "\n"
      : `redis-cli ${version}\nTo get help about Redis commands type:\n      "help @<group>" to get a list of commands in <group>\n      "help <command>" for help on <command>\n      "help <tab>" to get a list of possible help topics\n      "quit" to exit\n\nTo set redis-cli preferences:\n      ":set hints" enable online hints\n      ":set nohints" disable online hints\nSet your preferences in ~/.redisclirc\n`;

  /* ================================================================ redis-cli */
  const USAGE = `Usage: redis-cli [OPTIONS] [cmd [arg [arg ...]]]
  -h <hostname>      Server hostname (default: 127.0.0.1).
  -p <port>          Server port (default: 6379).
  -a <password>      Password to use when connecting to the server.
                     You can also use the REDISCLI_AUTH environment
                     variable to pass this password more safely
                     (if both are used, this argument takes precedence).
  -u <uri>           Server URI on format redis://user:password@host:port/dbnum
  -r <repeat>        Execute specified command N times.
  -i <interval>      When -r is used, waits <interval> seconds per command.
  -n <db>            Database number.
  -x                 Read last argument from STDIN.
  --raw              Use raw formatting for replies (default when STDOUT is
                     not a tty).
  --no-raw           Force formatted output even when STDOUT is not a tty.
  --scan             List all keys using the SCAN command.
  --pattern <pat>    Keys pattern when using the --scan option (default: *).
  --help             Output this help and exit.
  --version          Output version and exit.

Examples:
  redis-cli -u redis://default:PASSWORD@localhost:6379/0
  cat /etc/passwd | redis-cli -x set mypasswd
  redis-cli -r 100 lpush mylist x

When no command is given, redis-cli starts in interactive mode.
Type "help" in interactive mode for information on available commands
and settings.

`;
  C["redis-cli"] = (argv, ctx) => {
    const version = IG.redis.versionOf(ctx.host);
    const o = {
      host: "127.0.0.1",
      port: 6379,
      db: 0,
      password: (ctx.env || {}).REDISCLI_AUTH,
      version,
      repeat: 1,
      every: 0,
    };
    let i = 0;
    let last = false;
    let scan = null;
    let warn = "";
    for (; i < argv.length && argv[i].startsWith("-"); i++) {
      const a = argv[i];
      const next = () => argv[++i];
      if (a === "-h") o.host = next();
      else if (a === "-p") o.port = Number(next());
      else if (a === "-n") o.db = Number(next()) || 0;
      else if (a === "-a" || a === "--pass") {
        o.password = next();
        warn = "Warning: Using a password with '-a' or '-u' option on the command line interface may not be safe.\n";
      } else if (a === "--user") next();
      else if (a === "-u") {
        const m = /^rediss?:\/\/(?:([^:@/]*)(?::([^@/]*))?@)?([^:/]+)?(?::(\d+))?(?:\/(\d+))?$/.exec(next() || "");
        if (!m) return fail("Invalid URI scheme");
        Object.assign(o, { host: m[3] || o.host, port: Number(m[4] || 6379), db: Number(m[5] || 0) });
        if (m[2] || m[1]) {
          o.password = m[2] || m[1];
          warn = "Warning: Using a password with '-a' or '-u' option on the command line interface may not be safe.\n";
        }
      } else if (a === "-r") o.repeat = Math.min(100, Number(next()) || 1);
      else if (a === "-i") o.every = Number(next()) || 0;
      else if (a === "-x") last = true;
      else if (a === "--raw") o.raw = true;
      else if (a === "--no-raw") o.raw = false;
      else if (a === "--no-auth-warning") o.quiet = true;
      else if (a === "--scan") scan = "*";
      else if (a === "--pattern") scan = next();
      else if (a === "--version" || a === "-v") return `redis-cli ${version}\n`;
      else if (a === "--help") return USAGE;
      else return fail(`Unrecognized option or bad number of args for: '${a}'`);
    }
    if (i > argv.length) return fail(`Unrecognized option or bad number of args for: '${argv[argv.length - 1]}'`);
    if (warn && !o.quiet) ctx.err(warn);
    const cmd = argv.slice(i);
    const tty = !!(ctx.io.fd[1] && ctx.io.fd[1].term);
    if (o.raw === undefined) o.raw = !tty;
    const me = new Client(ctx, o);
    if (last) cmd.push(ctx.stdin);
    if (scan !== null) {
      const r = me.server();
      if (r.why) return fail(r.why);
      return IG.redis
        .call(r.h, ["KEYS", scan], me.me)
        .map((k) => k + "\n")
        .join("");
    }
    if (cmd.length) {
      let code = 0;
      for (let n = 0; n < o.repeat; n++) {
        const r = me.ask(cmd);
        if (r.out) ctx.out(r.out);
        if (r.err || r.note) ctx.err((r.err || "") + (r.note || ""));
        if (r.lost || r.failed) code = 1;
        if (r.lost) break;
        if (o.every) ctx.shell.pass(o.every * 1000);
      }
      return { stdout: "", stderr: "", code };
    }
    // commands from a file or a pipe
    if (ctx.hasStdin || !ctx.io.stdin.tty) {
      for (const l of ctx.stdin.split("\n")) {
        if (!l.trim()) continue;
        const r = me.line(l);
        if (r.done) break;
        if (r.out) ctx.out(r.out);
        if (r.err) ctx.err(r.err);
        if (/^Could not connect/.test(r.err || "")) return { stdout: "", stderr: "", code: 1 };
      }
      return "";
    }
    ctx.shell.repl = me;
    const { why } = me.server();
    return why ? { stdout: "", stderr: why + "\n", code: 0 } : "";
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
