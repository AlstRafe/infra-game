/* PostgreSQL on the lab's hosts: roles, databases, tables with rows, privileges, pg_hba.conf
 * authentication, listen_addresses/port from postgresql.conf (read when the server starts; pg_hba.conf
 * also on reload), sessions (pg_stat_activity) and a small SQL dialect: SELECT (WHERE, GROUP BY,
 * ORDER BY, LIMIT, aggregates), INSERT, UPDATE, DELETE, CREATE/DROP TABLE/INDEX/DATABASE/ROLE,
 * ALTER ROLE, GRANT/REVOKE, EXPLAIN, SHOW. psql itself (the client) is cmd/pg.js. DOM-free. */
(function (IG) {
  "use strict";
  const U = IG.util;

  /* ---------------------------------------------------------------- files and state */
  const inBox = (h) => {
    const data = (h.inside.env || {}).PGDATA || "/var/lib/postgresql/data";
    return { conf: `${data}/postgresql.conf`, hba: `${data}/pg_hba.conf`, data };
  };
  const paths = (h) =>
    h.inside
      ? inBox(h)
      : h.os === "rhel"
        ? {
            conf: "/var/lib/pgsql/data/postgresql.conf",
            hba: "/var/lib/pgsql/data/pg_hba.conf",
            data: "/var/lib/pgsql/data",
          }
        : {
            conf: "/etc/postgresql/16/main/postgresql.conf",
            hba: "/etc/postgresql/16/main/pg_hba.conf",
            data: "/var/lib/postgresql/16/main",
          };
  const CONF = `# PostgreSQL configuration file
# -----------------------------
#
# This file consists of lines of the form:
#
#   name = value
#
# Changes need a reload (systemctl reload postgresql) or, for some
# parameters such as listen_addresses and port, a restart.

#------------------------------------------------------------------------------
# CONNECTIONS AND AUTHENTICATION
#------------------------------------------------------------------------------

#listen_addresses = 'localhost'		# what IP address(es) to listen on;
					# comma-separated list of addresses;
					# defaults to 'localhost'; use '*' for all
					# (change requires restart)
port = 5432				# (change requires restart)
max_connections = 100			# (change requires restart)
#password_encryption = scram-sha-256	# scram-sha-256 or md5

#------------------------------------------------------------------------------
# RESOURCE USAGE (except WAL)
#------------------------------------------------------------------------------

shared_buffers = 128MB			# min 128kB
`;
  const HBA = `# PostgreSQL Client Authentication Configuration File
# ===================================================
#
# TYPE  DATABASE        USER            ADDRESS                 METHOD
#
# "local" is for Unix domain socket connections only; "host" is for TCP/IP.
# DATABASE and USER can be "all", a name, or a comma-separated list.
# ADDRESS is a CIDR range (10.0.1.0/24) or a single host (10.0.1.5/32).
# METHOD is trust, reject, peer, scram-sha-256, md5 or password.
# The first line that matches the connection decides; the file is read
# again on "systemctl reload postgresql" (or SELECT pg_reload_conf()).

# Database administrative login by Unix domain socket
local   all             postgres                                peer

# "local" is for Unix domain socket connections only
local   all             all                                     peer
# IPv4 local connections:
host    all             all             127.0.0.1/32            scram-sha-256
# IPv6 local connections:
host    all             all             ::1/128                 scram-sha-256
`;
  function install(h) {
    const p = paths(h);
    const v = h.vfs;
    const own = { owner: "postgres", group: "postgres", mkdirs: true, mode: 0o644 };
    if (!v.exists(p.conf)) v.write(p.conf, CONF, own);
    if (!v.exists(p.hba)) v.write(p.hba, HBA, Object.assign({}, own, { mode: 0o640 }));
  }
  /* The server of a container. Its first start makes the database that POSTGRES_USER, POSTGRES_PASSWORD and POSTGRES_DB
   * describe; it stays with PG_VERSION in the data directory, so a volume keeps it. */
  const markOf = (h) => paths(h).data + "/PG_VERSION";
  const known = (h) => h.vfs.isFile(markOf(h));
  function boot(h, env = {}) {
    const p = paths(h);
    const first = !known(h);
    const user = env.POSTGRES_USER || "postgres";
    const db = env.POSTGRES_DB || user;
    if (first) {
      const own = { owner: "postgres", group: "postgres", mkdirs: true, mode: 0o600 };
      h.vfs.write(markOf(h), "16\n", own);
      h.vfs.write(p.conf, CONF.replace("#listen_addresses = 'localhost'\t", "listen_addresses = '*'\t\t"), own);
      const rule = (type, addr, method) =>
        `${type.padEnd(8)}all             all             ${addr.padEnd(24)}${method}\n`;
      h.vfs.write(
        p.hba,
        HBA.replace(/# Database administrative login[^]*$/, "") +
          `# "local" is for Unix domain socket connections only\n${rule("local", "", "trust")}# IPv4 local connections:\n${rule("host", "127.0.0.1/32", "trust")}# IPv6 local connections:\n${rule("host", "::1/128", "trust")}\n${env.POSTGRES_HOST_AUTH_METHOD ? "" : ""}host all all all ${env.POSTGRES_HOST_AUTH_METHOD || "scram-sha-256"}\n`,
        own,
      );
    }
    const mark = h.vfs.node(markOf(h));
    if (!mark.pg) {
      const pw =
        env.POSTGRES_PASSWORD || (env.POSTGRES_PASSWORD_FILE && (h.vfs.read(env.POSTGRES_PASSWORD_FILE) || "").trim());
      mark.pg = {
        roles: { [user]: { super: true, login: true, pw: pw || null, oid: 10 } },
        dbs: {
          postgres: { owner: user, tables: {}, connect: { PUBLIC: true } },
          template0: { owner: user, tables: {}, connect: {} },
          template1: { owner: user, tables: {}, connect: { PUBLIC: true } },
          [db]: { owner: user, tables: {}, connect: { PUBLIC: true } },
        },
      };
    }
    h.pg = {
      roles: mark.pg.roles,
      dbs: mark.pg.dbs,
      backends: [],
      pidSeed: 60,
      listen: null,
      hba: null,
      log: [],
    };
    load(h, true);
    return { first, conn: { h, user, db, pid: 62, addr: null, method: "trust", socket: true } };
  }
  /** "Debian 16.4-1.pgdg120+2": the build that a server or a client says it is. */
  const buildOf = (h, version = "16.4") =>
    h.inside
      ? h.system.name === "Alpine"
        ? ""
        : `Debian ${version}-1.pgdg120+2`
      : h.os === "rhel"
        ? `Red Hat ${version}-1.el9`
        : `Ubuntu ${version}-0ubuntu0.24.04.2`;
  function newTable(name, owner, cols, rows = []) {
    return { name, owner, cols, rows, indexes: [], grants: {}, seq: rows.length };
  }
  function state(h) {
    if (!h.pg) {
      h.pg = {
        roles: { postgres: { super: true, login: true, pw: null, oid: 10 } },
        dbs: {
          postgres: { owner: "postgres", tables: {}, connect: { PUBLIC: true } },
          template0: { owner: "postgres", tables: {}, connect: {} },
          template1: { owner: "postgres", tables: {}, connect: { PUBLIC: true } },
        },
        backends: [], // other sessions: {pid, user, db, addr, app, state, query, start, xact}
        pidSeed: 2000 + (U.hash(h.name + "pg") % 5000),
        listen: null, // what the running server listens on: {addrs, port}
        hba: null, // the pg_hba.conf the running server read
        log: [], // the server log
      };
      load(h, true);
    }
    return h.pg;
  }
  const confText = (h) => h.vfs.read(paths(h).conf) || CONF;
  function setting(h, name, fallback) {
    let v = fallback;
    for (const line of confText(h).split("\n")) {
      const m = /^\s*([a-z_]+)\s*=\s*('(?:[^']*)'|[^\s#]+)/.exec(line);
      if (m && m[1] === name) v = m[2].replace(/^'|'$/g, "");
    }
    return v;
  }
  // the server (re)reads its files: postgresql.conf on start, pg_hba.conf on start and reload
  function load(h, start) {
    const s = state(h);
    if (start)
      s.listen = {
        addrs: setting(h, "listen_addresses", "localhost")
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean),
        port: Number(setting(h, "port", "5432")) || 5432,
      };
    else if (s.listen) {
      const now = setting(h, "listen_addresses", "localhost");
      if (
        now
          .split(",")
          .map((x) => x.trim())
          .join(",") !== s.listen.addrs.join(",")
      )
        logLine(h, 'LOG:  parameter "listen_addresses" cannot be changed without restarting the server');
    }
    const text = h.vfs.read(paths(h).hba);
    const rules = parseHba(text == null ? HBA : text);
    if (rules.error) {
      logLine(h, `LOG:  ${rules.error}`);
      logLine(h, `LOG:  pg_hba.conf was not reloaded`);
      if (!s.hba || start) s.hba = parseHba(HBA).rules;
      return rules.error;
    }
    s.hba = rules.rules;
    return null;
  }
  function logLine(h, text) {
    const s = h.pg;
    if (!s) return;
    const line = `${IG.strftime("%F %T", h.world ? h.world.now() : Date.now())}.123 UTC [${s.pidSeed}] ${text}`;
    if (s.say) s.say(line + "\n"); // docker logs shows it
    s.log.push(line);
    if (s.log.length > 200) s.log.shift();
  }
  // listening sockets of a running server: [{addr, port}]
  function sockets(h) {
    const s = state(h);
    const out = [];
    for (const a of s.listen.addrs) {
      if (a === "*")
        out.push({ addr: "0.0.0.0", port: s.listen.port }, { addr: "[::]", port: s.listen.port, v6: true });
      else if (a === "localhost") out.push({ addr: "127.0.0.1", port: s.listen.port });
      else out.push({ addr: a, port: s.listen.port });
    }
    return out;
  }

  /* ---------------------------------------------------------------- pg_hba.conf */
  const METHODS = ["trust", "reject", "peer", "ident", "scram-sha-256", "md5", "password", "cert"];
  function parseHba(text) {
    const rules = [];
    let n = 0;
    for (const raw of String(text).split("\n")) {
      n++;
      const line = raw.replace(/#.*/, "").trim();
      if (!line) continue;
      const f = line.split(/\s+/);
      const type = f[0];
      if (!["local", "host", "hostssl", "hostnossl"].includes(type))
        return { error: `invalid connection type "${type}" in file "pg_hba.conf" line ${n}` };
      let addr = null,
        rest = f.slice(3);
      if (type !== "local") {
        addr = f[3];
        rest = f.slice(4);
        if (!addr) return { error: `end-of-line before IP address specification in file "pg_hba.conf" line ${n}` };
        if (/^\d+\.\d+\.\d+\.\d+$/.test(addr) && /^\d+\.\d+\.\d+\.\d+$/.test(rest[0] || "")) {
          // address + netmask form
          const bits = rest[0].split(".").reduce((a, o) => a + (Number(o).toString(2).match(/1/g) || []).length, 0);
          addr = `${addr}/${bits}`;
          rest = rest.slice(1);
        }
        if (!/^(all|samehost|samenet|[\d.]+\/\d+|[\d.]+|[0-9a-f:]+\/\d+)$/i.test(addr))
          return { error: `invalid IP address "${addr}": Name or service not known in file "pg_hba.conf" line ${n}` };
        if (/^\d+\.\d+\.\d+\.\d+$/.test(addr))
          return { error: `invalid IP mask "${addr}": no CIDR mask in file "pg_hba.conf" line ${n}` };
      }
      const method = rest[0];
      if (!f[1] || !f[2]) return { error: `end-of-line before database specification in file "pg_hba.conf" line ${n}` };
      if (!method) return { error: `end-of-line before authentication method in file "pg_hba.conf" line ${n}` };
      if (!METHODS.includes(method))
        return { error: `invalid authentication method "${method}" in file "pg_hba.conf" line ${n}` };
      rules.push({ type, dbs: f[1].split(","), users: f[2].split(","), addr, method, line: n });
    }
    return { rules };
  }
  const toInt = (a) => a.split(".").reduce((n, o) => (n << 8) + Number(o), 0) >>> 0;
  function cidrHas(cidr, ip) {
    if (cidr === "all") return true;
    if (!/^[\d.]+\/\d+$/.test(cidr) || !/^[\d.]+$/.test(ip)) return false;
    const [net, bits] = cidr.split("/");
    const mask = Number(bits) === 0 ? 0 : (~0 << (32 - Number(bits))) >>> 0;
    return (toInt(net) & mask) === (toInt(ip) & mask);
  }
  // the rule that decides a connection, or null (no pg_hba.conf entry)
  function hbaMatch(h, c) {
    for (const r of state(h).hba) {
      if ((r.type === "local") !== !c.addr) continue;
      if (r.type === "hostssl") continue;
      if (c.addr && !(r.addr === "samehost" ? c.addr === h.ip || c.addr === "127.0.0.1" : cidrHas(r.addr, c.addr)))
        continue;
      if (!r.dbs.some((d) => d === "all" || d === c.db || (d === "sameuser" && c.db === c.user))) continue;
      if (!r.users.some((u) => u === "all" || u === c.user)) continue;
      return r;
    }
    return null;
  }

  /* ---------------------------------------------------------------- connecting */
  // a password the client has: PGPASSWORD, a password in the URI, or a ~/.pgpass line
  function clientPassword(c, env, home, vfs) {
    if (c.password != null) return c.password;
    if (env && env.PGPASSWORD != null) return env.PGPASSWORD;
    const text = vfs && home ? vfs.read(home + "/.pgpass") : null;
    if (!text) return null;
    for (const l of text.split("\n")) {
      const f = l.split(":");
      if (f.length < 5) continue;
      const ok = (x, v) => x === "*" || x === String(v);
      if (ok(f[0], c.hostName || "localhost") && ok(f[1], c.port) && ok(f[2], c.db) && ok(f[3], c.user))
        return f.slice(4).join(":");
    }
    return null;
  }
  /* connect from a host: o = {host (name or address, none = this host's socket), port, user, db,
   * password, osUser, env, home, vfs}. Returns {err} or {conn: {h, user, db, pid, addr}} */
  function connect(world, from, o) {
    const port = Number(o.port || 5432);
    const user = o.user;
    const db = o.db || user;
    let h,
      addr = null,
      where;
    const runs = (x) =>
      x.inside
        ? x.listen.some((l) => l.svc === "postgresql")
        : x.services.postgresql && x.svcState("postgresql") === "active";
    if (!o.host || o.host.startsWith("/")) {
      h = from;
      where = `connection to server on socket "/var/run/postgresql/.s.PGSQL.${port}" failed`;
      if (!runs(h) || !sockets(h).some((s) => s.port === port))
        return {
          err: `${where}: No such file or directory\n\tIs the server running locally and accepting connections on that socket?`,
        };
    } else {
      const name = o.host;
      const me = from.from || { kind: "host", host: from.name };
      const r = world.peer(name === from.name ? "localhost" : name, port, me);
      if (r.why === "name")
        return { err: `could not translate host name "${name}" to address: Name or service not known` };
      where = `connection to server at "${name}" (${r.ip}), port ${port} failed`;
      const why = { timeout: "Connection timed out", unreachable: "No route to host", refused: "Connection refused" }[
        r.why
      ];
      if (why)
        return { err: `${where}: ${why}\n\tIs the server running on that host and accepting TCP/IP connections?` };
      if (r.why)
        return {
          err: `${where}: server closed the connection unexpectedly\n\tThis probably means the server terminated abnormally\n\tbefore or while processing the request.`,
        };
      if (r.sock.svc !== "postgresql") return { err: `${where}: received invalid response to SSL negotiation: H` };
      h = r.h;
      addr = h === from ? "127.0.0.1" : r.src;
    }
    const s = state(h);
    const rule = hbaMatch(h, { addr, user, db });
    const fatal = (m) => {
      if (h.inside) logLine(h, `FATAL:  ${m}`);
      return { err: `${where}: FATAL:  ${m}` };
    };
    if (!rule)
      return fatal(
        addr
          ? `no pg_hba.conf entry for host "${addr}", user "${user}", database "${db}", no encryption`
          : `no pg_hba.conf entry for host "[local]", user "${user}", database "${db}", no encryption`,
      );
    const role = s.roles[user];
    if (rule.method === "reject")
      return fatal(
        `pg_hba.conf rejects connection for host "${addr || "[local]"}", user "${user}", database "${db}", no encryption`,
      );
    if (rule.method === "peer" || rule.method === "ident") {
      if (o.osUser !== user) return fatal(`Peer authentication failed for user "${user}"`);
    } else if (rule.method !== "trust") {
      const pw = clientPassword(Object.assign({ hostName: o.host, port, db, user }, o), o.env, o.home, o.vfs);
      if (pw == null) return { err: `${where}: fe_sendauth: no password supplied` };
      if (!role || role.pw == null || role.pw !== pw) return fatal(`password authentication failed for user "${user}"`);
    }
    if (!role) return fatal(`role "${user}" does not exist`);
    if (!role.login) return fatal(`role "${user}" is not permitted to log in`);
    const d = s.dbs[db];
    if (!d) return fatal(`database "${db}" does not exist`);
    if (!role.super && d.owner !== user && !d.connect.PUBLIC && !d.connect[user])
      return fatal(`permission denied for database "${db}"\nDETAIL:  User does not have CONNECT privilege.`);
    const pid = ++s.pidSeed;
    return { conn: { h, user, db, pid, addr, method: rule.method, socket: !addr } };
  }

  /* ---------------------------------------------------------------- SQL: tokens */
  const KW = new Set(
    "select from where and or not null is in like ilike order by asc desc limit offset group having as distinct insert into values update set delete create drop table index on database role user with login nologin superuser nosuperuser password grant revoke to all privileges schema public tables begin commit rollback explain analyze show primary key default if exists owner true false connect usage truncate alter rename createdb nocreatedb unique between case when then else end count".split(
      " ",
    ),
  );
  class SqlError extends Error {}
  function lex(src) {
    const t = [];
    let i = 0;
    while (i < src.length) {
      const ch = src[i];
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      if (src.startsWith("--", i)) {
        while (i < src.length && src[i] !== "\n") i++;
        continue;
      }
      const dollar = ch === "$" && /^\$(?:[A-Za-z_]\w*)?\$/.exec(src.slice(i, i + 64));
      if (dollar) {
        const end = src.indexOf(dollar[0], i + dollar[0].length);
        if (end < 0) throw new SqlError(`unterminated dollar-quoted string at or near "${src.slice(i, i + 20)}"`);
        t.push({ k: "str", v: src.slice(i + dollar[0].length, end) });
        i = end + dollar[0].length;
        continue;
      }
      if (ch === "'") {
        let j = i + 1,
          v = "";
        for (;;) {
          if (j >= src.length)
            throw new SqlError('unterminated quoted string at or near "' + src.slice(i, i + 20) + '"');
          if (src[j] === "'" && src[j + 1] === "'") {
            v += "'";
            j += 2;
          } else if (src[j] === "'") break;
          else v += src[j++];
        }
        t.push({ k: "str", v });
        i = j + 1;
        continue;
      }
      if (ch === '"') {
        const j = src.indexOf('"', i + 1);
        if (j < 0) throw new SqlError(`unterminated quoted identifier at or near "${src.slice(i, i + 20)}"`);
        t.push({ k: "id", v: src.slice(i + 1, j), q: true });
        i = j + 1;
        continue;
      }
      const num = /^\d+(\.\d+)?/.exec(src.slice(i));
      if (num) {
        t.push({ k: "num", v: Number(num[0]) });
        i += num[0].length;
        continue;
      }
      const id = /^[A-Za-z_][\w$]*/.exec(src.slice(i));
      if (id) {
        const low = id[0].toLowerCase();
        t.push(KW.has(low) ? { k: "kw", v: low, raw: id[0] } : { k: "id", v: low });
        i += id[0].length;
        continue;
      }
      const op = /^(<>|!=|<=|>=|::|\|\||[(),;*=<>+\-/.%])/.exec(src.slice(i));
      if (op) {
        t.push({ k: "op", v: op[0] });
        i += op[0].length;
        continue;
      }
      throw new SqlError(`syntax error at or near "${ch}"`);
    }
    return t;
  }
  // split a script into statements at ; (outside quotes); returns [text]
  function split(src) {
    const out = [];
    let cur = "",
      q = null;
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (q) {
        cur += ch;
        if (ch === q) q = null;
        continue;
      }
      if (ch === "'" || ch === '"') q = ch;
      const dollar = ch === "$" && /^\$(?:[A-Za-z_]\w*)?\$/.exec(src.slice(i, i + 64));
      const end = dollar ? src.indexOf(dollar[0], i + dollar[0].length) : -1;
      if (end >= 0) {
        cur += src.slice(i, end + dollar[0].length);
        i = end + dollar[0].length - 1;
        continue;
      }
      if (ch === "-" && src[i + 1] === "-") {
        while (i < src.length && src[i] !== "\n") i++;
        cur += "\n";
        continue;
      }
      if (ch === ";") {
        if (cur.trim()) out.push(cur.trim());
        cur = "";
        continue;
      }
      cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  /* ---------------------------------------------------------------- SQL: parser */
  class P {
    constructor(src) {
      this.t = lex(src);
      this.i = 0;
    }
    peek(o = 0) {
      return this.t[this.i + o];
    }
    near() {
      const x = this.peek();
      return x ? x.raw || (x.k === "str" ? `'${x.v}'` : String(x.v)) : "end of input";
    }
    err() {
      const x = this.peek();
      throw new SqlError(x ? `syntax error at or near "${this.near()}"` : "syntax error at end of input");
    }
    is(k, v) {
      const x = this.peek();
      return !!x && x.k === k && (v === undefined || x.v === v);
    }
    kw(...vs) {
      return vs.some((v) => this.is("kw", v));
    }
    take(k, v) {
      if (!this.is(k, v)) this.err();
      return this.t[this.i++];
    }
    opt(k, v) {
      if (this.is(k, v)) return this.t[this.i++];
      return null;
    }
    name() {
      const x = this.peek();
      if (
        x &&
        (x.k === "id" || (x.k === "kw" && !["from", "where", "select", "on", "to", "set", "values"].includes(x.v)))
      ) {
        this.i++;
        return x.v;
      }
      return this.err();
    }
    // a.b → "a.b" (schema-qualified names keep the last part, information_schema stays)
    qname() {
      let n = this.name();
      while (this.opt("op", ".")) n = n === "public" ? this.name() : n + "." + this.name();
      return n;
    }
    end() {
      if (this.peek()) this.err();
    }
    /* expressions: or > and > not > comparison > additive > multiplicative > unary > primary */
    expr() {
      let l = this.and();
      while (this.opt("kw", "or")) l = { op: "or", l, r: this.and() };
      return l;
    }
    and() {
      let l = this.not();
      while (this.opt("kw", "and")) l = { op: "and", l, r: this.not() };
      return l;
    }
    not() {
      if (this.opt("kw", "not")) return { op: "not", e: this.not() };
      return this.cmp();
    }
    cmp() {
      const l = this.add();
      if (this.opt("kw", "is")) {
        const neg = !!this.opt("kw", "not");
        if (this.opt("kw", "null")) return { op: neg ? "notnull" : "isnull", e: l };
        if (this.opt("kw", "true")) return { op: neg ? "!=" : "=", l, r: { lit: true } };
        if (this.opt("kw", "false")) return { op: neg ? "!=" : "=", l, r: { lit: false } };
        return this.err();
      }
      const neg =
        this.is("kw", "not") && ["like", "ilike", "in", "between"].includes((this.peek(1) || {}).v)
          ? !!this.opt("kw", "not")
          : false;
      if (this.kw("like", "ilike")) {
        const ci = this.take("kw").v === "ilike";
        const e = { op: "like", ci, l, r: this.add() };
        return neg ? { op: "not", e } : e;
      }
      if (this.opt("kw", "in")) {
        this.take("op", "(");
        const list = [this.expr()];
        while (this.opt("op", ",")) list.push(this.expr());
        this.take("op", ")");
        const e = { op: "in", l, list };
        return neg ? { op: "not", e } : e;
      }
      if (this.opt("kw", "between")) {
        const lo = this.add();
        this.take("kw", "and");
        const e = { op: "and", l: { op: ">=", l, r: lo }, r: { op: "<=", l, r: this.add() } };
        return neg ? { op: "not", e } : e;
      }
      const x = this.peek();
      if (x && x.k === "op" && ["=", "<>", "!=", "<", ">", "<=", ">="].includes(x.v)) {
        this.i++;
        return { op: x.v === "<>" ? "!=" : x.v, l, r: this.add() };
      }
      return l;
    }
    add() {
      let l = this.mul();
      for (;;) {
        const x = this.peek();
        if (x && x.k === "op" && ["+", "-", "||"].includes(x.v)) {
          this.i++;
          l = { op: x.v, l, r: this.mul() };
        } else return l;
      }
    }
    mul() {
      let l = this.unary();
      for (;;) {
        const x = this.peek();
        if (x && x.k === "op" && ["*", "/", "%"].includes(x.v)) {
          this.i++;
          l = { op: x.v, l, r: this.unary() };
        } else return l;
      }
    }
    unary() {
      if (this.opt("op", "-")) return { op: "neg", e: this.unary() };
      let e = this.primary();
      while (this.opt("op", "::")) e = { op: "cast", e, type: this.name() };
      return e;
    }
    primary() {
      const x = this.peek();
      if (!x) return this.err();
      if (x.k === "num" || x.k === "str") {
        this.i++;
        return { lit: x.v };
      }
      if (x.k === "op" && x.v === "(") {
        this.i++;
        const e = this.expr();
        this.take("op", ")");
        return e;
      }
      if (x.k === "op" && x.v === "*") {
        this.i++;
        return { star: true };
      }
      if (x.k === "kw" && (x.v === "true" || x.v === "false")) {
        this.i++;
        return { lit: x.v === "true" };
      }
      if (x.k === "kw" && x.v === "null") {
        this.i++;
        return { lit: null };
      }
      if (x.k === "id" && x.v === "interval" && this.is("str") === false && (this.peek(1) || {}).k === "str") {
        this.i++;
        return { lit: interval(this.take("str").v) };
      }
      if (x.k === "kw" && x.v === "user") {
        this.i++;
        return { fn: "current_user", args: [] };
      }
      if (x.k === "id" || (x.k === "kw" && x.v === "count")) {
        this.i++;
        let n = x.v;
        if (this.opt("op", "(")) {
          const args = [];
          let distinct = false;
          if (!this.is("op", ")")) {
            distinct = !!this.opt("kw", "distinct");
            args.push(this.expr());
            while (this.opt("op", ",")) args.push(this.expr());
          }
          this.take("op", ")");
          return { fn: n, args, distinct };
        }
        if (["current_user", "session_user", "current_database", "now", "current_timestamp"].includes(n))
          return { fn: n, args: [] };
        if (this.opt("op", ".")) {
          if (this.opt("op", "*")) return { star: true, table: n };
          n = n + "." + this.name();
        }
        return { col: n };
      }
      if (x.k === "kw") {
        this.i++;
        return { col: x.v };
      }
      return this.err();
    }
  }
  function interval(text) {
    let ms = 0;
    const re = /(\d+(?:\.\d+)?)\s*(second|sec|s|minute|min|m|hour|h|day|d)s?\b/gi;
    let m;
    while ((m = re.exec(text))) {
      const n = Number(m[1]);
      const u = m[2].toLowerCase();
      ms +=
        n * (u.startsWith("s") ? 1e3 : u.startsWith("mi") || u === "m" ? 60e3 : u.startsWith("h") ? 3600e3 : 86400e3);
    }
    return { iv: ms };
  }

  /* ---------------------------------------------------------------- SQL: values */
  const isTs = (v) => v && typeof v === "object" && "ts" in v;
  const isIv = (v) => v && typeof v === "object" && "iv" in v;
  function show(v, type) {
    if (v === null || v === undefined) return "";
    if (typeof v === "boolean") return v ? "t" : "f";
    if (typeof v === "object" && "dec" in v) return v.dec;
    if (isTs(v))
      return (
        IG.strftime("%F %T", v.ts) +
        (v.ts % 1000 ? "." + String(Math.floor(v.ts % 1000)).padStart(3, "0") + "123" : "") +
        "+00"
      );
    if (isIv(v)) {
      const s = Math.floor(v.iv / 1000);
      return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}.${String(Math.floor(v.iv % 1000)).padStart(3, "0")}123`;
    }
    if (typeof v === "number") {
      const sc = /^numeric\(\d+,(\d+)\)$/.exec(type || "");
      if (sc) return v.toFixed(Number(sc[1]));
      if (type === "numeric" && !Number.isInteger(v)) return String(Number(v.toFixed(10)));
      return String(v);
    }
    return String(v);
  }
  const num = (v) =>
    v && typeof v === "object" && "dec" in v ? Number(v.dec) : isTs(v) ? v.ts : isIv(v) ? v.iv : Number(v);
  function compare(a, b) {
    if (a === null || b === null) return null;
    if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
    if (isTs(a) && typeof b === "string")
      b = { ts: Date.parse(b.replace(" ", "T") + (/Z|[+-]\d\d/.test(b) ? "" : "Z")) };
    const x = num(a),
      y = num(b);
    if (Number.isNaN(x) || Number.isNaN(y)) return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
    return x < y ? -1 : x > y ? 1 : 0;
  }
  function coerce(v, type, col) {
    if (v === null) return null;
    const t = (type || "text").toLowerCase();
    if (/^(int|integer|bigint|smallint|serial|bigserial|int4|int8)$/.test(t)) {
      const n = Number(v);
      if (!Number.isInteger(n)) throw new SqlError(`invalid input syntax for type integer: "${v}"`);
      return n;
    }
    if (/^(numeric|decimal|real|float|double|money)/.test(t)) {
      const n = Number(v);
      if (Number.isNaN(n)) throw new SqlError(`invalid input syntax for type numeric: "${v}"`);
      return n;
    }
    if (/^bool/.test(t))
      return v === true || v === "t" || v === "true" || v === 1
        ? true
        : v === false || v === "f" || v === "false" || v === 0
          ? false
          : (() => {
              throw new SqlError(`invalid input syntax for type boolean: "${v}"`);
            })();
    if (/^(timestamp|timestamptz|date)/.test(t)) {
      if (isTs(v)) return v;
      const ms = Date.parse(String(v).replace(" ", "T") + (/Z|[+-]\d\d(:\d\d)?$/.test(String(v)) ? "" : "Z"));
      if (Number.isNaN(ms)) throw new SqlError(`invalid input syntax for type timestamp: "${v}"`);
      return { ts: ms };
    }
    const m = /^(?:varchar|character varying|char)\((\d+)\)$/.exec(t);
    if (m && String(v).length > Number(m[1])) throw new SqlError(`value too long for type character varying(${m[1]})`);
    void col;
    return String(v);
  }

  /* ---------------------------------------------------------------- SQL: running */
  const AGG = ["count", "sum", "avg", "min", "max"];
  const hasAgg = (e) =>
    !!e &&
    typeof e === "object" &&
    ((e.fn && AGG.includes(e.fn)) || ["l", "r", "e"].some((k) => hasAgg(e[k])) || (e.args || []).some(hasAgg));
  // a session's privileges on a table
  function can(s, conn, t, perm) {
    const r = s.roles[conn.user];
    if (!r) return false;
    if (r.super || t.owner === conn.user) return true;
    return !!((t.grants[conn.user] && t.grants[conn.user].has(perm)) || (t.grants.PUBLIC && t.grants.PUBLIC.has(perm)));
  }
  // the catalog views a session can read
  function catalog(s, conn, name, world) {
    const h = conn.h;
    const now = world ? world.now() : Date.now();
    const d = s.dbs[conn.db];
    if (name === "pg_stat_activity") {
      const me = {
        pid: conn.pid,
        usename: conn.user,
        datname: conn.db,
        client_addr: conn.addr,
        application_name: "psql",
        state: "active",
        query: conn.query || "",
        backend_start: { ts: conn.start || now },
        xact_start: { ts: now },
        query_start: { ts: now },
        state_change: { ts: now },
        wait_event_type: null,
        wait_event: null,
      };
      const rows = [me].concat(
        s.backends.map((b) => ({
          pid: b.pid,
          usename: b.user,
          datname: b.db,
          client_addr: b.addr || null,
          application_name: b.app || "",
          state: b.state,
          query: b.query,
          backend_start: { ts: b.start },
          xact_start: b.xact ? { ts: b.xact } : null,
          query_start: { ts: b.qstart || b.start },
          state_change: { ts: b.qstart || b.start },
          wait_event_type: b.wait ? "Lock" : b.state === "idle" || b.state === "idle in transaction" ? "Client" : null,
          wait_event: b.wait ? "relation" : b.state.startsWith("idle") ? "ClientRead" : null,
        })),
      );
      return {
        cols: Object.keys(me).map((n) => ({
          name: n,
          type: /start|change/.test(n) ? "timestamptz" : n === "pid" ? "int" : "text",
        })),
        rows: rows.map((r) => Object.values(r)),
      };
    }
    if (name === "pg_roles" || name === "pg_user")
      return {
        cols: [
          { name: "rolname", type: "text" },
          { name: "rolsuper", type: "bool" },
          { name: "rolcanlogin", type: "bool" },
          { name: "rolcreatedb", type: "bool" },
        ],
        rows: Object.entries(s.roles).map(([n, r]) => [n, !!r.super, !!r.login, !!r.createdb]),
      };
    if (name === "pg_database")
      return {
        cols: [
          { name: "datname", type: "text" },
          { name: "datallowconn", type: "bool" },
        ],
        rows: Object.keys(s.dbs).map((n) => [n, n !== "template0"]),
      };
    if (name === "pg_tables" || name === "information_schema.tables")
      return {
        cols: [
          { name: name === "pg_tables" ? "schemaname" : "table_schema", type: "text" },
          { name: name === "pg_tables" ? "tablename" : "table_name", type: "text" },
          { name: name === "pg_tables" ? "tableowner" : "table_type", type: "text" },
        ],
        rows: Object.values(d.tables).map((t) => ["public", t.name, name === "pg_tables" ? t.owner : "BASE TABLE"]),
      };
    if (name === "pg_indexes")
      return {
        cols: [
          { name: "tablename", type: "text" },
          { name: "indexname", type: "text" },
          { name: "indexdef", type: "text" },
        ],
        rows: Object.values(d.tables).flatMap((t) =>
          t.indexes.map((i) => [
            t.name,
            i.name,
            `CREATE ${i.unique ? "UNIQUE " : ""}INDEX ${i.name} ON public.${t.name} USING btree (${i.cols.join(", ")})`,
          ]),
        ),
      };
    if (name === "pg_hba_file_rules")
      return {
        cols: ["line_number", "type", "database", "user_name", "address", "auth_method"].map((n) => ({
          name: n,
          type: n === "line_number" ? "int" : "text",
        })),
        rows: s.hba.map((r) => [r.line, r.type, `{${r.dbs.join(",")}}`, `{${r.users.join(",")}}`, r.addr, r.method]),
      };
    void h;
    return null;
  }
  // evaluate an expression against a row (env: {cols, row, group})
  function ev(e, env, cx) {
    if ("lit" in e) return e.lit;
    if (e.col) {
      const n =
        e.col.includes(".") && !(env.excluded && e.col.startsWith("excluded.")) ? e.col.split(".").pop() : e.col;
      const i = env.cols ? env.cols.findIndex((c) => c.name === n) : -1;
      if (i < 0) {
        if (env.alias && env.alias[n] !== undefined) return env.alias[n];
        throw new SqlError(`column "${n}" does not exist`);
      }
      return env.row[i];
    }
    if (e.star) throw new SqlError('syntax error at or near "*"');
    if (e.fn) {
      const f = e.fn;
      if (AGG.includes(f)) {
        if (!env.group) throw new SqlError(`aggregate functions are not allowed in WHERE`);
        let vals = env.group.map((row) =>
          e.args[0] && !e.args[0].star ? ev(e.args[0], { cols: env.cols, row }, cx) : 1,
        );
        if (f !== "count" || (e.args[0] && !e.args[0].star)) vals = vals.filter((v) => v !== null);
        if (e.distinct) vals = [...new Set(vals.map((v) => JSON.stringify(v)))].map((v) => JSON.parse(v));
        if (f === "count") return vals.length;
        if (!vals.length) return null;
        if (f === "sum") return vals.reduce((a, b) => a + num(b), 0);
        if (f === "avg") {
          // numeric division as PostgreSQL prints it: 16 digits after the point (exact, not a float)
          const sc = Math.max(0, ...vals.map((v) => (String(num(v)).split(".")[1] || "").length));
          const total = vals.reduce((a, b) => a + BigInt(Math.round(num(b) * 10 ** sc)), 0n);
          const neg = total < 0n;
          const q = ((neg ? -total : total) * 10n ** 16n) / (BigInt(vals.length) * 10n ** BigInt(sc));
          const d = q.toString().padStart(17, "0");
          return { dec: `${neg ? "-" : ""}${d.slice(0, -16)}.${d.slice(-16)}` };
        }
        const sorted = vals.slice().sort(compare);
        return f === "min" ? sorted[0] : sorted[sorted.length - 1];
      }
      const a = e.args.map((x) => ev(x, env, cx));
      switch (f) {
        case "now":
        case "current_timestamp":
          return { ts: cx.now };
        case "current_user":
        case "session_user":
          return cx.conn.user;
        case "current_database":
          return cx.conn.db;
        case "version":
          return cx.version;
        case "lower":
          return a[0] === null ? null : String(a[0]).toLowerCase();
        case "upper":
          return a[0] === null ? null : String(a[0]).toUpperCase();
        case "length":
          return a[0] === null ? null : String(a[0]).length;
        case "coalesce":
          return a.find((x) => x !== null) ?? null;
        case "round":
          return a[0] === null ? null : Number(num(a[0]).toFixed(a[1] || 0));
        case "pg_size_pretty": {
          const n = num(a[0]);
          return n < 10240
            ? `${n} bytes`
            : n < 10485760
              ? `${Math.round(n / 1024)} kB`
              : n < 10737418240
                ? `${Math.round(n / 1048576)} MB`
                : `${Math.round(n / 1073741824)} GB`;
        }
        case "pg_database_size":
          return (
            7.6e6 +
            Object.values((cx.s.dbs[a[0]] || { tables: {} }).tables).reduce((x, t) => x + t.rows.length * 120, 0)
          );
        case "pg_total_relation_size":
        case "pg_relation_size": {
          const t = cx.s.dbs[cx.conn.db].tables[String(a[0])];
          if (!t) throw new SqlError(`relation "${a[0]}" does not exist`);
          return 8192 + t.rows.length * 120;
        }
        case "pg_reload_conf":
          if (!cx.s.roles[cx.conn.user].super) throw new SqlError("permission denied for function pg_reload_conf");
          cx.reloaded = load(cx.conn.h, false);
          return true;
        case "pg_terminate_backend":
        case "pg_cancel_backend": {
          const pid = num(a[0]);
          const b = cx.s.backends.find((x) => x.pid === pid);
          if (!b) {
            cx.warn.push(`WARNING:  PID ${pid} is not a PostgreSQL backend process`);
            return false;
          }
          if (!cx.s.roles[cx.conn.user].super && b.user !== cx.conn.user)
            throw new SqlError(
              `permission denied to ${f === "pg_cancel_backend" ? "cancel query" : "terminate process"}\nDETAIL:  Only roles with privileges of the role whose process is being terminated or with privileges of the "pg_signal_backend" role may terminate this process.`,
            );
          if (f === "pg_terminate_backend") cx.s.backends = cx.s.backends.filter((x) => x !== b);
          else if (b.state === "active") {
            b.state = "idle";
            b.wait = false;
          }
          for (const o of cx.s.backends) if (o.blockedBy === pid) o.wait = false;
          return true;
        }
        default:
          throw new SqlError(
            `function ${f}(${a.map(() => "unknown").join(", ")}) does not exist\nHINT:  No function matches the given name and argument types. You might need to add explicit type casts.`,
          );
      }
    }
    const L = () => ev(e.l, env, cx),
      R = () => ev(e.r, env, cx);
    switch (e.op) {
      case "or": {
        const a = L(),
          b = R();
        return a === true || b === true ? true : a === null || b === null ? null : false;
      }
      case "and": {
        const a = L(),
          b = R();
        return a === false || b === false ? false : a === null || b === null ? null : true;
      }
      case "not": {
        const a = ev(e.e, env, cx);
        return a === null ? null : !a;
      }
      case "isnull":
        return ev(e.e, env, cx) === null;
      case "notnull":
        return ev(e.e, env, cx) !== null;
      case "neg":
        return -num(ev(e.e, env, cx));
      case "cast": {
        const v = ev(e.e, env, cx);
        if (e.type === "interval") return interval(String(v));
        if (e.type === "text" || e.type === "varchar") return v === null ? null : show(v);
        return coerce(v, e.type);
      }
      case "like": {
        const a = L(),
          b = R();
        if (a === null || b === null) return null;
        const re = new RegExp(
          "^" +
            String(b)
              .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
              .replace(/%/g, ".*")
              .replace(/_/g, ".") +
            "$",
          e.ci ? "is" : "s",
        );
        return re.test(String(a));
      }
      case "in": {
        const a = L();
        return a === null ? null : e.list.some((x) => compare(a, ev(x, env, cx)) === 0);
      }
      case "||": {
        const a = L(),
          b = R();
        return a === null || b === null ? null : show(a) + show(b);
      }
      case "+":
      case "-": {
        const a = L(),
          b = R();
        if (a === null || b === null) return null;
        if (isTs(a) && isIv(b)) return { ts: a.ts + (e.op === "+" ? b.iv : -b.iv) };
        if (isTs(a) && isTs(b) && e.op === "-") return { iv: a.ts - b.ts };
        return e.op === "+" ? num(a) + num(b) : num(a) - num(b);
      }
      case "*":
      case "/":
      case "%": {
        const a = L(),
          b = R();
        if (a === null || b === null) return null;
        if (e.op !== "*" && num(b) === 0) throw new SqlError("division by zero");
        if (e.op === "*") return num(a) * num(b);
        if (e.op === "%") return num(a) % num(b);
        return Number.isInteger(a) && Number.isInteger(b) ? Math.trunc(a / b) : num(a) / num(b);
      }
      default: {
        const c = compare(L(), R());
        if (c === null) return null;
        return { "=": c === 0, "!=": c !== 0, "<": c < 0, ">": c > 0, "<=": c <= 0, ">=": c >= 0 }[e.op];
      }
    }
  }
  const label = (e) =>
    e.as ||
    (e.col
      ? e.col.split(".").pop()
      : e.fn
        ? ["current_user", "session_user"].includes(e.fn)
          ? e.fn
          : e.fn
        : e.op === "cast"
          ? label(e.e)
          : "?column?");
  const nameOfFn = (e) => (e.fn === "count" ? "count" : e.fn);
  function exprText(e) {
    if ("lit" in e) return typeof e.lit === "string" ? `'${e.lit}'::text` : String(e.lit);
    if (e.col) return e.col;
    if (e.fn) return `${e.fn}(${e.args.map(exprText).join(", ")})`;
    if (e.op === "not") return `(NOT ${exprText(e.e)})`;
    if (e.op === "isnull") return `(${exprText(e.e)} IS NULL)`;
    if (e.op === "notnull") return `(${exprText(e.e)} IS NOT NULL)`;
    if (e.op === "like") return `(${exprText(e.l)} ~~${e.ci ? "*" : ""} ${exprText(e.r)})`;
    if (e.op === "and" || e.op === "or") return `(${exprText(e.l)} ${e.op.toUpperCase()} ${exprText(e.r)})`;
    if (e.l) return `(${exprText(e.l)} ${e.op === "!=" ? "<>" : e.op} ${exprText(e.r)})`;
    return "?";
  }

  /** RETURNING …: the columns a statement gives back. */
  function given(p) {
    if (!p.opt("id", "returning")) return null;
    const items = [];
    do {
      const e = p.expr();
      if (p.opt("kw", "as")) e.as = p.name();
      items.push(e);
    } while (p.opt("op", ","));
    return items;
  }
  /** The answer of a statement that writes: its tag, and the rows it touched when asked for. */
  const written = (tag, items, t, rows, cx) =>
    items
      ? Object.assign(
          select({ items, from: t.name }, cx, () => Object.assign({}, t, { rows })),
          { tag },
        )
      : { tag };
  /** The name of the unique index that a row runs into, with the row that is there already. */
  function clash(t, row, besides) {
    for (const i of t.indexes.filter((x) => x.unique)) {
      const at = i.cols.map((c) => t.cols.findIndex((x) => x.name === c));
      if (at.some((n) => row[n] === null || row[n] === undefined)) continue;
      const other = t.rows.find((r) => r !== besides && at.every((n) => compare(r[n], row[n]) === 0));
      if (other) return { index: i, other, vals: at.map((n) => row[n]) };
    }
    return null;
  }
  const refuse = ({ index, vals }) => {
    throw new SqlError(
      `duplicate key value violates unique constraint "${index.name}"\nDETAIL:  Key (${index.cols.join(", ")})=(${vals.map((v) => show(v)).join(", ")}) already exists.`,
    );
  };
  const copyOf = (tables) =>
    Object.fromEntries(
      Object.entries(tables).map(([n, t]) => [
        n,
        Object.assign({}, t, { rows: t.rows.map((r) => r.slice()), indexes: t.indexes.slice(), cols: t.cols.slice() }),
      ]),
    );

  /* one statement: returns {tag, cols?, rows?, notice?} or throws SqlError */
  function exec1(text, cx) {
    const p = new P(text);
    const x = p.peek();
    if (!x) return { tag: "" };
    const s = cx.s,
      conn = cx.conn;
    const me = s.roles[conn.user];
    const db = s.dbs[conn.db];
    const tableOf = (n, write) => {
      const t = db.tables[n];
      if (!t) {
        const v = !write && catalog(s, conn, n, cx.world);
        if (v) return { view: v };
        throw new SqlError(`relation "${n}" does not exist`);
      }
      return t;
    };
    if (conn.failed && !(p.kw("rollback", "commit", "end") || p.is("id", "abort")))
      throw new SqlError("current transaction is aborted, commands ignored until end of transaction block");
    const needSuper = (what) => {
      if (!me.super) throw new SqlError(`permission denied to ${what}`);
    };
    if (p.opt("kw", "explain")) {
      const analyze = !!p.opt("kw", "analyze");
      p.take("kw", "select");
      const q = selectParse(p);
      const t = db.tables[q.from];
      if (!t) throw new SqlError(`relation "${q.from}" does not exist`);
      const idx =
        q.where &&
        q.where.op === "=" &&
        q.where.l.col &&
        t.indexes.find((i) => i.cols[0] === q.where.l.col.split(".").pop());
      const rows = Math.max(1, t.rows.length);
      const cost = (rows / 100 + rows * 0.0125).toFixed(2);
      const lines = idx
        ? [
            `Index Scan using ${idx.name} on ${t.name}  (cost=0.29..8.31 rows=1 width=48)${analyze ? " (actual time=0.015..0.016 rows=1 loops=1)" : ""}`,
            `  Index Cond: ${exprText(q.where)}`,
          ]
        : [
            `Seq Scan on ${t.name}  (cost=0.00..${cost} rows=${q.where ? Math.max(1, Math.round(rows / 200)) : rows} width=48)${analyze ? ` (actual time=0.010..${(rows * 0.0021).toFixed(3)} rows=${q.where ? 1 : rows} loops=1)` : ""}`,
          ]
            .concat(q.where ? [`  Filter: ${exprText(q.where)}`] : [])
            .concat(analyze && q.where ? [`  Rows Removed by Filter: ${rows - 1}`] : []);
      if (analyze)
        lines.push("Planning Time: 0.061 ms", `Execution Time: ${idx ? "0.031" : (rows * 0.0024).toFixed(3)} ms`);
      return { tag: "EXPLAIN", cols: [{ name: "QUERY PLAN", type: "text" }], rows: lines.map((l) => [l]) };
    }
    if (p.opt("kw", "select")) {
      const q = selectParse(p);
      p.end();
      return select(q, cx, tableOf);
    }
    if (p.opt("kw", "show")) {
      const n = p.is("kw", "all") ? (p.take("kw"), "all") : p.name();
      p.end();
      const h = conn.h;
      const vals = {
        listen_addresses: s.listen.addrs.join(", "),
        port: String(s.listen.port),
        max_connections: setting(h, "max_connections", "100"),
        shared_buffers: setting(h, "shared_buffers", "128MB"),
        data_directory: paths(h).data,
        config_file: paths(h).conf,
        hba_file: paths(h).hba,
        server_version: "16.4",
        password_encryption: setting(h, "password_encryption", "scram-sha-256"),
        search_path: '"$user", public',
        timezone: "UTC",
      };
      if (n === "all")
        return { tag: "SHOW", cols: [{ name: "name" }, { name: "setting" }], rows: Object.entries(vals) };
      if (!(n in vals)) throw new SqlError(`unrecognized configuration parameter "${n}"`);
      if (["data_directory", "config_file", "hba_file"].includes(n) && !me.super)
        throw new SqlError(
          `permission denied to examine "${n}"\nDETAIL:  Only roles with privileges of the "pg_read_all_settings" role may examine this parameter.`,
        );
      return { tag: "SHOW", cols: [{ name: n }], rows: [[vals[n]]] };
    }
    if (p.kw("begin") || p.is("id", "start")) {
      if (conn.saved) return { tag: "BEGIN", notice: "WARNING:  there is already a transaction in progress" };
      conn.saved = copyOf(db.tables);
      return { tag: p.is("id", "start") ? "START TRANSACTION" : "BEGIN" };
    }
    if (p.kw("commit", "rollback", "end") || p.is("id", "abort")) {
      const back = !p.kw("commit", "end") || conn.failed;
      const { saved } = conn;
      if (back && saved) {
        // the numbers of a serial column that were given out stay used
        for (const [n, t] of Object.entries(saved)) if (db.tables[n]) t.seq = db.tables[n].seq;
        db.tables = saved;
      }
      conn.saved = null;
      conn.failed = false;
      return Object.assign(
        { tag: back ? "ROLLBACK" : "COMMIT" },
        saved ? {} : { notice: "WARNING:  there is no transaction in progress" },
      );
    }
    if (p.is("id", "set") || p.is("kw", "set")) return { tag: "SET" };
    if (p.opt("kw", "insert")) {
      p.take("kw", "into");
      const t = tableOf(p.qname(), true);
      let cols = t.cols.map((c) => c.name);
      if (p.opt("op", "(")) {
        cols = [p.name()];
        while (p.opt("op", ",")) cols.push(p.name());
        p.take("op", ")");
      }
      for (const c of cols)
        if (!t.cols.some((x) => x.name === c))
          throw new SqlError(`column "${c}" of relation "${t.name}" does not exist`);
      p.take("kw", "values");
      const tuples = [];
      do {
        p.take("op", "(");
        const vs = [p.expr()];
        while (p.opt("op", ",")) vs.push(p.expr());
        p.take("op", ")");
        if (vs.length > cols.length) throw new SqlError("INSERT has more expressions than target columns");
        tuples.push(vs);
      } while (p.opt("op", ","));
      let other = null; // ON CONFLICT: {cols, sets}
      if (p.opt("kw", "on")) {
        p.take("id", "conflict");
        other = { cols: null, sets: null };
        if (p.opt("op", "(")) {
          other.cols = [p.name()];
          while (p.opt("op", ",")) other.cols.push(p.name());
          p.take("op", ")");
          if (!t.indexes.some((i) => i.unique && i.cols.slice().sort().join() === other.cols.slice().sort().join()))
            throw new SqlError("there is no unique or exclusion constraint matching the ON CONFLICT specification");
        }
        p.take("id", "do");
        if (p.opt("kw", "update")) {
          p.take("kw", "set");
          other.sets = [];
          do {
            const c = p.name();
            p.take("op", "=");
            other.sets.push([c, p.expr()]);
          } while (p.opt("op", ","));
        } else p.take("id", "nothing");
      }
      const items = given(p);
      p.end();
      if (!can(s, conn, t, "INSERT")) throw new SqlError(`permission denied for table ${t.name}`);
      const before = t.rows.slice();
      const add = tuples.map((vs) => {
        const row = t.cols.map((c) => {
          const i = cols.indexOf(c.name);
          let v = i >= 0 && i < vs.length ? ev(vs[i], {}, cx) : c.def !== undefined ? ev(c.def, {}, cx) : null;
          if (v === null && /serial/.test(c.type)) v = ++t.seq;
          v = coerce(v, c.type, c.name);
          if (v === null && (c.notnull || c.pk))
            throw new SqlError(`null value in column "${c.name}" of relation "${t.name}" violates not-null constraint`);
          return v;
        });
        const hit = clash(t, row);
        if (!hit) {
          t.rows.push(row);
          return row;
        }
        if (!other) {
          t.rows = before;
          refuse(hit);
        }
        if (!other.sets) return null;
        const both = t.cols.concat(t.cols.map((c) => Object.assign({}, c, { name: `excluded.${c.name}` })));
        const now = hit.other.concat(row);
        const vals = other.sets.map(([c, e]) => [
          t.cols.findIndex((x) => x.name === c),
          ev(e, { cols: both, row: now, excluded: true }, cx),
        ]);
        for (const [i, v] of vals) hit.other[i] = coerce(v, t.cols[i].type);
        return hit.other;
      });
      const done = add.filter(Boolean);
      return written(`INSERT 0 ${done.length}`, items, t, done, cx);
    }
    if (p.opt("kw", "update")) {
      const t = tableOf(p.qname(), true);
      p.take("kw", "set");
      const sets = [];
      do {
        const c = p.name();
        p.take("op", "=");
        if (!t.cols.some((x) => x.name === c))
          throw new SqlError(`column "${c}" of relation "${t.name}" does not exist`);
        sets.push([c, p.expr()]);
      } while (p.opt("op", ","));
      const where = p.opt("kw", "where") ? p.expr() : null;
      const items = given(p);
      p.end();
      if (!can(s, conn, t, "UPDATE")) throw new SqlError(`permission denied for table ${t.name}`);
      const old = new Map();
      try {
        for (const row of t.rows) {
          if (where && ev(where, { cols: t.cols, row }, cx) !== true) continue;
          const vals = sets.map(([c, e]) => [t.cols.findIndex((x) => x.name === c), ev(e, { cols: t.cols, row }, cx)]);
          old.set(row, row.slice());
          for (const [i, v] of vals) {
            row[i] = coerce(v, t.cols[i].type);
            if (row[i] === null && (t.cols[i].notnull || t.cols[i].pk))
              throw new SqlError(
                `null value in column "${t.cols[i].name}" of relation "${t.name}" violates not-null constraint`,
              );
          }
        }
        for (const row of old.keys()) {
          const hit = clash(t, row, row);
          if (hit) refuse(hit);
        }
      } catch (e) {
        for (const [row, was] of old) row.splice(0, row.length, ...was);
        throw e;
      }
      return written(`UPDATE ${old.size}`, items, t, [...old.keys()], cx);
    }
    if (p.opt("kw", "delete")) {
      p.take("kw", "from");
      const t = tableOf(p.qname(), true);
      const where = p.opt("kw", "where") ? p.expr() : null;
      const items = given(p);
      p.end();
      if (!can(s, conn, t, "DELETE")) throw new SqlError(`permission denied for table ${t.name}`);
      const gone = t.rows.filter((row) => !where || ev(where, { cols: t.cols, row }, cx) === true);
      const set = new Set(gone);
      t.rows = t.rows.filter((row) => !set.has(row));
      return written(`DELETE ${gone.length}`, items, t, gone, cx);
    }
    if (p.opt("kw", "truncate")) {
      p.opt("kw", "table");
      const t = tableOf(p.qname(), true);
      p.end();
      if (!can(s, conn, t, "TRUNCATE")) throw new SqlError(`permission denied for table ${t.name}`);
      t.rows = [];
      return { tag: "TRUNCATE TABLE" };
    }
    if (p.opt("kw", "create")) {
      const unique = !!p.opt("kw", "unique");
      if (p.opt("kw", "table")) {
        const ifne = p.opt("kw", "if") && (p.take("kw", "not"), p.take("kw", "exists"), true);
        const n = p.qname();
        p.take("op", "(");
        const cols = [];
        do {
          if (p.opt("kw", "primary")) {
            p.take("kw", "key");
            p.take("op", "(");
            const k = p.name();
            p.take("op", ")");
            const c = cols.find((x) => x.name === k);
            if (c) c.pk = true;
            continue;
          }
          const c = { name: p.name(), type: "" };
          const ty = [];
          let depth = 0;
          while (
            p.peek() &&
            (depth || (!p.is("op", ",") && !p.is("op", ")") && !p.kw("primary", "not", "default", "unique", "null")))
          ) {
            const y = p.t[p.i++];
            if (y.k === "op" && y.v === "(") depth++;
            if (y.k === "op" && y.v === ")") depth--;
            ty.push(y.k === "op" ? y.v : String(y.raw || y.v).toLowerCase());
          }
          c.type = ty.join(" ").replace(/\s*([(),])\s*/g, "$1");
          if (!c.type) p.err();
          for (;;) {
            if (p.opt("kw", "primary")) {
              p.take("kw", "key");
              c.pk = true;
            } else if (p.opt("kw", "not")) {
              p.take("kw", "null");
              c.notnull = true;
            } else if (p.opt("kw", "null")) {
              /* nullable */
            } else if (p.opt("kw", "unique")) c.unique = true;
            else if (p.opt("kw", "default")) c.def = p.add();
            else break;
          }
          cols.push(c);
        } while (p.opt("op", ","));
        p.take("op", ")");
        p.end();
        if (db.tables[n]) {
          if (ifne) return { tag: "CREATE TABLE", notice: `NOTICE:  relation "${n}" already exists, skipping` };
          throw new SqlError(`relation "${n}" already exists`);
        }
        if (!me.super && db.owner !== conn.user) throw new SqlError("permission denied for schema public");
        const t = newTable(n, conn.user, cols);
        if (cols.some((c) => c.pk))
          t.indexes.push({ name: `${n}_pkey`, cols: [cols.find((c) => c.pk).name], unique: true });
        for (const c of cols)
          if (c.unique) t.indexes.push({ name: `${n}_${c.name}_key`, cols: [c.name], unique: true, constraint: true });
        db.tables[n] = t;
        return { tag: "CREATE TABLE" };
      }
      if (p.opt("kw", "index")) {
        let n = null;
        if (!p.is("kw", "on")) n = p.name();
        p.take("kw", "on");
        const t = tableOf(p.qname(), true);
        p.take("op", "(");
        const cols = [p.name()];
        while (p.opt("op", ",")) cols.push(p.name());
        p.take("op", ")");
        p.end();
        if (!me.super && t.owner !== conn.user) throw new SqlError(`must be owner of table ${t.name}`);
        for (const c of cols) if (!t.cols.some((x) => x.name === c)) throw new SqlError(`column "${c}" does not exist`);
        n = n || `${t.name}_${cols.join("_")}_idx`;
        if (t.indexes.some((i) => i.name === n)) throw new SqlError(`relation "${n}" already exists`);
        t.indexes.push({ name: n, cols, unique });
        return { tag: "CREATE INDEX" };
      }
      if (p.opt("kw", "database")) {
        const n = p.name();
        let owner = conn.user;
        p.opt("kw", "with");
        if (p.opt("kw", "owner")) {
          p.opt("op", "=");
          owner = p.name();
        }
        p.end();
        if (!me.super && !me.createdb) throw new SqlError("permission denied to create database");
        if (s.dbs[n]) throw new SqlError(`database "${n}" already exists`);
        if (!s.roles[owner]) throw new SqlError(`role "${owner}" does not exist`);
        s.dbs[n] = { owner, tables: {}, connect: { PUBLIC: true } };
        return { tag: "CREATE DATABASE" };
      }
      if (p.kw("role", "user")) {
        const isUser = p.take("kw").v === "user";
        const n = p.name();
        const r = { super: false, login: isUser, pw: null, createdb: false };
        roleOpts(p, r);
        p.end();
        needSuper("create role");
        if (s.roles[n]) throw new SqlError(`role "${n}" already exists`);
        s.roles[n] = r;
        return { tag: "CREATE ROLE" };
      }
      return p.err();
    }
    if (p.opt("kw", "alter")) {
      if (!p.kw("role", "user")) return p.err();
      p.take("kw");
      const n = p.name();
      const r = s.roles[n];
      if (!r) throw new SqlError(`role "${n}" does not exist`);
      const tmp = Object.assign({}, r);
      roleOpts(p, tmp);
      p.end();
      if (!me.super && !(n === conn.user && Object.keys(tmp).every((k) => k === "pw" || tmp[k] === r[k])))
        throw new SqlError("permission denied to alter role");
      Object.assign(r, tmp);
      return { tag: "ALTER ROLE" };
    }
    if (p.opt("kw", "drop")) {
      const what = p.take("kw").v;
      const ifx = !!(p.opt("kw", "if") && p.take("kw", "exists"));
      const n = what === "table" || what === "index" ? p.qname() : p.name();
      p.end();
      if (what === "table") {
        const t = db.tables[n];
        if (!t) {
          if (ifx) return { tag: "DROP TABLE", notice: `NOTICE:  table "${n}" does not exist, skipping` };
          throw new SqlError(`table "${n}" does not exist`);
        }
        if (!me.super && t.owner !== conn.user) throw new SqlError(`must be owner of table ${n}`);
        delete db.tables[n];
        return { tag: "DROP TABLE" };
      }
      if (what === "index") {
        const t = Object.values(db.tables).find((x) => x.indexes.some((i) => i.name === n));
        if (!t) {
          if (ifx) return { tag: "DROP INDEX", notice: `NOTICE:  index "${n}" does not exist, skipping` };
          throw new SqlError(`index "${n}" does not exist`);
        }
        t.indexes = t.indexes.filter((i) => i.name !== n);
        return { tag: "DROP INDEX" };
      }
      if (what === "database") {
        if (!s.dbs[n]) {
          if (ifx) return { tag: "DROP DATABASE", notice: `NOTICE:  database "${n}" does not exist, skipping` };
          throw new SqlError(`database "${n}" does not exist`);
        }
        if (n === conn.db) throw new SqlError("cannot drop the currently open database");
        if (!me.super && s.dbs[n].owner !== conn.user) throw new SqlError(`must be owner of database ${n}`);
        if (s.backends.some((b) => b.db === n))
          throw new SqlError(
            `database "${n}" is being accessed by other users\nDETAIL:  There is 1 other session using the database.`,
          );
        delete s.dbs[n];
        return { tag: "DROP DATABASE" };
      }
      if (what === "role" || what === "user") {
        if (!s.roles[n]) {
          if (ifx) return { tag: "DROP ROLE", notice: `NOTICE:  role "${n}" does not exist, skipping` };
          throw new SqlError(`role "${n}" does not exist`);
        }
        needSuper("drop role");
        if (n === conn.user) throw new SqlError("current user cannot be dropped");
        delete s.roles[n];
        return { tag: "DROP ROLE" };
      }
      return p.err();
    }
    if (p.kw("grant", "revoke")) {
      const grant = p.take("kw").v === "grant";
      const perms = [];
      if (p.opt("kw", "all")) {
        p.opt("kw", "privileges");
        perms.push("ALL");
      } else
        do {
          const y = p.take(p.peek() && p.peek().k === "kw" ? "kw" : "id").v.toUpperCase();
          if (
            ![
              "SELECT",
              "INSERT",
              "UPDATE",
              "DELETE",
              "TRUNCATE",
              "CONNECT",
              "USAGE",
              "CREATE",
              "REFERENCES",
              "TRIGGER",
              "TEMPORARY",
              "TEMP",
            ].includes(y)
          )
            throw new SqlError(`unrecognized privilege type "${y.toLowerCase()}"`);
          perms.push(y);
        } while (p.opt("op", ","));
      p.take("kw", "on");
      let targets,
        kind = "table";
      if (p.opt("kw", "database")) {
        kind = "database";
        targets = [p.name()];
      } else if (p.opt("kw", "schema")) {
        kind = "schema";
        targets = [p.name()];
      } else if (p.opt("kw", "all")) {
        p.take("kw", "tables");
        p.take("kw", "in");
        p.take("kw", "schema");
        const sc = p.name();
        if (sc !== "public") throw new SqlError(`schema "${sc}" does not exist`);
        targets = Object.keys(db.tables);
      } else {
        p.opt("kw", "table");
        targets = [p.qname()];
        while (p.opt("op", ",")) targets.push(p.qname());
      }
      p.take("kw", grant ? "to" : "from");
      const who = [];
      do who.push(p.is("kw", "public") ? (p.take("kw"), "PUBLIC") : p.name());
      while (p.opt("op", ","));
      p.end();
      for (const w of who) if (w !== "PUBLIC" && !s.roles[w]) throw new SqlError(`role "${w}" does not exist`);
      if (kind === "database") {
        const d = s.dbs[targets[0]];
        if (!d) throw new SqlError(`database "${targets[0]}" does not exist`);
        if (!me.super && d.owner !== conn.user) throw new SqlError(`permission denied for database ${targets[0]}`);
        for (const w of who) if (perms.includes("CONNECT") || perms.includes("ALL")) d.connect[w] = grant;
        return { tag: grant ? "GRANT" : "REVOKE" };
      }
      if (kind === "schema") {
        if (targets[0] !== "public") throw new SqlError(`schema "${targets[0]}" does not exist`);
        return { tag: grant ? "GRANT" : "REVOKE" };
      }
      const TP = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"];
      for (const n of targets) {
        const t = db.tables[n];
        if (!t) throw new SqlError(`relation "${n}" does not exist`);
        if (!me.super && t.owner !== conn.user) throw new SqlError(`permission denied for table ${n}`);
        for (const w of who) {
          const set = (t.grants[w] = t.grants[w] || new Set());
          for (const pm of perms.includes("ALL") ? TP : perms) {
            if (!TP.includes(pm)) throw new SqlError(`invalid privilege type ${pm} for relation`);
            if (grant) set.add(pm);
            else set.delete(pm);
          }
        }
      }
      return { tag: grant ? "GRANT" : "REVOKE" };
    }
    return p.err();
  }
  function roleOpts(p, r) {
    p.opt("kw", "with");
    for (;;) {
      if (p.opt("kw", "login")) r.login = true;
      else if (p.opt("kw", "nologin")) r.login = false;
      else if (p.opt("kw", "superuser")) r.super = true;
      else if (p.opt("kw", "nosuperuser")) r.super = false;
      else if (p.opt("kw", "createdb")) r.createdb = true;
      else if (p.opt("kw", "nocreatedb")) r.createdb = false;
      else if (p.opt("kw", "password")) r.pw = p.is("kw", "null") ? (p.take("kw"), null) : p.take("str").v;
      else break;
    }
  }
  function selectParse(p) {
    const q = { distinct: !!p.opt("kw", "distinct"), items: [], from: null, alias: null };
    do {
      const e = p.expr();
      if (p.opt("kw", "as")) e.as = p.name();
      else if (p.is("id")) e.as = p.name();
      q.items.push(e);
    } while (p.opt("op", ","));
    if (p.opt("kw", "from")) {
      q.from = p.qname();
      if (p.opt("kw", "as") || p.is("id")) q.alias = p.name();
    }
    if (p.opt("kw", "where")) q.where = p.expr();
    if (p.opt("kw", "group")) {
      p.take("kw", "by");
      q.group = [p.expr()];
      while (p.opt("op", ",")) q.group.push(p.expr());
    }
    if (p.opt("kw", "having")) q.having = p.expr();
    if (p.opt("kw", "order")) {
      p.take("kw", "by");
      q.order = [];
      do {
        const e = p.expr();
        const desc = !!p.opt("kw", "desc");
        if (!desc) p.opt("kw", "asc");
        q.order.push({ e, desc });
      } while (p.opt("op", ","));
    }
    if (p.opt("kw", "limit")) q.limit = p.is("kw", "all") ? (p.take("kw"), null) : p.take("num").v;
    if (p.opt("kw", "offset")) q.offset = p.take("num").v;
    return q;
  }
  function select(q, cx, tableOf) {
    let cols = [],
      rows = [[]];
    if (q.from) {
      const t = tableOf(q.from, false);
      if (t.view) ({ cols, rows } = t.view);
      else {
        if (!can(cx.s, cx.conn, t, "SELECT")) throw new SqlError(`permission denied for table ${t.name}`);
        cols = t.cols;
        rows = t.rows;
      }
    }
    if (q.where) rows = rows.filter((row) => ev(q.where, { cols, row }, cx) === true);
    // * expands to every column
    const items = q.items.flatMap((e) =>
      e.star && !e.fn
        ? q.from
          ? cols.map((c) => ({ col: c.name }))
          : (() => {
              throw new SqlError("SELECT * with no tables specified is not valid");
            })()
        : [e],
    );
    const agg = items.some(hasAgg) || !!q.group;
    let out;
    if (agg) {
      const groups = new Map();
      for (const row of rows) {
        const k = JSON.stringify((q.group || []).map((g) => ev(g, { cols, row }, cx)));
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(row);
      }
      if (!q.group && !groups.size) groups.set("[]", []);
      out = [...groups.values()]
        .filter((g) => !q.having || ev(q.having, { cols, row: g[0] || [], group: g }, cx) === true)
        .map((g) => ({
          vals: items.map((e) => ev(e, { cols, row: g[0] || [], group: g }, cx)),
          row: g[0] || [],
          group: g,
        }));
    } else out = rows.map((row) => ({ vals: items.map((e) => ev(e, { cols, row }, cx)), row }));
    if (q.distinct) {
      const seen = new Set();
      out = out.filter((o) => {
        const k = JSON.stringify(o.vals);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    }
    const names = items.map((e) => (e.as ? e.as : e.fn ? nameOfFn(e) : label(e)));
    if (q.order) {
      const keyOf = (o, e) => {
        if ("lit" in e && typeof e.lit === "number") return o.vals[e.lit - 1];
        if (e.col && names.includes(e.col) && !cols.some((c) => c.name === e.col)) return o.vals[names.indexOf(e.col)];
        return ev(
          e,
          { cols, row: o.row, group: o.group, alias: Object.fromEntries(names.map((n, i) => [n, o.vals[i]])) },
          cx,
        );
      };
      out.sort((a, b) => {
        for (const { e, desc } of q.order) {
          const x = keyOf(a, e),
            y = keyOf(b, e);
          const c = x === null && y === null ? 0 : x === null ? 1 : y === null ? -1 : compare(x, y);
          if (c) return desc ? -c : c;
        }
        return 0;
      });
    }
    if (q.offset) out = out.slice(q.offset);
    if (q.limit != null) out = out.slice(0, q.limit);
    // a column's type, carried through arithmetic and casts (numeric(8,2) * 2 still prints 2 decimals)
    const colType = (e) =>
      !e
        ? ""
        : e.col
          ? (cols.find((c) => c.name === e.col.split(".").pop()) || {}).type || ""
          : e.op === "cast"
            ? e.type
            : ["+", "-", "*", "neg"].includes(e.op)
              ? colType(e.l || e.e) || colType(e.r)
              : "";
    const types = items.map((e) =>
      e.col || e.op
        ? colType(e)
        : e.fn === "count"
          ? "int"
          : e.fn === "avg"
            ? "avg"
            : ["sum", "min", "max"].includes(e.fn)
              ? colType(e.args[0]) || "numeric"
              : "",
    );
    return {
      tag: `SELECT ${out.length}`,
      cols: names.map((n, i) => ({ name: n, type: types[i] || "" })),
      rows: out.map((o) => o.vals),
    };
  }
  // run a script as a session: [{tag, cols, rows, notice} | {error}] (stops at the first error if stop)
  function run(conn, sql, opt = {}) {
    const s = state(conn.h);
    const out = [];
    const world = conn.h.world;
    for (const st of split(sql)) {
      const cx = {
        s,
        conn,
        world,
        now: world ? world.now() : Date.now(),
        version: `PostgreSQL 16.4${buildOf(conn.h) ? ` (${buildOf(conn.h)})` : ""} on x86_64-pc-linux-gnu, compiled by gcc (GCC) 13.2.0, 64-bit`,
        warn: [],
      };
      conn.query = st;
      try {
        const r = /** @type {any} */ (exec1(st, cx));
        if (cx.warn.length) r.notice = cx.warn.join("\n");
        out.push(r);
      } catch (e) {
        if (!(e instanceof SqlError)) throw e;
        if (conn.h.inside) {
          logLine(conn.h, `ERROR:  ${e.message.split("\n")[0]}`);
          logLine(conn.h, `STATEMENT:  ${st}`);
        }
        if (conn.saved) conn.failed = true;
        out.push({ error: e.message });
        if (opt.stop) break;
      }
    }
    return out;
  }
  // format a result as psql does: aligned (default), unaligned (-A), tuples only (-t), expanded (-x)
  function format(r, o = {}) {
    if (r.error) return null;
    if (!r.cols) return o.quiet ? "" : r.tag + "\n";
    // the rows of INSERT … RETURNING are followed by the tag of the statement
    if (/^(INSERT|UPDATE|DELETE)/.test(r.tag || "") && !r.shown)
      return format(Object.assign({}, r, { shown: true }), o) + (o.quiet ? "" : r.tag + "\n");
    const cells = r.rows.map((row) => row.map((v, i) => show(v, r.cols[i].type)));
    const right = r.cols.map((c) =>
      /^(int|integer|bigint|numeric|avg|serial|bigserial|smallint|real|decimal)/.test(c.type || ""),
    );
    if (o.unaligned) {
      const sep = o.sep ?? "|";
      const lines = (o.tuples ? [] : [r.cols.map((c) => c.name).join(sep)]).concat(cells.map((c) => c.join(sep)));
      if (!o.tuples) lines.push(`(${r.rows.length} row${r.rows.length === 1 ? "" : "s"})`);
      return lines.join("\n") + "\n";
    }
    if (o.expanded) {
      if (!r.rows.length) return "(0 rows)\n\n";
      const w = Math.max(...r.cols.map((c) => c.name.length));
      const vw = Math.max(1, ...cells.flat().map((c) => c.length));
      return (
        cells
          .map((row, n) => {
            const head = `-[ RECORD ${n + 1} ]`;
            const bar = head + "-".repeat(Math.max(0, w + 1 - head.length)) + "+" + "-".repeat(vw + 1);
            return [o.tuples ? null : bar, ...row.map((v, i) => `${r.cols[i].name.padEnd(w)} | ${v}`)]
              .filter((x) => x !== null)
              .join("\n");
          })
          .join("\n") + "\n\n"
      );
    }
    const w = r.cols.map((c, i) => Math.max(o.tuples ? 0 : c.name.length, ...cells.map((row) => row[i].length)));
    const line = (row) =>
      " " +
      row.map((v, i) => (right[i] ? v.padStart(w[i]) : v.padEnd(w[i]))).join(" | ") +
      (right[right.length - 1] ? " " : "");
    const center = (t, n) => " ".repeat(Math.floor((n - t.length) / 2)) + t + " ".repeat(Math.ceil((n - t.length) / 2));
    const lines = [];
    if (!o.tuples) {
      lines.push(" " + r.cols.map((c, i) => center(c.name, w[i])).join(" | ") + " ");
      lines.push(w.map((n) => "-".repeat(n + 2)).join("+"));
    }
    for (const row of cells) lines.push(line(row).replace(/\s+$/, (m) => (o.tuples ? "" : m)));
    if (!o.tuples) lines.push(`(${r.rows.length} row${r.rows.length === 1 ? "" : "s"})`);
    return lines.map((l) => l.replace(/\s+$/, "")).join("\n") + "\n" + (o.tuples ? "" : "\n");
  }

  /* ---------------------------------------------------------------- seeding (missions) */
  // a database with tables: spec = {owner, tables: {name: {cols: "id serial primary key, name text", rows: [[...]]}}}
  function seed(h, name, spec = {}) {
    const s = state(h);
    const d = (s.dbs[name] = s.dbs[name] || { owner: spec.owner || "postgres", tables: {}, connect: { PUBLIC: true } });
    const conn = { h, user: "postgres", db: name, pid: 0 };
    for (const [t, ts] of Object.entries(spec.tables || {})) {
      const r = run(conn, `CREATE TABLE ${t} (${ts.cols})`);
      if (r[0].error) throw new Error(`seed ${t}: ${r[0].error}`);
      const tb = d.tables[t];
      tb.owner = ts.owner || spec.owner || "postgres";
      for (const row of ts.rows || [])
        tb.rows.push(tb.cols.map((c, i) => coerce(row[i] === undefined ? null : row[i], c.type)));
      tb.seq = tb.rows.length;
    }
    return d;
  }
  function role(h, name, o = {}) {
    state(h).roles[name] = Object.assign({ super: false, login: true, pw: null, createdb: false }, o);
  }

  IG.pg = {
    paths,
    boot,
    known,
    buildOf,
    install,
    state,
    load,
    setting,
    sockets,
    parseHba,
    hbaMatch,
    connect,
    run,
    format,
    split,
    seed,
    role,
    show,
    SqlError,
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
