/* Packages in containers: apt-get in images of Debian and Ubuntu, apk in those of Alpine. An image comes without the
 * lists of packages, so that apt-get finds nothing before `apt-get update`, and nothing that is installed starts. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const L = IG.linux;
  const say = (stdout, stderr = "", code = 0) => ({ stdout, stderr, code });
  const table = (text) => Object.fromEntries(text.match(/\S+ \S+/g).map((row) => row.split(" ")));
  const words = (text) => text.split(" ");
  const size = (name) => 24 + (U.hash("size " + name) % 900); // kB
  const total = (names) => names.reduce((sum, n) => sum + size(n), 0);
  const thousands = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, ",");
  const amount = (k) => (k >= 9999 ? `${(k / 1000).toFixed(1)} MB` : `${thousands(k)} kB`);

  /* ================================================================ apt-get */
  const LISTS = "/var/lib/apt/lists";
  // of Debian 12; those of Ubuntu are the ones of the lab's hosts
  const DEBIAN = table(
    `curl 7.88.1-10+deb12u8 wget 1.21.3-1+deb12u1 procps 2:4.0.2-3 iputils-ping 3:20221126-1+deb12u1
    bind9-dnsutils 1:9.18.28-1~deb12u2 netcat-openbsd 1.219-1 iproute2 6.1.0-3 net-tools 2.10-0.1
    vim 2:9.0.1378-2 nano 7.2-1+deb12u1 less 590-2.1~deb12u2 git 1:2.39.5-0+deb12u1 jq 1.6-2.1 tree 2.1.0-1
    lsof 4.95.0-1 gcc 4:12.2.0-3 g++ 4:12.2.0-3 make 4.3-4.1 build-essential 12.9 python3 3.11.2-1+b1
    python3-dev 3.11.2-1+b1 python3-pip 23.0.1+dfsg-1 python3-venv 3.11.2-1+b1 postgresql-client 15+248
    redis-tools 5:7.0.15-1~deb12u1 openssl 3.0.14-1~deb12u2 ca-certificates 20230311 gnupg 2.2.40-1.1
    libpq-dev 15.8-0+deb12u1 libffi-dev 3.4.4-1 libssl-dev 3.0.14-1~deb12u2 zlib1g-dev 1:1.2.13.dfsg-1
    default-libmysqlclient-dev 1.1.0 pkg-config 1.8.1-1 tini 0.19.0-1 dumb-init 1.2.5-2 gosu 1.14-1+b10
    cron 3.0pl1-162 locales 2.36-9+deb12u9 tzdata 2024b-0+deb12u1 sudo 1.9.13p3-1+deb12u1 zip 3.0-13
    unzip 6.0-28 xz-utils 5.4.1-0.2 openssh-client 1:9.2p1-2+deb12u3 nodejs 18.19.0+dfsg-6~deb12u2
    npm 9.2.0~ds1-1 default-jre-headless 2:1.17-74 ffmpeg 7:5.1.6-0+deb12u1 imagemagick 8:6.9.11.60+dfsg-1.6
    apt-utils 2.6.1 software-properties-common 0.99.30-4.1~deb12u1 apt-transport-https 2.6.1 rsync 3.2.7-1
    default-mysql-client 1.1.0 mariadb-client 1:10.11.6-0+deb12u1 sqlite3 3.40.1-2 supervisor 4.2.5-1`,
  );
  // other names of a package of the lab
  const ALSO = {
    "dnsutils": "bind9-dnsutils",
    "netcat": "netcat-openbsd",
    "netcat-traditional": "netcat-openbsd",
  };
  const DEBIAN_NEEDS = {
    "curl": "libbrotli1 libcurl4 libldap-2.5-0 libnghttp2-14 libpsl5 librtmp1 libssh2-1",
    "wget": "libpsl5",
    "procps": "libncursesw6 libproc2-0",
    "iputils-ping": "libcap2-bin",
    "bind9-dnsutils": "bind9-host bind9-libs libjson-c5 libuv1 libxml2",
    "vim": "libgpm2 libsodium23 vim-common vim-runtime",
    "git": "git-man libcurl3-gnutls liberror-perl perl",
    "jq": "libjq1 libonig5",
    "gcc": "binutils cpp gcc-12 libc6-dev libgcc-12-dev",
    "libpq-dev": "libpq5",
    "postgresql-client": "libpq5 postgresql-client-15 postgresql-client-common",
    "redis-tools": "libjemalloc2 liblzf1",
    "nginx": "iproute2 nginx-common",
  };
  const HEAD = "Reading package lists... Done\nBuilding dependency tree... Done\nReading state information... Done\n";
  function distribution(h) {
    const text = h.vfs.read("/etc/os-release") || "";
    const name = (/^VERSION_CODENAME=(\w+)/m.exec(text) || [])[1] || "bookworm";
    return /^ID=ubuntu/m.test(text)
      ? {
          name,
          url: "http://archive.ubuntu.com/ubuntu",
          security: "http://security.ubuntu.com/ubuntu",
          suite: `${name}-updates/main`,
          version: (n) => L.versionOf(n, "ubuntu"),
          libc: "2.39-0ubuntu8.3",
        }
      : {
          name,
          url: "http://deb.debian.org/debian",
          security: "http://deb.debian.org/debian-security",
          suite: `${name}/main`,
          version: (n) => DEBIAN[n] || `${1 + (U.hash(n) % 4)}.${U.hash(n) % 20}-${1 + (U.hash(n) % 3)}`,
          libc: "2.36-9+deb12u9",
        };
  }
  const listed = (h) => h.vfs.children(LISTS).some((f) => /_Packages/.test(f.name));
  function update(h) {
    const { name, url, security } = distribution(h);
    const rows = [
      [`${url} ${name} InRelease`, "151 kB"],
      [`${url} ${name}-updates InRelease`, "55.4 kB"],
      [`${security} ${name}-security InRelease`, "48.0 kB"],
      [`${url} ${name}/main amd64 Packages`, "8,792 kB"],
      [`${url} ${name}-updates/main amd64 Packages`, "13.5 kB"],
      [`${security} ${name}-security/main amd64 Packages`, "242 kB"],
    ];
    const file = (at, suite) =>
      `${LISTS}/${at.replace(/^http:\/\//, "").replace(/\//g, "_")}_dists_${suite}_main_binary-amd64_Packages.lz4`;
    h.vfs.write(file(url, name), "", { mkdirs: true, size: 17.8e6 });
    h.vfs.write(file(url, `${name}-updates`), "", { size: 24e3 });
    h.vfs.write(file(security, `${name}-security`), "", { size: 480e3 });
    return say(
      rows.map(([what, n], i) => `Get:${i + 1} ${what} [${n}]\n`).join("") +
        "Fetched 9,302 kB in 2s (5,124 kB/s)\nReading package lists... Done\n",
    );
  }
  function install(ctx, asked, yes) {
    const h = ctx.inside;
    const { url, suite, version, libc } = distribution(h);
    const names = asked.map((n) => n.replace(/[=/].*$/, ""));
    const own = (n) => (ALSO[n] in L.PKG ? ALSO[n] : n); // the lab's name of it
    const has = (n) => h.pkgs.has(own(n));
    const known = (n) => own(n) in L.PKG || n in L.SERVICE_OF_PKG || n in DEBIAN;
    const lists = listed(h);
    const lost = names.filter((n) => !has(n) && !(lists && known(n)));
    if (lost.length)
      return say(
        HEAD,
        lost.map((n) => `E: Unable to locate package ${n}\n`).join("") +
          (lists
            ? ""
            : IG.t("ℹ イメージにはパッケージの一覧が入っていません。先に apt-get update を実行します。") + "\n"),
        100,
      );
    const fresh = names.filter((n) => !has(n));
    const already = names
      .filter(has)
      .map((n) => `${n} is already the newest version (${version(n)}).\n`)
      .join("");
    if (!fresh.length) return say(`${HEAD}${already}0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.\n`);
    const more = [...new Set(fresh.flatMap((n) => words(DEBIAN_NEEDS[own(n)] || "")))]
      .filter((n) => n && !h.pkgs.has(n) && !fresh.includes(n))
      .sort();
    const all = more.concat(fresh);
    const plan =
      `${HEAD}${already}` +
      (more.length ? `The following additional packages will be installed:\n  ${more.join(" ")}\n` : "") +
      `The following NEW packages will be installed:\n  ${all.slice().sort().join(" ")}\n` +
      `0 upgraded, ${all.length} newly installed, 0 to remove and 0 not upgraded.\n` +
      `Need to get ${amount(total(all))} of archives.\n` +
      `After this operation, ${amount(total(all) * 3.1)} of additional disk space will be used.\n`;
    if (more.length && !yes && !/^y/i.test(ctx.stdin.trim()))
      return say(
        `${plan}Do you want to continue? [Y/n] Abort.\n`,
        ctx.hasStdin
          ? ""
          : IG.t("ℹ 確認プロンプトに応答できないため中断しました。apt install -y で自動承認できます。") + "\n",
        1,
      );
    for (const n of more) h.pkgs.add(n);
    for (const n of fresh) {
      h.pkgs.add(own(n));
      if (n === "nginx") h.installNginxFiles();
      if (n === "apache2") h.installApacheFiles();
      if (n in L.SERVICE_OF_PKG) h.addServiceUser(L.SERVICE_OF_PKG[n]);
    }
    h.syncBins();
    // a layer of an image grows by what is installed in it
    const book = "/var/lib/dpkg/status";
    const before = h.vfs.node(book);
    h.vfs.write(book, "", { mkdirs: true, size: ((before && before.size) || 0) + total(all) * 3100 });
    const each = (line) => all.map((n, i) => line(n, version(n), i) + "\n").join("");
    return say(
      plan +
        each((n, v, i) => `Get:${i + 1} ${url} ${suite} amd64 ${n} amd64 ${v} [${size(n)} kB]`) +
        `Fetched ${amount(total(all))} in 1s (${thousands(total(all) * 1.4)} kB/s)\n` +
        each(
          (n, v) =>
            `Selecting previously unselected package ${n}.\nPreparing to unpack .../${n}_${v.replace(/:/, "%3a")}_amd64.deb ...\nUnpacking ${n} (${v}) ...`,
        ) +
        each((n, v) => `Setting up ${n} (${v}) ...`) +
        `Processing triggers for libc-bin (${libc}) ...\n`,
      h.pkgs.has("apt-utils") ? "" : "debconf: delaying package configuration, since apt-utils is not installed\n",
    );
  }
  /** What apt-get does in a container where it differs from a host, else null. */
  IG.aptInside = (ctx, verb, names, yes) => {
    if (ctx.user !== "root") return null;
    if (verb === "update") return update(ctx.inside);
    if (verb === "install" && names.length) return install(ctx, names, yes);
    if (/upgrade$/.test(verb))
      return say(
        `${HEAD}Calculating upgrade... Done\n0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.\n`,
      );
    if (/^(auto)?clean$/.test(verb)) return say("");
    return null;
  };

  /* ================================================================ service */
  // the scripts in /etc/init.d: [what they say that they start, the program, its command line, its port]
  const SCRIPTS = {
    "nginx": ["nginx", "nginx", ["nginx"]],
    "apache2": ["Apache httpd web server", "apache2", ["apache2ctl", "start"]],
    "redis-server": ["redis-server", "redis-server", ["redis-server", "--daemonize", "yes"]],
    "ssh": ["OpenBSD Secure Shell server", "sshd", "sshd: /usr/sbin/sshd [listener] 0 of 10-100 startups"],
    "cron": ["periodic command scheduler", "cron", "/usr/sbin/cron"],
  };
  const PACKAGE = { ssh: "openssh-server" };
  /** service nginx start in a container: there is no systemd, but the scripts work. */
  IG.initScript = (argv, ctx) => {
    const h = ctx.inside;
    const sh = ctx.shell;
    const [name, action] = argv;
    const scripts = Object.keys(SCRIPTS).filter((n) => h.pkgs.has(PACKAGE[n] || n));
    const own = (n) => h.daemons.find((d) => !d.done && d.cmd === n);
    const runs = (n) => !!(IG.servers.up(h, n) || own(n));
    if (name === "--status-all") return say(scripts.map((n) => ` [ ${runs(n) ? "+" : "-"} ]  ${n}\n`).join(""), "", 0);
    if (!name || !action)
      return say(
        "",
        "Usage: service < option > | --status-all | [ service_name [ command | --full-restart ] ]\n",
        name ? 0 : 1,
      );
    if (!scripts.includes(name)) return say("", `${name}: unrecognized service\n`, 1);
    const [title, program, line] = SCRIPTS[name];
    const ubuntu = IG.servers.isUbuntu(h) && !/redis/.test(name);
    const tty = !!(ctx.io.fd[1] && ctx.io.fd[1].term);
    const does = (verb, ok, more = "") =>
      ubuntu
        ? tty
          ? `${` * ${verb} ${title} ${program}`.padEnd(72)}[${ok ? " OK " : "fail"}]\n${more}`
          : ` * ${verb} ${title} ${program}\n${more}   ...${ok ? "done" : "fail!"}.\n`
        : `${verb} ${title}: ${program}${more ? "\n" + more : ""}${ok ? "." : " failed!"}\n`;
    const start = () => {
      if (runs(name)) return "";
      if (typeof line === "string") {
        const job = IG.daemonOf(sh, name);
        job.server = { procs: [["root", line]] };
        if (name === "ssh")
          h.listen.push({ port: 22, addr: "0.0.0.0", proto: "tcp", svc: "ssh", proc: "sshd", pid: job.pid, job });
        return "";
      }
      const r = sh.runArgv(line);
      return r.stderr || (r.code ? " " : "");
    };
    const stop = () => {
      if (IG.servers.up(h, name)) IG.servers.stop(h, name);
      else if (own(name)) own(name).signal("TERM");
    };
    const root = ctx.user === "root";
    if (action === "status") {
      const text = runs(name) ? `${program} is running` : `${program} is not running`;
      return say(ubuntu ? ` * ${text}\n` : `${text}${runs(name) ? "." : " ... failed!"}\n`, "", runs(name) ? 0 : 3);
    }
    if (!root && /^(start|stop|restart|reload|force-reload)$/.test(action))
      return say(does(action === "stop" ? "Stopping" : "Starting", false), "", 1);
    const warning = (text) => /^AH00558/.test(text);
    if (action === "start") {
      const text = start();
      return say(
        does("Starting", !text || warning(text), warning(text) ? text : ""),
        "",
        !text || warning(text) ? 0 : 1,
      );
    }
    if (action === "stop") {
      stop();
      return say(does("Stopping", true));
    }
    if (action === "restart") {
      const alone = IG.servers.up(h, name) && IG.servers.up(h, name).pid === 1;
      stop();
      if (alone) return say(does("Restarting", true));
      const text = start();
      return say(
        does("Restarting", !text || warning(text), warning(text) ? text : ""),
        "",
        !text || warning(text) ? 0 : 1,
      );
    }
    if (/^(force-)?reload$/.test(action)) {
      if (name === "nginx" && runs(name)) IG.servers.nginxReload(h);
      return say(does(`Reloading`, true).replace(title, `${title} configuration`));
    }
    return say(
      ubuntu
        ? ` * Usage: ${name} {start|stop|restart|reload|force-reload|status|configtest|rotate|upgrade}\n`
        : `Usage: ${name} {start|stop|restart|reload|force-reload|status|configtest|rotate|upgrade}\n`,
      "",
      3,
    );
  };

  /* ================================================================ apk */
  // of Alpine 3.20
  const ALPINE = table(
    `curl 8.12.1-r0 wget 1.24.5-r0 bash 5.2.26-r0 bind-tools 9.18.35-r0 git 2.45.3-r0 jq 1.7.1-r0 vim 9.1.0414-r0
    nano 8.0-r0 less 643-r2 tree 2.1.1-r0 procps 4.0.4-r0 procps-ng 4.0.4-r0 lsof 4.99.3-r0 htop 3.3.0-r0
    strace 6.9-r0 tcpdump 4.99.4-r1 nmap 7.95-r0 socat 1.8.0.0-r0 iproute2 6.9.0-r0 iputils 20240117-r0
    iperf3 3.17.1-r0 net-tools 2.10-r3 netcat-openbsd 1.226-r0 busybox-extras 1.36.1-r29 openssl 3.3.3-r0
    openssl-dev 3.3.3-r0 ca-certificates 20241121-r1 tzdata 2025a-r0 openssh 9.7_p1-r5 openssh-client 9.7_p1-r5
    python3 3.12.9-r0 python3-dev 3.12.9-r0 py3-pip 24.0-r2 nodejs 20.15.1-r0 npm 10.8.0-r0 go 1.22.10-r0
    gcc 13.2.1_git20240309-r0 g++ 13.2.1_git20240309-r0 musl-dev 1.2.5-r0 make 4.4.1-r2 build-base 0.5-r3
    linux-headers 6.6-r0 libffi-dev 3.4.6-r0 postgresql-dev 16.8-r0 libpq-dev 16.8-r0 postgresql-client 16.8-r0
    postgresql16-client 16.8-r0 redis 7.2.7-r0 mysql-client 10.11.11-r0 mariadb-client 10.11.11-r0
    nginx 1.26.3-r0 sqlite 3.45.3-r1 su-exec 0.2-r3 tini 0.19.0-r3 dumb-init 1.2.5-r3 shadow 4.15.1-r0
    sudo 1.9.15_p5-r0 coreutils 9.5-r2 findutils 4.9.0-r5 grep 3.11-r0 sed 4.9-r2 gawk 5.3.0-r1 util-linux 2.40.1-r1
    zip 3.0-r12 unzip 6.0-r14 tar 1.35-r2 rsync 3.4.0-r0 ffmpeg 6.1.1-r8 supervisor 4.2.5-r5 curl-dev 8.12.1-r0
    libc6-compat 1.1.0-r4 gcompat 1.1.0-r4 openjdk17-jre-headless 17.0.14_p7-r0 envsubst 0.22.5-r0
    gettext 0.22.5-r0 file 5.45-r1 yq 4.44.1-r2 kubectl 1.30.0-r3 docker-cli 26.1.5-r0
    brotli-libs 1.1.0-r2 c-ares 1.33.1-r0 libunistring 1.2-r0 libidn2 2.3.7-r0 nghttp2-libs 1.62.1-r0 libpsl 0.21.5-r1
    zstd-libs 1.5.6-r0 libcurl 8.12.1-r0 libexpat 2.7.0-r0 pcre2 10.43-r0 ncurses-terminfo-base 6.4_p20240420-r2
    libncursesw 6.4_p20240420-r2 libpanelw 6.4_p20240420-r2 readline 8.2.10-r0 libbz2 1.0.8-r6 libffi 3.4.6-r0
    gdbm 1.23-r1 xz-libs 5.6.2-r1 libgcc 13.2.1_git20240309-r1 libstdc++ 13.2.1_git20240309-r1 mpdecimal 4.0.0-r0
    sqlite-libs 3.45.3-r2 ada-libs 2.7.8-r0 icu-libs 74.2-r0 oniguruma 6.9.9-r0 libpq 16.8-r0 postgresql-common 1.2-r1
    vim-common 9.1.0707-r0 xxd 9.1.0707-r0 jansson 2.14-r4 binutils 2.42-r0 libgomp 13.2.1_git20240309-r1
    libatomic 13.2.1_git20240309-r1 gmp 6.3.0-r1 isl26 0.26-r1 mpfr4 4.2.1-r0 mpc1 1.3.1-r1 libuv 1.48.0-r0`,
  );
  // the lab's name of the package with the same commands
  const SAME = {
    "bind-tools": "bind9-dnsutils",
    "iputils": "iputils-ping",
    "procps-ng": "procps",
    "postgresql16-client": "postgresql-client",
    "redis": "redis-tools",
    "py3-pip": "python3-pip",
    "build-base": "build-essential",
    "mariadb-client": "mysql-client",
    "shadow": "passwd",
  };
  const ALPINE_NEEDS = {
    "curl": "ca-certificates brotli-libs c-ares libunistring libidn2 nghttp2-libs libpsl zstd-libs libcurl",
    "bash": "ncurses-terminfo-base libncursesw readline",
    "bind-tools": "fstrm json-c libuv libxml2 userspace-rcu bind-libs",
    "git":
      "ca-certificates brotli-libs c-ares libunistring libidn2 nghttp2-libs libpsl zstd-libs libcurl libexpat pcre2",
    "jq": "oniguruma",
    "postgresql-client": "libpq postgresql-common postgresql16-client",
    "python3":
      "libbz2 libexpat libffi gdbm xz-libs libgcc libstdc++ mpdecimal ncurses-terminfo-base libncursesw libpanelw readline sqlite-libs",
    "nodejs": "ca-certificates libgcc libstdc++ ada-libs icu-libs",
    "vim": "xxd vim-common ncurses-terminfo-base libncursesw",
    "gcc": "libgcc jansson libstdc++ zstd-libs binutils libgomp libatomic gmp isl26 mpfr4 mpc1",
  };
  const BASE = words(
    "alpine-baselayout alpine-baselayout-data alpine-keys apk-tools busybox busybox-binsh ca-certificates-bundle libcrypto3 libssl3 musl musl-utils scanelf ssl_client zlib",
  );
  const release = (n) => ALPINE[n] || `${1 + (U.hash(n) % 5)}.${U.hash(n) % 30}.${U.hash(n) % 7}-r${U.hash(n) % 4}`;
  const USAGE = `apk-tools 2.14.4, compiled for x86_64.

usage: apk [<OPTIONS>...] COMMAND [<ARGUMENTS>...]

Package installation and removal:
  add        Add packages to WORLD and commit changes
  del        Remove packages from WORLD and commit changes

System maintenance:
  fix        Fix, reinstall or upgrade packages without modifying WORLD
  update     Update repository indexes
  upgrade    Install upgrades available from repositories
  cache      Manage the local package cache

Querying package information:
  info       Give detailed information about packages or repositories
  list       List packages matching a pattern or other criteria
  dot        Render dependencies as graphviz graphs
  policy     Show repository policy for packages
  search     Search for packages by name or description

This apk has coffee making abilities.
`;
  IG.commands.apk = (argv, ctx) => {
    const h = ctx.host;
    const book = "/lib/apk/db/installed"; // one name in a line, more than the base
    const added = () => (h.vfs.read(book) || "").split("\n").filter(Boolean);
    const keep = (names) =>
      h.vfs.write(book, names.map((n) => n + "\n").join(""), {
        mkdirs: true,
        size: names.reduce((sum, n) => sum + size(n) * 2600, 0),
      });
    const summary = () => {
      const more = added();
      return `OK: ${8 + Math.round(total(more) / 390)} MiB in ${BASE.length + more.length} packages\n`;
    };
    const own = (n) => SAME[n] || n;
    const known = (n) => n in ALPINE || (own(n) in L.PKG && !(n in DEBIAN) && !/^(python3-|lib)/.test(n));
    const names = [];
    let group = "";
    for (let i = 0; i < argv.length; i++)
      if (argv[i] === "--virtual" || argv[i] === "-t") group = argv[++i] || "";
      else if (/^--virtual=/.test(argv[i])) group = argv[i].slice(10);
      else if (/^(-X|--repository)$/.test(argv[i])) i++;
      else if (argv[i][0] !== "-") names.push(argv[i].replace(/(?<=.)[@=<>~].*$/, ""));
    if (argv.some((a) => a === "--version" || a === "-V")) return say("apk-tools 2.14.4, compiled for x86_64.\n");
    const quiet = argv.some((a) => a === "-q" || a === "--quiet");
    const told = (text) => (quiet ? "" : text);
    const verb = names.shift();
    if (!verb) return say(USAGE, "", argv.some((a) => /^(-h|--help)$/.test(a)) ? 0 : 1);
    if (ctx.user !== "root" && /^(add|del|fix|update|upgrade)$/.test(verb))
      return say(
        "",
        "ERROR: Unable to lock database: Permission denied\nERROR: Failed to open apk database: Permission denied\n",
        99,
      );
    const mirrors = (h.vfs.read("/etc/apk/repositories") || "").split("\n").filter((l) => /^http/.test(l));
    const fetched = mirrors.map((m) => `fetch ${m}/x86_64/APKINDEX.tar.gz\n`).join("");
    const trigger = "Executing busybox-1.36.1-r29.trigger\n";
    switch (verb) {
      case "update":
        return say(
          told(
            fetched +
              mirrors.map((m) => `v3.20.6-${90 + (U.hash(m) % 9)}-g${U.hex("index " + m, 11)} [${m}]\n`).join("") +
              "OK: 24169 distinct packages available\n",
          ),
        );
      case "fix":
      case "upgrade":
        return say(told((verb === "fix" ? "" : fetched) + summary()));
      case "add": {
        const lost = names.filter((n) => !known(n) && !BASE.includes(n));
        if (lost.length)
          return say(
            told(fetched),
            "ERROR: unable to select packages:\n" +
              lost.map((n) => `  ${n} (no such package):\n    required by: world[${n}]\n`).join(""),
            lost.length,
          );
        const before = added();
        const fresh = [...new Set(names.flatMap((n) => words(ALPINE_NEEDS[n] || n).concat(n)))].filter(
          (n) => !before.includes(n) && !BASE.includes(n),
        );
        if (group) fresh.push(group);
        keep(before.concat(fresh));
        if (group) h.vfs.write(`/lib/apk/db/${group}`, fresh.join("\n"));
        for (const n of names) h.pkgs.add(own(n));
        h.syncBins();
        return say(
          told(
            fetched +
              fresh
                .map(
                  (n, i) =>
                    `(${i + 1}/${fresh.length}) Installing ${n} (${n === group ? IG.strftime("%Y%m%d.%H%M%S", ctx.world.now()) : release(n)})\n`,
                )
                .join("") +
              (fresh.includes("bash") ? "Executing bash-5.2.26-r0.post-install\n" : "") +
              (fresh.length ? trigger : "") +
              (fresh.includes("ca-certificates") ? "Executing ca-certificates-20241121-r1.trigger\n" : "") +
              summary(),
          ),
        );
      }
      case "del": {
        const before = added();
        const asked = names.flatMap((n) => (h.vfs.read(`/lib/apk/db/${n}`) || n).split("\n"));
        const lost = asked.filter((n) => !before.includes(n));
        const left = before.filter((n) => !asked.includes(n));
        const needed = new Set(left.flatMap((n) => words(ALPINE_NEEDS[n] || "")));
        const libraries = asked.flatMap((n) => words(ALPINE_NEEDS[n] || "")).filter((n) => !needed.has(n));
        const gone = before.filter((n) => asked.includes(n) || libraries.includes(n)).reverse();
        keep(before.filter((n) => !gone.includes(n)));
        for (const n of gone) {
          h.pkgs.delete(own(n));
          for (const c of L.commandsIn(own(n), h.os))
            if (!h.hasCommand(c) && h.vfs.lexists(L.binPath(c))) h.vfs.remove(L.binPath(c));
        }
        return say(
          told(
            gone.map((n, i) => `(${i + 1}/${gone.length}) Purging ${n} (${release(n)})\n`).join("") +
              (gone.length ? trigger : "") +
              summary(),
          ),
          lost.length === asked.length && lost.length ? `ERROR: No such package: ${lost.join(" ")}\n` : "",
          lost.length === asked.length && lost.length ? 1 : 0,
        );
      }
      case "info":
      case "list": {
        const all = BASE.concat(added());
        const shown = names.length ? all.filter((n) => names.includes(n)) : all;
        return say(shown.map((n) => n + "\n").join(""), "", names.length && !shown.length ? 1 : 0);
      }
      case "search":
      case "policy": {
        const text = names[0] || "";
        const hits = Object.keys(ALPINE).filter((n) => (verb === "policy" ? n === text : n.includes(text)));
        return say(
          hits
            .sort()
            .map((n) =>
              verb === "policy" ? `${n} policy:\n  ${release(n)}:\n    ${mirrors[0]}\n` : `${n}-${release(n)}\n`,
            )
            .join(""),
        );
      }
      default:
        return say("", `ERROR: '${verb}' is not an apk command. See 'apk --help'.\n`, 1);
    }
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
