#!/usr/bin/env node
/* Regression tests for PostgreSQL (sim/pg.js, cmd/pg.js): the SQL subset, psql's output modes and
 * backslash commands, the interactive prompt, roles and privileges, pg_hba.conf (matching, reload,
 * broken files), listen_addresses (restart), passwords (PGPASSWORD, ~/.pgpass, URI), pg_isready and
 * the createdb/createuser wrappers.
 * Each case runs in a fresh world: a bastion, "db" (PostgreSQL with a database "shop": items and
 * an owner role "app" with a password) and "cl" (a client host).
 * Usage: node tests/run-selinux.js [filter] [-v] */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const scripts = [...html.matchAll(/<script src="\.\/(js\/[^"]+)"/g)]
  .map((m) => m[1])
  .filter((s) => !s.startsWith("js/ui/") && !s.startsWith("js/game/missions/"));
const ctx = vm.createContext({ console, Buffer, Date, Math, JSON, TextEncoder, TextDecoder, setTimeout, clearTimeout });
ctx.globalThis = ctx;
for (const s of scripts) vm.runInContext(fs.readFileSync(path.join(root, s), "utf8"), ctx, { filename: s });
const IG = ctx.IG;
const args = process.argv.slice(2);
const verbose = args.includes("-v");
const filter = args.find((a) => !a.startsWith("-"));
let pass = 0,
  fail = 0;
