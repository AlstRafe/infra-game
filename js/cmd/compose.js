/* docker compose (2.29): reads compose.yaml, compares it with the containers that are there, and creates, starts, stops
 * and removes them through the engine (sim/docker.js). The options stand in the lines of --help, as in cmd/docker.js. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const { VFS } = IG;
  const cli = IG.dockerCli;
  const { oops, list, optionsOf, optionLines } = cli;
  const VERSION = "2.29.7";
  const LABEL = "com.docker.compose.";
  // its exit codes: no file, a wrong file, a wrong option, a build and a pull that failed
  const [NO_FILE, BAD_FILE, BAD_OPTION, NO_BUILD, NO_PULL] = [14, 15, 16, 17, 18];
  const ANY = Infinity;
  const warn = (x, text) => x.err(`WARN[0000] ${text}\n`);
  const bad = (text) => oops(text, BAD_FILE);

  /* ================================================================ the files */
  const FILES = ["compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"];
  const MORE = FILES.map((f) => f.replace(".", ".override."));
  /** The compose files of a call: those of -f, or the ones of the nearest folder upwards. */
  function filesOf(x, quiet) {
    const { ctx, all } = x;
    const named = all.file || (ctx.env.COMPOSE_FILE ? ctx.env.COMPOSE_FILE.split(":") : []);
    if (named.length) {
      const paths = named.map((f) => ctx.resolve(f));
      const lost = paths.find((p) => !ctx.vfs.exists(p));
      if (lost) oops(`open ${lost}: no such file or directory`, NO_FILE);
      return paths;
    }
    for (
      let dir = all["project-directory"] ? ctx.resolve(all["project-directory"]) : ctx.cwd;
      ;
      dir = VFS.parent(dir)
    ) {
      const there = (names) => names.map((f) => VFS.norm(f, dir)).filter((p) => ctx.vfs.isFile(p));
      const [first, second] = there(FILES);
      if (first) {
        if (second && !quiet) {
          warn(x, `Found multiple config files with supported names: ${there(FILES).join(", ")}`);
          warn(x, `Using ${first}`);
        }
        return [first].concat(there(MORE).slice(0, 1));
      }
      if (dir === "/") return [];
    }
  }

  /* $NAME, ${NAME}, ${NAME:-default}, ${NAME:?message}, ${NAME:+other}, $$. get(name): a value or undefined;
   * place: where the text stands, for the error. */
  function expand(text, get, place) {
    const known = (name) => get(name) ?? get(name, true);
    let out = "";
    for (let i = 0; i < text.length; i++) {
      if (text[i] !== "$") {
        out += text[i];
        continue;
      }
      if (text[i + 1] === "$") {
        out += "$";
        i++;
        continue;
      }
      const [bare] = /^[A-Za-z_]\w*/.exec(text.slice(i + 1)) || [];
      if (bare) {
        out += known(bare);
        i += bare.length;
        continue;
      }
      let end = i + 1;
      for (let depth = 0; end < text.length; end++) {
        if (text[end] === "{") depth++;
        else if (text[end] === "}" && !--depth) break;
      }
      const m = text[i + 1] === "{" && /^([A-Za-z_]\w*)(?:(:?)([-?+])([\s\S]*))?$/.exec(text.slice(i + 2, end));
      if (!m || end === text.length)
        return bad(`invalid interpolation format for ${place}.\nYou may need to escape any $ with another $.\n${text}`);
      const [, name, colon, kind, rest] = m;
      const value = get(name);
      const has = value !== undefined && !(colon && value === "");
      if (!kind) out += known(name);
      else if (kind === "-") out += has ? value : expand(rest, get, place);
      else if (kind === "+") out += has ? expand(rest, get, place) : "";
      else if (has) out += value;
      else
        return bad(
          `error while interpolating ${place}: required variable ${name} is missing a value${rest ? `: ${rest}` : ""}`,
        );
      i = end;
    }
    return out;
  }
  /** The lines of .env and of env_file: NAME=value, quotes, comments. */
  function envLines(text, file, get) {
    const out = {};
    text.split("\n").forEach((raw, i) => {
      const line = raw.trim();
      if (!line || line[0] === "#") return;
      const m = /^(?:export\s+)?([\w.-]+)\s*(?:[=:]\s*([\s\S]*))?$/.exec(line);
      if (!m) {
        const odd = /[^\w.-]/.exec(line.replace(/^export\s+/, ""));
        bad(
          `failed to read ${file}: line ${i + 1}: unexpected character ${JSON.stringify(odd ? odd[0] : line[0])} in variable name near ${JSON.stringify(line + "\n")}`,
        );
      }
      const [, name, value] = m;
      const look = (k, blank) => (k in out ? out[k] : (get(k) ?? (blank ? "" : undefined)));
      const [, quote, inner] = /^(["'])([\s\S]*?)\1\s*(?:#.*)?$/.exec(value || "") || [];
      if (value === undefined) {
        if (get(name) !== undefined) out[name] = get(name);
      } else if (quote === "'") out[name] = inner;
      else if (quote) out[name] = expand(inner.replace(/\\n/g, "\n").replace(/\\(["\\])/g, "$1"), look, name);
      else out[name] = expand(value.replace(/(^|\s)#.*$/, "").trim(), look, name);
    });
    return out;
  }
  /** What stands behind $NAME: the shell's variables, then the .env file of the project. */
  function variables(x, dir) {
    const { ctx } = x;
    const own = ctx.env;
    const out = {};
    const files = x.all["env-file"];
    for (const f of files || [".env"]) {
      const p = files ? ctx.resolve(f) : VFS.norm(f, dir);
      if (ctx.vfs.isFile(p))
        Object.assign(
          out,
          envLines(ctx.vfs.read(p), p, (k) => own[k]),
        );
      else if (files) oops(`couldn't find env file: ${p}`, NO_FILE);
    }
    return Object.assign(out, own);
  }

  /* ---------------------------------------------------------------- what may stand in it */
  const words = (t) => t.split(/\s+/).filter(Boolean);
  const TOP = words("configs include name networks secrets services version volumes");
  const LISTS = words(
    "cap_add cap_drop configs device_cgroup_rules devices expose external_links group_add links ports post_start pre_stop profiles secrets security_opt volumes volumes_from",
  );
  const MAPS = words("blkio_config credential_spec deploy develop healthcheck logging storage_opt");
  const KEYS = LISTS.concat(
    MAPS,
    words(
      `annotations attach build cgroup cgroup_parent command container_name cpu_count cpu_percent cpu_period cpu_quota
       cpu_rt_period cpu_rt_runtime cpu_shares cpus cpuset depends_on dns dns_opt dns_search domainname driver_opts
       entrypoint env_file environment extends extra_hosts gpus hostname image init ipc isolation labels mac_address
       mem_limit mem_reservation mem_swappiness memswap_limit network_mode networks oom_kill_disable oom_score_adj pid
       pids_limit platform privileged pull_policy read_only restart runtime scale shm_size stdin_open stop_grace_period
       stop_signal sysctls tmpfs tty ulimits user userns_mode uts working_dir`,
    ),
  );
  const near = (word, all) => {
    const best = all.map((k) => [U.distance(k, word), k]).sort((a, b) => a[0] - b[0])[0];
    return best[0] <= 2 ? `\nℹ ${IG.t("もしかして: {0}", { 0: best[1] })}` : "";
  };
  function check(doc, file) {
    const no = (text, hint = "") => bad(`validating ${file}: ${text}${hint}`);
    if (!U.isObj(doc)) no("(root) must be a mapping");
    const odd = (at, keys, all) => {
      const k = keys.find((n) => !all.includes(n) && !/^x-/.test(n));
      if (k !== undefined) no(`${at} additional properties '${k}' not allowed`, near(k, all));
    };
    odd("(root)", Object.keys(doc), TOP);
    for (const k of ["services", "networks", "volumes", "secrets", "configs"])
      if (doc[k] !== undefined && doc[k] !== null && !U.isObj(doc[k])) no(`${k} must be a mapping`);
    for (const [name, s] of Object.entries(doc.services || {})) {
      const at = `services.${name}`;
      if (!U.isObj(s)) no(`${at} must be a mapping`);
      odd(at, Object.keys(s), KEYS);
      for (const [k, v] of Object.entries(s)) {
        if (v === null) continue;
        if (LISTS.includes(k) && !Array.isArray(v)) no(`${at}.${k} must be a list`);
        if (MAPS.includes(k) && !U.isObj(v)) no(`${at}.${k} must be a mapping`);
        if (/^(image|container_name|hostname|user|working_dir|restart|network_mode)$/.test(k) && typeof v === "object")
          no(`${at}.${k} must be a string`);
      }
    }
  }
  /** A second file adds to the first: mappings grow, lists get longer, the rest is replaced. */
  function merge(a, b, key = "") {
    if (U.isObj(a) && U.isObj(b)) {
      const out = Object.assign({}, a);
      for (const [k, v] of Object.entries(b)) out[k] = k in a ? merge(a[k], v, k) : v;
      return out;
    }
    if (/^(environment|labels)$/.test(key) && a && b) return merge(pairs(a), pairs(b));
    if (Array.isArray(a) && Array.isArray(b) && !/^(command|entrypoint|test)$/.test(key)) {
      const target = (v) => (key === "volumes" ? (typeof v === "string" ? v.split(":")[1] || v : v.target) : v);
      return a.filter((v) => !b.some((w) => JSON.stringify(target(w)) === JSON.stringify(target(v)))).concat(b);
    }
    return b;
  }

  /* ---------------------------------------------------------------- one service */
  /** ["A=1", "B"] or {A: 1, B: null} → {A: "1", B: null} */
  const pairs = (v) =>
    Array.isArray(v)
      ? Object.fromEntries(
          v.map((kv) => {
            const [, k, , value] = /^([^=]*)(=([\s\S]*))?$/.exec(String(kv));
            return [k, value === undefined ? null : value];
          }),
        )
      : Object.fromEntries(Object.entries(v || {}).map(([k, x]) => [k, x === null ? null : String(x)]));
  /** A command line as words: python app.py --name 'a b' */
  function split(text) {
    const out = [];
    let word = null;
    let quote = "";
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quote) {
        if (ch === quote) quote = "";
        else if (ch === "\\" && quote === '"' && /["\\$`]/.test(text[i + 1] || "")) word += text[++i];
        else word += ch;
      } else if (/['"]/.test(ch)) {
        quote = ch;
        word = word || "";
      } else if (/\s/.test(ch)) {
        if (word !== null) out.push(word);
        word = null;
      } else word = (word || "") + (ch === "\\" && i + 1 < text.length ? text[++i] : ch);
    }
    return word === null ? out : out.concat(word);
  }
  const lineOf = (v) =>
    v === undefined || v === null ? undefined : Array.isArray(v) ? v.map(String) : split(String(v));
  function healthOf(h) {
    if (!h) return undefined;
    if (h.disable || (h.test && h.test[0] === "NONE")) return { none: true };
    if (!h.test) return undefined;
    const shell = typeof h.test === "string" || h.test[0] === "CMD-SHELL";
    const line = typeof h.test === "string" ? h.test : h.test.slice(1).join(" ");
    return {
      test: shell ? ["/bin/sh", "-c", line] : h.test.slice(1).map(String),
      shell,
      interval: cli.seconds(h.interval) || 30000,
      timeout: cli.seconds(h.timeout) || 30000,
      startPeriod: cli.seconds(h.start_period),
      retries: Number(h.retries) || 3,
    };
  }
  /** "8080:80", 80, {target, published, protocol, host_ip} */
  function portsOf(x, name, specs) {
    const no = (text) => bad(`services.${name}.ports: ${text}`);
    const flat = (specs || []).map((p) =>
      U.isObj(p)
        ? `${p.host_ip ? p.host_ip + ":" : ""}${p.published === undefined ? "" : p.published + ":"}${p.target}${p.protocol ? "/" + p.protocol : ""}`
        : String(p),
    );
    return cli.portsOf(x, flat, no);
  }
  function volumesOf(x, p, name, specs) {
    return (specs || []).map((spec) => {
      const v = U.isObj(spec) ? spec : {};
      let { type, source = "", target } = v;
      let ro = !!v.read_only;
      if (!U.isObj(spec)) {
        const parts = String(spec).split(":");
        [source, target] = parts.length > 1 ? parts : ["", parts[0]];
        ro = (parts[2] || "").split(",").includes("ro");
        type = /^[./~]/.test(source) ? "bind" : "volume";
      }
      if (!target) bad(`services.${name}.volumes: invalid spec: ${spec}: empty section between colons`);
      if (type === "volume" && source && !(source in p.volumes))
        bad(`service "${name}" refers to undefined volume ${source}: invalid compose project`);
      return {
        type,
        key: type === "volume" ? source : "",
        source: type === "bind" ? VFS.norm(source, p.dir, x.sh.home()) : "",
        target: VFS.norm(target),
        ro,
      };
    });
  }
  // image: hello:${TAG} without a TAG
  const named = (image) =>
    !image || /^[\w][\w.-]*(:\d+)?(\/[\w.-]+)*(:[\w][\w.-]*)?(@sha256:[0-9a-f]+)?$/.test(image)
      ? image
      : oops(`unable to get image '${image}': Error response from daemon: invalid reference format`);
  function serviceOf(x, p, name, s, get) {
    const { ctx } = x;
    if (!s.image && !s.build)
      bad(`service "${name}" has neither an image nor a build context specified: invalid compose project`);
    const b = typeof s.build === "string" ? { context: s.build } : s.build;
    const env = {};
    for (const f of [].concat(s.env_file || [])) {
      const file = VFS.norm(U.isObj(f) ? f.path : f, p.dir, x.sh.home());
      if (ctx.vfs.isFile(file)) Object.assign(env, envLines(ctx.vfs.read(file), file, get));
      else if (!U.isObj(f) || f.required !== false)
        oops(`env file ${file} not found: stat ${file}: no such file or directory`, NO_FILE);
    }
    for (const [k, v] of Object.entries(pairs(s.environment)))
      if (v !== null) env[k] = v;
      else if (get(k) !== undefined) env[k] = get(k);
    const deps = Array.isArray(s.depends_on)
      ? Object.fromEntries(s.depends_on.map((d) => [d, { condition: "service_started", required: true }]))
      : Object.fromEntries(
          Object.entries(s.depends_on || {}).map(([d, o]) => [
            d,
            Object.assign({ condition: "service_started", required: true }, o),
          ]),
        );
    const mode = s.network_mode ? String(s.network_mode) : "";
    const [, peer] = /^service:(.*)/.exec(mode) || [];
    if (peer && !deps[peer]) deps[peer] = { condition: "service_started", required: true };
    const nets = Array.isArray(s.networks)
      ? Object.fromEntries(s.networks.map((n) => [n, {}]))
      : s.networks || (mode ? {} : { default: {} });
    for (const n of Object.keys(nets))
      if (!(n in p.networks))
        if (n === "default") p.networks.default = { full: `${p.name}_default` };
        else bad(`service "${name}" refers to undefined network ${n}: invalid compose project`);
    const limits = ((s.deploy || {}).resources || {}).limits || {};
    const [, policy = "no", max] = /^([^:]*)(?::(.*))?$/.exec(String(s.restart ?? "no"));
    if (!/^(no|false|always|unless-stopped|on-failure)$/.test(policy))
      bad(`services.${name}.restart: invalid restart policy "${s.restart}"`);
    // a secret or config is a file of the host, or its text is in the compose file or in a variable
    const texts = [];
    const files = (kind, dir) =>
      (s[kind] || []).flatMap((v) => {
        const key = U.isObj(v) ? v.source : v;
        const at = (p.doc[kind] || {})[key];
        const one = kind.slice(0, -1);
        if (!at) bad(`service "${name}" refers to undefined ${one} ${key}: invalid compose project`);
        const target = VFS.norm((U.isObj(v) && v.target) || key, dir);
        if (at.file)
          return [
            { type: "bind", key: "", source: VFS.norm(at.file, p.dir, x.sh.home()), target, ro: true, must: true },
          ];
        texts.push({ target, text: at.content !== undefined ? String(at.content) : get(at.environment) || "" });
        return [];
      });
    return {
      name,
      image: named(s.image) || `${p.name}-${name}`,
      own: !s.image,
      build: b && {
        context: VFS.norm(b.context || ".", p.dir, x.sh.home()),
        dockerfile: b.dockerfile || "Dockerfile",
        args: pairs(b.args),
        target: b.target,
      },
      command: lineOf(s.command),
      entrypoint: lineOf(s.entrypoint),
      env,
      ports: portsOf(x, name, s.ports),
      expose: (s.expose || []).map(Number),
      mounts: volumesOf(x, p, name, s.volumes)
        .concat(files("secrets", "/run/secrets"), files("configs", "/"))
        .concat([].concat(s.tmpfs || []).map((t) => ({ type: "tmpfs", key: "", source: "", target: t.split(":")[0] }))),
      texts,
      nets,
      mode,
      deps,
      restart: { name: /^(no|false)$/.test(policy) ? "no" : policy, max: Number(max) || 0 },
      health: healthOf(s.healthcheck),
      labels: pairs(s.labels),
      hostname: s.hostname,
      user: s.user === undefined ? undefined : String(s.user),
      workdir: s.working_dir,
      tty: !!s.tty,
      stdin: !!s.stdin_open,
      init: !!s.init,
      readOnly: !!s.read_only,
      privileged: !!s.privileged,
      hosts: (Array.isArray(s.extra_hosts)
        ? s.extra_hosts.map((h) => /^([^:=]+)[:=](.*)$/.exec(h).slice(1))
        : Object.entries(s.extra_hosts || {})
      ).map(([h, ip]) => [ip === "host-gateway" ? "172.17.0.1" : ip, h]),
      container: s.container_name,
      memory: memoryOf(x, limits.memory || s.mem_limit),
      nanoCpus: Math.round(Number(limits.cpus || s.cpus || 0) * 1e9),
      scale: Number((s.deploy || {}).replicas ?? s.scale ?? 1),
      profiles: s.profiles || [],
      pull: s.pull_policy,
      stopTimeout: s.stop_grace_period ? cli.seconds(s.stop_grace_period) / 1000 : undefined,
      stopSignal: s.stop_signal,
    };
  }
  const memoryOf = (x, text) =>
    text === undefined || text === null ? 0 : cli.memory({ path: "docker compose" }, String(text), "mem_limit");

  /* ---------------------------------------------------------------- the project */
  const NAME = /^[a-z0-9][a-z0-9_-]*$/;
  const fromFolder = (dir) =>
    VFS.base(dir)
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "")
      .replace(/^[_-]+/, "");
  /** A file with what it extends and with its variables filled in. */
  function read(x, file, get) {
    const text = x.sh.canRead(file) ? x.ctx.vfs.read(file) : oops(`open ${file}: permission denied`, NO_FILE);
    let doc;
    try {
      [doc = null] = IG.yaml.parseAll(text);
    } catch (e) {
      if (!(e instanceof IG.yaml.YAMLError)) throw e;
      return bad(`${e.message}`);
    }
    if (doc === null) return bad("empty compose file");
    const fill = (v, at) =>
      typeof v === "string"
        ? expand(v, get, at)
        : Array.isArray(v)
          ? v.map((w) => fill(w, `${at}.[]`))
          : U.isObj(v)
            ? Object.fromEntries(Object.entries(v).map(([k, w]) => [k, fill(w, at ? `${at}.${k}` : k)]))
            : v;
    if (!x.f["no-interpolate"]) doc = fill(doc, "");
    check(doc, file);
    if (doc.version !== undefined && !x.quiet)
      warn(
        x,
        `${file}: the attribute \`version\` is obsolete, it will be ignored, please remove it to avoid potential confusion`,
      );
    for (const [name, s] of Object.entries(doc.services || {})) {
      if (!s.extends) continue;
      const from = typeof s.extends === "string" ? { service: s.extends } : s.extends;
      const other = from.file ? read(x, VFS.norm(from.file, VFS.parent(file)), get) : doc;
      const base = (other.services || {})[from.service];
      if (!base) bad(`cannot extend service "${name}" in ${file}: service "${from.service}" not found`);
      doc.services[name] = merge(Object.assign({}, base, { depends_on: undefined }), s);
      delete doc.services[name].extends;
      if (!doc.services[name].depends_on) delete doc.services[name].depends_on;
    }
    return doc;
  }
  /** The project of a call. loose: a name (-p) is enough, for commands that only look at containers. */
  function load(x, { loose = false } = {}) {
    const { ctx, all } = x;
    const files = filesOf(x, x.quiet);
    const asked = all["project-name"] || ctx.env.COMPOSE_PROJECT_NAME;
    if (asked && !NAME.test(asked))
      bad(
        `invalid project name "${asked}": must consist only of lowercase alphanumeric characters, hyphens, and underscores as well as start with a letter or number`,
      );
    if (!files.length)
      return asked && loose
        ? { name: asked, dir: ctx.cwd, files, services: {}, networks: {}, volumes: {}, order: [], doc: {} }
        : oops("no configuration file provided: not found", NO_FILE);
    const dir = all["project-directory"] ? ctx.resolve(all["project-directory"]) : VFS.parent(files[0]);
    const env = variables(x, dir);
    const missing = new Set();
    const get = (name, blank) => {
      if (name in env) return env[name];
      if (!blank) return undefined;
      if (!missing.has(name) && !x.quiet) warn(x, `The "${name}" variable is not set. Defaulting to a blank string.`);
      missing.add(name);
      return "";
    };
    const doc = files.map((f) => read(x, f, get)).reduce((a, b) => merge(a, b));
    if (doc.name !== undefined && !NAME.test(doc.name) && !asked)
      bad(
        `invalid project name "${doc.name}": must consist only of lowercase alphanumeric characters, hyphens, and underscores as well as start with a letter or number`,
      );
    const p = { name: asked || doc.name || fromFolder(dir), dir, files, doc, services: {}, networks: {}, volumes: {} };
    if (!p.name) bad("project name must not be empty");
    if (!Object.keys(doc.services || {}).length) bad("no service selected");
    for (const [kind, all_] of /** @type {[string, any][]} */ ([
      ["networks", p.networks],
      ["volumes", p.volumes],
    ]))
      for (const [k, v] of Object.entries(doc[kind] || {})) {
        const o = v || {};
        const external = !!o.external;
        const outside = U.isObj(o.external) && o.external.name;
        all_[k] = Object.assign({}, o, { external, full: o.name || outside || (external ? k : `${p.name}_${k}`) });
      }
    for (const [name, s] of Object.entries(doc.services)) p.services[name] = serviceOf(x, p, name, s, get);
    // one after the other, what a service depends on first
    p.order = [];
    const visit = (name, path) => {
      if (path.includes(name)) bad(`dependency cycle detected: ${path.concat(name).join(" -> ")}`);
      if (p.order.includes(name)) return;
      for (const [d, o] of Object.entries(p.services[name].deps)) {
        if (p.services[d]) visit(d, path.concat(name));
        else if (o.required !== false)
          bad(`service "${name}" depends on undefined service "${d}": invalid compose project`);
      }
      p.order.push(name);
    };
    for (const name of Object.keys(p.services).sort()) visit(name, []);
    return p;
  }
  /** A service with profiles takes part only when one of them is asked for (--profile, COMPOSE_PROFILES). */
  function isOn(x, { profiles }) {
    const on = new Set((x.all.profile || []).concat((x.ctx.env.COMPOSE_PROFILES || "").split(",").filter(Boolean)));
    return !profiles.length || on.has("*") || profiles.some((k) => on.has(k));
  }
  /** The services that a command is for: those named with what they depend on, or all without a profile of their own. */
  function chosen(x, p, names, { deps = true } = {}) {
    for (const n of names) if (!p.services[n]) oops(`no such service: ${n}`);
    const start = names.length ? names : p.order.filter((n) => isOn(x, p.services[n]));
    const want = new Set(start);
    if (deps) for (const n of want) for (const d of Object.keys(p.services[n].deps)) if (p.services[d]) want.add(d);
    return p.order.filter((n) => want.has(n)).map((n) => p.services[n]);
  }

  /* ================================================================ its containers */
  const numberOf = (c) => Number(c.labels[LABEL + "container-number"] || 1);
  /** The containers of a project, those of `docker compose run` only when asked for. */
  function containersOf(x, p, names = [], { runs = false } = {}) {
    if (names.length && p.files.length) for (const n of names) if (!p.services[n]) oops(`no such service: ${n}`);
    return x.D.containers.filter(
      (c) =>
        c.labels[LABEL + "project"] === p.name &&
        (runs || c.labels[LABEL + "oneoff"] !== "True") &&
        (!names.length || names.includes(c.service)),
    );
  }
  /** api-1: the name without the project's, unless the file gives another one. */
  const shortName = (c) => {
    const project = c.labels[LABEL + "project"];
    return c.name === `${project}-${c.service}-${numberOf(c)}` ? c.name.slice(project.length + 1) : c.name;
  };
  const runningOne = (x, p, name, index) => {
    const cs = containersOf(x, p, [name]).filter((c) => c.status === "running" || c.status === "paused");
    return (index ? cs.find((c) => numberOf(c) === Number(index)) : cs[0]) || oops(`service "${name}" is not running`);
  };

  /* The progress of a command. On a terminal every row stands with its last state and its time; elsewhere every step is
   * a line of its own. */
  function board(x, title) {
    const rows = new Map();
    const { fd } = x.ctx.io;
    const live = !!(fd[2] && fd[2].term);
    return {
      /** o: {seconds, mark ("✔", "✘", "!", "⠋"), text (stands right behind the name), under (part of the row before)} */
      set(id, status, o = {}) {
        if (!live) x.err(` ${id}${o.text ? ` ${o.text}` : `  ${status}`}\n`);
        const had = rows.get(id) || { seconds: 0 };
        rows.set(id, Object.assign({ mark: "✔" }, o, { status, seconds: had.seconds + (o.seconds || 0) }));
      },
      end() {
        if (!live || !rows.size) return;
        const list = [...rows].map(([id, r]) => Object.assign(r, { name: r.text ? `${id} ${r.text}` : id }));
        const w = Math.max(...list.filter((r) => r.status).map((r) => r.name.length), 0);
        const right = Math.max(...list.map((r) => (r.status ? w + 2 + r.status.length : r.name.length)));
        const done = list.filter((r) => r.mark !== "⠋" && r.mark !== "✘").length;
        x.err(`[+] ${title} ${done}/${list.length}\n`);
        for (const r of list) {
          const text = r.status ? `${r.name.padEnd(w)}  ${r.status}` : r.name;
          x.err(`${r.under ? "  " : ""} ${r.mark} ${text.padEnd(right)}  ${r.seconds.toFixed(1)}s\n`);
        }
        rows.clear();
      },
    };
  }

  /* ---------------------------------------------------------------- images */
  function buildImage(x, p, s, o = {}) {
    const { D, ctx } = x;
    const { context, dockerfile, args, target } = s.build;
    if (!ctx.vfs.isDir(context)) oops(`unable to prepare context: path ${JSON.stringify(context)} not found`, NO_BUILD);
    const values = {};
    for (const [k, v] of Object.entries(Object.assign({}, args, o.args)))
      if (v !== null) values[k] = v;
      else if (k in ctx.env) values[k] = ctx.env[k];
    const r = IG.dockerfile.build(D, {
      vfs: ctx.vfs,
      dir: context,
      file: VFS.norm(dockerfile, context),
      name: VFS.base(dockerfile),
      tags: [s.image],
      args: values,
      target,
      noCache: !!o.noCache,
      labels: { [LABEL + "project"]: p.name, [LABEL + "service"]: s.name, [LABEL + "version"]: VERSION },
      user: ctx.user,
    });
    for (const step of r.steps) step.title = step.title.replace(/^(\[)?/, (m) => (m ? `[${s.name} ` : `[${s.name}] `));
    const took = r.steps.reduce((n, step) => n + step.seconds, 0);
    x.pass(Math.min(60000, took * 1000));
    const live = x.ctx.io.fd[2] && x.ctx.io.fd[2].term && x.all.progress !== "plain" && o.progress !== "plain";
    if (!o.quiet) x.err(live ? cli.fancy(r, { of: r.steps.length }, ctx.shell.columns) : cli.plain(r));
    if (r.error) {
      const step = r.steps.find((k) => k.failed);
      const said = step
        ? step.log.slice(-12).flatMap((l) =>
            l.text
              .replace(/\n$/, "")
              .split("\n")
              .map((t) => [l.t, t]),
          )
        : [];
      if (step && step.ins)
        x.err(`------\n > ${step.title}:\n${said.map(([t, line]) => `${t.toFixed(3)} ${line}\n`).join("")}------\n`);
      if (r.place) {
        const rows = r.place.rows.filter((l) => l.bad).map((l) => `ℹ ${r.place.file}:${l.n}: ${l.text}\n`);
        x.err(rows.join(""));
      }
      oops(`failed to solve: ${r.error}`, NO_BUILD);
    }
    return { image: r.image, seconds: took };
  }
  /** Pulls the image of a service, with rows on the board. */
  function pullImage(x, s, ui, /** @type {any} */ { quiet, title } = {}) {
    const r = x.D.pull(s.image);
    if (!r.ok) {
      const why = cli.pullError(x, r, IG.images.parse(s.image));
      ui.set(title || s.name, "", { text: `Error ${why}`, mark: "✘", seconds: 1.2 });
      ui.end();
      return oops(`Error response from daemon: ${why}`, NO_PULL);
    }
    const ms = r.known ? 900 : 400 + Math.min(6000, IG.docker.bytes(r.image.meta.size) / 60e3);
    x.pass(ms);
    ui.set(title || s.name, "", { text: "Pulled", seconds: ms / 1000 });
    if (!r.known && !quiet)
      for (const [i, id] of IG.docker.layers(r.image).entries())
        ui.set(id, "", { text: "Pull complete", under: true, seconds: (ms / 1000) * (0.3 + 0.1 * (i % 6)) });
    return r.image;
  }
  /** The image of a service: there already, built or pulled. */
  function imageFor(x, p, s, ui, { build, pull, quiet }) {
    const had = x.D.findImage(s.image);
    const policy = pull || s.pull || "missing";
    if (s.build && (build || !had) && build !== false) {
      const r = buildImage(x, p, s, { quiet });
      ui.set(`Service ${s.name}`, "Built", { seconds: r.seconds });
      return r.image;
    }
    if (s.build && !had) return oops(`no such image: ${s.image}: No such image: ${x.D.norm(s.image)}`);
    if (had && (s.build || policy !== "always")) return had;
    if (policy === "never") return oops(`Error response from daemon: No such image: ${x.D.norm(s.image)}`);
    return pullImage(x, s, ui, { quiet });
  }

  /* ---------------------------------------------------------------- networks, volumes, containers */
  function prepare(x, p, services, ui) {
    const { D } = x;
    const nets = new Set(services.flatMap((s) => Object.keys(s.nets)));
    for (const key of nets) {
      const n = p.networks[key];
      const had = D.nets[n.full];
      if (n.external) {
        if (!had) oops(`network ${n.full} declared as external, but could not be found`);
        continue;
      }
      if (had) {
        const label = (had.labels || {})[LABEL + "network"] || "";
        if (label !== key)
          oops(
            `network ${n.full} was found but has incorrect label ${LABEL}network set to "${label}" (expected: "${key}")`,
          );
        continue;
      }
      const subnet = (((n.ipam || {}).config || [])[0] || {}).subnet;
      ui.set(`Network ${n.full}`, "Creating", { mark: "⠋" });
      D.addNetwork(n.full, {
        driver: n.driver,
        subnet,
        internal: !!n.internal,
        labels: Object.assign(pairs(n.labels), {
          [LABEL + "network"]: key,
          [LABEL + "project"]: p.name,
          [LABEL + "version"]: VERSION,
        }),
      });
      D.event("network", "create", n.full);
      ui.set(`Network ${n.full}`, "Created", { seconds: 0.1 });
    }
    const vols = new Set(services.flatMap((s) => s.mounts.map((m) => m.key)).filter(Boolean));
    for (const key of vols) {
      const v = p.volumes[key];
      const had = D.volumes[v.full];
      if (v.external) {
        if (!had) oops(`external volume "${v.full}" not found`);
        continue;
      }
      if (had) {
        if (!(LABEL + "volume" in had.labels))
          warn(
            x,
            `volume "${v.full}" already exists but was not created by Docker Compose. Use \`external: true\` to use an existing volume`,
          );
        continue;
      }
      ui.set(`Volume "${v.full}"`, "Creating", { mark: "⠋" });
      D.addVolume(v.full, {
        labels: Object.assign(pairs(v.labels), {
          [LABEL + "project"]: p.name,
          [LABEL + "version"]: VERSION,
          [LABEL + "volume"]: key,
        }),
      });
      ui.set(`Volume "${v.full}"`, "Created");
    }
  }
  /** What makes a container different from the one that is there. */
  const hashOf = (s) => {
    const same = Object.assign({}, s, { deps: undefined, scale: undefined, build: undefined, profiles: undefined });
    return U.hex(JSON.stringify(same), 64);
  };
  /** A container of a service. o: {name, number, once (docker compose run), more (what stands above the file)} */
  function create(x, p, s, image, o) {
    const { D } = x;
    const [, peer] = /^service:(.*)/.exec(s.mode) || [];
    const mode = peer ? `container:${containersOf(x, p, [peer])[0].name}` : s.mode;
    const nets = Object.entries(s.nets).map(([k, v]) => [p.networks[k].full, v || {}]);
    // docker makes the folder of a volume that is not there, never the file of a secret
    const lost = s.mounts.find((m) => m.must && !D.host.vfs.exists(m.source));
    if (lost) {
      if (o.ui) o.ui.end();
      oops(
        `Error response from daemon: invalid mount config for type "bind": bind source path does not exist: ${lost.source}`,
      );
    }
    const mounts = s.mounts.map((m) => {
      if (m.type !== "volume") return { type: m.type, source: m.source, target: m.target, ro: !!m.ro };
      const name = m.key ? p.volumes[m.key].full : U.hex(`volume${D.seq++}${m.target}${x.w.now()}`, 64);
      if (!D.volumes[name]) D.addVolume(name, { anonymous: true });
      return { type: "volume", name, source: D.volumePath(name), target: m.target, ro: !!m.ro };
    });
    for (const m of o.keep || []) if (!mounts.some((k) => k.target === m.target)) mounts.push(m);
    const deps = Object.entries(s.deps).map(([d, v]) => `${d}:${v.condition}:${!!v.restart}`);
    const c = D.create(
      Object.assign(
        {
          name: o.name,
          image,
          imageName: s.image,
          env: s.env,
          cmd: s.command || [],
          entry: s.entrypoint || null,
          ports: s.ports.map((k) => Object.assign({}, k)),
          expose: s.expose,
          mounts,
          hosts: s.hosts,
          network: mode || (nets[0] ? nets[0][0] : "none"),
          extraNets: nets.slice(1).map(([n]) => n),
          aliases: Object.fromEntries(nets.map(([n, v]) => [n, o.once ? [] : [s.name].concat(v.aliases || [])])),
          fixedIps: Object.fromEntries(nets.filter(([, v]) => v.ipv4_address).map(([n, v]) => [n, v.ipv4_address])),
          hostname: s.hostname,
          user: s.user,
          workdir: s.workdir,
          restart: Object.assign({}, s.restart),
          health: s.health,
          tty: s.tty,
          stdin: s.stdin,
          init: s.init,
          readOnly: s.readOnly,
          privileged: s.privileged,
          memory: s.memory,
          nanoCpus: s.nanoCpus,
          stopTimeout: s.stopTimeout,
          stopSignal: s.stopSignal,
          detached: true,
          project: p.name,
          service: s.name,
          labels: Object.assign({}, s.labels, {
            [LABEL + "config-hash"]: hashOf(s),
            [LABEL + "container-number"]: String(o.number),
            [LABEL + "depends_on"]: deps.join(","),
            [LABEL + "image"]: `sha256:${D.imageHash(image)}`,
            [LABEL + "oneoff"]: o.once ? "True" : "False",
            [LABEL + "project"]: p.name,
            [LABEL + "project.config_files"]: p.files.join(","),
            [LABEL + "project.working_dir"]: p.dir,
            [LABEL + "service"]: s.name,
            [LABEL + "version"]: VERSION,
          }),
        },
        o.more,
      ),
    );
    for (const { target, text } of s.texts)
      D.filesOf(c).vfs.write(target, text.endsWith("\n") || !text ? text : text + "\n", { mkdirs: true });
    for (const k of c.ports) if (!k.host) k.host = D.freePort();
    return c;
  }
  const stopOne = (x, c, ui, seconds) => {
    const row = `Container ${c.name}`;
    ui.set(row, "Stopping", { mark: "⠋" });
    const ms = x.D.stop(c, seconds === undefined ? Number(c.stopTimeout ?? 10) : Number(seconds));
    ui.set(row, "Stopped", { seconds: ms / 1000 });
    return ms;
  };
  /** Creates or replaces the containers of the services, as many as the file says. */
  function converge(x, p, services, images, ui, o) {
    const { D } = x;
    for (const s of services) {
      const image = images.get(s.name);
      const count = o.scale && s.name in o.scale ? o.scale[s.name] : s.scale;
      if (s.container && count > 1)
        oops(
          `services.${s.name}: can't set container_name and ${s.name} as container name must be unique: invalid compose project`,
        );
      const had = containersOf(x, p, [s.name]).sort((a, b) => numberOf(a) - numberOf(b));
      for (const c of had.slice(count)) {
        x.pass(stopOne(x, c, ui, o.timeout));
        D.remove(c);
        ui.set(`Container ${c.name}`, "Removed");
      }
      for (let i = 0; i < count; i++) {
        const old = had[i];
        const number = old ? numberOf(old) : i + 1;
        const name = s.container || `${p.name}-${s.name}-${number}`;
        const row = `Container ${name}`;
        const same =
          !!old &&
          !o.force &&
          (o.keep ||
            (old.labels[LABEL + "config-hash"] === hashOf(s) && old.imageId === image.id && old.name === name));
        if (same) {
          if (old.status === "running") ui.set(row, "Running");
          else ui.set(row, "Created");
          continue;
        }
        ui.set(row, old ? "Recreate" : "Creating", { mark: "⠋" });
        if (!old) {
          const other = D.containers.find((c) => c.name === name);
          if (other) {
            ui.end();
            oops(
              `Error response from daemon: Conflict. The container name "/${name}" is already in use by container "${other.id}". You have to remove (or rename) that container to be able to reuse that name.`,
            );
          }
          create(x, p, s, image, { name, number, ui });
          ui.set(row, "Created", { seconds: 0.1 });
          continue;
        }
        const ms = D.stop(old, Number(o.timeout ?? old.stopTimeout ?? 10));
        x.pass(ms);
        const volumes = o.fresh
          ? []
          : old.mounts.filter((m) => m.type === "volume" && (D.volumes[m.name] || {}).anonymous);
        D.remove(old, false);
        create(x, p, s, image, { name, number, keep: volumes, ui });
        ui.set(row, "Recreated", { seconds: 0.1 + ms / 1000 });
      }
    }
    x.pass(100);
  }
  /** Waits until the services that s depends on are as far as depends_on says. */
  function waitFor(x, p, s, ui) {
    const { D } = x;
    const failed = (text) => {
      ui.end();
      return oops(`dependency failed to start: ${text}`);
    };
    for (const [d, { condition }] of Object.entries(s.deps))
      for (const c of condition === "service_started" || !p.services[d] ? [] : containersOf(x, p, [d])) {
        const row = `Container ${c.name}`;
        ui.set(row, "Waiting", { mark: "⠋" });
        if (condition === "service_healthy") healthy(x, c, ui, failed);
        else {
          if (c.status === "running" && c.run.ms === Infinity) {
            ui.end();
            x.err(
              IG.t(
                "ℹ {0} は終わらないプログラムなので、service_completed_successfully の条件がいつまでも満たされません。\n",
                { 0: c.name },
              ),
            );
            x.sh.pass(Infinity);
          }
          const ms = c.status === "running" ? c.startedAt + c.run.ms - x.w.now() : 0;
          x.pass(ms);
          D.settle();
          if (c.exitCode) {
            ui.set(row, `service "${d}" didn't complete successfully: exit ${c.exitCode}`, { mark: "✘" });
            ui.end();
            oops(`service "${d}" didn't complete successfully: exit ${c.exitCode}`);
          }
          ui.set(row, "Exited", { seconds: Math.max(0, ms / 1000) });
        }
      }
  }
  function healthy(x, c, ui, failed) {
    const row = `Container ${c.name}`;
    const from = x.w.now();
    const no = (text) => {
      ui.set(row, "Error", { mark: "✘", seconds: (x.w.now() - from) / 1000 });
      return failed(text);
    };
    if (!c.health || c.health.none) return no(`container ${c.name} has no healthcheck configured`);
    for (let turn = 0; turn < 200; turn++) {
      x.D.settle();
      if (c.status !== "running") return no(`container ${c.name} exited (${c.exitCode})`);
      const { status, n } = x.D.healthOf(c);
      if (status === "healthy") break;
      if (status === "unhealthy") return no(`container ${c.name} is unhealthy`);
      x.pass(Math.max(500, c.startedAt + (n + 1) * c.health.interval - x.w.now()));
    }
    return ui.set(row, "Healthy", { seconds: (x.w.now() - from) / 1000 });
  }
  /** Starts the containers of the services, one service after the other. Returns those that it has started. */
  function launch(x, p, services, ui) {
    const { D } = x;
    const out = [];
    for (const s of services) {
      const cs = containersOf(x, p, [s.name]).filter((c) => !/^(running|paused|restarting)$/.test(c.status));
      if (cs.length) waitFor(x, p, s, ui);
      for (const c of cs) {
        const row = `Container ${c.name}`;
        ui.set(row, "Starting", { mark: "⠋" });
        const why = D.begin(c);
        if (why) {
          ui.end();
          x.w.emit(`docker compose up (${p.name}): ${c.service}=created`, "WARN");
          oops(`Error response from daemon: ${why}`);
        }
        x.pass(300);
        ui.set(row, "Started", { seconds: 0.3 });
        out.push(c);
      }
    }
    return out;
  }
  const orphansOf = (x, p) => containersOf(x, p, [], { runs: true }).filter((c) => !p.services[c.service]);
  /** docker compose up, without the start: images, networks, volumes, containers. */
  function build(x, p, services, ui, o) {
    const images = new Map(services.map((s) => [s.name, imageFor(x, p, s, ui, o)]));
    prepare(x, p, services, ui);
    const orphans = orphansOf(x, p);
    if (orphans.length && o.orphans)
      for (const c of orphans) {
        x.pass(stopOne(x, c, ui, o.timeout));
        x.D.remove(c);
        ui.set(`Container ${c.name}`, "Removed");
      }
    else if (orphans.length)
      warn(
        x,
        `Found orphan containers ([${orphans.map((c) => c.name).join(" ")}]) for this project. If you removed or renamed this service in your compose file, you can run this command with the --remove-orphans flag to clean it up.`,
      );
    converge(x, p, services, images, ui, o);
  }
  function scaleOf(specs) {
    const out = {};
    for (const s of specs || []) {
      const [, name, n] = /^([^=]+)=(\d+)$/.exec(s) || [];
      if (!name) oops(`invalid scale specifier: ${s}`);
      out[name] = Number(n);
    }
    return out;
  }
  function up(x) {
    const { f, D, w } = x;
    if (f.detach && (f["abort-on-container-exit"] || f["exit-code-from"]))
      oops("--detach cannot be combined with --abort-on-container-exit or --exit-code-from");
    if (f["force-recreate"] && f["no-recreate"]) oops("--force-recreate and --no-recreate are incompatible");
    if (f.build && f["no-build"]) oops("--build and --no-build are incompatible");
    const p = load(x);
    const services = chosen(x, p, x.pos, { deps: !f["no-deps"] });
    if (!services.length) oops("no service selected");
    const ui = board(x, "Running");
    const o = {
      build: f["no-build"] ? false : f.build,
      pull: f.pull,
      quiet: f["quiet-pull"],
      force: f["force-recreate"],
      keep: f["no-recreate"],
      scale: scaleOf(f.scale),
      timeout: f.timeout,
      orphans: f["remove-orphans"],
      fresh: f["renew-anon-volumes"],
    };
    for (const k of Object.keys(o.scale)) if (!p.services[k]) oops(`no such service: ${k}`);
    build(x, p, services, ui, o);
    if (f["no-start"]) {
      ui.end();
      return 0;
    }
    const front = !f.detach && !f.wait;
    const cs = services.flatMap((s) => containersOf(x, p, [s.name]));
    const shown = cs.filter(
      (c) => !(f["no-attach"] || []).includes(c.service) && (!f.attach || f.attach.includes(c.service)),
    );
    const show = () => {
      const on = shown.filter((c) => c.startedAt);
      tell(x, on, { colon: !f["no-log-prefix"], times: f.timestamps, from: (c) => c.startedAt });
      for (const c of on)
        if (c.status === "exited" || c.status === "restarting")
          x.say(`${shortName(c)} exited with code ${c.exitCode}\n`);
    };
    if (front) {
      // in front the progress ends with "Created", and the logs follow
      ui.end();
      x.say(`Attaching to ${shown.map(shortName).sort().join(", ")}\n`);
    }
    try {
      launch(x, p, services, front ? { set() {}, end() {} } : ui);
    } catch (e) {
      if (front) show();
      throw e;
    }
    if (f.wait)
      for (const c of cs) {
        if (c.health && !c.health.none) healthy(x, c, ui, (text) => (ui.end(), oops(text)));
        else ui.set(`Container ${c.name}`, "Healthy");
      }
    ui.end();
    w.emit(
      `docker compose up (${p.name}): ${cs.map((c) => `${c.service}=${c.status}`).join(", ")}`,
      cs.every((c) => c.status === "running") ? "INFO" : "WARN",
    );
    if (!front) return 0;
    x.pass(1200);
    D.settle();
    show();
    const ended = cs.find((c) => c.status === "exited");
    if (ended && (f["abort-on-container-exit"] || f["exit-code-from"])) {
      x.err("Aborting on container exit...\n");
      const stops = board(x, "Stopping");
      for (const c of cs) stopOne(x, c, stops, f.timeout);
      stops.end();
      const of = f["exit-code-from"] ? cs.find((c) => c.service === f["exit-code-from"]) : null;
      return of ? of.exitCode : 0;
    }
    if (cs.every((c) => c.status === "exited")) return 0;
    if (!x.sh.job && x.sh.deadline === Infinity)
      x.err(
        IG.t(
          "\nℹ フォアグラウンド実行は保持できないため -d 相当で起動しました。ログは docker compose logs で確認できます。",
        ) + "\n",
      );
    x.sh.pass(Infinity);
    return 0;
  }
  function down(x) {
    const { f, D } = x;
    const p = load(x, { loose: true });
    const ui = board(x, "Running");
    const at = (c) => {
      const i = p.order.indexOf(c.service);
      return i < 0 ? ANY : i;
    };
    const mine = containersOf(x, p, x.pos, { runs: true }).filter((c) => {
      const s = p.services[c.service];
      return s ? x.pos.length || isOn(x, s) : f["remove-orphans"] || !p.files.length;
    });
    const left = orphansOf(x, p);
    if (left.length && !f["remove-orphans"] && p.files.length)
      warn(
        x,
        `Found orphan containers ([${left.map((c) => c.name).join(" ")}]) for this project. If you removed or renamed this service in your compose file, you can run this command with the --remove-orphans flag to clean it up.`,
      );
    let longest = 0;
    let did = 0;
    for (const c of mine.sort((a, b) => at(b) - at(a))) {
      const ms = /^(running|paused|restarting)$/.test(c.status) ? stopOne(x, c, ui, f.timeout) : 0;
      longest = Math.max(longest, ms);
      ui.set(`Container ${c.name}`, "Removing", { mark: "⠋" });
      D.remove(c, !!f.volumes);
      ui.set(`Container ${c.name}`, "Removed");
      did++;
    }
    x.pass(longest);
    if (!x.pos.length) {
      for (const n of Object.values(D.nets).filter((k) => (k.labels || {})[LABEL + "project"] === p.name)) {
        const row = `Network ${n.name}`;
        did++;
        if (D.membersOf(n.name).length) {
          ui.set(row, "Resource is still in use", { mark: "!" });
          continue;
        }
        ui.set(row, "Removing", { mark: "⠋" });
        D.removeNetwork(n.name);
        ui.set(row, "Removed", { seconds: 0.1 });
      }
      if (f.volumes)
        for (const v of Object.values(D.volumes).filter((k) => k.labels[LABEL + "project"] === p.name)) {
          const row = `Volume ${v.name}`;
          did++;
          if (D.volumeUsers(v.name).length) {
            ui.set(row, "Resource is still in use", { mark: "!" });
            continue;
          }
          ui.set(row, "Removing", { mark: "⠋" });
          D.removeVolume(v.name);
          ui.set(row, "Removed");
        }
      if (f.rmi)
        for (const s of Object.values(p.services)) {
          const img = (f.rmi === "all" || s.own) && D.findImage(s.image);
          if (!img || D.usersOf(img).length) continue;
          D.removeImage(img);
          ui.set(`Image ${img.ref}`, "Removed");
          did++;
        }
    }
    ui.end();
    if (!did) x.err(`Warning: No resource found to remove for project "${p.name}".\n`);
    else x.w.emit(`docker compose down (${p.name})`);
    return 0;
  }

  /* ================================================================ logs, ps and the like */
  const COLOURS = [36, 33, 32, 35, 34, 96, 93, 92, 95, 94];
  /** The lines of containers with the name of each in front, in the order they were printed. */
  function tell(x, cs, /** @type {any} */ { colon = true, times, from, to, tail, plain, one } = {}) {
    const w = Math.max(...cs.map((c) => shortName(c).length), 0) + 1;
    const live = !plain && !!(x.ctx.io.fd[1] && x.ctx.io.fd[1].term);
    const all = cs.flatMap((c, i) => {
      let lines = x.D.linesOf(c);
      const [a, b] = [from && from(c), to];
      lines = lines.filter((l) => (!a || l.at >= a) && (!b || l.at <= b));
      if (tail !== undefined) lines = tail ? lines.slice(-tail) : [];
      const name = `${shortName(c).padEnd(w)} | `;
      const head = !colon ? "" : live ? `\x1b[${COLOURS[i % COLOURS.length]}m${name}\x1b[0m` : name;
      return lines.map((l) => ({ at: l.at, err: l.err, text: `${head}${times ? cli.nano(l.at) + " " : ""}${l.text}` }));
    });
    all.sort((a, b) => a.at - b.at);
    // "logs" writes everything to the standard output, "up" keeps the two apart
    for (const l of all) (l.err && !one ? x.err : x.say)(l.text.endsWith("\n") ? l.text : l.text + "\n");
  }
  function logs(x) {
    const { f } = x;
    const p = load(x, { loose: true });
    const cs = containersOf(x, p, x.pos).filter((c) => !f.index || numberOf(c) === Number(f.index));
    const n = /^\d+$/.test(f.tail || "") ? Number(f.tail) : undefined;
    const from = f.since && cli.moment(x, f.since, "since");
    tell(x, cs, {
      colon: !f["no-log-prefix"],
      plain: f["no-color"],
      times: f.timestamps,
      from: () => from,
      to: f.until && cli.moment(x, f.until, "until"),
      tail: n,
      one: true,
    });
    if (!f.follow || !cs.some((c) => c.status === "running")) return 0;
    if (!x.sh.job && x.sh.deadline === Infinity)
      x.err(
        IG.t(
          "ℹ ここまでのログです。新しい行はもう一度実行すると出ます（本物の -f は Ctrl+C を押すまで待ち続けます）。\n",
        ),
      );
    x.sh.pass(Infinity);
    return 0;
  }
  function ps(x) {
    const { f } = x;
    const p = load(x, { loose: true });
    const state = [].concat(
      f.status || [],
      (f.filter || []).map((v) => v.replace(/^status=/, "")),
    );
    const known = ["paused", "restarting", "removing", "running", "dead", "created", "exited"];
    for (const s of state) if (!known.includes(s)) oops(`unknown status: ${s}`);
    const cs = containersOf(x, p, x.pos, { runs: true })
      .filter((c) =>
        state.length ? state.includes(c.status) : f.all || /^(running|paused|restarting)$/.test(c.status),
      )
      .sort((a, b) => (a.name < b.name ? -1 : 1));
    if (f.quiet) return x.say(cs.map((c) => c.id + "\n").join(""));
    if (f.services) return x.say([...new Set(cs.map((c) => c.service))].map((n) => n + "\n").join(""));
    const rows = cs.map((c) =>
      Object.assign(cli.containerRow(x, c, !!f["no-trunc"]), {
        Name: c.name,
        Service: c.service,
        Project: p.name,
        ExitCode: c.exitCode,
        Health: (x.D.healthOf(c) || {}).status || "",
        Publishers: c.ports.map((k) => ({
          URL: k.ip || "0.0.0.0",
          TargetPort: k.container,
          PublishedPort: k.host,
          Protocol: k.proto || "tcp",
        })),
      }),
    );
    return x.say(
      list({
        format: f.format,
        heads: {
          ID: "CONTAINER ID",
          Name: "NAME",
          Names: "NAMES",
          Image: "IMAGE",
          Command: "COMMAND",
          Service: "SERVICE",
          Project: "PROJECT",
          CreatedAt: "CREATED AT",
          RunningFor: "CREATED",
          State: "STATE",
          Status: "STATUS",
          Health: "HEALTH",
          ExitCode: "EXIT CODE",
          Ports: "PORTS",
          Networks: "NETWORKS",
          Mounts: "MOUNTS",
          Size: "SIZE",
          Labels: "LABELS",
        },
        usual: ["Name", "Image", "Command", "Service", "RunningFor", "Status", "Ports"],
        rows,
        kind: "Container",
      }),
    );
  }
  function ls(x) {
    const { f } = x;
    const projects = new Map();
    for (const c of x.D.containers) {
      const name = c.labels[LABEL + "project"];
      if (name && c.labels[LABEL + "oneoff"] !== "True") projects.set(name, (projects.get(name) || []).concat(c));
    }
    const rows = [...projects]
      .filter(([, cs]) => f.all || cs.some((c) => c.status === "running"))
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([name, cs]) => {
        const states = [...new Set(cs.map((c) => c.status))].sort();
        return {
          Name: name,
          Status: states.map((s) => `${s}(${cs.filter((c) => c.status === s).length})`).join(", "),
          ConfigFiles: cs[0].labels[LABEL + "project.config_files"],
        };
      });
    if (f.quiet) return x.say(rows.map((r) => r.Name + "\n").join(""));
    if (f.format === "json") return x.say(JSON.stringify(rows) + "\n");
    return x.say(
      cli.tabbed([["NAME", "STATUS", "CONFIG FILES"], ...rows.map((r) => [r.Name, r.Status, r.ConfigFiles])], 20),
    );
  }
  function images(x) {
    const p = load(x, { loose: true });
    const cs = containersOf(x, p, x.pos).sort((a, b) => (a.name < b.name ? -1 : 1));
    if (x.f.quiet) return x.say([...new Set(cs.map((c) => c.imageId.slice(0, 12)))].map((i) => i + "\n").join(""));
    const rows = cs.map((c) => {
      const at = c.imageRef.lastIndexOf(":");
      return [c.name, c.imageRef.slice(0, at), c.imageRef.slice(at + 1), c.imageId.slice(0, 12), c.meta.size || "0B"];
    });
    if (x.f.format === "json")
      return x.say(
        JSON.stringify(
          rows.map(([ContainerName, Repository, Tag, ID, Size]) => ({ ID, ContainerName, Repository, Tag, Size })),
        ) + "\n",
      );
    return x.say(cli.tabbed([["CONTAINER", "REPOSITORY", "TAG", "IMAGE ID", "SIZE"], ...rows], 20));
  }

  /* ---------------------------------------------------------------- start, stop, restart, rm, … */
  /** The same for every container of the services: rows on a board. fn(c, ui) returns how long it took, in ms. */
  function forAll(x, title, fn, /** @type {any} */ { which = () => true, none } = {}) {
    const p = load(x, { loose: true });
    const ui = board(x, title);
    const cs = containersOf(x, p, x.pos).filter(which);
    const at = (c) => p.order.indexOf(c.service);
    cs.sort((a, b) => (title === "Stopping" ? at(b) - at(a) : at(a) - at(b)));
    if (!cs.length) return none ? none(p) : 0;
    let longest = 0;
    for (const c of cs) longest = Math.max(longest, fn(c, ui) || 0);
    x.pass(longest);
    ui.end();
    x.w.emit(`docker compose ${x.verb} (${p.name}): ${cs.map((c) => `${c.service}=${c.status}`).join(", ")}`);
    return 0;
  }
  const isUp = (c) => /^(running|paused|restarting)$/.test(c.status);
  const begin = (x, c, ui) => {
    ui.set(`Container ${c.name}`, "Starting", { mark: "⠋" });
    const why = x.D.begin(c);
    if (why) {
      ui.end();
      oops(`Error response from daemon: ${why}`);
    }
    ui.set(`Container ${c.name}`, "Started", { seconds: 0.3 });
    return 300;
  };
  const stop = (x) =>
    forAll(x, "Stopping", (c, ui) => {
      if (isUp(c)) return stopOne(x, c, ui, x.f.timeout);
      ui.set(`Container ${c.name}`, "Stopped");
      return 0;
    });
  function start(x) {
    const p = load(x, { loose: true });
    const ui = board(x, "Running");
    const names = x.pos.length ? x.pos : [];
    const cs = containersOf(x, p, names);
    if (!cs.length) oops(`service "${names[0] || p.order[0] || p.name}" has no container to start`);
    const services = p.order.length ? chosen(x, p, names, { deps: false }) : [];
    if (services.length) launch(x, p, services, ui);
    else for (const c of cs) if (!isUp(c)) begin(x, c, ui);
    ui.end();
    x.w.emit(`docker compose start (${p.name}): ${cs.map((c) => `${c.service}=${c.status}`).join(", ")}`);
    return 0;
  }
  const restart = (x) =>
    forAll(
      x,
      "Restarting",
      (c, ui) => {
        ui.set(`Container ${c.name}`, "Restarting", { mark: "⠋" });
        const ms = isUp(c) ? x.D.stop(c, Number(x.f.timeout ?? c.stopTimeout ?? 10)) : 0;
        x.pass(ms);
        begin(x, c, ui);
        ui.set(`Container ${c.name}`, "Started", { seconds: ms / 1000 });
        return 300;
      },
      { none: (p) => oops(`no container found for project "${p.name}": not found`) },
    );
  const kill = (x) =>
    forAll(
      x,
      "Killing",
      (c, ui) => {
        ui.set(`Container ${c.name}`, "Killing", { mark: "⠋" });
        x.D.kill(c, x.f.signal || "KILL");
        ui.set(`Container ${c.name}`, "Killed", { seconds: 0.2 });
        return 200;
      },
      { which: isUp, none: (p) => x.err(`no container to kill: project "${p.name}"\n`) },
    );
  const pause = (x) =>
    forAll(
      x,
      "Pausing",
      (c, ui) => {
        c.status = "paused";
        ui.set(`Container ${c.name}`, "Paused");
      },
      { which: (c) => c.status === "running" },
    );
  const unpause = (x) =>
    forAll(
      x,
      "Unpausing",
      (c, ui) => {
        c.status = "running";
        ui.set(`Container ${c.name}`, "Unpaused");
      },
      { which: (c) => c.status === "paused" },
    );
  function rm(x) {
    const p = load(x, { loose: true });
    if (x.f.stop) forAll(x, "Stopping", (c, ui) => stopOne(x, c, ui), { which: isUp });
    const cs = containersOf(x, p, x.pos, { runs: true }).filter((c) => !isUp(c));
    if (!cs.length) return x.err("No stopped containers\n");
    return cli.confirm(
      x,
      "",
      () => {
        const ui = board(x, "Removing");
        for (const c of cs) {
          x.D.remove(c, !!x.f.volumes);
          ui.set(`Container ${c.name}`, "Removed");
        }
        ui.end();
        return 0;
      },
      `? Going to remove ${cs.map((c) => c.name).join(", ")} (y/N) `,
    );
  }

  /* ---------------------------------------------------------------- run, exec, cp, … */
  function run(x) {
    const { f, D, w } = x;
    const [name, ...argv] = x.pos;
    const p = load(x);
    const s = p.services[name] || oops(`no such service: ${name}`);
    const deps = f["no-deps"]
      ? []
      : chosen(
          x,
          p,
          Object.keys(s.deps).filter((d) => p.services[d]),
        );
    if (deps.length && Object.keys(s.deps).length) {
      const ui = board(x, "Creating");
      build(x, p, deps, ui, {});
      launch(x, p, deps, ui);
      waitFor(x, p, s, ui);
      ui.end();
    }
    const ui = board(x, "Running");
    const image = imageFor(x, p, s, ui, { build: f.build, pull: f.pull, quiet: f["quiet-pull"] });
    prepare(x, p, [s], ui);
    ui.end();
    const tty = !f["no-TTY"] && !f.detach && !!x.ctx.io.stdin.tty;
    const id = U.hex(`run${D.seq}${w.now()}`, 12);
    const once = Object.assign({}, s, {
      command: argv.length ? argv : f.entrypoint !== undefined ? [] : s.command,
      entrypoint: f.entrypoint !== undefined ? split(f.entrypoint) : s.entrypoint,
      env: Object.assign({}, s.env, pairs(f.env || [])),
      ports: (f["service-ports"] ? s.ports : []).concat(portsOf(x, name, f.publish)),
      mounts: s.mounts.concat(
        volumesOf(x, Object.assign({}, p, { dir: x.ctx.cwd }), name, f.volume).filter(
          (m) => !s.mounts.some((k) => k.target === m.target),
        ),
      ),
      restart: { name: "no", max: 0 },
      health: s.health,
      user: f.user || s.user,
      workdir: f.workdir || s.workdir,
    });
    const c = create(x, p, once, image, {
      name: f.name || `${p.name}-${name}-run-${id}`,
      number: 1,
      once: true,
      more: { tty, stdin: f.interactive !== false, autoRemove: !!f.rm, detached: !!f.detach },
    });
    const why = D.begin(c);
    w.emit(`docker compose run ${name} (${p.name}) → ${why ? "created" : c.status}`, why ? "WARN" : "INFO");
    if (why) {
      if (f.rm) D.remove(c);
      const word = (/exec: "([^"]*)"/.exec(why) || [])[1];
      const hint = word && c.inside ? c.inside.refusalHint(word, `docker compose run --rm ${name} sh`) : "";
      oops(`Error response from daemon: ${why}${hint ? `\nℹ ${hint}` : ""}`, cli.startCode(why));
    }
    if (f.detach) return x.say(c.id + "\n");
    return cli.watch(x, c, 0);
  }
  /** The same command of docker for a container of a service. */
  const pass = (x, fn, f, pos) => fn(Object.assign({}, x, { f, pos, list: (k) => f[k] || [] }));
  function exec(x) {
    const { f } = x;
    const [name, ...argv] = x.pos;
    const c = runningOne(x, load(x, { loose: true }), name, f.index);
    const more = { tty: !f["no-TTY"], interactive: f.interactive !== false };
    if (!more.tty && !x.ctx.hasStdin) more.interactive = false;
    return pass(x, cli.exec, Object.assign({}, f, more), [c.name, ...argv]);
  }
  function cp(x) {
    const p = load(x, { loose: true });
    const ui = board(x, "Copying");
    let box = null;
    const pos = x.pos.map((a) => {
      const [, name, path] = /^([^:/.][^:/]*):([\s\S]*)$/.exec(a) || [];
      if (!name) return a;
      const cs = containersOf(x, p, [name]);
      box =
        (x.f.index ? cs.find((c) => numberOf(c) === Number(x.f.index)) : cs[0]) ||
        oops(`no container found for service "${name}"`);
      return `${box.name}:${path}`;
    });
    if (!box) oops("unknown copy direction");
    const code = pass(x, cli.cp, Object.assign({}, x.f, { quiet: true }), pos);
    if (pos.every((a) => a !== "-")) ui.set(box.name, "", { text: `copy ${pos[0]} to ${pos[1]} Copied` });
    ui.end();
    return code;
  }
  function top(x) {
    const cs = containersOf(x, load(x, { loose: true }), x.pos).filter((c) => c.status === "running");
    for (const c of cs) x.say(`${c.name}\n${cli.tabbed(cli.processes(x, c), 5)}\n`);
    return 0;
  }
  function port(x) {
    const [name, inner] = x.pos;
    const c = runningOne(x, load(x, { loose: true }), name, x.f.index);
    const hit = c.ports.find((k) => k.container === Number(inner) && (k.proto || "tcp") === (x.f.protocol || "tcp"));
    return x.say(hit ? `${hit.ip || "0.0.0.0"}:${hit.host}\n` : ":0\n");
  }
  function pull(x) {
    const p = load(x);
    const ui = board(x, "Pulling");
    const seen = new Set();
    for (const s of chosen(x, p, x.pos, { deps: !!x.f["include-deps"] })) {
      if (s.build && s.own) {
        ui.set(s.name, "", { text: "Skipped - No image to be pulled" });
        continue;
      }
      if (seen.has(s.image)) ui.set(s.name, "", { text: "Skipped - Image is already being pulled" });
      else if (x.f["ignore-pull-failures"] && !x.w.pullImage(s.image, x.D.logins).ok)
        ui.set(s.name, "", { text: "Warning", mark: "!" });
      else pullImage(x, s, ui, { quiet: x.f.quiet });
      seen.add(s.image);
    }
    if (!x.f.quiet) ui.end();
    return 0;
  }
  function buildAll(x) {
    const { f } = x;
    const p = load(x);
    const services = chosen(x, p, x.pos, { deps: !!f["with-dependencies"] }).filter((s) => s.build);
    if (!services.length) {
      warn(x, "No services to build");
      return 0;
    }
    const ui = board(x, "Building");
    for (const s of services) {
      const r = buildImage(x, p, s, {
        noCache: f["no-cache"],
        quiet: f.quiet,
        progress: f.progress,
        args: pairs(f["build-arg"] || []),
      });
      ui.set(`Service ${s.name}`, "Built", { seconds: r.seconds });
      x.w.emit(`docker compose build (${p.name}) → ${s.image}`);
    }
    if (!f.quiet) ui.end();
    return 0;
  }
  function createAll(x) {
    const { f } = x;
    const p = load(x);
    const ui = board(x, "Creating");
    build(x, p, chosen(x, p, x.pos), ui, {
      build: f["no-build"] ? false : f.build,
      pull: f.pull,
      force: f["force-recreate"],
      keep: f["no-recreate"],
      scale: scaleOf(f.scale),
      orphans: f["remove-orphans"],
    });
    ui.end();
    return 0;
  }
  function scale(x) {
    const p = load(x);
    const wanted = scaleOf(x.pos);
    const ui = board(x, "Running");
    const services = chosen(x, p, Object.keys(wanted), { deps: !x.f["no-deps"] });
    build(x, p, services, ui, { scale: wanted, keep: true });
    launch(x, p, services, ui);
    ui.end();
    return 0;
  }
  function wait(x) {
    const p = load(x, { loose: true });
    const cs = containersOf(x, p, x.pos);
    if (!cs.length) oops(`no containers for project "${p.name}"`);
    const ms = Math.min(...cs.map((c) => (c.status === "running" ? c.startedAt + c.run.ms - x.w.now() : 0)));
    x.pass(ms);
    x.D.settle();
    const c = cs.find((k) => k.status !== "running") || cs[0];
    x.say(`container "${c.id}" exited with status code ${c.exitCode}\n`);
    return c.exitCode;
  }

  /* ---------------------------------------------------------------- config */
  /** The file as compose understands it: everything written out, keys in order. */
  function canonical(p, services) {
    const sorted = (o) => Object.fromEntries(Object.entries(o).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
    const some = (o) => (Object.keys(o || {}).length ? sorted(o) : undefined);
    const secs = (ms) =>
      ms ? `${Math.floor(ms / 60000) ? Math.floor(ms / 60000) + "m" : ""}${(ms % 60000) / 1000}s` : undefined;
    const one = (s) => {
      const raw = p.doc.services[s.name];
      const out = Object.assign({}, raw, {
        build: s.build && {
          context: s.build.context,
          dockerfile: s.build.dockerfile,
          args: some(s.build.args),
          target: s.build.target,
        },
        command: s.command,
        entrypoint: s.entrypoint,
        environment: some(s.env),
        env_file: undefined,
        depends_on: some(
          Object.fromEntries(
            Object.entries(s.deps).map(([d, o]) => [d, { condition: o.condition, required: o.required !== false }]),
          ),
        ),
        healthcheck:
          raw.healthcheck && s.health && !s.health.none
            ? {
                test: s.health.shell ? ["CMD-SHELL", s.health.test[2]] : ["CMD", ...s.health.test],
                timeout: raw.healthcheck.timeout && secs(s.health.timeout),
                interval: raw.healthcheck.interval && secs(s.health.interval),
                retries: raw.healthcheck.retries,
                start_period: secs(s.health.startPeriod),
              }
            : raw.healthcheck,
        labels: some(s.labels),
        networks: Object.keys(s.nets).length
          ? Object.fromEntries(Object.entries(s.nets).map(([n, o]) => [n, o && Object.keys(o).length ? o : null]))
          : undefined,
        ports: s.ports.length
          ? s.ports.map((k) => ({
              mode: "ingress",
              host_ip: k.ip,
              target: k.container,
              published: k.host ? String(k.host) : undefined,
              protocol: k.proto,
            }))
          : undefined,
        volumes: (raw.volumes || []).length
          ? s.mounts
              .filter((m) => m.type !== "tmpfs" && !/^\/run\/secrets\//.test(m.target))
              .map((m) => ({
                type: m.type,
                source: m.type === "bind" ? m.source : m.key || undefined,
                target: m.target,
                read_only: m.ro || undefined,
                [m.type]: m.type === "bind" ? { create_host_path: true } : {},
              }))
          : undefined,
        restart: raw.restart === undefined ? undefined : String(raw.restart === false ? "no" : raw.restart),
      });
      return sorted(Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined && v !== null)));
    };
    const parts = (all) =>
      some(
        Object.fromEntries(
          Object.entries(all).map(([k, v]) => {
            const { full, external, ...rest } = v;
            return [k, Object.assign({}, rest, { name: full }, external ? { external: true } : {})];
          }),
        ),
      );
    const used = Object.fromEntries(
      Object.entries(p.networks).filter(([k]) => k !== "default" || services.some((s) => "default" in s.nets)),
    );
    return {
      name: p.name,
      services: sorted(Object.fromEntries(services.map((s) => [s.name, one(s)]))),
      networks: parts(used),
      volumes: parts(p.volumes),
      secrets: p.doc.secrets,
      configs: p.doc.configs,
    };
  }
  function config(x) {
    const { f } = x;
    const p = load(x);
    const services = chosen(x, p, x.pos);
    const lines = (all) => x.say(all.map((l) => l + "\n").join(""));
    if (f.quiet) return 0;
    if (f.services) return lines(services.map((s) => s.name));
    if (f.images) return lines([...new Set(services.map((s) => s.image))]);
    if (f.volumes) return lines(Object.keys(p.volumes));
    if (f.profiles) return lines([...new Set(Object.values(p.services).flatMap((s) => s.profiles))].sort());
    if (f.hash)
      return lines(
        services
          .filter((s) => f.hash === "*" || f.hash.split(",").includes(s.name))
          .map((s) => `${s.name} ${hashOf(s)}`),
      );
    const doc = canonical(p, services);
    const text = f.format === "json" ? JSON.stringify(doc, null, 2) + "\n" : IG.yaml.stringify(doc, { deep: true });
    if (f.output) {
      x.ctx.vfs.write(x.ctx.resolve(f.output), text, { owner: x.ctx.user, group: x.ctx.host.primaryGroup(x.ctx.user) });
      return 0;
    }
    return x.say(text);
  }

  /* ================================================================ the commands, with the lines of their --help */
  const ALL = [];
  /** use: what stands after the options; count: how many words it takes; more: {stops, alone} */
  function add(name, use, about, count, options, fn, more) {
    const lines = optionsOf(`${options}\n--dry-run  Execute command in dry run mode`);
    lines.sort((a, b) => (a.long.toLowerCase() < b.long.toLowerCase() ? -1 : 1));
    ALL.push(Object.assign({ name, use: `[OPTIONS]${use ? " " + use : ""}`, about, count, options: lines, fn }, more));
  }
  const TIME = "-t, --timeout int  Specify a shutdown timeout in seconds";
  const INDEX = "--index int  Index of the container if service has multiple replicas";
  const SOME = "[SERVICE...]";
  add(
    "attach",
    "SERVICE",
    "Attach local standard input, output, and error streams to a service's running container",
    [1, 1],
    `--detach-keys string  Override the key sequence for detaching from a container.\n${INDEX}\n--no-stdin  Do not attach STDIN\n--sig-proxy  Proxy all received signals to the process (default true)`,
    (x) => pass(x, cli.attach, {}, [runningOne(x, load(x, { loose: true }), x.pos[0], x.f.index).name]),
  );
  add(
    "build",
    SOME,
    "Build or rebuild services",
    [0, ANY],
    `--build-arg stringArray  Set build-time variables for services
--builder string  Set builder to use
-m, --memory bytes  Set memory limit for the build container. Not supported by BuildKit.
--no-cache  Do not use cache when building the image
--progress string  Set type of ui output (auto, tty, plain, json, quiet)
--pull  Always attempt to pull a newer version of the image
--push  Push service images
-q, --quiet  Don't print anything to STDOUT
--ssh string  Set SSH authentications used when building service images. (use 'default' for using your default SSH Agent)
--with-dependencies  Also build dependencies (transitively)`,
    buildAll,
  );
  add(
    "config",
    SOME,
    "Parse, resolve and render compose file in canonical format",
    [0, ANY],
    `--environment  Print environment used for interpolation.
--format string  Format the output. Values: [yaml | json] (default "yaml")
--hash string  Print the service config hash, one per line.
--images  Print the image names, one per line.
--no-consistency  Don't check model consistency - warning: may produce invalid Compose output
--no-interpolate  Don't interpolate environment variables
--no-normalize  Don't normalize compose model
--no-path-resolution  Don't resolve file paths
-o, --output string  Save to file (default to stdout)
--profiles  Print the profile names, one per line.
-q, --quiet  Only validate the configuration, don't print anything
--resolve-image-digests  Pin image tags to digests
--services  Print the service names, one per line.
--variables  Print model variables and default values.
--volumes  Print the volume names, one per line.`,
    config,
    { alone: true },
  );
  add(
    "cp",
    "SERVICE:SRC_PATH DEST_PATH|-\n\tdocker compose cp [OPTIONS] SRC_PATH|- SERVICE:DEST_PATH",
    "Copy files/folders between a service container and the local filesystem",
    [2, 2],
    `--all  Include containers created by the run command
-a, --archive  Archive mode (copy all uid/gid information)
-L, --follow-link  Always follow symbol link in SRC_PATH
${INDEX}`,
    cp,
  );
  add(
    "create",
    SOME,
    "Creates containers for a service",
    [0, ANY],
    `--build  Build images before starting containers
--force-recreate  Recreate containers even if their configuration and image haven't changed
--no-build  Don't build an image, even if it's policy
--no-recreate  If containers already exist, don't recreate them. Incompatible with --force-recreate.
--pull string  Pull image before running ("always"|"missing"|"never"|"build") (default "policy")
--quiet-pull  Pull without printing progress information
--remove-orphans  Remove containers for services not defined in the Compose file
--scale scale  Scale SERVICE to NUM instances. Overrides the \`scale\` setting in the Compose file if present.`,
    createAll,
  );
  add(
    "down",
    "[SERVICES]",
    "Stop and remove containers, networks",
    [0, ANY],
    `--remove-orphans  Remove containers for services not defined in the Compose file
--rmi string  Remove images used by services. "local" remove only images that don't have a custom tag ("local"|"all")
${TIME}
-v, --volumes  Remove named volumes declared in the "volumes" section of the Compose file and anonymous volumes attached to containers`,
    down,
  );
  add(
    "events",
    SOME,
    "Receive real time events from containers",
    [0, ANY],
    "--json  Output events as a stream of json objects",
    (x) =>
      pass(
        x,
        cli.events,
        { filter: containersOf(x, load(x, { loose: true }), x.pos).map((c) => `container=${c.name}`) },
        [],
      ),
  );
  add(
    "exec",
    "SERVICE COMMAND [ARGS...]",
    "Execute a command in a running container",
    [2, ANY],
    `-d, --detach  Detached mode: Run command in the background
-e, --env stringArray  Set environment variables
${INDEX}
-i, --interactive  Keep STDIN open even if not attached. (default true)
-T, --no-TTY  Disable pseudo-TTY allocation. By default \`docker compose exec\` allocates a TTY.
--privileged  Give extended privileges to the process
-u, --user string  Run the command as this user
-w, --workdir string  Path to workdir directory for this command`,
    exec,
    { stops: true },
  );
  add(
    "images",
    SOME,
    "List images used by the created containers",
    [0, ANY],
    '--format string  Format the output. Values: [table | json] (default "table")\n-q, --quiet  Only display IDs',
    images,
  );
  add(
    "kill",
    SOME,
    "Force stop service containers",
    [0, ANY],
    '--remove-orphans  Remove containers for services not defined in the Compose file\n-s, --signal string  SIGNAL to send to the container (default "SIGKILL")',
    kill,
  );
  add(
    "logs",
    SOME,
    "View output from containers",
    [0, ANY],
    `-f, --follow  Follow log output
${INDEX.replace("Index", "index")}
--no-color  Produce monochrome output
--no-log-prefix  Don't print prefix in logs
--since string  Show logs since timestamp (e.g. 2013-01-02T13:23:37Z) or relative (e.g. 42m for 42 minutes)
-n, --tail string  Number of lines to show from the end of the logs for each container (default "all")
-t, --timestamps  Show timestamps
--until string  Show logs before a timestamp (e.g. 2013-01-02T13:23:37Z) or relative (e.g. 42m for 42 minutes)`,
    logs,
  );
  add(
    "ls",
    "",
    "List running compose projects",
    [0, 0],
    `-a, --all  Show all stopped Compose projects
--filter filter  Filter output based on conditions provided
--format string  Format the output. Values: [table | json] (default "table")
-q, --quiet  Only display project names`,
    ls,
  );
  add("pause", SOME, "Pause services", [0, ANY], "", pause);
  add(
    "port",
    "SERVICE PRIVATE_PORT",
    "Print the public port for a port binding",
    [2, 2],
    `${INDEX}\n--protocol string  tcp or udp (default "tcp")`,
    port,
  );
  add(
    "ps",
    SOME,
    "List containers",
    [0, ANY],
    `-a, --all  Show all stopped containers (including those created by the run command)
--filter filter  Filter services by a property (supported filters: status)
--format string  Format output using a custom template:
'table':            Print output in table format with column headers (default)
'table TEMPLATE':   Print output in table format using the given Go template
'json':             Print in JSON format
'TEMPLATE':         Print output using the given Go template.
Refer to https://docs.docker.com/go/formatting/ for more information about formatting output with templates
--no-trunc  Don't truncate output
--orphans  Include orphaned services (not declared by project) (default true)
-q, --quiet  Only display IDs
--services  Display services
--status stringArray  Filter services by status. Values: [paused | restarting | removing | running | dead | created | exited]`,
    ps,
  );
  add(
    "pull",
    SOME,
    "Pull service images",
    [0, ANY],
    `--ignore-buildable  Ignore images that can be built
--ignore-pull-failures  Pull what it can and ignores images with pull failures
--include-deps  Also pull services declared as dependencies
--policy string  Apply pull policy ("missing"|"always")
-q, --quiet  Pull without printing progress information`,
    pull,
  );
  add(
    "push",
    SOME,
    "Push service images",
    [0, ANY],
    `--ignore-push-failures  Push what it can and ignores images with push failures
--include-deps  Also push images of services declared as dependencies
-q, --quiet  Push without printing progress information`,
    (x) => {
      for (const s of chosen(x, load(x), x.pos, { deps: false })) if (s.build) pass(x, cli.push, x.f, [s.image]);
      return 0;
    },
  );
  add(
    "restart",
    SOME,
    "Restart service containers",
    [0, ANY],
    `--no-deps  Don't restart dependent services.\n${TIME}`,
    restart,
  );
  add(
    "rm",
    SOME,
    "Removes stopped service containers",
    [0, ANY],
    `-f, --force  Don't ask to confirm removal
-s, --stop  Stop the containers, if required, before removing
-v, --volumes  Remove any anonymous volumes attached to containers`,
    rm,
  );
  add(
    "run",
    "SERVICE [COMMAND] [ARGS...]",
    "Run a one-off command on a service",
    [1, ANY],
    `--build  Build image before starting container
--cap-add list  Add Linux capabilities
--cap-drop list  Drop Linux capabilities
-d, --detach  Run container in background and print container ID
--entrypoint string  Override the entrypoint of the image
-e, --env stringArray  Set environment variables
-i, --interactive  Keep STDIN open even if not attached (default true)
-l, --label stringArray  Add or override a label
--name string  Assign a name to the container
-T, --no-TTY  Disable pseudo-TTY allocation (default: auto-detected)
--no-deps  Don't start linked services
-p, --publish stringArray  Publish a container's port(s) to the host
--pull string  Pull image before running ("always"|"missing"|"never") (default "policy")
--quiet-pull  Pull without printing progress information
--remove-orphans  Remove containers for services not defined in the Compose file
--rm  Automatically remove the container when it exits
-P, --service-ports  Run command with all service's ports enabled and mapped to the host
--use-aliases  Use the service's network useAliases in the network(s) the container connects to
-u, --user string  Run as specified username or uid
-v, --volume stringArray  Bind mount a volume
-w, --workdir string  Working directory inside the container`,
    run,
    { stops: true },
  );
  add("scale", "[SERVICE=REPLICAS...]", "Scale services", [1, ANY], "--no-deps  Don't start linked services", scale);
  add("start", SOME, "Start services", [0, ANY], "", start);
  add(
    "stats",
    "[SERVICE]",
    "Display a live stream of container(s) resource usage statistics",
    [0, 1],
    `-a, --all  Show all containers (default shows just running)
--format string  Format output using a custom template
--no-stream  Disable streaming stats and only pull the first result
--no-trunc  Do not truncate output`,
    (x) => {
      const cs = containersOf(x, load(x, { loose: true }), x.pos).filter((c) => x.f.all || c.status === "running");
      return cs.length
        ? pass(
            x,
            cli.stats,
            x.f,
            cs.map((c) => c.name),
          )
        : 0;
    },
  );
  add("stop", SOME, "Stop services", [0, ANY], TIME, stop);
  add("top", "[SERVICES...]", "Display the running processes", [0, ANY], "", top);
  add("unpause", SOME, "Unpause services", [0, ANY], "", unpause);
  add(
    "up",
    SOME,
    "Create and start containers",
    [0, ANY],
    `--abort-on-container-exit  Stops all containers if any container was stopped. Incompatible with -d
--abort-on-container-failure  Stops all containers if any container exited with failure. Incompatible with -d
--always-recreate-deps  Recreate dependent containers. Incompatible with --no-recreate.
--attach stringArray  Restrict attaching to the specified services. Incompatible with --attach-dependencies.
--attach-dependencies  Automatically attach to log output of dependent services
--build  Build images before starting containers
-d, --detach  Detached mode: Run containers in the background
--exit-code-from string  Return the exit code of the selected service container. Implies --abort-on-container-exit
--force-recreate  Recreate containers even if their configuration and image haven't changed
--menu  Enable interactive shortcuts when running attached. Incompatible with --detach. Can also be enable/disable by setting COMPOSE_MENU environment var.
--no-attach stringArray  Do not attach (stream logs) to the specified services
--no-build  Don't build an image, even if it's policy
--no-color  Produce monochrome output
--no-deps  Don't start linked services
--no-log-prefix  Don't print prefix in logs
--no-recreate  If containers already exist, don't recreate them. Incompatible with --force-recreate.
--no-start  Don't start the services after creating them
--pull string  Pull image before running ("always"|"missing"|"never") (default "policy")
--quiet-pull  Pull without printing progress information
--remove-orphans  Remove containers for services not defined in the Compose file
-V, --renew-anon-volumes  Recreate anonymous volumes instead of retrieving data from the previous containers
--scale scale  Scale SERVICE to NUM instances. Overrides the \`scale\` setting in the Compose file if present.
-t, --timeout int  Use this timeout in seconds for container shutdown when attached or when containers are already running
--timestamps  Show timestamps
--wait  Wait for services to be running|healthy. Implies detached mode.
--wait-timeout int  Maximum duration to wait for the project to be running|healthy
-w, --watch  Watch source code and rebuild/refresh containers when files are updated.`,
    up,
  );
  add(
    "version",
    "",
    "Show the Docker Compose version information",
    [0, 0],
    `-f, --format string  Format the output. Values: [pretty | json]. (Default: pretty)
--short  Shows only Compose's version number`,
    (x) =>
      x.say(
        x.f.short
          ? `${VERSION}\n`
          : x.f.format === "json"
            ? `{"version":"v${VERSION}"}\n`
            : `Docker Compose version v${VERSION}\n`,
      ),
    { alone: true },
  );
  add(
    "wait",
    "SERVICE [SERVICE...]",
    "Block until containers of all (or specified) services stop.",
    [1, ANY],
    "--down-project  Drops project when the first container stops",
    wait,
  );
  add(
    "watch",
    SOME,
    "Watch build context for service and rebuild/refresh containers when files are updated",
    [0, ANY],
    `--no-up  Do not build & start services before watching
--prune  Prune dangling images on rebuild
--quiet  hide build output`,
    (x) => {
      x.err(IG.t("ℹ docker {0} はこのシミュレータでは未対応です。\n", { 0: "compose watch" }));
      return 1;
    },
  );

  const GLOBAL = optionsOf(`--all-resources  Include all resources, even those not used by services
--ansi string  Control when to print ANSI control characters ("never"|"always"|"auto") (default "auto")
--compatibility  Run compose in backward compatibility mode
--dry-run  Execute command in dry run mode
--env-file stringArray  Specify an alternate environment file
-f, --file stringArray  Compose configuration files
--parallel int  Control max parallelism, -1 for unlimited (default -1)
--profile stringArray  Specify a profile to enable
--progress string  Set type of progress output (auto, tty, plain, json, quiet) (default "auto")
--project-directory string  Specify an alternate working directory
(default: the path of the, first specified, Compose file)
-p, --project-name string  Project name`);
  const mainHelp = (path) =>
    `\nUsage:  ${path} [OPTIONS] COMMAND\n\nDefine and run multi-container applications with Docker\n\nOptions:\n${optionLines(GLOBAL)}\n\nCommands:\n${ALL.map((c) => `  ${c.name.padEnd(11)} ${c.about}\n`).join("")}\nRun '${path} COMMAND --help' for more information on a command.\n`;

  /** docker compose …, docker-compose …: argv is what stands behind it. */
  IG.compose = (argv, ctx, path) => {
    const x = cli.callOf(ctx, path, "");
    const top = {
      path,
      options: GLOBAL.concat({ short: "v", long: "version", text: "" }),
      stops: true,
      wrong: BAD_OPTION,
    };
    try {
      const { f, pos } = cli.parse(top, argv);
      if (f.version) return { code: x.say(`Docker Compose version v${VERSION}\n`) };
      if (f.help || !pos.length || (pos[0] === "help" && pos.length === 1)) return { code: x.say(mainHelp(path)) };
      const [word, ...rest] = pos[0] === "help" ? [pos[1], "--help"] : pos;
      const c = ALL.find((k) => k.name === word);
      if (!c) {
        x.say(mainHelp(path));
        oops(
          `unknown docker command: "compose ${word}"${near(
            word,
            ALL.map((k) => k.name),
          )}`,
          BAD_OPTION,
        );
      }
      Object.assign(x, { all: f, path: `${path} ${word}`, verb: word });
      const spec = Object.assign({}, c, {
        path: x.path,
        wrong: BAD_OPTION,
        fn(call) {
          if (call.f["dry-run"] || f["dry-run"]) {
            x.err(IG.t("ℹ docker {0} はこのシミュレータでは未対応です。\n", { 0: "compose --dry-run" }));
            return 1;
          }
          return c.fn(call);
        },
      });
      return cli.execute(x, spec, rest);
    } catch (e) {
      if (!(e instanceof cli.Stop)) throw e;
      x.err(e.message + "\n");
      return { code: e.code };
    }
  };
  IG.commands["docker-compose"] = (argv, ctx) => IG.compose(argv, ctx, "docker-compose");
  /** For the Tab key: the commands, and the services of the compose file in this folder. */
  IG.composeVerbs = ALL.map((c) => c.name);
  IG.composeCommand = (name) => ALL.find((c) => c.name === name);
  IG.composeServices = (ctx) => {
    const x = Object.assign(cli.callOf(ctx, "docker compose", ""), { all: {}, quiet: true, err: () => 0 });
    try {
      return Object.keys(load(x).services);
    } catch (e) {
      if (e instanceof cli.Stop) return [];
      throw e;
    }
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
