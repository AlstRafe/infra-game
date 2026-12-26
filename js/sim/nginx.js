/* nginx: what its configuration makes of a request (listen, server_name, location, root, alias, index, try_files,
 * return, rewrite, proxy_pass, upstream, error_page, autoindex), on a server and in a container.
 * The check of the syntax (`nginx -t`) is in cmd/sysutils.js. */
(function (IG) {
  "use strict";
  const VFS = IG.VFS;
  const REASON = {
    200: "OK",
    204: "No Content",
    301: "Moved Permanently",
    302: "Found",
    303: "See Other",
    307: "Temporary Redirect",
    308: "Permanent Redirect",
    400: "Bad Request",
    401: "Authorization Required",
    403: "Forbidden",
    404: "Not Found",
    405: "Not Allowed",
    500: "Internal Server Error",
    502: "Bad Gateway",
    503: "Service Temporarily Unavailable",
    504: "Gateway Time-out",
  };
  const TYPES = {
    html: "text/html",
    htm: "text/html",
    css: "text/css",
    js: "application/javascript",
    json: "application/json",
    txt: "text/plain",
    xml: "text/xml",
    svg: "image/svg+xml",
    png: "image/png",
    jpg: "image/jpeg",
    ico: "image/x-icon",
  };
  const page = (code, server) =>
    `<html>\n<head><title>${code} ${REASON[code] || ""}</title></head>\n<body>\n<center><h1>${code} ${REASON[code] || ""}</h1></center>\n<hr><center>${server.replace(/ \(.*/, "")}</center>\n</body>\n</html>\n`;

  /* ---------------------------------------------------------------- the configuration as a tree */
  // [{name, args, body (of a block), file, line}]
  function read(text, file, include, depth = 0) {
    const root = [];
    const stack = [root];
    let args = [],
      word = null,
      line = 1,
      at = 1;
    const end = () => {
      if (word !== null) args.push(word);
      word = null;
    };
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === "\n") line++;
      if (c === "#" && word === null) {
        while (i < text.length && text[i] !== "\n") i++;
        line++;
      } else if ((c === '"' || c === "'") && word === null) {
        word = "";
        for (i++; i < text.length && text[i] !== c; i++) {
          if (text[i] === "\n") line++;
          const next =
            text[i] === "\\" ? { "n": "\n", "r": "\r", "t": "\t", "\\": "\\", [c]: c }[text[i + 1]] : undefined;
          word += next === undefined ? text[i] : next;
          if (next !== undefined) i++;
        }
      } else if (/\s/.test(c)) end();
      else if (c === ";" || c === "{") {
        // a regular expression may hold { }: location ~ ^/a{2}
        end();
        if (args.length) {
          const d = { name: args[0], args: args.slice(1), file, line: at, body: c === "{" ? [] : null };
          if (d.name === "include" && depth < 5) stack[stack.length - 1].push(...include(d.args[0], depth + 1));
          else stack[stack.length - 1].push(d);
          if (d.body) stack.push(d.body);
        }
        args = [];
      } else if (c === "}") {
        end();
        args = [];
        if (stack.length > 1) stack.pop();
      } else {
        if (word === null && !args.length) at = line;
        word = (word || "") + c;
      }
    }
    return root;
  }
  const MAIN = "/etc/nginx/nginx.conf";
  function tree(h, seen = []) {
    const include = (glob, depth) => {
      const p = VFS.norm(glob, "/etc/nginx");
      const dir = VFS.parent(p);
      const files = /[*?[]/.test(p)
        ? h.vfs
            .children(dir)
            .map((x) => dir + "/" + x.name)
            .filter((x) => IG.bash.globRe(VFS.base(p)).test(VFS.base(x)))
        : [p];
      return files
        .filter((f) => h.vfs.isFile(f))
        .flatMap((f) => {
          seen.push(f);
          return read(h.vfs.read(f), f, include, depth);
        });
    };
    return read(h.vfs.read(MAIN) || "", MAIN, include);
  }
  /** The files that the configuration consists of: what nginx.conf includes, not all that lie in its folders. */
  function files(h) {
    const seen = [MAIN];
    tree(h, seen);
    return [...new Set(seen)].filter((f) => h.vfs.isFile(f));
  }
  const all = (body, name) => (body || []).filter((d) => d.name === name);
  /** The http block as it is in the files now; a server keeps the one it has started with. */
  const load = (h) => (all(tree(h), "http")[0] || { body: [] }).body;
  // where the servers listen: [{server, port, first (default_server)}]
  function listens(conf) {
    return all(conf, "server").flatMap((server) => {
      const own = all(server.body, "listen").filter((d) => !/^\[|^unix:/.test(d.args[0] || ""));
      if (!own.length) return [{ server, port: 80 }];
      return own.map((d) => ({
        server,
        port: Number((/(\d+)$/.exec(d.args[0] || "") || [0, 80])[1]),
        first: d.args.includes("default_server"),
        ssl: d.args.includes("ssl"),
      }));
    });
  }
  const tls = (h, port) => listens(load(h)).some((l) => l.port === port && l.ssl);
  const ports = (h) => [...new Set(listens(load(h)).map((l) => l.port))];

  /* ---------------------------------------------------------------- a request */
  function nameFits(name, host) {
    if (name.startsWith("~")) {
      try {
        return new RegExp(name.replace(/^~\*?/, ""), "i").test(host);
      } catch (e) {
        return false;
      }
    }
    if (name.startsWith("*.")) return host.endsWith(name.slice(1));
    if (name.endsWith(".*")) return host.startsWith(name.slice(0, -1));
    return name === host;
  }
  function locate(blocks, uri) {
    let best = null;
    for (const l of blocks) {
      const [mod, pat] = l.args.length > 1 ? l.args : ["", l.args[0] || "/"];
      if (mod === "=" && pat === uri) return { l, prefix: pat };
      if ((mod === "" || mod === "^~") && uri.startsWith(pat) && (!best || pat.length > best.prefix.length))
        best = { l, prefix: pat, stop: mod === "^~" };
    }
    if (best && best.stop) return best;
    for (const l of blocks) {
      if (!/^~\*?$/.test(l.args[0] || "") || l.args.length < 2) continue;
      try {
        if (new RegExp(l.args[1], l.args[0] === "~*" ? "i" : "").test(uri)) return { l, prefix: "" };
      } catch (e) {
        /* a pattern that JavaScript does not know: as if it did not match */
      }
    }
    return best;
  }
  /* o: {conf (from load), server (what it calls itself), readable(path), upstream({scheme, host, port, path,
   * method}), log(text)}. The answer has the file of the access log (access). */
  function serve(h, req, o) {
    const conf = o.conf || load(h);
    const on = listens(conf).filter((l) => l.port === (req.inner || req.port));
    const host = String(req.name || req.host).toLowerCase();
    const named = on.find((l) => all(l.server.body, "server_name").some((d) => d.args.some((n) => nameFits(n, host))));
    const pick = named || on.find((l) => l.first) || on[0];
    let access = "/var/log/nginx/access.log";
    const header = (name) => (Object.entries(req.headers || {}).find(([k]) => k.toLowerCase() === name) || [0, ""])[1];
    let added = []; // add_header
    const answer = (status, body, more = {}) => {
      const own = added
        .filter((d) => status < 400 || d.args.includes("always"))
        .map((d) => [d.args[0], fill(d.args[1])]);
      return Object.assign(
        { status, body: body === null ? page(status, o.server) : body, type: "text/html" },
        more,
        { server: o.server, access },
        own.length ? { headers: Object.assign({}, more.headers, Object.fromEntries(own)) } : {},
      );
    };
    const complain = (text, more = "") => {
      if (o.log)
        o.log(
          `${IG.strftime("%Y/%m/%d %T", h.world.now())} [error] 29#29: *${h.turn || 1} ${text}, client: ${req.src || "172.17.0.1"}, server: ${fill("$server_name")}, request: "${req.method} ${req.path} HTTP/1.1", ${more}host: "${req.host}${req.port === 80 ? "" : ":" + req.port}"`,
        );
    };
    if (!pick) return answer(404, null);
    const sv = pick.server.body;
    const [raw, args = ""] = req.path.split("?");
    let uri = VFS.norm(raw, "/") + (raw.endsWith("/") && raw !== "/" ? "/" : "");
    const fill = (t) =>
      String(t).replace(/\$\{?(\w+)\}?/g, (m, k) => {
        const v = {
          uri,
          document_uri: uri,
          request_uri: req.path,
          args,
          query_string: args,
          is_args: args ? "?" : "",
          host,
          http_host: host,
          scheme: req.scheme,
          server_name: (all(sv, "server_name")[0] || { args: [host] }).args[0],
          server_port: String(pick.port),
          remote_addr: req.src || "10.0.1.20",
          proxy_add_x_forwarded_for: [header("x-forwarded-for"), req.src || "10.0.1.20"].filter(Boolean).join(", "),
          request_method: req.method,
          status: "200",
        }[k];
        return v !== undefined ? v : /^http_/.test(k) ? header(k.slice(5).replace(/_/g, "-")) : "";
      });
    for (let hop = 0; hop < 10; hop++) {
      const hit = locate(all(sv, "location"), uri);
      const loc = hit ? hit.l.body : [];
      const get = (name) => all(loc, name)[0] || all(sv, name)[0] || all(conf, name)[0];
      added = [loc, sv, conf].map((b) => all(b, "add_header")).find((l) => l.length) || [];
      const logs = get("access_log");
      access = !logs ? access : logs.args[0] === "off" ? null : logs.args[0];
      const error = (code) => {
        const rule = [...all(loc, "error_page"), ...all(sv, "error_page"), ...all(conf, "error_page")].find((d) =>
          d.args.includes(String(code)),
        );
        const to = rule && rule.args[rule.args.length - 1];
        if (!to || !to.startsWith("/") || hop > 8) return answer(code, null);
        const there = locate(all(sv, "location"), to);
        const root = ((there && all(there.l.body, "root")[0]) || get("root") || { args: ["/etc/nginx/html"] }).args[0];
        const p = root.replace(/\/$/, "") + to;
        const as = rule.args.find((x) => /^=\d+$/.test(x));
        return h.vfs.isFile(p) ? answer(as ? Number(as.slice(1)) : code, h.vfs.read(p)) : answer(code, null);
      };
      // what goes on to the server behind (proxy_set_header)
      const passed = (to) => {
        const rules = [loc, sv, conf].map((b) => all(b, "proxy_set_header")).find((l) => l.length) || [];
        const list = Object.assign({}, req.headers, { Host: to, Connection: "close" });
        for (const d of rules) {
          const [name, value = ""] = d.args;
          for (const k of Object.keys(list)) if (k.toLowerCase() === name.toLowerCase()) delete list[k];
          if (fill(value)) list[name] = fill(value);
        }
        return list;
      };
      const back = [...all(sv, "return"), ...all(loc, "return")][0];
      if (back) {
        const [code, what] = /^\d{3}$/.test(back.args[0]) ? back.args : ["302", back.args[0]];
        const n = Number(code);
        if (n >= 301 && n <= 308) return answer(n, null, { location: fill(what || "") });
        return what === undefined ? error(n) : answer(n, fill(what), { type: "text/plain" });
      }
      let again = false;
      for (const r of [...all(sv, "rewrite"), ...all(loc, "rewrite")]) {
        let re;
        try {
          re = new RegExp(r.args[0]);
        } catch (e) {
          continue;
        }
        const m = re.exec(uri);
        if (!m) continue;
        const to = fill(String(r.args[1] || "").replace(/\$(\d)/g, (x, n) => m[n] || ""));
        if (r.args[2] === "permanent" || r.args[2] === "redirect" || /^https?:/.test(to))
          return answer(r.args[2] === "permanent" ? 301 : 302, null, {
            location: /^https?:/.test(to) ? to : `${req.scheme}://${req.host}${to}`,
          });
        if (to.split("?")[0] === uri) continue;
        uri = to.split("?")[0];
        again = r.args[2] !== "break";
        break;
      }
      if (again) continue;
      const pass = all(loc, "proxy_pass")[0];
      if (pass) {
        const m = /^(https?):\/\/([^/:]+)(?::(\d+))?(\/.*)?$/.exec(fill(pass.args[0] || ""));
        if (!m) return error(500);
        const group = all(conf, "upstream").find((u) => u.args[0] === m[2]);
        const path = (m[4] !== undefined ? m[4] + uri.slice(hit.prefix.length) : uri) + (args ? "?" + args : "");
        const to = group
          ? all(group.body, "server").map((d) => d.args[0].split(":"))
          : [[m[2], m[3] || (m[1] === "https" ? "443" : "80")]];
        const turn = (h.turn = (h.turn || 0) + 1); // one server after the other
        for (let i = 0; i < to.length; i++) {
          const [name, port = "80"] = to[(turn + i) % to.length];
          const r = o.upstream
            ? o.upstream({
                scheme: m[1],
                host: name,
                port: Number(port),
                path,
                method: req.method,
                body: req.body,
                agent: req.agent,
                headers: passed(m[2] + (m[3] ? ":" + m[3] : "")),
              })
            : null;
          if (r && !r.error) {
            const theirs = Object.entries(r.headers || {}).filter(([n]) => !/^(connection|server|date)$/i.test(n));
            return answer(r.status, r.body, Object.assign({}, r, { headers: Object.fromEntries(theirs) }));
          }
          const why = r && /timed? ?out/i.test(r.error) ? "110: Connection timed out" : "111: Connection refused";
          complain(
            `connect() failed (${why}) while connecting to upstream`,
            `upstream: "${m[1]}://${name}:${port}${path}", `,
          );
          if (i === to.length - 1) return error(/110/.test(why) ? 504 : 502);
        }
        return error(502);
      }
      // files
      const alias = all(loc, "alias")[0];
      const root = (get("root") || { args: ["/etc/nginx/html"] }).args[0];
      const file = (u) => (alias && hit ? alias.args[0] + u.slice(hit.prefix.length) : root.replace(/\/$/, "") + u);
      const tries = get("try_files");
      if (tries && !alias) {
        const list = tries.args.slice(0, -1),
          last = tries.args[tries.args.length - 1];
        const found = list.map(fill).find((u) => (u.endsWith("/") ? h.vfs.isDir(file(u)) : h.vfs.isFile(file(u))));
        if (found === undefined) {
          if (/^=\d+$/.test(last)) return error(Number(last.slice(1)));
          const to = fill(last).split("?")[0];
          if (to === uri) return error(500);
          uri = to;
          if (h.vfs.isFile(file(uri))) return send(file(uri));
          continue;
        }
        uri = found;
      }
      const p = VFS.norm(file(uri), "/");
      if (h.vfs.isDir(p)) {
        if (!uri.endsWith("/"))
          return answer(301, null, {
            location: `${req.scheme}://${req.host}${req.port === 80 ? "" : ":" + req.port}${uri}/`,
          });
        const names = (get("index") || { args: ["index.html"] }).args;
        const index = names.map((n) => p.replace(/\/$/, "") + "/" + n).find((x) => h.vfs.isFile(x));
        if (index) return send(index);
        const auto = get("autoindex");
        if (auto && auto.args[0] === "on") {
          const rows = h.vfs
            .children(p)
            .map((c) => `<a href="${c.name}${c.dir ? "/" : ""}">${c.name}${c.dir ? "/" : ""}</a>`);
          return answer(
            200,
            `<html>\n<head><title>Index of ${uri}</title></head>\n<body>\n<h1>Index of ${uri}</h1><hr><pre><a href="../">../</a>\n${rows.join("\n")}\n</pre><hr></body>\n</html>\n`,
          );
        }
        complain(`directory index of "${p.replace(/\/?$/, "/")}" is forbidden`);
        return error(403);
      }
      if (!h.vfs.isFile(p)) {
        complain(`open() "${p}" failed (2: No such file or directory)`);
        return error(404);
      }
      return send(p);

      function send(path) {
        if (o.readable && !o.readable(path)) {
          complain(`open() "${path}" failed (13: Permission denied)`);
          return error(403);
        }
        const ext = (/\.(\w+)$/.exec(path) || [])[1];
        const { mtime } = h.vfs.node(path);
        return answer(200, h.vfs.read(path), { type: TYPES[ext] || "application/octet-stream", modified: mtime });
      }
    }
    return answer(500, null);
  }
  /** The names that proxy_pass and upstream ask for, with the place: nginx looks them up when it starts. */
  function upstreams(h) {
    const conf = load(h);
    const groups = all(conf, "upstream");
    const out = groups.flatMap((g) =>
      all(g.body, "server").map((d) => ({ name: (d.args[0] || "").split(":")[0], file: d.file, line: d.line })),
    );
    for (const s of all(conf, "server"))
      for (const l of all(s.body, "location"))
        for (const d of all(l.body, "proxy_pass")) {
          const m = /^https?:\/\/([^/:$]+)(?=[/:]|$)/.exec(d.args[0] || "");
          if (m && !groups.some((g) => g.args[0] === m[1])) out.push({ name: m[1], file: d.file, line: d.line });
        }
    return out;
  }

  // check (the syntax, the ports) comes from cmd/sysutils.js
  IG.nginx = { load, files, serve, ports, tls, upstreams, page, TYPES };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
