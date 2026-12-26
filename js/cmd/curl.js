/* curl and wget (GNU's, and the small one of busybox): requests to the servers of the lab, with the headers that go
 * out and come back. IG.httpHead writes the head of an answer the way its server does. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const VFS = IG.VFS;
  const C = IG.commands;
  const words = (text) => text.split(/\s+/).filter(Boolean);
  const failed = (stderr, code) => ({ stdout: "", stderr, code });
  /** The length of a text in bytes. */
  const bytes = (text) => {
    let n = 0;
    for (const c of String(text)) {
      const code = c.codePointAt(0);
      n += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    }
    return n;
  };

  /* ================================================================ the head of an answer */
  const REASON = {
    200: "OK",
    201: "Created",
    202: "Accepted",
    204: "No Content",
    206: "Partial Content",
    301: "Moved Permanently",
    302: "Found",
    303: "See Other",
    304: "Not Modified",
    307: "Temporary Redirect",
    308: "Permanent Redirect",
    400: "Bad Request",
    401: "Unauthorized",
    403: "Forbidden",
    404: "Not Found",
    405: "Method Not Allowed",
    408: "Request Timeout",
    409: "Conflict",
    410: "Gone",
    411: "Length Required",
    413: "Request Entity Too Large",
    415: "Unsupported Media Type",
    418: "I'm a teapot",
    422: "Unprocessable Entity",
    429: "Too Many Requests",
    500: "Internal Server Error",
    501: "Not Implemented",
    502: "Bad Gateway",
    503: "Service Unavailable",
    504: "Gateway Timeout",
  };
  // who writes which headers in which order; "-" where the headers of the program itself go
  /** @type {any[]} */
  const ORDER = [
    [
      /^nginx/,
      "Server Date Content-Type Content-Length Location Last-Modified Connection=keep-alive - ETag Accept-Ranges",
    ],
    [/^Apache/, "Date Server Last-Modified ETag Accept-Ranges - Content-Length Location Content-Type"],
    [/^Werkzeug/, "Server Date Content-Type Content-Length Location - Connection=close"],
    [/^gunicorn/, "Server Date Connection=close Content-Type Content-Length Location -"],
    [/^SimpleHTTP/, "Server Date Content-type Content-Length Last-Modified -"],
    [/^BaseHTTP/, "Server Date -"], // the program sends the rest itself
    [/^uvicorn/, "date server content-length content-type location -"],
    [/^whoami|^go/, "- Location Date Content-Length Content-Type"],
    [/./, "Server Date Content-Type Content-Length Location Connection=keep-alive -"],
  ];
  const guess = (body) =>
    /^\s*[{[]/.test(body)
      ? "application/json"
      : /^<\?xml/.test(body)
        ? "application/xml"
        : /^\s*<(!doctype|html)/i.test(body)
          ? "text/html; charset=utf-8"
          : "text/plain; charset=utf-8";
  const typeOf = (r) => {
    const own = Object.entries(r.headers || {}).find(([n]) => /^content-type$/i.test(n));
    return own ? own[1] : r.type || guess(r.body || "");
  };
  const lengthOf = (r) => (r.length === undefined ? bytes(r.body || "") : r.length);
  /** The headers of an answer in the order in which its server sends them: [[name, value], …]. */
  function headersOf(r, now) {
    const server = r.server || "";
    const [, order] = ORDER.find(([re]) => re.test(server || "-"));
    const names = order.split(" ").map((x) => x.split("=")[0].toLowerCase());
    const own = Object.entries(r.headers || {}).flatMap(([n, v]) => [].concat(v).map((x) => [n, x]));
    const mine = (name) => own.find(([n]) => n.toLowerCase() === name.toLowerCase());
    const http = (at) => new Date(at).toUTCString();
    // Node.js sends what the program has set, in that order, and adds what is missing
    if (server === "node") {
      const last = own.filter(([n]) => /^transfer-encoding$/i.test(n));
      return own
        .filter((x) => !last.includes(x))
        .concat(
          mine("date") ? [] : [["Date", http(now)]],
          mine("connection")
            ? []
            : [
                ["Connection", "keep-alive"],
                ["Keep-Alive", "timeout=5"],
              ],
          mine("content-length") || mine("transfer-encoding") || r.length === null
            ? []
            : [["Content-Length", String(lengthOf(r))]],
          last,
        );
    }
    const values = {
      "server": /^(node|go|whoami)/.test(server) ? "" : server,
      "date": http(now),
      "content-type": r.status === 204 || r.status === 304 ? "" : typeOf(r),
      "content-length": r.status === 204 || r.status === 304 ? "" : String(lengthOf(r)),
      "location": r.location || "",
      "last-modified": r.modified ? http(r.modified) : "",
      "etag": r.modified ? `"${Math.floor(r.modified / 1000).toString(16)}-${lengthOf(r).toString(16)}"` : "",
      "accept-ranges": r.modified ? "bytes" : "",
    };
    return order.split(" ").flatMap((x) => {
      if (x === "-") return own.filter(([n]) => !names.includes(n.toLowerCase())).map(([n, v]) => [n, String(v)]);
      const [, name, fixed] = /^([^=]+)=?(.*)$/.exec(x);
      const value = mine(name) ? String(mine(name)[1]) : fixed || values[name.toLowerCase()];
      return value ? [[name, value]] : [];
    });
  }
  /** The head of an answer as text, with the empty line after it. */
  IG.httpHead = (r, now) => {
    const server = r.server || "";
    const reason = r.status === 302 && /^nginx/.test(server) ? "Moved Temporarily" : REASON[r.status] || "";
    const line = /^(Werkzeug|gunicorn)/.test(server) ? reason.toUpperCase() : reason;
    return (
      `HTTP/${/^(Simple|Base)HTTP/.test(server) ? "1.0" : "1.1"} ${r.status} ${line}\n` +
      headersOf(r, now)
        .map(([n, v]) => `${n}: ${v}\n`)
        .join("") +
      "\n"
    );
  };
  Object.assign(IG.httpHead, { headersOf, typeOf, reason: (code) => REASON[code] || "", bytes });

  /* ================================================================ curl */
  const versionOf = (ctx) => {
    const { host: h, inside } = ctx;
    if (inside && inside.inside.image.meta.runtime === "curl") return inside.inside.image.meta.version || "8.11.0";
    if (inside && inside.system.name === "Alpine") return "8.12.1";
    if (h.os === "rhel") return "7.76.1";
    const release = (/^VERSION_ID="?([\d.]+)/m.exec(h.vfs.read("/etc/os-release") || "") || [])[1];
    return (
      { 22.04: "7.81.0", 24.04: "8.5.0", 20.04: "7.68.0", 12: "7.88.1", 11: "7.74.0", 13: "8.14.1" }[release] ||
      "7.88.1"
    );
  };
  const older = (version, than) => {
    const [a, b] = [version, than].map((v) => v.split(".").map(Number));
    return a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
  };
  const SHORT = Object.fromEntries(
    words(`a=append A=user-agent: b=cookie: B=use-ascii c=cookie-jar: C=continue-at: d=data: D=dump-header: e=referer:
      E=cert: f=fail F=form: g=globoff G=get h=help H=header: i=include I=head J=remote-header-name k=insecure
      K=config: L=location m=max-time: M=manual n=netrc N=no-buffer o=output: O=remote-name q=disable r=range:
      R=remote-time s=silent S=show-error T=upload-file: u=user: U=proxy-user: v=verbose V=version w=write-out:
      x=proxy: X=request: y=speed-time: Y=speed-limit: z=time-cond: Z=parallel 0=http1.0 1=tlsv1 4=ipv4 6=ipv6
      #=progress-bar p=proxytunnel j=junk-session-cookies l=list-only`).map((x) => {
      const [k, name] = [x[0], x.slice(2)];
      return [k, name];
    }),
  );
  const LONG = new Set(
    Object.values(SHORT).concat(
      words(`url: data-ascii: data-raw: data-binary: data-urlencode: json: form-string: connect-timeout: cacert:
      capath: key: resolve: connect-to: retry: retry-delay: retry-max-time: max-redirs: limit-rate: noproxy:
      unix-socket: interface: ciphers: tls-max: tls13-ciphers: proto: proto-default: proto-redir: output-dir: stderr:
      trace: trace-ascii: cert-type: key-type: pass: oauth2-bearer: aws-sigv4: local-port: keepalive-time: dns-servers:
      request-target: max-filesize: socks5: socks5-hostname: rate: variable: compressed fail-with-body fail-early
      http1.1 http2 http3 http2-prior-knowledge raw retry-connrefused retry-all-errors progress-meter
      location-trusted create-dirs post301 post302 post303 tlsv1.0 tlsv1.1 tlsv1.2 tlsv1.3 ssl-reqd styled-output
      path-as-is anyauth basic digest ntlm negotiate tcp-nodelay trace-time parallel-immediate remote-name-all
      keepalive buffer remove-on-error suppress-connect-headers sessionid ca-native`),
    ),
  );
  const MORE = "curl: try 'curl --help' or 'curl --manual' for more information\n";
  const HELP = `Usage: curl [options...] <url>
 -d, --data <data>          HTTP POST data
 -f, --fail                 Fail fast with no output on HTTP errors
 -h, --help <category>      Get help for commands
 -i, --include              Include protocol response headers in the output
 -o, --output <file>        Write to file instead of stdout
 -O, --remote-name          Write output to a file named as the remote file
 -s, --silent               Silent mode
 -T, --upload-file <file>   Transfer local FILE to destination
 -u, --user <user:password> Server user and password
 -A, --user-agent <name>    Send User-Agent <name> to server
 -v, --verbose              Make the operation more talkative
 -V, --version              Show version number and quit

This is not the full help, this menu is stripped into categories.
Use "--help category" to get an overview of all categories.
For all options use the manual or "--help all".
`;
  /** Reads the command line: {set: {long name: its values}, body: [[kind, text]], urls} or {error}. */
  function options(argv, version) {
    const set = {};
    const body = [];
    const urls = [];
    const bad = (a, why) => ({ error: `curl: option ${a}: ${why}\n${MORE}` });
    const known = (name) => !(name === "json" && older(version, "7.82"));
    let i = 0;
    const take = (name, a, attached) => {
      const wants = name.endsWith(":");
      const key = wants ? name.slice(0, -1) : name;
      if (!wants) return void (set[key] = true);
      const value = attached || argv[++i];
      if (value === undefined) return bad(a, "requires parameter");
      if (/^(data|json|form)/.test(key)) body.push([key, value]);
      else if (key === "url") urls.push(value);
      else (set[key] = set[key] || []).push(value);
      return null;
    };
    for (; i < argv.length; i++) {
      const a = argv[i];
      if (a[0] !== "-" || a === "-") urls.push(a);
      else if (a.startsWith("--")) {
        const off = /^--no-/.test(a) && LONG.has(a.slice(5));
        const all = [...LONG].filter((n) => n.replace(/:$/, "").startsWith(a.slice(2)) && known(n.replace(/:$/, "")));
        const name = all.find((n) => n.replace(/:$/, "") === a.slice(2)) || (all.length === 1 ? all[0] : "");
        if (off) set[a.slice(5)] = false;
        else if (!name) return bad(a, all.length > 1 ? "is ambiguous" : "is unknown");
        else {
          const e = take(name, a, "");
          if (e) return e;
        }
      } else
        for (let k = 1; k < a.length; k++) {
          const name = SHORT[a[k]];
          if (!name) return bad("-" + a[k], "is unknown");
          const rest = name.endsWith(":") ? a.slice(k + 1) : "";
          const e = take(name, "-" + a[k], rest);
          if (e) return e;
          if (name.endsWith(":")) break;
        }
    }
    return { set, body, urls };
  }
  /** {a,b} and [1-3] in an address: every address that it stands for, or {error}. */
  function spread(url) {
    const bad = (what, at) => ({
      error: `curl: (3) ${what} in URL position ${at + 1}:\n${url}\n${" ".repeat(at)}^\n`,
    });
    let out = [""];
    let at = 0;
    const add = (list) => (out = out.flatMap((u) => list.map((x) => u + x)).slice(0, 100));
    while (at < url.length) {
      const c = url[at];
      if (c === "{") {
        const end = url.indexOf("}", at);
        if (end < 0 || url.slice(at + 1, end).includes("{")) return bad("unmatched brace", at);
        add(url.slice(at + 1, end).split(","));
        at = end + 1;
      } else if (c === "}") return bad("unmatched close brace/bracket", at);
      else if (c === "[" && !/^\[[\da-f]*:[\da-f:.]*\]/i.test(url.slice(at))) {
        const m = /^\[(\d+)-(\d+)(?::(\d+))?\]|^\[([a-z])-([a-z])\]/i.exec(url.slice(at));
        if (!m) return bad("bad range", at);
        const list = [];
        if (m[1])
          for (let n = Number(m[1]); n <= Number(m[2]) && list.length < 100; n += Number(m[3] || 1) || 1)
            list.push(String(n).padStart(m[1].length, "0"));
        else for (let n = m[4].charCodeAt(0); n <= m[5].charCodeAt(0); n++) list.push(String.fromCharCode(n));
        add(list);
        at += m[0].length;
      } else {
        add([c]);
        at++;
      }
    }
    return { urls: out };
  }
  const split = (url) => {
    const m =
      /^(?:([a-z][a-z\d+.-]*):\/\/)?(?:([^/@?#]*)@)?(\[[^\]]*\]|[^/:?#]*)(?::(\d+))?([/?][^#]*)?/i.exec(url) || [];
    const scheme = (m[1] || "http").toLowerCase();
    return {
      scheme,
      user: m[2] || "",
      name: m[3] || "",
      typed: m[4] || "",
      port: Number(m[4] || { https: 443, http: 80 }[scheme] || 0),
      path: (m[5] || "/").replace(/^\?/, "/?"),
    };
  };
  /** Where a Location header leads. */
  function follow(url, to) {
    if (/^[a-z][a-z\d+.-]*:\/\//i.test(to)) return to;
    const { scheme, name, typed, path } = split(url);
    const top = `${scheme}://${name}${typed ? ":" + typed : ""}`;
    if (to.startsWith("//")) return `${scheme}:${to}`;
    return top + (to.startsWith("/") ? to : path.replace(/[?].*$/, "").replace(/[^/]*$/, "") + to);
  }

  /* what -d, --json, -F make of their values: {text, type} or {error} */
  function bodyOf(ctx, parts, version) {
    const read = (name) => {
      if (name === "-") return ctx.stdin;
      const p = ctx.resolve(name);
      return ctx.vfs.isFile(p) && ctx.shell.canRead(p) ? ctx.vfs.read(p) || "" : null;
    };
    const code = (t) =>
      encodeURIComponent(t).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
    if (parts.some(([kind]) => /^form/.test(kind))) {
      const mark = `------------------------${U.hex("form" + ctx.world.now(), 16)}`;
      let text = "";
      for (const [kind, value] of parts) {
        const eq = value.indexOf("=");
        if (eq < 0) return { error: `curl: (26) Failed to open/read local data from file/application\n`, code: 26 };
        const name = value.slice(0, eq);
        const [given, ...more] =
          kind === "form-string" ? [value.slice(eq + 1)] : value.slice(eq + 1).split(/;(?=type=|filename=)/);
        const extra = Object.fromEntries(more.map((m) => m.split("=")));
        const file = kind === "form" && /^[@<]/.test(given) ? given.slice(1) : "";
        const data = file ? read(file) : given;
        if (data === null)
          return { error: `curl: (26) Failed to open/read local data from file/application\n`, code: 26 };
        const type =
          extra.type ||
          (given[0] === "@" && file
            ? { txt: "text/plain", json: "application/json", html: "text/html", png: "image/png", jpg: "image/jpeg" }[
                (/\.(\w+)$/.exec(file) || [])[1]
              ] || "application/octet-stream"
            : "");
        text += `--${mark}\r\nContent-Disposition: form-data; name="${name}"${given[0] === "@" && file ? `; filename="${extra.filename || VFS.base(file)}"` : ""}\r\n${type ? `Content-Type: ${type}\r\n` : ""}\r\n${data}\r\n`;
      }
      return { text: `${text}--${mark}--\r\n`, type: `multipart/form-data; boundary=${mark}` };
    }
    let text = null;
    let warning = "";
    let json = false;
    for (const [kind, value] of parts) {
      let one = value;
      const file = kind !== "data-raw" && value[0] === "@" ? value.slice(1) : "";
      if (kind === "data-urlencode") {
        const m = /^([^=@]*)([=@])([^]*)$/.exec(value);
        const from = m && m[2] === "@" ? read(m[3]) : null;
        const data = !m ? value : m[2] === "@" ? from : m[3];
        one = `${m && m[1] ? m[1] + "=" : ""}${code(data || "")}`;
      } else if (file) {
        one = read(file);
        if (one === null) {
          if (!older(version, "7.86"))
            return {
              error: `curl: option ${kind === "data" ? "-d" : "--" + kind}: error encountered when reading a file\n${MORE}`,
              code: 26,
            };
          warning += `Warning: Couldn't read data from file "${file}", this makes an empty \nWarning: POST.\n`;
          one = "";
        } else if (/^data(-ascii)?$/.test(kind)) one = one.replace(/[\r\n]/g, "");
      }
      if (kind === "json") json = true;
      text = text === null ? one : text + (kind === "json" ? "" : "&") + one;
    }
    return { text, json, warning, type: json ? "application/json" : "application/x-www-form-urlencoded" };
  }

  const METER =
    "  % Total    % Received % Xferd  Average Speed   Time    Time     Time  Current\n                                 Dload  Upload   Total   Spent    Left  Speed\n";
  const meter = (got, sent, seed) => {
    const speed = (n) => (n ? 90000 + ((n * 37 + U.hash(seed)) % 90000) : 0);
    const col = (n, w) => (n >= 1e5 ? `${Math.round(n / 1024)}k` : String(n)).padStart(w);
    const all = got + sent;
    return `${col(all ? 100 : 0, 3)} ${col(all, 5)}  ${col(got || !all ? (all ? 100 : 0) : 0, 3)} ${col(got, 5)}  ${col(sent ? 100 : 0, 3)} ${col(sent, 5)}  ${col(speed(got), 5)}  ${col(speed(sent), 5)} --:--:-- --:--:-- --:--:-- ${col(speed(all), 5)}\n`;
  };

  function curl(argv, ctx) {
    const version = versionOf(ctx);
    const { set, body: parts, urls: asked, error } = options(argv, version);
    if (error)
      return failed(
        error +
          (argv.includes("--json")
            ? IG.t("ℹ --json は curl 7.82 からの機能です。-H 'Content-Type: application/json' -d を使います。") + "\n"
            : ""),
        2,
      );
    const one = (name) => (set[name] ? set[name][set[name].length - 1] : undefined);
    if (set.help) return { stdout: HELP, stderr: "", code: 0 };
    if (set.version)
      return {
        stdout: `curl ${version} (x86_64-pc-linux-gnu) libcurl/${version} OpenSSL/3.0.2 zlib/1.2.11 brotli/1.0.9 zstd/1.4.8 libidn2/2.3.2 libpsl/0.21.0 (+libidn2/2.3.2) libssh/0.9.6/openssl/zlib nghttp2/1.43.0 librtmp/2.3 OpenLDAP/2.5.18\nRelease-Date: ${{ "7.81.0": "2022-01-05", "8.5.0": "2023-12-06", "7.88.1": "2023-02-20", "7.76.1": "2021-04-14" }[version] || "2024-11-06"}\nProtocols: dict file ftp ftps gopher gophers http https imap imaps ldap ldaps mqtt pop3 pop3s rtmp rtsp scp sftp smb smbs smtp smtps telnet tftp \nFeatures: alt-svc AsynchDNS brotli GSS-API HSTS HTTP2 HTTPS-proxy IDN IPv6 Kerberos Largefile libz NTLM NTLM_WB PSL SPNEGO SSL TLS-SRP UnixSockets zstd\n`,
        stderr: "",
        code: 0,
      };
    if (!asked.length) return failed(older(version, "7.84") ? MORE : "curl: (2) no URL specified\n" + MORE, 2);
    const urls = [];
    for (const u of asked) {
      const r = set.globoff ? { urls: [u] } : spread(u);
      if (r.error) return failed(r.error, 3);
      urls.push(...r.urls);
    }
    const sent = bodyOf(ctx, parts, version);
    if (sent.error) return failed(sent.error, sent.code);
    if (sent.warning && !set.silent) ctx.err(sent.warning);
    let code = 0;
    urls.forEach((u, i) => {
      code = transfer(ctx, { set, one, sent, version, output: (set.output || [])[i], many: urls.length > 1 }, u);
    });
    return { stdout: "", stderr: "", code };
  }

  /** One address: writes what comes to where it belongs, returns the exit code. */
  function transfer(ctx, o, typed) {
    const { set, one, sent, version } = o;
    const { world } = ctx;
    const quiet = !!set.silent;
    const loud = !quiet || !!set["show-error"];
    const terminal = (fd) => !!(ctx.io && ctx.io.fd[fd] && ctx.io.fd[fd].term);
    let url = typed;
    let text = sent.text;
    if (set.get && text !== null && text !== undefined) {
      url += (/\?/.test(url) ? "&" : "?") + text;
      text = null;
    }
    const put = one("upload-file");
    if (put !== undefined) {
      const p = ctx.resolve(put);
      if (put !== "-" && !ctx.vfs.isFile(p)) {
        ctx.err(`curl: Can't open '${put}'!\n${MORE}`);
        return 26;
      }
      text = put === "-" ? ctx.stdin : ctx.vfs.read(p) || "";
      if (/\/$/.test(url)) url += VFS.base(put);
    }
    const hasBody = text !== null && text !== undefined;
    const method = one("request") || (set.head ? "HEAD" : put !== undefined ? "PUT" : hasBody ? "POST" : "GET");

    /* ---- where the answer goes */
    let file = o.output;
    if (file === undefined && (set["remote-name"] || set["remote-name-all"])) {
      file = VFS.base(split(url).path.split("?")[0]) || "";
      if (!file || split(url).path.split("?")[0].endsWith("/")) {
        ctx.err(`curl: Remote file name has no length!\n${MORE}`);
        return 23;
      }
    }
    if (file === "-") file = undefined;
    if (file !== undefined && one("output-dir")) file = `${one("output-dir").replace(/\/$/, "")}/${file}`;
    const shows = !quiet && set["progress-meter"] !== false && !(file === undefined && terminal(1));
    const showMeter = (got, up) => {
      if (!shows) return;
      if (set["progress-bar"]) ctx.err(`${"#".repeat(72)} 100.0%\n`);
      else ctx.err(meter(got, up, typed));
    };
    if (shows && !set["progress-bar"]) ctx.err(METER);

    /* ---- the request */
    const at = split(url);
    const lost = (msg, code) => {
      if (shows && !set["progress-bar"]) ctx.err(meter(0, 0, typed));
      if (loud) ctx.err(`curl: (${code}) ${msg}\n`);
      else if (terminal(2))
        ctx.err(IG.t(`ℹ curl が失敗しました（exit {0}）。-s を外すとエラー内容が表示されます。\n`, { 0: code }));
      return code;
    };
    const finish = (r, info) => {
      if (one("write-out") !== undefined) writeOut(ctx, one("write-out"), r, info);
    };
    if (at.scheme === "file") {
      const p = ctx.resolve(at.path);
      if (!ctx.vfs.isFile(p) || !ctx.shell.canRead(p)) return lost(`Couldn't open file ${at.path}`, 37);
      return store({ status: 200, body: ctx.vfs.read(p) || "" }, "");
    }
    if (at.scheme === "telnet") {
      const to = world.peer(at.name, at.port || 23, ctx.from);
      if (to.why === "name") return lost(`Could not resolve host: ${at.name}`, 6);
      if (to.why) return lost(`Failed to connect to ${at.name} port ${at.port} after 0 ms: ${refused()}`, 7);
      if (set.verbose)
        ctx.err(`*   Trying ${to.ip}:${at.port}...\n* Connected to ${at.name} (${to.ip}) port ${at.port} (#0)\n`);
      ctx.err(IG.t("ℹ {0} は終わらないプログラムなので、ここで Ctrl+C を押した扱いにしました。\n", { 0: "curl" }));
      return 130;
    }
    if (!/^https?$/.test(at.scheme))
      return lost(
        older(version, "7.88")
          ? `Protocol "${at.scheme}" not supported or disabled in libcurl`
          : `Protocol "${at.scheme}" not supported`,
        1,
      );
    if (!at.name) return lost("URL using bad/illegal format or missing URL", 3);
    function refused() {
      return older(version, "7.86") ? "Connection refused" : "Couldn't connect to server";
    }
    const proxy = one("proxy");
    if (proxy) {
      const p = split(/:\/\//.test(proxy) ? proxy : "http://" + proxy);
      const to = world.peer(p.name, Number(p.typed || 1080), ctx.from);
      if (to.why === "name") return lost(`Could not resolve proxy: ${p.name}`, 5);
      if (to.why) return lost(`Failed to connect to ${p.name} port ${p.typed || 1080} after 0 ms: ${refused()}`, 7);
    }
    const own = []; // -H, in the order given
    const cut = [];
    for (const h of (set.header || []).flatMap((x) =>
      x[0] === "@" ? (ctx.vfs.read(ctx.resolve(x.slice(1))) || "").split("\n").filter(Boolean) : [x],
    )) {
      const m = /^([^:;]+)([:;])\s*([^]*)$/.exec(h);
      if (!m) continue;
      if (m[2] === ":" && !m[3]) cut.push(m[1].toLowerCase());
      else own.push([m[1], m[2] === ";" ? "" : m[3].trimEnd()]);
    }
    const jar = one("cookie");
    const cookies =
      jar === undefined
        ? ""
        : jar.includes("=")
          ? jar
          : (ctx.vfs.read(ctx.resolve(jar)) || "")
              .split("\n")
              .map((l) => l.replace(/^#HttpOnly_/, "").split("\t"))
              .filter((c) => c.length >= 7 && c[0][0] !== "#")
              .map((c) => `${c[5]}=${c[6]}`)
              .join("; ");
    const kept = {}; // cookies that came with an answer on the way
    const account = one("user") || at.user;
    const agent = one("user-agent") === undefined ? `curl/${version}` : one("user-agent");
    const request = (to, verb, data) => {
      const p = split(to);
      const given = (name) => own.some(([n]) => n.toLowerCase() === name) || cut.includes(name);
      const list = [];
      const add = (name, value) => value !== "" && !given(name.toLowerCase()) && list.push([name, value]);
      add("Host", p.name + (p.typed && !(p.scheme === "http" && p.typed === "80") ? ":" + p.typed : ""));
      if (account) add("Authorization", "Basic " + U.b64(account.includes(":") ? account : account + ":"));
      if (one("oauth2-bearer")) add("Authorization", "Bearer " + one("oauth2-bearer"));
      if (one("range")) add("Range", "bytes=" + one("range"));
      add("User-Agent", agent);
      add("Accept", sent.json ? "application/json" : "*/*");
      if (set.compressed) add("Accept-Encoding", "deflate, gzip, br, zstd");
      add("Referer", one("referer") || "");
      const more = Object.entries(kept).map(([k, v]) => `${k}=${v}`);
      add("Cookie", [cookies].concat(more).filter(Boolean).join("; "));
      list.push(...own);
      if (data !== null) {
        add("Content-Length", String(bytes(data)));
        if (put === undefined) add("Content-Type", sent.type);
      }
      const headers = Object.fromEntries(list.filter(([n]) => !/^(user-agent|content-length)$/i.test(n)));
      const named = own.find(([n]) => n.toLowerCase() === "host");
      if (!named) delete headers.Host;
      const agents = list.filter(([n]) => /^user-agent$/i.test(n)).map(([, v]) => v);
      const pinned = (set.resolve || [])
        .map((x) => x.replace(/^\+/, "").split(":"))
        .find((x) => x[0] === p.name && Number(x[1]) === p.port);
      const peer = pinned && Object.values(world.hosts).some((h) => h.ip === pinned[2]);
      return {
        p,
        lines: [`${verb} ${p.path} HTTP/1.1`].concat(list.map(([n, v]) => `${n}: ${v}`)),
        ip: pinned ? pinned[2] : /^[\d.]+$/.test(p.name) ? p.name : world.resolveName(p.name, ctx.from) || p.name,
        send: () =>
          world.http(`${p.scheme}://${peer ? pinned[2] : p.name}:${p.port}${p.path}`, ctx.from, {
            method: verb,
            body: data === null ? "" : data,
            agent: agents[agents.length - 1] || "-",
            file: put !== undefined,
            headers: peer && !named ? Object.assign({ Host: p.name }, headers) : headers,
          }),
      };
    };
    const talk = (r, q) => {
      if (!set.verbose) return;
      const { p, ip, lines } = q;
      if (r.error && /\(6\)/.test(r.error))
        return void ctx.err(`* Could not resolve host: ${p.name}\n* Closing connection 0\n`);
      let t = `*   Trying ${ip}:${p.port}...\n`;
      if (r.error && /\((7|28)\)/.test(r.error)) {
        const why = r.error.replace(/^curl: \(\d+\) /, "").replace(/Couldn't connect to server/, refused());
        t += `* ${/Timeout/.test(why) ? "Connection timed out" : `connect to ${ip} port ${p.port} failed: Connection refused`}\n* ${why}\n* Closing connection 0\n`;
        return void ctx.err(t);
      }
      t += `* Connected to ${p.name} (${ip}) port ${p.port} (#0)\n`;
      if (p.scheme === "https" && !r.error)
        t += `* ALPN, offering h2\n* ALPN, offering http/1.1\n${set.insecure ? "" : "*  CAfile: /etc/ssl/certs/ca-certificates.crt\n*  CApath: /etc/ssl/certs\n"}* TLSv1.3 (OUT), TLS handshake, Client hello (1):\n* TLSv1.3 (IN), TLS handshake, Server hello (2):\n* TLSv1.3 (IN), TLS handshake, Certificate (11):\n* TLSv1.3 (IN), TLS handshake, Finished (20):\n* TLSv1.3 (OUT), TLS handshake, Finished (20):\n* SSL connection using TLSv1.3 / TLS_AES_256_GCM_SHA384\n* ALPN, server accepted to use http/1.1\n* Server certificate:\n*  subject: CN=${p.name}\n*  SSL certificate verify ok.\n`;
      t += lines.map((l) => `> ${l}\n`).join("") + "> \n";
      if (r.error) t += `* ${r.error.split("\n")[0].replace(/^curl: \(\d+\) /, "")}\n* Closing connection 0\n`;
      else
        t +=
          "* Mark bundle as not supporting multiuse\n" +
          IG.httpHead(r, world.now())
            .replace(/\n$/, "")
            .split("\n")
            .map((l) => `< ${l}\n`)
            .join("");
      ctx.err(t);
    };

    /* ---- the request, again after a redirect (-L) or a failure (--retry) */
    const tries = Number(one("retry") || 0);
    const t0 = world.now();
    let heads = "";
    let hops = 0;
    let verb = method;
    let data = hasBody ? text : null;
    let r, q;
    for (let turn = 0; ;) {
      q = request(url, verb, data);
      r = q.send();
      talk(r, q);
      const num = r.error ? Number((/\((\d+)\)/.exec(r.error) || [0, 1])[1]) : 0;
      const passing =
        num === 28 ||
        (num === 7 && set["retry-connrefused"]) ||
        (num && set["retry-all-errors"]) ||
        (!num && [408, 429, 500, 502, 503, 504].includes(r.status));
      if (passing && turn < tries) {
        const wait = Number(one("retry-delay") || Math.min(600, 2 ** turn));
        const why = !num
          ? `HTTP error`
          : num === 28
            ? "timeout"
            : num === 7
              ? "connection refused"
              : "(retrying all errors)";
        if (!quiet || set["show-error"])
          ctx.err(
            `Warning: Problem ${why === "(retrying all errors)" ? why : ": " + why}. Will retry in ${wait} seconds. ${tries - turn} \nWarning: ${tries - turn === 1 ? "retry" : "retries"} left.\n`,
          );
        ctx.shell.pass(wait * 1000);
        turn++;
        continue;
      }
      if (r.error || !r.location || !(set.location || set["location-trusted"])) break;
      const most = Number(one("max-redirs") || 50);
      if (hops >= most) return lost(`Maximum (${most}) redirects followed`, 47);
      hops++;
      heads += IG.httpHead(r, world.now());
      for (const [n, v] of headersOf(r, 0)) {
        const c = /^set-cookie$/i.test(n) && /^([^=;]+)=([^;]*)/.exec(v);
        if (c && jar !== undefined) kept[c[1]] = c[2];
      }
      const to = follow(url, r.location);
      if (set.verbose)
        ctx.err(
          `* Ignoring the response-body\n* Connection #0 to host ${q.p.name} left intact\n* Issue another request to this URL: '${to}'\n`,
        );
      url = to;
      if (!one("request") && data !== null && [301, 302, 303].includes(r.status)) {
        verb = "GET";
        data = null;
      }
    }
    const info = { url, typed, q, hops, ms: world.now() - t0, method: verb, version };
    if (r.error) {
      const num = Number((/\((\d+)\)/.exec(r.error) || [0, 1])[1]);
      const limit = Number(one("connect-timeout") || one("max-time") || 0);
      let msg = r.error.replace(/^curl: \(\d+\) /, "").replace(/Couldn't connect to server/, refused());
      if (num === 35 && older(version, "8.0")) msg = msg.replace(/^OpenSSL\/[\d.]+: /, "");
      if (num === 28) {
        if (limit) msg = msg.replace(/after \d+ ms/, `after ${Math.round(limit * 1000) + 1} ms`);
        if (older(version, "7.86"))
          msg = limit
            ? `Connection timed out after ${Math.round(limit * 1000) + 1} milliseconds`
            : msg.replace("Timeout was reached", "Connection timed out");
      }
      const code = lost(msg, num);
      finish({ status: 0, body: "" }, info);
      return code;
    }
    if (set["cookie-jar"]) keepCookies(r, q.p.name);
    if (one("dump-header") !== undefined) {
      const to = one("dump-header");
      if (to === "-") ctx.out(heads + IG.httpHead(r, world.now()));
      else ctx.vfs.write(ctx.resolve(to), heads + IG.httpHead(r, world.now()), { owner: ctx.user });
    }
    if (set.fail && r.status >= 400) {
      const code = lost(`The requested URL returned error: ${r.status}`, 22);
      finish(r, info);
      return code;
    }
    return store(r, set.include || set.head ? heads + IG.httpHead(r, world.now()) : "", info);

    function keepCookies(answer, name) {
      const rows = headersOf(answer, 0)
        .filter(([n]) => /^set-cookie$/i.test(n))
        .map(([, v]) => /^([^=;]+)=([^;]*)/.exec(v))
        .filter(Boolean)
        .map((c) => [name, "FALSE", "/", "FALSE", "0", c[1], c[2]].join("\t") + "\n");
      const head =
        "# Netscape HTTP Cookie File\n# https://curl.se/docs/http-cookies.html\n# This file was generated by libcurl! Edit at your own risk.\n\n";
      const to = one("cookie-jar");
      if (to === "-") ctx.out(head + rows.join(""));
      else ctx.vfs.write(ctx.resolve(to), head + rows.join(""), { owner: ctx.user });
    }
    function store(answer, head, about) {
      const page = set.head ? "" : answer.body || "";
      const all = head + page;
      const up = hasBody ? bytes(text) : 0;
      let code = 0;
      if (file !== undefined && file !== "/dev/null") {
        const p = ctx.resolve(file);
        const dir = VFS.parent(p);
        if (set["create-dirs"] && !ctx.vfs.exists(dir)) ctx.vfs.mkdirp(dir, { owner: ctx.user });
        const why = ctx.vfs.isDir(p)
          ? "Is a directory"
          : !ctx.vfs.isDir(dir)
            ? "No such file or directory"
            : ctx.shell.canWrite(p)
              ? ""
              : ctx.shell.refusal(p);
        if (why) {
          if (!quiet)
            ctx.err(`Warning: Failed to ${older(version, "7.86") ? "create" : "open"} the file ${file}: ${why}\n`);
          return lost(
            older(version, "7.86")
              ? "Failure writing output to destination"
              : `Failure writing output to destination, passed ${bytes(all)} returned 0`,
            23,
          );
        }
        ctx.vfs.write(p, all, { owner: ctx.user });
      }
      showMeter(bytes(page), up);
      if (file === undefined) {
        ctx.out(all);
        // the prompt starts on a line of its own in this terminal; a file or a pipe gets exactly what came
      }
      if (set.verbose && about) ctx.err(`* Connection #0 to host ${q.p.name} left intact\n`);
      if (set["fail-with-body"] && answer.status >= 400) {
        if (loud) ctx.err(`curl: (22) The requested URL returned error: ${answer.status}\n`);
        code = 22;
      }
      if (about) finish(answer, about);
      return code;
    }
  }
  /** -w '%{http_code}\n': what it writes after the page. */
  function writeOut(ctx, given, r, info) {
    const { q, url, hops, ms, method, version } = info;
    let format = given;
    if (given[0] === "@") format = given === "@-" ? ctx.stdin : ctx.vfs.read(ctx.resolve(given.slice(1))) || "";
    const seed = U.hash(url + r.status) % 900;
    const secs = (part) => (r.status ? ms / 1000 + (part * (1200 + seed)) / 1e6 : 0).toFixed(6);
    const V = {
      http_code: String(r.status).padStart(3, "0"),
      response_code: String(r.status).padStart(3, "0"),
      http_version: r.status ? "1.1" : "0",
      http_connect: "000",
      num_connects: "1",
      num_redirects: String(hops),
      num_headers: String(r.status ? headersOf(r, 0).length : 0),
      redirect_url: r.location ? follow(url, r.location) : "",
      size_download: String(method === "HEAD" ? 0 : bytes(r.body || "")),
      size_upload: "0",
      size_header: String(r.status ? IG.httpHead(r, ctx.world.now()).replace(/\n/g, "\r\n").length : 0),
      size_request: String(q.lines.join("\r\n").length + 4),
      speed_download: String(r.status ? Math.round(bytes(r.body || "") / (0.0012 + seed / 1e6)) : 0),
      speed_upload: "0",
      time_namelookup: secs(0.2),
      time_connect: secs(0.4),
      time_appconnect: q.p.scheme === "https" ? secs(0.7) : "0.000000",
      time_pretransfer: secs(0.45),
      time_redirect: "0.000000",
      time_starttransfer: secs(0.9),
      time_total: secs(1),
      content_type: r.status ? typeOf(r) : "",
      url_effective: /:\/\//.test(url)
        ? url
        : url.replace(/\/?$/, (m) => (url.includes("/") ? m : "/")).replace(/^/, "http://"),
      url: info.typed,
      urlnum: "0",
      method,
      scheme: q.p.scheme.toUpperCase(),
      remote_ip: r.status ? q.ip : "",
      remote_port: r.status ? String(q.p.port) : "0",
      local_ip: r.status ? ctx.host.ip : "",
      local_port: "49152",
      ssl_verify_result: "0",
      filename_effective: "",
      exitcode: "0",
      errormsg: "",
      onerror: "",
      stderr: "",
      stdout: "",
    };
    if (/%\{json\}/.test(format)) V.json = JSON.stringify(Object.assign({}, V, { curl_version: `libcurl/${version}` }));
    const text = format
      .replace(/\\([ntr])/g, (m, c) => ({ n: "\n", t: "\t", r: "\r" })[c])
      .replace(/%%|%\{([^}]*)\}/g, (m, name) => {
        if (m === "%%") return "%";
        if (name in V) return V[name];
        ctx.err(`curl: unknown --write-out variable: '${name}'\n`);
        return "";
      });
    ctx.out(text);
  }
  C.curl = curl;

  /* ================================================================ wget */
  const size = (n) => (n < 1024 ? "" : ` (${n < 10240 ? (n / 1024).toFixed(1) : Math.round(n / 1024)}K)`);
  const ask = (ctx, url, f, agent) => {
    const headers = {};
    for (const h of f.headers) {
      const m = /^([^:]+):\s*(.*)$/.exec(h);
      if (m) headers[m[1]] = m[2];
    }
    if (f.user) headers.Authorization = "Basic " + U.b64(`${f.user}:${f.password || ""}`);
    if (f.body !== undefined && !Object.keys(headers).some((k) => /^content-type$/i.test(k)))
      headers["Content-Type"] = "application/x-www-form-urlencoded";
    return ctx.world.http(url, ctx.from, {
      method: f.method || (f.spider ? "HEAD" : f.body === undefined ? "GET" : "POST"),
      body: f.body || "",
      agent,
      headers,
    });
  };
  const WGET = {
    O: "output-document:",
    P: "directory-prefix:",
    o: "output-file:",
    a: "append-output:",
    T: "timeout:",
    t: "tries:",
    w: "wait:",
    U: "user-agent:",
    i: "input-file:",
    e: "execute:",
    Q: "quota:",
    A: "accept:",
    R: "reject:",
    D: "domains:",
    I: "include-directories:",
    X: "exclude-directories:",
    l: "level:",
    Y: "proxy:",
    q: "quiet",
    v: "verbose",
    S: "server-response",
    c: "continue",
    N: "timestamping",
    r: "recursive",
    p: "page-requisites",
    k: "convert-links",
    m: "mirror",
    b: "background",
    d: "debug",
    E: "adjust-extension",
    H: "span-hosts",
    L: "relative",
    K: "backup-converted",
    x: "force-directories",
    h: "help",
    V: "version",
    4: "inet4-only",
    6: "inet6-only",
  };
  const WGET_LONG = Object.values(WGET).concat(
    words(`header: post-data: post-file: method: body-data: body-file: user: password: http-user: http-password:
      connect-timeout: read-timeout: dns-timeout: waitretry: limit-rate: progress: ca-certificate: certificate:
      private-key: secure-protocol: load-cookies: save-cookies: referer: cut-dirs: max-redirect: retry-on-http-error:
      no-verbose no-clobber no-parent no-directories no-host-directories no-check-certificate no-cache no-cookies
      no-proxy no-dns-cache no-config no-hsts spider content-disposition content-on-error show-progress
      keep-session-cookies trust-server-names retry-connrefused random-wait https-only no-use-server-timestamps`),
  );
  function wgetOptions(argv) {
    const f = { headers: [], urls: [] };
    const set = (name, value) => {
      if (name === "header") f.headers.push(value);
      else f[name] = value;
    };
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (a[0] !== "-" || a === "-") f.urls.push(a);
      else if (a.startsWith("--")) {
        const [, name, eq, value] = /^--([^=]+)(=?)([^]*)$/.exec(a) || [0, "", "", ""];
        const all = WGET_LONG.filter((n) => n.replace(":", "").startsWith(name));
        const hit = all.find((n) => n.replace(":", "") === name) || (all.length === 1 ? all[0] : "");
        if (!hit) return { error: `wget: unrecognized option '${a}'\n` };
        if (!hit.endsWith(":")) set(hit, true);
        else if (eq) set(hit.slice(0, -1), value);
        else if (i + 1 < argv.length) set(hit.slice(0, -1), argv[++i]);
        else return { error: `wget: option '${a}' requires an argument\n` };
      } else if (/^-n[cvdHp]+$/.test(a))
        for (const k of a.slice(2))
          set(
            { c: "no-clobber", v: "no-verbose", d: "no-directories", H: "no-host-directories", p: "no-parent" }[k],
            true,
          );
      else
        for (let k = 1; k < a.length; k++) {
          const hit = WGET[a[k]];
          if (!hit) return { error: `wget: invalid option -- '${a[k]}'\n` };
          if (!hit.endsWith(":")) {
            set(hit, true);
            continue;
          }
          const value = a.slice(k + 1) || argv[++i];
          if (value === undefined) return { error: `wget: option requires an argument -- '${a[k]}'\n` };
          set(hit.slice(0, -1), value);
          break;
        }
    }
    return f;
  }
  const readOr = (ctx, name) => (name === undefined ? undefined : ctx.vfs.read(ctx.resolve(name)) || "");

  function wget(argv, ctx) {
    if (IG.isBusybox(ctx) && !ctx.host.pkgs.has("wget")) return smallWget(argv, ctx);
    const usage = "Usage: wget [OPTION]... [URL]...\n\nTry `wget --help' for more options.\n";
    const f = wgetOptions(argv);
    if (f.error) return failed(f.error + usage, 2);
    const { world } = ctx;
    const version = { rhel: "1.21.1" }[ctx.host.os] || (ctx.inside ? "1.21.3" : "1.21.2");
    if (f.version) return `GNU Wget ${version} built on linux-gnu.\n`;
    if (f["input-file"]) f.urls.push(...(readOr(ctx, f["input-file"]) || "").split("\n").filter(Boolean));
    if (!f.urls.length) return failed(`wget: missing URL\n${usage}`, 1);
    f.body = f["post-data"] || f["body-data"] || readOr(ctx, f["post-file"] || f["body-file"]);
    f.user = f.user || f["http-user"];
    f.password = f.password || f["http-password"];
    const agent = f["user-agent"] === undefined ? `Wget/${version}` : f["user-agent"];
    const stamp = () => IG.strftime("%F %T", world.now(), IG.zoneFor(ctx, world.now()));
    const term = !!(ctx.io && ctx.io.fd[2] && ctx.io.fd[2].term);
    const logFile = f["output-file"] || f["append-output"];
    if (logFile && !f["append-output"]) ctx.vfs.write(ctx.resolve(logFile), "", { owner: ctx.user });
    const write = (text) => {
      if (f.quiet || !text) return;
      if (logFile && logFile !== "-") ctx.vfs.write(ctx.resolve(logFile), text, { append: true, owner: ctx.user });
      else ctx.err(text);
    };
    const log = (text) => (f["no-verbose"] ? null : write(text));
    const [target] = [f["output-document"]];
    let joined = "";
    let code = 0;
    if (f.recursive || f.mirror || f["page-requisites"])
      ctx.err(IG.t("ℹ 再帰的な取得はこのシミュレータでは未対応です。指定したページだけを取得します。\n"));
    for (const typed of f.urls) code = get(typed) || code;
    if (target && target !== "-" && !f.spider) {
      const p = ctx.resolve(target);
      if (target !== "/dev/null") ctx.vfs.write(p, joined, { owner: ctx.user });
    }
    return { stdout: "", stderr: "", code };

    function get(typed) {
      let url = /^[a-z]+:\/\//i.test(typed) ? typed : "http://" + typed;
      if (!/^https?:/i.test(url)) return (write(`${url}: Unsupported scheme ‘${url.split(":")[0]}’.\n`), 1);
      if (target && target !== "-" && target !== "/dev/null") {
        const p = ctx.resolve(target);
        if (!ctx.vfs.isDir(VFS.parent(p)) || !ctx.shell.canWrite(p))
          return (
            write(`${target}: ${ctx.vfs.isDir(VFS.parent(p)) ? "Permission denied" : "No such file or directory"}\n`),
            1
          );
      }
      let r;
      for (let hop = 0; ; hop++) {
        const p = split(url);
        if (!split(url).path || !/^\w+:\/\/[^/]+\//.test(url)) url = url.replace(/^(\w+:\/\/[^/?#]+)/, "$1/");
        log(`--${stamp()}--  ${url}\n`);
        const isIp = /^[\d.]+$/.test(p.name);
        const ip = isIp ? p.name : world.resolveName(p.name, ctx.from);
        if (!isIp && !hop)
          log(`Resolving ${p.name} (${p.name})... ${ip ? ip + "\n" : "failed: Name or service not known.\n"}`);
        if (!ip) return (write(`wget: unable to resolve host address ‘${p.name}’\n`), 4);
        const to = `Connecting to ${p.name} (${p.name})|${ip}|:${p.port}... `.replace(
          isIp ? ` (${p.name})|${ip}|` : /^$/,
          "",
        );
        r = ask(ctx, url, f, agent);
        if (r.error) {
          if (/\((7|28)\)/.test(r.error)) {
            const why = /Timeout/.test(r.error)
              ? "Connection timed out"
              : /No route/.test(r.error)
                ? "No route to host"
                : "Connection refused";
            log(`${to}failed: ${why}.\n${why === "Connection timed out" ? "Retrying.\n\n" : ""}`);
            if (f["no-verbose"]) write(`failed: ${why}.\n`);
          } else if (/\(35\)/.test(r.error))
            return (
              log(`${to}connected.\n`),
              write(
                "OpenSSL: error:0A00010B:SSL routines::wrong version number\nUnable to establish SSL connection.\n",
              ),
              4
            );
          else log(`${to}connected.\nHTTP request sent, awaiting response... No data received.\nRetrying.\n\n`);
          return 4;
        }
        const reason = IG.httpHead(r, world.now()).split("\n")[0].replace(/^\S+ /, "");
        log(
          `${to}connected.\nHTTP request sent, awaiting response... ${
            f["server-response"]
              ? "\n" +
                IG.httpHead(r, world.now())
                  .trimEnd()
                  .split("\n")
                  .map((l) => `  ${l}\n`)
                  .join("")
              : reason + "\n"
          }`,
        );
        if (!r.location || r.status < 300 || r.status > 399) break;
        if (hop >= 20) return (write("20 redirections exceeded.\n"), 8);
        log(`Location: ${r.location} [following]\n`);
        url = follow(url, r.location);
      }
      if (r.status >= 400) {
        write(
          `${f["no-verbose"] ? url + ":\n" : ""}${stamp()} ERROR ${r.status}: ${REASON[r.status] || ""}.\n${f["no-verbose"] ? "" : "\n"}`,
        );
        if (f.spider && !f["no-verbose"]) write("Remote file does not exist -- broken link!!!\n\n");
        return 8;
      }
      const page = r.body || "";
      const n = lengthOf(r);
      const type = typeOf(r).replace(/;.*/, "");
      log(`Length: ${n}${size(n)} [${type}]\n`);
      if (f.spider)
        return (
          log("Remote file exists and could contain further links,\nbut recursion is disabled -- not retrieving.\n\n"),
          0
        );
      const { path } = split(url);
      let name = target || VFS.base(path) || "index.html";
      if (!target && path.split("?")[0].endsWith("/"))
        name = "index.html" + (path.split("?")[1] ? "?" + path.split("?")[1] : "");
      if (!target && f["directory-prefix"]) {
        name = `${f["directory-prefix"].replace(/\/$/, "")}/${name}`;
        ctx.vfs.mkdirp(ctx.resolve(f["directory-prefix"]), { owner: ctx.user });
      }
      if (!target) {
        const there = ctx.vfs.exists(ctx.resolve(name));
        if (there && f["no-clobber"]) return (write(`File ‘${name}’ already there; not retrieving.\n`), 0);
        if (there && !f.continue && !f.timestamping) {
          let k = 1;
          while (ctx.vfs.exists(ctx.resolve(`${name}.${k}`))) k++;
          name += "." + k;
        }
        if (!ctx.shell.canWrite(ctx.resolve(name)))
          return (write(`${name}: Permission denied\n\nCannot write to ‘${name}’ (${"Permission denied"}).\n`), 3);
        ctx.vfs.write(ctx.resolve(name), page, { owner: ctx.user });
      } else if (target === "-") ctx.out(page);
      else joined += page;
      const shown = target === "-" ? "-" : VFS.base(name);
      log(`Saving to: ‘${target === "-" ? "STDOUT" : name}’\n\n`);
      const speed = `${(90 + (U.hash(url) % 90)).toFixed(0)} MB/s`;
      if (!f["no-verbose"])
        write(
          term
            ? `${shown.slice(0, 19).padEnd(19)} 100%[===================>] ${String(n < 1024 ? n : (n / 1024).toFixed(2) + "K").padStart(7)}  --.-KB/s    in 0s      \n\n`
            : `     0K ${n ? "." : " "}${" ".repeat(56)}100% ${speed.replace(/ MB.*/, "M")}=0s\n\n`,
        );
      if (f["no-verbose"]) write(`${stamp()} URL:${url} [${n}/${n}] -> "${name}" [1]\n`);
      else write(`${stamp()} (${speed}) - ${target === "-" ? "written to stdout" : `‘${name}’ saved`} [${n}/${n}]\n\n`);
      return 0;
    }
  }

  /* ---- the one of busybox: in busybox and alpine images */
  function smallWget(argv, ctx) {
    const usage =
      "BusyBox v1.36.1 (2024-06-10 07:11:47 UTC) multi-call binary.\n\nUsage: wget [-cqS] [--spider] [-O FILE] [-o LOGFILE] [--header STR]\n\t[--post-data STR | --post-file FILE] [-Y on/off]\n\t[--no-check-certificate] [-P DIR] [-U AGENT] [-T SEC] URL...\n\nRetrieve files via HTTP or FTP\n\n\t--spider\tOnly check URL existence: $? is 0 if exists\n\t--header STR\tAdd STR (of form 'header: value') to headers\n\t--post-data STR\tSend STR using POST method\n\t--post-file FILE\tSend FILE using POST method\n\t--no-check-certificate\tDon't validate the server's certificate\n\t-c\t\tContinue retrieval of aborted transfer\n\t-q\t\tQuiet\n\t-P DIR\t\tSave to DIR (default .)\n\t-S    \t\tShow server response\n\t-T SEC\t\tNetwork read timeout is SEC seconds\n\t-O FILE\t\tSave to FILE ('-' for stdout)\n\t-o LOGFILE\tLog messages to FILE\n\t-U STR\t\tUse STR for User-Agent header\n\t-Y on/off\tUse proxy\n";
    const f = wgetOptions(argv);
    if (f.error) return failed(f.error.replace(/invalid option -- '(.)'/, "unrecognized option: $1") + usage, 1);
    if (!f.urls.length) return failed(usage, 1);
    f.body = f["post-data"] || readOr(ctx, f["post-file"]);
    const { world } = ctx;
    const log = (text) => (f.quiet ? null : ctx.err(text));
    const target = f["output-document"];
    for (const typed of f.urls) {
      let url = /^[a-z]+:\/\//i.test(typed) ? typed : "http://" + typed;
      let r;
      for (let hop = 0; ; hop++) {
        const p = split(url);
        const ip = /^[\d.]+$/.test(p.name) ? p.name : world.resolveName(p.name, ctx.from);
        if (!ip) return failed(`wget: bad address '${p.name}${p.typed ? ":" + p.typed : ""}'\n`, 1);
        log(`Connecting to ${p.name}${p.typed ? ":" + p.typed : ""} (${ip}:${p.port})\n`);
        r = ask(ctx, url, f, f["user-agent"] || "Wget");
        if (r.error)
          return failed(
            /\(28\)/.test(r.error)
              ? f.timeout
                ? "wget: download timed out\n"
                : `wget: can't connect to remote host (${ip}): Operation timed out\n`
              : /\(7\)/.test(r.error)
                ? `wget: can't connect to remote host (${ip}): ${/No route/.test(r.error) ? "Host is unreachable" : "Connection refused"}\n`
                : /\(35\)/.test(r.error)
                  ? "wget: error getting response: Connection reset by peer\n"
                  : "wget: error getting response\n",
            1,
          );
        if (f["server-response"])
          ctx.err(
            IG.httpHead(r, world.now())
              .trimEnd()
              .split("\n")
              .map((l) => `  ${l}\n`)
              .join(""),
          );
        if (!r.location || r.status < 300 || r.status > 399) break;
        if (hop >= 5) return failed("wget: too many redirections\n", 1);
        url = follow(url, r.location);
      }
      if (r.status >= 400) return failed(`wget: server returned error: ${IG.httpHead(r, 0).split("\n")[0]}\n`, 1);
      if (f.spider) {
        log("remote file exists\n");
        continue;
      }
      const n = lengthOf(r);
      const bar = (name) =>
        `${name.slice(0, 20).padEnd(20)} 100% |********************************| ${String(n < 1e5 ? n : Math.round(n / 1024) + "k").padStart(5)}  0:00:00 ETA\n`;
      if (target === "-") {
        log("writing to stdout\n");
        ctx.out((r.body || "") + (/\n$/.test(r.body || "\n") || !(ctx.io.fd[1] || {}).term ? "" : "\n"));
        log(`${bar("-")}written to stdout\n`);
        continue;
      }
      const base = VFS.base(split(url).path.split("?")[0]);
      const plain = target || (split(url).path.split("?")[0].endsWith("/") || !base ? "index.html" : base);
      const name = !target && f["directory-prefix"] ? `${f["directory-prefix"]}/${plain}` : plain;
      const p = ctx.resolve(name);
      if (!target && ctx.vfs.exists(p)) return failed(`wget: can't open '${name}': File exists\n`, 1);
      if (name !== "/dev/null" && !(ctx.vfs.isDir(VFS.parent(p)) && ctx.shell.canWrite(p)))
        return failed(
          `wget: can't open '${name}': ${ctx.vfs.isDir(VFS.parent(p)) ? ctx.shell.refusal(p) : "No such file or directory"}\n`,
          1,
        );
      log(`saving to '${name}'\n`);
      if (name !== "/dev/null") ctx.vfs.write(p, r.body || "", { owner: ctx.user });
      log(`${bar(VFS.base(name))}'${name}' saved\n`);
    }
    return "";
  }
  C.wget = wget;
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
