/* What is inside an image and a running container: files, commands, accounts, processes.
 * A container (a pod's container too) is a small host of its own: IG.Inside is an IG.Host without systemd and
 * without the packages of a server, so every command of the terminal works in it the way it works on a server.
 * The image decides which commands, files and accounts are there; folders mounted into it stay where they are. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const VFS = IG.VFS;
  const words = (s) => s.trim().split(/\s+/);

  /* ---------------------------------------------------------------- files with other folders mounted into them */
  const REAL = Symbol("the node behind a view");
  /* Files belong to numbers: what `operator` (1000) has on the host belongs to `node` in a container whose 1000 is
   * node, and to a bare 1000 where nobody has that number. key: users (uid) or groups (gid). */
  const translate = (from, to, key) => {
    const num = key === "users" ? "uid" : "gid";
    return (name) => {
      if (name === "root" || name === undefined) return name;
      const known = from[key][name];
      const n = known ? known[num] : /^\d+$/.test(name) ? Number(name) : null;
      if (n === null) return name;
      return Object.keys(to[key]).find((k) => to[key][k][num] === n) || String(n);
    };
  };
  const names = (from, to) => ({ owner: translate(from, to, "users"), group: translate(from, to, "groups") });
  /* The nodes of a container's file system. A path under a mount is looked up in the file system it comes from (a
   * folder of the host, a volume), so both sides see every change. */
  class Nodes extends /** @type {any} */ (Map) {
    constructor() {
      super();
      this.mounts = []; // {at, nodes, src, ro, here, back}: the longest path first; here and back translate the owners
    }
    mount(at, nodes, src, o = {}) {
      const m = Object.assign({ at, nodes, src, views: new WeakMap() }, o);
      this.mounts = this.mounts.filter((x) => x.at !== at).concat(m);
      this.mounts.sort((a, b) => b.at.length - a.at.length);
    }
    /** The mount that a path is on. */
    on(p) {
      for (const m of this.mounts) if (p === m.at || p.startsWith(m.at + "/")) return m;
      return null;
    }
    there(m, p) {
      const rest = p.slice(m.at.length);
      return m.src === "/" ? rest || "/" : m.src + rest;
    }
    // a node of the other side with the owners as this side calls them
    view(m, node) {
      if (!node || !m.here) return node;
      let v = m.views.get(node);
      if (!v) {
        const own = (k) => k === "owner" || k === "group";
        v = new Proxy(node, {
          get: (t, k) => (k === REAL ? t : own(k) ? m.here[k](t[k]) : t[k]),
          set: (t, k, x) => {
            t[k] = own(k) ? m.back[k](x) : x;
            return true;
          },
        });
        m.views.set(node, v);
      }
      return v;
    }
    get(p) {
      const m = this.on(p);
      return m ? this.view(m, m.nodes.get(this.there(m, p))) : super.get(p);
    }
    has(p) {
      const m = this.on(p);
      return m ? m.nodes.has(this.there(m, p)) : super.has(p);
    }
    set(p, node) {
      const m = this.mounts && this.on(p);
      const real = node[REAL];
      if (m) {
        if (!real && m.back) for (const k of ["owner", "group"]) node[k] = m.back[k](node[k]);
        m.nodes.set(this.there(m, p), real || node);
      } else super.set(p, real ? Object.assign({}, real, { owner: node.owner, group: node.group }) : node);
      return this;
    }
    delete(p) {
      const m = this.on(p);
      if (m) return p !== m.at && m.nodes.delete(this.there(m, p)); // the folder itself stays: it is mounted
      return super.delete(p);
    }
    *entries() {
      for (const e of super.entries()) if (!this.on(e[0])) yield e; // what a mount covers cannot be seen
      for (const m of this.mounts) {
        const under = m.src === "/" ? "/" : m.src + "/";
        for (const [k, node] of m.nodes.entries()) {
          if (k !== m.src && !k.startsWith(under)) continue;
          const p = m.at + (m.src === "/" ? (k === "/" ? "" : k) : k.slice(m.src.length));
          if (this.on(p) === m) yield [p, this.view(m, node)];
        }
      }
    }
    *keys() {
      for (const [k] of this.entries()) yield k;
    }
    [Symbol.iterator]() {
      return this.entries();
    }
    get size() {
      return [...this.keys()].length;
    }
    /** The container's own layer, without the mounts. */
    own() {
      return super.entries();
    }
  }

  /* ---------------------------------------------------------------- systems */
  // busybox: one program with many names (Alpine's shell and its tools)
  const APPLETS = words(`
    [ addgroup adduser arch ash awk base64 basename bc cat chgrp chmod chown chroot clear cmp comm cp crontab cut date dd
    delgroup deluser df diff dirname dmesg dos2unix du echo ed egrep env expand expr factor fallocate false fgrep find
    flock fold free fuser getopt grep groups gunzip gzip head hexdump hostid hostname id ifconfig install iostat ip kill
    killall less link ln logger ls lsof md5sum mkdir mkfifo mknod mktemp more mount mpstat mv nc netstat nice nl nohup
    nproc nslookup od passwd paste pgrep pidof ping pkill printenv printf ps pwd readlink realpath rev rm rmdir route
    sed seq sh sha1sum sha256sum sha512sum shuf sleep sort split stat strings stty su sum sync sysctl tac tail tar tee
    test time timeout top touch tr traceroute tree true truncate tty umount uname unexpand uniq unlink unzip uptime vi
    watch wc wget which who whoami xargs xxd yes zcat`);
  // the package on Alpine where it has another name than on Debian
  const ALPINE_PKG = {
    dig: "bind-tools",
    host: "bind-tools",
    ss: "iproute2",
    nc: "netcat-openbsd",
    python3: "python3",
  };
  const DEBIAN = words(
    "adduser bash coreutils debianutils diffutils dpkg apt findutils grep gzip hostname init-system-helpers libc-bin login mawk passwd perl-base sed tar util-linux",
  );
  const BUILDPACK = words("curl wget git procps openssh-client gcc make file unzip"); // of python:3.12, node:20 …
  const TOOLS = words(
    "curl wget procps iputils-ping bind9-dnsutils netcat-openbsd iproute2 net-tools less vim nano lsof openssl jq",
  );
  const rows = (o) =>
    Object.entries(o)
      .map(([k, v]) => `${k}=${/[ (]|:\/\//.test(v) ? `"${v}"` : v}\n`)
      .join("");
  const BOOKWORM = rows({
    PRETTY_NAME: "Debian GNU/Linux 12 (bookworm)",
    NAME: "Debian GNU/Linux",
    VERSION_ID: '"12"',
    VERSION: "12 (bookworm)",
    VERSION_CODENAME: "bookworm",
    ID: "debian",
    HOME_URL: "https://www.debian.org/",
    SUPPORT_URL: "https://www.debian.org/support",
    BUG_REPORT_URL: "https://bugs.debian.org/",
  });
  const ubuntu = (id, patch, name, code) =>
    rows({
      PRETTY_NAME: `Ubuntu ${patch} LTS`,
      NAME: '"Ubuntu"',
      VERSION_ID: `"${id}"`,
      VERSION: `${patch} LTS (${name})`,
      VERSION_CODENAME: code,
      ID: "ubuntu",
      ID_LIKE: "debian",
      HOME_URL: "https://www.ubuntu.com/",
      SUPPORT_URL: "https://help.ubuntu.com/",
      BUG_REPORT_URL: "https://bugs.launchpad.net/ubuntu/",
      UBUNTU_CODENAME: code,
    });
  const alpine = (v) =>
    rows({
      NAME: "Alpine Linux",
      ID: "alpine",
      VERSION_ID: v,
      PRETTY_NAME: `Alpine Linux v${v.split(".").slice(0, 2).join(".")}`,
      HOME_URL: "https://alpinelinux.org/",
      BUG_REPORT_URL: "https://gitlab.alpinelinux.org/alpine/aports/-/issues",
    });
  const DIRS = "/boot /dev /etc /home /media /mnt /opt /proc /run /srv /sys /usr/local/bin /usr/local/sbin /usr/share";
  const VAR = "/var/cache /var/lib /var/log /var/mail /var/run /var/spool";
  const debian = {
    name: "Debian",
    release: BOOKWORM,
    files: { "/etc/debian_version": "12.7\n", "/etc/shells": "/bin/sh\n/bin/bash\n/usr/bin/bash\n/bin/dash\n" },
    dirs: words(`${DIRS} ${VAR} /usr/lib /lib64 /var/backups /var/local`),
    older: {
      11: BOOKWORM.replace(/bookworm/g, "bullseye").replace(/12/g, "11"),
      13: BOOKWORM.replace(/bookworm/g, "trixie").replace(/12/g, "13"),
    },
    pkgs: DEBIAN,
    bash: true,
    nologin: "/usr/sbin/nologin",
    size: 74.8,
  };
  const SYSTEMS = {
    debian,
    ubuntu: Object.assign({}, debian, {
      name: "Ubuntu",
      release: ubuntu("24.04", "24.04.1", "Noble Numbat", "noble"),
      older: {
        20.04: ubuntu("20.04", "20.04.6", "Focal Fossa", "focal"),
        22.04: ubuntu("22.04", "22.04.5", "Jammy Jellyfish", "jammy"),
      },
      files: { "/etc/debian_version": "trixie/sid\n", "/etc/shells": debian.files["/etc/shells"] },
      pkgs: DEBIAN.filter((p) => p !== "adduser").concat("procps"),
      size: 78.1,
    }),
    alpine: {
      name: "Alpine",
      release: alpine("3.20.3"),
      older: Object.fromEntries(
        words("3.17.10 3.18.9 3.19.4 3.21.3 3.22.1").map((v) => [v.replace(/\.\d+$/, ""), alpine(v)]),
      ),
      files: {
        "/etc/alpine-release": "3.20.3\n",
        "/etc/apk/repositories":
          "https://dl-cdn.alpinelinux.org/alpine/v3.20/main\nhttps://dl-cdn.alpinelinux.org/alpine/v3.20/community\n",
        "/etc/shells": "/bin/sh\n/bin/ash\n",
      },
      dirs: words(`${DIRS} ${VAR} /bin /sbin /lib`).filter((d) => d !== "/boot"),
      applets: new Set(APPLETS.concat("apk", "getent")),
      nologin: "/sbin/nologin",
      size: 7.8,
    },
    busybox: {
      name: "busybox",
      dirs: words(
        "/bin /dev /etc /etc/network/if-down.d /etc/network/if-post-down.d /etc/network/if-pre-up.d /etc/network/if-up.d /home /lib /proc /sys /usr/bin /usr/sbin /var/spool/mail /var/www",
      ),
      links: { "/lib64": "lib", "/usr/bin/env": "../../bin/env" },
      files: {
        "/etc/localtime": "TZif2\n\nUTC0\n",
        "/etc/nsswitch.conf":
          "# /etc/nsswitch.conf\n\npasswd:         files\ngroup:          files\nshadow:         files\ngshadow:        files\n\nhosts:          files dns\nnetworks:       files\n\nprotocols:      db files\nservices:       db files\nethers:         db files\nrpc:            db files\n\nnetgroup:       nis\n",
      },
      applets: new Set(APPLETS),
      flat: true, // all programs in /bin
      nologin: "/bin/false",
      size: 4.3,
    },
    ubi: {
      name: "RHEL (UBI 9)",
      os: "rhel",
      release: rows({
        NAME: "Red Hat Enterprise Linux",
        VERSION: "9.4 (Plow)",
        ID: '"rhel"',
        ID_LIKE: '"fedora"',
        VERSION_ID: '"9.4"',
        PLATFORM_ID: '"platform:el9"',
        PRETTY_NAME: "Red Hat Enterprise Linux 9.4 (Plow)",
      }),
      files: { "/etc/redhat-release": "Red Hat Enterprise Linux release 9.4 (Plow)\n" },
      dirs: words(`${DIRS} ${VAR} /usr/lib /lib64`),
      pkgs: words(
        "bash coreutils curl dnf findutils gawk glibc-common grep gzip hostname rpm sed shadow-utils tar util-linux",
      ),
      bash: true,
      nologin: "/sbin/nologin",
      size: 213,
    },
    // an image of the lab without a named base: Debian with the usual tools for looking around
    lab: Object.assign({}, debian, { pkgs: DEBIAN.concat(TOOLS) }),
    scratch: { name: "scratch", dirs: ["/dev", "/etc", "/proc", "/sys"], bare: true, size: 0 },
  };
  // Red Hat's image for looking at a node: `oc debug node/…` starts it
  const LOOKING = words(
    "procps-ng iproute iputils bind-utils net-tools nmap-ncat lsof psmisc strace tcpdump sysstat less vim-minimal vim-enhanced openssl jq wget file util-linux xfsprogs",
  );
  SYSTEMS.support = Object.assign({}, SYSTEMS.ubi, { pkgs: SYSTEMS.ubi.pkgs.concat(LOOKING), size: 389 });

  /* ---------------------------------------------------------------- the programs that images are made for */
  const PAGE = `<!DOCTYPE html>
<html>
<head>
<title>Welcome to nginx!</title>
<style>
html { color-scheme: light dark; }
body { width: 35em; margin: 0 auto;
font-family: Tahoma, Verdana, Arial, sans-serif; }
</style>
</head>
<body>
<h1>Welcome to nginx!</h1>
<p>If you see this page, the nginx web server is successfully installed and
working. Further configuration is required.</p>

<p>For online documentation and support please refer to
<a href="http://nginx.org/">nginx.org</a>.<br/>
Commercial support is available at
<a href="http://nginx.com/">nginx.com</a>.</p>

<p><em>Thank you for using nginx.</em></p>
</body>
</html>
`;
  const WORKS = "<html><body><h1>It works!</h1></body></html>\n"; // Apache's
  const NGINX_CONF = `
user  nginx;
worker_processes  auto;

error_log  /var/log/nginx/error.log notice;
pid        /var/run/nginx.pid;


events {
    worker_connections  1024;
}


http {
    include       /etc/nginx/mime.types;
    default_type  application/octet-stream;

    log_format  main  '$remote_addr - $remote_user [$time_local] "$request" '
                      '$status $body_bytes_sent "$http_referer" '
                      '"$http_user_agent" "$http_x_forwarded_for"';

    access_log  /var/log/nginx/access.log  main;

    sendfile        on;
    #tcp_nopush     on;

    keepalive_timeout  65;

    #gzip  on;

    include /etc/nginx/conf.d/*.conf;
}
`;
  const SITE = (port) => `server {
    listen       ${port};
    listen  [::]:${port};
    server_name  localhost;

    #access_log  /var/log/nginx/host.access.log  main;

    location / {
        root   /usr/share/nginx/html;
        index  index.html index.htm;
    }

    #error_page  404              /404.html;

    # redirect server error pages to the static page /50x.html
    #
    error_page   500 502 503 504  /50x.html;
    location = /50x.html {
        root   /usr/share/nginx/html;
    }
}
`;
  const PG_DIR = "/var/lib/postgresql/data";
  const PGDATA = PG_DIR;
  const MIME =
    "types {\n    text/html                             html htm shtml;\n    text/css                              css;\n    application/javascript                js;\n    application/json                      json;\n    image/png                             png;\n    image/svg+xml                         svg svgz;\n}\n";
  const PAGE50 =
    "<!DOCTYPE html>\n<html>\n<head>\n<title>Error</title>\n</head>\n<body>\n<h1>An error occurred.</h1>\n<p>Sorry, the page you are looking for is currently unavailable.<br/>\nPlease try again later.</p>\n<p>If you are the system administrator of this resource then you should check\nthe error log for details.</p>\n<p><em>Faithfully yours, nginx.</em></p>\n</body>\n</html>\n";
  const HELLO = `
Hello from Docker!
This message shows that your installation appears to be working correctly.

To generate this message, Docker took the following steps:
 1. The Docker client contacted the Docker daemon.
 2. The Docker daemon pulled the "hello-world" image from the Docker Hub.
    (amd64)
 3. The Docker daemon created a new container from that image which runs the
    executable that produces the output you are currently reading.
 4. The Docker daemon streamed that output to the Docker client, which sent it
    to your terminal.

To try something more ambitious, you can run an Ubuntu container with:
 $ docker run -it ubuntu bash

Share images, automate workflows, and more with a free Docker ID:
 https://hub.docker.com/

For more examples and ideas, visit:
 https://docs.docker.com/get-started/

`;
  // the app that a lab image runs: small, but it reads the variables that the image asks for
  const appSource = (meta) => {
    const need = (meta.requiresEnv || [])
      .map((k, i) => `${i ? "" : "\n"}${k.toLowerCase()} = os.environ["${k}"]\n`)
      .join("");
    return `import os

from flask import Flask, jsonify

app = Flask(__name__)
${need}

@app.get("/health")
def health():
    return jsonify(status="ok", service="${meta.app || "app"}")


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=${meta.port || 8000})
`;
  };
  /** A program of its own: only that it is there, and how large it is. */
  const elf = (v, p) => v.write(p, "\x7fELF", { mode: 0o755, size: 30000 + (U.hash(p) % 900000), mkdirs: true });
  /* service: the program as the commands of a host know it; entry and cmd: ENTRYPOINT and CMD of the image;
   * daemon: which command lines start the server; account: [name, uid, home]; procs: [user, command, how many];
   * asks: a command that begins with an option goes to the server (docker run postgres:16 -c log_statement=all) */
  const PROGRAMS = {
    nginx: {
      service: "nginx",
      pkgs: ["nginx", "curl"],
      entry: ["/docker-entrypoint.sh"],
      cmd: ["nginx", "-g", "daemon off;"],
      daemon: /^nginx( -g .*daemon off;)?$/,
      account: ["nginx", 101, "/nonexistent"],
      procs: [
        ["root", "nginx: master process nginx -g daemon off;"],
        ["nginx", "nginx: worker process", 2],
      ],
      env: (v) => ({ NGINX_VERSION: v, PKG_RELEASE: "1~bookworm" }),
      version: "1.27.2",
      seed(v, meta) {
        const port = meta.port || 80;
        v.write("/etc/nginx/nginx.conf", NGINX_CONF, { mkdirs: true });
        v.write("/etc/nginx/mime.types", MIME);
        v.write("/etc/nginx/conf.d/default.conf", SITE(port), { mkdirs: true });
        v.write("/usr/share/nginx/html/index.html", meta.body || PAGE, { mkdirs: true });
        v.write("/usr/share/nginx/html/50x.html", PAGE50);
        v.write("/docker-entrypoint.sh", '#!/bin/sh\n# vim:sw=4:ts=4:et\n\nset -e\n\nexec "$@"\n', { mode: 0o755 });
        v.mkdirp("/docker-entrypoint.d");
        v.mkdirp("/var/log/nginx");
        // the log files are the container's output: that is why `docker logs` shows every request
        v.symlink("/dev/stdout", "/var/log/nginx/access.log");
        v.symlink("/dev/stderr", "/var/log/nginx/error.log");
      },
    },
    httpd: {
      service: "httpd",
      commands: words("httpd apachectl httpd-foreground"),
      bin: "/usr/local/apache2/bin",
      cmd: ["httpd-foreground"],
      daemon: /^httpd(-foreground)?$/,
      account: ["www-data", 33, "/var/www"],
      procs: [
        ["root", "httpd -DFOREGROUND"],
        ["www-data", "httpd -DFOREGROUND", 3],
      ],
      env: (v) => ({ HTTPD_PREFIX: "/usr/local/apache2", HTTPD_VERSION: v }),
      path: () => "/usr/local/apache2/bin:",
      version: "2.4.62",
      workdir: "/usr/local/apache2",
      root: "/usr/local/apache2/htdocs",
      seed(v, meta) {
        v.write(
          "/usr/local/apache2/conf/httpd.conf",
          `ServerRoot "/usr/local/apache2"\nListen ${meta.port || 80}\nUser www-data\nGroup www-data\nServerAdmin you@example.com\nDocumentRoot "/usr/local/apache2/htdocs"\n<Directory "/usr/local/apache2/htdocs">\n    Options Indexes FollowSymLinks\n    AllowOverride None\n    Require all granted\n</Directory>\nErrorLog /proc/self/fd/2\nCustomLog /proc/self/fd/1 common\n`,
          { mkdirs: true },
        );
        v.write("/usr/local/apache2/htdocs/index.html", meta.body || "<html><body><h1>It works!</h1></body></html>\n", {
          mkdirs: true,
        });
      },
    },
    redis: {
      service: "redis-server",
      pkgs: ["redis-server"],
      entry: ["docker-entrypoint.sh"],
      cmd: ["redis-server"],
      daemon: /^redis-server\b/,
      asks: true,
      account: ["redis", 999, "/home/redis"],
      procs: [["redis", "redis-server *:6379"]],
      env: (v) => ({ REDIS_VERSION: v }),
      version: "7.4.1",
      workdir: "/data",
      volumes: ["/data"],
      seed(v) {
        v.mkdirp("/data", { owner: "redis", group: "redis" });
      },
    },
    postgres: {
      service: "postgresql",
      pkgs: ["postgresql"],
      entry: ["docker-entrypoint.sh"],
      cmd: ["postgres"],
      daemon: /^postgres\b/,
      asks: true,
      account: ["postgres", 999, "/var/lib/postgresql", "/bin/bash"],
      procs: [
        ["postgres", "postgres"],
        ["postgres", "postgres: checkpointer"],
        ["postgres", "postgres: background writer"],
        ["postgres", "postgres: walwriter"],
        ["postgres", "postgres: autovacuum launcher"],
        ["postgres", "postgres: logical replication launcher"],
      ],
      env: (v) => ({ LANG: "en_US.utf8", PG_MAJOR: v.split(".")[0], PG_VERSION: `${v}-1.pgdg120+1`, PGDATA }),
      path: (v) => `/usr/lib/postgresql/${v.split(".")[0]}/bin:`,
      version: "16.4",
      volumes: [PG_DIR],
      seed(v, meta) {
        for (const c of words("initdb pg_ctl postgres"))
          elf(v, `/usr/lib/postgresql/${(meta.version || "16").split(".")[0]}/bin/${c}`);
        v.mkdirp(PG_DIR, { owner: "postgres", group: "postgres", mode: 0o1777 });
        v.mkdirp("/docker-entrypoint-initdb.d");
      },
    },
    mysql: {
      service: "mysql",
      commands: words("mysql mysqladmin mysqldump"),
      entry: ["docker-entrypoint.sh"],
      cmd: ["mysqld"],
      daemon: /^(mysqld|mariadbd)\b/,
      asks: true,
      account: ["mysql", 999, "/var/lib/mysql"],
      procs: [["mysql", "mysqld"]],
      env: (v) => ({ MYSQL_VERSION: v, MYSQL_MAJOR: v.split(".").slice(0, 2).join(".") }),
      version: "8.0.40",
      volumes: ["/var/lib/mysql"],
      seed(v, meta) {
        elf(v, `/usr/sbin/${meta.maria ? "mariadbd" : "mysqld"}`);
        v.mkdirp("/var/lib/mysql", { owner: "mysql", group: "mysql" });
        v.mkdirp("/docker-entrypoint-initdb.d");
      },
    },
    python: {
      commands: words("python python3 pip pip3"),
      cmd: ["python3"],
      env: (v) => ({ LANG: "C.UTF-8", PYTHON_VERSION: v }),
      path: () => "/usr/local/bin:",
      version: "3.12.7",
    },
    node: {
      commands: words("node npm npx yarn corepack"),
      entry: ["docker-entrypoint.sh"],
      cmd: ["node"],
      account: ["node", 1000, "/home/node", "/bin/bash"],
      env: (v) => ({ NODE_VERSION: v, YARN_VERSION: "1.22.22" }),
      version: "20.18.0",
    },
    golang: {
      commands: ["go", "gofmt"],
      cmd: ["bash"],
      path: () => "/go/bin:/usr/local/go/bin:",
      env: (v) => ({ GOLANG_VERSION: v, GOTOOLCHAIN: "local", GOPATH: "/go" }),
      version: "1.23.4",
      workdir: "/go",
    },
    curl: {
      pkgs: ["curl"],
      entry: ["/entrypoint.sh"],
      cmd: ["curl"],
      user: "curl_user",
      account: ["curl_user", 100, "/home/curl_user"],
    },
    hello: { cmd: ["/hello"], commands: ["hello"] },
    // alone: the image has one program, and what stands after the image name are its options
    whoami: {
      service: "whoami",
      entry: ["/whoami"],
      cmd: [],
      daemon: /^\/whoami\b/,
      alone: true,
      procs: [["root", "/whoami"]],
    },
    registry: {
      service: "registry",
      entry: ["/entrypoint.sh"],
      cmd: ["/etc/docker/registry/config.yml"],
      daemon: /^\/entrypoint\.sh (serve )?\/etc\/docker\/registry\/config\.yml$/,
      alone: true,
      procs: [["root", "registry serve /etc/docker/registry/config.yml"]],
      volumes: ["/var/lib/registry"],
      seed(v) {
        v.write(
          "/etc/docker/registry/config.yml",
          `version: 0.1\nlog:\n  fields:\n    service: registry\nstorage:\n  cache:\n    blobdescriptor: inmemory\n  filesystem:\n    rootdirectory: /var/lib/registry\nhttp:\n  addr: :5000\n  headers:\n    X-Content-Type-Options: [nosniff]\nhealth:\n  storagedriver:\n    enabled: true\n    interval: 10s\n    threshold: 3\n`,
          { mkdirs: true },
        );
        v.write(
          "/entrypoint.sh",
          `#!/bin/sh\n\nset -e\n\ncase "$1" in\n    *.yaml|*.yml) set -- registry serve "$@" ;;\n    serve|garbage-collect|help|-*) set -- registry "$@" ;;\nesac\n\nexec "$@"\n`,
          { mode: 0o755 },
        );
        v.mkdirp("/var/lib/registry");
      },
    },
    app: { cmd: ["python", "app.py"], commands: words("python python3 pip"), workdir: "/app" },
    shell: { cmd: [] },
  };

  /* ---------------------------------------------------------------- what an image runs */
  const programName = (meta) =>
    meta.prog ||
    {
      web: /apache/i.test(meta.server || "") ? "httpd" : "nginx",
      db: "postgres",
      cache: "redis",
      app: "app",
      runtime: PROGRAMS[meta.runtime] ? meta.runtime : "shell",
    }[meta.kind] ||
    "shell";
  const programOf = (meta) => PROGRAMS[programName(meta)] || PROGRAMS.shell;
  const systemOf = (meta) => (SYSTEMS[meta.os] ? meta.os : meta.kind === "app" ? "lab" : "debian");
  const shellOf = (meta) => (SYSTEMS[systemOf(meta)].bash ? "bash" : SYSTEMS[systemOf(meta)].bare ? null : "sh");
  /** ENTRYPOINT, CMD, WORKDIR, USER and the variables of an image. */
  function config(meta) {
    const prog = programOf(meta);
    const own = meta.kind === "tool" && !prog.cmd.length && shellOf(meta) ? [`/bin/${shellOf(meta)}`] : prog.cmd;
    const version = meta.runtimeVersion || (meta.kind === "app" ? "" : meta.version) || prog.version;
    const path = `${prog.path ? prog.path(version) : ""}/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`;
    return {
      entry: meta.entrypoint || prog.entry || [],
      cmd: meta.cmd || (meta.entrypoint ? [] : own),
      workdir: meta.workdir || prog.workdir || "/",
      user: meta.user || (meta.root === false && prog.account ? prog.account[0] : prog.user) || "root",
      env: Object.assign({ PATH: path }, prog.env ? prog.env(version) : {}, meta.env || {}),
      volumes: (meta.volumes || []).concat(prog.volumes || []),
      port: meta.expose || meta.port || null,
      stop: meta.stopsignal || (prog.service === "nginx" ? "SIGQUIT" : null),
    };
  }
  const isProgram = (h, word) =>
    word.includes("/")
      ? h.vfs.isFile(word)
      : h.hasCommand(word) ||
        ["/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].some((d) => h.vfs.isFile(`${d}/${word}`)) ||
        /^(\[|test|echo|printf|pwd|true|false)$/.test(word);
  /** The command line that a container runs: what the image's entrypoint script makes of it. */
  function commandLine(meta, h, entry, cmd) {
    const prog = programOf(meta);
    if (meta.entrypoint || entry.join(" ") !== (prog.entry || []).join(" ")) return entry.concat(cmd);
    if (prog.alone) return entry.concat(cmd);
    if (!cmd.length) return cmd;
    if (prog.asks && cmd[0].startsWith("-")) return prog.cmd.concat(cmd);
    if (/^(curl|node)$/.test(prog.cmd[0]) && (cmd[0].startsWith("-") || !isProgram(h, cmd[0])))
      return prog.cmd.concat(cmd);
    return cmd;
  }
  /** Does this command line start the server that the image is made for? */
  function isServer(meta, argv) {
    const prog = programOf(meta);
    const line = argv.join(" ");
    if (prog.daemon && prog.daemon.test(line)) return true;
    return meta.kind === "app" && line === config(meta).entry.concat(config(meta).cmd).join(" ");
  }

  /** docker run -it ubuntu bash: a shell without a script reads the terminal. */
  /** What a program has printed until `now`, as whole lines: [{at, text, err}] of a log with pieces of any length. */
  function linesOf(log, now) {
    const out = [];
    const open = {}; // by stream: a line whose end has not come yet
    for (const l of log) {
      if (l.at > now) continue;
      const k = l.err ? "err" : "out";
      for (const part of l.text.match(/[^\n]*\n|[^\n]+$/g) || []) {
        if (open[k]) open[k].text += part;
        else out.push((open[k] = { at: l.at, text: part, err: !!l.err }));
        if (part.endsWith("\n")) open[k] = null;
      }
    }
    return out;
  }
  const isShell = (argv) =>
    /^(\/(usr\/)?bin\/)?(ba|a|da)?sh$/.test(argv[0] || "") && argv.slice(1).every((x) => /^(-[il]+|--login)$/.test(x));
  /** The same for every program that asks for input when it has no script: python3, node, psql, redis-cli, mysql. */
  const reads = (argv) => {
    if (isShell(argv)) return true;
    const rest = argv.slice(1);
    switch (VFS.base(argv[0] || "")) {
      case "python":
      case "python3":
        return rest.every((x) => /^-[iqBEsu]+$/.test(x));
      case "node":
        return !rest.length;
      case "psql":
        return !rest.some((x) => /^(-[a-zA-Z]*[cfl]|--(command|file|list|version|help))/.test(x));
      case "mysql":
      case "mariadb":
        return !rest.some((x) => /^(-e|--execute|--version|--help|-V)/.test(x));
      case "redis-cli": {
        const { pos } = IG.cliOpts(rest, "hpanu", ["user", "pass"]);
        return !pos.length && !rest.some((x) => /^--(version|help|scan|stat|bigkeys|latency)/.test(x));
      }
    }
    return false;
  };
  const hostsText = (list) =>
    "127.0.0.1\tlocalhost\n::1\tlocalhost ip6-localhost ip6-loopback\nfe00::0\tip6-localnet\nff00::0\tip6-mcastprefix\nff02::1\tip6-allnodes\nff02::2\tip6-allrouters\n" +
    list.map(([ip, name]) => `${ip}\t${name}\n`).join("");

  /* ---------------------------------------------------------------- the small host */
  // BusyBox says what is wrong in other words than the GNU tools, most of the time shorter
  const BUSY = {
    cat: [[/^cat: (?!can't)(.*?): (.*)$/, "cat: can't open '$1': $2"]],
    ls: [[/^ls: cannot (?:access|open directory) '(.*)': (.*)$/, "ls: $1: $2"]],
    rm: [
      [/^rm: cannot remove '(.*)': Is a directory$/, "rm: '$1' is a directory"],
      [/^rm: cannot remove '(.*)': (.*)$/, "rm: can't remove '$1': $2"],
    ],
    cp: [
      [/^cp: cannot stat '(.*)': (.*)$/, "cp: can't stat '$1': $2"],
      [/^cp: -r not specified; omitting directory '(.*)'$/, "cp: omitting directory '$1'"],
      [/^cp: cannot create .* '(.*)': (.*)$/, "cp: can't create '$1': $2"],
    ],
    mv: [[/^mv: cannot (?:stat|move) '([^']*)'.*: (.*)$/, "mv: can't rename '$1': $2"]],
    mkdir: [[/^mkdir: cannot create directory [‘'](.*)[’']: (.*)$/, "mkdir: can't create directory '$1': $2"]],
    rmdir: [[/^rmdir: failed to remove '(.*)': (.*)$/, "rmdir: '$1': $2"]],
    touch: [[/^touch: (?:cannot touch|setting times of) '(.*)': (.*)$/, "touch: $1: $2"]],
    head: [[/^head: cannot open '(.*)' for reading: (.*)$/, "head: $1: $2"]],
    tail: [[/^tail: cannot open '(.*)' for reading: (.*)$/, "tail: can't open '$1': $2\ntail: no files"]],
    sort: [[/^sort: cannot read: (.*): (.*)$/, "sort: $1: $2"]],
    sed: [[/^sed: can't read (.*): (.*)$/, "sed: $1: $2"]],
    chmod: [[/^chmod: (?:cannot access|changing permissions of) '(.*)': (.*)$/, "chmod: $1: $2"]],
    chown: [[/^chown: (?:cannot access|changing ownership of) '(.*)': (.*)$/, "chown: $1: $2"]],
    find: [[/^find: ‘(.*)’: (.*)$/, "find: $1: $2"]],
    readlink: [],
  };
  /** The messages of one of BusyBox's own programs. */
  const busyWords = (name, text) =>
    (BUSY[name] || []).length
      ? text
          .split("\n")
          .map((l) => {
            const [re, to] = BUSY[name].find(([x]) => x.test(l)) || [];
            return re ? l.replace(re, to) : l;
          })
          .join("\n")
      : text;

  /** How many bytes of memory a program on this host may use: the limit of its container, or all there is. */
  IG.roomOf = (h) => (h.inside && h.inside.room && h.inside.room()) || (h.memMiB || 2048) * 1048576;
  /** The memory is full: the kernel kills the program (and says so to the container). `later`: it was serving. */
  IG.killedFull = (ctx, later) => {
    const sh = ctx.shell;
    const { inside } = ctx.host;
    if (inside && inside.full) inside.full();
    const main = sh.job && sh.job.log;
    if (later && inside && main) inside.end(137);
    else if (later && sh.job) sh.job.signal("KILL");
    return { code: 137, err: main ? "" : "Killed\n" };
  };

  class Inside extends IG.Host {
    /** o: {name, ip, image: {ref, meta}, env, user, mounts, hosts, resolv, readOnly, created, on (the host it runs on)} */
    constructor(world, o) {
      // job(): its main program while it runs; end(code): that program ends
      const inside = Object.assign({ job: () => null, end: () => {} }, o);
      super(o.name, { user: "root", ip: o.ip, uptimeDays: 0, inside }, world);
    }
    initAccounts(spec) {
      const o = spec.inside;
      this.system = SYSTEMS[systemOf(o.image.meta)];
      this.program = programOf(o.image.meta);
      const no = this.system.nologin || "/sbin/nologin";
      const shell = this.system.bash ? "/bin/bash" : "/bin/sh";
      const list = [["root", 0, 0, "/root", shell]].concat(
        this.system.bare
          ? []
          : [
              ["daemon", 1, 1, "/usr/sbin", no],
              ["bin", 2, 2, "/bin", no],
              ["sys", 3, 3, "/dev", no],
              ["mail", 8, 8, "/var/mail", no],
              ["www-data", 33, 33, "/var/www", no],
              ["nobody", 65534, 65534, "/nonexistent", no],
            ],
      );
      const a = this.program.account;
      if (a) list.splice(-1, 0, [a[0], a[1], a[1], a[2], a[3] || no]);
      this.users = {};
      this.groups = {};
      for (const [name, uid, gid, home, sh] of list) {
        this.users[name] = { uid, gid, home, shell: sh, gecos: name, password: "*", locked: false };
        this.groups[name === "nobody" && this.system.pkgs ? "nogroup" : name] = { gid, members: new Set() };
      }
      if (this.system.pkgs)
        for (const [g, gid] of [
          ["adm", 4],
          ["tty", 5],
          ["disk", 6],
          ["shadow", 42],
          ["utmp", 43],
          ["users", 100],
        ])
          this.groups[g] = this.groups[g] || { gid, members: new Set() };
      // the accounts that a Dockerfile has made (RUN useradd app)
      const { snap } = o.image.meta;
      if (!snap) return;
      this.users = U.clone(snap.users);
      this.groups = {};
      for (const [g, { gid, members }] of Object.entries(snap.groups))
        this.groups[g] = { gid, members: new Set(members) };
    }
    syncAccounts() {
      super.syncAccounts();
      if (this.system.applets) this.vfs.remove("/etc/gshadow"); // BusyBox has none
    }
    seedFs(spec) {
      const o = spec.inside,
        { system, program } = this,
        meta = o.image.meta;
      const on = o.on || (this.world && this.world.hosts.bastion);
      this.inside = o;
      this.os = system.os || "ubuntu";
      if (on) for (const k of ["kernel", "cpus", "memMiB", "diskGiB", "baseUsedGiB"]) this[k] = on[k];
      this.services = {}; // see runs()
      this.daemons = []; // programs in the background, see IG.daemonOf
      this.lastPid = 0;
      this.enabled = {};
      this.pids = {};
      this.pkgs = new Set((system.pkgs || []).concat(program.pkgs || [], meta.full && system.pkgs ? BUILDPACK : []));
      this.commands = new Set(program.commands || []);
      if (meta.snap) {
        this.pkgs = new Set(meta.snap.pkgs);
        this.commands = new Set(meta.snap.commands);
      }
      const made = o.built || (o.created || (this.world ? this.world.now() : Date.now())) - 12 * 86400e3; // the image
      const v = (this.vfs = new VFS({
        nodes: new Nodes(),
        ownerFor: (p) => this.ownerFor(p),
        clock: () => made,
      }));
      for (const d of system.dirs || []) v.mkdirp(d);
      if (!system.bare) {
        v.mkdirp("/tmp", { mode: 0o1777 });
        v.mkdirp("/root", { mode: 0o700 });
        v.mkdirp("/var/tmp", { mode: 0o1777 });
      }
      if (system.pkgs)
        for (const [at, to] of [
          ["/bin", "usr/bin"],
          ["/sbin", "usr/sbin"],
          ["/lib", "usr/lib"],
        ]) {
          v.mkdirp("/" + to);
          if (!v.lexists(at)) v.symlink(to, at);
        }
      const text = (p, c, mode) => v.write(p, c, { mkdirs: true, mode: mode || 0o644 });
      if (system.release) text("/etc/os-release", (system.older || {})[meta.release] || system.release);
      for (const [p, c] of Object.entries(system.files || {})) text(p, c);
      for (const [p, to] of Object.entries(system.links || {})) v.symlink(to, p);
      if (meta.release && system.name === "Alpine") {
        text("/etc/alpine-release", /VERSION_ID=(.*)/.exec(v.read("/etc/os-release"))[1] + "\n");
        text("/etc/apk/repositories", v.read("/etc/apk/repositories").replace(/v3\.20/g, `v${meta.release}`));
      }
      this.syncAccounts();
      if (system.bare) for (const p of ["/etc/passwd", "/etc/shadow", "/etc/group", "/etc/gshadow"]) v.remove(p);
      for (const c of system.applets || [])
        elf(
          v,
          (system.flat
            ? "/bin/"
            : /^(\[|awk|find|head|id|less|nohup|nproc|nslookup|od|printf|sort|tail|test|top|tr|uniq|vi|wc|wget|which|who|whoami|xargs|yes|basename|cmp|cut|diff|dirname|env|expr|free|killall|md5sum|mkfifo|sha\d+sum|seq|shuf|strings|tee|timeout|tty|unzip|uptime|xxd)$/.test(
                  c,
                )
              ? "/usr/bin/"
              : /^(adduser|addgroup|deluser|delgroup|crond)$/.test(c)
                ? "/usr/sbin/"
                : /^(ifconfig|ip|route|sysctl|apk)$/.test(c)
                  ? "/sbin/"
                  : "/bin/") + c,
        );
      this.syncBins();
      for (const c of this.commands) elf(v, c === "hello" ? "/hello" : `${program.bin || "/usr/local/bin"}/${c}`);
      if (program.service === "whoami") elf(v, "/whoami");
      if (program.seed) program.seed(v, meta);
      if (program.account && /^\/home\//.test(program.account[2]))
        v.mkdirp(program.account[2], { owner: program.account[0], group: program.account[0] });
      const { workdir } = config(meta);
      if (workdir !== "/") v.mkdirp(workdir);
      if (meta.kind === "app" && !meta.files) text(VFS.norm(meta.entry || "app.py", workdir), appSource(meta));
      put(this, meta.files);
      this.layer = new Map([...v.nodes.own()].map(([p, n]) => [p, sign(n)])); // what the image has (docker diff)
      if (!o.bare) this.start(o);
    }
    /** What the engine adds when it makes the container: names, addresses, devices, mounts. */
    start(o) {
      const v = this.vfs;
      v.clock = () => (this.world ? this.world.now() : Date.now());
      const text = (p, c) => v.write(p, c, { mkdirs: true, mode: 0o644 });
      text("/etc/hostname", this.name + "\n");
      text(
        "/etc/hosts",
        (o.pod ? "# Kubernetes-managed hosts file.\n" : "") + hostsText(o.hosts || [[this.ip, this.name]]),
      );
      text("/etc/resolv.conf", o.resolv || "nameserver 127.0.0.11\noptions ndots:0\n");
      if (!o.pod) v.write("/.dockerenv", "", { mode: 0o755 });
      for (const [p, content] of Object.entries(IG.linux.PROC || {}))
        Object.defineProperty(v.write(p, "", { size: 0, mode: 0o444, mkdirs: true }), "content", {
          get: () => content(this),
        });
      v.write("/proc/version", `Linux version ${this.kernel} (buildd@lcy02-amd64-001)\n`, { mkdirs: true });
      for (const [p, rdev] of Object.entries({
        null: "1, 3",
        zero: "1, 5",
        full: "1, 7",
        random: "1, 8",
        urandom: "1, 9",
        tty: "5, 0",
      }))
        Object.assign(v.write("/dev/" + p, ""), { mode: 0o666, dev: true, rdev });
      for (const [p, to] of [
        ["/dev/stdin", "/proc/self/fd/0"],
        ["/dev/stdout", "/proc/self/fd/1"],
        ["/dev/stderr", "/proc/self/fd/2"],
      ])
        if (!v.lexists(p)) v.symlink(to, p);
      v.mkdirp("/dev/shm", { mode: 0o1777 });
      for (const m of o.mounts || []) this.mount(m);
    }
    /* A folder or a file of another file system appears at a path. m: {at, nodes, src, ro, from (the host whose
     * accounts own the files), fill (a new volume: it gets what the image has there)} */
    mount(m) {
      const v = this.vfs;
      const at = VFS.norm(m.at);
      const node = m.nodes.get(m.src);
      if (!v.exists(VFS.parent(at))) v.mkdirp(VFS.parent(at));
      if (!v.exists(at)) {
        if (node && node.type === "f") v.write(at, "");
        else v.mkdirp(at);
      }
      const place = v.real(at) || at;
      const under = (p, top) => p !== top && p.startsWith(top === "/" ? "/" : top + "/");
      const inImage = m.fill && ![...m.nodes.keys()].some((p) => under(p, m.src));
      const files = inImage ? [...v.nodes.own()].filter(([p]) => under(p, place)) : [];
      const dir = v.node(place);
      const back = m.from && names(this, m.from);
      v.nodes.mount(place, m.nodes, m.src, {
        ro: m.ro,
        type: m.type,
        host: m.host,
        here: m.from && names(m.from, this),
        back,
      });
      if (inImage && node && dir) {
        Object.assign(node, { mode: dir.mode, owner: back.owner(dir.owner), group: back.group(dir.group) });
        for (const [p, n] of files) v.nodes.set(p, Object.assign({}, n));
      }
    }
    // the container starts again: other addresses, the same files
    readdress(hosts, resolv) {
      this.vfs.write("/etc/hosts", hostsText(hosts));
      this.vfs.write("/etc/resolv.conf", resolv);
      this.listen = [];
      this.services = {};
      this.daemons = [];
      this.lastPid = 0;
      for (const m of this.vfs.nodes.mounts)
        if (m.type === "tmpfs") for (const p of [...m.nodes.keys()]) if (p !== "/") m.nodes.delete(p);
    }
    /** The server of the image is up. */
    runs(service) {
      this.services[service] = "active";
      this.pids[service] = 1;
    }
    /** Who asks, for the network of the world. */
    get from() {
      const { pod, container } = this.inside;
      return pod ? { kind: "pod", cluster: pod.cluster, ns: pod.ns, pod: pod.pod } : { kind: "container", container };
    }
    /** The address that a name has in here, or null. */
    finds(name) {
      return /^[\d.]+$/.test(name) ? name : this.world.resolveName(name, this.from);
    }
    // an HTTP request from here: {scheme, host, port, path, method}
    reach(req) {
      return this.world.route(req, this.from);
    }
    hasCommand(c) {
      if (this.commands.has(c)) return true;
      if (this.system.applets && this.system.applets.has(c)) return true;
      return c in IG.linux.CMD_PKG && super.hasCommand(c);
    }
    /** What to say when a command is not in the image: how to get it, or where it belongs. */
    missing(name) {
      if (!(name in IG.commands)) return "";
      if (/^(docker|kubectl|k|oc|helm|kustomize|aws|harbor|terraform|promtool|ansible(-\w+)?)$/.test(name))
        return IG.t("{0} はホストで打つコマンドです。exit でコンテナから出てから実行します。", { 0: name });
      if (/^(systemctl|journalctl)$/.test(name))
        return IG.t(
          "コンテナに systemd はありません。動いているのはプログラム 1 つだけで、再起動はコンテナごと行います（docker restart / kubectl rollout restart）。",
        );
      if (name === "sudo") return IG.t("コンテナの中はふつう root なので、sudo は要りません。");
      const { system } = this;
      if (/^(apt(-get|-cache|-mark)?|dpkg(-query)?|apk|yum|dnf|microdnf|rpm)$/.test(name)) {
        const tool = this.getPackage("curl").replace(/ curl(-minimal)?$/, "");
        if (tool)
          return IG.t("このイメージは {0} です。{1} ではなく {2} を使います。", {
            0: system.name,
            1: name,
            2: `${tool} <package>`,
          });
      }
      const get = this.getPackage(name);
      return get
        ? IG.t("このイメージに {0} は入っていません。入れるなら {1}（コンテナを作り直すと消えます）。", {
            0: name,
            1: get,
          })
        : IG.t("このイメージに {0} は入っていません。", { 0: name });
    }
    // the command that installs the package with a command
    getPackage(name) {
      const { system } = this;
      if (/^(flask|gunicorn|uvicorn|fastapi)$/.test(name) && this.inside.image.meta.runtime === "python")
        return `pip install ${name === "fastapi" ? '"fastapi[standard]"' : name}`;
      if (system.name === "Alpine") return `apk add ${ALPINE_PKG[name] || IG.linux.packageOf(name, "ubuntu") || name}`;
      const pkg = system.pkgs && IG.linux.packageOf(name, this.os);
      if (!pkg) return "";
      return this.os === "rhel" ? `dnf install -y ${pkg}` : `apt-get update && apt-get install -y ${pkg}`;
    }
    /** Why the first word of docker exec, docker run or kubectl exec cannot run: {code, text}, or null. */
    refuses(word, user = "root", cwd = "/", path = "") {
      const v = this.vfs;
      if (!word.includes("/")) {
        const runs = (n) => n && n.type === "f" && n.mode & 0o111;
        const found = path.split(":").some((d) => d && runs(v.node(`${d}/${word}`)));
        return found || isProgram(this, word)
          ? null
          : { code: 127, text: `exec: "${word}": executable file not found in $PATH` };
      }
      const node = v.node(VFS.norm(word, cwd));
      if (!node) return { code: 127, text: `exec: "${word}": stat ${word}: no such file or directory` };
      if (node.type === "d") return { code: 126, text: `exec: "${word}": is a directory` };
      return this.allowed(user, node, "x") ? null : { code: 126, text: `exec: "${word}": permission denied` };
    }
    /** The same for a beginner: which shell the image has. */
    refusalHint(word, how) {
      if (!/^(\/(usr\/)?bin\/)?(ba|z)?sh$/.test(word)) return this.missing(word.split("/").pop());
      if (this.system.bare) return IG.t("このイメージにはプログラムが 1 つ入っているだけで、シェルはありません。");
      return IG.t("このイメージに {0} は入っていません。代わりに sh を使います: {1}", { 0: VFS.base(word), 1: how });
    }
    readOnly(p) {
      const m = this.vfs.nodes.on(this.vfs.real(p) || p);
      return m ? !!m.ro : !!this.inside.readOnly && !/^\/(dev|proc|sys)(\/|$)/.test(p);
    }
    /** Why a change is refused. */
    refusal(p) {
      return this.readOnly(p) ? "Read-only file system" : super.refusal(p);
    }
    canWriteFile(user, p) {
      return !this.readOnly(p) && super.canWriteFile(user, p);
    }
    canDelete(user, p) {
      return !this.readOnly(p) && super.canDelete(user, p);
    }
    /** A user by name or number, with a group (-u 1000:1000); a number need not have an account. */
    account(spec) {
      const [who, grp] = String(spec).split(":");
      const known = this.users[who] ? who : Object.keys(this.users).find((n) => String(this.users[n].uid) === who);
      if (known) return known;
      if (!/^\d+$/.test(who)) return null;
      const g = grp === undefined ? 0 : /^\d+$/.test(grp) ? Number(grp) : (this.groups[grp] || { gid: 0 }).gid;
      this.users[who] = {
        uid: Number(who),
        gid: g,
        home: "/",
        shell: "/bin/sh",
        gecos: "",
        password: "*",
        nameless: true,
      };
      if (!Object.values(this.groups).some((x) => x.gid === g)) this.groups[String(g)] = { gid: g, members: new Set() };
      return who;
    }
    /** The number of the next process in here: a container counts for itself. */
    nextPid() {
      this.lastPid = Math.max(this.lastPid, ...this.processes().map((p) => p.pid)) + 1;
      return this.lastPid;
    }
    processes(extra = []) {
      const now = this.world ? this.world.now() : Date.now();
      const at = this.inside.since ? this.inside.since() : now;
      const out = [];
      const add = (procs, first, since, daemon) => {
        let pid = first;
        for (const [user, cmd, n = 1] of procs)
          for (let i = 0; i < n; i++) {
            out.push({
              pid,
              ppid: pid === 1 ? 0 : daemon && pid !== first ? first : 1,
              user,
              cmd,
              cpu: 0,
              mem: 0.1,
              vsz: 2500 + (U.hash(cmd) % 9000),
              rss: 1300 + (U.hash(cmd + 1) % 6000),
              tty: "?",
              stat: pid === first ? "Ss" : "S",
              start: IG.strftime("%R", since),
              time: "0:00",
              daemon,
            });
            pid += pid === 1 ? 28 : 1;
          }
      };
      add(this.inside.procs ? this.inside.procs() : [], 1, at);
      for (const d of this.daemons) if (!d.done && d.server) add(d.server.procs, d.pid, d.started, d);
      return out.concat(extra).sort((a, b) => a.pid - b.pid);
    }
    loadavg() {
      const on = this.world && this.world.hosts.bastion;
      return on ? on.loadavg() : [0.1, 0.1, 0.1];
    }
    sockets() {
      const port = this.inside.port ? this.inside.port() : null;
      const out = port
        ? [
            {
              proto: "tcp",
              addr: "0.0.0.0",
              port,
              pid: 1,
              proc: (this.inside.procs()[0] || ["", ""])[1].split(/[\s:]/)[0],
              svc: this.program.service || "app",
            },
          ]
        : [];
      return out.concat(
        this.listen
          .filter((l) => !(l.job && l.job.done))
          .map((l) => Object.assign({ proto: "tcp", addr: "0.0.0.0" }, l)),
      );
    }
    /** Changes since the image: [kind (A added, C changed, D deleted), path]. */
    changes() {
      const v = this.vfs,
        out = [];
      const seen = new Set();
      const engine = /^\/(dev|proc|sys)(\/|$)|^\/(\.dockerenv|etc\/(hostname|hosts|resolv\.conf))$/;
      for (const [p, n] of v.nodes.own()) {
        seen.add(p);
        if (engine.test(p) || v.nodes.on(p)) continue;
        const was = this.layer.get(p);
        if (was === undefined) out.push(["A", p]);
        else if (was !== sign(n)) out.push(["C", p]);
      }
      for (const p of this.layer.keys()) if (!seen.has(p) && !engine.test(p)) out.push(["D", p]);
      for (const [, p] of out.slice())
        for (let d = VFS.parent(p); d !== "/"; d = VFS.parent(d)) if (!out.some(([, x]) => x === d)) out.push(["C", d]);
      return out.sort((a, b) => (a[1] < b[1] ? -1 : 1));
    }
    /** What an image made of this container holds beyond its base (docker build, docker commit). */
    snapshot() {
      const own = Object.entries(this.users).filter(([, u]) => !u.nameless);
      return {
        files: Object.assign({}, this.inside.image.meta.files, this.ownFiles()),
        pkgs: [...this.pkgs],
        commands: [...this.commands],
        users: U.clone(Object.fromEntries(own)),
        groups: Object.fromEntries(
          Object.entries(this.groups).map(([n, g]) => [n, { gid: g.gid, members: [...g.members] }]),
        ),
      };
    }
    /** The files that differ from the image, in the form that an image keeps them. */
    ownFiles() {
      const files = {};
      for (const [kind, p] of this.changes()) {
        if (kind === "D") files[p] = null;
        const n = kind === "D" ? null : this.vfs.nodes.get(p);
        if (n && this.layer.get(p) !== sign(n)) files[p] = pack(n);
      }
      return files;
    }
  }
  const sign = (n) =>
    [
      n.type,
      n.mode,
      n.owner,
      n.group,
      n.type === "l" ? n.target : n.type === "f" && !n.dev ? U.hash(n.content) : "",
    ].join("|");
  const pack = (n) => {
    const o = { type: n.type, mode: n.mode, owner: n.owner, group: n.group, mtime: n.mtime };
    if (n.type === "f") Object.assign(o, { content: n.content }, n.size === undefined ? {} : { size: n.size });
    if (n.type === "l") o.target = n.target;
    return o;
  };
  /** Lays the files of an image over a file system (null: deleted in the image). */
  function put(h, files) {
    const v = h.vfs;
    for (const [p, o] of Object.entries(files || {}).sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (o === null) {
        if (v.lexists(p)) v.remove(p, true);
        continue;
      }
      if (!v.exists(VFS.parent(p))) v.mkdirp(VFS.parent(p));
      v.nodes.set(p, Object.assign({}, o));
    }
  }

  /** Does the machine reach the internet? A container without a network, or in an internal one, does not. */
  IG.online = (h) => !h.isolated;
  IG.Inside = Inside;
  IG.inside = {
    Nodes,
    busyWords,
    SYSTEMS,
    PROGRAMS,
    HELLO,
    PAGE,
    WORKS,
    programName,
    programOf,
    systemOf,
    shellOf,
    config,
    commandLine,
    isServer,
    isProgram,
    isShell,
    linesOf,
    reads,
    put,
    pack,
    sign,
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
