/* Track: Linux basics — PostgreSQL. A new app server cannot reach its database: PostgreSQL only
 * listens on localhost, pg_hba.conf has no line for the app server, and the app's role was never
 * granted the tables. The player follows the error from the app's log to the database, fixing one
 * layer at a time (listen_addresses + restart, pg_hba.conf + reload, GRANT), then starts the app. */
(function (IG) {
  "use strict";
  const HOME = "/home/operator";
  const DB = (w) => w.hosts["db-03"];
  const APP = (w) => w.hosts["app-05"];
  const ENV = "/etc/shop-api.env";
  const PW = "Wint3r-Sale-26";
  const env = (h) =>
    Object.fromEntries(
      (h.vfs.read(ENV) || "")
        .split("\n")
        .map((l) => /^\s*([A-Z_]+)=(.*)$/.exec(l))
        .filter(Boolean)
        .map((m) => [m[1], m[2].trim()]),
    );
  // what shop-api does when it starts: connect with its settings and read both tables
  function appCheck(h) {
    const e = env(h);
    const r = IG.pg.connect(h.world, h, {
      host: e.DB_HOST,
      port: e.DB_PORT || "5432",
      user: e.DB_USER,
      db: e.DB_NAME,
      password: e.DB_PASSWORD || "",
      osUser: "shopapi",
      env: {},
    });
    if (r.err) return [`FATAL could not connect to database: ${r.err.split("\n")[0]}`];
    for (const q of ["SELECT id, status FROM orders LIMIT 1", "SELECT id, name FROM customers LIMIT 1"]) {
      const x = IG.pg.run(r.conn, q)[0];
      if (x.error) return [`FATAL startup query failed: ERROR: ${x.error.split("\n")[0]}`];
    }
    return null;
  }
  const perms = (w, t) => {
    const tb = IG.pg.state(DB(w)).dbs.shop.tables[t];
    return (tb && tb.grants.shop) || new Set();
  };

  IG.registerMission({
    id: "basics-13",
    track: "basics",
    order: 13,
    difficulty: 3,
    par: 720,
    xp: 260,
    title: "アプリがデータベースにつながらない",
    summary: "PostgreSQL の待ち受け・pg_hba.conf・権限を順にたどって、新しいアプリサーバーをつなぐ",
    story: [
      "注文 API（shop-api）を新しいサーバー app-05 に移しました。ところが起動してもすぐ止まります。",
      "データベースは db-03 の PostgreSQL 16 です。これまでは同じサーバーの中からしか使っていませんでした。",
      "app-05 のログから原因をたどり、db-03 側を直して、shop-api を動かしてください。データベースの認証はパスワードのままにします。",
    ],
    cwd: HOME,
    setup(w, B) {
      const night = IG.strftime("%b %d %H:%M:%S", w.now() - 40 * 60e3);
      w.addHost("db-03", {
        user: "ubuntu",
        ip: "10.0.1.93",
        pkgs: ["postgresql"],
        services: { postgresql: "active", ssh: "active" },
        users: [{ name: "postgres", home: "/var/lib/postgresql", createHome: false }],
      });
      w.addHost("app-05", {
        user: "ubuntu",
        ip: "10.0.1.95",
        pkgs: ["postgresql-client"],
        services: { "shop-api": "failed", "ssh": "active" },
        users: [{ name: "shopapi", home: "/opt/shop-api", createHome: false }],
        journal: {
          "shop-api": [
            "systemd[1]: Started shop-api.service - Shop order API.",
            'shop-api[1822]: FATAL could not connect to database: connection to server at "db-03" (10.0.1.93), port 5432 failed: Connection refused',
            "systemd[1]: shop-api.service: Main process exited, code=exited, status=1/FAILURE",
            "systemd[1]: shop-api.service: Failed with result 'exit-code'.",
          ].map((l) => `${night} app-05 ${l}`),
        },
      });
      const db = DB(w);
      IG.pg.role(db, "shop", { pw: PW });
      // the orders of the last days: 18 is yesterday
      const day = (d, h) => `${IG.strftime("%F", w.now() - (19 - d) * 86400e3)} ${String(h).padStart(2, "0")}:00:00`;
      IG.pg.seed(db, "shop", {
        tables: {
          customers: {
            cols: "id serial primary key, name text not null, email text",
            rows: [
              [1, "Aoi Sato", "aoi@example.com"],
              [2, "Ben Clarke", "ben@example.co.uk"],
              [3, "Chen Wei", "chen@example.tw"],
              [4, "Da-eun Kim", "daeun@example.kr"],
            ],
          },
          orders: {
            cols: "id serial primary key, customer_id int not null, total numeric(10,2) not null, status text not null, created_at timestamptz default now()",
            rows: [
              [1, 1, 4800, "shipped", day(15, 10)],
              [2, 3, 1250.5, "shipped", day(16, 9)],
              [3, 2, 980, "paid", day(17, 14)],
              [4, 4, 3200, "paid", day(17, 21)],
              [5, 1, 640, "new", day(18, 8)],
            ],
          },
        },
      });
      const app = APP(w);
      app.vfs.write(
        "/etc/systemd/system/shop-api.service",
        "[Unit]\nDescription=Shop order API\nAfter=network-online.target\n\n[Service]\nUser=shopapi\nEnvironmentFile=/etc/shop-api.env\nExecStart=/opt/shop-api/bin/shop-api\nRestart=on-failure\n\n[Install]\nWantedBy=multi-user.target\n",
      );
      app.vfs.write("/opt/shop-api/bin/shop-api", "\x7fELF\x02\x01\x01", { mode: 0o755, mkdirs: true });
      app.vfs.write(
        ENV,
        `# shop-api\nDB_HOST=db-03\nDB_PORT=5432\nDB_NAME=shop\nDB_USER=shop\nDB_PASSWORD=${PW}\nLISTEN=:8080\n`,
        {
          mode: 0o640,
          group: "shopapi",
        },
      );
      app.enabled["shop-api"] = true;
      app.checks["shop-api"] = appCheck;
      app.vfs.write("/etc/hosts", "127.0.0.1 localhost\n10.0.1.95 app-05\n10.0.1.93 db-03\n");
      B.files(w, {
        [HOME + "/tickets/INC-2215.txt"]: IG.t(
          "件名: shop-api が app-05 で起動しない\n対象: app-05 (10.0.1.95) と db-03 (10.0.1.93) / ユーザー ubuntu（どちらも sudo 可）\n接続: ssh app-05 / ssh db-03\n\nメモ:\n  shop-api の接続先は /etc/shop-api.env（DB_HOST・DB_USER・DB_PASSWORD）\n  db-03 では sudo -u postgres psql で管理者として入れます\n  shop-api が使うのはデータベース shop の orders と customers（読み取りと、orders への追加）\n",
        ),
      });
    },
    objectives: [
      {
        title: "どこで止まっているかを確かめる",
        detail: "shop-api のログを読み、app-05 から db-03 の PostgreSQL に自分でつないでみる",
        hints: [
          "`ssh app-05` → `sudo journalctl -u shop-api -n 5`。接続先とパスワードは `sudo cat /etc/shop-api.env` にあります。",
          "`pg_isready -h db-03` や `PGPASSWORD=<パスワード> psql -h db-03 -U shop -d shop -c 'select 1'` で、アプリと同じ経路を試せます。",
        ],
        check: (w, c) =>
          c.ran(/journalctl[^|]*shop-api|systemctl\s+status\s+shop-api/) &&
          c.ran(/\b(psql|pg_isready)\b[^|]*-h\s+(db-03|10\.0\.1\.93)/),
      },
      {
        title: "ほかのサーバーからの接続を待ち受ける",
        detail: "db-03 の PostgreSQL が、localhost だけでなく外向きのアドレスでも待ち受けるようにする",
        hints: [
          "`ssh db-03` → `ss -tlnp | grep 5432`。127.0.0.1 だけで待ち受けています。設定は /etc/postgresql/16/main/postgresql.conf の listen_addresses です。",
          "`#listen_addresses = 'localhost'` を `listen_addresses = '*'` にして `sudo systemctl restart postgresql`（この設定は再起動しないと効きません）。",
        ],
        check: (w) =>
          DB(w).svcState("postgresql") === "active" &&
          IG.pg.sockets(DB(w)).some((s) => s.addr === "0.0.0.0" || s.addr === "10.0.1.93"),
      },
      {
        title: "app-05 からのログインを許す",
        detail: "pg_hba.conf に、app-05 から shop ユーザーが shop データベースへパスワードで入る行を足す",
        hints: [
          'つなぐと `no pg_hba.conf entry for host "10.0.1.95"` と出ます。/etc/postgresql/16/main/pg_hba.conf は「種類 データベース ユーザー 接続元 認証方式」の順で、上から最初に合った行が使われます。',
          "`echo 'host shop shop 10.0.1.95/32 scram-sha-256' | sudo tee -a /etc/postgresql/16/main/pg_hba.conf` → `sudo systemctl reload postgresql`。trust（パスワードなし）にはしないでください。",
        ],
        check: (w) => {
          const r = IG.pg.hbaMatch(DB(w), { addr: "10.0.1.95", user: "shop", db: "shop" });
          return !!r && ["scram-sha-256", "md5", "password"].includes(r.method);
        },
      },
      {
        title: "アプリに必要な権限だけを与える",
        detail: "shop ユーザーに、orders の読み取りと追加、customers の読み取りを許す（管理者にはしない）",
        hints: [
          "ログインできるようになると `permission denied for table orders`。表を作ったのは postgres なので、shop には何も許可されていません。`\\dp` で表ごとの権限が見られます。",
          "`sudo -u postgres psql -d shop -c 'GRANT SELECT, INSERT ON orders TO shop; GRANT SELECT ON customers TO shop;'`",
        ],
        check: (w) => {
          const o = perms(w, "orders"),
            cu = perms(w, "customers");
          return o.has("SELECT") && o.has("INSERT") && cu.has("SELECT") && !IG.pg.state(DB(w)).roles.shop.super;
        },
      },
      {
        title: "shop-api を動かす",
        detail: "app-05 で shop-api を起動し、active になったことを確かめる",
        hints: [
          "`ssh app-05` → `sudo systemctl restart shop-api` → `systemctl status shop-api`。",
          "まだ失敗するなら `sudo journalctl -u shop-api -n 3` に、残っている原因が出ます。",
        ],
        check: (w) => APP(w).svcState("shop-api") === "active",
      },
    ],
    solution: [
      "cat ~/tickets/INC-2215.txt",
      "ssh app-05",
      "sudo journalctl -u shop-api -n 5",
      "sudo cat /etc/shop-api.env",
      `PGPASSWORD=${PW} psql -h db-03 -U shop -d shop -c 'select count(*) from orders'`,
      "exit",
      "ssh db-03",
      "ss -tlnp | grep 5432",
      "sudo sed -i \"s/^#listen_addresses = 'localhost'/listen_addresses = '*'/\" /etc/postgresql/16/main/postgresql.conf",
      "sudo systemctl restart postgresql",
      "echo 'host shop shop 10.0.1.95/32 scram-sha-256' | sudo tee -a /etc/postgresql/16/main/pg_hba.conf",
      "sudo systemctl reload postgresql",
      "sudo -u postgres psql -d shop -c 'GRANT SELECT, INSERT ON orders TO shop; GRANT SELECT ON customers TO shop;'",
      "exit",
      "ssh app-05",
      `PGPASSWORD=${PW} psql -h db-03 -U shop -d shop -c 'select count(*) from orders'`,
      "sudo systemctl restart shop-api",
      "systemctl status shop-api",
    ],
    debrief: {
      points: [
        "「つながらない」は層ごとに原因が違う。Connection refused は待ち受け（listen_addresses）、no pg_hba.conf entry は接続元の許可、permission denied は表の権限。エラーの文言で層が分かる。",
        "listen_addresses と port は再起動、pg_hba.conf は reload で読み直される。直したのに変わらないときは、読み直させたかを確かめる。",
        "pg_hba.conf は上から最初に合った行が使われる。接続元は /32 で 1 台に絞り、trust（パスワードなし）は使わない。",
        "アプリのユーザーには必要な権限だけを GRANT する。SUPERUSER にすると何でもできてしまう。",
      ],
      commands: [
        ["pg_isready -h <host>", "サーバーが接続を受け付けるか"],
        ["psql -h <host> -U <user> -d <db> -c '<SQL>'", "TCP でつないで SQL を 1 つ実行"],
        ["sudo -u postgres psql", "サーバー上で管理者として入る"],
        ["SHOW listen_addresses;", "待ち受けアドレス"],
        ["GRANT SELECT, INSERT ON <table> TO <user>;", "表の権限を与える"],
        ["\\dt  \\d <table>  \\du  \\dp", "表・列・ユーザー・権限の一覧（psql）"],
      ],
    },
  });
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
