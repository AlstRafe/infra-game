/* docker build: reads a Dockerfile the way BuildKit does (stages, ARG, heredocs, .dockerignore, the cache, the checks)
 * and runs its steps in a small host of its own (sim/inside.js), so an image has what its steps have made. The result is
 * a list of steps with their output (cmd/docker.js writes it) and the image, or the error with its place in the file. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const { VFS } = IG;
  const OPS =
    "FROM RUN CMD COPY ADD WORKDIR ENV EXPOSE USER ENTRYPOINT ARG LABEL HEALTHCHECK VOLUME SHELL STOPSIGNAL ONBUILD MAINTAINER".split(
      " ",
    );
  const LAYERS = /^(RUN|COPY|ADD|WORKDIR)$/; // the steps that the output counts

  class BuildError extends Error {
    /** o: {ins (the instruction), step (the step it broke), short (no place in the file)} */
    constructor(message, o = {}) {
      super(message);
      Object.assign(this, o);
    }
  }

  /* ---------------------------------------------------------------- the file */
  /** [{op, arg, flags, docs (heredocs), line, end, raw, word}] */
  function parse(text) {
    const lines = text.split("\n").map((l) => l.replace(/\r$/, ""));
    const out = [];
    const notes = [];
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*(#|$)/.test(lines[i])) continue;
      const line = i + 1;
      let buf = "";
      let gap = 0;
      for (; i < lines.length; i++) {
        if (buf && /^\s*#/.test(lines[i])) continue;
        if (buf && !lines[i].trim()) {
          gap = gap || i + 1;
          continue;
        }
        if (/\\\s*$/.test(lines[i])) buf += lines[i].replace(/\\\s*$/, "") + (i + 1 < lines.length ? "\n" : "");
        else {
          buf += lines[i];
          break;
        }
      }
      if (gap) notes.push([`NoEmptyContinuation: Empty continuation line (line ${gap})`]);
      const m = /^\s*(\S+)\s*([\s\S]*)$/.exec(buf);
      const word = m[1];
      const op = word.toUpperCase();
      const ins = { op, word, line, end: i + 1, arg: m[2].trim(), flags: [], docs: [] };
      if (!OPS.includes(op)) {
        const near = OPS.map((o) => [U.distance(op, o), o]).sort((a, b) => a[0] - b[0])[0];
        throw new BuildError(
          `dockerfile parse error on line ${line}: unknown instruction: ${word}${near[0] <= 2 ? ` (did you mean ${near[1]}?)` : ""}`,
          { ins },
        );
      }
      if (!ins.arg && op !== "RUN")
        throw new BuildError(
          `dockerfile parse error on line ${line}: ${op} requires ${/^(FROM|WORKDIR|USER|STOPSIGNAL|MAINTAINER)$/.test(op) ? `${op === "FROM" ? "either one or three arguments" : "exactly one argument"}` : `at least ${/^(COPY|ADD)$/.test(op) ? "two arguments, but only one was provided. Destination could not be determined" : "one argument"}`}`,
          { ins },
        );
      // --from=…, --chown=…, --mount=…
      for (let f; (f = /^--[a-z]+[^\s]*\s*/.exec(ins.arg)) && /^(COPY|ADD|FROM|RUN|HEALTHCHECK)$/.test(op);) {
        ins.flags.push(f[0].trim());
        ins.arg = ins.arg.slice(f[0].length);
      }
      // RUN <<EOF … EOF
      if (/^(RUN|COPY|ADD)$/.test(op))
        for (const [, dash, quote, name] of ins.arg.matchAll(/<<(-?)(["']?)([A-Za-z_]\w*)\2/g)) {
          const body = [];
          for (i++; i < lines.length && (dash ? lines[i].replace(/^\t+/, "") : lines[i]) !== name; i++)
            body.push(dash ? lines[i].replace(/^\t+/, "") : lines[i]);
          if (i >= lines.length)
            throw new BuildError(`dockerfile parse error on line ${line}: unterminated heredoc`, { ins });
          ins.docs.push({ name, text: body.map((l) => l + "\n").join(""), raw: !!quote });
          ins.end = i + 1;
        }
      ins.raw = `${op} ${ins.flags.concat(ins.arg).join(" ")}`.replace(/\s*\n\s*/g, " ").trim();
      out.push(ins);
    }
    return { list: out, notes: notes.map(([n]) => n) };
  }
  const json = (arg) => {
    if (!/^\[/.test(arg)) return null;
    try {
      const v = JSON.parse(arg);
      return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : null;
    } catch (e) {
      return null;
    }
  };
  // $NAME, ${NAME}, ${NAME:-or}, ${NAME:+alt}
  function expand(text, vars, lost) {
    return text.replace(/\\\$|\$(\w+)|\$\{(\w+)(?::?([-+])([^}]*))?\}/g, (m, a, b, kind, alt) => {
      if (m === "\\$") return "$";
      const v = vars[a || b];
      if (kind === "-") return v ? v : alt;
      if (kind === "+") return v ? alt : "";
      if (v === undefined && lost) lost.push(a || b);
      return v === undefined ? "" : v;
    });
  }
  // KEY=value "KEY 2"=value; the old form: KEY the rest
  function pairs(arg) {
    const text = arg.replace(/\n/g, " ");
    if (!/^("[^"]*"|'[^']*'|[^\s=])+=/.test(text)) {
      const [, k, v] = /^(\S+)\s*([\s\S]*)$/.exec(text) || [];
      return { legacy: true, list: [[k, v.replace(/^"([^"]*)"$/, "$1")]] };
    }
    const list = [];
    for (const m of text.matchAll(
      /((?:"[^"]*"|'[^']*'|[^\s=])+)(?:=((?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s"'\\])*))?/g,
    )) {
      const bare = (s) =>
        String(s || "").replace(/"((?:\\.|[^"\\])*)"|'([^']*)'|\\(.)/g, (x, d, q, c) =>
          d !== undefined ? d.replace(/\\(["\\$])/g, "$1") : q !== undefined ? q : c,
        );
      list.push([bare(m[1]), bare(m[2]), m[2] === undefined]);
    }
    return { list };
  }
  const ms = (t) => {
    let n = 0;
    for (const [, v, u] of String(t).matchAll(/([\d.]+)(ms|s|m|h)/g))
      n += Number(v) * { ms: 1, s: 1000, m: 60e3, h: 3600e3 }[u];
    return n;
  };

  /* ---------------------------------------------------------------- .dockerignore */
  function ignoring(text) {
    const rules = (text || "")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"))
      .map((l) => {
        const not = l.startsWith("!");
        const pat = l
          .replace(/^!/, "")
          .replace(/^\/|\/$/g, "")
          .replace(/^\.\//, "");
        const re = pat
          .replace(/[.+^${}()|\\]/g, "\\$&")
          .replace(/\*\*\/?/g, "\u0001")
          .replace(/\*/g, "[^/]*")
          .replace(/\?/g, "[^/]")
          .replace(/\u0001/g, "(?:.*/)?")
          .replace(/\(\?:\.\*\/\)\?$/, ".*");
        return { not, re: new RegExp(`^${re}(/.*)?$`) };
      });
    return (path) => rules.reduce((off, r) => (r.re.test(path) ? !r.not : off), false);
  }

  /* ---------------------------------------------------------------- the build */
  /* o: {dir, vfs (of the host), file (path of the Dockerfile) or text, name (as the user wrote the file), tags, args,
   * target, noCache, labels, user}. Returns {steps, warnings, image} or {steps, error, place}. */
  function build(D, o) {
    const w = D.world;
    const name = o.name || "Dockerfile";
    const steps = [];
    const step = (title, seconds, more = {}) => {
      /** @type {any} */
      const s = Object.assign({ title, seconds, sub: [], log: [] }, more);
      steps.push(s);
      return s;
    };
    const text = o.text !== undefined ? o.text : o.vfs.read(o.file);
    const lines = (text || "").split("\n");
    const fail = (e) => {
      const ins = e.ins;
      return {
        steps,
        error: e.message,
        place: ins &&
          !e.short && {
            file: name,
            line: ins.line,
            rows: lines
              .map((l, i) => ({ n: i + 1, text: l, bad: i + 1 >= ins.line && i + 1 <= ins.end }))
              .filter((r) => r.n >= ins.line - 2 && r.n <= ins.end + 2),
          },
      };
    };
    const load = step(`[internal] load build definition from ${VFS.base(name)}`, 0);
    if (text === undefined) {
      load.sub.push(["transferring dockerfile: 2B", 0]);
      return fail(new BuildError(`failed to read dockerfile: open ${name}: no such file or directory`));
    }
    load.sub.push([`transferring dockerfile: ${IG.docker.size(text.length + 32)}`, 0]);
    try {
      return run();
    } catch (e) {
      if (!(e instanceof BuildError)) throw e;
      return fail(e);
    }

    function run() {
      const { list, notes } = parse(text);
      if (!list.length) throw new BuildError("file with no instructions");
      const warnings = notes.slice();
      const warn = (rule, what, ins) => {
        const line = `${rule}: ${what} (line ${ins.line})`;
        if (!warnings.includes(line)) warnings.push(line);
      };
      const upper = list.filter((x) => x.word === x.op).length * 2 >= list.length;
      for (const x of list)
        if (x.word !== (upper ? x.op : x.op.toLowerCase()))
          warn(
            "ConsistentInstructionCasing",
            `Command '${x.word}' should match the case of the command majority (${upper ? "uppercase" : "lowercase"})`,
            x,
          );
      const first = list.find((x) => x.op !== "ARG");
      if (!first || first.op !== "FROM")
        throw new BuildError(first ? "no build stage in current context" : "no stages to build", {
          ins: first || list[0],
        });

      // stages
      const globals = {};
      const stages = [];
      for (const x of list) {
        if (x.op === "FROM") {
          const m = /^(\S+)(?:\s+(as)\s+(\S+))?$/i.exec(expand(x.arg, Object.assign({}, globals)));
          if (!m)
            throw new BuildError(
              `dockerfile parse error on line ${x.line}: FROM requires either one or three arguments`,
              {
                ins: x,
              },
            );
          if (m[2] && (m[2] === m[2].toUpperCase()) !== (x.word === x.word.toUpperCase()))
            warn("FromAsCasing", `'${m[2]}' and '${x.word}' keywords' casing do not match`, x);
          if (m[3] && m[3] !== m[3].toLowerCase())
            warn("StageNameCasing", `Stage name '${m[3]}' should be lowercase`, x);
          stages.push({ from: m[1], name: m[3] ? m[3].toLowerCase() : null, ins: x, list: [], n: stages.length });
        } else if (!stages.length) {
          for (const [k, v, none] of pairs(x.arg).list)
            globals[k] = o.args && k in o.args ? o.args[k] : none ? undefined : expand(v, globals);
        } else stages[stages.length - 1].list.push(x);
      }
      const find = (ref) => stages.find((s) => s.name === String(ref).toLowerCase() || String(s.n) === ref);
      const target = o.target ? find(o.target) : stages[stages.length - 1];
      if (!target) throw new BuildError(`target stage "${o.target}" could not be found`);
      // BuildKit builds only the stages that the target needs
      const needed = new Set();
      const need = (s) => {
        if (needed.has(s)) return;
        needed.add(s);
        const base = stages.slice(0, s.n).find((x) => x.name === s.from.toLowerCase());
        if (base) need(base);
        for (const x of s.list)
          for (const f of x.flags) {
            const ref = (/^--from=(.+)$/.exec(f) || [])[1] || (/^--mount=.*\bfrom=([^,]+)/.exec(f) || [])[1];
            if (ref && find(ref) && find(ref) !== s) need(find(ref));
          }
      };
      need(target);

      // base images
      const bases = {};
      const lookup = (ref, ins) => {
        const p = IG.images.parse(ref);
        const full = p.host ? p.full : `docker.io/${p.name.includes("/") ? "" : "library/"}${p.short}`;
        if (bases[full]) return bases[full];
        const own = D.findImage(ref);
        const s = step(`[internal] load metadata for ${full}`, own ? 0 : 1.3);
        const got = own ? { ok: true, meta: own.meta } : w.pullImage(ref, D.logins);
        if (!got.ok) {
          s.failed = true;
          const known = IG.images.known(w, ref);
          throw new BuildError(
            `${ref}: failed to resolve source metadata for ${full}: ${got.reason === "notfound" ? (known ? `${full}: not found` : p.host ? got.error.replace(/^failed to resolve[^:]*": /, "") : "pull access denied, repository does not exist or may require authorization: server message: insufficient_scope: authorization failed") : got.error}`,
            { ins, step: s },
          );
        }
        return (bases[full] = {
          meta: got.meta,
          full,
          digest: IG.images.digest(ref),
          ref: own ? own.ref : p.host ? p.full : p.short,
        });
      };
      for (const s of stages.filter((x) => needed.has(x))) {
        const from = s.from.toLowerCase();
        if (from !== "scratch" && !stages.slice(0, s.n).some((x) => x.name === from)) s.base = lookup(s.from, s.ins);
      }
      const ignoreText = o.vfs && o.dir ? o.vfs.read(`${o.dir === "/" ? "" : o.dir}/.dockerignore`) : undefined;
      step("[internal] load .dockerignore", 0).sub.push([
        `transferring context: ${IG.docker.size(ignoreText ? ignoreText.length + 32 : 2)}`,
        0,
      ]);
      const ignored = ignoring(ignoreText);
      const context = { step: null, bytes: 0 };
      const many = needed.size > 1;
      for (const s of stages.filter((x) => needed.has(x))) stage(s);
      const image = finish(target);
      return { steps, warnings, image };

      /* ------------------------------------------------ one stage */
      function stage(s) {
        const parent = s.base
          ? s.base.meta
          : (stages.find((x) => x.name === s.from.toLowerCase()) || { meta: null }).meta;
        const meta = (s.meta = parent
          ? U.clone(parent)
          : { kind: "tool", os: "scratch", size: "0B", vulns: { critical: 0, high: 0, medium: 0, low: 0 } });
        meta.os = IG.inside.systemOf(meta);
        meta.prog = IG.inside.programName(meta);
        const conf = IG.inside.config(meta);
        s.env = Object.assign({}, meta.env);
        s.path = conf.env;
        s.args = {};
        s.workdir = conf.workdir;
        s.user = conf.user;
        s.history = [];
        s.added = 0;
        s.key = U.hex(JSON.stringify([s.base ? s.base.digest + s.base.ref : s.from, parent && parent.buildSeed]), 16);
        s.box = new IG.Inside(w, {
          name: "buildkitsandbox",
          container: null,
          ip: "10.0.1.20",
          image: { ref: s.from, meta },
          env: conf.env,
          hosts: [["127.0.0.1", "buildkitsandbox"]],
          resolv: "nameserver 10.0.0.2\nsearch lab.local\n",
          created: w.now(),
          on: D.host,
        });
        for (const t of meta.onbuild || [])
          s.list.unshift(Object.assign(parse(t).list[0], { line: s.ins.line, end: s.ins.line }));
        delete meta.onbuild;
        const total = 1 + s.list.filter((x) => LAYERS.test(x.op)).length;
        const label = (n) => (many ? `[${s.name || "stage-" + s.n}${n ? ` ${n}/${total}` : ""}]` : `[${n}/${total}]`);
        if (s.base) {
          const known = D.cache.has(s.base.digest);
          D.cache.add(s.base.digest);
          const f = step(`${label(1)} FROM ${s.base.full}@${s.base.digest}`, known ? 0 : 2.8, { cached: known });
          if (!known)
            f.sub.push(
              [`resolve ${s.base.full}@${s.base.digest}`, 0],
              [`extracting sha256:${U.hex(s.base.full, 64)}`, 0.9],
            );
        }
        let n = 1;
        for (const x of s.list) {
          if (LAYERS.test(x.op)) n++;
          instruction(s, x, `${label(n)} `);
        }
        meta.env = s.env;
        meta.workdir = s.workdir;
        meta.user = s.user === "root" ? undefined : s.user;
        meta.root = /^(root|0)(:|$)/.test(s.user) ? true : parent && s.user === conf.user ? meta.root : false;
        const snap = s.box.snapshot();
        meta.files = snap.files;
        meta.snap = snap;
        delete snap.files;
        meta.history = s.history.concat(
          meta.history || [
            {
              by: parent ? `/bin/sh -c #(nop) FROM ${s.from}` : "",
              bytes: IG.docker.bytes((parent || {}).size),
              old: true,
            },
          ],
        );
        meta.size = IG.docker.size(IG.docker.bytes((parent || {}).size) + s.added);
        meta.buildSeed = s.key;
      }

      function instruction(s, x, label) {
        const { meta, box } = s;
        const lost = [];
        const vars = Object.assign({}, s.args, s.path, s.env);
        const fill = (t) => expand(t, vars, lost);
        const note = (by, bytes = 0) => s.history.unshift({ by, bytes, at: w.now() });
        const key = (more = "") => {
          s.key = U.hex(s.key + x.raw + more, 16);
          const known = !o.noCache && !s.missed && D.cache.has(s.key);
          if (!known) s.missed = true; // a step that has changed takes the cache away from all that follow
          D.cache.add(s.key);
          return known;
        };
        const same = (list) => list.length > 1 && x === list[list.length - 1];
        const twice = s.list.filter((y) => y.op === x.op);
        if (/^(CMD|ENTRYPOINT|HEALTHCHECK)$/.test(x.op) && same(twice))
          for (const y of twice.slice(0, -1))
            warn(
              "MultipleInstructionsDisallowed",
              `Multiple ${x.op} instructions should not be used in the same stage because only the last one will be used`,
              y,
            );
        const shell = meta.shell || ["/bin/sh", "-c"];
        const argv = (arg) => {
          const list = json(arg);
          if (list) return list;
          if (/^(CMD|ENTRYPOINT)$/.test(x.op) && !meta.shell)
            warn(
              "JSONArgsRecommended",
              `JSON arguments recommended for ${x.op} to prevent unintended behavior related to OS signals`,
              x,
            );
          return shell.concat(arg.replace(/\s*\n\s*/g, " "));
        };
        switch (x.op) {
          case "ARG":
          case "ENV": {
            const { list, legacy } = pairs(x.arg);
            if (legacy && x.op === "ENV")
              warn(
                "LegacyKeyValueFormat",
                '"ENV key=value" should be used instead of legacy "ENV key value" format',
                x,
              );
            for (const [k, v, none] of list) {
              if (
                /(^|_)(PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|CREDENTIALS?|PRIVATE_KEY)(_|$)/i.test(k) &&
                !/_FILE$/i.test(k)
              )
                warn(
                  "SecretsUsedInArgOrEnv",
                  `Do not use ARG or ENV instructions for sensitive data (${x.op} "${k}")`,
                  x,
                );
              if (x.op === "ENV") s.env[k] = fill(v);
              else {
                const auto = {
                  TARGETPLATFORM: "linux/amd64",
                  TARGETARCH: "amd64",
                  TARGETOS: "linux",
                  BUILDPLATFORM: "linux/amd64",
                  BUILDARCH: "amd64",
                  BUILDOS: "linux",
                };
                const given =
                  o.args && k in o.args ? o.args[k] : none || legacy ? (k in globals ? globals[k] : auto[k]) : fill(v);
                if (given !== undefined) s.args[k] = given;
              }
            }
            key(JSON.stringify(x.op === "ARG" ? s.args : s.env));
            if (x.op === "ENV") note(`ENV ${list.map(([k]) => `${k}=${s.env[k]}`).join(" ")}`);
            break;
          }
          case "LABEL":
            meta.labels = Object.assign(
              {},
              meta.labels,
              Object.fromEntries(pairs(x.arg).list.map(([k, v]) => [k, fill(v)])),
            );
            key();
            note(
              `LABEL ${pairs(x.arg)
                .list.map(([k, v]) => `${k}=${fill(v)}`)
                .join(" ")}`,
            );
            break;
          case "MAINTAINER":
            warn("MaintainerDeprecated", "Maintainer instruction is deprecated in favor of using label", x);
            note(x.raw);
            break;
          case "EXPOSE": {
            const list = fill(x.arg).split(/\s+/).filter(Boolean);
            for (const e of list) {
              if (!/^\d+(-\d+)?(\/(tcp|udp|sctp))?$/i.test(e))
                throw new BuildError(`invalid containerPort: ${e.split("/")[0]}`, { ins: x });
              meta.expose = meta.expose && meta.exposes ? meta.expose : parseInt(e, 10);
              meta.exposes = [...new Set((meta.exposes || []).concat(e.includes("/") ? e : e + "/tcp"))];
            }
            key();
            note(`EXPOSE map[${list.map((e) => (e.includes("/") ? e : e + "/tcp") + ":{}").join(" ")}]`);
            break;
          }
          case "USER":
            s.user = fill(x.arg);
            key();
            note(`USER ${s.user}`);
            break;
          case "VOLUME":
            meta.volumes = [...new Set((meta.volumes || []).concat(json(fill(x.arg)) || fill(x.arg).split(/\s+/)))];
            key();
            note(`VOLUME [${meta.volumes.join(" ")}]`);
            break;
          case "SHELL":
            meta.shell = json(x.arg);
            if (!meta.shell)
              throw new BuildError(
                `dockerfile parse error on line ${x.line}: SHELL requires the arguments to be in JSON form`,
                { ins: x },
              );
            note(`SHELL [${meta.shell.join(" ")}]`);
            break;
          case "STOPSIGNAL":
            meta.stopsignal = fill(x.arg);
            note(x.raw);
            break;
          case "ONBUILD":
            meta.onbuild = (meta.onbuild || []).concat(x.arg);
            note(x.raw);
            break;
          case "CMD":
            meta.cmd = argv(x.arg);
            meta.cmdSet = true;
            key();
            note(`CMD [${meta.cmd.map((c) => JSON.stringify(c)).join(" ")}]`);
            break;
          case "ENTRYPOINT":
            meta.entrypoint = argv(x.arg);
            // an ENTRYPOINT takes the CMD of the base image away
            if (!s.list.slice(0, s.list.indexOf(x)).some((y) => y.op === "CMD")) delete meta.cmd;
            key();
            note(`ENTRYPOINT [${meta.entrypoint.map((c) => JSON.stringify(c)).join(" ")}]`);
            break;
          case "HEALTHCHECK": {
            const flag = (k, or) => ms((x.flags.find((f) => f.startsWith(`--${k}=`)) || `=${or}`).split("=")[1]);
            const m = /^(NONE|CMD)\s*([\s\S]*)$/i.exec(x.arg);
            if (!m)
              throw new BuildError(
                `dockerfile parse error on line ${x.line}: unknown type: ${x.arg.split(/\s/)[0].toUpperCase()}`,
                { ins: x },
              );
            meta.health = /none/i.test(m[1])
              ? { none: true }
              : {
                  test: json(m[2]) || shell.concat(m[2].replace(/\s*\n\s*/g, " ")),
                  shell: !json(m[2]),
                  interval: flag("interval", "30s"),
                  timeout: flag("timeout", "30s"),
                  startPeriod: flag("start-period", "0s"),
                  retries: Number((x.flags.find((f) => f.startsWith("--retries=")) || "=3").split("=")[1]),
                };
            key();
            note(x.raw);
            break;
          }
          case "WORKDIR": {
            const dir = fill(x.arg).replace(/^"(.*)"$/, "$1");
            if (!dir.startsWith("/") && !s.absolute)
              warn(
                "WorkdirRelativePath",
                `Relative workdir "${dir}" can have unexpected results if the base image changes`,
                x,
              );
            else s.absolute = true;
            s.workdir = VFS.norm(dir, s.workdir);
            const cached = key();
            step(label + x.raw, cached ? 0 : 0.1, { cached, ins: x });
            if (!box.vfs.exists(s.workdir)) box.vfs.mkdirp(s.workdir);
            note(`WORKDIR ${s.workdir}`);
            break;
          }
          case "COPY":
          case "ADD":
            copy(s, x, label, fill, key, note);
            break;
          case "RUN":
            execute(s, x, label, shell, key, note);
            break;
        }
        for (const v of new Set(lost)) warn("UndefinedVar", `Usage of undefined variable '$${v}'`, x);
      }

      /* ------------------------------------------------ COPY and ADD */
      function copy(s, x, label, fill, key, note) {
        const { box } = s;
        const st = step(label + x.raw, 0, { ins: x });
        const flag = (k) => (x.flags.find((f) => f.startsWith(`--${k}=`)) || "").split("=").slice(1).join("=");
        const parts = json(x.arg) || fill(x.arg.replace(/\n/g, " ")).split(/\s+/).filter(Boolean);
        if (parts.length < 2)
          throw new BuildError(
            `dockerfile parse error on line ${x.line}: ${x.op} requires at least two arguments, but only one was provided. Destination could not be determined`,
            { ins: x },
          );
        const dest = parts.pop();
        const folder = /\/$/.test(dest) || dest === "." || dest === "..";
        const to = VFS.norm(dest, s.workdir);
        const from = fill(flag("from"));
        let vfs = o.vfs;
        let root = o.dir;
        let off = ignored;
        if (from) {
          const other = find(from);
          vfs =
            other && other !== s
              ? other.box.vfs
              : new IG.Inside(w, { name: "x", ip: "0.0.0.0", bare: true, image: lookup(from, x), on: D.host }).vfs;
          root = "/";
          off = () => false;
        } else if (!context.step) {
          context.step = step("[internal] load build context", 0);
          steps.splice(steps.indexOf(context.step), 1);
          steps.splice(steps.indexOf(st), 0, context.step);
          context.step.sub.push(["transferring context: 0B", 0]);
        }
        const missing = (src) => {
          st.failed = true;
          throw new BuildError(
            `failed to compute cache key: failed to calculate checksum of ref ${U.hex(src, 8)}-${U.hex(src + 1, 4)}-${U.hex(src + 2, 4)}::${U.hex(src + 3, 25)}: "${VFS.norm(src, "/")}": not found`,
            { ins: x, step: st },
          );
        };
        const files = []; // [path in vfs, path in the image]
        const under = (p) => (p === root ? "" : p.slice(root === "/" ? 1 : root.length + 1));
        const tree = (top, base) => {
          for (const p of [...vfs.nodes.keys()].filter((k) => k.startsWith(top === "/" ? "/" : top + "/")).sort())
            if (!off(under(p))) files.push([p, VFS.norm("." + p.slice(top === "/" ? 0 : top.length), base)]);
        };
        const own = flag("chown");
        const [user, group] = own ? own.split(":") : [];
        const who = user ? box.account(user) : "root";
        if (user && !who) {
          st.failed = true;
          throw new BuildError(
            `unable to convert uid/gid chown string to host mapping: can't find uid for user ${user}: no such user: ${user}`,
            { ins: x, step: st },
          );
        }
        const all = [];
        for (const src of parts) {
          if (src.startsWith("<<")) {
            const doc = x.docs.find((d) => src.includes(d.name));
            all.push({ doc, src });
            continue;
          }
          if (x.op === "ADD" && /^https?:\/\//.test(src)) {
            const r = w.http(src, { kind: "host", host: "bastion" });
            if (!r.status || r.status >= 400) {
              st.failed = true;
              throw new BuildError(
                r.status
                  ? `invalid response status ${r.status}`
                  : `Get "${src}": dial tcp: lookup ${src.split("/")[2]}: no such host`,
                { ins: x, step: st },
              );
            }
            all.push({ doc: { text: r.body, name: src.split("/").pop() || "index.html" }, src, url: true });
            continue;
          }
          const p = VFS.norm("." + VFS.norm(src, "/"), root);
          if (/[*?[]/.test(src)) {
            const re = IG.bash.globRe(VFS.base(p));
            const hits = vfs
              .children(VFS.parent(p))
              .map((c) => VFS.norm(c.name, VFS.parent(p)))
              .filter((c) => re.test(VFS.base(c)) && !off(under(c)));
            if (!hits.length) missing(src);
            all.push(...hits.map((c) => ({ p: c, src: c })));
          } else {
            if (!vfs.exists(p) || (p !== root && off(under(p)))) missing(src);
            all.push({ p, src });
          }
        }
        if (all.length > 1 && !folder && !box.vfs.isDir(to)) {
          st.failed = true;
          throw new BuildError(
            `dockerfile parse error on line ${x.line}: When using ${x.op} with more than one source file, the destination must be a directory and end with a /`,
            { ins: x, step: st },
          );
        }
        for (const a of all) {
          if (a.doc) files.push([a.doc, folder || a.url ? (folder ? VFS.norm(a.doc.name, to) : to) : to]);
          else if (vfs.isDir(a.p)) tree(vfs.real(a.p) || a.p, to);
          else files.push([vfs.real(a.p) || a.p, folder || box.vfs.isDir(to) ? VFS.norm(VFS.base(a.p), to) : to]);
        }
        let bytes = 0;
        const sums = [];
        const mode = flag("chmod") ? parseInt(flag("chmod"), 8) : 0;
        const grp =
          group === undefined
            ? user
              ? box.primaryGroup(who)
              : "root"
            : Object.keys(box.groups).find((g) => g === group || String(box.groups[g].gid) === group) || group;
        const put = (at, node) => {
          if (!box.vfs.isDir(VFS.parent(at))) box.vfs.mkdirp(VFS.parent(at), user ? { owner: who, group: grp } : {});
          const now = Object.assign({}, node, { owner: who, group: grp });
          for (const k of ["acl", "dacl", "attrs"]) delete now[k];
          if (mode && node.type !== "d") now.mode = mode;
          if (node.type === "d" && box.vfs.isDir(at)) return;
          box.vfs.nodes.set(box.vfs.real(at) || at, now);
          bytes += node.type === "f" ? box.vfs.fileSize(now) : 0;
        };
        if ((folder || files.length !== 1) && !box.vfs.isDir(to))
          box.vfs.mkdirp(to, user ? { owner: who, group: grp } : {});
        for (const [src, at] of files) {
          const node =
            typeof src === "string"
              ? vfs.nodes.get(src)
              : {
                  type: "f",
                  mode: 0o644,
                  content: src.raw || src.raw === undefined ? src.text : fill(src.text),
                  mtime: w.now(),
                };
          sums.push([at, IG.inside.sign(node)]);
          const packed = x.op === "ADD" && typeof src === "string" && !from && IG.archives.read(node.content);
          if (packed) {
            box.vfs.mkdirp(to);
            for (const e of packed)
              put(VFS.norm(e.path, to), {
                type: e.type || "f",
                mode: e.mode,
                content: e.content || "",
                target: e.target,
                size: e.size,
                mtime: e.mtime,
              });
          } else put(at, node);
        }
        if (context.step && !from) {
          context.bytes += bytes;
          context.step.sub[0][0] = `transferring context: ${IG.docker.size(context.bytes + 120 * files.length)}`;
        }
        st.cached = key(JSON.stringify(sums));
        s.added += bytes;
        note(`${x.raw} # buildkit`, bytes);
      }

      /* ------------------------------------------------ RUN */
      function execute(s, x, label, shell, key, note) {
        const { box } = s;
        const st = step(label + x.raw, 0, { ins: x });
        const env = Object.assign({}, s.path, s.args, s.env);
        const list = json(x.arg);
        let argv = list || shell.concat(x.arg);
        if (x.docs.length) {
          const first = x.arg.replace(/<<-?["']?\w+["']?/, "").trim();
          argv = first ? shell.concat(first) : shell.concat(x.docs[0].text);
          if (/^#!/.test(x.docs[0].text) && !first)
            argv = [x.docs[0].text.split("\n")[0].slice(2).trim().split(/\s+/)[0], "-c", x.docs[0].text];
        }
        const before = new Map([...box.vfs.nodes.own()].map(([p, node]) => [p, IG.inside.sign(node)]));
        const cwd = s.workdir;
        const broken = (code, log) => {
          st.failed = true;
          st.log = log;
          throw new BuildError(
            `process ${JSON.stringify(argv.join(" ").replace(/\n/g, " ").trim())} did not complete successfully: exit code: ${code}`,
            { ins: x, step: st },
          );
        };
        const user = box.account(s.user);
        if (!user) {
          st.failed = true;
          throw new BuildError(`unable to find user ${s.user.split(":")[0]}: no matching entries in passwd file`, {
            ins: x,
            step: st,
          });
        }
        const no = box.refuses(argv[0], user, cwd, env.PATH);
        if (no)
          broken(no.code, [
            {
              t: 0.2,
              text: `runc run failed: unable to start container process: ${no.text}`,
            },
          ]);
        const at = w.now();
        const job = IG.processOf(w, box, argv, {
          at,
          user: s.user,
          cwd,
          env,
          stdin: x.docs.length && x.arg.replace(/<<-?["']?\w+["']?/, "").trim() ? x.docs[0].text : "",
        });
        const log = job.log.map((l) => ({ t: 0.2 + (l.at - at) / 1000, text: l.text, err: l.err }));
        if (job.ms === Infinity)
          throw new BuildError(
            `process ${JSON.stringify(argv.join(" "))} did not complete successfully: context canceled\nℹ ${IG.t("この RUN は終わらないプログラムを動かしています。サーバーは RUN ではなく CMD で起動します。")}`,
            { ins: x, step: st, short: false },
          );
        let bytes = 0;
        for (const [p, node] of box.vfs.nodes.own())
          if (
            node.type === "f" &&
            !node.dev &&
            !/^\/(proc|sys|dev)\//.test(p) &&
            before.get(p) !== IG.inside.sign(node)
          )
            bytes += box.vfs.fileSize(node);
        if (job.code) broken(job.code, log);
        st.cached = key(JSON.stringify(s.args));
        st.log = log;
        st.seconds = st.cached ? 0 : 0.3 + job.ms / 1000 + Math.min(40, bytes / 4e6) + (U.hash(x.raw) % 30) / 100;
        s.added += bytes;
        note(
          `RUN ${
            Object.keys(s.args).length
              ? `|${Object.keys(s.args).length} ${Object.entries(s.args)
                  .map(([k, v]) => `${k}=${v}`)
                  .join(" ")} `
              : ""
          }${shell.join(" ")} ${x.arg.replace(/\s*\n\s*/g, " ")} # buildkit`,
          bytes,
        );
      }

      /* ------------------------------------------------ the image */
      function finish(s) {
        const { meta } = s;
        if (o.labels) meta.labels = Object.assign({}, meta.labels, o.labels);
        IG.apps.describe(s.box, meta, (o.tags && o.tags[0]) || "app");
        if (s.base) meta.base = s.base.ref;
        meta.pulled = false;
        delete meta.imageId;
        const seed = U.hex(s.key + JSON.stringify([meta.cmd, meta.entrypoint, meta.labels, meta.env]), 12);
        meta.imageId = IG.images.id(seed);
        const exp = step("exporting to image", s.missed ? 0.4 : 0);
        exp.sub.push(["exporting layers", s.missed ? 0.3 : 0]);
        const refs = o.tags && o.tags.length ? o.tags : ["<none>:<none>"];
        const had = D.images.find((i) => i.id === meta.imageId);
        let img = null;
        for (const ref of refs)
          img =
            ref === "<none>:<none>" ? D.addDangling(meta, had) : D.addLocal(ref, meta, had ? had.created : undefined);
        exp.sub.push([`writing image sha256:${D.imageHash(img)}`, 0]);
        for (const ref of refs)
          if (ref !== "<none>:<none>") {
            const p = IG.images.parse(ref);
            exp.sub.push([
              `naming to ${p.host ? p.full : `docker.io/${p.name.includes("/") ? "" : "library/"}${p.short}`}`,
              0,
            ]);
          }
        D.event("image", "tag", refs[0]);
        return img;
      }
    }
  }

  /* What an image that somebody has built is for the rest of the lab (Harbor, Kubernetes, the missions): a web server
   * with a page of its own, or an app with the port and the variables that its code asks for. */
  IG.apps = {
    describe(box, meta, tag) {
      const v = box.vfs;
      if (meta.kind === "web") {
        const page = Object.keys(meta.files || {}).find((f) =>
          /^\/usr\/(share\/nginx\/html|local\/apache2\/htdocs)\/index\.html$/.test(f),
        );
        if (page) meta.body = v.read(page);
        return;
      }
      const line = (meta.entrypoint || []).concat(meta.cmd || []);
      if (!/^(runtime|tool|app)$/.test(meta.kind) || !(meta.cmdSet || meta.entrypoint)) {
        if (meta.kind === "runtime") meta.kind = "tool";
        return;
      }
      const words = line.length === 3 && line[1] === "-c" ? line[2].split(/\s+/) : line;
      const dir = meta.workdir || "/";
      const script = words.find((x) => /\.(py|[cm]?js)$/.test(x));
      const mine = Object.entries(meta.files || {}).filter(
        ([f, n]) => n && n.type === "f" && !/\/(site|dist)-packages\/|\/node_modules\//.test(f),
      );
      const code = mine
        .filter(([f, n]) => /\.(py|[cm]?js)$/.test(f) || /^\x7fELF\ngo:/.test(n.content))
        .map(([, n]) => n.content)
        .join("\n");
      const p = IG.images.parse(tag);
      if (meta.kind === "tool" && !code) return;
      if (meta.kind === "runtime") meta.runtimeVersion = meta.version;
      meta.kind = "app";
      meta.app = p.name.split("/").pop();
      meta.version = p.tag === "latest" ? "1.0.0" : p.tag;
      if (/\bPORT\b/.test(code)) meta.portEnv = "PORT";
      const given = /(?:--port[= ]|-p |--bind[= ]\S*:|-b \S*:)(\d+)/.exec(words.join(" "));
      const own =
        given ||
        /["']PORT["']\s*,\s*["']?(\d+)/.exec(code) ||
        /port\s*=\s*(?:int\()?(\d+)/i.exec(code) ||
        /PORT\s*(?:\|\||\?\?)\s*(\d+)/.exec(code) ||
        /listen\(\s*(\d+)/.exec(code) ||
        /ListenAndServe\(\s*"[^"]*:(\d+)"/.exec(code);
      meta.port = own ? Number(own[1]) : words[0] === "flask" ? 5000 : 8000;
      meta.requiresEnv = [...new Set([...code.matchAll(/os\.environ\[["'](\w+)["']\]/g)].map((m) => m[1]))];
      meta.hostEnv = meta.requiresEnv.filter((k) => /_HOST$/.test(k));
      meta.vulns = Object.assign({}, meta.vulns, { low: ((meta.vulns || {}).low || 0) + 2 });
      if (script) {
        meta.entry = script;
        if (!v.isFile(VFS.norm(script, dir))) meta.cmdMissing = script;
      }
    },
  };

  IG.dockerfile = { build, parse, duration: ms };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
