/* Two modules of Python's library that nearly every small tool uses: argparse and logging (sim/pylib.js loads them).
 * Both are made of classes, since programs build on them: class JsonFormatter(logging.Formatter). */
(function (IG) {
  "use strict";
  const { Class, Obj, Module, D, T, Fn, PyErr, ERRORS, tuple } = IG.python;
  const method = (f) => Object.assign(f, { method: true });
  const errorClass = (name, base, module) => Object.assign(new Class(name, [base]), { module });
  // a class whose methods are written in JavaScript: {name: (self, args, kw) => …}
  const classOf = (name, module, bases, methods, more = {}) => {
    const attrs = {};
    for (const [k, f] of Object.entries(methods)) attrs[k] = method(([self, ...args], kw = {}) => f(self, args, kw));
    return Object.assign(new Class(name, bases, attrs), { module }, more);
  };

  /* ---------------------------------------------------------------- argparse */
  const SUPPRESS = "==SUPPRESS==";
  const WIDTH = 78; // a terminal of 80 columns, less 2
  function wrap(text, width) {
    const rows = [];
    let row = "";
    for (const word of text.trim().split(/\s+/).filter(Boolean)) {
      // a long word may be parted after a hyphen
      const parts = word.match(/[^\s-]*[A-Za-z]{2,}-(?=[A-Za-z]{2})|.+?(?=[A-Za-z]{2,}-[A-Za-z]{2})|.+/g) || [word];
      parts.forEach((part, i) => {
        const gap = row && i === 0 ? " " : "";
        if (row && row.length + gap.length + part.length > width) {
          rows.push(row);
          row = part;
        } else row += gap + part;
      });
    }
    return row ? rows.concat(row) : rows;
  }

  function argparse(py, kit) {
    const str = (v) => py.str(v);
    const ArgumentTypeError = errorClass("ArgumentTypeError", ERRORS.Exception, "argparse");
    const ArgumentError = errorClass("ArgumentError", ERRORS.Exception, "argparse");
    const fail = (action, message) => {
      const e = py.err(ArgumentError, undefined, { message });
      e.action = action;
      e.text = message;
      return e;
    };
    ArgumentError.attrs.__str__ = method(([e]) => str(e.attrs.message));
    const optional = (a) => a.opts.length > 0;
    const listed = (choices) => [...py.iter(choices)];
    const nameOf = (a) =>
      !a
        ? null
        : optional(a)
          ? a.opts.join("/")
          : a.metavar && a.metavar !== SUPPRESS
            ? str(a.metavar)
            : a.dest && a.dest !== SUPPRESS
              ? a.dest
              : a.choices
                ? `{${listed(a.choices).map(str).join(",")}}`
                : null;

    /* -------- how it is shown */
    const metaOf = (a, or) =>
      a.metavar !== undefined && a.metavar !== null
        ? a.metavar
        : a.choices
          ? `{${listed(a.choices).map(str).join(",")}}`
          : or;
    const argsOf = (a, or) => {
      const m = metaOf(a, or);
      const at = (i) => str(m instanceof T ? m[Math.min(i, m.length - 1)] : m);
      if (a.nargs === null) return at(0);
      if (a.nargs === "?") return `[${at(0)}]`;
      if (a.nargs === "*") return m instanceof T && m.length === 2 ? `[${at(0)} [${at(1)} ...]]` : `[${at(0)} ...]`;
      if (a.nargs === "+") return `${at(0)} [${at(1)} ...]`;
      if (a.nargs === "...") return "...";
      if (a.nargs === "A...") return `${at(0)} ...`;
      return Array.from({ length: Number(a.nargs) }, (_, i) => at(i)).join(" ");
    };
    const invocation = (a) => {
      if (!optional(a)) return str(m1(metaOf(a, a.dest)));
      if (a.nargs === 0) return a.opts.join(", ");
      const args = argsOf(a, a.dest.toUpperCase());
      return py.old(13) ? a.opts.map((o) => `${o} ${args}`).join(", ") : `${a.opts.join(", ")} ${args}`;
    };
    const m1 = (m) => (m instanceof T ? m[0] : m);
    const usagePart = (a) => {
      if (!optional(a)) return argsOf(a, a.dest);
      const text = a.nargs === 0 ? a.usage || a.opts[0] : `${a.opts[0]} ${argsOf(a, a.dest.toUpperCase())}`;
      return a.required ? text : `[${text}]`;
    };
    const usageParts = (list, groups) => {
      const out = [];
      const seen = new Set();
      for (const a of list) {
        if (a.help === SUPPRESS || seen.has(a)) continue;
        const g = groups.find((x) => x.actions.includes(a) && x.actions.every((y) => list.includes(y)));
        const all = g ? g.actions.filter((y) => y.help !== SUPPRESS) : [];
        if (all.length > 1) {
          all.forEach((y) => seen.add(y));
          const inner = all.map((y) => usagePart(y).replace(/^\[(.*)\]$/, "$1"));
          inner.forEach((t, i) =>
            out.push((i ? "" : g.required ? "(" : "[") + t + (i < inner.length - 1 ? " |" : g.required ? ")" : "]")),
          );
        } else out.push(usagePart(a));
      }
      return out;
    };
    const formatUsage = (p) => {
      if (p.usage !== null) return `usage: ${str(p.usage).replace(/%\(prog\)s/g, p.prog)}\n`;
      const options1 = usageParts(p.actions.filter(optional), p.exclusive);
      const others = usageParts(
        p.actions.filter((a) => !optional(a)),
        p.exclusive,
      );
      const whole = [p.prog, ...options1, ...others].join(" ");
      if (7 + whole.length <= WIDTH) return `usage: ${whole}\n`;
      const rows = (parts, indent, first) => {
        const lines = [];
        let line = [];
        let n = (first ? 7 : indent.length) - 1;
        for (const part of parts) {
          if (n + 1 + part.length > WIDTH && line.length) {
            lines.push(indent + line.join(" "));
            line = [];
            n = indent.length - 1;
          }
          line.push(part);
          n += part.length + 1;
        }
        if (line.length) lines.push(indent + line.join(" "));
        if (first) lines[0] = lines[0].slice(indent.length);
        return lines;
      };
      let lines;
      if (7 + p.prog.length <= 0.75 * WIDTH) {
        const indent = " ".repeat(7 + p.prog.length + 1);
        lines = options1.length
          ? rows([p.prog, ...options1], indent, true).concat(rows(others, indent))
          : others.length
            ? rows([p.prog, ...others], indent, true)
            : [p.prog];
      } else {
        const indent = " ".repeat(7);
        lines = rows([...options1, ...others], indent);
        if (lines.length > 1) lines = rows(options1, indent).concat(rows(others, indent));
        lines = [p.prog].concat(lines);
      }
      return `usage: ${lines.join("\n")}\n`;
    };
    const formatHelp = (p) => {
      const style = p.formatter && p.formatter.name;
      const raw = /^Raw/.test(style || "");
      const text = (t) => {
        const s = str(t).replace(/%\(prog\)s/g, p.prog);
        return `${raw ? s : wrap(s, WIDTH).join("\n")}\n\n`;
      };
      const shown = p.actions.filter((a) => a.help !== SUPPRESS);
      const widest = Math.max(
        0,
        ...shown.flatMap((a) => [a, ...(a.pseudo || [])]).map((a) => invocation(a).length + 2),
      );
      const at = Math.min(widest + 2, 24);
      const helpOf = (a) => {
        const own = str(a.help);
        const full =
          style === "ArgumentDefaultsHelpFormatter" &&
          !own.includes("%(default)") &&
          a.default !== SUPPRESS &&
          a.default !== undefined &&
          (optional(a) || /^[?*]$/.test(a.nargs || ""))
            ? own + " (default: %(default)s)"
            : own;
        const named1 = (v) =>
          v instanceof Class || v instanceof Fn || typeof v === "function" ? v.pyName || v.name : v;
        return py.percent(
          full,
          new D(
            py,
            Object.entries({
              prog: p.prog,
              dest: a.dest,
              default: a.default === undefined ? null : a.default,
              type: a.type ? named1(a.type) : null,
              choices: a.choices ? listed(a.choices).map(str).join(", ") : null,
              metavar: a.metavar ?? null,
              const: a.const ?? null,
              nargs: a.nargs,
              required: !!a.required,
            }),
          ),
        );
      };
      const row = (a, indent) => {
        const head = invocation(a);
        const pad = " ".repeat(indent);
        const width = at - indent - 2;
        let out;
        const has = a.help !== undefined && a.help !== null && str(a.help).trim();
        if (!has) out = `${pad}${head}\n`;
        else {
          const h = helpOf(a);
          const lines = style === "RawTextHelpFormatter" ? h.split("\n") : wrap(h, Math.max(WIDTH - at, 11));
          const fits = head.length <= width;
          out = fits ? `${pad}${head.padEnd(width)}  ${lines[0]}\n` : `${pad}${head}\n${" ".repeat(at)}${lines[0]}\n`;
          for (const l of lines.slice(1)) out += `${" ".repeat(at)}${l}\n`;
        }
        for (const s of a.pseudo || []) out += row(s, indent + 2);
        return out;
      };
      const section = (g) => {
        const list = g.actions.filter((a) => a.help !== SUPPRESS);
        const body =
          (g.description
            ? wrap(str(g.description), WIDTH - 2)
                .map((l) => `  ${l}`)
                .join("\n") + "\n\n"
            : "") + list.map((a) => row(a, 2)).join("");
        return body ? `\n${g.title ? `${g.title}:\n` : ""}${body}\n` : "";
      };
      const all =
        formatUsage(p) +
        "\n" +
        (p.description ? text(p.description) : "") +
        p.groups.map(section).join("") +
        (p.epilog ? "\n" + text(p.epilog) : "");
      return all.replace(/\n\n\n+/g, "\n\n").replace(/^\n+|\n+$/g, "") + "\n";
    };

    /* -------- one argument */
    const newAction = (p, names, kw) => {
      names = names.map(str);
      const opt = names.length > 0 && names[0].startsWith("-");
      const own = kw.action;
      let kind = typeof own === "string" ? own : own ? "custom" : "store";
      if (own && own.pyName === "BooleanOptionalAction") kind = "boolean";
      if (opt) {
        const bad = names.find((n) => !n.startsWith("-"));
        if (bad) throw py.err("ValueError", `invalid option string ${py.repr(bad)}: must start with a character '-'`);
      }
      const long = names.find((n) => n.startsWith("--")) || names[0];
      const a = {
        opts: opt ? names : [],
        dest: kw.dest ?? (opt ? long.replace(/^-+/, "").replace(/-/g, "_") : names[0]),
        kind,
        cls: kind === "custom" ? own : null,
        nargs: kw.nargs ?? null,
        const: kw.const,
        default: kw.default,
        type: kw.type || null,
        choices: kw.choices ?? null,
        help: kw.help,
        metavar: kw.metavar,
        version: kw.version,
        required: false,
      };
      if (!opt && kw.required !== undefined)
        throw py.err("TypeError", "'required' is an invalid argument for positionals");
      if (/^(store_true|store_false|store_const|append_const|count|help|version)$/.test(kind)) {
        for (const k of ["nargs", "type", "choices", "metavar"])
          if (kw[k] !== undefined && !(k === "metavar" && /_const$/.test(kind)))
            throw py.err("TypeError", `__init__() got an unexpected keyword argument '${k}'`);
        a.nargs = 0;
      }
      if (kind === "store_true") Object.assign(a, { const: true, default: kw.default ?? false });
      else if (kind === "store_false") Object.assign(a, { const: false, default: kw.default ?? true });
      else if (kind === "boolean") {
        a.nargs = 0;
        a.opts = names.flatMap((n) => (n.startsWith("--") ? [n, "--no-" + n.slice(2)] : [n]));
        a.usage = a.opts.filter((n) => n.startsWith("--")).join(" | ");
      } else if (!/^(store|append|extend|custom|store_const|append_const|count|help|version)$/.test(kind))
        throw py.err("ValueError", `unknown action "${kind}"`);
      if (kind === "help" || kind === "version") {
        a.default = SUPPRESS;
        if (kind === "version" && a.help === undefined) a.help = "show program's version number and exit";
      }
      if (kind === "extend" && a.nargs === null) a.nargs = null;
      a.required = opt ? !!kw.required : !/^[?*]$/.test(a.nargs || "");
      for (const n of a.opts) {
        const other = p.actions.find((x) => x.opts.includes(n));
        if (!other) continue;
        if (p.resolve) other.opts = other.opts.filter((x) => x !== n);
        else {
          const lost = a.opts.filter((x) => p.actions.some((y) => y.opts.includes(x)));
          throw py.err(ArgumentError, undefined, {
            message: `argument ${nameOf(a)}: conflicting option string${lost.length > 1 ? "s" : ""}: ${lost.join(", ")}`,
          });
        }
      }
      return a;
    };
    const shownAction = (a) =>
      Object.assign(new Obj(Action), {
        attrs: Object.assign(Object.create(null), {
          dest: a.dest,
          help: a.help ?? null,
          option_strings: a.opts,
          default: a.default ?? null,
          choices: a.choices,
          required: a.required,
        }),
        action: a,
      });
    const Action = classOf("Action", "argparse", [], {
      __init__: (self, [opts, dest], kw) =>
        void Object.assign(self.attrs, { option_strings: opts ?? kw.option_strings, dest: dest ?? kw.dest }, kw),
    });
    const addTo = (p, group, names, kw) => {
      const a = newAction(p, names, kw);
      p.actions.push(a);
      (group || (optional(a) ? p.groups[1] : p.groups[0])).actions.push(a);
      return a;
    };

    /* -------- reading the arguments */
    const stateOf = (self) => self.parser;
    const PATTERN = (a) => {
      const n = a.nargs;
      let re =
        n === null
          ? "(-*A-*)"
          : n === "?"
            ? "(-*A?-*)"
            : n === "*"
              ? "(-*[A-]*)"
              : n === "+"
                ? "(-*A[A-]*)"
                : n === "..."
                  ? "([-AO]*)"
                  : n === "A..."
                    ? "(-*A[-AO]*)"
                    : `(-*${Array(Number(n)).fill("A").join("-*")}-*)`;
      if (optional(a)) re = re.replace(/-\*/g, "").replace(/-/g, "");
      return re;
    };
    const parseKnown = (self, args, space) => {
      const p = stateOf(self);
      const ns = space.attrs;
      for (const a of p.actions)
        if (a.dest !== SUPPRESS && !(a.dest in ns) && a.default !== SUPPRESS)
          ns[a.dest] = a.default === undefined ? null : a.default;
      for (const [k, v] of Object.entries(p.defaults)) if (!(k in ns)) ns[k] = v;
      const options1 = new Map(p.actions.flatMap((a) => a.opts.map((o) => [o, a])));
      const negative = [...options1.keys()].some((o) => /^-\d+$|^-\d*\.\d+$/.test(o));
      const optionOf = (s) => {
        if (!s || !s.startsWith("-")) return null;
        if (options1.has(s)) return [options1.get(s), s, null];
        if (s.length === 1) return null;
        const eq = s.indexOf("=");
        if (eq > 0 && options1.has(s.slice(0, eq)))
          return [options1.get(s.slice(0, eq)), s.slice(0, eq), s.slice(eq + 1)];
        const found = [];
        if (s.startsWith("--")) {
          const [head, rest] = eq > 0 ? [s.slice(0, eq), s.slice(eq + 1)] : [s, null];
          if (p.abbrev) for (const [o, a] of options1) if (o.startsWith(head)) found.push([a, o, rest]);
        } else
          for (const [o, a] of options1) {
            if (o === s.slice(0, 2)) found.push([a, o, s.slice(2)]);
            else if (o.startsWith(s)) found.push([a, o, null]);
          }
        if (found.length > 1)
          throw fail(null, `ambiguous option: ${s} could match ${found.map((x) => x[1]).join(", ")}`);
        if (found.length) return found[0];
        if (/^-\d+$|^-\d*\.\d+$/.test(s) && !negative) return null;
        return s.includes(" ") ? null : [null, s, null];
      };
      const at = {};
      let pattern = "";
      let only = false;
      args.forEach((s, i) => {
        if (only) pattern += "A";
        else if (s === "--") {
          pattern += "-";
          only = true;
        } else {
          const t = optionOf(s);
          if (t) at[i] = t;
          pattern += t ? "O" : "A";
        }
      });
      const seen = new Set();
      const given = new Set();
      const valueOf = (a, s) => {
        if (!a.type || typeof s !== "string") return s;
        try {
          return py.call(a.type, [s]);
        } catch (e) {
          if (!(e instanceof PyErr)) throw e;
          if (e.obj.cls.is(ArgumentTypeError)) throw fail(a, str(e.obj));
          if (e.obj.cls.is(ERRORS.TypeError) || e.obj.cls.is(ERRORS.ValueError))
            throw fail(a, `invalid ${a.type.pyName || a.type.name || py.repr(a.type)} value: ${py.repr(s)}`);
          throw e;
        }
      };
      const check = (a, v) => {
        if (a.choices === null || a.choices === undefined) return v;
        const all = listed(a.choices);
        if (!all.some((c) => py.equal(c, v)))
          throw fail(a, `invalid choice: ${py.repr(v)} (choose from ${all.map((c) => py.repr(c)).join(", ")})`);
        return v;
      };
      const valuesOf = (a, list) => {
        if (a.nargs !== "A..." && a.nargs !== "..." && list.includes("--"))
          list = list.filter((x, i) => i !== list.indexOf("--"));
        if (!list.length && a.nargs === "?") return valueOf(a, optional(a) ? (a.const ?? null) : (a.default ?? null));
        if (!list.length && a.nargs === "*" && !optional(a)) return a.default ?? [];
        if (a.nargs === null || a.nargs === "?") return check(a, valueOf(a, list[0]));
        if (a.nargs === "...") return list.map((s) => valueOf(a, s));
        if (a.nargs === "A...") return [check(a, valueOf(a, list[0])), ...list.slice(1)];
        return list.map((s) => check(a, valueOf(a, s)));
      };
      const take = (a, list, name) => {
        seen.add(a);
        const value = valuesOf(a, list);
        if (value !== a.default || list.length) {
          given.add(a);
          for (const g of p.exclusive)
            if (g.actions.includes(a))
              for (const b of g.actions)
                if (b !== a && given.has(b)) throw fail(a, `not allowed with argument ${nameOf(b)}`);
        }
        const more = (x) => ((ns[a.dest] = ns[a.dest] ? [...ns[a.dest]] : []), ns[a.dest].push(...x));
        switch (a.kind) {
          case "store_true":
          case "store_false":
          case "store_const":
            ns[a.dest] = a.const ?? null;
            break;
          case "boolean":
            ns[a.dest] = !name.startsWith("--no-");
            break;
          case "count":
            ns[a.dest] = (ns[a.dest] ?? 0) + 1;
            break;
          case "append":
            more([value]);
            break;
          case "append_const":
            more([a.const ?? null]);
            break;
          case "extend":
            more(Array.isArray(value) ? value : [...py.iter(value)]);
            break;
          case "help":
            kit.out(formatHelp(p));
            throw py.err("SystemExit", 0);
          case "version":
            kit.out(wrap(str(a.version ?? p.version ?? "").replace(/%\(prog\)s/g, p.prog), WIDTH).join("\n") + "\n");
            throw py.err("SystemExit", 0);
          case "parsers": {
            if (a.dest !== SUPPRESS) ns[a.dest] = value[0];
            const sub = a.map.get(value[0]);
            const inner = new Obj(Namespace);
            const rest = parseWhole(sub, value.slice(1), inner);
            Object.assign(ns, inner.attrs);
            if (rest.length) extras.push(...rest);
            break;
          }
          case "custom": {
            const o = py.call(a.cls, [a.opts, a.dest], {});
            Object.assign(o.attrs, { option_strings: a.opts, dest: a.dest, const: a.const ?? null });
            py.call(o, [self, space, value, name || null]);
            break;
          }
          default:
            ns[a.dest] = value;
        }
      };
      const count = (a, rest) => {
        const m = new RegExp("^" + PATTERN(a)).exec(rest);
        if (m) return m[1].length;
        const n = a.nargs;
        throw fail(
          a,
          n === null
            ? "expected one argument"
            : n === "?"
              ? "expected at most one argument"
              : n === "+"
                ? "expected at least one argument"
                : `expected ${n} argument${Number(n) === 1 ? "" : "s"}`,
        );
      };
      const extras = [];
      const option = (start) => {
        let [a, name, own] = at[start];
        const all = [];
        let stop = start + 1;
        for (;;) {
          if (!a) {
            extras.push(args[start]);
            return start + 1;
          }
          if (own === null) {
            const n = a.nargs === 0 ? 0 : count(a, pattern.slice(start + 1));
            stop = start + 1 + n;
            all.push([a, args.slice(start + 1, stop), name]);
            break;
          }
          const n = a.nargs === 0 ? 0 : count(a, "A");
          if (n === 0 && name[1] !== "-" && own) {
            // -xvf file: three options in one word
            all.push([a, [], name]);
            const next = "-" + own[0];
            if (!options1.has(next)) throw fail(a, `ignored explicit argument ${py.repr(own)}`);
            a = options1.get(next);
            name = next;
            own = own.slice(1) || null;
            continue;
          }
          if (n !== 1) throw fail(a, `ignored explicit argument ${py.repr(own)}`);
          all.push([a, [own], name]);
          break;
        }
        for (const x of all) take(...x);
        return stop;
      };
      const left = p.actions.filter((a) => !optional(a));
      const positional = (start) => {
        const rest = pattern.slice(start);
        for (let n = left.length; n > 0; n--) {
          const m = new RegExp("^" + left.slice(0, n).map(PATTERN).join("")).exec(rest);
          if (!m) continue;
          for (let i = 0; i < n; i++) {
            take(left[i], args.slice(start, start + m[i + 1].length));
            start += m[i + 1].length;
          }
          left.splice(0, n);
          break;
        }
        return start;
      };
      const places = Object.keys(at).map(Number);
      const last = places.length ? Math.max(...places) : -1;
      let i = 0;
      while (i <= last) {
        const next = Math.min(...places.filter((x) => x >= i));
        if (i !== next) {
          const end = positional(i);
          if (end > i) {
            i = end;
            continue;
          }
        }
        if (!(i in at)) {
          extras.push(...args.slice(i, next));
          i = next;
        }
        i = option(i);
      }
      extras.push(...args.slice(positional(i)));
      const lost = p.actions.filter((a) => a.required && !seen.has(a)).map(nameOf);
      if (lost.length) throw fail(null, `the following arguments are required: ${lost.join(", ")}`);
      for (const a of p.actions)
        if (!seen.has(a) && typeof a.default === "string" && a.type && ns[a.dest] === a.default)
          ns[a.dest] = valueOf(a, a.default);
      for (const g of p.exclusive)
        if (g.required && !g.actions.some((a) => given.has(a)))
          throw fail(
            null,
            `one of the arguments ${g.actions
              .filter((a) => a.help !== SUPPRESS)
              .map(nameOf)
              .join(" ")} is required`,
          );
      return extras;
    };
    // the message of a wrong argument goes through the parser's own error()
    const parseWhole = (self, args, space) => {
      try {
        return parseKnown(self, args, space);
      } catch (e) {
        if (!(e instanceof PyErr) || e.text === undefined) throw e;
        const who = nameOf(e.action);
        py.call(py.attr(self, "error"), [who === null ? e.text : `argument ${who}: ${e.text}`]);
        return [];
      }
    };
    const argv = (list) => (list === null || list === undefined ? kit.argv() : [...py.iter(list)]).map(str);

    const Namespace = classOf("Namespace", "argparse", [], {
      __init__: (self, args, kw) => void Object.assign(self.attrs, kw),
      __repr__: (self) =>
        `Namespace(${Object.entries(self.attrs)
          .map(([k, v]) => (/^[A-Za-z_]\w*$/.test(k) ? `${k}=${py.repr(v)}` : `**{${py.repr(k)}: ${py.repr(v)}}`))
          .join(", ")})`,
      __contains__: (self, [k]) => k in self.attrs,
      __eq__: (self, [o]) =>
        o instanceof Obj && py.equal(new D(py, Object.entries(self.attrs)), new D(py, Object.entries(o.attrs))),
    });
    const group = (p, title, description, more = {}) => {
      const g = Object.assign({ title, description, actions: [] }, more);
      const self = new Obj(Group);
      self.parser = p;
      self.group = g;
      return self;
    };
    const Group = classOf("_ArgumentGroup", "argparse", [], {
      add_argument: (self, names, kw) => {
        const { parser: p, group: g } = self;
        const a = addTo(p, g.within || (g.exclusive ? null : g), names, kw);
        if (g.exclusive) g.actions.push(a);
        return shownAction(a);
      },
      add_mutually_exclusive_group: (self, args, kw) => {
        const x = group(self.parser, null, null, { exclusive: true, required: !!kw.required, within: self.group });
        self.parser.exclusive.push(x.group);
        return x;
      },
    });
    const ArgumentParser = classOf("ArgumentParser", "argparse", [], {
      __init__: (self, args, kw) => {
        const k = ["prog", "usage", "description", "epilog", "parents", "formatter_class"];
        args.forEach((v, i) => (kw[k[i]] = v));
        const p = (self.parser = {
          prog: kw.prog ?? kit.prog(),
          usage: kw.usage ?? null,
          description: kw.description ?? null,
          epilog: kw.epilog ?? null,
          formatter: kw.formatter_class,
          resolve: kw.conflict_handler === "resolve",
          abbrev: kw.allow_abbrev !== false,
          actions: [],
          exclusive: [],
          defaults: {},
          groups: [
            { title: "positional arguments", actions: [] },
            { title: py.old(10) ? "optional arguments" : "options", actions: [] },
          ],
        });
        Object.assign(self.attrs, { prog: p.prog, description: p.description, epilog: p.epilog });
        if (kw.add_help !== false)
          addTo(p, null, ["-h", "--help"], { action: "help", help: "show this help message and exit" });
        for (const parent of kw.parents ? py.iter(kw.parents) : []) {
          p.actions.push(...parent.parser.actions);
          p.groups[0].actions.push(...parent.parser.groups[0].actions);
          p.groups[1].actions.push(...parent.parser.groups[1].actions);
          p.groups.push(...parent.parser.groups.slice(2));
          Object.assign(p.defaults, parent.parser.defaults);
        }
      },
      __repr__: (self) =>
        `ArgumentParser(prog=${py.repr(self.parser.prog)}, usage=${py.repr(self.parser.usage)}, description=${py.repr(self.parser.description)}, formatter_class=<class 'argparse.HelpFormatter'>, conflict_handler='error', add_help=True)`,
      add_argument: (self, names, kw) => shownAction(addTo(self.parser, null, names, kw)),
      add_argument_group: (self, [title, description], kw) => {
        const g = group(self.parser, title ?? kw.title, description ?? kw.description);
        self.parser.groups.push(g.group);
        return g;
      },
      add_mutually_exclusive_group: (self, args, kw) => {
        const g = group(self.parser, null, null, { exclusive: true, required: !!kw.required });
        self.parser.exclusive.push(g.group);
        return g;
      },
      add_subparsers: (self, args, kw) => {
        const p = self.parser;
        const map = new Map();
        const before = p.actions.filter((a) => !optional(a)).map((a) => argsOf(a, a.dest));
        const a = {
          opts: [],
          dest: kw.dest ?? SUPPRESS,
          kind: "parsers",
          nargs: "A...",
          choices: null,
          map,
          pseudo: [],
          help: kw.help,
          metavar: kw.metavar,
          required: !!kw.required,
          default: undefined,
        };
        Object.defineProperty(a, "choices", { get: () => [...map.keys()] });
        p.actions.push(a);
        if (kw.title !== undefined || kw.description !== undefined)
          p.groups.push({ title: kw.title ?? "subcommands", description: kw.description, actions: [a] });
        else p.groups[0].actions.push(a);
        const adder = new Obj(Adder);
        adder.action = a;
        adder.prog = [kw.prog ?? p.prog, ...(kw.prog ? [] : before)].join(" ");
        adder.cls = Adder;
        adder.make = self.cls;
        return adder;
      },
      parse_args: (self, [list, space], kw) => {
        const ns = space ?? kw.namespace ?? new Obj(Namespace);
        const rest = parseWhole(self, argv(list ?? kw.args), ns);
        if (rest.length) py.call(py.attr(self, "error"), [`unrecognized arguments: ${rest.join(" ")}`]);
        return ns;
      },
      parse_known_args: (self, [list, space], kw) => {
        const ns = space ?? kw.namespace ?? new Obj(Namespace);
        return tuple([ns, parseWhole(self, argv(list ?? kw.args), ns)]);
      },
      set_defaults: (self, args, kw) => {
        Object.assign(self.parser.defaults, kw);
        for (const a of self.parser.actions) if (a.dest in kw) a.default = kw[a.dest];
      },
      get_default: (self, [k]) => {
        const a = self.parser.actions.find((x) => x.dest === k && x.default !== undefined);
        return a ? a.default : (self.parser.defaults[k] ?? null);
      },
      format_help: (self) => formatHelp(self.parser),
      format_usage: (self) => formatUsage(self.parser),
      print_help: (self, [to]) =>
        void (to ? py.call(py.attr(to, "write"), [formatHelp(self.parser)]) : kit.out(formatHelp(self.parser))),
      print_usage: (self, [to]) =>
        void (to ? py.call(py.attr(to, "write"), [formatUsage(self.parser)]) : kit.out(formatUsage(self.parser))),
      exit: (self, [status, message], kw) => {
        const text = message ?? kw.message;
        if (text) kit.err(str(text));
        throw py.err("SystemExit", status ?? kw.status ?? 0);
      },
      error: (self, [message]) => {
        kit.err(formatUsage(self.parser));
        py.call(py.attr(self, "exit"), [2, `${self.parser.prog}: error: ${str(message)}\n`]);
      },
    });
    const Adder = classOf("_SubParsersAction", "argparse", [], {
      add_parser: (self, [name], kw) => {
        const { help, aliases, ...rest } = kw;
        const a = self.action;
        const other = aliases ? [...py.iter(aliases)] : [];
        const made = py.call(self.make, [], Object.assign({ prog: `${self.prog} ${name}` }, rest));
        if (help !== undefined)
          a.pseudo.push({
            opts: [],
            dest: name,
            nargs: null,
            choices: null,
            help,
            metavar: name + (other.length ? ` (${other.join(", ")})` : ""),
          });
        for (const n of [name, ...other]) a.map.set(n, made);
        return made;
      },
    });
    const formatter = (name, base) => Object.assign(new Class(name, base ? [base] : []), { module: "argparse" });
    const HelpFormatter = formatter("HelpFormatter");
    return new Module("argparse", {
      ArgumentParser,
      Namespace,
      Action,
      ArgumentError,
      ArgumentTypeError,
      HelpFormatter,
      RawDescriptionHelpFormatter: formatter("RawDescriptionHelpFormatter", HelpFormatter),
      RawTextHelpFormatter: formatter("RawTextHelpFormatter", HelpFormatter),
      ArgumentDefaultsHelpFormatter: formatter("ArgumentDefaultsHelpFormatter", HelpFormatter),
      MetavarTypeHelpFormatter: formatter("MetavarTypeHelpFormatter", HelpFormatter),
      BooleanOptionalAction: Object.assign(() => null, { pyName: "BooleanOptionalAction" }),
      FileType: ([mode = "r"]) =>
        Object.assign(
          ([name]) => {
            if (name === "-") return /w|a/.test(mode) ? kit.sys("stdout") : kit.sys("stdin");
            try {
              return kit.open([name, mode], {});
            } catch (e) {
              if (!(e instanceof PyErr) || !e.obj.cls.is(ERRORS.OSError)) throw e;
              throw py.err(ArgumentTypeError, `can't open '${name}': ${str(e.obj)}`);
            }
          },
          { pyName: "FileType" },
        ),
      SUPPRESS,
      OPTIONAL: "?",
      ZERO_OR_MORE: "*",
      ONE_OR_MORE: "+",
      REMAINDER: "...",
      PARSER: "A...",
    });
  }

  /* ---------------------------------------------------------------- logging */
  function logging(py, kit) {
    const LEVEL = { CRITICAL: 50, FATAL: 50, ERROR: 40, WARN: 30, WARNING: 30, INFO: 20, DEBUG: 10, NOTSET: 0 };
    const names = new Map([
      [50, "CRITICAL"],
      [40, "ERROR"],
      [30, "WARNING"],
      [20, "INFO"],
      [10, "DEBUG"],
      [0, "NOTSET"],
    ]);
    const levelName = (n) => names.get(n) || `Level ${n}`;
    const levelOf = (l) => {
      if (typeof l === "number") return l;
      if (typeof l !== "string") throw py.err("TypeError", `Level not an integer or a valid string: ${py.repr(l)}`);
      const own = [...names].find(([, n]) => n === l);
      const n = own ? own[0] : LEVEL[l];
      if (n === undefined) throw py.err("ValueError", `Unknown level: ${py.repr(l)}`);
      return n;
    };
    const str = (v) => py.str(v);
    const write = (stream, text) => (stream ? void py.call(py.attr(stream, "write"), [text]) : kit.err(text));

    const messageOf = (r) => {
      const { msg, args } = r.attrs;
      const a = args instanceof T ? args : [];
      if (!a.length) return str(msg);
      return py.percent(str(msg), a.length === 1 && a[0] instanceof D && a[0].m.size ? a[0] : a);
    };
    const LogRecord = classOf("LogRecord", "logging", [], {
      getMessage: (self) => messageOf(self),
      __repr__: (self) =>
        `<LogRecord: ${self.attrs.name}, ${self.attrs.levelno}, ${self.attrs.pathname}, ${self.attrs.lineno}, "${str(self.attrs.msg)}">`,
    });
    const STYLES = { "%": "%(message)s", "{": "{message}", "$": "${message}" };
    const formatRecord = (f, r) => {
      const { _fmt: fmt, _style: style } = f.attrs;
      const values = r.attrs;
      if (style === "{") return py.call(py.attr(fmt, "format"), [], Object.assign({}, values));
      if (style === "$")
        return fmt.replace(/\$(?:\{(\w+)\}|(\w+))/g, (m, a, b) => (a || b in values ? str(values[a || b]) : m));
      return py.percent(fmt, new D(py, Object.entries(values)));
    };
    const Formatter = classOf("Formatter", "logging", [], {
      __init__: (self, [fmt, datefmt, style], kw) => {
        const st = style ?? kw.style ?? "%";
        const f = fmt ?? kw.fmt ?? STYLES[st];
        if (st === "%" && !/%\(\w+\)[#0+ -]*(\*|\d+)?(\.(\*|\d+))?[diouxefgcrsa%]/i.test(f))
          throw py.err("ValueError", `Invalid format '${f}' for '%' style`);
        Object.assign(self.attrs, { _fmt: f, datefmt: datefmt ?? kw.datefmt ?? null, _style: st });
      },
      formatTime: (self, [r, datefmt]) => {
        const f = datefmt ?? self.attrs.datefmt;
        const t = kit.time(r.at);
        return f
          ? kit.strftime(f, t)
          : `${kit.strftime("%Y-%m-%d %H:%M:%S", t)},${String(r.attrs.msecs.v ?? r.attrs.msecs)
              .padStart(3, "0")
              .slice(0, 3)}`;
      },
      formatException: (self, [info]) => (info && info.text ? info.text : ""),
      formatMessage: (self, [r]) => formatRecord(self, r),
      usesTime: (self) => /asctime/.test(self.attrs._fmt),
      format: (self, [r]) => {
        r.attrs.message = messageOf(r);
        if (/asctime/.test(self.attrs._fmt))
          r.attrs.asctime = py.call(py.attr(self, "formatTime"), [r, self.attrs.datefmt]);
        let text = formatRecord(self, r);
        if (r.attrs.exc_info && !r.attrs.exc_text)
          r.attrs.exc_text = py.call(py.attr(self, "formatException"), [r.attrs.exc_info]);
        if (r.attrs.exc_text) text = (text.endsWith("\n") ? text : text + "\n") + r.attrs.exc_text;
        if (r.attrs.stack_info) text += "\n" + r.attrs.stack_info;
        return text;
      },
    });
    const plain = () => py.call(Formatter, []);
    const passes = (self, r) =>
      self.attrs.filters.every((f) =>
        py.truth(f instanceof Obj && f.cls.find("filter") ? py.call(py.attr(f, "filter"), [r]) : py.call(f, [r])),
      );
    const filterable = {
      addFilter: (self, [f]) => void (self.attrs.filters.includes(f) || self.attrs.filters.push(f)),
      removeFilter: (self, [f]) => void (self.attrs.filters = self.attrs.filters.filter((x) => x !== f)),
      filter: (self, [r]) => passes(self, r),
    };
    const Filter = classOf("Filter", "logging", [], {
      __init__: (self, [name = ""]) => void (self.attrs.name = name),
      filter: (self, [r]) =>
        !self.attrs.name || r.attrs.name === self.attrs.name || r.attrs.name.startsWith(self.attrs.name + "."),
    });
    const Handler = classOf("Handler", "logging", [], {
      ...filterable,
      __init__: (self, [level], kw) =>
        void Object.assign(self.attrs, {
          level: levelOf(level ?? kw.level ?? 0),
          formatter: null,
          filters: [],
          name: null,
        }),
      setLevel: (self, [l]) => void (self.attrs.level = levelOf(l)),
      setFormatter: (self, [f]) => void (self.attrs.formatter = f),
      format: (self, [r]) => py.call(py.attr(self.attrs.formatter || plain(), "format"), [r]),
      handle: (self, [r]) => {
        if (!passes(self, r)) return false;
        py.call(py.attr(self, "emit"), [r]);
        return true;
      },
      emit: () => {
        throw py.err("NotImplementedError", "emit must be implemented by Handler subclasses");
      },
      flush: () => null,
      close: () => null,
      acquire: () => null,
      release: () => null,
    });
    const StreamHandler = classOf("StreamHandler", "logging", [Handler], {
      __init__: (self, [stream], kw) => {
        py.call(Handler.attrs.__init__, [self]);
        self.attrs.stream = stream ?? kw.stream ?? kit.sys("stderr");
        self.attrs.terminator = "\n";
      },
      emit: (self, [r]) => {
        const text = py.call(py.attr(self, "format"), [r]);
        write(self.attrs.stream, str(text) + self.attrs.terminator);
      },
      setStream: (self, [s]) => void (self.attrs.stream = s),
      __repr__: (self) =>
        `<StreamHandler ${py.repr(py.findAttr(self.attrs.stream, "name") ?? "")} (${levelName(self.attrs.level)})>`.replace(
          /'/g,
          "",
        ),
    });
    const FileHandler = classOf("FileHandler", "logging", [StreamHandler], {
      __init__: (self, [name, mode], kw) => {
        const file = name ?? kw.filename;
        py.call(Handler.attrs.__init__, [self]);
        self.attrs.baseFilename = kit.path(file);
        self.attrs.terminator = "\n";
        self.attrs.stream = kit.open([file, mode ?? kw.mode ?? "a"], {});
      },
    });
    const NullHandler = classOf("NullHandler", "logging", [Handler], { emit: () => null, handle: () => null });

    const loggers = new Map();
    const parentOf = (l) => {
      let n = l.attrs.name;
      while (n.includes(".")) {
        n = n.slice(0, n.lastIndexOf("."));
        if (loggers.has(n)) return loggers.get(n);
      }
      return l === root ? null : root;
    };
    let off = 0;
    const effective = (l) => {
      for (let x = l; x; x = parentOf(x)) if (x.attrs.level) return x.attrs.level;
      return 0;
    };
    const deliver = (l, r) => {
      let found = 0;
      for (let x = l; x; x = py.truth(x.attrs.propagate) ? parentOf(x) : null)
        for (const h of x.attrs.handlers) {
          found++;
          if (r.attrs.levelno >= h.attrs.level) py.call(py.attr(h, "handle"), [r]);
        }
      // without any handler: warnings and worse, the text alone
      if (!found && r.attrs.levelno >= 30) kit.err(py.call(py.attr(plain(), "format"), [r]) + "\n");
    };
    const log = (l, level, [msg, ...args], kw = {}) => {
      if (level < effective(l) || level <= off) return;
      const f = py.frames[Math.max(0, py.frames.length - (kw.stacklevel ?? 1))];
      const now = kit.now();
      const r = new Obj(LogRecord, {
        name: l.attrs.name,
        msg,
        args: tuple(args),
        levelname: levelName(level),
        levelno: level,
        pathname: f.file || kit.file,
        filename: (f.file || kit.file).replace(/.*\//, ""),
        module: (f.file || kit.file).replace(/.*\//, "").replace(/\.py$/, ""),
        exc_info: null,
        exc_text: null,
        stack_info: null,
        lineno: f.line,
        funcName: f.name,
        created: new IG.python.F(now / 1000 + 0.417),
        msecs: new IG.python.F(417),
        relativeCreated: new IG.python.F(12.5),
        thread: 140213948729152n,
        threadName: "MainThread",
        processName: "MainProcess",
        process: kit.pid(),
        taskName: null,
      });
      r.at = now;
      const why = kw.exc_info;
      if (why !== undefined && py.truth(why)) {
        const e = why instanceof Obj && why.err ? why.err : py.handling;
        r.attrs.exc_info = e
          ? Object.assign(tuple([e.obj.cls, e.obj, null]), { text: py.traceback(e).replace(/\n$/, "") })
          : Object.assign(tuple([null, null, null]), { text: "NoneType: None" });
      }
      for (const [k, v] of kw.extra ? kw.extra.list : []) {
        if (k in r.attrs) throw py.err("KeyError", `Attempt to overwrite ${py.repr(k)} in LogRecord`);
        r.attrs[k] = v;
      }
      if (passes(l, r)) deliver(l, r);
    };
    const levels = { debug: 10, info: 20, warning: 30, warn: 30, error: 40, critical: 50, fatal: 50 };
    const Logger = classOf("Logger", "logging", [], {
      ...filterable,
      __init__: (self, [name, level], kw) =>
        void Object.assign(self.attrs, {
          name: name ?? kw.name,
          level: levelOf(level ?? 0),
          handlers: [],
          filters: [],
          propagate: true,
          disabled: false,
        }),
      ...Object.fromEntries(
        Object.entries(levels).map(([n, v]) => [n, (self, args, kw) => void log(self, v, args, kw)]),
      ),
      exception: (self, args, kw) => void log(self, 40, args, Object.assign({ exc_info: true }, kw)),
      log: (self, /** @type {any[]} */ [l, ...args], kw) => void log(self, levelOf(l), /** @type {[any]} */ (args), kw),
      setLevel: (self, [l]) => void (self.attrs.level = levelOf(l)),
      addHandler: (self, [h]) => void (self.attrs.handlers.includes(h) || self.attrs.handlers.push(h)),
      removeHandler: (self, [h]) => void (self.attrs.handlers = self.attrs.handlers.filter((x) => x !== h)),
      hasHandlers: (self) => {
        for (let x = self; x; x = py.truth(x.attrs.propagate) ? parentOf(x) : null)
          if (x.attrs.handlers.length) return true;
        return false;
      },
      isEnabledFor: (self, [l]) => l > off && l >= effective(self),
      getEffectiveLevel: (self) => effective(self),
      getChild: (self, [n]) => logger(self === root ? n : `${self.attrs.name}.${n}`),
      __repr__: (self) =>
        `<${self === root ? "RootLogger" : "Logger"} ${self.attrs.name} (${levelName(effective(self))})>`,
    });
    const root = py.call(Logger, ["root", 30]);
    const logger = (n) => {
      if (n === null || n === undefined || n === "" || n === "root") return root;
      if (!loggers.has(n)) loggers.set(n, py.call(Logger, [n]));
      return loggers.get(n);
    };
    const basicConfig = (args, kw) => {
      const bad = Object.keys(kw).find(
        (k) => !/^(filename|filemode|format|datefmt|style|level|stream|handlers|force|encoding|errors)$/.test(k),
      );
      if (kw.force) root.attrs.handlers = [];
      if (root.attrs.handlers.length) return null;
      if (kw.handlers && (kw.stream || kw.filename))
        throw py.err("ValueError", "'stream' or 'filename' should not be specified together with 'handlers'");
      if (kw.stream && kw.filename)
        throw py.err("ValueError", "'stream' and 'filename' should not be specified together");
      const hs = kw.handlers
        ? [...py.iter(kw.handlers)]
        : [
            kw.filename
              ? py.call(FileHandler, [kw.filename, kw.filemode ?? "a"])
              : py.call(StreamHandler, kw.stream ? [kw.stream] : []),
          ];
      const st = kw.style ?? "%";
      const fmt =
        kw.format ??
        {
          "%": "%(levelname)s:%(name)s:%(message)s",
          "{": "{levelname}:{name}:{message}",
          "$": "${levelname}:${name}:${message}",
        }[st];
      const f = py.call(Formatter, [fmt, kw.datefmt ?? null, st]);
      for (const h of hs) {
        if (!h.attrs.formatter) h.attrs.formatter = f;
        root.attrs.handlers.push(h);
      }
      if (kw.level !== undefined && kw.level !== null) root.attrs.level = levelOf(kw.level);
      if (bad) throw py.err("ValueError", `Unrecognised argument(s): ${bad}`);
      return null;
    };
    const top = (level, more) => (args, kw) => {
      if (!root.attrs.handlers.length) basicConfig([], {});
      log(root, level, args, Object.assign({}, more, kw));
      return null;
    };
    const Adapter = classOf("LoggerAdapter", "logging", [], {
      __init__: (self, [l, extra], kw) =>
        void Object.assign(self.attrs, { logger: l, extra: extra ?? kw.extra ?? null }),
      process: (self, [msg, kw]) =>
        tuple([msg, new D(py, [...kw.list.filter(([k]) => k !== "extra"), ["extra", self.attrs.extra]])]),
      ...Object.fromEntries(
        Object.entries(levels).map(([n, v]) => [
          n,
          (self, [msg, ...args], kw) => {
            const [m, k] = py.call(py.attr(self, "process"), [msg, new D(py, Object.entries(kw))]);
            log(self.attrs.logger, v, [m, ...args], Object.fromEntries(k.list));
          },
        ]),
      ),
    });
    const m = new Module("logging", {
      ...LEVEL,
      BASIC_FORMAT: "%(levelname)s:%(name)s:%(message)s",
      basicConfig,
      getLogger: ([n], kw) => logger(n ?? kw.name),
      getLevelName: ([l]) => (typeof l === "string" ? (LEVEL[l] ?? `Level ${l}`) : levelName(l)),
      addLevelName: ([n, name]) => void names.set(n, name),
      disable: ([l = 50]) => void (off = levelOf(l)),
      shutdown: () => null,
      captureWarnings: () => null,
      ...Object.fromEntries(Object.entries(levels).map(([n, v]) => [n, top(v)])),
      exception: top(40, { exc_info: true }),
      log: ([l, ...a], kw) => top(levelOf(l))(a, kw),
      Logger,
      LoggerAdapter: Adapter,
      LogRecord,
      Formatter,
      Filter,
      Handler,
      StreamHandler,
      FileHandler,
      NullHandler,
      root,
    });

    /* -------- logging.handlers and logging.config */
    const Rotating = (name) =>
      classOf(name, "logging.handlers", [FileHandler], {
        __init__: (self, args, kw) => py.call(FileHandler.attrs.__init__, [self, kw.filename ?? args[0]]),
      });
    m.attrs.handlers = new Module("logging.handlers", {
      RotatingFileHandler: Rotating("RotatingFileHandler"),
      TimedRotatingFileHandler: Rotating("TimedRotatingFileHandler"),
      SysLogHandler: classOf("SysLogHandler", "logging.handlers", [Handler], {
        __init__: (self) => py.call(Handler.attrs.__init__, [self]),
        emit: (self, [r]) => kit.syslog(str(py.call(py.attr(self, "format"), [r])), r.attrs.levelno),
      }),
    });
    const dictConfig = ([c]) => {
      const get = (d, k) => (d instanceof D ? d.get(k) : undefined);
      const each = (d) => (d instanceof D ? d.list : []);
      const load = (path) => {
        if (typeof path !== "string") return path;
        const parts = path.split(".");
        const own = { logging: m };
        let x = own[parts[0]] || py.load(parts[0]);
        for (const n of parts.slice(1)) x = py.attr(x, n);
        return x;
      };
      const stream = (s) => (typeof s === "string" ? kit.sys(s.replace(/.*\./, "")) : s);
      const formats = new Map(
        each(get(c, "formatters")).map(([n, f]) => {
          const cls = get(f, "()") ?? get(f, "class");
          return [
            n,
            py.call(cls ? load(cls) : Formatter, [
              get(f, "format") ?? null,
              get(f, "datefmt") ?? null,
              get(f, "style") ?? "%",
            ]),
          ];
        }),
      );
      const handlers = new Map(
        each(get(c, "handlers")).map(([n, h]) => {
          const own = Object.fromEntries(h.list.filter(([k]) => !/^(class|formatter|level|filters)$/.test(k)));
          if (own.stream) own.stream = stream(own.stream);
          const made = py.call(load(get(h, "class")), [], own);
          if (get(h, "level") !== undefined) made.attrs.level = levelOf(get(h, "level"));
          const f = get(h, "formatter");
          if (f !== undefined) {
            if (!formats.has(f)) throw py.err("ValueError", `Unable to configure handler ${py.repr(n)}`);
            made.attrs.formatter = formats.get(f);
          }
          return [n, made];
        }),
      );
      const setUp = (l, d) => {
        if (get(d, "level") !== undefined) l.attrs.level = levelOf(get(d, "level"));
        if (get(d, "handlers") !== undefined)
          l.attrs.handlers = [...get(d, "handlers")].map((n) => {
            if (!handlers.has(n)) throw py.err("ValueError", `Unable to configure logger`);
            return handlers.get(n);
          });
        if (get(d, "propagate") !== undefined) l.attrs.propagate = get(d, "propagate");
      };
      if (get(c, "version") !== 1)
        throw py.err(
          "ValueError",
          get(c, "version") === undefined
            ? "dictionary doesn't specify a version"
            : `Unsupported version: ${py.repr(get(c, "version"))}`,
        );
      for (const [n, d] of each(get(c, "loggers"))) setUp(logger(n), d);
      if (get(c, "root")) setUp(root, get(c, "root"));
      return null;
    };
    m.attrs.config = new Module("logging.config", { dictConfig });
    return m;
  }

  IG.pyTools = { argparse, logging };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