function fresh() {
  IG.clock.offset = 0;
  const w = new IG.World();
  w.bootstrap = true;
  w.addHost("db", {
    user: "ubuntu",
    ip: "10.0.1.70",
    pkgs: ["postgresql"],
    services: { postgresql: "active" },
    users: [{ name: "postgres", home: "/var/lib/postgresql", createHome: false }],
  });
  w.addHost("cl", { user: "ubuntu", ip: "10.0.1.71", pkgs: ["postgresql-client"] });
  const h = w.hosts.db;
  IG.pg.role(h, "app", { pw: "pw1" });
  IG.pg.seed(h, "shop", {
    tables: {
      items: {
        cols: "id serial primary key, name text not null, price numeric(8,2), qty int default 0",
        rows: [
          [1, "pen", 1.5, 10],
          [2, "ink", 7.25, 0],
          [3, "pad", 3, 5],
          [4, "Pencil", 0.8, null],
        ],
      },
    },
  });
  w.reconcile();
  w.bootstrap = false;
  const sh = new IG.Shell(w);
  sh.exec("ssh db");
  return { w, sh, h };
}
const run = (sh, line) => {
  const r = sh.exec(line);
  const text = (r.chunks || []).map((c) => c.text).join("");
  return { code: r.code, out: text.replace(/\x1b\[[\d;]*[mK]/g, "") };
};
const Q = (sql) => `sudo -u postgres psql -d shop -tAc "${sql}"`;
const LISTEN =
  "sudo sed -i \"s/^#listen_addresses = 'localhost'/listen_addresses = '*'/\" /etc/postgresql/16/main/postgresql.conf";
const HBA = (line) => `echo '${line}' | sudo tee -a /etc/postgresql/16/main/pg_hba.conf >/dev/null`;
const OPEN = [
  LISTEN,
  "sudo systemctl restart postgresql",
  HBA("host shop app 10.0.1.71/32 scram-sha-256"),
  "sudo systemctl reload postgresql",
];
const CL = ["exit", "ssh cl"];

/* [name, commands (last one is checked), expected (string | RegExp | {re, out, code}), extra check(w, h)] */
const CASES = [
  // ---- SQL
  ["select *", [Q("select * from items order by id")], "1|pen|1.50|10\n2|ink|7.25|0\n3|pad|3.00|5\n4|Pencil|0.80|"],
  ["where and like", [Q("select name from items where price > 1 and name like 'p%'")], "pen\npad"],
  ["ilike", [Q("select name from items where name ilike 'p%' order by name")], "Pencil\npad\npen"],
  ["is null", [Q("select name from items where qty is null")], "Pencil"],
  ["in / not in", [Q("select id from items where id not in (1, 2) order by id desc")], "4\n3"],
  ["between", [Q("select count(*) from items where price between 1 and 5")], "2"],
  ["aggregates", [Q("select count(*), sum(qty), min(price), max(name) from items")], "4|15|0.80|pen"],
  ["avg is exact", [Q("select avg(price) from items")], "3.1375000000000000"],
  [
    "group by + having",
    [
      Q(
        "select qty > 0 as stock, count(*) from items where qty is not null group by qty > 0 having count(*) > 0 order by 1",
      ),
    ],
    "f|1\nt|2",
  ],
  [
    "order by alias + limit offset",
    [Q("select name, price * 2 as p2 from items order by p2 desc limit 2 offset 1")],
    "pad|6.00\npen|3.00",
  ],
  ["distinct", [Q("select distinct qty > 0 from items where qty is not null order by 1")], "f\nt"],
  [
    "expressions",
    [Q("select 1 + 2 * 3, 7 / 2, 7 % 3, 'a' || 'b', upper('x'), length('abc'), coalesce(null, 5)")],
    "7|3|1|ab|X|3|5",
  ],
  ["now and interval", [Q("select now() - interval '1 hour' < now()")], "t"],
  ["no table", [Q("select * from nope")], { re: /ERROR:  relation "nope" does not exist/, code: 1 }],
  ["no column", [Q("select nope from items")], { re: /ERROR:  column "nope" does not exist/, code: 1 }],
  ["syntax error", [Q("selec 1")], { re: /ERROR:  syntax error at or near "selec"/, code: 1 }],
  ["unterminated string", [Q("select 'a")], { re: /unterminated quoted string/, code: 1 }],
  ["division by zero", [Q("select 1/0")], { re: /division by zero/, code: 1 }],
  [
    "insert + serial",
    [Q("insert into items (name, price) values ('cap', 2)"), Q("select id, qty from items where name = 'cap'")],
    "5|0",
  ],
  ["insert many", [Q("insert into items (name) values ('a'), ('b')")], "INSERT 0 2"],
  [
    "not null",
    [Q("insert into items (price) values (1)")],
    { re: /null value in column "name" of relation "items" violates not-null constraint/, code: 1 },
  ],
  [
    "duplicate key",
    [Q("insert into items (id, name) values (1, 'x')")],
    {
      re: /duplicate key value violates unique constraint "items_pkey"\nDETAIL:  Key \(id\)=\(1\) already exists/,
      code: 1,
    },
  ],
  [
    "bad integer",
    [Q("insert into items (name, qty) values ('x', 'many')")],
    { re: /invalid input syntax for type integer: "many"/, code: 1 },
  ],
  ["update", [Q("update items set qty = qty + 1 where qty is not null"), Q("select sum(qty) from items")], "18"],
  ["delete", [Q("delete from items where price < 2"), Q("select count(*) from items")], "2"],
  [
    "create / drop table",
    [Q("create table t (a int primary key, b varchar(3))"), Q("insert into t values (1, 'abcd')")],
    { re: /value too long for type character varying\(3\)/, code: 1 },
  ],
  ["create table twice", [Q("create table items (a int)")], { re: /relation "items" already exists/, code: 1 }],
  [
    "if not exists",
    [Q("create table if not exists items (a int)")],
    { re: /NOTICE:  relation "items" already exists, skipping/ },
  ],
  ["drop if exists", [Q("drop table if exists nope")], { re: /NOTICE:  table "nope" does not exist, skipping/ }],
  [
    "explain seq scan",
    [Q("explain select * from items where name = 'pen'")],
    /^Seq Scan on items  \(cost=[\d.]+ rows=1 width=48\)\n  Filter: \(name = 'pen'::text\)$/,
  ],
  [
    "explain index",
    [Q("create index on items (name)"), Q("explain select * from items where name = 'pen'")],
    /^Index Scan using items_name_idx on items/,
  ],
  ["show", [Q("show listen_addresses")], "localhost"],
  [
    "multiple statements stop at the first error",
    [Q("select 1; select nope; select 2")],
    { re: /^1\n[\s\S]*ERROR:  column "nope"/, code: 1 },
  ],
  // ---- psql
  [
    "aligned",
    ["sudo -u postgres psql -d shop -c 'select id, name from items where id < 3'"],
    " id | name\n----+------\n  1 | pen\n  2 | ink\n(2 rows)\n",
  ],
  [
    "expanded",
    ["sudo -u postgres psql -d shop -xc 'select id, name from items where id = 1'"],
    "-[ RECORD 1 ]+----\nid   | 1\nname | pen\n",
  ],
  ["-F", ["sudo -u postgres psql -d shop -tA -F , -c 'select id, name from items where id = 1'"], "1,pen"],
  [
    "\\dt",
    ["sudo -u postgres psql -d shop -c '\\dt'"],
    /List of relations\n Schema \| Name  \| Type  \|  Owner\n[-+]+\n public \| items \| table \| postgres/,
  ],
  [
    "\\d",
    ["sudo -u postgres psql -d shop -c '\\d items'"],
    /Table "public.items"[\s\S]* id     \| integer +\| +\| not null \| nextval\('items_id_seq'::regclass\)[\s\S]*Indexes:\n    "items_pkey" PRIMARY KEY, btree \(id\)/,
  ],
  ["\\du", ["sudo -u postgres psql -c '\\du'"], /postgres  \| Superuser, Create role/],
  ["-l", ["sudo -u postgres psql -l"], /List of databases[\s\S]* shop      \| postgres/],
  [
    "-f with line numbers",
    [
      "printf 'select 1;\\nselect nope;\\nselect 2;\\n' > /tmp/a.sql",
      "sudo -u postgres psql -d shop -tA -f /tmp/a.sql 2>/dev/null",
    ],
    "1\n2",
  ],
  [
    "-f error line",
    [
      "printf 'select 1;\\n\\nselect nope;\\n' > /tmp/a.sql",
      "sudo -u postgres psql -d shop -tA -f /tmp/a.sql 2>&1 >/dev/null",
    ],
    'psql:/tmp/a.sql:3: ERROR:  column "nope" does not exist',
  ],
  [
    "ON_ERROR_STOP",
    [
      "printf 'select nope;\\nselect 2;\\n' > /tmp/a.sql",
      "sudo -u postgres psql -d shop -tA -v ON_ERROR_STOP=1 -f /tmp/a.sql 2>/dev/null",
    ],
    { out: "", code: 3 },
  ],
  ["stdin script", ["echo 'select 41 + 1;' | sudo -u postgres psql -d shop -tA"], "42"],
  [
    "URI",
    [
      Q("alter role app password 'p@1'"),
      "psql 'postgresql://app:p%401@localhost:5432/shop' -tAc 'select current_user, current_database()'",
    ],
    "app|shop",
  ],
  ["--version", ["psql --version"], "psql (PostgreSQL) 16.4"],
  ["bad option", ["psql --nope"], { re: /unrecognized option '--nope'/, code: 1 }],
  // ---- the prompt
  [
    "interactive prompt",
    ["sudo -u postgres psql shop", "select count(*)", "from items;"],
    " count\n-------\n     4\n(1 row)\n",
    (w, h, sh) => sh.prompt() === "shop=#",
  ],
  ["continuation prompt", ["sudo -u postgres psql shop", "select 1"], "", (w, h, sh) => sh.prompt() === "shop-#"],
  ["\\q leaves", ["sudo -u postgres psql shop", "\\q", "hostname"], "db", (w, h, sh) => !sh.repl],
  [
    "\\c",
    ["sudo -u postgres psql shop", "\\c postgres"],
    'You are now connected to database "postgres" as user "postgres".',
    (w, h, sh) => sh.prompt() === "postgres=#",
  ],
  [
    "\\conninfo",
    ["sudo -u postgres psql shop", "\\conninfo"],
    'You are connected to database "shop" as user "postgres" via socket in "/var/run/postgresql" at port "5432".',
  ],
  ["\\x toggles", ["sudo -u postgres psql shop", "\\x", "select 1 as a;"], "-[ RECORD 1 ]+--\na | 1\n"],
  ["bad meta", ["sudo -u postgres psql shop", "\\nope"], "invalid command \\nope\nTry \\? for help."],
  [
    "user prompt",
    [Q("grant select on items to app"), "PGPASSWORD=pw1 psql -h localhost -U app shop"],
    /Type "help" for help./,
    (w, h, sh) => sh.prompt() === "shop=>",
  ],
  // ---- authentication
  [
    "peer: OS user must match",
    ["psql -U postgres"],
    { re: /FATAL:  Peer authentication failed for user "postgres"/, code: 2 },
  ],
  ["no role", ["psql"], { re: /FATAL:  role "ubuntu" does not exist/, code: 2 }],
  ["no password", ["psql -h localhost -U app shop"], { re: /fe_sendauth: no password supplied/, code: 2 }],
  [
    "wrong password",
    ["PGPASSWORD=x psql -h localhost -U app shop -c 'select 1'"],
    { re: /password authentication failed for user "app"/, code: 2 },
  ],
  [
    "no database",
    ["PGPASSWORD=pw1 psql -h localhost -U app nope -c 'select 1'"],
    { re: /FATAL:  database "nope" does not exist/, code: 2 },
  ],
  [
    ".pgpass",
    [
      "echo 'localhost:5432:shop:app:pw1' > ~/.pgpass",
      "chmod 600 ~/.pgpass",
      "psql -h localhost -U app shop -tAc 'select current_user'",
    ],
    "app",
  ],
  [
    "permission denied for table",
    ["PGPASSWORD=pw1 psql -h localhost -U app shop -c 'select * from items'"],
    { re: /ERROR:  permission denied for table items/, code: 1 },
  ],
  [
    "grant select",
    [
      Q("grant select on items to app"),
      "PGPASSWORD=pw1 psql -h localhost -U app shop -tAc 'select count(*) from items'",
    ],
    "4",
  ],
  [
    "select is not insert",
    [
      Q("grant select on items to app"),
      "PGPASSWORD=pw1 psql -h localhost -U app shop -c \"insert into items (name) values ('x')\"",
    ],
    { re: /permission denied for table items/, code: 1 },
  ],
  [
    "grant all tables in schema",
    [
      Q("grant all on all tables in schema public to app"),
      "PGPASSWORD=pw1 psql -h localhost -U app shop -tAc 'delete from items where id = 4'",
    ],
    "DELETE 1",
  ],
  [
    "revoke",
    [
      Q("grant select, insert on items to app"),
      Q("revoke insert on items from app"),
      "sudo -u postgres psql -d shop -c '\\dp items'",
    ],
    /app=r\/postgres/,
  ],
  [
    "revoke connect",
    [Q("revoke connect on database shop from public"), "PGPASSWORD=pw1 psql -h localhost -U app shop -c 'select 1'"],
    { re: /permission denied for database "shop"\nDETAIL:  User does not have CONNECT privilege./, code: 2 },
  ],
  [
    "nologin",
    [Q("alter role app nologin"), "PGPASSWORD=pw1 psql -h localhost -U app shop -c 'select 1'"],
    { re: /role "app" is not permitted to log in/, code: 2 },
  ],
  [
    "non-super cannot create roles",
    [Q("grant select on items to app"), "PGPASSWORD=pw1 psql -h localhost -U app shop -c 'create role x'"],
    { re: /permission denied to create role/, code: 1 },
  ],
  [
    "create user + login",
    [
      Q("create user bob with password 'b'"),
      "PGPASSWORD=b psql -h localhost -U bob -d postgres -tAc 'select current_user'",
    ],
    "bob",
  ],
  [
    "pg_hba reject",
    [
      "sudo sed -i '1i host all bob 127.0.0.1/32 reject' /etc/postgresql/16/main/pg_hba.conf",
      "sudo systemctl reload postgresql",
      "PGPASSWORD=b psql -h localhost -U bob -d postgres -c 'select 1'",
    ],
    { re: /pg_hba.conf rejects connection for host "127.0.0.1", user "bob"/, code: 2 },
  ],
  // ---- network and pg_hba.conf
  ["from another host: refused", [...CL, "pg_isready -h db"], { out: "db:5432 - no response", code: 2 }],
  [
    "psql refused",
    [...CL, "PGPASSWORD=pw1 psql -h db -U app shop -c 'select 1'"],
    {
      re: /connection to server at "db" \(10.0.1.70\), port 5432 failed: Connection refused\n\tIs the server running on that host and accepting TCP\/IP connections\?/,
      code: 2,
    },
  ],
  ["listen needs a restart", [LISTEN, "sudo systemctl reload postgresql", ...CL, "pg_isready -h db"], { code: 2 }],
  [
    "listen after restart",
    [LISTEN, "sudo systemctl restart postgresql", "ss -tln | grep -c 5432", ...CL, "pg_isready -h db"],
    "db:5432 - accepting connections",
  ],
  [
    "no pg_hba entry",
    [LISTEN, "sudo systemctl restart postgresql", ...CL, "PGPASSWORD=pw1 psql -h db -U app shop -c 'select 1'"],
    { re: /no pg_hba.conf entry for host "10.0.1.71", user "app", database "shop", no encryption/, code: 2 },
  ],
  [
    "hba needs a reload",
    [
      LISTEN,
      "sudo systemctl restart postgresql",
      HBA("host shop app 10.0.1.71/32 scram-sha-256"),
      ...CL,
      "PGPASSWORD=pw1 psql -h db -U app shop -c 'select 1'",
    ],
    { re: /no pg_hba.conf entry/, code: 2 },
  ],
  [
    "hba reload then in",
    [
      ...OPEN,
      Q("grant select on items to app"),
      ...CL,
      "PGPASSWORD=pw1 psql -h db -U app shop -tAc 'select count(*) from items'",
    ],
    "4",
  ],
  [
    "pg_reload_conf()",
    [
      LISTEN,
      "sudo systemctl restart postgresql",
      HBA("host all all 10.0.1.0/24 scram-sha-256"),
      Q("select pg_reload_conf()"),
      ...CL,
      "PGPASSWORD=pw1 psql -h db -U app shop -tAc 'select current_user'",
    ],
    "app",
  ],
  [
    "first matching line wins",
    [
      LISTEN,
      "sudo systemctl restart postgresql",
      HBA("host all app 10.0.1.71/32 reject"),
      HBA("host all all 10.0.1.71/32 trust"),
      "sudo systemctl reload postgresql",
      ...CL,
      "psql -h db -U app shop -c 'select 1'",
    ],
    { re: /rejects connection/, code: 2 },
  ],
  [
    "cidr",
    [
      LISTEN,
      "sudo systemctl restart postgresql",
      HBA("host all all 10.0.2.0/24 trust"),
      "sudo systemctl reload postgresql",
      ...CL,
      "psql -h db -U app shop -c 'select 1'",
    ],
    { re: /no pg_hba.conf entry/, code: 2 },
  ],
  [
    "broken hba: reload keeps old rules",
    [
      "echo 'host all all 10.0.0.0 trust' | sudo tee -a /etc/postgresql/16/main/pg_hba.conf",
      "sudo systemctl reload postgresql",
      "systemctl is-active postgresql",
    ],
    "active",
    (w, h) => IG.pg.state(h).log.some((l) => /invalid IP mask "10.0.0.0"/.test(l)),
  ],
  [
    "broken hba: start fails",
    [
      "echo 'hots all all 10.0.0.0/8 trust' | sudo tee -a /etc/postgresql/16/main/pg_hba.conf",
      "sudo systemctl restart postgresql",
      "sudo journalctl -u postgresql -n 5 | grep -c 'could not load pg_hba.conf'",
    ],
    "1",
    (w, h) => h.svcState("postgresql") === "failed",
  ],
  [
    "ufw drop",
    [
      ...OPEN,
      "sudo ufw allow 22/tcp",
      "sudo ufw --force enable",
      ...CL,
      "PGPASSWORD=pw1 psql -h db -U app shop -c 'select 1'",
    ],
    { re: /Connection timed out/, code: 2 },
  ],
  [
    "stopped server",
    ["sudo systemctl stop postgresql", "sudo -u postgres psql -c 'select 1'"],
    { re: /No such file or directory\n\tIs the server running locally/, code: 2 },
  ],
  ["pg_isready local", ["pg_isready"], "/var/run/postgresql:5432 - accepting connections"],
  // ---- sessions
  ["pg_stat_activity", [Q("select usename, state from pg_stat_activity")], "postgres|active"],
  [
    "terminate a backend",
    [Q("select pg_terminate_backend(99999)")],
    { re: /WARNING:  PID 99999 is not a PostgreSQL backend process/ },
  ],
  // ---- wrappers
  [
    "createdb",
    ["sudo -u postgres createdb -O app blog", Q("select datname from pg_database where datname = 'blog'")],
    "blog",
  ],
  [
    "createdb twice",
    ["sudo -u postgres createdb shop"],
    { re: /createdb: error: database creation failed: ERROR:  database "shop" already exists/, code: 1 },
  ],
  [
    "createuser",
    ["sudo -u postgres createuser carol", Q("select rolcanlogin from pg_roles where rolname = 'carol'")],
    "t",
  ],
  ["dropuser", ["sudo -u postgres dropuser app", Q("select count(*) from pg_roles where rolname = 'app'")], "0"],
  // ---- outside a host
  ["pods have no psql", ["exit", "psql"], { re: /not found/, code: 127 }],
];

for (const [name, lines, want, check] of CASES) {
  if (filter && !name.includes(filter)) continue;
  const { w, sh, h } = fresh();
  let r;
  for (const l of lines) {
    r = run(sh, l);
    w.reconcile();
  }
  const out = r.out.replace(/\n$/, "");
  let ok;
  if (want instanceof RegExp) ok = want.test(out);
  else if (typeof want === "string") ok = out === want;
  else
    ok =
      (!want.re || want.re.test(out)) &&
      (want.out === undefined || out === want.out) &&
      (want.code === undefined || r.code === want.code);
  if (ok && check) ok = !!check(w, h, sh);
  if (ok) pass++;
  else fail++;
  if (!ok || verbose)
    console.log(
      `${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n      code ${r.code}\n      ${out.split("\n").slice(0, 20).join("\n      ")}`}`,
    );
}

// ---- pg_hba.conf parsing and the SQL pieces on their own
{
  const t = (name, ok) => {
    if (filter && !name.includes(filter)) return;
    if (ok) pass++;
    else fail++;
    if (!ok || verbose) console.log(`${ok ? "PASS" : "FAIL"}  unit: ${name}`);
  };
  const P = IG.pg;
  t("hba netmask form", P.parseHba("host all all 10.0.0.0 255.0.0.0 md5").rules[0].addr === "10.0.0.0/8");
  t(
    "hba bad method",
    /invalid authentication method "pasword"/.test(P.parseHba("host all all 0.0.0.0/0 pasword").error),
  );
  t("hba lists", P.parseHba("host db1,db2 u1,u2 all md5").rules[0].dbs.length === 2);
  t("split keeps quoted ;", P.split("select ';'; select 2").length === 2);
  t("split drops comments", P.split("-- a;b\nselect 1;").length === 1);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
