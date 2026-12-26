/* The web side of the lab's Python (sim/python.js): flask, fastapi with pydantic and uvicorn, http.server. A server is
 * what the program ends with (Endless with {host, port, handle}): the command that ran the program listens with it. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const { VFS } = IG;
  const { F, T, D, Bytes, Class, Obj, Module, Fn, PyErr, Endless, ERRORS, tuple, typeName, nv, parse } = IG.python;

  const NAMES = {
    200: "OK",
    201: "CREATED",
    204: "NO CONTENT",
    301: "MOVED PERMANENTLY",
    302: "FOUND",
    307: "TEMPORARY REDIRECT",
    400: "BAD REQUEST",
    401: "UNAUTHORIZED",
    403: "FORBIDDEN",
    404: "NOT FOUND",
    405: "METHOD NOT ALLOWED",
    409: "CONFLICT",
    415: "UNSUPPORTED MEDIA TYPE",
    418: "I'M A TEAPOT",
    422: "UNPROCESSABLE ENTITY",
    429: "TOO MANY REQUESTS",
    500: "INTERNAL SERVER ERROR",
    502: "BAD GATEWAY",
    503: "SERVICE UNAVAILABLE",
  };
  const nameOf = (n) =>
    n === 418 ? "I'm a teapot" : (NAMES[n] || "Unknown").toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
  // werkzeug's own words for an error page
  const WHY = {
    400: "The browser (or proxy) sent a request that this server could not understand.",
    401: "The server could not verify that you are authorized to access the URL requested. You either supplied the wrong credentials (e.g. a bad password), or your browser doesn't understand how to supply the credentials required.",
    403: "You don't have the permission to access the requested resource. It is either read-protected or not readable by the server.",
    404: "The requested URL was not found on the server. If you entered the URL manually please check your spelling and try again.",
    405: "The method is not allowed for the requested URL.",
    415: "Did not attempt to load JSON data because the request Content-Type was not 'application/json'.",
    500: "The server encountered an internal error and was unable to complete your request. Either the server is overloaded or there is an error in the application.",
    503: "The server is temporarily unable to service your request due to maintenance downtime or capacity problems. Please try again later.",
  };
  const page = (code, text = WHY[code] || "") =>
    `<!doctype html>\n<html lang=en>\n<title>${code} ${nameOf(code)}</title>\n<h1>${nameOf(code)}</h1>\n<p>${U.escapeHtml(text)}</p>\n`;

  /* What a library runs before it reaches a handler, as a traceback shows it: file, line, function, the text and where
   * the mark below it starts and ends (a third number: where it changes from ~ to ^, since 3.13). */
  const FLASK = [
    ["flask/app.py", 1511, "wsgi_app", "response = self.full_dispatch_request()", [11, 39]],
    ["flask/app.py", 919, "full_dispatch_request", "rv = self.handle_user_exception(e)", [5, 34]],
    ["flask/app.py", 917, "full_dispatch_request", "rv = self.dispatch_request()", [5, 28]],
    [
      "flask/app.py",
      902,
      "dispatch_request",
      "return self.ensure_sync(self.view_functions[rule.endpoint])(**view_args)  # type: ignore[no-any-return]",
      [7, 72, 59],
    ],
  ];
  const STARLETTE = [
    [
      "uvicorn/protocols/http/h11_impl.py",
      403,
      "run_asgi",
      "result = await app(  # type: ignore[func-returns-value]",
      [9, 55],
    ],
    ["uvicorn/middleware/proxy_headers.py", 60, "__call__", "return await self.app(scope, receive, send)", [7, 43]],
    ["fastapi/applications.py", 1054, "__call__", "await super().__call__(scope, receive, send)"],
    ["starlette/applications.py", 113, "__call__", "await self.middleware_stack(scope, receive, send)"],
    ["starlette/middleware/errors.py", 187, "__call__", "raise exc"],
    ["starlette/middleware/errors.py", 165, "__call__", "await self.app(scope, receive, _send)"],
    [
      "starlette/middleware/exceptions.py",
      62,
      "__call__",
      "await wrap_app_handling_exceptions(self.app, conn)(scope, receive, send)",
    ],
    ["starlette/_exception_handler.py", 53, "wrapped_app", "raise exc"],
    ["starlette/_exception_handler.py", 42, "wrapped_app", "await app(scope, receive, sender)"],
    ["starlette/routing.py", 715, "__call__", "await self.middleware_stack(scope, receive, send)"],
    ["starlette/routing.py", 735, "app", "await route.handle(scope, receive, send)"],
    ["starlette/routing.py", 288, "handle", "await self.app(scope, receive, send)"],
    ["starlette/routing.py", 76, "app", "await wrap_app_handling_exceptions(app, request)(scope, receive, send)"],
    ["starlette/_exception_handler.py", 53, "wrapped_app", "raise exc"],
    ["starlette/_exception_handler.py", 42, "wrapped_app", "await app(scope, receive, sender)"],
    ["starlette/routing.py", 73, "app", "response = await f(request)", [11, 27]],
    ["fastapi/routing.py", 301, "app", "raw_response = await run_endpoint_function(", [15, 43]],
  ];
  const ASYNC = ["fastapi/routing.py", 212, "run_endpoint_function", "return await dependant.call(**values)", [7, 37]];
  const SYNC = [
    "fastapi/routing.py",
    214,
    "run_endpoint_function",
    "return await run_in_threadpool(dependant.call, **values)",
    [7, 56],
  ];
  const SOCKET = [
    ["socketserver.py", 316, "_handle_request_noblock", "self.process_request(request, client_address)", [0, 45, 20]],
    ["socketserver.py", 347, "process_request", "self.finish_request(request, client_address)", [0, 44, 19]],
    ["socketserver.py", 360, "finish_request", "self.RequestHandlerClass(request, client_address, self)", [0, 55, 24]],
    ["socketserver.py", 747, "__init__", "self.handle()", [0, 13, 11]],
    ["http/server.py", 437, "handle", "self.handle_one_request()", [0, 25, 23]],
    ["http/server.py", 425, "handle_one_request", "method()", [0, 8, 6]],
  ];

  IG.pyweb = (py, sh, { thing, dumps, loads, errorClass, open, at, oserror }) => {
    const { host, world } = sh;
    const net = () => host.net || host;
    const method = (f) => Object.assign(f, { method: true });
    const dict = (o) => new D(py, o instanceof Map ? [...o] : Object.entries(o));
    // is the port free?
    function bind(port) {
      if (
        net()
          .sockets()
          .some((s) => s.port === port && s.proto.startsWith("tcp"))
      )
        throw oserror("OSError", 98, "Address already in use");
      if (port < 1024 && !host.inside && sh.user !== "root") throw oserror("PermissionError", 13, "Permission denied");
    }
    const bytesText = (v) => (v instanceof Bytes ? py.call(py.attr(v, "decode"), [], {}) : py.str(v));
    const query = IG.util.query;
    /** A handler of the program: runs it, and tells what went wrong. */
    const guarded = (fn, failed) => {
      const depth = py.frames.length;
      py.steps = 0;
      try {
        return fn();
      } catch (e0) {
        const e = e0 instanceof RangeError ? py.err("RecursionError", "maximum recursion depth exceeded") : e0;
        if (e instanceof Endless) return { error: "curl: (52) Empty reply from server" };
        if (!(e instanceof PyErr)) throw e;
        if (e.outside === undefined) e.outside = depth;
        return failed(e);
      } finally {
        py.frames.length = depth;
      }
    };
    /** The traceback of a handler: the parts of the library that have called it, then the program's own lines. */
    const called = (e, by, folder = py.o.site || "") =>
      py.traceback(
        Object.assign(Object.create(e), {
          from: 0,
          frames: by
            .map(([file, line, name, text, mark]) => ({
              file: `${folder}/${file}`,
              line,
              name,
              text,
              mark: mark && !py.old(11) && (py.old(13) || mark.length > 2) ? mark : null,
            }))
            .concat(e.frames.slice(e.outside)),
        }),
      );
    const headerMap = (req) => {
      const h = {
        "Host": `${req.host}${req.port === 80 ? "" : ":" + req.port}`,
        "User-Agent": req.agent === "-" ? "" : req.agent || "curl/7.81.0",
        "Accept": "*/*",
      };
      if (!h["User-Agent"]) delete h["User-Agent"];
      if (req.body) h["Content-Length"] = String(req.body.length);
      if (req.body && !req.file && !(req.headers && Object.keys(req.headers).some((k) => /^content-type$/i.test(k))))
        h["Content-Type"] = "application/x-www-form-urlencoded";
      return Object.assign(h, req.headers || {});
    };
    // headers are found in any case
    const headers = (list) => {
      const find = (k) => Object.entries(list).find(([n]) => n.toLowerCase() === String(k).toLowerCase());
      const get = ([k, or = null]) => (find(k) ? find(k)[1] : or);
      return thing(
        "Headers",
        { get, items: () => Object.entries(list).map((e) => tuple(e)), keys: () => Object.keys(list) },
        {
          getItem: (k) => {
            if (!find(k)) throw py.err("KeyError", k);
            return find(k)[1];
          },
          setItem: (k, v) => void (list[find(k) ? find(k)[0] : k] = py.str(v)),
          has: (k) => !!find(k),
          lines: () => Object.keys(list),
          list,
        },
      );
    };
    const multi = (entries, lost) => {
      const get = ([k, or = null], kw = {}) => {
        const e = entries.find(([n]) => n === k);
        const v = e ? e[1] : kw.default !== undefined ? kw.default : or;
        if (!e || !kw.type) return v;
        try {
          return py.call(kw.type, [v]);
        } catch (x) {
          return kw.default !== undefined ? kw.default : or;
        }
      };
      return thing(
        "ImmutableMultiDict",
        {
          get,
          getlist: ([k]) => entries.filter(([n]) => n === k).map((e) => e[1]),
          items: () => entries.map((e) => tuple(e)),
          to_dict: () => new D(py, entries),
        },
        {
          getItem: (k) => {
            const e = entries.find(([n]) => n === k);
            if (!e) throw lost(k);
            return e[1];
          },
          has: (k) => entries.some(([n]) => n === k),
          lines: () => entries.map(([k]) => k),
          repr: () => `ImmutableMultiDict([${entries.map((e) => py.repr(tuple(e))).join(", ")}])`,
        },
      );
    };

    /** The parts of a multipart/form-data body: the fields and the files (as werkzeug's FileStorage). */
    const parts = (body, type) => {
      const mark = (/boundary="?([^";]+)/.exec(type) || [])[1];
      const out = { form: [], files: [] };
      if (!mark) return out;
      for (const x of body.split(`--${mark}`).slice(1, -1)) {
        const [, head, text] = /^\r?\n([^]*?)\r?\n\r?\n([^]*)\r?\n$/.exec(x) || [];
        const name = (/name="([^"]*)"/.exec(head || "") || [])[1];
        if (name === undefined) continue;
        const file = /filename="([^"]*)"/.exec(head);
        if (!file) {
          out.form.push([name, text]);
          continue;
        }
        const kind = (/content-type:\s*(\S+)/i.exec(head) || [0, "application/octet-stream"])[1];
        let at0 = 0;
        const read = ([n = -1]) => {
          const piece = n === null || n < 0 ? text.slice(at0) : text.slice(at0, at0 + n);
          at0 += piece.length;
          return new Bytes(piece);
        };
        const stream = { read, seek: ([n]) => ((at0 = n), n), tell: () => at0 };
        out.files.push([
          name,
          thing(
            "FileStorage",
            Object.assign(
              {
                filename: file[1],
                name,
                content_type: kind,
                mimetype: kind,
                content_length: 0,
                stream: thing("SpooledTemporaryFile", stream),
                save: ([to]) => {
                  const f = open([py.str(to), "wb"], {});
                  py.call(py.attr(f, "write"), [new Bytes(text)]);
                  py.call(py.attr(f, "close"), []);
                  return null;
                },
              },
              stream,
            ),
            { repr: () => `<FileStorage: ${py.repr(file[1])} (${py.repr(kind)})>` },
          ),
        ]);
      }
      return out;
    };

    /* ================================================================ Jinja */
    /* {{ expr|filter }}, {% if %}, {% for %}, {% set %}, {% block %}, {% extends %}, {% include %}: the expressions
     * are Python's own; a name that does not exist is empty. */
    function jinja(text, vars, dir, escape) {
      const Env = py.globals.constructor;
      const env = new Env(null, "module");
      for (const [k, v] of Object.entries(vars)) env.v.set(k, v);
      const blocks = {};
      const FILTERS = {
        upper: (v) => py.str(v).toUpperCase(),
        lower: (v) => py.str(v).toLowerCase(),
        title: (v) => py.call(py.attr(py.str(v), "title"), []),
        capitalize: (v) => py.call(py.attr(py.str(v), "capitalize"), []),
        trim: (v) => py.str(v).trim(),
        length: (v) => py.call(py.builtins.len, [v]),
        count: (v) => py.call(py.builtins.len, [v]),
        join: (v, sep = "") => [...py.iter(v)].map((x) => py.str(x)).join(sep),
        default: (v, or = "") => (v === "" || v === undefined ? or : v),
        first: (v) => [...py.iter(v)][0],
        last: (v) => [...py.iter(v)].pop(),
        int: (v) => Math.trunc(nv(v)) || 0,
        round: (v, n = 0) => py.call(py.builtins.round, [v, n]),
        sort: (v) => py.call(py.builtins.sorted, [v]),
        list: (v) => [...py.iter(v)],
        tojson: (v) => ({ safe: dumps(v) }),
        safe: (v) => ({ safe: py.str(v) }),
        replace: (v, a, b) => py.str(v).split(a).join(b),
        e: (v) => ({ safe: U.escapeHtml(py.str(v)) }),
      };
      const value = (src) => {
        const parts = src.split(/\|(?![^"']*["'](?:[^"']*["'][^"']*["'])*[^"']*$)/);
        const run = (code) => {
          py.loose = true;
          try {
            return py.eval(parse(`(${code})`)[0].e, env);
          } finally {
            py.loose = false;
          }
        };
        let v = run(parts[0].trim());
        for (const f of parts.slice(1)) {
          const [, name, args] = /^\s*(\w+)\s*(?:\(([\s\S]*)\))?\s*$/.exec(f) || [];
          if (!FILTERS[name])
            throw py.err(
              errorClass("TemplateAssertionError", ERRORS.Exception, "jinja2.exceptions"),
              `No filter named '${name}'.`,
            );
          v = FILTERS[name](v && v.safe !== undefined ? v.safe : v, ...(args ? run(`[${args}]`) : []));
        }
        return v;
      };
      const read = (name) => {
        const p = `${dir}/${name}`;
        if (!host.vfs.isFile(p))
          throw py.err(errorClass("TemplateNotFound", ERRORS.OSError, "jinja2.exceptions"), name);
        return host.vfs.read(p);
      };
      const split = (t) =>
        t.split(/(\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}|\{#[\s\S]*?#\})/).map((x, i, all) => {
          let s = x;
          if (i % 2 === 0) {
            if (/-[}%]\}$/.test(all[i - 1] || "")) s = s.trimStart();
            if (/^\{[{%]-/.test(all[i + 1] || "")) s = s.trimEnd();
            return { text: s };
          }
          if (s.startsWith("{#")) return { text: "" };
          const code = s.slice(2, -2).replace(/^-|-$/g, "").trim();
          return s.startsWith("{{") ? { expr: code } : { stmt: code };
        });
      function render(t) {
        const parts = split(t);
        let i = 0;
        let parent = null;
        const show = (v) => {
          if (v === null || v === undefined) return v === null ? "None" : "";
          if (v.safe !== undefined) return v.safe;
          return escape ? U.escapeHtml(py.str(v)).replace(/&quot;/g, "&#34;") : py.str(v);
        };
        // until one of the words that end a part; go: is anything written?
        const until = (ends, go) => {
          let out = "";
          for (; i < parts.length; i++) {
            const x = parts[i];
            if (x.text !== undefined) out += go ? x.text : "";
            else if (x.expr !== undefined) out += go ? show(value(x.expr)) : "";
            else {
              const word = /^\w+/.exec(x.stmt)[0];
              const rest = x.stmt.slice(word.length).trim();
              if (ends.includes(word)) return out;
              i++;
              if (word === "if") {
                let done = false;
                let on = go && py.truth(value(rest));
                for (;;) {
                  out += until(["elif", "else", "endif"], on);
                  done = done || on;
                  const s = (parts[i] || { stmt: "endif" }).stmt;
                  if (/^endif/.test(s)) break;
                  i++;
                  on = go && !done && (/^else/.test(s) || py.truth(value(s.slice(4))));
                }
              } else if (word === "for") {
                const [, names, list] = /^(.+?)\s+in\s+([\s\S]+)$/.exec(rest) || [];
                const all = go ? [...py.iter(value(list))] : [];
                const start = i;
                const keys = String(names).split(/\s*,\s*/);
                all.forEach((v, n) => {
                  i = start;
                  (keys.length > 1 ? [...py.iter(v)] : [v]).forEach((y, k) => env.v.set(keys[k], y));
                  env.v.set(
                    "loop",
                    dict({ index: n + 1, index0: n, first: !n, last: n === all.length - 1, length: all.length }),
                  );
                  out += until(["endfor", "else"], true);
                });
                if (!all.length) until(["endfor", "else"], false);
                if (parts[i] && /^else/.test(parts[i].stmt)) {
                  i++;
                  out += until(["endfor"], go && !all.length);
                }
              } else if (word === "set") {
                const [, name, code] = /^(\w+)\s*=\s*([\s\S]+)$/.exec(rest) || [];
                if (go) env.v.set(name, value(code));
              } else if (word === "block") {
                const text = until(["endblock"], go);
                if (parent) blocks[rest] = blocks[rest] === undefined ? text : blocks[rest];
                else out += blocks[rest] === undefined ? text : blocks[rest];
              } else if (word === "extends") {
                parent = value(rest);
                i--;
              } else if (word === "include") {
                if (go) out += render(read(value(rest)));
                i--;
              } else
                throw py.err(
                  errorClass("TemplateSyntaxError", ERRORS.Exception, "jinja2.exceptions"),
                  `Encountered unknown tag '${word}'.`,
                );
            }
          }
          return out;
        };
        const out = until([], true);
        return parent ? render(read(parent)) : out.replace(/\n$/, "");
      }
      return render(text);
    }

    /* ================================================================ Flask */
    const flask = () => {
      let cur = null; // the request that is being answered
      const outside = () =>
        py.err(
          "RuntimeError",
          "Working outside of request context.\n\nThis typically means that you attempted to use functionality that needed\nan active HTTP request. Consult the documentation on testing for\ninformation about how to avoid this problem.",
        );
      const httpError = Object.assign(new Class("HTTPException", [ERRORS.Exception]), {
        module: "werkzeug.exceptions",
      });
      const abortWith = (code, text) => {
        const c = Object.assign(new Class(nameOf(code).replace(/\W/g, ""), [httpError]), {
          module: "werkzeug.exceptions",
        });
        return py.err(c, `${code} ${nameOf(code)}: ${text || WHY[code] || ""}`, {
          code,
          description: text || WHY[code] || "",
        });
      };
      const lazy = (of, name) => ({
        typeName: "LocalProxy",
        getAttr: (n) => {
          if (!cur) throw outside();
          const v = of(cur)[n];
          if (v === undefined) throw py.err("AttributeError", `'${name}' object has no attribute '${n}'`);
          return v;
        },
        setAttr: (n, v) => {
          if (!cur) throw outside();
          of(cur)[n] = v;
        },
      });
      const cookie = (r, text) => (r.headers["Set-Cookie"] = [].concat(r.headers["Set-Cookie"] || [], text));
      /* The session: a dict that the client keeps in a signed cookie. */
      const session = new D(py);
      const secret = () =>
        cur && (cur.app.self.getAttr("secret_key") || cur.app.self.getAttr("config").get("SECRET_KEY"));
      session.set = function (k, v) {
        if (!cur) throw outside();
        if (!secret())
          throw py.err(
            "RuntimeError",
            "The session is unavailable because no secret key was set.  Set the secret_key on the application to something unique and secret.",
          );
        D.prototype.set.call(this, k, v);
      };
      const urlSafe = (t) => t.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const sign = (data) => urlSafe(U.b64(U.hex(`${secret()}|${data}`, 27))).slice(0, 27);
      const packed = () => {
        const data = urlSafe(U.b64(dumps(session, { separators: [",", ":"] })));
        const at = urlSafe(U.b64(String(Math.floor(world.now() / 1000)))).slice(0, 6);
        return `${data}.${at}.${sign(data)}`;
      };
      const openSession = (text) => {
        session.m.clear();
        const [data, , mark] = String(text || "").split(".");
        if (!data || !secret() || mark !== sign(data)) return;
        for (const [k, v] of loads(U.unb64(data.replace(/-/g, "+").replace(/_/g, "/"))).list) session.set(k, v);
      };
      const response = (body, status = 200, more = {}, type = "text/html; charset=utf-8") => {
        const r = { status: Number(status), body, headers: Object.assign({ "Content-Type": type }, more) };
        const attrs = {
          get_data: () => bytesText(body),
          set_cookie: ([k, v = ""], o = {}) => {
            const age = o.max_age === undefined || o.max_age === null ? null : nv(o.max_age);
            const until =
              age === null ? "" : `; Expires=${new Date(world.now() + age * 1000).toUTCString()}; Max-Age=${age}`;
            const flags = `${o.secure ? "; Secure" : ""}${o.httponly ? "; HttpOnly" : ""}; Path=${o.path || "/"}${o.samesite ? `; SameSite=${o.samesite}` : ""}`;
            cookie(r, `${k}=${v}${until}${flags}`);
          },
          delete_cookie: ([k]) => cookie(r, `${k}=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; Path=/`),
          data: body,
          mimetype: type.split(";")[0],
        };
        return thing("Response", attrs, {
          response: r,
          getAttr: (n) => (n === "status_code" ? r.status : n === "headers" ? headers(r.headers) : attrs[n]),
          setAttr: (n, v) => void (n === "status_code" ? (r.status = v) : (attrs[n] = v)),
          repr: () => `<Response ${body.length} bytes [${r.status} ${NAMES[r.status] || ""}]>`,
        });
      };
      const json = (v) =>
        response(dumps(v, { separators: [",", ":"], sort_keys: true }) + "\n", 200, {}, "application/json");
      const toResponse = (v, name) => {
        let body = v;
        let status;
        let more;
        if (v instanceof T) {
          [body, status, more] = v;
          if (status instanceof D || status instanceof Array) [more, status] = [status, undefined];
        }
        if (body === null || body === undefined)
          throw py.err(
            "TypeError",
            `The view function for '${name}' did not return a valid response. The function either returned None or ended without a return statement.`,
          );
        const r = body.response
          ? body
          : body instanceof D || Array.isArray(body)
            ? json(body)
            : typeof body === "string" || body instanceof Bytes
              ? response(bytesText(body))
              : null;
        if (!r)
          throw py.err(
            "TypeError",
            `The view function did not return a valid response. The return type must be a string, dict, list, tuple with headers or status, Response instance, or WSGI callable, but it was a ${typeName(body)}.`,
          );
        if (status !== undefined) r.response.status = Number(String(status).split(" ")[0]);
        for (const [k, x] of more instanceof D ? more.list : []) r.response.headers[k] = py.str(x);
        return r;
      };
      // "/users/<int:id>" → a pattern and the names in it
      const ruleOf = (path) => {
        const names = [];
        const re = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/<(?:(\w+):)?(\w+)>/g, (m, kind, name) => {
          names.push([name, kind || "string"]);
          return { int: "(\\d+)", float: "(\\d+\\.\\d+)", path: "(.+?)" }[kind] || "([^/]+)";
        });
        return { path, names, re: new RegExp(`^${re}$`) };
      };
      const Flask = Object.assign(new Class("Flask"), { module: "flask.app" });
      const templates = (app) => `${app.root}/${app.templates}`;
      Flask.make = ([name], kw) => {
        const app = {
          rules: [],
          before: [],
          after: [],
          errors: {},
          name: name === "__main__" ? VFS.base(py.o.file).replace(/\.py$/, "") : py.str(name),
          root: VFS.parent(at(py.o.file.startsWith("<") ? "x" : py.o.file)),
          templates: kw.template_folder || "templates",
        };
        const route =
          ([path], k = {}) =>
          ([f]) => {
            const methods = k.methods ? [...k.methods].map((m) => m.toUpperCase()) : ["GET"];
            const endpoint = k.endpoint || f.name || "view";
            app.rules.push(Object.assign(ruleOf(path), { methods, f, endpoint }));
            return f;
          };
        const verb = (m) => (a, k) => route(a, Object.assign({}, k, { methods: [m] }));
        const list =
          (to) =>
          ([f]) => (to.push(f), f);
        const logger = py.load("logging").attrs.getLogger;
        const config = Object.assign(
          new D(py, [
            ["DEBUG", false],
            ["TESTING", false],
            ["SECRET_KEY", null],
          ]),
          { kind: undefined },
        );
        const attrs = {
          name: app.name,
          route,
          get: verb("GET"),
          post: verb("POST"),
          put: verb("PUT"),
          delete: verb("DELETE"),
          patch: verb("PATCH"),
          add_url_rule: ([path, , f], k) => void route([path], k)([f || k.view_func]),
          before_request: list(app.before),
          after_request: list(app.after),
          teardown_appcontext: ([f]) => f,
          errorhandler:
            ([code]) =>
            ([f]) => ((app.errors[typeof code === "number" ? code : code.name] = f), f),
          register_blueprint: ([bp], k) => {
            const pre = (k && k.url_prefix) || bp.prefix || "";
            for (const r of bp.rules)
              app.rules.push(
                Object.assign(ruleOf(pre + r.path), {
                  methods: r.methods,
                  f: r.f,
                  endpoint: `${bp.name}.${r.endpoint}`,
                }),
              );
          },
          config,
          logger: null,
          run: ([h, p], k) => serve(app, k.host || h || "127.0.0.1", Number(k.port || p || 5000), !!k.debug),
          test_client: () => {
            const call =
              (m) =>
              ([path], k = {}) => {
                const r = answer(
                  app,
                  {
                    method: m,
                    path,
                    host: "localhost",
                    port: 80,
                    body: k.json ? dumps(k.json) : "",
                    headers: k.json ? { "Content-Type": "application/json" } : {},
                  },
                  "127.0.0.1",
                );
                return thing("TestResponse", {
                  status_code: r.status,
                  data: r.body,
                  get_json: () => loads(r.body),
                  json: r.type === "application/json" ? loads(r.body) : null,
                  text: r.body,
                });
              };
            return thing("FlaskClient", {
              get: call("GET"),
              post: call("POST"),
              put: call("PUT"),
              delete: call("DELETE"),
            });
          },
          app_context: () => thing("AppContext", { __enter__: () => null, __exit__: () => false }),
          static_folder: "static",
          debug: false,
          json: thing("DefaultJSONProvider", {}),
        };
        const self = thing("Flask", attrs, { app, repr: () => `<Flask '${app.name}'>` });
        const get = self.getAttr;
        self.getAttr = (n) => {
          if (n !== "logger") return get(n);
          const l = logger([app.name]);
          return l;
        };
        app.self = self;
        app.answer = (req, src) => answer(app, req, src);
        app.run = (name, port, debug) => serve(app, name, port, debug);
        return self;
      };
      function answer(app, req, src) {
        const [path, q = ""] = req.path.split("?");
        const h = headerMap(req);
        const header = (name) => (Object.entries(h).find(([k]) => k.toLowerCase() === name) || [])[1] || "";
        const type = header("content-type");
        const sent = /^multipart\//.test(type) ? parts(req.body || "", type) : null;
        const form = sent ? sent.form : /x-www-form-urlencoded/.test(type) ? query(req.body || "") : [];
        const cookies = header("cookie")
          .split(/;\s*/)
          .filter((c) => c.includes("="))
          .map((c) => [c.slice(0, c.indexOf("=")), c.slice(c.indexOf("=") + 1).replace(/^"(.*)"$/, "$1")]);
        const basic = /^Basic (.+)$/i.exec(header("authorization"));
        const [account, ...password] = basic ? U.unb64(basic[1]).split(":") : [];
        const top = `${req.scheme || "http"}://${h.Host}/`;
        const lost = (k) =>
          abortWith(
            400,
            `The browser (or proxy) sent a request that this server could not understand.${app.debug ? `\nKeyError: '${k}'` : ""}`,
          );
        const getJson = (a, k = {}) => {
          if (!/json/.test(type) && !k.force) {
            if (k.silent) return null;
            throw abortWith(415);
          }
          try {
            return loads(req.body || "");
          } catch (e) {
            if (k.silent) return null;
            throw abortWith(400, "The browser (or proxy) sent a request that this server could not understand.");
          }
        };
        const before = cur;
        const rule = app.rules.map((r) => [r, r.re.exec(decodeURIComponent(path))]).filter(([, m]) => m);
        const hit = rule.find(
          ([r]) => r.methods.includes(req.method) || (req.method === "HEAD" && r.methods.includes("GET")),
        );
        cur = {
          request: {
            method: req.method,
            path: decodeURIComponent(path),
            full_path: `${path}?${q}`,
            url: `${req.scheme || "http"}://${h.Host}${req.path}`,
            base_url: `${req.scheme || "http"}://${h.Host}${path}`,
            host: h.Host,
            scheme: req.scheme || "http",
            remote_addr: src,
            query_string: new Bytes(q),
            args: multi(query(q), lost),
            form: multi(form, lost),
            values: multi(query(q).concat(form), lost),
            files: multi(sent ? sent.files : [], lost),
            cookies: new D(py, cookies),
            headers: headers(h),
            content_type: type || null,
            mimetype: type.replace(/;.*/, "").trim(),
            content_length: req.body ? IG.httpHead.bytes(req.body) : null,
            authorization: basic
              ? thing("Authorization", { type: "basic", username: account, password: password.join(":") })
              : /^Bearer /i.test(header("authorization"))
                ? thing("Authorization", { type: "bearer", token: header("authorization").slice(7) })
                : null,
            referrer: header("referer") || null,
            host_url: top,
            url_root: top,
            root_url: top,
            is_secure: req.scheme === "https",
            access_route: [src],
            blueprint: hit && hit[0].endpoint.includes(".") ? hit[0].endpoint.split(".")[0] : null,
            url_rule: hit
              ? thing("Rule", { rule: hit[0].path, endpoint: hit[0].endpoint }, { text: () => hit[0].path })
              : null,
            data: new Bytes(req.body || ""),
            is_json: /json/.test(type),
            get_json: getJson,
            get_data: ([b], k = {}) => (k.as_text ? req.body || "" : new Bytes(req.body || "")),
            endpoint: hit ? hit[0].endpoint : null,
            user_agent: thing("UserAgent", { string: h["User-Agent"] }, { text: () => h["User-Agent"] }),
            environ: dict({}),
          },
          g: { get: ([k, or = null]) => (cur.g[k] === undefined ? or : cur.g[k]) },
          app,
        };
        openSession((cookies.find(([k]) => k === "session") || [])[1]);
        const kept = dumps(session);
        Object.defineProperty(cur.request, "json", { get: () => getJson([], {}) });
        const failed = (e) => {
          const own = e.obj.cls.is(httpError);
          const code = own ? e.obj.attrs.code : 500;
          const f = app.errors[code] || e.obj.cls.mro.map((c) => app.errors[c.name]).find(Boolean);
          if (!own && !(f && !app.errors[code])) {
            const day = IG.strftime("%Y-%m-%d %H:%M:%S", world.now());
            py.o.err(`[${day},417] ERROR in app: Exception on ${path} [${req.method}]\n${called(e, FLASK)}`);
          }
          if (f)
            return guarded(
              () => toResponse(py.call(f, [e.obj]), f.name),
              () => response(page(500), 500),
            );
          return response(page(code, own ? e.obj.attrs.description : undefined), code);
        };
        let r = guarded(() => {
          for (const f of app.before) {
            const v = py.call(f, []);
            if (v !== null) return toResponse(v, f.name);
          }
          if (!hit) {
            const file = /^\/static\/(.+)$/.exec(path);
            const p = file && VFS.norm(`${app.root}/static/${file[1]}`);
            if (p && host.vfs.isFile(p) && host.canRead(sh.user, p))
              return response(
                host.vfs.read(p),
                200,
                {},
                IG.nginx.TYPES[p.split(".").pop()] || "application/octet-stream",
              );
            if (rule.length) throw abortWith(405);
            const slash = app.rules.find((x) => x.path === path + "/");
            if (slash) return redirect([path + "/"], { code: 308 });
            throw abortWith(404);
          }
          const [one, m] = hit;
          const kw = Object.fromEntries(
            one.names.map(([n, kind], i) => [
              n,
              kind === "int" ? Number(m[i + 1]) : kind === "float" ? new F(Number(m[i + 1])) : m[i + 1],
            ]),
          );
          return toResponse(py.call(one.f, [], kw), one.endpoint);
        }, failed);
        if (r.error) return r;
        for (const f of app.after) r = guarded(() => py.call(f, [r]), failed);
        if (dumps(session) !== kept)
          cookie(
            r.response,
            session.list.length
              ? `session=${packed()}; HttpOnly; Path=/`
              : "session=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; HttpOnly; Path=/",
          );
        cur = before;
        const { status, body, headers: out } = r.response;
        const text = bytesText(body);
        return {
          status,
          body: req.method === "HEAD" ? "" : text,
          length: IG.httpHead.bytes(text),
          type: out["Content-Type"],
          headers: out,
          location: out.Location,
          server: `Werkzeug/3.1.3 Python/${py.o.version}`,
        };
      }
      function serve(app, name, port, debug) {
        app.debug = debug;
        app.self.attrs.debug = debug;
        const ip = host.ip;
        py.o.out(` * Serving Flask app '${app.shown || app.name}'\n * Debug mode: ${debug ? "on" : "off"}\n`);
        try {
          bind(port);
        } catch (e) {
          if (!(e instanceof PyErr) || e.obj.attrs.errno !== 98) throw e;
          py.o.err(
            `Address already in use\nPort ${port} is in use by another program. Either identify and stop that program, or start the server with a different port.\n`,
          );
          throw py.err("SystemExit", 1);
        }
        const all = /^(0\.0\.0\.0|::|)$/.test(name);
        py.o.err(
          `WARNING: This is a development server. Do not use it in a production deployment. Use a production WSGI server instead.\n${all ? ` * Running on all addresses (0.0.0.0)\n * Running on http://127.0.0.1:${port}\n * Running on http://${ip}:${port}\n` : ` * Running on http://${name}:${port}\n`}Press CTRL+C to quit\n${debug ? ` * Restarting with stat\n * Debugger is active!\n * Debugger PIN: ${String(100 + (U.hash(app.name) % 900))}-${String(100 + (U.hash(app.name + 1) % 900))}-${String(100 + (U.hash(app.name + 2) % 900))}\n` : ""}`,
        );
        throw new Endless({
          host: name,
          port,
          handle: (req, src) => {
            const r = answer(app, req, src);
            const day = IG.strftime("%d/%b/%Y %H:%M:%S", world.now());
            if (!r.error) py.o.err(`${src} - - [${day}] "${req.method} ${req.path} HTTP/1.1" ${r.status} -\n`);
            return r;
          },
        });
      }
      const redirect = ([to], kw = {}) =>
        response(
          `<!doctype html>\n<html lang=en>\n<title>Redirecting...</title>\n<h1>Redirecting...</h1>\n<p>You should be redirected automatically to the target URL: <a href="${to}">${to}</a>. If not, click the link.\n`,
          kw.code || 302,
          { Location: to },
        );
      const context = (kw) => Object.assign({ request, g, url_for: urlFor }, kw);
      const current = () => apps[0];
      const apps = [];
      const make = Flask.make;
      Flask.make = (a, kw) => {
        const s = make(a, kw);
        apps.push(s.app);
        return s;
      };
      const urlFor = ([name], kw = {}) => {
        if (name === "static") return `/static/${kw.filename}`;
        const app = current();
        const r = app && app.rules.find((x) => x.endpoint === name);
        if (!r)
          throw py.err(
            errorClass("BuildError", ERRORS.LookupError, "werkzeug.routing.exceptions"),
            `Could not build url for endpoint '${name}'.`,
          );
        return r.path.replace(/<(?:\w+:)?(\w+)>/g, (m, k) => py.str(kw[k]));
      };
      const request = lazy((c) => c.request, "Request");
      const g = lazy((c) => c.g, "_AppCtxGlobals");
      const Blueprint = Object.assign(new Class("Blueprint"), {
        make: ([name], kw) => {
          const rules = [];
          const route =
            ([path], k = {}) =>
            ([f]) => {
              rules.push({ path, methods: k.methods ? [...k.methods] : ["GET"], f, endpoint: f.name });
              return f;
            };
          const verb = (m) => (a, k) => route(a, Object.assign({}, k, { methods: [m] }));
          return thing(
            "Blueprint",
            { route, get: verb("GET"), post: verb("POST"), delete: verb("DELETE"), put: verb("PUT") },
            { rules, name, prefix: kw.url_prefix || "" },
          );
        },
      });
      return new Module("flask", {
        Flask,
        Blueprint,
        request,
        g,
        session,
        current_app: { typeName: "LocalProxy", getAttr: (n) => (current() ? current().self.getAttr(n) : undefined) },
        jsonify: (a, kw) => json(a.length > 1 ? a : a.length ? a[0] : dict(kw)),
        render_template: ([name], kw) => {
          const app = current();
          const dir = templates(app);
          const p = `${dir}/${name}`;
          if (!host.vfs.isFile(p))
            throw py.err(errorClass("TemplateNotFound", ERRORS.OSError, "jinja2.exceptions"), name);
          return jinja(host.vfs.read(p), context(kw), dir, /\.(html?|xml)$/.test(name));
        },
        render_template_string: ([text], kw) => jinja(text, context(kw), current() ? templates(current()) : "/", true),
        redirect,
        url_for: urlFor,
        abort: ([code, text]) => {
          throw abortWith(code, text);
        },
        make_response: (a) => toResponse(a.length > 1 ? tuple(a) : a[0], "make_response"),
        Response: Object.assign(new Class("Response"), {
          make: ([body = "", status], kw) =>
            response(
              bytesText(body),
              kw.status || status || 200,
              kw.headers ? Object.fromEntries(kw.headers.list) : {},
              kw.mimetype || kw.content_type || "text/html; charset=utf-8",
            ),
        }),
        send_file: ([name], kw = {}) => {
          const p = at(name);
          if (!host.vfs.isFile(p)) throw oserror("FileNotFoundError", 2, "No such file or directory", name);
          const as = kw.as_attachment
            ? { "Content-Disposition": `attachment; filename=${kw.download_name || VFS.base(p)}` }
            : {};
          return response(
            host.vfs.read(p),
            200,
            as,
            kw.mimetype || IG.nginx.TYPES[p.split(".").pop()] || "application/octet-stream",
          );
        },
        send_from_directory: ([dir, name]) => {
          const p = at(`${dir}/${name}`);
          if (!host.vfs.isFile(p)) throw abortWith(404);
          return response(host.vfs.read(p), 200, {}, IG.nginx.TYPES[p.split(".").pop()] || "application/octet-stream");
        },
        escape: ([t]) => U.escapeHtml(py.str(t)),
        flash: () => null,
        __version__: "3.1.0",
      });
    };

    /* ================================================================ FastAPI */
    // the name of a type in an annotation: int, str, list[str], Optional[int], int | None
    const typeOf = (node) => {
      if (!node) return null;
      if (node.k === "name") return { name: node.id };
      if (node.k === "const" && node.v === null) return { name: "None" };
      if (node.k === "const") return { name: String(node.v) };
      if (node.k === "attr") return { name: node.name };
      if (node.k === "bin") {
        const [l, r] = [typeOf(node.l), typeOf(node.r)];
        return r && r.name === "None" ? Object.assign({ none: true }, l) : l;
      }
      if (node.k === "index") {
        const name = (typeOf(node.e) || {}).name;
        const inner = node.i.k === "tuple" ? node.i.items.map(typeOf) : [typeOf(node.i)];
        if (name === "Optional") return Object.assign({}, inner[0], { none: true });
        if (name === "Union") return Object.assign({}, inner[0], { none: inner.some((x) => x.name === "None") });
        if (name === "Annotated") return inner[0];
        return { name, of: inner };
      }
      return null;
    };
    // a value of a request as its type: {v} or {bad: {type, msg}}
    const convert = (raw, type, env) => {
      const name = type && type.name;
      if (raw === null && (!type || type.none)) return { v: null };
      const text = typeof raw === "string" ? raw : null;
      if (name === "int") {
        if (typeof raw === "number") return { v: raw };
        if (text !== null && /^\s*[-+]?\d+\s*$/.test(text)) return { v: Number(text) };
        return {
          bad:
            text === null
              ? { type: "int_type", msg: "Input should be a valid integer" }
              : { type: "int_parsing", msg: "Input should be a valid integer, unable to parse string as an integer" },
        };
      }
      if (name === "float") {
        if (raw instanceof F || typeof raw === "number") return { v: raw instanceof F ? raw : new F(raw) };
        if (text !== null && text.trim() && !Number.isNaN(Number(text))) return { v: new F(Number(text)) };
        return {
          bad: { type: "float_parsing", msg: "Input should be a valid number, unable to parse string as a number" },
        };
      }
      if (name === "bool") {
        if (typeof raw === "boolean") return { v: raw };
        const t = String(text ?? raw).toLowerCase();
        if (/^(true|1|yes|on|t|y)$/.test(t)) return { v: true };
        if (/^(false|0|no|off|f|n)$/.test(t)) return { v: false };
        return { bad: { type: "bool_parsing", msg: "Input should be a valid boolean, unable to interpret input" } };
      }
      if (name === "str" && typeof raw !== "string")
        return { bad: { type: "string_type", msg: "Input should be a valid string" } };
      const cls = name && env && env.lookup(name);
      if (cls instanceof Class && cls.pydantic && raw instanceof D) return modelOf(cls, raw, env);
      return { v: raw };
    };
    const BaseModel = Object.assign(new Class("BaseModel"), { module: "pydantic.main", pydantic: true });
    const fieldsOf = (cls) => {
      const out = [];
      for (const c of cls.mro.slice().reverse()) for (const [n, node] of c.fields || []) out.push([n, typeOf(node)]);
      return out;
    };
    /** An object of a model from a dictionary: {v} or {errors}. */
    function modelOf(cls, data, env) {
      const errors = [];
      const obj = new Obj(cls);
      for (const [n, type] of fieldsOf(cls)) {
        const def = cls.find(n);
        const or = def && def.pyField ? def.or : def;
        if (!data.has(n)) {
          if (or !== undefined) obj.attrs[n] = def && def.factory ? py.call(def.factory, []) : or;
          else errors.push({ type: "missing", loc: [n], msg: "Field required", input: data });
          continue;
        }
        const r = convert(data.get(n), type, env || (cls.env && cls.env));
        if (r.errors) errors.push(...r.errors.map((e) => Object.assign({}, e, { loc: [n].concat(e.loc) })));
        else if (r.bad) errors.push({ type: r.bad.type, loc: [n], msg: r.bad.msg, input: data.get(n) });
        else obj.attrs[n] = r.v;
      }
      return errors.length ? { errors } : { v: obj };
    }
    const plain = (v) =>
      v instanceof Obj && v.cls.pydanticAll()
        ? new D(
            py,
            Object.entries(v.attrs).map(([k, x]) => [k, plain(x)]),
          )
        : v instanceof T || Array.isArray(v)
          ? v.map(plain)
          : v instanceof D
            ? new D(
                py,
                v.list.map(([k, x]) => [k, plain(x)]),
              )
            : v;
    Class.prototype.pydanticAll = function () {
      return this.mro.some((c) => c.pydantic);
    };
    BaseModel.make = (a, kw, cls) => {
      const r = modelOf(cls, dict(kw), cls.env);
      if (r.errors)
        throw py.err(
          errorClass("ValidationError", ERRORS.ValueError, "pydantic_core._pydantic_core"),
          `${r.errors.length} validation error${r.errors.length > 1 ? "s" : ""} for ${cls.name}\n${r.errors.map((e) => `${e.loc.join(".")}\n  ${e.msg} [type=${e.type}, input_value=${py.repr(e.input)}, input_type=${typeName(e.input)}]\n    For further information visit https://errors.pydantic.dev/2.10/v/${e.type}`).join("\n")}`,
        );
      return r.v;
    };
    Object.assign(BaseModel.attrs, {
      model_dump: method(([o]) => plain(o)),
      dict: method(([o]) => plain(o)),
      model_dump_json: method(([o]) => dumps(plain(o), { separators: [",", ":"], ensure_ascii: false })),
      __repr__: method(
        ([o]) =>
          `${o.cls.name}(${Object.entries(o.attrs)
            .map(([k, v]) => `${k}=${py.repr(v)}`)
            .join(", ")})`,
      ),
      __str__: method(([o]) =>
        Object.entries(o.attrs)
          .map(([k, v]) => `${k}=${py.repr(v)}`)
          .join(" "),
      ),
    });
    const pydantic = () =>
      new Module("pydantic", {
        BaseModel,
        Field: ([or], kw) => ({
          pyField: true,
          or: or !== undefined ? (or === null && !("default" in kw) ? undefined : or) : kw.default,
          factory: kw.default_factory,
        }),
        __version__: "2.10.3",
      });
    const jsonResponse = (body, status = 200, more = {}, type = "application/json") => ({
      typeName: "Response",
      fast: { status, body, type, headers: more },
      getAttr: (n) => (n === "status_code" ? status : n === "headers" ? headers(more) : undefined),
      setAttr: () => {},
    });
    const compact = (v) => dumps(plain(v), { separators: [",", ":"], ensure_ascii: false });
    const makeResponse = (type, text) =>
      Object.assign(new Class("Response"), {
        make: ([content = "", status], kw) =>
          jsonResponse(
            text(kw.content !== undefined ? kw.content : content),
            kw.status_code || status || 200,
            kw.headers ? Object.fromEntries(kw.headers.list) : {},
            kw.media_type || type,
          ),
      });
    const RESPONSES = {
      JSONResponse: makeResponse("application/json", compact),
      HTMLResponse: makeResponse("text/html; charset=utf-8", bytesText),
      PlainTextResponse: makeResponse("text/plain; charset=utf-8", bytesText),
      Response: makeResponse("text/plain", bytesText),
      RedirectResponse: Object.assign(new Class("RedirectResponse"), {
        make: ([url], kw) => jsonResponse("", kw.status_code || 307, { location: url || kw.url }),
      }),
      FileResponse: Object.assign(new Class("FileResponse"), {
        make: ([p]) =>
          jsonResponse(
            open([p], {}).attrs.read([]),
            200,
            {},
            IG.nginx.TYPES[String(p).split(".").pop()] || "application/octet-stream",
          ),
      }),
    };
    const HTTPException = errorClass("HTTPException", ERRORS.Exception, "fastapi.exceptions");
    HTTPException.make = ([code, detail], kw, cls) => {
      const status = kw.status_code ?? code;
      const text = kw.detail ?? detail ?? nameOf(status);
      return new Obj(cls, { args: tuple([status, text]), status_code: status, detail: text });
    };
    const fastapi = () => {
      const router = (prefix = "") => {
        const rules = [];
        const route =
          (verb) =>
          ([path], k = {}) =>
          ([f]) => {
            const names = [];
            const re = (prefix + path)
              .replace(/[.*+?^$()|[\]\\]/g, "\\$&")
              .replace(/\{(\w+)(:path)?\}/g, (m, n, all) => {
                names.push(n);
                return all ? "(.+)" : "([^/]+)";
              });
            rules.push({
              verb,
              path: prefix + path,
              names,
              re: new RegExp(`^${re}$`),
              f,
              status: k.status_code,
              html: k.response_class && k.response_class.name,
            });
            return f;
          };
        return {
          rules,
          verbs: Object.fromEntries(
            ["get", "post", "put", "delete", "patch", "options", "head"].map((v) => [v, route(v.toUpperCase())]),
          ),
        };
      };
      const make = (a, kw) => {
        const { rules, verbs } = router();
        const app = {
          rules,
          title: kw.title || "FastAPI",
          version: kw.version || "0.1.0",
          start: [],
          stop: [],
          asgi: true,
        };
        const self = thing(
          "FastAPI",
          Object.assign({}, verbs, {
            include_router: ([r], k) => {
              const pre = (k && k.prefix) || "";
              for (const x of r.rules)
                rules.push(
                  pre
                    ? Object.assign({}, x, { path: pre + x.path, re: new RegExp(x.re.source.replace("^", "^" + pre)) })
                    : x,
                );
            },
            on_event:
              ([what]) =>
              ([f]) => ((what === "startup" ? app.start : app.stop).push(f), f),
            middleware:
              () =>
              ([f]) =>
                f,
            add_middleware: () => null,
            mount: () => null,
            title: app.title,
            state: thing("State", {}),
          }),
          { app },
        );
        app.answer = (req, src) => answer(app, req, src);
        return self;
      };
      function answer(app, req, src) {
        const [path, q = ""] = req.path.split("?");
        const out = (status, body, type = "application/json", more = {}) => ({
          status,
          body: req.method === "HEAD" ? "" : body,
          length: IG.httpHead.bytes(body),
          type,
          headers: Object.assign({ "content-type": type }, more),
          location: more.location,
          server: "uvicorn",
        });
        const hits = app.rules.map((r) => [r, r.re.exec(decodeURIComponent(path))]).filter(([, m]) => m);
        const hit = hits.find(([r]) => r.verb === req.method);
        if (!hit) {
          if (/^\/docs\/?$/.test(path) && !hits.length)
            return out(
              200,
              `\n    <!DOCTYPE html>\n    <html>\n    <head>\n    <link type="text/css" rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui.css">\n    <title>${app.title} - Swagger UI</title>\n    </head>\n    <body>\n    <div id="swagger-ui">\n    </div>\n    </body>\n    </html>\n    `,
              "text/html; charset=utf-8",
            );
          if (path === "/openapi.json" && !hits.length)
            return out(
              200,
              JSON.stringify({
                openapi: "3.1.0",
                info: { title: app.title, version: app.version },
                paths: Object.fromEntries(
                  app.rules.map((r) => [
                    r.path,
                    {
                      [r.verb.toLowerCase()]: {
                        summary: r.f.name.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
                        operationId: `${r.f.name}_${r.path.replace(/\W/g, "_")}_${r.verb.toLowerCase()}`,
                      },
                    },
                  ]),
                ),
              }),
            );
          return hits.length ? out(405, '{"detail":"Method Not Allowed"}') : out(404, '{"detail":"Not Found"}');
        }
        const [rule, m] = hit;
        const failed = (e) => {
          if (e.obj.cls.is(HTTPException))
            return out(e.obj.attrs.status_code, compact(dict({ detail: e.obj.attrs.detail })));
          const lines = called(e, STARLETTE.concat([rule.f.coro ? ASYNC : SYNC]));
          return Object.assign(out(500, "Internal Server Error", "text/plain; charset=utf-8"), {
            log: `ERROR:    Exception in ASGI application\n${lines}`, // after the line of the request
          });
        };
        return guarded(() => {
          const args = {};
          const errors = [];
          const params = query(q);
          const { f } = rule;
          const bad = (loc, b, input) => errors.push({ type: b.type, loc, msg: b.msg, input });
          for (const p of f.params || []) {
            const type = typeOf(p.type);
            const cls = type && f.env.lookup(type.name);
            const at_ = rule.names.indexOf(p.name);
            const def = p.value && p.value.depends;
            if (def) args[p.name] = py.call(p.value.depends, []);
            else if (type && type.name === "Request")
              args[p.name] = thing("Request", {
                client: thing("Address", { host: src, port: 51522 }),
                headers: headers(headerMap(req)),
                method: req.method,
                url: thing("URL", { path }, { text: () => `http://${req.host}:${req.port}${req.path}` }),
                query_params: new D(py, params),
                json: () => loads(req.body || ""),
              });
            else if (at_ >= 0) {
              const r = convert(m[at_ + 1], type);
              if (r.bad) bad(["path", p.name], r.bad, m[at_ + 1]);
              else args[p.name] = r.v;
            } else if ((cls instanceof Class && cls.pydanticAll()) || (type && /^(dict|Dict)$/.test(type.name))) {
              let data;
              try {
                data = loads(req.body || "");
              } catch (e) {
                errors.push(
                  req.body
                    ? {
                        type: "json_invalid",
                        loc: ["body", 0],
                        msg: "JSON decode error",
                        input: dict({}),
                        ctx: dict({ error: "Expecting value" }),
                      }
                    : { type: "missing", loc: ["body"], msg: "Field required", input: null },
                );
                continue;
              }
              if (!(cls instanceof Class)) args[p.name] = data;
              else {
                const r =
                  data instanceof D
                    ? modelOf(cls, data, f.env)
                    : {
                        errors: [
                          {
                            type: "model_attributes_type",
                            loc: [],
                            msg: "Input should be a valid dictionary or object to extract fields from",
                            input: data,
                          },
                        ],
                      };
                if (r.errors)
                  errors.push(...r.errors.map((e) => Object.assign({}, e, { loc: ["body"].concat(e.loc) })));
                else args[p.name] = r.v;
              }
            } else {
              const e = params.find(([k]) => k === p.name);
              const or = p.value && p.value.pyField ? p.value.or : p.value;
              if (!e) {
                if ("value" in p && or !== undefined) args[p.name] = or;
                else bad(["query", p.name], { type: "missing", msg: "Field required" }, null);
                continue;
              }
              const r = convert(e[1], type);
              if (r.bad) bad(["query", p.name], r.bad, e[1]);
              else args[p.name] = r.v;
            }
          }
          if (errors.length)
            return out(422, compact(dict({ detail: errors.map((e) => dict(Object.assign({}, e, { loc: e.loc }))) })));
          const v = py.call(f, [], args);
          if (v && v.fast) return out(v.fast.status, v.fast.body, v.fast.type, v.fast.headers);
          if (
            /^(HTML|PlainText)Response$/.test(rule.html || "") ||
            (v && typeof v === "string" && rule.html === "Response")
          )
            return out(
              rule.status || 200,
              bytesText(v),
              /HTML/.test(rule.html) ? "text/html; charset=utf-8" : "text/plain; charset=utf-8",
            );
          return out(rule.status || 200, compact(v));
        }, failed);
      }
      const from = ([or], kw) => ({ pyField: true, or: or !== undefined ? or : kw.default });
      const APIRouter = Object.assign(new Class("APIRouter"), {
        make: (a, kw) => {
          const r = router(kw.prefix || "");
          return thing("APIRouter", r.verbs, { rules: r.rules });
        },
      });
      const m = new Module(
        "fastapi",
        Object.assign(
          {
            FastAPI: Object.assign(new Class("FastAPI"), { make }),
            APIRouter,
            HTTPException,
            Request: new Class("Request"),
            Depends: ([f]) => ({ depends: f }),
            Query: from,
            Path: from,
            Body: from,
            Header: from,
            Form: from,
            status: thing("status", {
              HTTP_200_OK: 200,
              HTTP_201_CREATED: 201,
              HTTP_204_NO_CONTENT: 204,
              HTTP_400_BAD_REQUEST: 400,
              HTTP_401_UNAUTHORIZED: 401,
              HTTP_404_NOT_FOUND: 404,
            }),
            __version__: "0.115.6",
          },
          { Response: RESPONSES.Response },
        ),
      );
      return m;
    };
    const responses = () => (py.tryLoad("fastapi") ? new Module("fastapi.responses", RESPONSES) : null);

    /* ================================================================ the servers of apps: uvicorn, gunicorn */
    /** "main:app" → the app object of a module of the program. */
    function find(spec) {
      const [mod, name = "app"] = spec.split(":");
      const m = py.load(mod);
      const app = m.attrs[name.replace(/\(\)$/, "")];
      return { m, app: app instanceof Fn && /\(\)$/.test(name) ? py.call(app, []) : app, mod, name };
    }
    function uvicornRun(app, name, port) {
      const info = (text) => py.o.err(`INFO:     ${text}\n`);
      info(`Started server process [${py.o.pid || 1}]`);
      info("Waiting for application startup.");
      for (const f of (app.app && app.app.start) || []) py.call(f, []);
      info("Application startup complete.");
      try {
        bind(port);
      } catch (e) {
        if (!(e instanceof PyErr)) throw e;
        py.o.err(
          `ERROR:    [Errno ${e.obj.attrs.errno}] error while attempting to bind on address ('${name}', ${port}): ${String(e.obj.attrs.strerror).toLowerCase()}\n`,
        );
        info("Waiting for application shutdown.");
        info("Application shutdown complete.");
        throw py.err("SystemExit", 1);
      }
      info(`Uvicorn running on http://${name}:${port} (Press CTRL+C to quit)`);
      throw new Endless({
        host: name,
        port,
        ask() {
          info("Shutting down");
          info("Waiting for application shutdown.");
          for (const f of (app.app && app.app.stop) || []) py.call(f, []);
          info("Application shutdown complete.");
          info(`Finished server process [${py.o.pid || 1}]`);
          // the signal is raised again at the end: process 1 of a container ignores it
          return py.o.pid === 1 ? 0 : undefined;
        },
        handle: (req, src) => {
          const r = app.app.answer(req, src);
          const from = 40000 + (U.hash(src + world.now()) % 20000);
          if (!r.error)
            py.o.out(
              `INFO:     ${src}:${from} - "${req.method} ${req.path} HTTP/1.1" ${r.status} ${nameOf(r.status).replace(/Ok/, "OK")}\n`,
            );
          if (r.log) py.o.err(r.log);
          return r;
        },
      });
    }
    const gunicornSays = (pid, text, level = "INFO") =>
      py.o.err(`[${IG.strftime("%Y-%m-%d %H:%M:%S +0000", world.now())}] [${pid}] [${level}] ${text}\n`);
    // where gunicorn loads the app: file, line, function, the line of the program, where its call starts and ends
    const LOADING = [
      ["gunicorn/arbiter.py", 608, "spawn_worker", "", "worker.init_process", "()"],
      ["gunicorn/workers/base.py", 135, "init_process", "", "self.load_wsgi", "()"],
      ["gunicorn/workers/base.py", 147, "load_wsgi", "self.wsgi = ", "self.app.wsgi", "()"],
      ["gunicorn/app/base.py", 66, "wsgi", "self.callable = ", "self.load", "()"],
      ["gunicorn/app/wsgiapp.py", 57, "load", "return ", "self.load_wsgiapp", "()"],
      ["gunicorn/app/wsgiapp.py", 47, "load_wsgiapp", "return ", "util.import_app", "(self.app_uri)"],
      ["gunicorn/util.py", 370, "import_app", "mod = ", "importlib.import_module", "(module)"],
    ];
    /** gunicorn before it has the app: the master listens and starts its workers. */
    function gunicornStart(name, port, o = {}) {
      const line = gunicornSays;
      const pid = py.o.pid || 1;
      line(pid, "Starting gunicorn 23.0.0");
      try {
        bind(port);
      } catch (e) {
        if (!(e instanceof PyErr)) throw e;
        for (let i = 0; i < 5; i++) {
          line(pid, `Connection in use: ('${name}', ${port})`, "ERROR");
          line(pid, "Retrying in 1 second.", "ERROR");
        }
        line(pid, `Can't connect to ('${name}', ${port})`, "ERROR");
        throw py.err("SystemExit", 1);
      }
      line(pid, `Listening at: http://${name}:${port} (${pid})`);
      line(pid, `Using worker: ${o.worker || "sync"}`);
      for (let i = 0; i < (o.workers || 1); i++) line(pid + 6 + i, `Booting worker with pid: ${pid + 6 + i}`);
    }
    /** The worker cannot load the app: the master gives up. e: an exception, or the text of what is wrong. */
    function gunicornFails(e, site) {
      const pid = py.o.pid || 1;
      const code = typeof e === "string" ? 4 : 3;
      if (code === 4) py.o.err(e + "\n");
      else {
        gunicornSays(pid + 6, "Exception in worker process", "ERROR");
        const [head, ...rest] = py.traceback(e).split("\n");
        const marks = (before, callee, args) =>
          py.old(11) || (py.old(13) && !before)
            ? ""
            : `    ${" ".repeat(before.length)}${(py.old(13) ? "^" : "~").repeat(callee.length)}${"^".repeat(args.length)}\n`;
        const own = LOADING.map(
          ([file, n, fn, before, callee, args]) =>
            `  File "${site}/${file}", line ${n}, in ${fn}\n    ${before}${callee}${args}\n${marks(before, callee, args)}`,
        );
        py.o.err(`${head}\n${own.join("")}${rest.join("\n")}`);
      }
      gunicornSays(pid + 6, `Worker exiting (pid: ${pid + 6})`);
      gunicornSays(pid, `Worker (pid:${pid + 6}) exited with code ${code}`, "ERROR");
      gunicornSays(pid, "Shutting down: Master", "ERROR");
      gunicornSays(pid, `Reason: ${code === 4 ? "App failed to load" : "Worker failed to boot"}.`, "ERROR");
      return code;
    }
    function gunicornRun(app, name, port, o = {}) {
      throw new Endless({
        host: name,
        port,
        ask(sig) {
          const pid = py.o.pid || 1;
          gunicornSays(pid, `Handling signal: ${sig.toLowerCase()}`);
          for (let i = 0; i < (o.workers || 1); i++) gunicornSays(pid + 6 + i, `Worker exiting (pid: ${pid + 6 + i})`);
          gunicornSays(pid, "Shutting down: Master");
          return 0;
        },
        handle: (req, src) => {
          const r = Object.assign({}, app.app.answer(req, src), { server: "gunicorn" });
          if (o.access && !r.error)
            py.o.out(
              `${src} - - [${IG.strftime("%d/%b/%Y:%H:%M:%S +0000", world.now())}] "${req.method} ${req.path} HTTP/1.1" ${r.status} ${String(r.body || "").length} "-" "${req.agent || "curl/7.81.0"}"\n`,
            );
          return r;
        },
      });
    }
    const uvicorn = () =>
      new Module("uvicorn", {
        run: ([app], kw) =>
          uvicornRun(typeof app === "string" ? find(app).app : app, kw.host || "127.0.0.1", Number(kw.port || 8000)),
        __version__: "0.32.1",
      });

    /* ================================================================ http.server */
    const base = new Class("BaseHTTPRequestHandler");
    base.module = "http.server";
    const day = () => IG.strftime("%d/%b/%Y %H:%M:%S", world.now());
    const log = (self, text) => py.o.err(`${self.attrs.client_address[0]} - - [${day()}] ${text}\n`);
    Object.assign(base.attrs, {
      server_version: "BaseHTTP/0.6",
      send_response: method(([self, code]) => {
        self.reply.status = nv(code);
        py.call(py.attr(self, "log_request"), [code]);
      }),
      log_request: method(
        ([self, code = "-"]) =>
          void py.call(py.attr(self, "log_message"), ['"%s" %s %s', self.attrs.requestline, py.str(code), "-"]),
      ),
      log_message: method(([self, fmt, ...args]) => log(self, py.percent(fmt, tuple(args)))),
      send_header: method(([self, k, v]) => void (self.reply.headers[k] = py.str(v))),
      end_headers: method(() => null),
      send_error: method(([self, code, text]) => {
        self.reply.status = code;
        log(self, `code ${code}, message ${text || nameOf(code)}`);
        log(self, `"${self.attrs.requestline}" ${code} -`);
        self.reply.headers["Content-Type"] = "text/html;charset=utf-8";
        self.reply.body = `<!DOCTYPE HTML>\n<html lang="en">\n    <head>\n        <meta charset="utf-8">\n        <title>Error response</title>\n    </head>\n    <body>\n        <h1>Error response</h1>\n        <p>Error code: ${code}</p>\n        <p>Message: ${text || nameOf(code)}.</p>\n    </body>\n</html>\n`;
      }),
      address_string: method(([self]) => self.attrs.client_address[0]),
    });
    const simple = Object.assign(new Class("SimpleHTTPRequestHandler", [base]), { module: "http.server", files: true });
    const Server = (name, module) =>
      Object.assign(new Class(name), {
        module,
        make: ([addr, handler]) => {
          const [name2, port] = [...addr];
          bind(port);
          const once = (req, src) => {
            if (
              handler.files ||
              (handler instanceof Class && handler.mro.some((c) => c.files) && !handler.find("do_GET"))
            )
              return IG.fileServer(
                { host, user: sh.user, world: host.world },
                sh.cwd,
                (fd, t) => py.o.err(t),
                py.o.version,
              )(req, src);
            const self = new Obj(handler, {
              path: req.path,
              command: req.method,
              requestline: `${req.method} ${req.path} HTTP/1.1`,
              client_address: tuple([src, 40000 + (U.hash(src + req.path) % 20000)]),
              headers: headers(headerMap(req)),
            });
            self.reply = { status: 200, headers: {}, body: "" };
            self.attrs.wfile = thing("socket", {
              write: ([b]) => ((self.reply.body += bytesText(b)), b.v.length),
              flush: () => null,
            });
            self.attrs.rfile = thing("socket", { read: ([n]) => new Bytes(String(req.body || "").slice(0, n)) });
            return guarded(
              () => {
                const f = handler.find(`do_${req.method}`);
                if (!f) py.call(py.attr(self, "send_error"), [501, `Unsupported method ('${req.method}')`]);
                else py.call(f, [self]);
                const r = self.reply;
                return {
                  status: r.status,
                  body: r.body,
                  type: r.headers["Content-type"] || r.headers["Content-Type"],
                  headers: r.headers,
                  server: `BaseHTTP/0.6 Python/${py.o.version}`,
                };
              },
              (e) => {
                py.o.err(
                  `----------------------------------------\nException occurred during processing of request from ('${src}', 51522)\n${called(
                    e,
                    SOCKET,
                    String(py.o.site || "")
                      .replace(/\/(site|dist)-packages$/, "")
                      .replace("/usr/lib/python3", "/usr/lib/python" + py.o.version.replace(/\.\d+$/, "")),
                  )}----------------------------------------\n`,
                );
                return { error: "curl: (52) Empty reply from server" };
              },
            );
          };
          const forever = () => {
            throw new Endless({ host: name2 || "0.0.0.0", port, handle: once });
          };
          const self = thing(name, {
            serve_forever: forever,
            handle_request: forever,
            server_close: () => null,
            shutdown: () => null,
            server_address: tuple([name2 || "0.0.0.0", port]),
            server_port: port,
            __enter__: () => self,
            __exit__: () => false,
          });
          return self;
        },
      });
    const httpServer = () =>
      new Module("http.server", {
        BaseHTTPRequestHandler: base,
        SimpleHTTPRequestHandler: simple,
        HTTPServer: Server("HTTPServer", "http.server"),
        ThreadingHTTPServer: Server("ThreadingHTTPServer", "http.server"),
      });
    const socketServer = () =>
      new Module("socketserver", {
        TCPServer: Server("TCPServer", "socketserver"),
        ThreadingTCPServer: Server("ThreadingTCPServer", "socketserver"),
        BaseRequestHandler: new Class("BaseRequestHandler"),
      });

    const hashOf = (pw, salt) => `scrypt:32768:8:1$${salt}$${U.hex(`${salt}|${pw}`, 128)}`;
    const werkzeugUtils = () =>
      new Module("werkzeug.utils", {
        secure_filename: ([name]) =>
          py
            .str(name)
            .normalize("NFKD")
            .replace(/[^\x20-\x7e]/g, "")
            .replace(/[/\\]/g, " ")
            .trim()
            .split(/\s+/)
            .join("_")
            .replace(/[^A-Za-z0-9_.-]/g, "")
            .replace(/^[._]+|[._]+$/g, ""),
      });
    const werkzeugSecurity = () =>
      new Module("werkzeug.security", {
        generate_password_hash: ([pw]) => hashOf(py.str(pw), U.hex("salt" + py.str(pw) + world.now(), 16)),
        check_password_hash: ([hash, pw]) => py.str(hash) === hashOf(py.str(pw), py.str(hash).split("$")[1]),
      });
    const cors = () =>
      new Module("flask_cors", {
        CORS: ([app], kw = {}) => {
          const origin = typeof kw.origins === "string" ? kw.origins : "*";
          if (app && app.app)
            app.app.after.push(([r]) => ((r.response.headers["Access-Control-Allow-Origin"] = origin), r));
          return null;
        },
        cross_origin:
          () =>
          ([f]) =>
            f,
      });
    const flaskRun = (app, o) => app.app.run(o.host || "127.0.0.1", Number(o.port || 5000), !!o.debug);
    return {
      py,
      flask,
      fastapi,
      responses,
      pydantic,
      uvicorn,
      httpServer,
      socketServer,
      werkzeugUtils,
      werkzeugSecurity,
      cors,
      find,
      flaskRun,
      uvicornRun,
      gunicornStart,
      gunicornFails,
      gunicornRun,
    };
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
