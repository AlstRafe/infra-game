/* PostgreSQL clients: psql (one-shot -c/-f and the interactive prompt with its backslash commands),
 * pg_isready, createdb/dropdb/createuser/dropuser. The server (roles, tables, pg_hba.conf, SQL) is
 * sim/pg.js; connections go through IG.pg.connect like a real client: socket or TCP, firewall,
 * listen_addresses, pg_hba.conf, password from PGPASSWORD / ~/.pgpass / the URI. */
(function (IG) {
  "use strict";
  const C = IG.commands;
  const ok = (stdout) => ({ stdout, stderr: "", code: 0 });
  const fail = (stderr, code = 1) => ({ stdout: "", stderr: stderr.endsWith("\n") ? stderr : stderr + "\n", code });
  const PG = () => IG.pg;

  // psql's arguments: options, a URI or dbname, then a user name
  function parseArgs(argv0, env) {
    // -tA = -t -A (boolean flags written together)
    const argv = argv0.flatMap((a) =>
      /^-[tAxqlXwWVea1]+[cfdhpUFv]?$/.test(a) && a.length > 2 ? [...a.slice(1)].map((c) => "-" + c) : [a],
    );
    const o = { cmds: [], vars: {} };
    const val = (i) => argv[i + 1];
    const pos = [];
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      const long = /^--([\w-]+)(?:=(.*))?$/.exec(a);
      const take = (k) => {
        if (long) return long[2] !== undefined ? long[2] : argv[++i];
        return a.length > 2 ? a.slice(2) : (i++, val(i - 1));
      };
      const key = long ? long[1] : /^-[A-Za-z0-9?]/.test(a) ? a[1] : null;
      if (!key) {
        pos.push(a);
        continue;
      }
      switch (key) {
        case "h":
        case "host":
          o.host = take();
          break;
        case "p":
        case "port":
          o.port = take();
          break;
        case "U":
        case "username":
          o.user = take();
          break;
        case "d":
        case "dbname":
          o.db = take();
          break;
        case "c":
        case "command":
          o.cmds.push({ c: take() });
          break;
        case "f":
        case "file":
          o.cmds.push({ f: take() });
          break;
        case "F":
        case "field-separator":
          o.sep = take();
          break;
        case "v":
        case "set":
        case "variable": {
          const [k, v] = String(take() || "").split("=");
          o.vars[k] = v ?? "";
          break;
        }
        case "P":
        case "pset":
          take();
          break;
        case "l":
        case "list":
          o.list = true;
          break;
        case "t":
        case "tuples-only":
          o.tuples = true;
          break;
        case "A":
        case "no-align":
          o.unaligned = true;
          break;
        case "x":
        case "expanded":
          o.expanded = true;
          break;
        case "q":
        case "quiet":
          o.quiet = true;
          break;
        case "X":
        case "no-psqlrc":
        case "w":
        case "no-password":
        case "1":
        case "single-transaction":
        case "e":
        case "a":
          break;
        case "W":
        case "password":
          o.askPw = true;
          break;
        case "V":
        case "version":
          o.version = true;
          break;
        case "?":
        case "help":
          o.help = true;
          break;
        default:
          o.bad = a;
      }
    }
    if (o.bad === undefined) {
      // psql "host=db01 port=5432 user=app dbname=shop", also after -d
      if (o.db && /^postgres(ql)?:\/\/|^\w+ *=/.test(o.db)) {
        pos.unshift(o.db);
        o.db = undefined;
      }
      if (/^\w+ *=/.test(pos[0] || ""))
        for (const [, k, v] of pos.shift().matchAll(/(\w+) *= *('(?:[^'\\]|\\.)*'|\S*)/g)) {
          const key = {
            host: "host",
            hostaddr: "host",
            port: "port",
            user: "user",
            password: "password",
            dbname: "db",
          }[k];
          if (key && o[key] === undefined) o[key] = v.replace(/^'(.*)'$/s, "$1").replace(/\\(.)/g, "$1");
        }
      const uri = pos.find((x) => /^postgres(ql)?:\/\//.test(x));
      if (uri) {
        const m = /^postgres(?:ql)?:\/\/(?:([^:@/]*)(?::([^@/]*))?@)?([^:/?]*)(?::(\d+))?(?:\/([^?]*))?/.exec(uri);
        if (m) {
          if (m[1]) o.user = o.user || decodeURIComponent(m[1]);
          if (m[2] !== undefined) o.password = decodeURIComponent(m[2]);
          if (m[3]) o.host = o.host || m[3];
          if (m[4]) o.port = o.port || m[4];
          if (m[5]) o.db = o.db || decodeURIComponent(m[5]);
        }
        pos.splice(pos.indexOf(uri), 1);
      }
      if (pos[0] !== undefined && o.db === undefined) o.db = pos.shift();
      if (pos[0] !== undefined && o.user === undefined) o.user = pos.shift();
      if (pos.length) o.extra = pos[0];
    }
    o.host = o.host || env.PGHOST || null;
    o.port = o.port || env.PGPORT || "5432";
    return o;
  }
  const USAGE = `psql is the PostgreSQL interactive terminal.

Usage:
  psql [OPTION]... [DBNAME [USERNAME]]

General options:
  -c, --command=COMMAND    run only single command (SQL or internal) and exit
  -d, --dbname=DBNAME      database name to connect to
  -f, --file=FILENAME      execute commands from file, then exit
  -l, --list               list available databases, then exit
  -v, --set=, --variable=NAME=VALUE
                           set psql variable NAME to VALUE (e.g. -v ON_ERROR_STOP=1)
  -V, --version            output version information, then exit

Output format options:
  -A, --no-align           unaligned table output mode
  -F, --field-separator=STRING
                           field separator for unaligned output (default: "|")
  -t, --tuples-only        print rows only
  -x, --expanded           turn on expanded table output

Connection options:
  -h, --host=HOSTNAME      database server host or socket directory
  -p, --port=PORT          database server port (default: "5432")
  -U, --username=USERNAME  database user name
  -w, --no-password        never prompt for password
  -W, --password           force password prompt (should happen automatically)
`;
  const HELP_META = `General
  \\q                     quit psql
  \\c[onnect] [DBNAME [USER]]
                         connect to new database
  \\conninfo              display information about current connection
  \\x                     toggle expanded output

Informational
  \\l[+]                  list databases
  \\dt[+] [PATTERN]       list tables
  \\d     NAME            describe table
  \\di                    list indexes
  \\du                    list roles
  \\dp, \\z [PATTERN]      list table access privileges
  \\dn                    list schemas
`;

  /* ---------------------------------------------------------------- the session */
  class Psql {
    constructor(ctx, o, conn) {
      this.ctx = ctx;
      this.o = o;
      this.conn = conn;
      this.fmt = { tuples: o.tuples, unaligned: o.unaligned, expanded: o.expanded, sep: o.sep, quiet: o.quiet };
      this.buf = "";
      this.conn.start = ctx.world.now();
    }
    get s() {
      return PG().state(this.conn.h);
    }
    name = "psql";
    eof() {
      return { out: "\\q\n", done: true };
    }
    stop() {
      this.buf = "";
      return {};
    }
    prompt() {
      const sup = (this.s.roles[this.conn.user] || {}).super;
      const block = this.conn.failed ? "!" : this.conn.saved ? "*" : "";
      return `${this.conn.db}${this.buf.trim() ? "-" : "="}${block}${sup ? "#" : ">"}`;
    }
    // run SQL text: returns {out, err, failed}
    sql(text, where) {
      let out = "",
        err = "",
        failed = false;
      for (const r of PG().run(this.conn, text, { stop: !!where && where.stop })) {
        if (r.notice) err += r.notice + "\n";
        if (r.error) {
          err += (where && where.prefix ? where.prefix : "") + "ERROR:  " + r.error + "\n";
          failed = true;
          if (where && where.stop) break;
          continue;
        }
        out += PG().format(r, this.fmt) || "";
      }
      return { out, err, failed };
    }
    table(title, cols, rows) {
      const r = { cols: cols.map((n) => ({ name: n })), rows };
      let text = PG().format(r, this.fmt);
      if (!this.fmt.tuples && !this.fmt.unaligned && !this.fmt.expanded) {
        const w = text.split("\n")[1].length;
        text = " ".repeat(Math.max(0, Math.floor((w - title.length) / 2))) + title + "\n" + text;
      }
      return text;
    }
    // a backslash command: returns {out, err, quit}
    meta(line) {
      const [cmd, ...args] = line.trim().split(/\s+/);
      const s = this.s;
      const db = s.dbs[this.conn.db];
      const priv = (t) =>
        Object.entries(t.grants)
          .filter(([, set]) => set.size)
          .map(
            ([w, set]) =>
              `${w === "PUBLIC" ? "" : w}=${[...set].map((p) => ({ SELECT: "r", INSERT: "a", UPDATE: "w", DELETE: "d", TRUNCATE: "D", REFERENCES: "x", TRIGGER: "t" })[p]).join("")}/${t.owner}`,
          );
      const like = (pat) => (n) => !pat || new RegExp("^" + pat.replace(/\*/g, ".*").replace(/\?/g, ".") + "$").test(n);
      switch (cmd.replace(/\+$/, "")) {
        case "\\q":
          return { quit: true };
        case "\\?":
          return { out: HELP_META };
        case "\\x":
          this.fmt.expanded = args[0] ? args[0] === "on" : !this.fmt.expanded;
          return { out: `Expanded display is ${this.fmt.expanded ? "on" : "off"}.\n` };
        case "\\timing":
          return { out: "Timing is on.\n" };
        case "\\conninfo": {
          const c = this.conn;
          return {
            out: c.socket
              ? `You are connected to database "${c.db}" as user "${c.user}" via socket in "/var/run/postgresql" at port "${this.o.port}".\n`
              : `You are connected to database "${c.db}" as user "${c.user}" on host "${this.o.host}" (address "${c.h === this.ctx.host && this.o.host === "localhost" ? "127.0.0.1" : c.h.ip}") at port "${this.o.port}".\n`,
          };
        }
        case "\\c":
        case "\\connect": {
          const o = Object.assign({}, this.o, {
            db: args[0] && args[0] !== "-" ? args[0] : this.conn.db,
            user: args[1] || this.conn.user,
          });
          const r = connectAs(this.ctx, o);
          if (r.err) return { err: `${r.err}\nPrevious connection kept\n` };
          this.conn = r.conn;
          this.conn.start = this.ctx.world.now();
          return { out: `You are now connected to database "${o.db}" as user "${o.user}".\n` };
        }
        case "\\l":
          return {
            out: this.table(
              "List of databases",
              ["Name", "Owner", "Encoding", "Locale Provider", "Collate", "Ctype", "Access privileges"],
              Object.entries(s.dbs).map(([n, d]) => [
                n,
                d.owner,
                "UTF8",
                "libc",
                "C.UTF-8",
                "C.UTF-8",
                n.startsWith("template") || !d.connect.PUBLIC ? `=c/${d.owner}` : "",
              ]),
            ),
          };
        case "\\dt": {
          const ts = Object.values(db.tables).filter((t) => like(args[0])(t.name));
          if (!ts.length)
            return {
              err: args[0] ? `Did not find any relation named "${args[0]}".\n` : "Did not find any relations.\n",
            };
          return {
            out: this.table(
              "List of relations",
              ["Schema", "Name", "Type", "Owner"],
              ts.sort((a, b) => (a.name < b.name ? -1 : 1)).map((t) => ["public", t.name, "table", t.owner]),
            ),
          };
        }
        case "\\di": {
          const is = Object.values(db.tables).flatMap((t) =>
            t.indexes.map((i) => ["public", i.name, "index", t.owner, t.name]),
          );
          if (!is.length) return { err: "Did not find any relations.\n" };
          return { out: this.table("List of relations", ["Schema", "Name", "Type", "Owner", "Table"], is) };
        }
        case "\\dn":
          return { out: this.table("List of schemas", ["Name", "Owner"], [["public", "pg_database_owner"]]) };
        case "\\du":
        case "\\dg":
          return {
            out: this.table(
              "List of roles",
              ["Role name", "Attributes"],
              Object.entries(s.roles)
                .sort((a, b) => (a[0] < b[0] ? -1 : 1))
                .map(([n, r]) => [
                  n,
                  r.super
                    ? "Superuser, Create role, Create DB, Replication, Bypass RLS"
                    : [r.createdb ? "Create DB" : "", r.login ? "" : "Cannot login"].filter(Boolean).join(", "),
                ]),
            ),
          };
        case "\\dp":
        case "\\z": {
          const ts = Object.values(db.tables).filter((t) => like(args[0])(t.name));
          return {
            out: this.table(
              "Access privileges",
              ["Schema", "Name", "Type", "Access privileges", "Column privileges", "Policies"],
              ts.map((t) => [
                "public",
                t.name,
                "table",
                priv(t).length ? [`${t.owner}=arwdDxt/${t.owner}`, ...priv(t)].join("\n") : "",
                "",
                "",
              ]),
            ).replace(/^(.*)\n/gm, (m) => m),
          };
        }
        case "\\d": {
          if (!args[0]) return this.meta("\\dt");
          const t = db.tables[args[0].replace(/^public\./, "")];
          if (!t) return { err: `Did not find any relation named "${args[0]}".\n` };
          const out = this.table(
            `Table "public.${t.name}"`,
            ["Column", "Type", "Collation", "Nullable", "Default"],
            t.cols.map((c) => [
              c.name,
              /^serial$/.test(c.type)
                ? "integer"
                : /^bigserial$/.test(c.type)
                  ? "bigint"
                  : c.type
                      .replace(/^varchar/, "character varying")
                      .replace(/^int$/, "integer")
                      .replace(/^timestamptz$/, "timestamp with time zone"),
              "",
              c.notnull || c.pk ? "not null" : "",
              /serial/.test(c.type)
                ? `nextval('${t.name}_${c.name}_seq'::regclass)`
                : c.def
                  ? String(c.def.lit ?? (c.def.fn ? c.def.fn + "()" : ""))
                  : "",
            ]),
          ).replace(/\(\d+ rows?\)\n\n$/, "");
          const idx = t.indexes.map(
            (i) =>
              `    "${i.name}" ${i.name.endsWith("_pkey") ? "PRIMARY KEY, " : i.constraint ? "UNIQUE CONSTRAINT, " : i.unique ? "UNIQUE, " : ""}btree (${i.cols.join(", ")})`,
          );
          return { out: out + (idx.length ? "Indexes:\n" + idx.join("\n") + "\n" : "") + "\n" };
        }
        default:
          return { err: `invalid command ${cmd}\nTry \\? for help.\n` };
      }
    }
    // one line typed at the interactive prompt
    line(raw) {
      const t = raw.trim();
      if (!this.buf && (t === "exit" || t === "quit")) return { done: true };
      if (!this.buf && t === "help")
        return {
          out: "You are using psql, the command-line interface to PostgreSQL.\nType:  \\copyright for distribution terms\n       \\h for help with SQL commands\n       \\? for help with psql commands\n       \\g or terminate with semicolon to execute query\n       \\q to quit\n",
        };
      if (t.startsWith("\\")) {
        const r = this.meta(t);
        if (r.quit) return { done: true };
        return { out: r.out || "", err: r.err || "" };
      }
      this.buf += (this.buf ? "\n" : "") + raw;
      // run every complete statement; keep the rest for the next line
      const PG_ = PG();
      const stmts = PG_.split(this.buf);
      const complete = /;\s*$/.test(this.buf.replace(/--[^\n]*$/, ""));
      if (!complete && stmts.length <= 1) return {};
      const text = complete ? this.buf : this.buf.slice(0, this.buf.lastIndexOf(";") + 1);
      this.buf = complete ? "" : this.buf.slice(this.buf.lastIndexOf(";") + 1).trim();
      const r = this.sql(text);
      return { out: r.out, err: r.err };
    }
  }
  function connectAs(ctx, o) {
    const env = ctx.env || {};
    const user = o.user || env.PGUSER || ctx.user;
    const db = o.db || env.PGDATABASE || user;
    const r = PG().connect(ctx.world, ctx.host, {
      host: o.host,
      port: o.port,
      user,
      db,
      password: o.password,
      osUser: ctx.user,
      env,
      home: (ctx.host.users[ctx.user] || {}).home,
      vfs: ctx.host.vfs,
    });
    return r;
  }

  C.psql = (argv, ctx) => {
    const o = parseArgs(argv, ctx.env || {});
    if (o.bad !== undefined)
      return fail(`psql: error: unrecognized option '${o.bad}'\nTry "psql --help" for more information.`);
    if (o.help) return ok(USAGE);
    if (o.version) return ok("psql (PostgreSQL) 16.4\n");
    if (o.extra) return fail(`psql: warning: extra command-line argument "${o.extra}" ignored`, 0);
    if (!/^\d+$/.test(String(o.port)))
      return fail(`psql: error: invalid integer value "${o.port}" for connection option "port"`);
    if (o.list) o.db = o.db || "postgres";
    const r = connectAs(ctx, o);
    if (r.err) return fail(`psql: error: ${r.err}`, 2);
    const ps = new Psql(ctx, o, r.conn);
    if (o.list) return ok(ps.meta("\\l").out);
    const stop = o.vars.ON_ERROR_STOP && o.vars.ON_ERROR_STOP !== "0" && o.vars.ON_ERROR_STOP.toLowerCase() !== "off";
    if (o.cmds.length) {
      let out = "",
        err = "",
        code = 0;
      for (const c of o.cmds) {
        if (c.c !== undefined) {
          if (c.c.trim().startsWith("\\")) {
            const m = ps.meta(c.c);
            out += m.out || "";
            err += m.err || "";
            if (m.err && /invalid command|Did not find/.test(m.err) === false) code = 1;
            continue;
          }
          const x = ps.sql(c.c, { stop: true });
          out += x.out;
          err += x.err;
          if (x.failed) {
            code = 1;
            break;
          }
        } else {
          const p = ctx.resolve(c.f);
          const text = c.f === "-" ? ctx.stdin : ctx.vfs.read(p);
          if (text == null) {
            err += `psql: error: ${c.f}: No such file or directory\n`;
            code = 1;
            break;
          }
          if (c.f !== "-" && !ctx.shell.canRead(p)) {
            err += `psql: error: ${c.f}: Permission denied\n`;
            code = 1;
            break;
          }
          // run statement by statement so an error names its line
          let from = 0;
          for (const st of PG().split(text)) {
            const at = text.indexOf(st, from);
            from = at + st.length;
            const line = text.slice(0, from).split("\n").length;
            const x = ps.sql(st, { stop: true, prefix: `psql:${c.f}:${line}: ` });
            out += x.out;
            err += x.err;
            if (x.failed && stop) {
              code = 3;
              break;
            }
          }
          if (code) break;
        }
      }
      return { stdout: out, stderr: err, code };
    }
    // stdin that is not a terminal: a script
    if (ctx.hasStdin) {
      const x = ps.sql(ctx.stdin, { stop: false });
      return { stdout: x.out, stderr: x.err, code: 0 };
    }
    ctx.shell.repl = ps;
    const ssl =
      r.conn.socket || r.conn.h.inside
        ? ""
        : "SSL connection (protocol: TLSv1.3, cipher: TLS_AES_256_GCM_SHA384, compression: off)\n";
    return ok(
      `psql (16.4${PG().buildOf(ctx.host) ? ` (${PG().buildOf(ctx.host)})` : ""})\n${ssl}Type "help" for help.\n\n`,
    );
  };

  C.pg_isready = (argv, ctx) => {
    const { f } = IG.cliOpts(argv, "hpdUt", ["host", "port", "dbname", "username", "timeout"]);
    const host = f.h || f.host || (ctx.env || {}).PGHOST || null;
    const port = f.p || f.port || "5432";
    const where = host ? `${host}:${port}` : `/var/run/postgresql:${port}`;
    // any answer from the server, even FATAL, means it accepts connections
    const r = PG().connect(ctx.world, ctx.host, {
      host,
      port,
      user: "pg_isready_probe",
      db: "postgres",
      osUser: ctx.user,
      env: {},
    });
    const up = !r.err || /FATAL|fe_sendauth/.test(r.err);
    const out = up ? `${where} - accepting connections\n` : `${where} - no response\n`;
    return { stdout: f.q || f.quiet ? "" : out, stderr: "", code: up ? 0 : 2 };
  };
  // the small wrappers: they connect as the OS user (sudo -u postgres createdb shop)
  const wrapper = (name, build) => (argv, ctx) => {
    const { f, pos } = IG.cliOpts(argv, "hpUO", ["host", "port", "username", "owner"]);
    if (!pos[0])
      return fail(
        `${name}: error: missing required argument ${name.includes("user") ? "role" : "database"} name\n${name}: hint: Try "${name} --help" for more information.`,
      );
    const r = connectAs(ctx, {
      host: f.h || f.host,
      port: f.p || f.port || "5432",
      user: f.U || f.username,
      db: "postgres",
    });
    if (r.err) return fail(`${name}: error: ${r.err}`);
    const res = PG().run(r.conn, build(pos[0], f));
    const what = {
      createdb: "database creation",
      dropdb: "database removal",
      createuser: "creation of new role",
      dropuser: `removal of role "${pos[0]}"`,
    }[name];
    if (res[0].error) return fail(`${name}: error: ${what} failed: ERROR:  ${res[0].error}`);
    return ok("");
  };
  C.createdb = wrapper("createdb", (n, f) => `CREATE DATABASE ${n}${f.O || f.owner ? ` OWNER ${f.O || f.owner}` : ""}`);
  C.dropdb = wrapper("dropdb", (n) => `DROP DATABASE ${n}`);
  C.createuser = wrapper(
    "createuser",
    (n, f) => `CREATE ROLE ${n} LOGIN${f.s || f.superuser ? " SUPERUSER" : ""}${f.d || f.createdb ? " CREATEDB" : ""}`,
  );
  C.dropuser = wrapper("dropuser", (n) => `DROP ROLE ${n}`);
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
