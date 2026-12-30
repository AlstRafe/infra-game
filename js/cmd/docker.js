/* The docker command (CLI 27.3): reads the options, asks the engine (sim/docker.js) and prints what the real one
 * prints. The options of every command stand in the lines of its --help, so the help, the parser and its errors agree.
 * docker compose is in cmd/compose.js. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const { VFS } = IG;
  const C = (IG.commands = IG.commands || {});
  const { duration, size, bytes } = IG.docker;
  const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/;
  const tooShort = (name) => (/^\/?[a-zA-Z0-9]$/.test(name) ? IG.t("コンテナの名前は 2 文字以上にします。") : "");
  const volumeName = (name) =>
    name.length < 2
      ? `create ${name}: volume name is too short, names should be at least two alphanumeric characters`
      : `create ${name}: "${name}" includes invalid characters for a local volume name, only "[a-zA-Z0-9][a-zA-Z0-9_.-]" are allowed. If you intended to pass a host directory, use absolute path`;
  const ID = /^[0-9a-f]{12,64}$/;

  /** Ends a docker command with a message on its standard error. */
  class Stop extends Error {
    constructor(text, code = 1) {
      super(text);
      this.code = code;
    }
  }
  const oops = (text, code) => {
    throw new Stop(text, code);
  };
  const daemon = (text) => oops("Error response from daemon: " + text);

  /* ================================================================ options */
  /* "-d, --detach  Run container in background" or "--name string  Assign a name"; a line without an option goes on with
   * the text before it. */
  function optionsOf(text) {
    const list = [];
    for (const line of text.split("\n").filter((l) => l.trim())) {
      const m = /^\s*(?:-(\w), )?--([\w-]+)(?: ([\w-]+))?\s{2,}(\S.*)$/.exec(line);
      if (m) list.push({ short: m[1], long: m[2], type: m[3], text: m[4] });
      else list[list.length - 1].text += "\n" + line.trim();
    }
    return list;
  }
  const MANY = /^(list|map|mount|ulimit|filter|strings|stringArray|network|scale)$/; // an option that may stand more than once
  /** {f (options by their long name), pos}. c.stops: what follows the first word belongs to another command;
   * c.wrong: the exit code of a plugin, which says less about a wrong option; c.refuse(text): in other words. */
  function parse(c, argv) {
    const f = {};
    const pos = [];
    const wrong =
      c.refuse || ((text) => (c.wrong ? oops(text, c.wrong) : oops(`${text}\nSee '${c.path} --help'.`, 125)));
    const set = (o, v, as) => {
      if (/^(int|uint16|decimal)$/.test(o.type) && !/^-?\d+(\.\d+)?$/.test(v))
        wrong(`invalid argument "${v}" for "${as}" flag: strconv.ParseInt: parsing "${v}": invalid syntax`);
      if (!o.type && typeof v === "string") v = !/^(false|0|f)$/i.test(v);
      if (MANY.test(o.type)) f[o.long] = (f[o.long] || []).concat(v);
      else f[o.long] = v;
    };
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (a === "--") {
        pos.push(...argv.slice(i + 1));
        break;
      }
      if (a[0] !== "-" || a === "-") {
        pos.push(a);
        if (!c.stops) continue;
        pos.push(...argv.slice(i + 1));
        break;
      }
      const long = /^--([^=]*)(?:=([\s\S]*))?$/.exec(a);
      if (long) {
        const [, k, v] = long;
        if (k === "help") return { f: { help: true }, pos };
        const o = c.options.find((x) => x.long === (k === "net" ? "network" : k));
        if (!o) wrong(`unknown flag: --${k}`);
        const as = `${o.short ? `-${o.short}, ` : ""}--${o.long}`;
        if (!o.type) set(o, v === undefined ? true : v, as);
        else if (v === undefined && i + 1 >= argv.length) wrong(`flag needs an argument: --${k}`);
        else set(o, v === undefined ? argv[++i] : v, as);
        continue;
      }
      for (let j = 1; j < a.length; j++) {
        const o = c.options.find((x) => x.short === a[j]);
        if (!o && a === "-h") return { f: { help: true }, pos };
        if (!o) wrong(`unknown shorthand flag: '${a[j]}' in ${a}`);
        if (!o.type) {
          set(o, true);
          continue;
        }
        const rest = a.slice(j + 1).replace(/^=/, "");
        if (!rest && i + 1 >= argv.length) wrong(`flag needs an argument: '${a[j]}' in ${a}`);
        set(o, rest || argv[++i], `-${o.short}, --${o.long}`);
        break;
      }
    }
    return { f, pos };
  }
  const optionLines = (options) => {
    const names = options.map((o) => `  ${o.short ? `-${o.short}, ` : "    "}--${o.long}${o.type ? " " + o.type : ""}`);
    const w = Math.max(...names.map((n) => n.length)) + 3;
    return options.map((o, i) => names[i].padEnd(w) + o.text.replace(/\n/g, "\n" + " ".repeat(w))).join("\n");
  };

  /* ================================================================ lists: tables, templates, JSON */
  /** Columns as Go's tabwriter makes them for docker: at least `min` wide, three spaces between them. */
  function tabbed(rows, min = 10) {
    const w = [];
    for (const r of rows) r.slice(0, -1).forEach((c, i) => (w[i] = Math.max(w[i] || min, c.length + 3)));
    return rows.map((r) => r.map((c, i) => (i < r.length - 1 ? c.padEnd(w[i]) : c)).join("") + "\n").join("");
  }
  const escaped = (json) => json.replace(/[<>&]/g, (ch) => "\\u00" + ch.charCodeAt(0).toString(16));
  const FUNCS = {
    json: (v) => JSON.stringify(v === undefined ? null : v),
    split: (s, by) => String(s).split(by),
    join: (list, by) => (list || []).join(by),
    title: (s) => String(s).replace(/\b\w/g, (ch) => ch.toUpperCase()),
    lower: (s) => String(s).toLowerCase(),
    upper: (s) => String(s).toUpperCase(),
    pad: (s, before, after) => (s ? " ".repeat(before) + s + " ".repeat(after) : s),
    truncate: (s, n) => String(s).slice(0, n),
  };
  // on the header line of a table the functions leave the names as they are
  const HEAD_FUNCS = Object.assign({}, FUNCS, {
    json: String,
    title: String,
    lower: String,
    upper: String,
    split: String,
    join: String,
    truncate: String,
  });
  const unescape = (t) => t.replace(/\\t/g, "\t").replace(/\\n/g, "\n");
  function fill(text, data, o, code = 1) {
    try {
      return IG.gotpl.render(text, data, "", {}, Object.assign({ funcs: FUNCS, none: "<no value>" }, o));
    } catch (e) {
      if (!(e instanceof IG.gotpl.TplError)) throw e;
      return oops(`template parsing error: ${e.message}`, code);
    }
  }
  /* A list: the usual table, or what --format asks for (table TEMPLATE, json, TEMPLATE).
   * o: {format, heads ({Field: "HEADER"}), usual (the fields of the usual table), rows, kind (the name of its context)} */
  function list({ format, heads, usual, rows, kind }) {
    const strict = (k) => `can't evaluate field ${k} in type *formatter.${kind}Context`;
    const table = !format || /^table(\s|$)/.test(format);
    const own = table ? (format || "").slice(5).trim() : format;
    const text = unescape(own === "json" ? "{{json .}}" : own || usual.map((k) => `{{.${k}}}`).join("\t"));
    const json = (row) => (v) =>
      v === row
        ? escaped(
            JSON.stringify(
              Object.fromEntries(
                Object.keys(row)
                  .filter((k) => typeof row[k] !== "function")
                  .sort()
                  .map((k) => [k, row[k]]),
              ),
            ),
          )
        : FUNCS.json(v);
    const lines = rows.map((row) => fill(text, row, { strict, funcs: Object.assign({}, FUNCS, { json: json(row) }) }));
    if (!table) return lines.map((l) => l + "\n").join("");
    const head = Object.assign({ Label: (name) => name.split(".").pop().replace(/[-_]/g, " ") }, heads);
    return tabbed([fill(text, head, { strict, funcs: HEAD_FUNCS })].concat(lines).map((l) => l.split("\t")));
  }

  /* ================================================================ times, names and other small things */
  /** 2026-12-26T03:12:01.123456789Z */
  const nano = (t) => `${new Date(t).toISOString().slice(0, 23)}${String(U.hash("ns" + t) % 1e6).padStart(6, "0")}Z`;
  const local = (x, t) => IG.strftime("%F %T %z %Z", t, IG.zoneFor(x.ctx, t));
  const ago = (x, t) => `${duration(Math.max(0, x.w.now() - t))} ago`;
  const labelText = (labels) =>
    Object.entries(labels || {})
      .map(([k, v]) => `${k}=${v}`)
      .join(",");
  const short = (id) => id.replace(/^sha256:/, "").slice(0, 12);
  const pathOf = (p) => (p.host ? p.name : (p.name.includes("/") ? "" : "library/") + p.name);
  const fullName = (p) => (p.host ? p.full : `docker.io/${p.name.includes("/") ? "" : "library/"}${p.short}`);
  const nameOf = (p) => (p.host ? p.full : p.short);
  /** What is asked of a time: 10m, 1h30m, a date or seconds since 1970. */
  function moment(x, text, what) {
    if (/^\d+(\.\d+)?$/.test(text)) return Number(text) * 1000;
    if (/^-?(\d+(\.\d+)?(ms|s|m|h))+$/.test(text)) return x.w.now() - IG.dockerfile.duration(text);
    const at = Date.parse(
      /^\d{4}-\d\d-\d\d(T[\d:.]+)?$/.test(text) ? text.replace(/^(.{10})$/, "$1T00:00:00") + "Z" : text,
    );
    if (Number.isNaN(at)) oops(`invalid value for "${what}": failed to parse value as time or duration: "${text}"`);
    return at;
  }
  /** 512m, 1g: bytes in steps of 1024. */
  function memory(x, text, as) {
    const m = /^(\d+(?:\.\d+)?)\s*([bkmgt]?)i?b?$/i.exec(text);
    if (!m) oops(`invalid argument "${text}" for "${as}" flag: invalid size: '${text}'\nSee '${x.path} --help'.`, 125);
    return Math.round(Number(m[1]) * 1024 ** "bkmgt".indexOf((m[2] || "b").toLowerCase()));
  }
  const containerOf = (x, name) => x.D.byName(name) || daemon(`No such container: ${name}`);
  const asked = (ref) => (ID.test(short(ref)) ? ref : nameOf(IG.images.parse(ref)));
  const imageOf = (x, ref) => x.D.findImage(ref) || daemon(`No such image: ${asked(ref)}`);
  /** The same for every name: what works is said at once, the errors come at the end. */
  function each(x, names, fn) {
    const errors = [];
    for (const n of names)
      try {
        const text = fn(n);
        if (text !== null) x.say(`${text === undefined ? n : text}\n`);
      } catch (e) {
        if (!(e instanceof Stop)) throw e;
        errors.push(e.message);
      }
    if (errors.length) oops(errors.join("\n"));
    return 0;
  }
  /** Filters: {name: [values]}. known: the names that this command has. */
  function filtersOf(x, known) {
    const out = {};
    for (const f of x.list("filter")) {
      const i = f.indexOf("=");
      if (i < 1)
        oops(
          `invalid argument "${f}" for "-f, --filter" flag: invalid argument for filter: bad format of filter (expected name=value)\nSee '${x.path} --help'.`,
          125,
        );
      const name = f.slice(0, i).trim().toLowerCase();
      if (!known.includes(name)) daemon(`invalid filter '${name}'`);
      (out[name] = out[name] || []).push(f.slice(i + 1).trim());
    }
    return out;
  }
  const hasLabel = (labels, want) => {
    const [, k, v] = /^([^=]*)(?:=(.*))?$/.exec(want);
    return k in (labels || {}) && (v === undefined || String(labels[k]) === v);
  };
  /** A question that wants y or n: the next line answers it. then(): goes on; otherwise(): the answer was no.
   * @param {() => any} [otherwise] */
  function confirm(x, text, then, question = "Are you sure you want to continue? [y/N] ", otherwise = () => 0) {
    if (x.f.force) return then();
    const { ctx, sh } = x;
    const yes = (line) => /^\s*y(es)?\s*$/i.test(line);
    if (text) x.say(text + "\n");
    if (ctx.hasStdin || !ctx.io.stdin || !ctx.io.stdin.tty) {
      x.say(question);
      return yes(ctx.stdin.split("\n")[0]) ? then() : otherwise();
    }
    sh.repl = {
      name: "docker",
      prompt: () => question,
      secret: true,
      line: (raw) => Object.assign(collect(x, yes(raw) ? then : otherwise), { done: true }),
    };
    return 0;
  }
  // runs `then` for a program that reads lines: its output as one answer
  function collect(x, then) {
    const out = { out: "", err: "", code: 0 };
    Object.assign(x, { say: (t) => (out.out += t), err: (t) => (out.err += t) });
    try {
      out.code = then() || 0;
    } catch (e) {
      if (!(e instanceof Stop)) throw e;
      out.err += e.message + "\n";
      out.code = e.code;
    }
    return out;
  }

  /* ================================================================ containers: docker run */
  /** -p 8080:80, 127.0.0.1:8080:80/tcp, 80, 8000-8002:8000-8002, published=8080,target=80 */
  function portsOf(x, specs, wrong) {
    const out = [];
    const no =
      wrong ||
      ((text) =>
        wrongRun(x, text, IG.t("-p <ホスト側ポート>:<コンテナ側ポート> の形式で指定します（例: -p 8080:80）")));
    for (let spec of specs) {
      if (spec.includes("=")) {
        const o = { protocol: "tcp", published: "" };
        for (const p of spec.split(",")) {
          const i = p.indexOf("=");
          if (i < 1) no(`invalid publish opts format (should be name=value but got '${p}')`);
          o[p.slice(0, i)] = p.slice(i + 1);
        }
        spec = `${o.published}:${o.target}/${o.protocol}`;
      }
      const parts = spec.split(":");
      const [, to, proto = "tcp"] = /^([^/]*)(?:\/(.*))?$/.exec(parts.pop());
      const from = parts.pop() || "";
      const ip = parts.join(":").replace(/^\[(.*)\]$/, "$1");
      if (ip && !/^(\d+\.\d+\.\d+\.\d+|[\da-f:]+)$/i.test(ip)) no(`invalid IP address: ${ip}`);
      if (!to) no(`no port specified: ${spec}<empty>`);
      const range = (t, what) => {
        const m = /^(\d+)(?:-(\d+))?$/.exec(t);
        if (!m || Number(m[1]) > 65535 || Number(m[2] || 0) > 65535) no(`invalid ${what}: ${t}`);
        return [Number(m[1]), Number(m[2] || m[1])];
      };
      const [a, b] = range(to, "containerPort");
      const host = from ? range(from, "hostPort") : null;
      if (host && host[1] - host[0] !== b - a)
        no(`invalid ranges specified for container and host Ports: ${to} and ${from}`);
      if (!/^(tcp|udp|sctp)$/i.test(proto)) no(`invalid proto: ${proto}`);
      for (let i = 0; i <= b - a; i++)
        out.push({ ip: ip || undefined, container: a + i, host: host ? host[0] + i : 0, proto: proto.toLowerCase() });
    }
    return out;
  }
  /** The container cannot be made: docker: … See 'docker run --help'. */
  function wrongRun(x, text, hint) {
    const bare = x.verb === "create" && /^Error response/.test(text); // docker create adds nothing to the daemon's words
    return oops(
      (bare ? text : `docker: ${text.replace(/\.$/, "")}.\nSee 'docker ${x.verb} --help'.`) +
        (hint ? `\nℹ ${hint}` : ""),
      bare ? 1 : 125,
    );
  }
  const refused = (x, text, hint) => wrongRun(x, "Error response from daemon: " + text, hint);
  /** KEY=value lines of --env and --env-file; a KEY alone takes the value that the shell has exported. */
  function envOf(x) {
    const env = {};
    const own = x.ctx.env;
    const add = (kv) => {
      const i = kv.indexOf("=");
      const k = i < 0 ? kv : kv.slice(0, i);
      if (i >= 0) env[k] = kv.slice(i + 1);
      else if (k in own) env[k] = own[k];
    };
    for (const file of x.list("env-file")) {
      const text = readLocal(x, file, (why) => wrongRun(x, `open ${file}: ${why}`));
      for (const raw of text.split("\n")) {
        const line = raw.replace(/^\s+/, "").replace(/\r$/, "");
        if (!line || line.startsWith("#")) continue;
        const k = line.split("=")[0];
        if (/\s/.test(k)) wrongRun(x, `poorly formatted environment: variable '${k}' contains whitespaces`);
        add(line);
      }
    }
    for (const kv of x.list("env")) add(kv);
    return env;
  }
  /** A file of the host, as the user who types may read it. no(why): what to do without it. */
  function readLocal(x, file, no) {
    const p = x.ctx.resolve(file);
    if (!x.ctx.vfs.exists(p)) return no("no such file or directory");
    if (!x.sh.canRead(p)) return no("permission denied");
    return x.ctx.vfs.isDir(p) ? no("is a directory") : x.ctx.vfs.read(p);
  }
  const labelsOf = (pairs) =>
    Object.fromEntries(
      pairs.map((l) => (l.includes("=") ? [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)] : [l, ""])),
    );
  /** -v data:/data, -v ./site:/usr/share/nginx/html:ro, --mount type=bind,source=…,target=…, --tmpfs /run */
  function mountsOf(x) {
    const { D, ctx } = x;
    const out = [];
    const volume = (name, target, ro) => {
      if (name && !NAME.test(name)) refused(x, volumeName(name));
      const id = name || U.hex(`volume${D.seq++}${target}${x.w.now()}`, 64);
      if (!D.volumes[id]) D.addVolume(id, { anonymous: !name });
      out.push({ type: "volume", name: id, source: D.volumePath(id), target, ro });
    };
    for (const spec of x.list("volume")) {
      const parts = spec.split(":");
      const [src, at, mode = ""] = parts.length === 1 ? ["", spec] : parts;
      const type = /^[./~]/.test(src) ? "bind" : "volume";
      if (!at || !at.startsWith("/"))
        refused(
          x,
          `invalid volume specification: '${spec}': invalid mount config for type "${type}": invalid mount path: '${at}' mount path must be absolute`,
        );
      if (at === "/")
        refused(
          x,
          `invalid volume specification: '${spec}': invalid mount config for type "${type}": invalid specification: destination can't be '/'`,
        );
      const bad = mode
        .split(",")
        .find((m) => m && !/^(ro|rw|z|Z|cached|delegated|consistent|nocopy|r?(shared|slave|private))$/.test(m));
      if (bad || parts.length > 3)
        refused(x, bad ? `invalid mode: ${mode}` : `invalid volume specification: '${spec}'`);
      const ro = mode.split(",").includes("ro");
      const target = VFS.norm(at);
      if (type === "bind") out.push({ type, source: ctx.resolve(src), target, ro });
      else volume(src, target, ro);
    }
    for (const spec of x.list("mount")) {
      const no = (text) => oops(`invalid argument "${spec}" for "--mount" flag: ${text}\nSee '${x.path} --help'.`, 125);
      const o = { type: "volume" };
      for (const p of spec.split(",")) {
        const [, k, v] = /^([^=]*)(?:=(.*))?$/.exec(p);
        const key = { src: "source", dst: "target", destination: "target", ro: "readonly" }[k] || k;
        if (v === undefined && key !== "readonly") no(`invalid field '${p}' must be a key=value pair`);
        if (!/^(type|source|target|readonly|bind-propagation|consistency|tmpfs-(size|mode)|volume-.*)$/.test(key))
          no(`unexpected key '${k}' in '${p}'`);
        o[key] = v === undefined ? "true" : v;
      }
      if (!o.target) no("target is required");
      if (!o.target.startsWith("/"))
        refused(
          x,
          `invalid mount config for type "${o.type}": invalid mount path: '${o.target}' mount path must be absolute`,
        );
      const ro = /^(true|1)$/.test(o.readonly || "");
      if (o.type === "bind") {
        const source = ctx.resolve(o.source || "");
        if (!ctx.vfs.exists(source))
          refused(x, `invalid mount config for type "bind": bind source path does not exist: ${source}`);
        out.push({ type: "bind", source, target: VFS.norm(o.target), ro });
      } else if (o.type === "tmpfs") out.push({ type: "tmpfs", source: "", target: VFS.norm(o.target), ro: false });
      else if (o.type === "volume") volume(o.source, VFS.norm(o.target), ro);
      else refused(x, `invalid mount config: mount type unknown: "${o.type}"`);
    }
    for (const t of x.list("tmpfs"))
      out.push({ type: "tmpfs", source: "", target: VFS.norm(t.split(":")[0]), ro: false });
    for (const from of x.list("volumes-from")) {
      const c = D.byName(from.split(":")[0]);
      if (!c) refused(x, `No such container: ${from.split(":")[0]}`);
      for (const m of c.mounts)
        if (!out.some((y) => y.target === m.target))
          out.push(Object.assign({}, m, from.endsWith(":ro") ? { ro: true } : {}));
    }
    return out;
  }
  const seconds = (t) => (t ? IG.dockerfile.duration(t) : 0);
  /** Why an image cannot be pulled, in the words of the Docker daemon (r.error has those of Kubernetes' containerd). */
  function pullError(x, r, p) {
    const { harbor } = x.w;
    const at = p.host ? `${p.host}/${p.name}` : p.name;
    if (r.reason === "unauthorized") {
      const why = `unauthorized to access repository: ${p.name}, action: pull`;
      return `unauthorized: ${why}: ${why}`;
    }
    if (r.reason === "policy") return `unknown: ${r.error.replace(/^.*?412 Precondition Failed: /, "")}`;
    if (r.reason !== "notfound") return r.error;
    if (harbor && p.host === harbor.host) return `unknown: artifact ${p.name}:${p.tag} not found`;
    if (/no such host$/.test(r.error)) return `Get "https://${p.host}/v2/": ${/dial tcp: .*$/.exec(r.error)[0]}`;
    return IG.images.known(x.w, nameOf(p))
      ? `manifest for ${nameOf(p)} not found: manifest unknown: manifest unknown`
      : `pull access denied for ${at}, repository does not exist or may require 'docker login': denied: requested access to the resource is denied`;
  }
  /** The lines of a pull; quiet: only the errors. Returns the image. */
  function pull(x, ref, { say, quiet, no }) {
    const p = IG.images.parse(ref);
    const r = x.D.pull(ref);
    if (!r.ok) return no(pullError(x, r, p));
    const { image, known } = r;
    if (!quiet) say(`${p.tag}: Pulling from ${pathOf(p)}\n`);
    if (!known) {
      x.w.emit(`docker pull ${p.full}`);
      // nothing to fetch when the same image is there under another name
      const here = x.D.images.filter((i) => i.id === image.id).length > 1;
      if (!quiet && !here) for (const id of IG.docker.layers(image)) say(`${id}: Pull complete\n`);
      x.pass(400 + Math.min(6000, bytes(image.meta.size) / 60e3));
    }
    if (!quiet)
      say(
        `Digest: ${IG.docker.digestOf(image)}\nStatus: ${known ? "Image is up to date" : "Downloaded newer image"} for ${nameOf(p)}\n`,
      );
    return image;
  }
  /** docker create and docker run: makes the container of the command line. */
  function make(x) {
    const { f, D, w } = x;
    const [ref, ...cmd] = x.pos;
    const has = (k) => f[k] !== undefined && f[k] !== false;
    if (/^(?!sha256:)[^:]*[A-Z]/.test(ref.replace(/^[^/]*[.:][^/]*\//, "")))
      wrongRun(
        x,
        `invalid reference format: repository name (${ref.includes("/") ? ref : "library/" + ref}) must be lowercase`,
      );
    if (!/^[\w][\w./:@-]*$/.test(ref)) wrongRun(x, "invalid reference format");
    const [, policy = "no", max] = /^([^:]*)(?::(.*))?$/.exec(f.restart || "no");
    if (has("rm") && policy !== "no") wrongRun(x, "Conflicting options: --restart and --rm");
    const ports = portsOf(x, x.list("publish"));
    const env = envOf(x);
    const labels = labelsOf(x.list("label"));
    const health = has("no-healthcheck")
      ? { none: true }
      : f["health-cmd"]
        ? {
            test: ["/bin/sh", "-c", f["health-cmd"]],
            shell: true,
            interval: seconds(f["health-interval"]) || 30000,
            timeout: seconds(f["health-timeout"]) || 30000,
            startPeriod: seconds(f["health-start-period"]),
            retries: Number(f["health-retries"]) || 3,
          }
        : undefined;
    const limit = f.memory ? memory(x, f.memory, "-m, --memory") : 0;
    const named = x.list("network");
    const nets = (named.length ? named : ["default"]).map((n) => {
      const o = n.includes("=") ? Object.fromEntries(n.split(",").map((p) => p.split("="))) : { name: n };
      return Object.assign(o, { name: o.name === "default" ? "bridge" : o.name });
    });
    if (/^container:/.test(nets[0].name)) {
      if (has("hostname")) wrongRun(x, "conflicting options: hostname and the network mode");
      if (ports.length) wrongRun(x, "conflicting options: port publishing and the container type network mode");
    }

    let image = f.pull === "always" ? null : D.findImage(ref);
    if (!image) {
      const p = IG.images.parse(ref);
      const no = (text) => refused(x, text);
      if (f.pull === "never") refused(x, `No such image: ${nameOf(p)}`);
      if (f.pull !== "always") x.err(`Unable to find image '${nameOf(p)}' locally\n`);
      image = pull(x, ref, { say: x.err, quiet: has("quiet"), no });
    }
    if (f.name !== undefined) {
      if (!NAME.test(f.name.replace(/^\//, "")))
        refused(x, `Invalid container name (${f.name}), only [a-zA-Z0-9][a-zA-Z0-9_.-] are allowed`, tooShort(f.name));
      const other = D.containers.find((c) => c.name === f.name.replace(/^\//, ""));
      if (other)
        refused(
          x,
          `Conflict. The container name "/${other.name}" is already in use by container "${other.id}". You have to remove (or rename) that container to be able to reuse that name.`,
        );
    }
    if (!/^(no|always|unless-stopped|on-failure)$/.test(policy))
      refused(
        x,
        `invalid restart policy: unknown policy '${policy}'; use one of 'no', 'always', 'on-failure', or 'unless-stopped'`,
      );
    if (limit && limit < 6 * 1048576) refused(x, "Minimum memory limit allowed is 6MB");
    const cpus = D.host.cpus;
    if (f.cpus && (Number(f.cpus) > cpus || Number(f.cpus) < 0.01))
      refused(x, `range of CPUs is from 0.01 to ${cpus}.00, as there are only ${cpus} CPUs available`);
    if (f.workdir && !f.workdir.startsWith("/"))
      refused(x, `the working directory '${f.workdir}' is invalid, it needs to be an absolute path`);
    const hosts = x.list("add-host").map((h) => {
      const [, name, ip] = /^([^:=]+)[:=](.*)$/.exec(h) || [];
      if (!name) wrongRun(x, `bad format for add-host: "${h}"`);
      return [ip === "host-gateway" ? "172.17.0.1" : ip, name];
    });
    for (const l of x.list("link")) {
      const [other, alias] = l.split(":");
      const c = D.byName(other);
      if (!c) refused(x, `could not get container for ${other}: No such container: ${other}`);
      hosts.push([
        D.ipOf(c, c.network),
        `${alias || other} ${c.id.slice(0, 12)}${alias && alias !== c.name ? " " + c.name : ""}`,
      ]);
    }
    const mounts = mountsOf(x);
    const all = has("publish-all")
      ? [image.meta.expose || image.meta.port].concat(x.list("expose").map(Number)).filter(Boolean)
      : [];
    for (const port of all)
      if (!ports.some((p) => p.container === port)) ports.push({ container: port, host: 0, proto: "tcp" });
    const c = D.create({
      name: f.name && f.name.replace(/^\//, ""),
      image,
      imageName: ref,
      env,
      cmd,
      ports,
      labels,
      mounts,
      hosts,
      entry: f.entrypoint === undefined ? null : f.entrypoint ? [f.entrypoint] : [],
      network: nets[0].name,
      extraNets: nets.slice(1).map((n) => n.name),
      aliases: Object.fromEntries(nets.map((n) => [n.name, x.list("network-alias").concat(n.alias || [])])),
      fixedIps: Object.fromEntries(nets.filter((n) => n.ip || f.ip).map((n) => [n.name, n.ip || f.ip])),
      hostname: f.hostname,
      user: f.user,
      workdir: f.workdir && VFS.norm(f.workdir),
      restart: { name: policy, max: Number(max) || 0 },
      autoRemove: has("rm"),
      tty: has("tty"),
      stdin: has("interactive"),
      input: has("interactive") && x.ctx.hasStdin ? x.ctx.stdin : "",
      init: has("init"),
      readOnly: has("read-only"),
      privileged: has("privileged"),
      expose: x.list("expose").map(Number),
      health,
      memory: limit,
      nanoCpus: Math.round(Number(f.cpus || 0) * 1e9),
      detached: has("detach"),
      stopSignal: f["stop-signal"],
      stopTimeout: f["stop-timeout"],
      capAdd: x.list("cap-add"),
      capDrop: x.list("cap-drop"),
    });
    // a port that docker chooses is the first free one
    for (const p of c.ports) if (!p.host) p.host = D.freePort();
    if (f.cidfile) writeLocal(x, f.cidfile, c.id);
    w.reconcile();
    return c;
  }
  /** Why `docker run` ends with 125, 126 or 127. */
  const startCode = (text) =>
    /executable file not found|no such file or directory/.test(text)
      ? 127
      : /permission denied|is a directory/.test(text)
        ? 126
        : 125;
  function run(x) {
    const { f, D, ctx, w } = x;
    if (f.detach && f.attach) wrongRun(x, "Conflicting options: -a and -d");
    if (f.tty && f.interactive && !f.detach && !ctx.io.stdin.tty) oops("the input device is not a TTY", 1);
    const c = make(x);
    if (f.detach) x.say(c.id + "\n");
    const why = D.begin(c);
    w.emit(`docker run ${c.name} (${c.imageRef}) → ${why ? "created" : c.status}`, why ? "WARN" : "INFO");
    if (why) {
      if (c.autoRemove) D.remove(c);
      const after = (c.cmd[0] || "").startsWith("-") && !(c.image && c.image.meta.entrypoint);
      const word = (/exec: "([^"]*)"/.exec(why) || [])[1];
      const hint = after
        ? IG.t("オプションはイメージ名の前に書きます。イメージ名より後ろは、コンテナの中で動かすコマンドになります。")
        : word && c.inside
          ? c.inside.refusalHint(word, `docker run --rm -it ${x.pos[0]} sh`)
          : "";
      oops(`docker: Error response from daemon: ${why}.${hint ? `\nℹ ${hint}` : ""}`, startCode(why));
    }
    if (f.detach) return x.pass(300);
    return watch(x, c, 0);
  }
  /** Why the kernel did not start the program of a container, for a beginner. */
  const explain = (x, c) => {
    if (c.run && c.run.refused) x.err(`ℹ ${IG.startHint(c.run.refused, c.argv[0])}\n`);
  };
  /** What a program in front of the terminal prints, until it ends. Returns its exit code. */
  function watch(x, c, from) {
    const { D, sh, w } = x;
    const { run: job } = c;
    const { inside } = c;
    if (job.typed)
      return enter(x, c, c.argv, {
        user: c.user,
        cwd: c.workdir,
        main: true,
        onExit: (code) => D.ended(c, w.now(), code),
      });
    const until = job.ms === Infinity ? w.now() : Infinity;
    for (const l of c.log.slice(from)) if (l.at <= until) (l.err && !c.tty ? x.err : x.say)(l.text);
    if (job.ms !== Infinity) {
      x.pass(c.startedAt + job.ms - w.now());
      explain(x, c);
      return job.code;
    }
    if (!sh.job && sh.deadline === Infinity)
      x.err(
        IG.t(
          "\nℹ フォアグラウンド実行はシミュレータでは保持できないため、バックグラウンド（-d 相当）で起動しました。\n",
        ),
      );
    sh.pass(Infinity); // in the background or with `timeout` it goes on
    return inside ? 0 : 1;
  }
  /** docker run -it … sh, docker exec -it db psql: what is typed next goes to that program. */
  function enter(x, c, argv, /** @type {any} */ { user, cwd, env, main, onExit }) {
    const { sh, ctx } = x;
    const o = { user, cwd, env, tty: true, main, onExit };
    if (IG.inside.isShell(argv)) {
      sh.enterInside(c.inside, Object.assign(o, { shell: /bash$/.test(argv[0]) ? "bash" : "sh" }));
      return 0;
    }
    return sh.within(c.inside, o, () => sh.invoke(argv, ctx.io)) || 0;
  }
  function start(x) {
    const { f, D, w } = x;
    if (f.attach || f.interactive) {
      if (x.pos.length > 1) oops("you cannot start and attach multiple containers at once");
      const c = containerOf(x, x.pos[0]);
      const from = c.log.length;
      if (c.tty && f.interactive && !x.ctx.io.stdin.tty) oops("the input device is not a TTY");
      const why = c.status === "running" ? null : D.begin(c);
      if (why) daemon(why);
      return watch(x, c, Math.min(from, c.log.length));
    }
    const errors = [];
    const bad = [];
    for (const n of x.pos) {
      const c = D.byName(n);
      const why = c ? D.begin(c) : `No such container: ${n}`;
      if (c) w.emit(`docker start ${c.name} → ${c.status}`, why ? "WARN" : "INFO");
      if (why) {
        errors.push(`Error response from daemon: ${why}`);
        bad.push(n);
      } else x.say(n + "\n");
    }
    x.pass(200);
    if (bad.length) oops(`${errors.join("\n")}\nError: failed to start containers: ${bad.join(", ")}`);
    return 0;
  }
  function attach(x) {
    const c = containerOf(x, x.pos[0]);
    if (c.status === "paused") oops("You cannot attach to a paused container, unpause it first");
    if (c.status === "restarting") oops("You cannot attach to a restarting container, wait until it is running");
    if (c.status !== "running") oops("You cannot attach to a stopped container, start it first");
    if (c.run.typed) return watch(x, c, c.log.length);
    if (!x.sh.job && x.sh.deadline === Infinity)
      x.err(
        IG.t("ℹ ここから先の出力は docker logs -f {0} で見られます。シミュレータではすぐにプロンプトへ戻ります。\n", {
          0: c.name,
        }),
      );
    x.sh.pass(Infinity);
    return 0;
  }
  function stop(x) {
    let longest = 0;
    const code = () =>
      each(x, x.pos, (n) => {
        const c = containerOf(x, n);
        if (c.status !== "running" && c.status !== "paused" && c.status !== "restarting") return n;
        const ms = x.D.stop(c, x.f.time === undefined ? Number(c.stopTimeout || 10) : Number(x.f.time));
        x.w.emit(`docker stop ${c.name} → exited`);
        longest = Math.max(longest, ms);
        if (c.autoRemove) x.D.remove(c);
        return n;
      });
    try {
      return code();
    } finally {
      if (longest) x.pass(longest);
    }
  }
  function restart(x) {
    return each(x, x.pos, (n) => {
      const c = containerOf(x, n);
      const ms = x.D.stop(c, x.f.time === undefined ? 10 : Number(x.f.time));
      if (ms) x.pass(ms);
      const why = x.D.begin(c);
      x.w.emit(`docker restart ${c.name} → ${c.status}`, why ? "WARN" : "INFO");
      if (why) daemon(`Cannot restart container ${n}: ${why}`);
      return n;
    });
  }
  function kill(x) {
    return each(x, x.pos, (n) => {
      const c = containerOf(x, n);
      if (!/^(running|paused)$/.test(c.status)) daemon(`cannot kill container: ${n}: container ${c.id} is not running`);
      const sig = (x.f.signal || "KILL").toUpperCase().replace(/^SIG/, "");
      if (!/^(\d+|HUP|INT|QUIT|KILL|USR1|USR2|TERM|CONT|STOP|WINCH|PIPE|ALRM|ABRT)$/.test(sig))
        daemon(`invalid signal: ${x.f.signal}`);
      x.D.kill(c, sig);
      x.w.emit(`docker kill ${c.name} → ${c.status}`);
      if (c.autoRemove && c.status === "exited") x.D.remove(c);
      return n;
    });
  }
  function remove(x) {
    const { D, f } = x;
    const errors = [];
    for (const n of x.pos) {
      const c = D.byName(n);
      if (!c) {
        // with --force a container that is not there is no failure
        if (f.force) x.err(`Error response from daemon: No such container: ${n}\n`);
        else errors.push(`Error response from daemon: No such container: ${n}`);
        continue;
      }
      if (/^(running|paused|restarting)$/.test(c.status)) {
        if (!f.force) {
          errors.push(
            `Error response from daemon: cannot remove container "/${c.name}": container is ${c.status}: ${c.status === "paused" ? "container is paused and must be unpaused first" : "stop the container before removing or force remove"}`,
          );
          continue;
        }
        D.kill(c);
      }
      D.remove(c, f.volumes || c.autoRemove);
      x.say(n + "\n");
    }
    if (errors.length) oops(errors.join("\n"));
    return 0;
  }
  function pause(x) {
    return each(x, x.pos, (n) => {
      const c = containerOf(x, n);
      if (c.status === "paused") daemon(`Container ${c.id} is already paused`);
      if (c.status !== "running") daemon(`Container ${c.id} is not running`);
      c.status = "paused";
      x.D.event("container", "pause", c.name, { image: c.imageRef });
      return n;
    });
  }
  function unpause(x) {
    return each(x, x.pos, (n) => {
      const c = containerOf(x, n);
      if (c.status !== "paused") daemon(`Container ${c.id} is not paused`);
      c.status = "running";
      x.D.event("container", "unpause", c.name, { image: c.imageRef });
      return n;
    });
  }
  function rename(x) {
    const [from, to] = x.pos.map((n) => n.replace(/^\//, ""));
    if (!to) oops("Error: Neither old nor new names may be empty");
    const c = containerOf(x, from);
    const other = x.D.containers.find((o) => o.name === to);
    if (!NAME.test(to))
      daemon(
        `Error when allocating new name: Invalid container name (${to}), only [a-zA-Z0-9][a-zA-Z0-9_.-] are allowed${tooShort(to) && `\nℹ ${tooShort(to)}`}`,
      );
    if (other === c) daemon("Renaming a container with the same name as its current name");
    if (other)
      daemon(
        `Error when allocating new name: Conflict. The container name "/${to}" is already in use by container "${other.id}". You have to remove (or rename) that container to be able to reuse that name.`,
      );
    c.name = to;
    x.D.event("container", "rename", to, { image: c.imageRef });
    return 0;
  }
  function update(x) {
    const { f } = x;
    if (!Object.keys(f).length) oops("you must provide one or more flags when using this command");
    return each(x, x.pos, (n) => {
      const c = containerOf(x, n);
      if (f.restart) {
        const [, name, max] = /^([^:]*)(?::(.*))?$/.exec(f.restart);
        if (!/^(no|always|unless-stopped|on-failure)$/.test(name))
          daemon(
            `invalid restart policy: unknown policy '${name}'; use one of 'no', 'always', 'on-failure', or 'unless-stopped'`,
          );
        if (c.autoRemove && name !== "no")
          daemon("Restart policy cannot be updated because AutoRemove is enabled for the container");
        c.restart = { name, max: Number(max) || 0 };
      }
      if (f.memory) c.memory = memory(x, f.memory, "-m, --memory");
      if (f.cpus) c.nanoCpus = Math.round(Number(f.cpus) * 1e9);
    });
  }
  function wait(x) {
    return each(x, x.pos, (n) => {
      const c = containerOf(x, n);
      if (c.status !== "running") return c.exitCode;
      if (!c.run || c.run.ms === Infinity) {
        if (!x.sh.job && x.sh.deadline === Infinity)
          x.err(
            IG.t("ℹ {0} は動き続けるので、待つのをここでやめました（本物では Ctrl+C を押すまで待ちます）。\n", {
              0: n,
            }),
          );
        x.sh.pass(Infinity);
        return null;
      }
      const { code } = c.run;
      x.pass(c.startedAt + c.run.ms - x.w.now());
      return code;
    });
  }
  function exec(x) {
    const { f, ctx, sh, w } = x;
    const [name, ...argv] = x.pos;
    const c = containerOf(x, name);
    if (c.status === "paused") daemon(`Container ${name} is paused, unpause the container before exec`);
    if (c.status !== "running") daemon(`container ${c.id} is not running`);
    if (f.tty && f.interactive && !f.detach && !ctx.io.stdin.tty) oops("the input device is not a TTY");
    const box = c.inside;
    const env = envOf(x);
    const user = box.account(f.user || c.user || "root");
    if (!user) daemon(`unable to find user ${f.user.split(":")[0]}: no matching entries in passwd file`);
    const cwd = f.workdir ? VFS.norm(f.workdir, c.workdir) : c.workdir;
    const failed = (no) => {
      const hint = box.refusalHint(argv[0], `docker exec -it ${c.name} sh`);
      return oops(
        `OCI runtime exec failed: exec failed: unable to start container process: ${no.text}: unknown${hint && no.code === 127 ? `\nℹ ${hint}` : ""}`,
        no.code,
      );
    };
    if (!box.vfs.isDir(cwd))
      failed({ code: 127, text: `chdir to cwd ("${cwd}") set in config.json failed: no such file or directory` });
    const no = box.refuses(argv[0], user, cwd, (env.PATH || c.env.PATH) + "");
    if (no) return failed(no);
    x.D.event("container", `exec_start: ${argv.join(" ")}`, c.name, { image: c.imageRef });
    if (f.detach) {
      (c.execs = c.execs || []).push(IG.processOf(w, box, argv, { at: w.now(), user, cwd, env }));
      return 0;
    }
    return sh.execIn(box, argv, ctx.io, {
      user,
      cwd,
      env,
      tty: !!f.tty,
      input: f.interactive,
      say: () =>
        x.err(
          IG.t("ℹ 中で続けてコマンドを打つには -it の両方が要ります: {0}\n", {
            0: `docker exec -it ${c.name} ${argv[0]}`,
          }),
        ),
    });
  }

  /* ================================================================ containers: looking */
  const CONTAINER = {
    ID: "CONTAINER ID",
    Image: "IMAGE",
    Command: "COMMAND",
    CreatedAt: "CREATED AT",
    RunningFor: "CREATED",
    State: "STATE",
    Status: "STATUS",
    Ports: "PORTS",
    Names: "NAMES",
    Size: "SIZE",
    Labels: "LABELS",
    Mounts: "MOUNTS",
    LocalVolumes: "LOCAL VOLUMES",
    Networks: "NETWORKS",
  };
  /** What a container has written beyond its image, in bytes. */
  function written(c) {
    if (!c.inside) return 0;
    const v = c.inside.vfs;
    return c.inside.changes().reduce((sum, [kind, p]) => {
      const n = kind !== "D" && v.nodes.get(p);
      return sum + (n && n.type === "f" ? v.fileSize(n) : 0);
    }, 0);
  }
  function containerRow(x, c, whole) {
    const { D } = x;
    const cut = (t, n) => (whole || t.length <= n ? t : t.slice(0, n - 1) + "…");
    const now = D.images.find((i) => i.ref === c.imageRef);
    return {
      ID: whole ? c.id : short(c.id),
      Image: now && now.id === c.imageId ? c.imageName || c.imageRef : c.imageId,
      Command: `"${D.commandOf(c, whole)}"`,
      CreatedAt: local(x, c.created),
      RunningFor: ago(x, c.created),
      State: c.status,
      Status: D.statusText(c),
      Ports: D.portsText(c),
      Names: c.name,
      Size: `${size(written(c))} (virtual ${c.meta.size})`,
      Labels: labelText(c.labels),
      Label: (name) => (c.labels || {})[name] || "",
      Mounts: c.mounts.map((m) => cut(m.type === "volume" ? m.name : m.source, 15)).join(","),
      LocalVolumes: String(c.mounts.filter((m) => m.type === "volume").length),
      Networks: D.netsOf(c).join(","),
    };
  }
  function ps(x) {
    const { f, D } = x;
    const by = filtersOf(x, [
      "ancestor",
      "before",
      "exited",
      "expose",
      "health",
      "id",
      "is-task",
      "isolation",
      "label",
      "name",
      "network",
      "publish",
      "since",
      "status",
      "volume",
    ]);
    const states = ["created", "restarting", "running", "removing", "paused", "exited", "dead"];
    for (const s of by.status || []) if (!states.includes(s)) daemon(`invalid filter 'status=${s}'`);
    let rows = D.containers.slice().reverse();
    const at = (name) => rows.indexOf(D.byName(name) || daemon(`No such container: ${name}`));
    if (by.before) rows = rows.slice(at(by.before[0]) + 1);
    if (by.since) rows = rows.slice(0, at(by.since[0]));
    const tests = {
      ancestor: (c, v) => {
        const i = D.findImage(v);
        return c.imageRef === D.norm(v) || (!!i && (c.imageId === i.id || c.meta.base === i.ref));
      },
      exited: (c, v) => c.status === "exited" && c.exitCode === Number(v),
      expose: (c, v) => (c.meta.expose || c.meta.port) === parseInt(v, 10),
      health: (c, v) => ((D.healthOf(c) || {}).status || "none") === v,
      id: (c, v) => c.id.startsWith(v),
      name: (c, v) => new RegExp(v.replace(/^\//, "")).test(c.name),
      network: (c, v) => D.netsOf(c).includes((D.findNetwork(v) || {}).name),
      publish: (c, v) => c.ports.some((p) => p.host === parseInt(v, 10) || p.container === parseInt(v, 10)),
      status: (c, v) => c.status === v,
      volume: (c, v) => c.mounts.some((m) => m.name === v || m.target === v || m.source === v),
    };
    for (const [name, values] of Object.entries(by)) {
      const test = tests[name];
      if (name === "label") rows = rows.filter((c) => values.every((v) => hasLabel(c.labels, v)));
      else if (test) rows = rows.filter((c) => values.some((v) => test(c, v)));
    }
    const last = f.latest ? 1 : Number(f.last || 0);
    if (!f.all && !last && !by.status && !by.exited)
      rows = rows.filter((c) => /^(running|paused|restarting)$/.test(c.status));
    if (last > 0) rows = rows.slice(0, last);
    const whole = !!f["no-trunc"];
    if (f.quiet && !f.format) return x.say(rows.map((c) => (whole ? c.id : short(c.id)) + "\n").join(""));
    const usual = ["ID", "Image", "Command", "RunningFor", "Status", "Ports", "Names"];
    return x.say(
      list({
        format: f.format,
        heads: CONTAINER,
        usual: f.size ? usual.concat("Size") : usual,
        rows: rows.map((c) => containerRow(x, c, whole)),
        kind: "Container",
      }),
    );
  }
  function logs(x) {
    const { f, D, sh } = x;
    const c = containerOf(x, x.pos[0]);
    let lines = D.linesOf(c);
    if (f.since) {
      const from = moment(x, f.since, "since");
      lines = lines.filter((l) => l.at >= from);
    }
    if (f.until) {
      const to = moment(x, f.until, "until");
      lines = lines.filter((l) => l.at <= to);
    }
    if (f.tail !== undefined && f.tail !== "all") {
      const n = /^\d+$/.test(f.tail) ? Number(f.tail) : -1; // what is no number means all of them
      if (n >= 0) lines = n ? lines.slice(-n) : [];
    }
    for (const l of lines) (l.err && !c.tty ? x.err : x.say)((f.timestamps ? nano(l.at) + " " : "") + l.text);
    explain(x, c);
    if (!f.follow || c.status !== "running") return 0;
    if (!sh.job && sh.deadline === Infinity)
      x.err(
        IG.t(
          "ℹ ここまでのログです。新しい行はもう一度実行すると出ます（本物の -f は Ctrl+C を押すまで待ち続けます）。\n",
        ),
      );
    sh.pass(Infinity);
    return 0;
  }
  /** The processes of a container as the ps of its host shows them, with the titles. */
  function processes(x, c) {
    const base = 6900 + (U.hash(c.id) % 20000);
    const extra = (c.execs || [])
      .filter((j) => !j.done)
      .map((j, i) => ({ pid: 900 + i, ppid: 0, user: "root", cmd: j.cmd, at: j.started }));
    const rows = c.inside.processes(extra).map((p) => {
      const u = c.inside.users[p.user];
      const on = Object.keys(x.D.host.users).find((n) => u && x.D.host.users[n].uid === u.uid);
      return [
        on || String(u ? u.uid : 0), // the host knows only the number
        String(base + p.pid),
        String(p.ppid ? base + p.ppid : base - 21),
        "0",
        IG.strftime("%R", p.at || c.startedAt),
        c.tty ? "pts/0" : "?",
        "00:00:00",
        p.cmd,
      ];
    });
    return [["UID", "PID", "PPID", "C", "STIME", "TTY", "TIME", "CMD"], ...rows];
  }
  function top(x) {
    const c = containerOf(x, x.pos[0]);
    if (c.status !== "running") daemon(`container ${c.id} is not running`);
    return x.say(tabbed(processes(x, c), 20));
  }
  /** Numbers that look like those of a small container: they stay for a while and grow slowly. */
  function usage(x, c) {
    const run = c.status === "running";
    const up = Math.max(1, (x.w.now() - (c.startedAt || x.w.now())) / 1000);
    const h = (what, n) => (U.hash(c.id + what) % (n * 100)) / 100;
    const total = x.D.host.memMiB * 1048576;
    const main = { db: 46, cache: 9.8, web: 7.4, app: 28 }[c.meta.kind] || 1.2;
    const mem = run ? (main + h("mem", 6)) * 1048576 : 0;
    const limit = c.memory || total;
    const asked = c.log.length * 900;
    return {
      cpu: run ? h("cpu" + Math.floor(up / 7), c.meta.kind === "tool" ? 0.05 : 0.3) : 0,
      mem,
      limit,
      net: run ? [1000 + asked + Math.min(up, 3600), asked] : [0, 0],
      io: run ? [h("in", 9) * 1e6, h("out", 1) * 1e5] : [0, 0],
      pids: run ? (c.inside.processes().length || 1) + (c.meta.kind === "db" ? 1 : 0) : 0,
    };
  }
  const binary = (n) => {
    const units = ["B", "KiB", "MiB", "GiB", "TiB"];
    let i = 0;
    while (n >= 1024 && i < units.length - 1) {
      n /= 1024;
      i++;
    }
    return Number(n.toPrecision(4)) + units[i];
  };
  function stats(x) {
    const { f, D, sh } = x;
    const all = x.pos.length
      ? x.pos.map((n) => containerOf(x, n))
      : D.containers.filter((c) => f.all || c.status === "running");
    x.say(
      list({
        format: f.format,
        heads: {
          Container: "CONTAINER",
          ID: "CONTAINER ID",
          Name: "NAME",
          CPUPerc: "CPU %",
          MemUsage: "MEM USAGE / LIMIT",
          MemPerc: "MEM %",
          NetIO: "NET I/O",
          BlockIO: "BLOCK I/O",
          PIDs: "PIDS",
        },
        usual: ["ID", "Name", "CPUPerc", "MemUsage", "MemPerc", "NetIO", "BlockIO", "PIDs"],
        kind: "Stats",
        rows: all.map((c) => {
          const u = usage(x, c);
          return {
            Container: short(c.id),
            ID: f["no-trunc"] ? c.id : short(c.id),
            Name: c.name,
            CPUPerc: `${u.cpu.toFixed(2)}%`,
            MemUsage: `${binary(u.mem)} / ${binary(u.limit)}`,
            MemPerc: `${((u.mem / u.limit) * 100).toFixed(2)}%`,
            NetIO: u.net.map((n) => size(n)).join(" / "),
            BlockIO: u.io.map((n) => size(n)).join(" / "),
            PIDs: String(u.pids),
          };
        }),
      }),
    );
    if (f["no-stream"]) return x.pass(1000);
    if (!sh.job && sh.deadline === Infinity)
      x.err(
        IG.t("ℹ 1 回分だけ表示しました（本物は Ctrl+C を押すまで更新し続けます。1 回だけ見るときは --no-stream）。\n"),
      );
    sh.pass(Infinity);
    return 0;
  }
  function port(x) {
    const c = containerOf(x, x.pos[0]);
    const own = c.status === "running" ? c.ports : [];
    const at = (p) => `${p.ip || "0.0.0.0"}:${p.host}`;
    if (x.pos[1] === undefined) return x.say(own.map((p) => `${p.container}/${p.proto} -> ${at(p)}\n`).join(""));
    const [n, proto = "tcp"] = x.pos[1].split("/");
    const hits = own.filter((p) => String(p.container) === n && p.proto === proto);
    if (!hits.length) oops(`Error: No public port '${n}/${proto}' published for ${x.pos[0]}`);
    return x.say(hits.map((p) => at(p) + "\n").join(""));
  }
  function diff(x) {
    const c = containerOf(x, x.pos[0]);
    if (!c.inside) return 0;
    return x.say(
      c.inside
        .changes()
        .map(([kind, p]) => `${kind} ${p}\n`)
        .join(""),
    );
  }

  /* ================================================================ docker inspect */
  const mac = (ip) =>
    "02:42:" +
    ip
      .split(".")
      .map((n) => Number(n).toString(16).padStart(2, "0"))
      .join(":");
  const envList = (env) => Object.entries(env || {}).map(([k, v]) => `${k}=${v}`);
  const healthTest = (h) =>
    h.none ? ["NONE"] : h.shell ? ["CMD-SHELL", h.test[h.test.length - 1]] : ["CMD", ...h.test];
  const healthCheck = (h) =>
    !h
      ? {}
      : {
          Healthcheck: h.none
            ? { Test: ["NONE"] }
            : Object.assign(
                { Test: healthTest(h), Interval: h.interval * 1e6, Timeout: h.timeout * 1e6 },
                h.startPeriod ? { StartPeriod: h.startPeriod * 1e6 } : {},
                { Retries: h.retries },
              ),
        };
  const portKey = (p) => `${p.container}/${p.proto || "tcp"}`;
  function inspectContainer(x, c) {
    const { D } = x;
    const run = /^(running|paused)$/.test(c.status);
    const health = D.healthOf(c);
    const dir = `/var/lib/docker/containers/${c.id}`;
    const layer = `/var/lib/docker/overlay2/${U.hex("layer" + c.id, 64)}`;
    const conf = IG.inside.config(c.meta);
    const bind = (ports, ip) => {
      const out = {};
      for (const p of ports)
        (out[portKey(p)] = out[portKey(p)] || []).push({ HostIp: p.ip || ip, HostPort: String(p.host) });
      return out;
    };
    const exposed = [...new Set([conf.port ? `${conf.port}/tcp` : null, ...c.ports.map(portKey)].filter(Boolean))];
    const published = bind(c.ports, "0.0.0.0");
    const nets = D.netsOf(c).filter((n) => !/^container:/.test(n));
    const endpoint = (n) => {
      const net = D.nets[n] || {};
      const s = D.subnetOf(n);
      const ip = run ? D.ipOf(c, n) : "";
      return {
        IPAMConfig: null,
        Links: null,
        Aliases: (D.aliasesOf(c, n).length && D.aliasesOf(c, n)) || null,
        MacAddress: ip ? mac(ip) : "",
        DriverOpts: null,
        NetworkID: net.id || "",
        EndpointID: ip ? U.hex("endpoint" + c.id + n, 64) : "",
        Gateway: ip && s ? s.gateway : "",
        IPAddress: ip,
        IPPrefixLen: ip && s ? s.bits : 0,
        IPv6Gateway: "",
        GlobalIPv6Address: "",
        GlobalIPv6PrefixLen: 0,
        DNSNames:
          n === "bridge" ? null : [...new Set([c.name, ...D.aliasesOf(c, n), c.service, short(c.id)].filter(Boolean))],
      };
    };
    const bridge = nets[0] === "bridge" ? endpoint("bridge") : null;
    const zero = (names, v) => Object.fromEntries(names.split(" ").map((k) => [k, v]));
    return {
      Id: c.id,
      Created: nano(c.created),
      Path: c.entry.concat(c.cmd)[0] || "",
      Args: c.entry.concat(c.cmd).slice(1),
      State: Object.assign(
        {
          Status: c.status,
          Running: run || c.status === "restarting",
          Paused: c.status === "paused",
          Restarting: c.status === "restarting",
          OOMKilled: !!c.oomKilled,
          Dead: false,
          Pid: run ? 6900 + (U.hash(c.id) % 20000) + 1 : 0,
          ExitCode: c.status === "running" ? 0 : c.exitCode || 0,
          Error: c.problem ? c.problem.text : "",
          StartedAt: c.startedAt ? nano(c.startedAt) : "0001-01-01T00:00:00Z",
          FinishedAt: c.finishedAt ? nano(c.finishedAt) : "0001-01-01T00:00:00Z",
        },
        health
          ? {
              Health: {
                Status: health.status,
                FailingStreak: health.failing,
                Log: health.log.map((l) => ({
                  Start: nano(l.at),
                  End: nano(l.at + 60),
                  ExitCode: l.code,
                  Output: l.text,
                })),
              },
            }
          : {},
      ),
      Image: "sha256:" + D.imageHash({ id: c.imageId }),
      ResolvConfPath: `${dir}/resolv.conf`,
      HostnamePath: `${dir}/hostname`,
      HostsPath: `${dir}/hosts`,
      LogPath: `${dir}/${c.id}-json.log`,
      Name: "/" + c.name,
      RestartCount: c.restarts,
      Driver: "overlay2",
      Platform: "linux",
      MountLabel: "",
      ProcessLabel: "",
      AppArmorProfile: "docker-default",
      ExecIDs: null,
      HostConfig: Object.assign(
        {
          Binds: c.mounts.some((m) => m.type !== "tmpfs")
            ? c.mounts
                .filter((m) => m.type !== "tmpfs")
                .map((m) => `${m.type === "volume" ? m.name : m.source}:${m.target}${m.ro ? ":ro" : ""}`)
            : null,
          ContainerIDFile: "",
          LogConfig: { Type: "json-file", Config: {} },
          NetworkMode: c.network,
          PortBindings: bind(c.ports, ""),
          RestartPolicy: { Name: c.restart.name, MaximumRetryCount: c.restart.max },
          AutoRemove: !!c.autoRemove,
          VolumeDriver: "",
          VolumesFrom: null,
          ConsoleSize: [40, 120],
          CapAdd: (c.capAdd || []).length ? c.capAdd : null,
          CapDrop: (c.capDrop || []).length ? c.capDrop : null,
          CgroupnsMode: "private",
          Dns: [],
          DnsOptions: [],
          DnsSearch: [],
          ExtraHosts: (c.hosts || []).length ? c.hosts.map(([ip, n]) => `${n}:${ip}`) : null,
          GroupAdd: null,
          IpcMode: "private",
          Cgroup: "",
          Links: null,
          OomScoreAdj: 0,
          PidMode: "",
          Privileged: !!c.privileged,
          PublishAllPorts: false,
          ReadonlyRootfs: !!c.readOnly,
          SecurityOpt: null,
          UTSMode: "",
          UsernsMode: "",
          ShmSize: 67108864,
          Runtime: "runc",
          Isolation: "",
          CpuShares: 0,
          Memory: c.memory || 0,
          NanoCpus: c.nanoCpus || 0,
          CgroupParent: "",
          BlkioWeight: 0,
        },
        zero("BlkioWeightDevice BlkioDeviceReadBps BlkioDeviceWriteBps BlkioDeviceReadIOps BlkioDeviceWriteIOps", []),
        zero("CpuPeriod CpuQuota CpuRealtimePeriod CpuRealtimeRuntime", 0),
        { CpusetCpus: "", CpusetMems: "", Devices: [], DeviceCgroupRules: null, DeviceRequests: null },
        zero("MemoryReservation MemorySwap", c.memory ? c.memory * 2 : 0),
        { MemorySwappiness: null, OomKillDisable: null, PidsLimit: null, Ulimits: [] },
      ),
      GraphDriver: {
        Data: {
          LowerDir: `${layer}-init/diff:/var/lib/docker/overlay2/${U.hex("layer" + c.imageId, 64)}/diff`,
          MergedDir: `${layer}/merged`,
          UpperDir: `${layer}/diff`,
          WorkDir: `${layer}/work`,
        },
        Name: "overlay2",
      },
      Mounts: c.mounts.map((m) =>
        Object.assign(
          { Type: m.type },
          m.type === "volume" ? { Name: m.name } : {},
          { Source: m.source, Destination: m.target },
          m.type === "volume" ? { Driver: "local", Mode: "z" } : { Mode: m.ro ? "ro" : "" },
          { RW: !m.ro, Propagation: m.type === "bind" ? "rprivate" : "" },
        ),
      ),
      Config: Object.assign(
        {
          Hostname: c.hostname,
          Domainname: "",
          User: c.user || "",
          AttachStdin: !!c.stdin && !c.detached,
          AttachStdout: !c.detached,
          AttachStderr: !c.detached,
        },
        exposed.length ? { ExposedPorts: Object.fromEntries(exposed.map((p) => [p, {}])) } : {},
        {
          Tty: !!c.tty,
          OpenStdin: !!c.stdin,
          StdinOnce: !!c.stdin && !c.detached,
          Env: envList(c.env),
          Cmd: c.cmd.length ? c.cmd : null,
        },
        healthCheck(c.health),
        {
          Image: c.imageName || c.imageRef,
          Volumes: conf.volumes.length ? Object.fromEntries(conf.volumes.map((v) => [v, {}])) : null,
          WorkingDir: c.workdir === "/" ? "" : c.workdir,
          Entrypoint: c.entry.length ? c.entry : null,
          OnBuild: null,
          Labels: c.labels || {},
        },
        conf.stop || c.stopSignal ? { StopSignal: c.stopSignal || conf.stop } : {},
      ),
      NetworkSettings: Object.assign(
        {
          Bridge: "",
          SandboxID: run ? U.hex("sandbox" + c.id, 64) : "",
          SandboxKey: run ? `/var/run/docker/netns/${U.hex("sandbox" + c.id, 12)}` : "",
          Ports: run ? Object.assign(Object.fromEntries(exposed.map((p) => [p, null])), published) : {},
          HairpinMode: false,
          LinkLocalIPv6Address: "",
          LinkLocalIPv6PrefixLen: 0,
          SecondaryIPAddresses: null,
          SecondaryIPv6Addresses: null,
          EndpointID: bridge ? bridge.EndpointID : "",
          Gateway: bridge ? bridge.Gateway : "",
          GlobalIPv6Address: "",
          GlobalIPv6PrefixLen: 0,
          IPAddress: bridge ? bridge.IPAddress : "",
          IPPrefixLen: bridge ? bridge.IPPrefixLen : 0,
          IPv6Gateway: "",
          MacAddress: bridge ? bridge.MacAddress : "",
        },
        { Networks: Object.fromEntries(nets.map((n) => [n, endpoint(n)])) },
      ),
    };
  }
  function inspectImage(x, img) {
    const { D } = x;
    const { meta } = img;
    const conf = IG.inside.config(meta);
    const all = D.images.filter((i) => i.id === img.id && i.ref !== "<none>:<none>");
    const ports = meta.exposes || (conf.port ? [`${conf.port}/tcp`] : []);
    const layer = `/var/lib/docker/overlay2/${U.hex("layer" + img.id, 64)}`;
    return {
      Id: "sha256:" + D.imageHash(img),
      RepoTags: all.map((i) => i.ref),
      RepoDigests: all
        .filter(IG.docker.digestOf)
        .map((i) => `${i.ref.replace(/:[^:/]*$/, "")}@${IG.docker.digestOf(i)}`),
      Parent: "",
      Comment: meta.comment || "buildkit.dockerfile.v0",
      Created: nano(img.created),
      DockerVersion: "",
      Author: meta.author || "",
      Config: Object.assign(
        {
          Hostname: "",
          Domainname: "",
          User: meta.user || (conf.user === "root" ? "" : conf.user),
          AttachStdin: false,
          AttachStdout: false,
          AttachStderr: false,
        },
        ports.length ? { ExposedPorts: Object.fromEntries(ports.map((p) => [p, {}])) } : {},
        {
          Tty: false,
          OpenStdin: false,
          StdinOnce: false,
          Env: envList(conf.env),
          Cmd: conf.cmd.length ? conf.cmd : null,
        },
        healthCheck(meta.health),
        {
          Image: "",
          Volumes: conf.volumes.length ? Object.fromEntries(conf.volumes.map((v) => [v, {}])) : null,
          WorkingDir: conf.workdir === "/" ? "" : conf.workdir,
          Entrypoint: conf.entry.length ? conf.entry : null,
          OnBuild: meta.onbuild || null,
          Labels: meta.labels || null,
        },
        conf.stop ? { StopSignal: conf.stop } : {},
      ),
      Architecture: "amd64",
      Os: "linux",
      Size: bytes(meta.size),
      GraphDriver: {
        Data: { MergedDir: `${layer}/merged`, UpperDir: `${layer}/diff`, WorkDir: `${layer}/work` },
        Name: "overlay2",
      },
      RootFS: { Type: "layers", Layers: IG.docker.layers(img).map((l) => "sha256:" + U.hex("diff" + l, 64)) },
      Metadata: { LastTagTime: meta.pulled === false ? nano(img.created) : "0001-01-01T00:00:00Z" },
    };
  }
  function inspectNetwork(x, n) {
    const { D } = x;
    const s = D.subnetOf(n.name);
    const on = D.membersOf(n.name).filter((c) => c.status === "running" || c.status === "paused");
    return {
      Name: n.name,
      Id: n.id,
      Created: nano(n.created),
      Scope: "local",
      Driver: n.driver,
      EnableIPv6: false,
      IPAM: {
        Driver: "default",
        Options: n.name === "bridge" ? null : {},
        Config: s ? [{ Subnet: s.subnet, Gateway: s.gateway }] : [],
      },
      Internal: n.internal,
      Attachable: false,
      Ingress: false,
      ConfigFrom: { Network: "" },
      ConfigOnly: false,
      Containers: Object.fromEntries(
        on.map((c) => {
          const ip = D.ipOf(c, n.name);
          return [
            c.id,
            {
              Name: c.name,
              EndpointID: U.hex("endpoint" + c.id + n.name, 64),
              MacAddress: ip ? mac(ip) : "",
              IPv4Address: ip && s ? `${ip}/${s.bits}` : "",
              IPv6Address: "",
            },
          ];
        }),
      ),
      Options:
        n.name === "bridge"
          ? {
              "com.docker.network.bridge.default_bridge": "true",
              "com.docker.network.bridge.enable_icc": "true",
              "com.docker.network.bridge.enable_ip_masquerade": "true",
              "com.docker.network.bridge.host_binding_ipv4": "0.0.0.0",
              "com.docker.network.bridge.name": "docker0",
              "com.docker.network.driver.mtu": "1500",
            }
          : {},
      Labels: n.labels || {},
    };
  }
  const inspectVolume = (x, v) => ({
    CreatedAt: new Date(v.created).toISOString().replace(/\.\d+Z$/, "Z"),
    Driver: "local",
    Labels: v.anonymous ? { "com.docker.volume.anonymous": "" } : Object.keys(v.labels || {}).length ? v.labels : null,
    Mountpoint: x.D.volumePath(v.name),
    Name: v.name,
    Options: null,
    Scope: "local",
  });
  /** Prints objects as JSON, or as --format asks; what is not there comes as an error after them. */
  function show(x, names, find) {
    const { f } = x;
    const found = [];
    const errors = [];
    for (const n of names) {
      const o = find(n);
      if (typeof o === "string") errors.push(o);
      else found.push(o);
    }
    if (f.format && f.format !== "json") {
      const strict = (k) => `map has no entry for key "${k}"`;
      const text = unescape(f.format);
      // a template with a mistake says so before anything is looked up
      if (!found.length) fill(text.replace(/\{\{[\s\S]*?\}\}/g, ""), {}, {}, 64);
      x.say(found.length ? found.map((o) => fill(text, o, { strict }, 1) + "\n").join("") : "\n");
    } else x.say((f.format ? JSON.stringify(found) : JSON.stringify(found, null, 4)) + "\n");
    if (errors.length) oops(errors.join("\n"));
    return 0;
  }
  const lookers = {
    container: (x, n) => {
      const c = x.D.byName(n);
      if (!c) return null;
      const o = inspectContainer(x, c);
      if (x.f.size) Object.assign(o, { SizeRw: written(c), SizeRootFs: bytes(c.meta.size) + written(c) });
      return o;
    },
    image: (x, n) => {
      const i = x.D.findImage(n);
      return i && inspectImage(x, i);
    },
    network: (x, n) => {
      const net = x.D.findNetwork(n);
      return net && inspectNetwork(x, net);
    },
    volume: (x, n) => (x.D.volumes[n] ? inspectVolume(x, x.D.volumes[n]) : null),
  };
  function inspect(x) {
    const type = x.f.type;
    if (type !== undefined && !lookers[type]) oops(`"${type}" is not a valid value for --type`);
    const kinds = type ? [type] : ["container", "image", "network", "volume"];
    return show(x, x.pos, (n) => {
      for (const k of kinds) {
        const o = lookers[k](x, n);
        if (o) return o;
      }
      return type ? `Error: No such ${type}: ${n}` : `Error: No such object: ${n}`;
    });
  }
  /** docker image inspect and the like: one kind of object. */
  const inspectOne = (kind, missing) => (x) =>
    show(x, x.pos, (n) => lookers[kind](x, n) || "Error response from daemon: " + missing(n));

  /* ================================================================ files in and out */
  function writeLocal(x, file, content, size) {
    const { ctx, sh } = x;
    const p = ctx.resolve(file);
    if (!ctx.vfs.isDir(VFS.parent(p)))
      oops(`invalid output path: directory "${VFS.parent(file) || "."}" does not exist`);
    if (ctx.vfs.isDir(p)) oops(`open ${file}: is a directory`);
    if (!sh.canWrite(p)) oops(`open ${file}: permission denied`);
    ctx.vfs.write(
      p,
      content,
      Object.assign({ owner: ctx.user, group: ctx.host.primaryGroup(ctx.user), mode: 0o600 }, size ? { size } : {}),
    );
  }
  const onTerminal = (x) => !!(x.ctx.io.fd[1] && x.ctx.io.fd[1].term);
  /** The files under a path as entries of an archive; the names in it begin with `as`. */
  function pack(v, top, as) {
    const out = [];
    const add = (p, name) => {
      const n = v.nodes.get(p);
      if (!n || n.dev) return;
      out.push({
        path: name,
        type: n.type,
        mode: n.mode,
        owner: n.owner,
        group: n.group,
        mtime: n.mtime,
        content: n.content,
        target: n.target,
        size: n.size,
      });
      if (n.type === "d")
        for (const c of v.children(p))
          if (v.nodes.get(VFS.norm(c.name, p))) add(VFS.norm(c.name, p), name ? `${name}/${c.name}` : c.name);
    };
    add(top, as);
    return out.filter((e) => e.path);
  }
  /** Puts the entries of an archive under a folder. o: {owner, group} instead of those in the archive */
  function unpack(v, dir, entries, o = {}) {
    for (const e of entries) {
      const at = VFS.norm(e.path, dir);
      if (e.type === "d" && v.isDir(at)) continue;
      if (!v.isDir(VFS.parent(at))) v.mkdirp(VFS.parent(at), o);
      const n = {
        type: e.type || "f",
        mode: e.mode,
        owner: o.owner || e.owner || "root",
        group: o.group || e.group || "root",
        mtime: e.mtime,
      };
      if (n.type === "f") Object.assign(n, { content: e.content || "" }, e.size === undefined ? {} : { size: e.size });
      if (n.type === "l") Object.assign(n, { target: e.target });
      v.nodes.set(v.real(at) || at, n);
    }
  }
  // a tar archive: every file fills blocks of 512 bytes, after a block that describes it
  const tarSize = (entries) =>
    entries.reduce((n, e) => {
      const length = e.size === undefined ? (e.content || "").length : e.size;
      return n + 512 + (e.type === "f" ? Math.ceil(length / 512) * 512 : 0);
    }, 1024);
  function cp(x) {
    const { ctx, D, sh, f } = x;
    // web:/etc/nginx.conf, but ./a:b and /a:b are files here
    const place = (a) => {
      const m = /^([^:/.][^:/]*):([\s\S]*)$/.exec(a);
      return m ? { box: m[1], path: m[2] } : { box: null, path: a };
    };
    const [from, to] = x.pos.map(place);
    if (from.box && to.box) oops("copying between containers is not supported");
    if (!from.box && !to.box) oops("must specify at least one container source");
    const c = containerOf(x, from.box || to.box);
    const box = D.filesOf(c);
    const name = from.box || to.box;
    const inBox = (p) => VFS.norm(p || "/", "/");
    const done = (n, where) => {
      const { fd } = ctx.io;
      if (!f.quiet && fd[2] && fd[2].term) x.err(`Successfully copied ${size(n)} to ${where}\n`);
      return 0;
    };
    const src = from.box ? box.vfs : ctx.vfs;
    const dst = from.box ? ctx.vfs : box.vfs;
    let entries;
    if (from.path === "-" && !from.box) {
      entries = IG.archives.read(ctx.stdin) || daemon("Error processing tar file(exit status 1): unexpected EOF");
      if (!dst.isDir(inBox(to.path))) daemon(`extraction point is not a directory`);
      unpack(dst, inBox(to.path), entries, { owner: "root", group: "root" });
      return done(tarSize(entries), `${name}:${to.path}`);
    }
    const path = from.box ? inBox(from.path) : ctx.resolve(from.path);
    if (!src.lexists(path)) {
      if (from.box) daemon(`Could not find the file ${from.path || "/"} in container ${name}`);
      oops(`lstat ${path}: no such file or directory`);
    }
    if (!from.box && !sh.canRead(path)) oops(`open ${path}: permission denied`);
    const real = f["follow-link"] ? src.real(path) || path : path;
    const folder = src.nodes.get(src.real(real) || real).type === "d";
    const contents = /(^|\/)\.$/.test(from.path); // SRC/. stands for what is in it
    if (to.path === "-" && !to.box) {
      if (onTerminal(x)) oops("cowardly refusing to copy to a terminal. Use the -o flag or redirect");
      entries = pack(src, src.real(real) || real, contents ? "" : VFS.base(path));
      return x.say(IG.archives.write(entries));
    }
    const target = to.box ? inBox(to.path) : ctx.resolve(to.path);
    const isDir = dst.isDir(target);
    if (!isDir && /\/$/.test(to.path) && !folder)
      if (to.box) daemon(`Could not find the file ${target} in container ${name}`);
      else oops(`invalid output path: directory "${target}" does not exist`);
    if (dst.exists(target) && !isDir && folder) oops("cannot copy directory");
    // into a folder that is there, or under the new name
    const into = isDir ? target : VFS.parent(target);
    const as = !isDir ? VFS.base(target) : contents ? "" : VFS.base(path);
    if (!dst.isDir(into))
      if (to.box) daemon(`Could not find the file ${into} in container ${name}`);
      else oops(`invalid output path: directory "${into}" does not exist`);
    entries = pack(src, src.real(real) || real, as);
    if (to.box) {
      if (box.readOnly(target))
        daemon(c.readOnly ? "container rootfs is marked read-only" : "mounted volume is marked read-only");
      unpack(dst, into, entries, f.archive ? {} : { owner: "root", group: "root" });
      return done(tarSize(entries), `${name}:${to.path}`);
    }
    if (!sh.canWrite(VFS.norm(as || "x", into))) oops(`open ${VFS.norm(as || ".", into)}: permission denied`);
    unpack(dst, into, entries, { owner: ctx.user, group: ctx.host.primaryGroup(ctx.user) });
    return done(tarSize(entries), /(^|\/)\.$/.test(to.path) ? `${target === "/" ? "" : target}/.` : target);
  }
  /** Takes what a command writes: into a file (-o) or to its standard output. */
  function deliver(x, entries) {
    const text = IG.archives.write(entries);
    if (x.f.output) return writeLocal(x, x.f.output, text, IG.archives.size(entries));
    if (onTerminal(x)) oops("cowardly refusing to save to a terminal. Use the -o flag or redirect");
    return x.say(text);
  }
  const HIDDEN = ".corelab"; // what the lab keeps in an exported archive: which system the files are of
  function exportFiles(x) {
    const box = x.D.filesOf(containerOf(x, x.pos[0]));
    const { meta } = box.inside.image;
    const entries = pack(box.vfs, "/", "").filter((e) => !/^(proc|sys|dev)\//.test(e.path));
    const { pkgs, commands, users, groups } = box.snapshot();
    const note = {
      os: IG.inside.systemOf(meta),
      prog: IG.inside.programName(meta),
      version: meta.version,
      runtime: meta.runtime,
      snap: { pkgs, commands, users, groups },
      size: meta.size,
    };
    entries.push({ path: HIDDEN, type: "f", mode: 0o600, content: JSON.stringify(note), mtime: x.w.now() });
    return deliver(x, entries) || 0;
  }
  function importFiles(x) {
    const [file, ref] = x.pos;
    const text = file === "-" ? x.ctx.stdin : readLocal(x, file, (why) => oops(`open ${file}: ${why}`));
    const entries = IG.archives.read(text) || daemon("archive/tar: invalid tar header");
    const note = JSON.parse((entries.find((e) => e.path === HIDDEN) || { content: "{}" }).content);
    const files = {};
    for (const e of entries)
      if (e.path !== HIDDEN)
        files["/" + e.path] = {
          type: e.type,
          mode: e.mode,
          owner: e.owner,
          group: e.group,
          mtime: e.mtime,
          content: e.content,
          target: e.target,
          size: e.size,
        };
    const meta = Object.assign(
      {
        kind: "tool",
        os: "scratch",
        prog: "shell",
        size: size(tarSize(entries)),
        vulns: { critical: 0, high: 0, medium: 0, low: 0 },
      },
      note,
      {
        files,
        pulled: false,
        comment: x.f.message || "Imported from -",
        cmd: [],
        imageId: IG.images.id(U.hex(text, 16)),
      },
    );
    const img = ref
      ? x.D.addLocal(ref, meta)
      : x.D.addDangling(
          meta,
          x.D.images.find((i) => i.id === meta.imageId),
        );
    return x.say(`sha256:${x.D.imageHash(change(x, img, ref))}\n`);
  }
  /** docker commit -c, docker import -c: Dockerfile instructions on top of an image. */
  function change(x, img, ref) {
    const list = x.list("change");
    if (!list.length) return img;
    const r = IG.dockerfile.build(x.D, {
      text: `FROM ${img.id}\n${list.join("\n")}\n`,
      tags: ref ? [ref] : [],
      vfs: x.ctx.vfs,
      dir: "/",
    });
    if (r.error) oops("Error response from daemon: " + r.error);
    return r.image;
  }
  function commit(x) {
    const { D, w, f } = x;
    const [name, ref] = x.pos;
    const c = containerOf(x, name);
    const box = D.filesOf(c);
    const snap = box.snapshot();
    const base = IG.inside.config(c.meta).env;
    const added = written(c);
    const meta = Object.assign(U.clone(c.meta), {
      files: snap.files,
      env: Object.fromEntries(Object.entries(c.env).filter(([k, v]) => (c.meta.env || {})[k] === v || base[k] !== v)),
      labels: Object.assign({}, c.labels),
      workdir: c.workdir,
      user: c.user || undefined,
      comment: f.message || "",
      author: f.author || "",
      base: c.imageRef,
      pulled: false,
      size: size(bytes(c.meta.size) + added),
      history: [
        { by: IG.docker.commandText(c.entry.concat(c.cmd)), bytes: added, at: w.now(), comment: f.message || "" },
      ].concat(historyOf(x, { meta: c.meta, id: c.imageId, created: w.now() }).slice(0)),
    });
    delete snap.files;
    meta.snap = snap;
    if (c.cmd.length) meta.cmd = c.cmd;
    if (c.entry.join(" ") !== (IG.inside.config(c.meta).entry || []).join(" ")) meta.entrypoint = c.entry;
    meta.imageId = IG.images.id(U.hex(JSON.stringify([c.id, w.now(), snap.pkgs, Object.keys(meta.files || {})]), 16));
    if (ref && /[A-Z]/.test(ref.split(":")[0].replace(/^[^/]*[.:][^/]*\//, "")))
      daemon(`invalid reference format: repository name (library/${ref}) must be lowercase`);
    const img = ref ? D.addLocal(ref, meta) : D.addDangling(meta);
    D.event("container", "commit", c.name, { image: c.imageRef });
    return x.say(`sha256:${D.imageHash(change(x, img, ref))}\n`);
  }

  /* ================================================================ images */
  /** The steps that have made an image: {by, bytes, at, comment}, the newest first. */
  function historyOf(x, img) {
    const { meta } = img;
    const kit = "buildkit.dockerfile.v0";
    if (meta.history)
      return meta.history.map((h) =>
        Object.assign({ at: h.old ? x.w.now() - 24 * 86400e3 : img.created, comment: h.old ? "" : kit }, h),
      );
    const conf = IG.inside.config(meta);
    const system = IG.inside.SYSTEMS[IG.inside.systemOf(meta)];
    const total = bytes(meta.size);
    const base = Math.min(total, Math.round((system.size || 0) * 1e6));
    const prog = IG.inside.programName(meta);
    const words = (list) => `[${list.map((w) => JSON.stringify(w)).join(" ")}]`;
    const out = [];
    const add = (by, n = 0) => out.push({ by, bytes: n, at: img.created, comment: kit });
    if (prog !== "shell") {
      if (conf.cmd.length) add(`CMD ${words(conf.cmd)}`);
      if (conf.stop) add(`STOPSIGNAL ${conf.stop}`);
      if (conf.port) add(`EXPOSE map[${conf.port}/tcp:{}]`);
      if (conf.entry.length) add(`ENTRYPOINT ${words(conf.entry)}`);
      if (conf.volumes.length) add(`VOLUME [${conf.volumes.join(" ")}]`);
      if (conf.workdir !== "/") add(`WORKDIR ${conf.workdir}`);
      if (total > base)
        add(
          `RUN /bin/sh -c set -eux; ${system.pkgs ? "apt-get update; apt-get install -y --no-install-recommends ca-certificates" : "apk add --no-cache --virtual .build-deps"} … # buildkit`,
          total - base,
        );
      for (const [k, v] of Object.entries(conf.env).reverse())
        if (k !== "PATH" || /:.*:.*:.*:.*:.*:/.test(v)) add(`ENV ${k}=${v}`);
    }
    if (system.bare) return out;
    const at = img.created - 9 * 86400e3;
    out.push(
      { by: `/bin/sh -c #(nop)  CMD ${words([system.bash ? "/bin/bash" : "/bin/sh"])}`, bytes: 0, at, comment: "" },
      { by: `/bin/sh -c #(nop) ADD file:${U.hex("rootfs" + system.name, 64)} in / `, bytes: base, at, comment: "" },
    );
    return out;
  }
  function history(x) {
    const { f } = x;
    const img = imageOf(x, x.pos[0]);
    const whole = !!f["no-trunc"];
    const cut = (t) => (whole || t.length <= 45 ? t : t.slice(0, 44) + "…");
    const rows = historyOf(x, img).map((h, i) => ({
      ID: i ? "<missing>" : whole ? "sha256:" + x.D.imageHash(img) : img.id.slice(0, 12),
      CreatedSince: ago(x, h.at),
      CreatedAt: new Date(h.at).toISOString().replace(/\.\d+Z$/, "Z"),
      CreatedBy: cut(h.by.replace(/\t/g, " ")),
      Size: f.human === false ? String(h.bytes || 0) : size(h.bytes || 0),
      Comment: h.comment || "",
    }));
    if (f.quiet) return x.say(rows.map((r) => r.ID + "\n").join(""));
    return x.say(
      list({
        format: f.format,
        heads: {
          ID: "IMAGE",
          CreatedSince: "CREATED",
          CreatedAt: "CREATED AT",
          CreatedBy: "CREATED BY",
          Size: "SIZE",
          Comment: "COMMENT",
        },
        usual: ["ID", f.human === false ? "CreatedAt" : "CreatedSince", "CreatedBy", "Size", "Comment"],
        rows,
        kind: "History",
      }),
    );
  }
  function images(x) {
    const { f, D } = x;
    const by = filtersOf(x, ["before", "dangling", "label", "reference", "since", "until"]);
    let rows = D.images.slice().sort((a, b) => b.created - a.created);
    const only = x.pos[0];
    const fits = (i, pattern) => {
      const re = new RegExp(
        `^${pattern
          .replace(/[.+^${}()|[\]\\]/g, "\\$&")
          .replace(/\*/g, "[^/]*")
          .replace(/\?/g, "[^/]")}$`,
      );
      const at = i.ref.lastIndexOf(":");
      return re.test(i.ref) || re.test(i.ref.slice(0, at));
    };
    if (only) rows = rows.filter((i) => i.ref !== "<none>:<none>" && fits(i, only));
    if (by.reference) rows = rows.filter((i) => by.reference.some((r) => fits(i, r)));
    if (by.label) rows = rows.filter((i) => by.label.every((l) => hasLabel(i.meta.labels, l)));
    if (by.dangling) rows = rows.filter((i) => (i.ref === "<none>:<none>") === /^(true|1)$/.test(by.dangling[0]));
    for (const k of ["before", "since"])
      if (by[k]) {
        const at = imageOf(x, by[k][0]).created;
        rows = rows.filter((i) => (k === "before" ? i.created < at : i.created > at));
      }
    const whole = !!f["no-trunc"];
    const id = (i) => (whole ? "sha256:" + D.imageHash(i) : i.id.slice(0, 12));
    if (f.quiet && !f.format) return x.say(rows.map((i) => id(i) + "\n").join(""));
    const usual = ["Repository", "Tag"].concat(f.digests ? "Digest" : [], ["ID", "CreatedSince", "Size"]);
    return x.say(
      list({
        format: f.format,
        heads: {
          Repository: "REPOSITORY",
          Tag: "TAG",
          Digest: "DIGEST",
          ID: "IMAGE ID",
          CreatedSince: "CREATED",
          CreatedAt: "CREATED AT",
          Size: "SIZE",
          Containers: "CONTAINERS",
          SharedSize: "SHARED SIZE",
          UniqueSize: "UNIQUE SIZE",
        },
        usual,
        kind: "Image",
        rows: rows.map((i) => {
          const at = i.ref.lastIndexOf(":");
          return {
            Repository: i.ref.slice(0, at),
            Tag: i.ref.slice(at + 1),
            Digest: IG.docker.digestOf(i) || "<none>",
            ID: id(i),
            CreatedSince: ago(x, i.created),
            CreatedAt: local(x, i.created),
            Size: i.meta.size || "0B",
            Containers: "N/A",
            SharedSize: "N/A",
            UniqueSize: "N/A",
          };
        }),
      }),
    );
  }
  function pullImage(x) {
    const ref = x.pos[0];
    const p = IG.images.parse(ref);
    if (/^(?!sha256:)[^:]*[A-Z]/.test(ref.replace(/^[^/]*[.:][^/]*\//, "")))
      oops(`invalid reference format: repository name (${pathOf(p)}) must be lowercase`);
    if (!/:[^/]*$|@sha256:/.test(ref) && !x.f.quiet) x.say(`Using default tag: ${p.tag}\n`);
    pull(x, ref, { say: x.say, quiet: x.f.quiet, no: daemon });
    return x.say(fullName(p) + "\n");
  }
  function removeImages(x) {
    const { D, f } = x;
    const errors = [];
    for (const n of x.pos) {
      const img = D.findImage(n);
      const byId = !!img && !D.images.some((i) => i.ref === D.norm(n));
      const fail = (text) => errors.push("Error response from daemon: " + text);
      if (!img) {
        fail(`No such image: ${asked(n)}`);
        continue;
      }
      const names = D.images.filter((i) => i.id === img.id);
      const last = byId || names.length === 1;
      const users = last ? D.usersOf(img) : [];
      const busy = users.find((c) => /^(running|paused|restarting)$/.test(c.status));
      if (busy && (f.force || byId)) {
        fail(
          `conflict: unable to delete ${img.id.slice(0, 12)} (cannot be forced) - image is being used by running container ${short(busy.id)}`,
        );
        continue;
      }
      if (users.length && !f.force) {
        fail(
          byId
            ? `conflict: unable to delete ${img.id.slice(0, 12)} (must be forced) - image is being used by stopped container ${short(users[0].id)}`
            : `conflict: unable to remove repository reference "${n}" (must force) - container ${short(users[0].id)} is using its referenced image ${img.id.slice(0, 12)}`,
        );
        continue;
      }
      if (byId && names.length > 1 && !f.force) {
        fail(
          `conflict: unable to delete ${img.id.slice(0, 12)} (must be forced) - image is referenced in multiple repositories`,
        );
        continue;
      }
      x.say(D.removeImage(img, !byId).join("\n") + "\n");
    }
    if (errors.length && f.force && errors.every((e) => /No such image/.test(e))) x.err(errors.join("\n") + "\n");
    else if (errors.length) oops(errors.join("\n"));
    return 0;
  }
  function tag(x) {
    const [from, to] = x.pos;
    const img = imageOf(x, from);
    if (!/^[a-z0-9][a-z0-9._-]*(:\d+)?(\/[a-z0-9][a-z0-9._-]*)*(:[\w][\w.-]*)?$/.test(to))
      oops(
        `Error parsing reference: "${to}" is not a valid repository/tag: invalid reference format${/[A-Z]/.test(to.split(":")[0]) ? ": repository name must be lowercase" : ""}`,
      );
    Object.assign(x.D.addLocal(to, img.meta, img.created), { id: img.id, tagged: true });
    x.D.event("image", "tag", to);
    return 0;
  }
  function push(x) {
    const { D, w, f } = x;
    const ref = x.pos[0];
    const p = IG.images.parse(ref);
    const at = p.host ? `${p.host}/${p.name}` : `docker.io/${pathOf(p)}`;
    if (!/:[^/]*$/.test(ref) && !f.quiet) x.say(`Using default tag: ${p.tag}\n`);
    x.say(`The push refers to repository [${at}]\n`);
    const img = D.images.find((i) => i.ref === D.norm(ref));
    if (!img) oops(`An image does not exist locally with the tag: ${p.host ? `${p.host}/${p.name}` : p.name}`);
    const layers = IG.docker.layers(img);
    const done = (digest, note) => {
      img.meta.pushed = true;
      if (!f.quiet) x.say(layers.map((l, i) => `${l}: ${note(i)}\n`).join(""));
      x.say(f.quiet ? `${at}:${p.tag}\n` : `${p.tag}: digest: ${digest} size: ${520 + 419 * layers.length}\n`);
      w.emit(`docker push ${p.full} (${digest.slice(0, 19)}…)`);
      return 0;
    };
    const failed = (why, hint) =>
      oops(`${layers.map((l) => `${l}: Preparing`).join("\n")}\n${why}${hint ? `\n\nℹ ${hint}` : ""}`);
    if (!p.host)
      failed(
        "denied: requested access to the resource is denied",
        IG.t(
          "Docker Hub ではなく社内レジストリに push するには、先に docker tag で <registry>/<project>/<repo>:<tag> 形式の名前を付けます。",
        ),
      );
    const own = IG.registry.at(w, p.host, { kind: "host", host: D.host.name });
    if (own) return done((img.digest = own.push(p, img)), () => "Pushed");
    if (!w.harbor || p.host !== w.harbor.host)
      oops(
        /^(localhost|127\.0\.0\.1)(:|$)/.test(p.host)
          ? `Get "http://${p.host}/v2/": dial tcp 127.0.0.1:${p.host.split(":")[1] || 80}: connect: connection refused`
          : `Get "https://${p.host}/v2/": dial tcp: lookup ${p.host.split(":")[0]}: no such host`,
      );
    const r = w.harbor.push(p, D.logins[p.host], img.meta);
    if (!r.ok) failed(r.error);
    img.digest = r.digest;
    return done(r.digest, (i) => (i === layers.length - 1 && r.mounted ? "Mounted from library/base" : "Pushed"));
  }
  function save(x) {
    const { D } = x;
    const manifest = [];
    const entries = [];
    const file = (path, content, bytes) =>
      entries.push({ path, type: "f", mode: 0o644, content, mtime: x.w.now(), size: bytes });
    entries.push({ path: "blobs", type: "d", mode: 0o755 }, { path: "blobs/sha256", type: "d", mode: 0o755 });
    for (const n of x.pos) {
      const hit = D.findImage(n);
      if (!hit) daemon(`reference does not exist: ${asked(n)}`);
      const layers = IG.docker.layers(hit).map((l) => `blobs/sha256/${U.hex("diff" + l, 64)}`);
      const sum = bytes(hit.meta.size);
      layers.forEach((l, i) => file(l, "", Math.round(i ? (sum * 0.3) / Math.max(1, layers.length - 1) : sum * 0.7)));
      const config = `blobs/sha256/${D.imageHash(hit)}`;
      file(
        config,
        JSON.stringify({
          architecture: "amd64",
          os: "linux",
          corelab: { meta: hit.meta, id: hit.id, created: hit.created },
        }),
      );
      manifest.push({
        Config: config,
        RepoTags: hit.ref === "<none>:<none>" || !D.images.some((i) => i.ref === D.norm(n)) ? null : [hit.ref],
        Layers: layers,
      });
    }
    file("manifest.json", JSON.stringify(manifest) + "\n");
    file("oci-layout", '{"imageLayoutVersion": "1.0.0"}');
    return deliver(x, entries) || 0;
  }
  function load(x) {
    const { D, ctx, f } = x;
    if (!f.input && ctx.io.stdin.tty) oops("requested load from stdin, but stdin is empty");
    const text = f.input ? readLocal(x, f.input, (why) => oops(`open ${f.input}: ${why}`)) : ctx.stdin;
    const entries = IG.archives.read(text) || daemon("archive/tar: invalid tar header");
    const manifest = entries.find((e) => e.path === "manifest.json");
    if (!manifest)
      daemon(`open /var/lib/docker/tmp/docker-import-${U.hash(text)}/repositories: no such file or directory`);
    for (const m of JSON.parse(manifest.content)) {
      const { meta, id, created } = JSON.parse(entries.find((e) => e.path === m.Config).content).corelab;
      meta.imageId = id;
      for (const ref of m.RepoTags || []) {
        D.addLocal(ref, U.clone(meta), created);
        x.say(`Loaded image: ${ref}\n`);
      }
      if (!m.RepoTags) {
        const img = D.addDangling(
          meta,
          D.images.find((i) => i.id === id),
        );
        x.say(`Loaded image ID: sha256:${D.imageHash(img)}\n`);
      }
    }
    return 0;
  }
  // what a search on Docker Hub finds for the images of the lab: description, stars
  /** @type {Record<string, any[]>} */
  const HUB = {
    "nginx": ["Official build of Nginx.", 20347],
    "nginxinc/nginx-unprivileged": ["Unprivileged NGINX Dockerfiles", 163],
    "httpd": ["The Apache HTTP Server Project", 4835],
    "redis": ["Redis is the world’s fastest data platform f…", 13162],
    "postgres": ["The PostgreSQL object-relational database sy…", 13872],
    "mysql": ["MySQL is a widely used, open-source relation…", 15607],
    "mariadb": ["MariaDB Server is a high performing open sou…", 5919],
    "python": ["Python is an interpreted, interactive, objec…", 9871],
    "node": ["Node.js is a JavaScript-based platform for s…", 13759],
    "golang": ["Go (golang) is a general purpose, higher-lev…", 4989],
    "alpine": ["A minimal Docker image based on Alpine Linux…", 11143],
    "ubuntu": ["Ubuntu is a Debian-based Linux operating sys…", 17353],
    "debian": ["Debian is a Linux distribution that's compos…", 5096],
    "busybox": ["Busybox base image.", 3388],
    "hello-world": ["Hello World! (an example of minimal Dockeriz…", 2343],
    "traefik/whoami": ["Tiny Go webserver that prints os information…", 85],
    "curlimages/curl": ["official docker image for curl - command lin…", 184],
  };
  function search(x) {
    const word = x.pos[0].toLowerCase();
    const rows = Object.entries(HUB)
      .filter(([n, [about]]) => n.includes(word) || about.toLowerCase().includes(word))
      .sort((a, b) => (b[0] === word ? 1 : 0) - (a[0] === word ? 1 : 0) || b[1][1] - a[1][1])
      .slice(0, Number(x.f.limit || 25));
    return x.say(
      list({
        format: x.f.format,
        heads: { Name: "NAME", Description: "DESCRIPTION", StarCount: "STARS", IsOfficial: "OFFICIAL" },
        usual: ["Name", "Description", "StarCount", "IsOfficial"],
        rows: rows.map(([n, [about, stars]]) => ({
          Name: n,
          Description: about,
          StarCount: String(stars),
          IsOfficial: n.includes("/") ? "" : "[OK]",
        })),
        kind: "Search",
      }),
    );
  }

  /* ================================================================ docker build */
  // the text of a build as BuildKit prints it when it is done: as wide as the terminal, long names cut
  const secs = (n) => `${n.toFixed(1)}s`;
  function fancy(r, o, columns) {
    const width = Math.max(columns, 30);
    const row = (text, time) => text.slice(0, width - time.length - 1).padEnd(width - time.length) + time + "\n";
    const total = r.steps.reduce((n, s) => n + s.seconds, 0);
    const n = r.steps.length;
    const head = `[+] Building ${secs(total)} (${r.error ? n - 1 + (r.steps.some((s) => s.failed) ? 0 : 1) : n}/${o.of || n})${r.error ? "" : " FINISHED"}`;
    let out = `${head.padEnd(width - 15)} docker:default\n`;
    for (const s of r.steps) {
      const mark = s.failed ? "ERROR " : s.cached ? "CACHED " : "";
      out += row(` => ${mark}${s.title}`, secs(s.cached ? 0 : s.seconds));
      if (!s.cached) for (const [t, sec] of s.sub) out += row(` => => ${t}`, secs(sec));
    }
    return out;
  }
  function plain(r) {
    let out = '#0 building with "default" instance using docker driver\n';
    r.steps.forEach((s, i) => {
      const n = `#${i + 1}`;
      out += `\n${n} ${s.title}\n`;
      if (s.cached) out += `${n} CACHED\n`;
      else {
        for (const [t, sec] of s.sub)
          out += `${n} ${t}${/^(transferring|writing|naming|resolve)/.test(t) ? " done" : ` ${secs(sec)} done`}\n`;
        for (const l of s.log)
          for (const line of l.text.replace(/\n$/, "").split("\n")) out += `${n} ${l.t.toFixed(3)} ${line}\n`;
        out += s.failed ? `${n} ERROR: ${r.error}\n` : `${n} DONE ${secs(s.seconds)}\n`;
      }
    });
    return out;
  }
  /** Why a build has failed: the end of the step's output, the place in the Dockerfile, the error. */
  function broken(r) {
    let out = "";
    const step = r.steps.find((s) => s.failed);
    if (step && (step.log.length || step.ins)) {
      out += `------\n > ${step.title}:\n`;
      for (const l of step.log.slice(-12))
        for (const line of l.text.replace(/\n$/, "").split("\n")) out += `${l.t.toFixed(3)} ${line}\n`;
      out += "------\n";
    }
    if (r.place) {
      const w = Math.max(4, String(r.place.rows[r.place.rows.length - 1].n).length + 1);
      const rows = r.place.rows.map((l) => `${String(l.n).padStart(w)} | ${l.bad ? ">>>" : "   "} ${l.text}\n`);
      out += `${r.place.file}:${r.place.line}\n--------------------\n${rows.join("")}--------------------\n`;
    }
    return `${out}ERROR: failed to solve: ${r.error}`;
  }
  const notices = (list) =>
    list.length
      ? `\n ${list.length} warning${list.length > 1 ? "s" : ""} found (use docker --debug to expand):\n${list.map((l) => ` - ${l}\n`).join("")}`
      : "";
  function build(x) {
    const { f, ctx, D, w } = x;
    const where = x.pos[0];
    if (/^(https?|git):|\.git(#|$)/.test(where))
      oops(
        `ERROR: failed to solve: failed to read dockerfile: failed to load cache key: failed to fetch remote ${where}: fatal: unable to access '${where}': Could not resolve host: ${(/\/\/([^/:]+)/.exec(where) || [0, "github.com"])[1]}`,
      );
    const o = {
      vfs: ctx.vfs,
      dir: null,
      name: "Dockerfile",
      tags: x.list("tag"),
      args: {},
      target: f.target,
      noCache: !!f["no-cache"],
      labels: x.list("label").length ? labelsOf(x.list("label")) : null,
      user: ctx.user,
    };
    if (where === "-") Object.assign(o, { text: ctx.stdin, dir: "/nonexistent" });
    else {
      o.dir = ctx.resolve(where);
      if (!ctx.vfs.exists(o.dir)) oops(`ERROR: unable to prepare context: path ${JSON.stringify(where)} not found`);
      if (!ctx.vfs.isDir(o.dir)) oops(`ERROR: unable to prepare context: context must be a directory: ${o.dir}`);
      o.file = f.file && f.file !== "-" ? ctx.resolve(f.file) : VFS.norm("Dockerfile", o.dir);
      if (f.file === "-") o.text = ctx.stdin;
      if (f.file) o.name = VFS.base(f.file);
    }
    for (const t of o.tags)
      if (!/^[a-z0-9][a-z0-9._-]*(:\d+)?(\/[a-z0-9][a-z0-9._-]*)*(:[\w][\w.-]*)?$/.test(t))
        oops(
          `ERROR: invalid tag "${t}": ${/[A-Z]/.test(t.replace(/:[^:/]*$/, "")) ? "repository name must be lowercase" : "invalid reference format"}`,
        );
    for (const a of x.list("build-arg")) {
      const i = a.indexOf("=");
      if (i >= 0) o.args[a.slice(0, i)] = a.slice(i + 1);
      else if (a in ctx.env) o.args[a] = ctx.env[a];
    }
    const r = IG.dockerfile.build(D, o);
    x.pass(Math.min(60000, r.steps.reduce((n, s) => n + s.seconds, 0) * 1000));
    const quiet = !!f.quiet;
    const asPlain = f.progress === "plain" || (f.progress !== "tty" && !(ctx.io.fd[2] && ctx.io.fd[2].term));
    if (!quiet) x.err(asPlain ? plain(r) : fancy(r, o, x.ctx.shell.columns));
    if (r.error) oops(broken(r));
    w.emit(`docker build → ${o.tags[0] || "<none>"}`);
    if (!quiet) x.err(notices(r.warnings));
    const id = `sha256:${D.imageHash(r.image)}`;
    if (f.iidfile) writeLocal(x, f.iidfile, id);
    if (quiet) x.say(id + "\n");
    if (f.push) for (const t of o.tags) push(Object.assign({}, x, { pos: [t], f: {} }));
    return 0;
  }

  /* ================================================================ networks and volumes */
  const netOf = (x, n) => x.D.findNetwork(n) || daemon(`network ${n} not found`);
  const network = {
    ls(x) {
      const { f, D } = x;
      const by = filtersOf(x, ["driver", "id", "label", "name", "scope", "type", "dangling"]);
      const builtin = (n) => /^(bridge|host|none)$/.test(n.name);
      const tests = {
        driver: (n, v) => n.driver === v,
        id: (n, v) => n.id.startsWith(v),
        label: (n, v) => hasLabel(n.labels, v),
        name: (n, v) => n.name.includes(v),
        scope: (n, v) => v === "local",
        type: (n, v) => builtin(n) === (v === "builtin"),
        dangling: (n, v) => !builtin(n) && !D.membersOf(n.name).length === /^(true|1)$/.test(v),
      };
      let rows = Object.values(D.nets).sort((a, b) => (a.name < b.name ? -1 : 1));
      for (const [k, values] of Object.entries(by)) rows = rows.filter((n) => values.some((v) => tests[k](n, v)));
      const id = (n) => (f["no-trunc"] ? n.id : short(n.id));
      if (f.quiet && !f.format) return x.say(rows.map((n) => id(n) + "\n").join(""));
      return x.say(
        list({
          format: f.format,
          heads: {
            ID: "NETWORK ID",
            Name: "NAME",
            Driver: "DRIVER",
            Scope: "SCOPE",
            IPv6: "IPV6",
            Internal: "INTERNAL",
            Labels: "LABELS",
            CreatedAt: "CREATED AT",
          },
          usual: ["ID", "Name", "Driver", "Scope"],
          kind: "Network",
          rows: rows.map((n) => ({
            ID: id(n),
            Name: n.name,
            Driver: n.driver,
            Scope: "local",
            IPv6: "false",
            Internal: String(n.internal),
            Labels: labelText(n.labels),
            Label: (name) => n.labels[name] || "",
            CreatedAt: local(x, n.created),
          })),
        }),
      );
    },
    create(x) {
      const { D, f, w } = x;
      const [n] = x.pos;
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(n))
        daemon(`invalid network name "${n}": only [a-zA-Z0-9][a-zA-Z0-9_.-] are allowed`);
      const driver = f.driver || "bridge";
      if (D.nets[n]) daemon(`network with name ${n} already exists`);
      if (driver === "overlay")
        daemon(
          'This node is not a swarm manager. Use "docker swarm init" or "docker swarm join" to connect this node to swarm and try again.',
        );
      if (/^(host|null)$/.test(driver)) daemon(`only one instance of "${driver}" network is allowed`);
      if (!/^(bridge|macvlan|ipvlan)$/.test(driver))
        daemon(`could not find plugin ${driver} in v1 plugin registry: plugin not found`);
      const subnet = x.list("subnet")[0];
      if (subnet && !/^(\d{1,3}\.){3}\d{1,3}\/\d+$/.test(subnet))
        daemon(`invalid network config:\ninvalid subnet ${subnet}: invalid CIDR block notation`);
      const head = (s) => s.split(".").slice(0, 2).join(".");
      if (
        subnet &&
        Object.keys(D.nets).some(
          (k) =>
            (D.subnetOf(k) || { subnet: "" }).subnet.startsWith(head(subnet) + ".") &&
            (/\/(8|1[0-6])$/.test(subnet) || D.subnetOf(k).bits <= 16 || D.subnetOf(k).subnet === subnet),
        )
      )
        daemon("invalid pool request: Pool overlaps with other one on this address space");
      const net = D.addNetwork(n, { driver, subnet, internal: f.internal, labels: labelsOf(x.list("label")) });
      D.event("network", "create", n);
      w.emit(`docker network create ${n}`);
      return x.say(net.id + "\n");
    },
    rm(x) {
      return each(x, x.pos, (a) => {
        const { D } = x;
        const net = D.findNetwork(a);
        if (!net && x.f.force) return null;
        const n = net ? net.name : daemon(`network ${a} not found`);
        if (/^(bridge|host|none)$/.test(n)) daemon(`${n} is a pre-defined network and cannot be removed`);
        if (D.membersOf(n).some((c) => /^(running|paused|restarting)$/.test(c.status)))
          daemon(`error while removing network: network ${n} id ${net.id} has active endpoints`);
        D.removeNetwork(n);
        return a;
      });
    },
    connect(x) {
      const { D, w, f } = x;
      const n = netOf(x, x.pos[0]).name;
      const c = containerOf(x, x.pos[1]);
      const on = D.netsOf(c);
      if (on.includes(n)) daemon(`endpoint with name ${c.name} already exists in network ${n}`);
      if ([n, ...on].some((k) => k === "host")) daemon("container cannot be connected to host network");
      if (n === "none" || (on.includes("none") && on.length === 1))
        daemon("container cannot be connected to multiple networks with one of the networks in private (none) mode");
      D.connect(n, c, { aliases: x.list("alias"), ip: f.ip });
      w.emit(`docker network connect ${n} ${c.name}`);
      return 0;
    },
    disconnect(x) {
      const { D, w } = x;
      const n = netOf(x, x.pos[0]).name;
      const c = containerOf(x, x.pos[1]);
      if (!D.netsOf(c).includes(n)) daemon(`container ${c.id} is not connected to network ${n}`);
      if (n === "host") daemon("container cannot be disconnected from host network or connected to host network");
      D.disconnect(n, c);
      w.emit(`docker network disconnect ${n} ${c.name}`);
      return 0;
    },
    prune: (x) =>
      confirm(x, "WARNING! This will remove all custom networks not used by at least one container.", () => {
        const gone = idleNetworks(x.D);
        for (const n of gone) x.D.removeNetwork(n);
        return gone.length ? x.say(`Deleted Networks:\n${gone.join("\n")}\n\n`) : 0;
      }),
  };
  const idleNetworks = (D) => D.networks.filter((n) => !/^(bridge|host|none)$/.test(n) && !D.membersOf(n).length);
  const idleVolumes = (D, all) =>
    Object.values(D.volumes).filter((v) => (all || v.anonymous) && !D.volumeUsers(v.name).length);
  const volumeSize = (D, name) => {
    const v = D.host.vfs;
    const top = D.volumePath(name) + "/";
    let n = 0;
    for (const [p, node] of v.nodes) if (p.startsWith(top) && node.type === "f") n += v.fileSize(node);
    const c = D.volumeUsers(name)[0];
    // a database keeps far more than the few files that the lab shows of it
    return n + (c && c.meta.kind === "db" ? 48.4e6 : 0);
  };
  const volume = {
    create(x) {
      const { D } = x;
      const n = x.pos[0] || U.hex(`volume${D.seq++}${x.w.now()}`, 64);
      if (!NAME.test(n)) daemon(volumeName(n));
      if (x.f.driver && x.f.driver !== "local")
        daemon(`create ${n}: error looking up volume plugin ${x.f.driver}: plugin "${x.f.driver}" not found`);
      if (!D.volumes[n]) {
        D.addVolume(n, { labels: labelsOf(x.list("label")), anonymous: !x.pos[0] });
        D.event("volume", "create", n);
      }
      return x.say(n + "\n");
    },
    ls(x) {
      const { f, D } = x;
      const by = filtersOf(x, ["dangling", "driver", "label", "name"]);
      let rows = Object.values(D.volumes).sort((a, b) => (a.name < b.name ? -1 : 1));
      if (by.name) rows = rows.filter((v) => by.name.some((n) => v.name.includes(n)));
      if (by.label) rows = rows.filter((v) => by.label.every((l) => hasLabel(v.labels, l)));
      if (by.driver) rows = rows.filter(() => by.driver.includes("local"));
      if (by.dangling) rows = rows.filter((v) => !D.volumeUsers(v.name).length === /^(true|1)$/.test(by.dangling[0]));
      if (f.quiet && !f.format) return x.say(rows.map((v) => v.name + "\n").join(""));
      return x.say(
        list({
          format: f.format,
          heads: {
            Driver: "DRIVER",
            Name: "VOLUME NAME",
            Mountpoint: "MOUNTPOINT",
            Labels: "LABELS",
            Scope: "SCOPE",
            Links: "LINKS",
            Size: "SIZE",
            Availability: "AVAILABILITY",
            Group: "GROUP",
            Status: "STATUS",
          },
          usual: ["Driver", "Name"],
          kind: "Volume",
          rows: rows.map((v) => ({
            Driver: "local",
            Name: v.name,
            Mountpoint: D.volumePath(v.name),
            Labels: v.anonymous ? "com.docker.volume.anonymous=" : labelText(v.labels),
            Label: (name) => (v.labels || {})[name] || "",
            Scope: "local",
            Links: "N/A",
            Size: "N/A",
            Availability: "N/A",
            Group: "N/A",
            Status: "N/A",
          })),
        }),
      );
    },
    rm(x) {
      return each(x, x.pos, (n) => {
        const { D } = x;
        if (!D.volumes[n]) return x.f.force ? n : daemon(`get ${n}: no such volume`);
        const users = D.volumeUsers(n);
        if (users.length) daemon(`remove ${n}: volume is in use - [${users.map((c) => c.id).join(", ")}]`);
        D.removeVolume(n);
        D.event("volume", "destroy", n);
        return n;
      });
    },
    prune(x) {
      const { D, f } = x;
      return confirm(
        x,
        `WARNING! This will remove ${f.all ? "all" : "anonymous"} local volumes not used by at least one container.`,
        () => {
          const gone = idleVolumes(D, f.all);
          const freed = gone.reduce((n, v) => n + volumeSize(D, v.name), 0);
          for (const v of gone) D.removeVolume(v.name);
          if (gone.length) x.say(`Deleted Volumes:\n${gone.map((v) => v.name).join("\n")}\n\n`);
          return x.say(`Total reclaimed space: ${size(freed)}\n`);
        },
      );
    },
  };

  /* ================================================================ cleaning up, the whole system */
  const stopped = (D) => D.containers.filter((c) => /^(exited|created)$/.test(c.status));
  function pruneContainers(x) {
    const gone = stopped(x.D);
    const freed = gone.reduce((n, c) => n + written(c), 0);
    if (gone.length) x.say(`Deleted Containers:\n${gone.map((c) => c.id).join("\n")}\n\n`);
    for (const c of gone) x.D.remove(c, false);
    return freed;
  }
  function pruneImages(x, all) {
    const { D } = x;
    const idle = (i) => !D.usersOf(i).length;
    const gone = (all ? D.images : D.dangling()).filter(idle);
    if (!gone.length) return 0;
    const ids = [...new Set(gone.map((i) => i.id))];
    const freed = ids.reduce((n, id) => {
      const img = gone.find((i) => i.id === id);
      const base = D.images.some((i) => i.ref === img.meta.base && !gone.includes(i));
      return (
        n +
        Math.max(0, bytes(img.meta.size) - (base ? bytes((D.findImage(img.meta.base) || { meta: {} }).meta.size) : 0))
      );
    }, 0);
    const lines = gone.flatMap((i) => D.removeImage(i));
    x.say(`Deleted Images:\n${lines.map((l) => l.replace(/^./, (ch) => ch.toLowerCase())).join("\n")}\n\n`);
    return freed;
  }
  const cacheSize = (D) => D.cache.size * 3.1e6;
  const freed = (x, n) => x.say(`Total reclaimed space: ${size(n)}\n`);
  function pruneSystem(x) {
    const { D, f } = x;
    const what = [
      "all stopped containers",
      "all networks not used by at least one container",
      f.volumes ? "all anonymous volumes not used by at least one container" : null,
      f.all ? "all images without at least one container associated to them" : "all dangling images",
      f.all ? "all build cache" : "unused build cache",
    ].filter(Boolean);
    return confirm(x, `WARNING! This will remove:\n${what.map((l) => `  - ${l}`).join("\n")}`, () => {
      let sum = pruneContainers(x);
      const nets = idleNetworks(D);
      for (const n of nets) D.removeNetwork(n);
      if (nets.length) x.say(`Deleted Networks:\n${nets.join("\n")}\n\n`);
      if (f.volumes) {
        const gone = idleVolumes(D, false);
        sum += gone.reduce((n, v) => n + volumeSize(D, v.name), 0);
        for (const v of gone) D.removeVolume(v.name);
        if (gone.length) x.say(`Deleted Volumes:\n${gone.map((v) => v.name).join("\n")}\n\n`);
      }
      sum += pruneImages(x, f.all) + pruneCache(x);
      return freed(x, sum);
    });
  }
  function pruneCache(x) {
    const { D } = x;
    const n = cacheSize(D);
    const ids = [...D.cache].map((k) => U.hex("cache" + k, 25));
    D.cache = new Set();
    if (ids.length) x.say(`Deleted build cache objects:\n${ids.join("\n")}\n\n`);
    return n;
  }
  function df(x) {
    const { D, f } = x;
    const ids = [...new Set(D.images.map((i) => i.id))];
    const img = ids.map((id) => D.images.find((i) => i.id === id));
    const sum = (l, fn) => l.reduce((n, e) => n + fn(e), 0);
    const used = img.filter((i) => D.usersOf(i).length);
    const run = D.containers.filter((c) => /^(running|paused|restarting)$/.test(c.status));
    const vols = Object.values(D.volumes);
    const busy = vols.filter((v) => D.volumeUsers(v.name).length);
    const share = (part, all) => (all ? `${size(part)} (${Math.floor((part / all) * 100)}%)` : "0B");
    const totals = {
      images: sum(img, (i) => bytes(i.meta.size)),
      free: sum(
        img.filter((i) => !used.includes(i)),
        (i) => bytes(i.meta.size),
      ),
      rw: sum(D.containers, written),
      rwFree: sum(
        D.containers.filter((c) => !run.includes(c)),
        written,
      ),
      vol: sum(vols, (v) => volumeSize(D, v.name)),
      volFree: sum(
        vols.filter((v) => !busy.includes(v)),
        (v) => volumeSize(D, v.name),
      ),
    };
    const row = (Type, TotalCount, Active, Size, Reclaimable) => ({
      Type,
      TotalCount: String(TotalCount),
      Active: String(Active),
      Size,
      Reclaimable,
    });
    const cache = size(cacheSize(D));
    if (f.verbose) return verboseDf(x, img, vols);
    return x.say(
      list({
        format: f.format,
        heads: { Type: "TYPE", TotalCount: "TOTAL", Active: "ACTIVE", Size: "SIZE", Reclaimable: "RECLAIMABLE" },
        usual: ["Type", "TotalCount", "Active", "Size", "Reclaimable"],
        kind: "DiskUsage",
        rows: [
          row("Images", img.length, used.length, size(totals.images), share(totals.free, totals.images)),
          row("Containers", D.containers.length, run.length, size(totals.rw), share(totals.rwFree, totals.rw)),
          row("Local Volumes", vols.length, busy.length, size(totals.vol), share(totals.volFree, totals.vol)),
          row("Build Cache", D.cache.size, 0, cache, cache),
        ],
      }),
    );
  }
  function verboseDf(x, img, vols) {
    const { D } = x;
    const users = (i) => String(D.usersOf(i).length);
    return x.say(
      "Images space usage:\n\n" +
        tabbed([
          ["REPOSITORY", "TAG", "IMAGE ID", "CREATED", "SIZE", "SHARED SIZE", "UNIQUE SIZE", "CONTAINERS"],
          ...img.map((i) => [
            i.ref.slice(0, i.ref.lastIndexOf(":")),
            i.ref.slice(i.ref.lastIndexOf(":") + 1),
            i.id.slice(0, 12),
            ago(x, i.created),
            i.meta.size,
            "0B",
            i.meta.size,
            users(i),
          ]),
        ]) +
        "\nContainers space usage:\n\n" +
        tabbed([
          ["CONTAINER ID", "IMAGE", "COMMAND", "LOCAL VOLUMES", "SIZE", "CREATED", "STATUS", "NAMES"],
          ...D.containers.map((c) => {
            const r = containerRow(x, c);
            return [r.ID, r.Image, r.Command, r.LocalVolumes, size(written(c)), r.RunningFor, r.Status, r.Names];
          }),
        ]) +
        "\nLocal Volumes space usage:\n\n" +
        tabbed([
          ["VOLUME NAME", "LINKS", "SIZE"],
          ...vols.map((v) => [v.name, String(D.volumeUsers(v.name).length), size(volumeSize(D, v.name))]),
        ]) +
        `\nBuild cache usage: ${size(cacheSize(D))}\n\n` +
        tabbed([
          ["CACHE ID", "CACHE TYPE", "SIZE", "CREATED", "LAST USED", "USAGE", "SHARED"],
          ...[...D.cache].map((k) => [U.hex("cache" + k, 12), "regular", "3.1MB", "", "", "1", "false"]),
        ]),
    );
  }
  function events(x) {
    const { f, D, w, sh } = x;
    const by = filtersOf(x, [
      "config",
      "container",
      "daemon",
      "event",
      "image",
      "label",
      "network",
      "node",
      "plugin",
      "scope",
      "secret",
      "service",
      "type",
      "volume",
    ]);
    const from = f.since ? moment(x, f.since, "since") : w.now();
    const to = f.until ? moment(x, f.until, "until") : Infinity;
    D.settle();
    const rows = D.events.filter(
      (e) =>
        e.at >= from &&
        e.at <= to &&
        (!by.type || by.type.includes(e.type)) &&
        (!by.event || by.event.some((v) => e.action.startsWith(v))) &&
        (!by.container || (e.type === "container" && by.container.includes(e.name))) &&
        (!by.image || by.image.some((v) => D.norm(v) === (e.image || e.name))),
    );
    for (const e of rows) {
      const c = e.type === "container" && D.containers.find((k) => k.name === e.name);
      const id =
        e.type === "container"
          ? c
            ? c.id
            : U.hex("ctr:" + e.name, 64)
          : e.type === "network"
            ? (D.nets[e.name] || { id: U.hex("netfull" + e.name, 64) }).id
            : e.name;
      const about = Object.assign(
        e.exitCode === undefined ? {} : { exitCode: e.exitCode },
        e.container ? { container: e.container } : {},
        e.image ? { image: e.image } : {},
        { name: e.name },
      );
      const line = f.format
        ? fill(
            unescape(f.format === "json" ? "{{json .}}" : f.format),
            {
              status: e.action,
              id,
              from: e.image,
              Type: e.type,
              Action: e.action,
              ID: id,
              Actor: { ID: id, Attributes: about },
              scope: "local",
              time: Math.floor(e.at / 1000),
              timeNano: e.at * 1e6,
            },
            {},
          )
        : `${nano(e.at)} ${e.type} ${e.action} ${id} (${Object.entries(about)
            .map(([k, v]) => `${k}=${v}`)
            .join(", ")})`;
      x.say(line + "\n");
    }
    if (to !== Infinity) return 0;
    if (!sh.job && sh.deadline === Infinity)
      x.err(
        IG.t(
          "ℹ 本物は Ctrl+C を押すまで新しいイベントを待ちます。過去の分を見るときは --since 10m のように付けます。\n",
        ),
      );
    sh.pass(Infinity);
    return 0;
  }
  function version(x) {
    const up = x.D.enabled;
    if (x.f.format) {
      const data = {
        Client: {
          Version: "27.3.1",
          ApiVersion: "1.47",
          DefaultAPIVersion: "1.47",
          GitCommit: "ce12230",
          GoVersion: "go1.22.7",
          Os: "linux",
          Arch: "amd64",
          BuildTime: "Fri Sep 20 11:40:59 2024",
          Context: "default",
        },
        Server: {
          Version: "27.3.1",
          ApiVersion: "1.47",
          MinAPIVersion: "1.24",
          GitCommit: "41ca978",
          GoVersion: "go1.22.7",
          Os: "linux",
          Arch: "amd64",
          KernelVersion: x.D.host.kernel,
        },
      };
      return x.say(
        fill(x.f.format === "json" ? "{{json .}}" : unescape(x.f.format), data, {
          strict: (k) => `can't evaluate field ${k} in type system.versionInfo`,
        }) + "\n",
      );
    }
    x.say(
      `Client: Docker Engine - Community\n Version:           27.3.1\n API version:       1.47\n Go version:        go1.22.7\n Git commit:        ce12230\n Built:             Fri Sep 20 11:40:59 2024\n OS/Arch:           linux/amd64\n Context:           default\n`,
    );
    if (!up) return needDaemon(x);
    return x.say(
      `\nServer: Docker Engine - Community\n Engine:\n  Version:          27.3.1\n  API version:      1.47 (minimum version 1.24)\n  Go version:       go1.22.7\n  Git commit:       41ca978\n  Built:            Fri Sep 20 11:40:59 2024\n  OS/Arch:          linux/amd64\n  Experimental:     false\n containerd:\n  Version:          1.7.22\n  GitCommit:        7f7fdf5fed64eb6a7caf99b3e12efcf9d60e311c\n runc:\n  Version:          1.1.14\n  GitCommit:        v1.1.14-0-g2c9f560\n docker-init:\n  Version:          0.19.0\n  GitCommit:        de40ad0\n`,
    );
  }
  function info(x) {
    const { D, f } = x;
    const h = D.host;
    const n = (s) => D.containers.filter((c) => c.status === s).length;
    const run = n("running") + n("restarting");
    const data = {
      ID: "f0c2a9d4-6e1b-4a87-9a0e-3d5b7c8e1f20",
      Containers: D.containers.length,
      ContainersRunning: run,
      ContainersPaused: n("paused"),
      ContainersStopped: D.containers.length - run - n("paused"),
      Images: new Set(D.images.map((i) => i.id)).size,
      Driver: "overlay2",
      LoggingDriver: "json-file",
      CgroupDriver: "systemd",
      CgroupVersion: "2",
      KernelVersion: h.kernel,
      OperatingSystem: "Ubuntu 22.04.4 LTS",
      OSType: "linux",
      Architecture: "x86_64",
      NCPU: h.cpus,
      MemTotal: h.memMiB * 1048576,
      Name: h.name,
      ServerVersion: "27.3.1",
      DockerRootDir: "/var/lib/docker",
      IndexServerAddress: "https://index.docker.io/v1/",
    };
    if (f.format)
      return x.say(
        fill(f.format === "json" ? "{{json .}}" : unescape(f.format), data, {
          strict: (k) => `can't evaluate field ${k} in type system.dockerInfo`,
        }) + "\n",
      );
    const who = Object.entries(D.logins).map(([host, l]) => ` Username: ${l.username}\n Registry: ${host}\n`);
    return x.say(
      `Client: Docker Engine - Community\n Version:    27.3.1\n Context:    default\n Debug Mode: false\n Plugins:\n  buildx: Docker Buildx (Docker Inc.)\n    Version:  v0.17.1\n    Path:     /usr/libexec/docker/cli-plugins/docker-buildx\n  compose: Docker Compose (Docker Inc.)\n    Version:  v2.29.7\n    Path:     /usr/libexec/docker/cli-plugins/docker-compose\n\nServer:\n Containers: ${data.Containers}\n  Running: ${run}\n  Paused: ${data.ContainersPaused}\n  Stopped: ${data.ContainersStopped}\n Images: ${data.Images}\n Server Version: 27.3.1\n Storage Driver: overlay2\n  Backing Filesystem: extfs\n  Supports d_type: true\n  Using metacopy: false\n  Native Overlay Diff: true\n  userxattr: false\n Logging Driver: json-file\n Cgroup Driver: systemd\n Cgroup Version: 2\n Plugins:\n  Volume: local\n  Network: bridge host ipvlan macvlan null overlay\n  Log: awslogs fluentd gcplogs gelf journald json-file local splunk syslog\n Swarm: inactive\n Runtimes: io.containerd.runc.v2 runc\n Default Runtime: runc\n Init Binary: docker-init\n containerd version: 7f7fdf5fed64eb6a7caf99b3e12efcf9d60e311c\n runc version: v1.1.14-0-g2c9f560\n init version: de40ad0\n Security Options:\n  apparmor\n  seccomp\n   Profile: builtin\n  cgroupns\n Kernel Version: ${h.kernel}\n Operating System: Ubuntu 22.04.4 LTS\n OSType: linux\n Architecture: x86_64\n CPUs: ${h.cpus}\n Total Memory: ${binary(data.MemTotal)}\n Name: ${h.name}\n ID: ${data.ID}\n Docker Root Dir: /var/lib/docker\n Debug Mode: false\n${who.join("")} Experimental: false\n Insecure Registries:\n  127.0.0.0/8\n Live Restore Enabled: false\n\n`,
    );
  }

  /* ================================================================ registries */
  const AUTH = "https://docs.docker.com/engine/reference/commandline/login/#credential-stores";
  /** ~/.docker/config.json holds who is logged in where. */
  function rememberLogins(x) {
    const { ctx, D, sh } = x;
    const file = `${sh.home()}/.docker/config.json`;
    const auths = Object.fromEntries(
      Object.entries(D.logins).map(([h, l]) => [h, { auth: U.b64(`${l.username}:${l.password}`) }]),
    );
    const who = { owner: ctx.user, group: ctx.host.primaryGroup(ctx.user) };
    ctx.vfs.mkdirp(VFS.parent(file), Object.assign({ mode: 0o700 }, who));
    ctx.vfs.write(file, JSON.stringify({ auths }, null, "\t") + "\n", Object.assign({ mode: 0o600 }, who));
    return file;
  }
  function login(x) {
    const { f, ctx, D, w, sh } = x;
    const host = x.pos[0] || "https://index.docker.io/v1/";
    const hub = /docker\.io/.test(host);
    if (f["password-stdin"] && f.password) oops("--password and --password-stdin are mutually exclusive");
    if (f["password-stdin"] && !f.username) oops("Must provide --username with --password-stdin");
    if (f.password) x.err("WARNING! Using --password via the CLI is insecure. Use --password-stdin.\n");
    const go = (user, password) => {
      const own = IG.registry.at(w, host, { kind: "host", host: D.host.name });
      if (w.harbor && host === w.harbor.host) {
        if (!w.harbor.auth(user, password)) daemon(`Get "https://${host}/v2/": unauthorized: authentication required`);
      } else if (!own) {
        const name = hub ? "registry-1.docker.io" : host.replace(/^https?:\/\//, "").split("/")[0];
        oops(
          `Error response from daemon: Get "https://${name}/v2/": dial tcp: lookup ${name.split(":")[0]}: no such host\n\nℹ ${IG.t("この訓練環境はインターネットに出られません。社内レジストリ（Harbor）を使ってください。")}`,
        );
      }
      D.logins[host] = { username: user, password };
      w.emit(`docker login ${host} as ${user}`);
      const file = rememberLogins(x);
      x.err(
        `\nWARNING! Your password will be stored unencrypted in ${file}.\nConfigure a credential helper to remove this warning. See\n${AUTH}\n\n`,
      );
      return x.say("Login Succeeded\n");
    };
    let password = f["password-stdin"] ? ctx.stdin.replace(/\r?\n$/, "") : f.password;
    let user = f.username;
    if (user && password) return go(user, password);
    if (!ctx.io.stdin.tty) oops("Error: Cannot perform an interactive login from a non TTY device");
    if (hub && !user)
      x.say(
        "Log in with your Docker ID or email address to push and pull images from Docker Hub. If you don't have a Docker ID, head over to https://hub.docker.com/ to create one.\nYou can log in with your password or a Personal Access Token (PAT). Using a limited-scope PAT grants better security and is required for organizations using SSO. Learn more at https://docs.docker.com/go/access-tokens/\n\n",
      );
    const repl = {
      name: "docker login",
      secret: true,
      stop: () => ({ done: true, code: 1 }),
      prompt: () => (user ? "Password: " : "Username: "),
      line(raw) {
        if (!user) {
          user = raw.trim();
          repl.hidden = true;
          return user ? { out: "" } : { err: "Error: Non-null Username Required\n", code: 1, done: true };
        }
        password = raw;
        if (!password) return { err: "Error: Password Required\n", code: 1, done: true };
        return Object.assign(
          collect(x, () => go(user, password)),
          { done: true },
        );
      },
    };
    repl.hidden = !!user;
    sh.repl = repl;
    return 0;
  }
  function logout(x) {
    const host = x.pos[0] || "https://index.docker.io/v1/";
    x.say(`Removing login credentials for ${host}\n`);
    if (x.D.logins[host]) {
      delete x.D.logins[host];
      rememberLogins(x);
    }
    return 0;
  }

  /* ================================================================ contexts, buildx, manifests, swarm */
  const CONTEXT = {
    Name: "default",
    Description: "Current DOCKER_HOST based configuration",
    DockerEndpoint: "unix:///var/run/docker.sock",
  };
  const context = {
    ls: (x) =>
      x.f.quiet
        ? x.say("default\n")
        : x.say(
            list({
              format: x.f.format,
              heads: {
                Name: "NAME",
                Description: "DESCRIPTION",
                DockerEndpoint: "DOCKER ENDPOINT",
                Error: "ERROR",
                Current: "CURRENT",
              },
              usual: ["Name", "Description", "DockerEndpoint", "Error"],
              kind: "Client",
              rows: [
                Object.assign({}, CONTEXT, { Name: x.f.format ? "default" : "default *", Error: "", Current: true }),
              ],
            }),
          ),
    show: (x) => x.say("default\n"),
    use(x) {
      const n = x.pos[0];
      if (n !== "default")
        oops(
          `context "${n}": context not found: open ${x.sh.home()}/.docker/contexts/meta/${U.hex(n, 64)}/meta.json: no such file or directory`,
        );
      x.say("default\n");
      x.err('Current context is now "default"\n');
      return 0;
    },
    inspect: (x) =>
      show(x, x.pos.length ? x.pos : ["default"], (n) =>
        n === "default"
          ? {
              Name: "default",
              Metadata: {},
              Endpoints: { docker: { Host: CONTEXT.DockerEndpoint, SkipTLSVerify: false } },
              TLSMaterial: {},
              Storage: { MetadataPath: "<IN MEMORY>", TLSPath: "<IN MEMORY>" },
            }
          : `context "${n}": context not found`,
      ),
  };
  function manifest(x) {
    const ref = x.pos[0];
    const got = x.w.lookupImage(ref);
    if (!got.meta) oops(`no such manifest: ${fullName(IG.images.parse(ref))}`);
    return x.say(
      JSON.stringify(
        {
          schemaVersion: 2,
          mediaType: "application/vnd.oci.image.index.v1+json",
          manifests: ["amd64", "arm64"].map((arch) => ({
            mediaType: "application/vnd.oci.image.manifest.v1+json",
            size: 2295,
            digest: "sha256:" + U.hex(`manifest${arch}${got.key}`, 64),
            platform: { architecture: arch, os: "linux" },
          })),
        },
        null,
        "\t",
      ) + "\n",
    );
  }
  const NO_SWARM =
    'This node is not a swarm manager. Use "docker swarm init" or "docker swarm join" to connect this node to swarm and try again.';

  /* ================================================================ the commands, with the lines of their --help */
  const FORMAT = `--format string  Format output using a custom template:
'table':            Print output in table format with column headers (default)
'table TEMPLATE':   Print output in table format using the given Go template
'json':             Print in JSON format
'TEMPLATE':         Print output using the given Go template.
Refer to https://docs.docker.com/go/formatting/ for more information about formatting output with templates`;
  const FORMAT_ONE = `-f, --format string  Format output using a custom template:
'json':             Print in JSON format
'TEMPLATE':         Print output using the given Go template.
Refer to https://docs.docker.com/go/formatting/ for more information about formatting output with templates`;
  const FILTER = "-f, --filter filter  Filter output based on conditions provided";
  const PRUNE = `--filter filter  Provide filter values (e.g. "until=<timestamp>")
-f, --force  Do not prompt for confirmation`;
  const KEYS = "--detach-keys string  Override the key sequence for detaching a container";
  const STOP = `-s, --signal string  Signal to send to the container
-t, --time int  Seconds to wait before killing the container`;
  const CREATE = `--add-host list  Add a custom host-to-IP mapping (host:ip)
--annotation map  Add an annotation to the container (passed through to the OCI runtime) (default map[])
-a, --attach list  Attach to STDIN, STDOUT or STDERR
--blkio-weight uint16  Block IO (relative weight), between 10 and 1000, or 0 to disable (default 0)
--blkio-weight-device list  Block IO weight (relative device weight) (default [])
--cap-add list  Add Linux capabilities
--cap-drop list  Drop Linux capabilities
--cgroup-parent string  Optional parent cgroup for the container
--cgroupns string  Cgroup namespace to use (host|private)
'host':    Run the container in the Docker host's cgroup namespace
'private': Run the container in its own private cgroup namespace
'':        Use the cgroup namespace as configured by the
           default-cgroupns-mode option on the daemon (default)
--cidfile string  Write the container ID to the file
--cpu-period int  Limit CPU CFS (Completely Fair Scheduler) period
--cpu-quota int  Limit CPU CFS (Completely Fair Scheduler) quota
--cpu-rt-period int  Limit CPU real-time period in microseconds
--cpu-rt-runtime int  Limit CPU real-time runtime in microseconds
-c, --cpu-shares int  CPU shares (relative weight)
--cpus decimal  Number of CPUs
--cpuset-cpus string  CPUs in which to allow execution (0-3, 0,1)
--cpuset-mems string  MEMs in which to allow execution (0-3, 0,1)
-d, --detach  Run container in background and print container ID
${KEYS}
--device list  Add a host device to the container
--device-cgroup-rule list  Add a rule to the cgroup allowed devices list
--device-read-bps list  Limit read rate (bytes per second) from a device (default [])
--device-read-iops list  Limit read rate (IO per second) from a device (default [])
--device-write-bps list  Limit write rate (bytes per second) to a device (default [])
--device-write-iops list  Limit write rate (IO per second) to a device (default [])
--disable-content-trust  Skip image verification (default true)
--dns list  Set custom DNS servers
--dns-option list  Set DNS options
--dns-search list  Set custom DNS search domains
--domainname string  Container NIS domain name
--entrypoint string  Overwrite the default ENTRYPOINT of the image
-e, --env list  Set environment variables
--env-file list  Read in a file of environment variables
--expose list  Expose a port or a range of ports
--gpus gpu-request  GPU devices to add to the container ('all' to pass all GPUs)
--group-add list  Add additional groups to join
--health-cmd string  Command to run to check health
--health-interval duration  Time between running the check (ms|s|m|h) (default 0s)
--health-retries int  Consecutive failures needed to report unhealthy
--health-start-interval duration  Time between running the check during the start period (ms|s|m|h) (default 0s)
--health-start-period duration  Start period for the container to initialize before starting health-retries countdown (ms|s|m|h) (default 0s)
--health-timeout duration  Maximum time to allow one check to run (ms|s|m|h) (default 0s)
--help  Print usage
-h, --hostname string  Container host name
--init  Run an init inside the container that forwards signals and reaps processes
-i, --interactive  Keep STDIN open even if not attached
--ip string  IPv4 address (e.g., 172.30.100.104)
--ip6 string  IPv6 address (e.g., 2001:db8::33)
--ipc string  IPC mode to use
--isolation string  Container isolation technology
--kernel-memory bytes  Kernel memory limit
-l, --label list  Set meta data on a container
--label-file list  Read in a line delimited file of labels
--link list  Add link to another container
--link-local-ip list  Container IPv4/IPv6 link-local addresses
--log-driver string  Logging driver for the container
--log-opt list  Log driver options
--mac-address string  Container MAC address (e.g., 92:d0:c6:0a:29:33)
-m, --memory bytes  Memory limit
--memory-reservation bytes  Memory soft limit
--memory-swap bytes  Swap limit equal to memory plus swap: '-1' to enable unlimited swap
--memory-swappiness int  Tune container memory swappiness (0 to 100) (default -1)
--mount mount  Attach a filesystem mount to the container
--name string  Assign a name to the container
--network network  Connect a container to a network
--network-alias list  Add network-scoped alias for the container
--no-healthcheck  Disable any container-specified HEALTHCHECK
--oom-kill-disable  Disable OOM Killer
--oom-score-adj int  Tune host's OOM preferences (-1000 to 1000)
--pid string  PID namespace to use
--pids-limit int  Tune container pids limit (set -1 for unlimited)
--platform string  Set platform if server is multi-platform capable
--privileged  Give extended privileges to this container
-p, --publish list  Publish a container's port(s) to the host
-P, --publish-all  Publish all exposed ports to random ports
--pull string  Pull image before running ("always", "missing", "never") (default "missing")
-q, --quiet  Suppress the pull output
--read-only  Mount the container's root filesystem as read only
--restart string  Restart policy to apply when a container exits (default "no")
--rm  Automatically remove the container and its associated anonymous volumes when it exits
--runtime string  Runtime to use for this container
--security-opt list  Security Options
--shm-size bytes  Size of /dev/shm
--sig-proxy  Proxy received signals to the process (default true)
--stop-signal string  Signal to stop the container
--stop-timeout int  Timeout (in seconds) to stop a container
--storage-opt list  Storage driver options for the container
--sysctl map  Sysctl options (default map[])
--tmpfs list  Mount a tmpfs directory
-t, --tty  Allocate a pseudo-TTY
--ulimit ulimit  Ulimit options (default [])
-u, --user string  Username or UID (format: <name|uid>[:<group|gid>])
--userns string  User namespace to use
--uts string  UTS namespace to use
-v, --volume list  Bind mount a volume
--volume-driver string  Optional volume driver for the container
--volumes-from list  Mount volumes from the specified container(s)
-w, --workdir string  Working directory inside the container`;

  /* Every command: its names in its group, its name right under docker, the usage, what it does, how many arguments,
   * its options and the function. */
  const GROUPS = {
    builder: "Manage builds",
    buildx: "Docker Buildx",
    container: "Manage containers",
    context: "Manage contexts",
    image: "Manage images",
    manifest: "Manage Docker image manifests and manifest lists",
    network: "Manage networks",
    system: "Manage Docker",
    volume: "Manage volumes",
  };
  const ALL = [];
  const add = (group, names, top, use, about, count, options, fn, more) =>
    ALL.push(
      Object.assign({ group, names: names.split(" "), top, use, about, count, options: optionsOf(options), fn }, more),
    );
  const ANY = Infinity;
  const ONE = "CONTAINER";
  const SOME = "CONTAINER [CONTAINER...]";
  add(
    "container",
    "attach",
    "attach",
    `[OPTIONS] ${ONE}`,
    "Attach local standard input, output, and error streams to a running container",
    [1, 1],
    `${KEYS}\n--no-stdin  Do not attach STDIN\n--sig-proxy  Proxy all received signals to the process (default true)`,
    attach,
  );
  add(
    "container",
    "commit",
    "commit",
    "[OPTIONS] CONTAINER [REPOSITORY[:TAG]]",
    "Create a new image from a container's changes",
    [1, 2],
    `-a, --author string  Author (e.g., "John Hannibal Smith <hannibal@a-team.com>")\n-c, --change list  Apply Dockerfile instruction to the created image\n-m, --message string  Commit message\n-p, --pause  Pause container during commit (default true)`,
    commit,
  );
  add(
    "container",
    "cp",
    "cp",
    "[OPTIONS] CONTAINER:SRC_PATH DEST_PATH|-\n\tdocker cp [OPTIONS] SRC_PATH|- CONTAINER:DEST_PATH",
    "Copy files/folders between a container and the local filesystem",
    [2, 2],
    "-a, --archive  Archive mode (copy all uid/gid information)\n-L, --follow-link  Always follow symbol link in SRC_PATH\n-q, --quiet  Suppress progress output during copy. Progress output is automatically suppressed if no terminal is attached",
    cp,
    {
      long: "\n\nUse '-' as the source to read a tar archive from stdin\nand extract it to a directory destination in a container.\nUse '-' as the destination to stream a tar archive of a\ncontainer source to stdout.",
    },
  );
  add(
    "container",
    "create",
    "create",
    "[OPTIONS] IMAGE [COMMAND] [ARG...]",
    "Create a new container",
    [1, ANY],
    CREATE.replace(/^-d, --detach .*\n/m, "")
      .replace(/^--sig-proxy.*\n/m, "")
      .replace(/^--detach-keys.*\n/m, ""),
    (x) => x.say(make(x).id + "\n"),
    { stops: true },
  );
  add(
    "container",
    "diff",
    "diff",
    ONE,
    "Inspect changes to files or directories on a container's filesystem",
    [1, 1],
    "",
    diff,
  );
  add(
    "container",
    "exec",
    "exec",
    "[OPTIONS] CONTAINER COMMAND [ARG...]",
    "Execute a command in a running container",
    [2, ANY],
    `-d, --detach  Detached mode: run command in the background\n${KEYS}\n-e, --env list  Set environment variables\n--env-file list  Read in a file of environment variables\n-i, --interactive  Keep STDIN open even if not attached\n--privileged  Give extended privileges to the command\n-t, --tty  Allocate a pseudo-TTY\n-u, --user string  Username or UID (format: "<name|uid>[:<group|gid>]")\n-w, --workdir string  Working directory inside the container`,
    exec,
    { stops: true },
  );
  add(
    "container",
    "export",
    "export",
    `[OPTIONS] ${ONE}`,
    "Export a container's filesystem as a tar archive",
    [1, 1],
    "-o, --output string  Write to a file, instead of STDOUT",
    exportFiles,
  );
  add(
    "container",
    "inspect",
    "",
    `[OPTIONS] ${SOME}`,
    "Display detailed information on one or more containers",
    [1, ANY],
    `${FORMAT_ONE}\n-s, --size  Display total file sizes`,
    inspectOne("container", (n) => `No such container: ${n}`),
  );
  add(
    "container",
    "kill",
    "kill",
    `[OPTIONS] ${SOME}`,
    "Kill one or more running containers",
    [1, ANY],
    "-s, --signal string  Signal to send to the container",
    kill,
  );
  add(
    "container",
    "logs",
    "logs",
    `[OPTIONS] ${ONE}`,
    "Fetch the logs of a container",
    [1, 1],
    `--details  Show extra details provided to logs\n-f, --follow  Follow log output\n--since string  Show logs since timestamp (e.g. "2013-01-02T13:23:37Z") or relative (e.g. "42m" for 42 minutes)\n-n, --tail string  Number of lines to show from the end of the logs (default "all")\n-t, --timestamps  Show timestamps\n--until string  Show logs before a timestamp (e.g. "2013-01-02T13:23:37Z") or relative (e.g. "42m" for 42 minutes)`,
    logs,
  );
  add(
    "container",
    "ls list ps",
    "ps",
    "[OPTIONS]",
    "List containers",
    [0, 0],
    `-a, --all  Show all containers (default shows just running)\n${FILTER}\n${FORMAT}\n-n, --last int  Show n last created containers (includes all states) (default -1)\n-l, --latest  Show the latest created container (includes all states)\n--no-trunc  Don't truncate output\n-q, --quiet  Only display container IDs\n-s, --size  Display total file sizes`,
    ps,
  );
  add("container", "pause", "pause", SOME, "Pause all processes within one or more containers", [1, ANY], "", pause);
  add(
    "container",
    "port",
    "port",
    `${ONE} [PRIVATE_PORT[/PROTO]]`,
    "List port mappings or a specific mapping for the container",
    [1, 2],
    "",
    port,
  );
  add("container", "prune", "", "[OPTIONS]", "Remove all stopped containers", [0, 0], PRUNE, (x) =>
    confirm(x, "WARNING! This will remove all stopped containers.", () => freed(x, pruneContainers(x))),
  );
  add("container", "rename", "rename", "CONTAINER NEW_NAME", "Rename a container", [2, 2], "", rename);
  add(
    "container",
    "restart",
    "restart",
    `[OPTIONS] ${SOME}`,
    "Restart one or more containers",
    [1, ANY],
    STOP,
    restart,
  );
  add(
    "container",
    "rm remove",
    "rm",
    `[OPTIONS] ${SOME}`,
    "Remove one or more containers",
    [1, ANY],
    "-f, --force  Force the removal of a running container (uses SIGKILL)\n-l, --link  Remove the specified link\n-v, --volumes  Remove anonymous volumes associated with the container",
    remove,
  );
  add(
    "container",
    "run",
    "run",
    "[OPTIONS] IMAGE [COMMAND] [ARG...]",
    "Create and run a new container from an image",
    [1, ANY],
    CREATE,
    run,
    { stops: true },
  );
  add(
    "container",
    "start",
    "start",
    `[OPTIONS] ${SOME}`,
    "Start one or more stopped containers",
    [1, ANY],
    `-a, --attach  Attach STDOUT/STDERR and forward signals\n${KEYS}\n-i, --interactive  Attach container's STDIN`,
    start,
  );
  add(
    "container",
    "stats",
    "stats",
    "[OPTIONS] [CONTAINER...]",
    "Display a live stream of container(s) resource usage statistics",
    [0, ANY],
    `-a, --all  Show all containers (default shows just running)\n${FORMAT}\n--no-stream  Disable streaming stats and only pull the first result\n--no-trunc  Do not truncate output`,
    stats,
  );
  add("container", "stop", "stop", `[OPTIONS] ${SOME}`, "Stop one or more running containers", [1, ANY], STOP, stop);
  add(
    "container",
    "top",
    "top",
    `${ONE} [ps OPTIONS]`,
    "Display the running processes of a container",
    [1, ANY],
    "",
    top,
    { stops: true },
  );
  add(
    "container",
    "unpause",
    "unpause",
    SOME,
    "Unpause all processes within one or more containers",
    [1, ANY],
    "",
    unpause,
  );
  add(
    "container",
    "update",
    "update",
    `[OPTIONS] ${SOME}`,
    "Update configuration of one or more containers",
    [1, ANY],
    "--blkio-weight uint16  Block IO (relative weight), between 10 and 1000, or 0 to disable (default 0)\n-c, --cpu-shares int  CPU shares (relative weight)\n--cpus decimal  Number of CPUs\n--cpuset-cpus string  CPUs in which to allow execution (0-3, 0,1)\n-m, --memory bytes  Memory limit\n--memory-reservation bytes  Memory soft limit\n--memory-swap bytes  Swap limit equal to memory plus swap: -1 to enable unlimited swap\n--pids-limit int  Tune container pids limit (set -1 for unlimited)\n--restart string  Restart policy to apply when a container exits",
    update,
  );
  add(
    "container",
    "wait",
    "wait",
    SOME,
    "Block until one or more containers stop, then print their exit codes",
    [1, ANY],
    "",
    wait,
  );

  const BUILD = `--add-host strings  Add a custom host-to-IP mapping (format: "host:ip")
--allow strings  Allow extra privileged entitlement (e.g., "network.host", "security.insecure")
--annotation stringArray  Add annotation to the image
--attest stringArray  Attestation parameters (format: "type=sbom,generator=image")
--build-arg stringArray  Set build-time variables
--build-context stringArray  Additional build contexts (e.g., name=path)
--builder string  Override the configured builder instance (default "default")
--cache-from stringArray  External cache sources (e.g., "user/app:cache", "type=local,src=path/to/dir")
--cache-to stringArray  Cache export destinations (e.g., "user/app:cache", "type=local,dest=path/to/dir")
--call string  Set method for evaluating build ("check", "outline", "targets") (default "build")
--cgroup-parent string  Set the parent cgroup for the "RUN" instructions during build
--check  Shorthand for "--call=check" (default )
-D, --debug  Enable debug logging
-f, --file string  Name of the Dockerfile (default: "PATH/Dockerfile")
--iidfile string  Write the image ID to a file
--label stringArray  Set metadata for an image
--load  Shorthand for "--output=type=docker"
--metadata-file string  Write build result metadata to a file
--network string  Set the networking mode for the "RUN" instructions during build (default "default")
--no-cache  Do not use cache when building the image
--no-cache-filter stringArray  Do not cache specified stages
-o, --output stringArray  Output destination (format: "type=local,dest=path")
--platform stringArray  Set target platform for build
--progress string  Set type of progress output ("auto", "plain", "tty", "rawjson"). Use plain to show container output (default "auto")
--provenance string  Shorthand for "--attest=type=provenance"
--pull  Always attempt to pull all referenced images
--push  Shorthand for "--output=type=registry"
-q, --quiet  Suppress the build output and print image ID on success
--rm  Remove intermediate containers after a successful build (default true)
--sbom string  Shorthand for "--attest=type=sbom"
--secret stringArray  Secret to expose to the build (format: "id=mysecret[,src=/local/secret]")
--shm-size bytes  Shared memory size for build containers
--ssh stringArray  SSH agent socket or keys to expose to the build (format: "default|<id>[=<socket>|<key>[,<key>]]")
-t, --tag stringArray  Name and optionally a tag (format: "name:tag")
--target string  Set the target build stage to build
--ulimit ulimit  Ulimit options (default [])`;
  const IMAGES = "IMAGE [IMAGE...]";
  const isBuild = { as: "docker buildx build", head: "ERROR: " };
  add("image", "build", "build", "[OPTIONS] PATH | URL | -", "Start a build", [1, 1], BUILD, build, isBuild);
  add("buildx", "build b", "", "[OPTIONS] PATH | URL | -", "Start a build", [1, 1], BUILD, build, isBuild);
  add(
    "builder",
    "build",
    "",
    "[OPTIONS] PATH | URL | -",
    "Build an image from a Dockerfile",
    [1, 1],
    BUILD,
    build,
    isBuild,
  );
  add(
    "image",
    "history",
    "history",
    "[OPTIONS] IMAGE",
    "Show the history of an image",
    [1, 1],
    `${FORMAT}\n-H, --human  Print sizes and dates in human readable format (default true)\n--no-trunc  Don't truncate output\n-q, --quiet  Only show image IDs`,
    history,
  );
  add(
    "image",
    "import",
    "import",
    "[OPTIONS] file|URL|- [REPOSITORY[:TAG]]",
    "Import the contents from a tarball to create a filesystem image",
    [1, 2],
    "-c, --change list  Apply Dockerfile instruction to the created image\n-m, --message string  Set commit message for imported image\n--platform string  Set platform if server is multi-platform capable",
    importFiles,
  );
  add(
    "image",
    "inspect",
    "",
    `[OPTIONS] ${IMAGES}`,
    "Display detailed information on one or more images",
    [1, ANY],
    FORMAT_ONE,
    inspectOne("image", (n) => `No such image: ${asked(n)}`),
  );
  add(
    "image",
    "load",
    "load",
    "[OPTIONS]",
    "Load an image from a tar archive or STDIN",
    [0, 0],
    "-i, --input string  Read from tar archive file, instead of STDIN\n-q, --quiet  Suppress the load output",
    load,
  );
  add(
    "image",
    "ls list",
    "images",
    "[OPTIONS] [REPOSITORY[:TAG]]",
    "List images",
    [0, 1],
    `-a, --all  Show all images (default hides intermediate images)\n--digests  Show digests\n${FILTER}\n${FORMAT}\n--no-trunc  Don't truncate output\n-q, --quiet  Only show image IDs\n--tree  List multi-platform images as a tree (EXPERIMENTAL)`,
    images,
  );
  add(
    "image",
    "prune",
    "",
    "[OPTIONS]",
    "Remove unused images",
    [0, 0],
    `-a, --all  Remove all unused images, not just dangling ones\n${PRUNE}`,
    (x) =>
      confirm(
        x,
        x.f.all
          ? "WARNING! This will remove all images without at least one container associated to them."
          : "WARNING! This will remove all dangling images.",
        () => freed(x, pruneImages(x, x.f.all)),
      ),
  );
  add(
    "image",
    "pull",
    "pull",
    "[OPTIONS] NAME[:TAG|@DIGEST]",
    "Download an image from a registry",
    [1, 1],
    "-a, --all-tags  Download all tagged images in the repository\n--disable-content-trust  Skip image verification (default true)\n--platform string  Set platform if server is multi-platform capable\n-q, --quiet  Suppress verbose output",
    pullImage,
  );
  add(
    "image",
    "push",
    "push",
    "[OPTIONS] NAME[:TAG]",
    "Upload an image to a registry",
    [1, 1],
    "-a, --all-tags  Push all tags of an image to the repository\n--disable-content-trust  Skip image signing (default true)\n--platform string  Push a platform-specific manifest as a single-platform image to the registry.\n-q, --quiet  Suppress verbose output",
    push,
  );
  add(
    "image",
    "rm remove",
    "rmi",
    `[OPTIONS] ${IMAGES}`,
    "Remove one or more images",
    [1, ANY],
    "-f, --force  Force removal of the image\n--no-prune  Do not delete untagged parents",
    removeImages,
  );
  add(
    "image",
    "save",
    "save",
    `[OPTIONS] ${IMAGES}`,
    "Save one or more images to a tar archive (streamed to STDOUT by default)",
    [1, ANY],
    "-o, --output string  Write to a file, instead of STDOUT",
    save,
  );
  add(
    "image",
    "tag",
    "tag",
    "SOURCE_IMAGE[:TAG] TARGET_IMAGE[:TAG]",
    "Create a tag TARGET_IMAGE that refers to SOURCE_IMAGE",
    [2, 2],
    "",
    tag,
  );

  add(
    "network",
    "connect",
    "",
    "[OPTIONS] NETWORK CONTAINER",
    "Connect a container to a network",
    [2, 2],
    '--alias strings  Add network-scoped alias for the container\n--driver-opt strings  driver options for the network\n--ip string  IPv4 address (e.g., "172.30.100.104")\n--ip6 string  IPv6 address (e.g., "2001:db8::33")\n--link list  Add link to another container\n--link-local-ip strings  Add a link-local address for the container',
    network.connect,
  );
  add(
    "network",
    "create",
    "",
    "[OPTIONS] NETWORK",
    "Create a network",
    [1, 1],
    `--attachable  Enable manual container attachment
--aux-address map  Auxiliary IPv4 or IPv6 addresses used by Network driver (default map[])
--config-from string  The network from which to copy the configuration
--config-only  Create a configuration only network
-d, --driver string  Driver to manage the Network (default "bridge")
--gateway strings  IPv4 or IPv6 Gateway for the master subnet
--ingress  Create swarm routing-mesh network
--internal  Restrict external access to the network
--ip-range strings  Allocate container ip from a sub-range
--ipam-driver string  IP Address Management Driver (default "default")
--ipam-opt map  Set IPAM driver specific options (default map[])
--ipv6  Enable or disable IPv6 networking
--label list  Set metadata on a network
-o, --opt map  Set driver specific options (default map[])
--scope string  Control the network's scope
--subnet strings  Subnet in CIDR format that represents a network segment`,
    network.create,
  );
  add(
    "network",
    "disconnect",
    "",
    "[OPTIONS] NETWORK CONTAINER",
    "Disconnect a container from a network",
    [2, 2],
    "-f, --force  Force the container to disconnect from a network",
    network.disconnect,
  );
  add(
    "network",
    "inspect",
    "",
    "[OPTIONS] NETWORK [NETWORK...]",
    "Display detailed information on one or more networks",
    [1, ANY],
    `${FORMAT_ONE}\n-v, --verbose  Verbose output for diagnostics`,
    inspectOne("network", (n) => `network ${n} not found`),
  );
  add(
    "network",
    "ls list",
    "",
    "[OPTIONS]",
    "List networks",
    [0, 0],
    `-f, --filter filter  Provide filter values (e.g. "driver=bridge")\n${FORMAT}\n--no-trunc  Do not truncate the output\n-q, --quiet  Only display network IDs`,
    network.ls,
  );
  add("network", "prune", "", "[OPTIONS]", "Remove all unused networks", [0, 0], PRUNE, network.prune);
  add(
    "network",
    "rm remove",
    "",
    "NETWORK [NETWORK...]",
    "Remove one or more networks",
    [1, ANY],
    "-f, --force  Do not error if the network does not exist",
    network.rm,
  );

  add(
    "volume",
    "create",
    "",
    "[OPTIONS] [VOLUME]",
    "Create a volume",
    [0, 1],
    '-d, --driver string  Specify volume driver name (default "local")\n--label list  Set metadata for a volume\n-o, --opt map  Set driver specific options (default map[])',
    volume.create,
  );
  add(
    "volume",
    "inspect",
    "",
    "[OPTIONS] VOLUME [VOLUME...]",
    "Display detailed information on one or more volumes",
    [1, ANY],
    FORMAT_ONE,
    inspectOne("volume", (n) => `get ${n}: no such volume`),
  );
  add(
    "volume",
    "ls list",
    "",
    "[OPTIONS]",
    "List volumes",
    [0, 0],
    `-f, --filter filter  Provide filter values (e.g. "dangling=true")\n${FORMAT}\n-q, --quiet  Only display volume names`,
    volume.ls,
  );
  add(
    "volume",
    "prune",
    "",
    "[OPTIONS]",
    "Remove unused local volumes",
    [0, 0],
    `-a, --all  Remove all unused volumes, not just anonymous ones\n--filter filter  Provide filter values (e.g. "label=<label>")\n-f, --force  Do not prompt for confirmation`,
    volume.prune,
  );
  add(
    "volume",
    "rm remove",
    "",
    "[OPTIONS] VOLUME [VOLUME...]",
    "Remove one or more volumes. You cannot remove a volume that is in use by a container",
    [1, ANY],
    "-f, --force  Force the removal of one or more volumes",
    volume.rm,
  );

  add(
    "system",
    "df",
    "",
    "[OPTIONS]",
    "Show docker disk usage",
    [0, 0],
    `${FORMAT}\n-v, --verbose  Show detailed information on space usage`,
    df,
  );
  add(
    "system",
    "events",
    "events",
    "[OPTIONS]",
    "Get real time events from the server",
    [0, 0],
    `${FILTER}\n--format string  Format output using a custom template\n--since string  Show all events created since timestamp\n--until string  Stream events until this timestamp`,
    events,
  );
  add("system", "info", "info", "[OPTIONS]", "Display system-wide information", [0, 0], FORMAT_ONE, info);
  add(
    "system",
    "prune",
    "",
    "[OPTIONS]",
    "Remove unused data",
    [0, 0],
    `-a, --all  Remove all unused images not just dangling ones\n${PRUNE}\n--volumes  Prune anonymous volumes`,
    pruneSystem,
  );

  add(
    "builder",
    "prune",
    "",
    "[OPTIONS]",
    "Remove build cache",
    [0, 0],
    `-a, --all  Remove all unused build cache, not just dangling ones\n${PRUNE}\n--keep-storage bytes  Amount of disk space to keep for cache`,
    (x) =>
      confirm(
        x,
        x.f.all ? "WARNING! This will remove all build cache." : "WARNING! This will remove all dangling build cache.",
        () => freed(x, pruneCache(x)),
      ),
  );
  add("buildx", "ls", "", "", "List builder instances", [0, 0], "", (x) =>
    x.say(
      "NAME/NODE     DRIVER/ENDPOINT   STATUS    BUILDKIT   PLATFORMS\ndefault*      docker                                 \n \\_ default    \\_ default      running   v0.16.0    linux/amd64, linux/386\n",
    ),
  );
  add(
    "buildx",
    "prune",
    "",
    "[OPTIONS]",
    "Remove build cache",
    [0, 0],
    `-a, --all  Include internal/frontend images\n${PRUNE}`,
    (x) => confirm(x, "WARNING! This will remove all dangling build cache.", () => freed(x, pruneCache(x))),
  );
  add(
    "buildx",
    "version",
    "",
    "",
    "Show buildx version information",
    [0, 0],
    "",
    (x) => x.say("github.com/docker/buildx v0.17.1 257815a\n"),
    { alone: true },
  );

  add(
    "context",
    "inspect",
    "",
    "[OPTIONS] [CONTEXT] [CONTEXT...]",
    "Display detailed information on one or more contexts",
    [0, ANY],
    FORMAT_ONE,
    context.inspect,
    { alone: true },
  );
  add(
    "context",
    "ls list",
    "",
    "[OPTIONS]",
    "List contexts",
    [0, 0],
    `${FORMAT}\n-q, --quiet  Only show context names`,
    context.ls,
    { alone: true },
  );
  add("context", "show", "", "", "Print the name of the current context", [0, 0], "", context.show, { alone: true });
  add("context", "use", "", "CONTEXT", "Set the current docker context", [1, 1], "", context.use, { alone: true });
  add(
    "manifest",
    "inspect",
    "",
    "[OPTIONS] [MANIFEST_LIST] MANIFEST",
    "Display an image manifest, or manifest list",
    [1, 2],
    "--insecure  Allow communication with an insecure registry\n-v, --verbose  Output additional info including layers and platform",
    manifest,
  );

  add(
    "",
    "",
    "inspect",
    "[OPTIONS] NAME|ID [NAME|ID...]",
    "Return low-level information on Docker objects",
    [1, ANY],
    `${FORMAT_ONE}\n-s, --size  Display total file sizes if the type is container\n--type string  Return JSON for specified type`,
    inspect,
  );
  add(
    "",
    "",
    "login",
    "[OPTIONS] [SERVER]",
    "Authenticate to a registry",
    [0, 1],
    "-p, --password string  Password\n--password-stdin  Take the password from stdin\n-u, --username string  Username",
    login,
    { long: ".\nDefaults to Docker Hub if no server is specified." },
  );
  add("", "", "logout", "[SERVER]", "Log out from a registry", [0, 1], "", logout, {
    long: ".\nIf no server is specified, the default is defined by the daemon.",
  });
  add(
    "",
    "",
    "search",
    "[OPTIONS] TERM",
    "Search Docker Hub for images",
    [1, 1],
    `${FILTER}\n--format string  Pretty-print search using a Go template\n--limit int  Max number of search results\n--no-trunc  Don't truncate output`,
    search,
  );
  add("", "", "version", "[OPTIONS]", "Show the Docker version information", [0, 0], FORMAT_ONE, version, {
    alone: true,
  });

  const COMMON = [
    ["run", "Create and run a new container from an image"],
    ["exec", "Execute a command in a running container"],
    ["ps", "List containers"],
    ["build", "Build an image from a Dockerfile"],
    ["pull", "Download an image from a registry"],
    ["push", "Upload an image to a registry"],
    ["images", "List images"],
    ["login", "Authenticate to a registry"],
    ["logout", "Log out from a registry"],
    ["search", "Search Docker Hub for images"],
    ["version", "Show the Docker version information"],
    ["info", "Display system-wide information"],
  ];
  const rowsOf = (list) => list.map(([n, about]) => `  ${n.padEnd(11)} ${about}\n`).join("");
  function mainHelp(home) {
    const groups = [
      ["builder", GROUPS.builder],
      ["buildx*", GROUPS.buildx],
      ["compose*", "Docker Compose"],
      ...["container", "context", "image", "manifest", "network"].map((n) => [n, GROUPS[n]]),
      ["plugin", "Manage plugins"],
      ["system", GROUPS.system],
      ["trust", "Manage trust on Docker images"],
      ["volume", GROUPS.volume],
    ];
    const rest = ALL.filter((c) => c.top && !COMMON.some(([n]) => n === c.top))
      .map((c) => [c.top, c.about])
      .sort((a, b) => (a[0] < b[0] ? -1 : 1));
    return `Usage:  docker [OPTIONS] COMMAND

A self-sufficient runtime for containers

Common Commands:
${rowsOf(COMMON)}
Management Commands:
${rowsOf(groups)}
Swarm Commands:
${rowsOf([["swarm", "Manage Swarm"]])}
Commands:
${rowsOf(rest)}
Global Options:
      --config string      Location of client config files (default
                           "${home}/.docker")
  -c, --context string     Name of the context to use to connect to the
                           daemon (overrides DOCKER_HOST env var and
                           default context set with "docker context use")
  -D, --debug              Enable debug mode
  -H, --host list          Daemon socket to connect to
  -l, --log-level string   Set the logging level ("debug", "info",
                           "warn", "error", "fatal") (default "info")
      --tls                Use TLS; implied by --tlsverify
      --tlscacert string   Trust certs signed only by this CA (default
                           "${home}/.docker/ca.pem")
      --tlscert string     Path to TLS certificate file (default
                           "${home}/.docker/cert.pem")
      --tlskey string      Path to TLS key file (default
                           "${home}/.docker/key.pem")
      --tlsverify          Use TLS and verify the remote
  -v, --version            Print version information and quit

Run 'docker COMMAND --help' for more information on a command.

For more help on how to use Docker, head to https://docs.docker.com/go/guides/
`;
  }
  const groupHelp = (group) =>
    `Usage:  docker ${group} COMMAND\n\n${GROUPS[group]}\n\nCommands:\n${rowsOf(
      ALL.filter((c) => c.group === group).map((c) => [c.names[0], c.about]),
    )}\nRun 'docker ${group} COMMAND --help' for more information on a command.\n`;
  const usageLine = (c) => `Usage:  ${c.path}${c.use ? " " + c.use : ""}`;
  function commandHelp(c) {
    const names = (c.names || [])
      .filter(Boolean)
      .map((n) => `docker ${c.group} ${n}`)
      .concat(c.top ? `docker ${c.top}` : []);
    return `${usageLine(c)}\n\n${c.about}${c.long || ""}\n${names.length > 1 ? `\nAliases:\n  ${names.join(", ")}\n` : ""}${c.options.length ? `\nOptions:\n${optionLines(c.options)}\n` : ""}`;
  }

  /* ================================================================ docker … */
  function needDaemon(x) {
    const { D, ctx } = x;
    if (!D.enabled)
      oops(
        `Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n${D.off ? "" : "\n"}ℹ ${D.off ? IG.t("Docker のサービスが止まっています。起動するには: sudo systemctl start docker") : IG.t("このミッションの踏み台では Docker を使いません。")}`,
      );
    if (ctx.user !== "root" && !ctx.host.inGroup(ctx.user, "docker"))
      oops(
        `permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock: Get "http://%2Fvar%2Frun%2Fdocker.sock/v1.47/${x.verb === "ps" ? "containers/json" : x.verb === "images" ? "images/json" : "info"}": dial unix /var/run/docker.sock: connect: permission denied`,
      );
    return 0;
  }
  /** What a command works with: the engine, the options f, the words pos, say (standard output) and err. */
  function callOf(ctx, path, verb) {
    const { world: w, shell: sh } = ctx;
    const to = (write) => (text) => {
      if (text) write(text);
      return 0;
    };
    const x = {
      ctx,
      w,
      D: w.docker,
      sh,
      path,
      verb,
      say: to(ctx.out),
      err: to(ctx.err),
      f: {},
      pos: [],
      list: (k) => x.f[k] || [],
      pass(ms) {
        if (ms > 0) sh.pass(ms);
        return 0;
      },
    };
    return x;
  }
  /** Runs one command of a table: c {path, use, about, count, options, fn}. Returns {code}. */
  function execute(x, c, args) {
    try {
      Object.assign(x, parse(c, args));
      if (x.f.help) return { code: x.say(commandHelp(c)) };
      const [min, max] = c.count;
      const n = x.pos.length;
      if (n < min || n > max) {
        const many = (k) => `${k} argument${k === 1 ? "" : "s"}`;
        const what =
          max === 0
            ? "accepts no arguments"
            : min === max
              ? `requires exactly ${many(min)}`
              : max === ANY
                ? `requires at least ${many(min)}`
                : min
                  ? `requires at least ${min} and at most ${many(max)}`
                  : `requires at most ${many(max)}`;
        oops(`${c.head || ""}"${c.path}" ${what}.\nSee '${c.path} --help'.\n\n${usageLine(c)}\n\n${c.about}`);
      }
      if (!c.alone) needDaemon(x);
      return { code: c.fn(x) || 0 };
    } catch (e) {
      if (!(e instanceof Stop)) throw e;
      if (e.message) x.err(e.message + "\n");
      return { code: e.code };
    }
  }
  function docker(argv, ctx) {
    const { shell: sh } = ctx;
    const { say: out, err } = callOf(ctx, "docker", "");
    // docker -H tcp://… ps, docker --context x ps
    let i = 0;
    for (; i < argv.length && argv[i].startsWith("-"); i++) {
      if (/^(-v|--version)$/.test(argv[i])) return { code: out("Docker version 27.3.1, build ce12230\n") };
      if (/^(--help|-h)$/.test(argv[i])) return { code: out(mainHelp(sh.home())) };
      if (/^(-c|--context|--config|-H|--host|-l|--log-level|--tls(cacert|cert|key))$/.test(argv[i])) i++;
      else if (!/^(-D|--debug|--tls|--tlsverify|-[cHl].+|--[\w-]+=.*)$/.test(argv[i])) {
        const a = argv[i];
        err(
          `${a.startsWith("--") ? `unknown flag: ${a}` : `unknown shorthand flag: '${a[1]}' in ${a}`}\nSee 'docker --help'.\n\n${mainHelp(sh.home())}`,
        );
        return { code: 125 };
      }
    }
    const [word, ...rest] = argv.slice(i);
    if (word === undefined || (word === "help" && !rest.length)) return { code: out(mainHelp(sh.home())) };
    if (word === "help") return docker([...rest, "--help"], ctx);
    if (word === "compose") return IG.compose(rest, ctx, "docker compose");
    let c;
    let path = `docker ${word}`;
    let args = rest;
    if (GROUPS[word]) {
      const [verb, ...more] = rest;
      if (verb === undefined || verb === "--help" || verb === "help") {
        (verb ? out : err)(groupHelp(word));
        return { code: 0 };
      }
      c = ALL.find((k) => k.group === word && k.names.includes(verb));
      if (!c) {
        err(
          verb.startsWith("-")
            ? `unknown ${verb.startsWith("--") ? `flag: ${verb}` : `shorthand flag: '${verb[1]}' in ${verb}`}\nSee '${path} --help'.\n\n${groupHelp(word)}`
            : `\n${groupHelp(word)}`,
        );
        return { code: verb.startsWith("-") ? 125 : 1 };
      }
      path += ` ${verb}`;
      args = more;
    } else c = ALL.find((k) => k.top === word);
    if (!c) {
      if (/^(service|stack|node|secret|config)$/.test(word)) {
        err(`Error response from daemon: ${NO_SWARM}\n`);
        return { code: 1 };
      }
      if (/^(swarm|plugin|trust|scout|init|sbom|debug|desktop|extension|model|ai|mcp)$/.test(word)) {
        err(IG.t("ℹ docker {0} はこのシミュレータでは未対応です。\n", { 0: word }));
        return { code: 1 };
      }
      const near = ALL.map((k) => k.top)
        .concat(Object.keys(GROUPS), "compose")
        .filter((n) => n && U.distance(n, word) <= (word.length > 3 ? 2 : 1))
        .sort((a, b) => U.distance(a, word) - U.distance(b, word))[0];
      err(
        `docker: '${word}' is not a docker command.\nSee 'docker --help'\n${near ? `ℹ ${IG.t("もしかして: {0}", { 0: `docker ${near}` })}\n` : ""}`,
      );
      return { code: 1 };
    }
    const spec = Object.assign({}, c, { path: c.as || path });
    return execute(callOf(ctx, spec.path, c.top || c.names[0]), spec, args);
  }
  C.docker = docker;
  IG.dockerVerbs = ALL.map((c) => c.top)
    .concat(Object.keys(GROUPS), "compose")
    .filter(Boolean)
    .sort();
  /** For the Tab key: the commands of a group. */
  IG.dockerGroups = Object.fromEntries(
    Object.keys(GROUPS).map((g) => [g, ALL.filter((c) => c.group === g).map((c) => c.names[0])]),
  );
  /** For the Tab key: what can follow "docker …". before: the words after docker, cur: the begun one. Null: a file. */
  IG.dockerWords = (before, cur, ctx) => {
    const { D } = callOf(ctx, "docker", "");
    const lists = {
      CONTAINER: () => D.containers.map((c) => c.name),
      IMAGE: () => [...new Set(D.images.map((i) => i.ref))].filter((n) => !n.startsWith("<none>")),
      NETWORK: () => D.networks.slice(),
      VOLUME: () => Object.keys(D.volumes),
    };
    const of = (word) => {
      if (!D || !D.enabled) return null;
      if (/^NAME\|ID/.test(word)) return Object.values(lists).flatMap((f) => f());
      const kind = Object.keys(lists).find((k) => word.includes(k));
      if (/CONTAINER:/.test(word)) return /[:/]/.test(cur) ? null : lists.CONTAINER().map((n) => n + ":");
      return kind ? lists[kind]() : null;
    };
    let [first, ...args] = before;
    if (first === undefined) return IG.dockerVerbs;
    let c;
    if (first === "compose") {
      while (args[0] && args[0].startsWith("-"))
        args = args.slice(/^(-f|-p|--file|--project-name|--profile)$/.test(args[0]) ? 2 : 1);
      if (!args.length) return cur.startsWith("-") ? ["--file", "--project-name", "--profile"] : IG.composeVerbs;
      c = IG.composeCommand(args[0]);
      args = args.slice(1);
    } else if (GROUPS[first]) {
      if (!args.length) return IG.dockerGroups[first];
      c = ALL.find((k) => k.group === first && k.names.includes(args[0]));
      args = args.slice(1);
    } else c = ALL.find((k) => k.top === first);
    if (!c) return null;
    // which word of its usage comes next, or which option waits for its value
    let n = 0;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (!a.startsWith("-")) {
        n++;
        if (c.stops && n > 1) break;
        continue;
      }
      if (a.includes("=")) continue;
      const o = c.options.find((x) => (a.startsWith("--") ? x.long === a.slice(2) : x.short === a[a.length - 1]));
      if (!o || !o.type) continue;
      if (++i < args.length) continue;
      if (o.long === "network") return of("NETWORK");
      if (o.long === "volumes-from") return of("CONTAINER");
      if (o.long === "restart") return ["always", "no", "on-failure", "unless-stopped"];
      return null;
    }
    if (cur.startsWith("-")) return c.options.map((o) => `--${o.long}`);
    if (first === "compose") return IG.composeServices(ctx);
    const words = (c.use || "")
      .replace(/\[OPTIONS\]/, "")
      .replace(/[[\]]|\.\.\./g, "")
      .split(/\s+/)
      .filter(Boolean);
    return words.length ? of(words[Math.min(n, words.length - 1)]) : null;
  };
  /** What cmd/compose.js uses of this file. */
  IG.dockerCli = {
    Stop,
    oops,
    parse,
    callOf,
    execute,
    confirm,
    seconds,
    attach,
    push,
    cp,
    top,
    stats,
    events,
    pullError,
    optionsOf,
    optionLines,
    tabbed,
    list,
    pull,
    build,
    watch,
    exec,
    containerRow,
    inspectContainer,
    startCode,
    pack,
    unpack,
    portsOf,
    moment,
    nano,
    ago,
    short,
    plain,
    fancy,
    broken,
    notices,
    labelsOf,
    memory,
    written,
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
