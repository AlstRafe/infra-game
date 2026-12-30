/* Image catalog and container runtime behaviour shared by Docker and Kubernetes simulations.
 * All image data is fictional teaching data (vulnerability counts, sizes, digests). */
(function (IG) {
  "use strict";
  const U = IG.util;

  const V = (critical, high, medium, low) => ({ critical, high, medium, low });
  const NOW = "{now}"; // in a log: the time the container started
  const NGINX_ROOT_FAIL = [
    "/docker-entrypoint.sh: /docker-entrypoint.d/ is not empty, will attempt to perform configuration",
    `${NOW} [warn] 1#1: the "user" directive makes sense only if the master process runs with super-user privileges, ignored in /etc/nginx/nginx.conf:2`,
    'nginx: [emerg] mkdir() "/var/cache/nginx/client_temp" failed (13: Permission denied)',
  ];

  // Base catalog: "public" images reachable from every simulated host. os and prog say what is inside (sim/inside.js).
  const web = (o) => Object.assign({ kind: "web", port: 80, root: true }, o);
  const nginx = (version, size, vulns, o) =>
    web(Object.assign({ server: `nginx/${version}`, version, size, vulns, rootFailLog: NGINX_ROOT_FAIL }, o));
  const tool = (size, vulns, o) => Object.assign({ kind: "tool", size, vulns }, o);
  const lang = (runtime, version, size, vulns, o) =>
    Object.assign({ kind: "runtime", runtime, version, size, vulns }, o);
  const mysql = (version, size, vulns, o) =>
    Object.assign({ kind: "db", prog: "mysql", port: 3306, root: true, version, size, vulns }, o);
  const postgres = (version, size, vulns, o) =>
    Object.assign({ kind: "db", port: 5432, root: true, version, size, vulns, requiresEnv: ["POSTGRES_PASSWORD"] }, o);
  const ALPINE = { os: "alpine" };
  const FULL = { full: true }; // made on buildpack-deps: with curl, git and a compiler
  const base = {
    "hello-world:latest": tool("10.1kB", V(0, 0, 0, 0), { os: "scratch", prog: "hello" }),
    "nginx:1.27": nginx("1.27.2", "192MB", V(0, 1, 5, 22)),
    "nginx:1.25": nginx("1.25.5", "187MB", V(1, 6, 14, 30)),
    "nginx:1.27-alpine": nginx("1.27.2", "47MB", V(0, 0, 1, 2), ALPINE),
    "nginxinc/nginx-unprivileged:1.27": nginx("1.27.2", "193MB", V(0, 1, 5, 22), {
      port: 8080,
      root: false,
      rootFailLog: undefined,
    }),
    "httpd:2.4": web({
      size: "148MB",
      vulns: V(0, 2, 6, 19),
      server: "Apache/2.4.62",
      rootFailLog: [
        "(13)Permission denied: AH00072: make_sock: could not bind to address [::]:80",
        "AH00015: Unable to open logs",
      ],
    }),
    "traefik/whoami:latest": web({ prog: "whoami", os: "scratch", server: "", size: "6.61MB", vulns: V(0, 0, 0, 0) }),
    "registry:2": web({
      prog: "registry",
      os: "alpine",
      server: "",
      port: 5000,
      version: "2.8.3",
      size: "25.4MB",
      vulns: V(0, 1, 4, 3),
    }),
    "redis:7": { kind: "cache", port: 6379, root: false, version: "7.4.1", size: "117MB", vulns: V(0, 0, 2, 11) },
    "redis:7-alpine": {
      kind: "cache",
      port: 6379,
      version: "7.4.1",
      size: "41.4MB",
      vulns: V(0, 0, 0, 1),
      os: "alpine",
    },
    "postgres:16": postgres("16.4", "432MB", V(0, 1, 4, 25)),
    "postgres:16-alpine": postgres("16.4", "243MB", V(0, 0, 1, 3), ALPINE),
    "mysql:8.0": mysql("8.0.40", "590MB", V(0, 1, 6, 12), { os: "ubi" }),
    "mysql:8.4": mysql("8.4.3", "586MB", V(0, 0, 5, 12), { os: "ubi" }),
    "mariadb:11": mysql("11.5.2", "407MB", V(0, 0, 3, 17), { os: "ubuntu", maria: true }),
    "busybox:1.36": tool("4.3MB", V(0, 0, 0, 1), { os: "busybox", cmd: ["sh"] }),
    "registry.access.redhat.com/ubi9/ubi:latest": tool("213MB", V(0, 0, 4, 60), { os: "ubi" }),
    "registry.access.redhat.com/ubi9/ubi-minimal:latest": tool("95MB", V(0, 0, 2, 20), { os: "ubi" }),
    "registry.redhat.io/rhel9/support-tools:latest": tool("389MB", V(0, 0, 6, 84), { os: "support" }),
    "alpine:3.20": tool("7.8MB", V(0, 0, 0, 0), ALPINE),
    "alpine:3.19": tool("7.4MB", V(0, 0, 1, 1), { os: "alpine", release: "3.19" }),
    "ubuntu:24.04": tool("78.1MB", V(0, 0, 4, 9), { os: "ubuntu" }),
    "ubuntu:22.04": tool("77.9MB", V(0, 0, 9, 21), { os: "ubuntu", release: "22.04" }),
    "debian:12": tool("117MB", V(0, 0, 3, 24), { cmd: ["bash"] }),
    "debian:12-slim": tool("74.8MB", V(0, 0, 2, 20), { cmd: ["bash"] }),
    "curlimages/curl:8.10.1": tool("22MB", V(0, 0, 0, 0), { os: "alpine", prog: "curl" }),
    "python:3.8": lang("python", "3.8.20", "997MB", V(4, 27, 63, 140), FULL),
    "python:3.12": lang("python", "3.12.7", "1.02GB", V(0, 4, 21, 96), FULL),
    "python:3.12-slim": lang("python", "3.12.7", "124MB", V(0, 0, 3, 19)),
    "python:3.12-alpine": lang("python", "3.12.7", "48.8MB", V(0, 0, 0, 1), ALPINE),
    "node:20": lang("node", "20.18.0", "1.1GB", V(0, 6, 25, 110), FULL),
    "node:20-slim": lang("node", "20.18.0", "203MB", V(0, 0, 3, 21)),
    "node:20-alpine": lang("node", "20.18.0", "135MB", V(0, 0, 1, 2), ALPINE),
    "node:22-alpine": lang("node", "22.11.0", "155MB", V(0, 0, 0, 2), ALPINE),
    "golang:1.23": lang("golang", "1.23.4", "838MB", V(0, 2, 19, 88), FULL),
    "golang:1.23-alpine": lang("golang", "1.23.4", "246MB", V(0, 0, 0, 2), ALPINE),
  };
  const aliases = {
    "nginx:latest": "nginx:1.27",
    "nginx:stable": "nginx:1.27",
    "nginx:mainline": "nginx:1.27",
    "nginx:alpine": "nginx:1.27-alpine",
    "nginx:stable-alpine": "nginx:1.27-alpine",
    "httpd:latest": "httpd:2.4",
    "redis:latest": "redis:7",
    "redis:alpine": "redis:7-alpine",
    "postgres:latest": "postgres:16",
    "postgres:alpine": "postgres:16-alpine",
    "mysql:latest": "mysql:8.4",
    "mysql:8": "mysql:8.4",
    "mariadb:latest": "mariadb:11",
    "busybox:latest": "busybox:1.36",
    "alpine:latest": "alpine:3.20",
    "alpine:3": "alpine:3.20",
    "ubuntu:latest": "ubuntu:24.04",
    "ubuntu:noble": "ubuntu:24.04",
    "ubuntu:jammy": "ubuntu:22.04",
    "debian:latest": "debian:12",
    "debian:bookworm": "debian:12",
    "debian:stable-slim": "debian:12-slim",
    "debian:bookworm-slim": "debian:12-slim",
    "nginxinc/nginx-unprivileged:latest": "nginxinc/nginx-unprivileged:1.27",
    "python:latest": "python:3.12",
    "python:3": "python:3.12",
    "python:slim": "python:3.12-slim",
    "python:3-slim": "python:3.12-slim",
    "python:alpine": "python:3.12-alpine",
    "node:latest": "node:20",
    "node:lts": "node:20",
    "node:slim": "node:20-slim",
    "node:alpine": "node:22-alpine",
    "node:lts-alpine": "node:20-alpine",
    "golang:latest": "golang:1.23",
    "golang:alpine": "golang:1.23-alpine",
    "curlimages/curl:latest": "curlimages/curl:8.10.1",
    "registry:latest": "registry:2",
    "registry:2.8": "registry:2",
    "registry:2.8.3": "registry:2",
  };

  /* Other versions that people ask for because a tutorial does: {repository: {version: [in full, newest patch]}}. Size and
   * system come from the version of the catalogue with the same variant (-slim, -alpine). */
  const OTHERS = {
    python: {
      "3.8": ["3.8.20", 20],
      "3.9": ["3.9.21", 25],
      "3.10": ["3.10.16", 19],
      "3.11": ["3.11.11", 14],
      "3.12": ["3.12.7", 12],
      "3.13": ["3.13.1", 11],
      "3.14": ["3.14.2", 2],
    },
    node: { 16: ["16.20.2", 20], 18: ["18.20.5", 20], 20: ["20.18.0", 19], 22: ["22.11.0", 21], 24: ["24.11.1", 12] },
    golang: { 1.21: ["1.21.13", 13], 1.22: ["1.22.10", 12], 1.23: ["1.23.4", 12], 1.24: ["1.24.1", 11] },
    nginx: {
      1.24: ["1.24.0", 0],
      1.25: ["1.25.5", 5],
      1.26: ["1.26.2", 3],
      1.27: ["1.27.2", 5],
      1.28: ["1.28.0", 1],
      1.29: ["1.29.4", 4],
    },
    httpd: { 2.4: ["2.4.62", 66] },
    redis: { 6: ["6.2.16", 2], 7: ["7.4.1", 4], 8: ["8.0.2", 4] },
    postgres: {
      13: ["13.16", 23],
      14: ["14.13", 20],
      15: ["15.8", 15],
      16: ["16.4", 11],
      17: ["17.2", 7],
    },
    mysql: { "5.7": ["5.7.44", 44], "8.0": ["8.0.40", 44], "8.4": ["8.4.3", 7], "9": ["9.1.0", 5] },
    mariadb: { 10.6: ["10.6.20", 24], 10.11: ["10.11.10", 15], 11: ["11.5.2", 8] },
    alpine: { 3.17: ["3.17.10", 10], 3.18: ["3.18.9", 12], 3.21: ["3.21.3", 5], 3.22: ["3.22.1", 2] },
    ubuntu: { 20.04: ["20.04", -1] },
    debian: { 11: ["11", 11], 13: ["13", 2] },
  };
  const SYSTEM_TAGS = { focal: "20.04", bullseye: "11", trixie: "13", noble: "24.04", jammy: "22.04", bookworm: "12" };
  // "3.12.7-slim-bookworm" → version, variant
  const VARIANT =
    /^(\d+(?:\.\d+){0,2})(-slim|-alpine)?(?:\d\.\d+|-slim|-perl|-(?:bookworm|bullseye|trixie|noble|jammy))*$/;
  const variantOf = (tag) => (VARIANT.exec(tag) || [])[2] || "";
  function other(catalog, p) {
    const known = OTHERS[p.name];
    if (p.host || !known) return null;
    const [, code, slim] = /^([a-z]+)(-slim)?$/.exec(p.tag) || [];
    const m = VARIANT.exec(
      /^(ubuntu|debian)$/.test(p.name) && code in SYSTEM_TAGS ? SYSTEM_TAGS[code] + (slim || "") : p.tag,
    );
    if (!m) return null;
    const [, asked, variant = ""] = m;
    const key = Object.keys(known).find((k) => asked === k || asked.startsWith(k + "."));
    const like = Object.keys(catalog).find((k) => k.startsWith(p.name + ":") && variantOf(k.split(":")[1]) === variant);
    if (!key || !like) return null;
    const [full, newest] = known[key];
    const rest = asked.slice(key.length + 1);
    if (rest && Number(rest.split(".")[0]) > newest) return null;
    const version =
      !rest || full.startsWith(asked + ".")
        ? full
        : asked.split(".").length < full.split(".").length
          ? asked + ".0"
          : asked;
    const meta = U.clone(catalog[like]);
    if (meta.version) meta.version = version;
    if (/^nginx\//.test(meta.server || "")) meta.server = `nginx/${version}`;
    if (/^(alpine|ubuntu|debian)$/.test(p.name)) meta.release = key;
    return meta;
  }

  IG.images = {
    baseCatalog() {
      const out = {};
      for (const [ref, meta] of Object.entries(base))
        out[ref] = Object.assign({ ref, vulns: V(0, 0, 0, 0) }, U.clone(meta));
      return out;
    },
    aliases,
    other,
    /** Is there a repository with this name, whatever the tag? */
    known(world, ref) {
      const p = IG.images.parse(ref);
      const name = (p.host ? p.host + "/" : "") + p.name;
      return Object.keys(world.catalog)
        .concat(Object.keys(aliases))
        .some((k) => k.slice(0, k.lastIndexOf(":")) === name);
    },
    // Parse "host/path/name:tag" into parts. Docker Hub library images have no host.
    parse(ref) {
      let r = String(ref || "").trim();
      let digest = null;
      if (r.includes("@")) [r, digest] = r.split("@");
      const slash = r.indexOf("/");
      let host = null;
      if (slash > 0 && /[.:]|^localhost$/.test(r.slice(0, slash))) {
        host = r.slice(0, slash);
        r = r.slice(slash + 1);
      }
      const colon = r.lastIndexOf(":");
      let name = r,
        tag = "latest";
      if (colon > 0) {
        name = r.slice(0, colon);
        tag = r.slice(colon + 1);
      }
      if (host === "docker.io") {
        host = null;
        name = name.replace(/^library\//, "");
      }
      return { host, name, tag, digest, short: `${name}:${tag}`, full: (host ? host + "/" : "") + `${name}:${tag}` };
    },
    id(ref) {
      return U.hex("img:" + ref, 12);
    },
    digest(ref) {
      return "sha256:" + U.hex("digest:" + ref, 64);
    },
    /** How many bytes come over the network when an image is pulled: the layers are packed. */
    packed(ref, meta) {
      const size = IG.docker.bytes((meta || {}).size || "120MB");
      return Math.round(size * (size < 1e7 ? 0.5 : 0.37)) + (U.hash("packed" + ref) % 99991);
    },
  };

  /* Runtime: decide whether a container built from `meta` starts, given env and platform. */
  IG.runtime = {
    // opts: env, command (words of its own), at (when it started), resolveHost, openshift, anyuid
    evaluate(meta, opts = {}) {
      const env = Object.assign({}, meta.env || {}, opts.env || {});
      // POSTGRES_PASSWORD_FILE=/run/secrets/db: the value is in a file
      if (opts.read)
        for (const k of Object.keys(env).filter((n) => /._FILE$/.test(n))) {
          const text = opts.read(env[k]);
          if (text && !env[k.slice(0, -5)]) env[k.slice(0, -5)] = text.trim();
        }
      const at = opts.at || IG.clock.now();
      const crash = (code, logs) => ({ ok: false, exitCode: code, logs, reason: "Error" });
      if (meta.kind === "tool" && !opts.command) {
        const logs = meta.prog === "hello" ? IG.inside.HELLO.replace(/\n$/, "").split("\n") : [];
        return { ok: false, completed: true, exitCode: 0, logs, reason: "Completed" };
      }
      if (meta.cmdMissing)
        return crash(2, [`python: can't open file '/app/${meta.cmdMissing}': [Errno 2] No such file or directory`]);
      if (meta.kind === "db" && IG.inside.programName(meta) === "postgres" && !opts.command)
        if (!env.POSTGRES_PASSWORD && env.POSTGRES_HOST_AUTH_METHOD !== "trust") return crash(1, NO_PG_PASSWORD);
      if (meta.prog === "mysql" && !opts.command) {
        const asks = ["ROOT_PASSWORD", "ALLOW_EMPTY_PASSWORD", "RANDOM_ROOT_PASSWORD"];
        const set = (k) => env["MYSQL_" + k] || (meta.maria && env["MARIADB_" + k]);
        if (!asks.some(set)) return crash(1, noMysqlPassword(meta, at));
      }
      for (const k of meta.requiresEnv || []) {
        if (!env[k] && k !== "POSTGRES_PASSWORD") {
          return crash(
            1,
            meta.missingEnvLog || [
              "Traceback (most recent call last):",
              `  File "/app/${meta.entry || "app.py"}", line 7, in <module>`,
              `    ${k.toLowerCase()} = os.environ["${k}"]`,
              "                 ~~~~~~~~~~^^^^^^^^^^^^",
              `KeyError: '${k}'`,
            ],
          );
        }
      }
      for (const k of meta.hostEnv || []) {
        if (env[k] && opts.resolveHost && !opts.resolveHost(env[k])) {
          return crash(1, [
            `${new Date(at).toISOString()} INFO starting ${meta.app || "app"}`,
            `psycopg.OperationalError: could not translate host name "${env[k]}" to address: Name or service not known`,
          ]);
        }
      }
      if (opts.openshift && meta.root && !opts.anyuid)
        return crash(
          1,
          (meta.rootFailLog || ["exec /entrypoint.sh: permission denied"]).map((l) =>
            l.replace(NOW, IG.strftime("%Y/%m/%d %T", at)),
          ),
        );
      const port = meta.portEnv && env[meta.portEnv] ? Number(env[meta.portEnv]) : meta.port;
      const logs = meta.startLogs ? meta.startLogs.slice() : defaultStart(meta, port, at, opts);
      return { ok: true, port, logs };
    },
    // HTTP response for a request that reached a running container.
    respond(meta, path, ctx = {}) {
      const p = (path || "/").split("?")[0];
      if (meta.prog === "whoami")
        return {
          status: 200,
          type: "text/plain",
          body: `Hostname: ${ctx.instance || "whoami"}\nIP: 127.0.0.1\nIP: ${ctx.ip || "172.17.0.2"}\nRemoteAddr: ${ctx.src || "172.17.0.1"}:51522\nGET ${path || "/"} HTTP/1.1\nHost: ${ctx.host || "localhost"}\nUser-Agent: curl/8.5.0\nAccept: */*\n`,
        };
      if (meta.prog === "registry") return { status: p === "/" || p === "/v2/" ? 200 : 404, body: "" };
      if (meta.kind === "web") {
        if (p === "/" || p === "/index.html") {
          return {
            status: 200,
            server: meta.server,
            body: meta.body || (/apache/i.test(meta.server || "") ? IG.inside.WORKS : IG.inside.PAGE),
          };
        }
        return {
          status: 404,
          server: meta.server,
          body: "<html>\n<head><title>404 Not Found</title></head>\n<body>\n<center><h1>404 Not Found</h1></center>\n</body>\n</html>",
        };
      }
      if (meta.kind === "app") {
        const name = meta.app || "app";
        if (p === "/health" || p === "/healthz" || p === "/readyz")
          return { status: 200, body: JSON.stringify({ status: "ok", service: name, instance: ctx.instance || name }) };
        if (p === "/")
          return {
            status: 200,
            body: JSON.stringify({
              service: name,
              version: meta.version || "1.0.0",
              instance: ctx.instance || name,
              message: meta.message || "hello from " + name,
            }),
          };
        return { status: 404, body: JSON.stringify({ error: "not found", path: p }) };
      }
      return null; // non-HTTP service
    },
  };

  const NO_PG_PASSWORD = [
    "Error: Database is uninitialized and superuser password is not specified.",
    "       You must specify POSTGRES_PASSWORD to a non-empty value for the",
    '       superuser. For example, "-e POSTGRES_PASSWORD=password" on "docker run".',
    "",
    '       You may also use "POSTGRES_HOST_AUTH_METHOD=trust" to allow all',
    "       connections without a password. This is *not* recommended.",
    "",
    '       See PostgreSQL documentation about "trust":',
    "       https://www.postgresql.org/docs/current/auth-trust.html",
  ];
  const mysqlLine = (at, kind, who, text) => `${IG.strftime("%F %T", at)}+00:00 [${kind}] [${who}]: ${text}`;
  const noMysqlPassword = (meta, at) => {
    const name = meta.maria ? "MARIADB" : "MYSQL";
    return [
      mysqlLine(
        at,
        "Note",
        "Entrypoint",
        `Entrypoint script for ${meta.maria ? "MariaDB" : "MySQL"} Server ${meta.version} started.`,
      ),
      mysqlLine(at, "ERROR", "Entrypoint", "Database is uninitialized and password option is not specified"),
      "    You need to specify one of the following as an environment variable:",
      `    - ${name}_ROOT_PASSWORD`,
      `    - ${name}_ALLOW_EMPTY${meta.maria ? "_ROOT" : ""}_PASSWORD`,
      `    - ${name}_RANDOM_ROOT_PASSWORD`,
    ];
  };
  // opts.again: the container has run before (its data is there); opts.kernel: of the machine it runs on
  function defaultStart(meta, port, at, opts = {}) {
    const prog = IG.inside.programName(meta);
    if (prog === "nginx") {
      const notice = (text) => `${IG.strftime("%Y/%m/%d %T", at)} [notice] 1#1: ${text}`;
      return [
        "/docker-entrypoint.sh: /docker-entrypoint.d/ is not empty, will attempt to perform configuration",
        "/docker-entrypoint.sh: Looking for shell scripts in /docker-entrypoint.d/",
        "/docker-entrypoint.sh: Launching /docker-entrypoint.d/10-listen-on-ipv6-by-default.sh",
        "10-listen-on-ipv6-by-default.sh: info: Getting the checksum of /etc/nginx/conf.d/default.conf",
        `10-listen-on-ipv6-by-default.sh: info: ${opts.again ? "IPv6 listen already enabled" : "Enabled listen on IPv6 in /etc/nginx/conf.d/default.conf"}`,
        "/docker-entrypoint.sh: Launching /docker-entrypoint.d/20-envsubst-on-templates.sh",
        "/docker-entrypoint.sh: Launching /docker-entrypoint.d/30-tune-worker-processes.sh",
        "/docker-entrypoint.sh: Configuration complete; ready for start up",
        notice('using the "epoll" event method'),
        notice(meta.server || "nginx/1.27.2"),
        notice(`OS: Linux ${opts.kernel || "5.15.0-1066-aws"}`),
        notice("start worker processes"),
        notice("start worker process 29"),
        notice("start worker process 30"),
      ];
    }
    if (prog === "httpd") {
      const t = `${IG.strftime("%a %b %d %T", at)}.482913 ${new Date(at).getUTCFullYear()}`;
      return [
        "AH00558: httpd: Could not reliably determine the server's fully qualified domain name, using 172.17.0.2. Set the 'ServerName' directive globally to suppress this message",
        `[${t}] [mpm_event:notice] [pid 1:tid 1] AH00489: ${meta.server || "Apache/2.4.62"} (Unix) configured -- resuming normal operations`,
        `[${t}] [core:notice] [pid 1:tid 1] AH00094: Command line: 'httpd -D FOREGROUND'`,
      ];
    }
    if (prog === "redis") {
      const line = (who, mark, text) => `1:${who} ${IG.strftime("%d %b %Y %T", at)}.017 ${mark} ${text}`;
      return [
        line("C", "*", "oO0OoO0OoO0Oo Redis is starting oO0OoO0OoO0Oo"),
        line(
          "C",
          "*",
          `Redis version=${meta.version || "7.4.1"}, bits=64, commit=00000000, modified=0, pid=1, just started`,
        ),
        line(
          "C",
          "#",
          "Warning: no config file specified, using the default config. In order to specify a config file use redis-server /path/to/redis.conf",
        ),
        line("M", "*", `Running mode=standalone, port=${port}.`),
        line("M", "*", "Server initialized"),
        line("M", "*", "Ready to accept connections tcp"),
      ];
    }
    if (prog === "postgres") {
      const log = (text, pid = 1) => `${IG.strftime("%F %T", at)}.214 UTC [${pid}] LOG:  ${text}`;
      const v = meta.version || "16.4";
      return (
        opts.again
          ? ["", "PostgreSQL Database directory appears to contain a database; Skipping initialization", ""]
          : [
              'The files belonging to this database system will be owned by user "postgres".',
              "This user must also own the server process.",
              "",
              'The database cluster will be initialized with locale "en_US.utf8".',
              'The default database encoding has accordingly been set to "UTF8".',
              'The default text search configuration will be set to "english".',
              "",
              "Data page checksums are disabled.",
              "",
              "fixing permissions on existing directory /var/lib/postgresql/data ... ok",
              "creating subdirectories ... ok",
              "selecting dynamic shared memory implementation ... posix",
              "selecting default max_connections ... 100",
              "selecting default shared_buffers ... 128MB",
              "selecting default time zone ... Etc/UTC",
              "creating configuration files ... ok",
              "running bootstrap script ... ok",
              "performing post-bootstrap initialization ... ok",
              "syncing data to disk ... ok",
              "",
              "",
              "Success. You can now start the database server using:",
              "",
              "    pg_ctl -D /var/lib/postgresql/data -l logfile start",
              "",
              'initdb: warning: enabling "trust" authentication for local connections',
              "initdb: hint: You can change this by editing pg_hba.conf or using the option -A, or --auth-local and --auth-host, the next time you run initdb.",
              `waiting for server to start....${log(`starting PostgreSQL ${v} (Debian ${v}-1.pgdg120+2) on x86_64-pc-linux-gnu, compiled by gcc (Debian 12.2.0-14) 12.2.0, 64-bit`, 48)}`,
              log('listening on Unix socket "/var/run/postgresql/.s.PGSQL.5432"', 48),
              log("database system is ready to accept connections", 48),
              " done",
              "server started",
              "/usr/local/bin/docker-entrypoint.sh: ignoring /docker-entrypoint-initdb.d/*",
              "",
              `waiting for server to shut down....${log("received fast shutdown request", 48)}`,
              log("aborting any active transactions", 48),
              log("shutting down", 49),
              log("database system is shut down", 48),
              " done",
              "server stopped",
              "",
              "PostgreSQL init process complete; ready for start up.",
              "",
            ]
      ).concat(
        log(
          `starting PostgreSQL ${v} (Debian ${v}-1.pgdg120+2) on x86_64-pc-linux-gnu, compiled by gcc (Debian 12.2.0-14) 12.2.0, 64-bit`,
        ),
        log(`listening on IPv4 address "0.0.0.0", port ${port}`),
        log(`listening on IPv6 address "::", port ${port}`),
        log(`listening on Unix socket "/var/run/postgresql/.s.PGSQL.${port}"`),
        log("database system is ready to accept connections"),
      );
    }
    if (prog === "mysql") {
      const name = meta.maria ? "MariaDB" : "MySQL";
      return [
        mysqlLine(at, "Note", "Entrypoint", `Entrypoint script for ${name} Server ${meta.version} started.`),
      ].concat(
        opts.again
          ? []
          : [
              mysqlLine(at, "Note", "Entrypoint", "Initializing database files"),
              mysqlLine(at, "Note", "Entrypoint", `${name} init process done. Ready for start up.`),
            ],
        `${new Date(at).toISOString()} 0 [System] [MY-010931] [Server] /usr/sbin/mysqld: ready for connections. Version: '${meta.version}'  socket: '/var/run/mysqld/mysqld.sock'  port: ${port}  MySQL Community Server - GPL.`,
      );
    }
    if (prog === "registry") return IG.registry.startLogs(meta, port, at);
    if (prog === "whoami") return [`${IG.strftime("%Y/%m/%d %T", at)} Starting up on port ${port}`];
    if (meta.kind === "app")
      return [`INFO  starting ${meta.app || "app"} ${meta.version || ""}`.trim(), `INFO  listening on 0.0.0.0:${port}`];
    return [];
  }
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
