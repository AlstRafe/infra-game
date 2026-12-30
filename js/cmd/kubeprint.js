/* What kubectl writes: the tables of `kubectl get`, YAML and JSON as Go prints them, JSONPath, custom columns and Go
 * templates. The objects come from js/sim/kubelive.js as the API server gives them out. */
(function (IG) {
  "use strict";
  const U = IG.util;

  /** What kubectl says when it cannot go on. */
  class PrintError extends Error {}
  const no = (text) => {
    throw new PrintError(text);
  };

  /* ================================================================ columns */
  const wide = (s) => (/[^\0-\x7f]/.test(s) ? [...s].length : s.length);
  /** Text with tabs as Go's text/tabwriter sets it: a column goes on as long as every line has a cell in it.
   * stop: the columns begin at tab stops, and the gaps are tabs. */
  function tabs(text, min = 0, pad = 2, stop = 0) {
    const gap = (cell, width) =>
      stop ? "\t".repeat(Math.ceil((width - wide(cell)) / stop)) : " ".repeat(Math.max(0, width - wide(cell)));
    const lines = text.split("\n").map((l) => l.split("\t"));
    const out = [];
    const widths = [];
    const write = (from, to) => {
      for (const line of lines.slice(from, to))
        out.push(line.map((c, j) => (j < widths.length ? c + gap(c, widths[j] || 0) : c)).join(""));
    };
    const format = (from, to) => {
      const col = widths.length;
      const has = (i) => i < to && col < lines[i].length - 1;
      let begin = from;
      for (let i = from; i < to; i++) {
        if (!has(i)) continue;
        write(begin, i);
        begin = i;
        let width = min;
        for (; has(i); i++) width = Math.max(width, wide(lines[i][col]) + pad);
        widths.push(stop ? Math.ceil(width / stop) * stop : width);
        format(begin, i);
        widths.pop();
        begin = i;
      }
      write(begin, to);
    };
    format(0, lines.length);
    return out.join("\n");
  }
  /** A table of kubectl get: at least six characters a column and three spaces after it. */
  const table = (rows) => tabs(rows.map((r) => r.join("\t")).join("\n"), 6, 3);

  /* ================================================================ how long ago */
  /** 45s, 2m30s, 15m, 3h20m, 30h, 5d4h, 40d, 2y30d: the more, the rougher. */
  function ago(ms) {
    if (!(ms >= 0)) return ms > -2000 ? "0s" : "<invalid>";
    const s = Math.floor(ms / 1000);
    if (s < 120) return `${s}s`;
    const m = Math.floor(s / 60);
    const two = (a, x, b, y) => a + x + (b ? b + y : "");
    if (m < 10) return two(m, "m", s % 60, "s");
    if (m < 180) return `${m}m`;
    const h = Math.floor(m / 60);
    if (h < 8) return two(h, "h", m % 60, "m");
    if (h < 48) return `${h}h`;
    const d = Math.floor(h / 24);
    if (d < 8) return two(d, "d", h % 24, "h");
    if (d < 730) return `${d}d`;
    const y = Math.floor(d / 365);
    return y < 8 ? two(y, "y", d % 365, "d") : `${y}y`;
  }
  /** When an event was first and last seen, and how often: the older form of events or that of the scheduler. */
  function moments(e) {
    const first = Date.parse(e.firstTimestamp || e.eventTime || "");
    const { series } = e;
    if (series) return { first, last: Date.parse(series.lastObservedTime), count: series.count };
    return { first, last: Date.parse(e.lastTimestamp || "") || first, count: e.count || 1 };
  }

  /* ================================================================ YAML */
  // letters come after everything else, numbers in the names count as numbers (yaml.v2 in Go)
  function natural(a, b) {
    const x = [...a];
    const y = [...b];
    const letter = (c) => /\p{L}/u.test(c);
    const digit = (c) => c >= "0" && c <= "9";
    for (let i = 0; i < x.length && i < y.length; i++) {
      if (x[i] === y[i]) continue;
      const [la, lb] = [letter(x[i]), letter(y[i])];
      if (la && lb) return x[i] < y[i] ? -1 : 1;
      if (la || lb) return lb ? -1 : 1;
      const number = (s) => {
        let end = i;
        while (end < s.length && digit(s[end])) end++;
        return [Number(s.slice(i, end).join("") || 0), end];
      };
      const [[na, ea], [nb, eb]] = [number(x), number(y)];
      if (na !== nb) return na - nb;
      if (ea !== eb) return ea - eb;
      return x[i] < y[i] ? -1 : 1;
    }
    return x.length - y.length;
  }
  // a text that YAML would read as something else: true, a number, a date
  const OTHER =
    /^(?:|~|null|Null|NULL|true|True|TRUE|false|False|FALSE|y|Y|yes|Yes|YES|on|On|ON|n|N|no|No|NO|off|Off|OFF|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN)|[-+]?(?:0b[01_]+|0o?[0-7_]+|0x[0-9a-fA-F_]+|[0-9][0-9_]*)|[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?|[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+(?:\.[0-9_]*)?|\d{4}-\d\d?-\d\d?(?:(?:[Tt]|\s+)\d\d?:\d\d?:\d\d?(?:\.\d*)?\s*(?:Z|[-+]\d\d:?\d\d)?)?)$/;
  const ODD = /[\0-\x09\x0b-\x1f\x7f-\x9f\ud800-\udfff\ufeff\ufffe\uffff]/;
  const ESCAPES = { "\0": "0", "\x07": "a", "\b": "b", "\t": "t", "\n": "n", "\v": "v", "\f": "f", "\r": "r" };
  Object.assign(ESCAPES, { "\x1b": "e", '"': '"', "\\": "\\", "\x85": "N", "\u2028": "L", "\u2029": "P" });
  function escaped(ch) {
    if (ESCAPES[ch]) return "\\" + ESCAPES[ch];
    const code = ch.codePointAt(0);
    const hex = (n) => code.toString(16).toUpperCase().padStart(n, "0");
    if (code > 0xffff) return "\\U" + hex(8);
    if (!ODD.test(ch)) return ch;
    return code < 256 ? "\\x" + hex(2) : "\\u" + hex(4);
  }
  /** A text behind `at` columns, whose next lines stand at `indent`: a line ends at the first space after column 80. */
  function folded(text, at, indent, quote) {
    const out = [];
    let line = quote;
    let col = at + quote.length;
    const chars = [...text];
    let space = false;
    chars.forEach((ch, i) => {
      const last = i === chars.length - 1;
      const inner = quote ? i > 0 && !last : true;
      if (ch === " " && !space && col > 80 && inner && (quote === '"' || chars[i + 1] !== " ")) {
        out.push(line);
        line = " ".repeat(indent) + (chars[i + 1] === " " ? "\\" : "");
        col = line.length;
      } else {
        const shown = quote === '"' ? escaped(ch) : quote && ch === "'" ? "''" : ch;
        line += shown;
        col += [...shown].length;
      }
      space = ch === " ";
    });
    return out.concat(line + quote).join("\n");
  }
  /** One value that is no list and no mapping, as it stands after the column `at`. */
  function scalar(v, at, indent, key = false) {
    if (v === null || v === undefined) return "null";
    if (typeof v !== "string") return String(v);
    const odd = ODD.test(v);
    if (v.includes("\n") && !key && !odd && !/ \n| $/.test(v)) {
      const hint = /^[ \n]/.test(v) ? "2" : "";
      const chomp = !v.endsWith("\n") ? "-" : v === "\n" || v.endsWith("\n\n") ? "+" : "";
      const body = v.replace(/\n$/, "").split("\n");
      return `|${hint}${chomp}\n` + body.map((l) => (l ? " ".repeat(indent) + l : "")).join("\n");
    }
    const width = key ? -Infinity : at;
    if (OTHER.test(v) || odd || v.includes("\n")) return folded(v, width, indent, '"');
    const marks = /^(?:[#,[\]{}&*!|>'"%@`]|[?:-](?:\s|$)|---|\.\.\.)|^\s|\s$|:(?:\s|$)|\s#/.test(v);
    return folded(v, width, indent, marks ? "'" : "");
  }
  function yamlOf(v, ind, lead) {
    // lead: what stands in the first line already ("- " of a list)
    const pre = " ".repeat(ind);
    const first = (i) => (i || !lead ? pre : "");
    if (Array.isArray(v)) {
      return v
        .map((item, i) => {
          const start = first(i) + "- ";
          if (Array.isArray(item) ? item.length : U.isObj(item) && Object.keys(shownKeys(item)).length)
            return start + yamlOf(item, ind + 2, true);
          return start + leaf(item, ind + 2, ind + 2) + "\n";
        })
        .join("");
    }
    return shownKeys(v)
      .map((k, i) => {
        const x = v[k];
        const key = scalar(k, 0, 0, true) + ":";
        const start = first(i) + key;
        if (Array.isArray(x) && x.length) return `${start}\n${yamlOf(x, ind)}`;
        if (U.isObj(x) && shownKeys(x).length) return `${start}\n${yamlOf(x, ind + 2)}`;
        return `${start} ${leaf(x, ind + key.length + 1, ind + 2)}\n`;
      })
      .join("");
  }
  const shownKeys = (o) =>
    Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort(natural);
  const leaf = (x, at, indent) => (Array.isArray(x) ? "[]" : U.isObj(x) ? "{}" : scalar(x, at, indent));
  /** YAML as kubectl prints it: sorted keys, quotes where the type would change, long lines folded. */
  /** KYAML, a YAML that is easy to get right: every text in quotes, every map in braces. */
  function kyaml(o) {
    const key = (k) =>
      /^[A-Za-z_][\w./-]*$/.test(k) && !/^(y|n|yes|no|on|off|true|false|null)$/i.test(k) ? k : JSON.stringify(k);
    const filled = (e) => e && typeof e === "object" && !Array.isArray(e) && Object.keys(e).length;
    const line = (v, by) => {
      const more = `${by}  `;
      if (Array.isArray(v)) {
        if (!v.length) return "[]";
        if (v.every(filled)) return `[${v.map((e) => line(e, by)).join(", ")}]`;
        return `[\n${v.map((e) => `${more}${line(e, more)},\n`).join("")}${by}]`;
      }
      if (v === null || typeof v !== "object") return typeof v === "string" ? JSON.stringify(v) : String(v);
      const keys = Object.keys(v).filter((k) => v[k] !== undefined);
      if (!keys.length) return "{}";
      return `{\n${keys
        .sort()
        .map((k) => `${more}${key(k)}: ${line(v[k], more)},\n`)
        .join("")}${by}}`;
    };
    return `---\n${line(o, "")}\n`;
  }
  function yaml(v) {
    if (Array.isArray(v) ? v.length : U.isObj(v) && shownKeys(v).length) return yamlOf(v, 0);
    return leaf(v, 0, 2) + "\n";
  }

  /* ================================================================ JSON */
  const sorted = (v) =>
    Array.isArray(v)
      ? v.map(sorted)
      : U.isObj(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, sorted(v[k])]),
          )
        : v;
  const html = (s) => s.replace(/[<>&\u2028\u2029]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  /** JSON as Go prints it. own: the keys stay in the order they have. */
  const json = (v, own = false) => html(JSON.stringify(own ? v : sorted(v), null, 4)) + "\n";
  const compact = (v) => html(JSON.stringify(sorted(v)));

  /* ================================================================ JSONPath (k8s.io/client-go/util/jsonpath) */
  class PathError extends Error {}
  const bad = (text) => {
    throw new PathError(text);
  };
  const ENDS = new Set([undefined, " ", "\t", "\r", "\n", ".", ",", "[", "]", "$", "@", "{", "}"]);
  /** The parts of a template: {text} or a list of steps. */
  function parsePath(src) {
    let i = 0;
    const steps = (closed) => {
      const list = [];
      for (;;) {
        const c = src[i];
        if (c === undefined) {
          if (closed) bad("unclosed action");
          return list;
        }
        if (c === "}" && closed) {
          i++;
          return list;
        }
        if (/\s/.test(c) || c === "$" || c === "@") {
          i++;
          if (c === "@" && src[i] === undefined) list.push({ self: true });
          continue;
        }
        if (c === "[") {
          list.push(...bracket());
          continue;
        }
        if (c === '"' || c === "'") {
          let j = i + 1;
          while (j < src.length && src[j] !== c) j += src[j] === "\\" ? 2 : 1;
          if (j >= src.length) bad("unterminated quoted string");
          const words = src
            .slice(i + 1, j)
            .replace(/\\'/g, "'")
            .replace(/(^|[^\\])"/g, '$1\\"');
          let text;
          try {
            text = JSON.parse(`"${words}"`);
          } catch (e) {
            bad("invalid syntax");
          }
          list.push({ text });
          i = j + 1;
          continue;
        }
        if (/[-+\d]/.test(c)) {
          const [n] = /^[-+]?[\d.]+/.exec(src.slice(i)) || [c];
          i += n.length;
          list.push({ text: Number(n) });
          continue;
        }
        if (c === ".") {
          const deep = src[i + 1] === ".";
          i += deep ? 2 : 1;
          let j = i;
          while (!ENDS.has(src[j])) j += src[j] === "\\" ? 2 : 1;
          const name = src.slice(i, j).replace(/\\/g, "");
          i = j;
          if (deep) list.push({ deep: name });
          else if (name === "*") list.push({ all: true });
          else if (name || src[j] !== "[") list.push({ field: name });
          continue;
        }
        const [word] = /^\w+/.exec(src.slice(i)) || [];
        if (!word)
          bad(
            `unrecognized character in action: U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")} '${c}'`,
          );
        i += word.length;
        if (word === "range" || word === "end") list.push({ [word]: true });
        else if (word === "true" || word === "false") list.push({ text: word === "true" });
        else bad(`unrecognized identifier ${word}`);
      }
    };
    const bracket = () => {
      if (src.startsWith("[?(", i)) {
        const from = (i += 3);
        let quote = "";
        for (; src[i] !== ")" || quote; i++) {
          if (src[i] === undefined || src[i] === "\n") bad("unterminated filter");
          if (/["']/.test(src[i])) quote = quote === src[i] && src[i - 1] !== "\\" ? "" : quote || src[i];
        }
        const text = src.slice(from, i);
        if (src[i + 1] !== "]") bad("unclosed array expect ]");
        i += 2;
        const [, left, op, right] = /^([^!<>=]+)([!<>=]+)(.+?)$/.exec(text) || [];
        if (!op) return [{ filter: [inner(text)] }];
        return [{ filter: [inner(left), op, inner(right)] }];
      }
      const end = src.indexOf("]", i);
      if (end < 0) bad("unterminated array");
      let text = src.slice(i + 1, end);
      i = end + 1;
      if (text === "*") text = ":";
      if (text.includes(",")) return [{ union: text.split(",").map((t) => parsePath.inside(`[${t.trim()}]`)) }];
      const [, key] = /^'([^']*)'$/.exec(text) || [];
      if (key !== undefined) return parsePath.inside(`.${key}`);
      const m = /^(-?\d*)(:-?\d*)?(:-?\d*)?$/.exec(text);
      if (!m) bad(`invalid array index ${text}`);
      const at = (t) => (t === undefined || t === "" || t === ":" ? undefined : Number(t.replace(":", "")));
      return [{ slice: [at(m[1]), m[2] === undefined ? null : at(m[2]), at(m[3])] }];
    };
    const inner = (text) => parsePath.inside(text.trim());
    if (parsePath.bare) return steps(false);
    const parts = [];
    while (i < src.length) {
      const open = src.indexOf("{", i);
      if (open < 0) {
        parts.push({ text: src.slice(i) });
        break;
      }
      if (open > i) parts.push({ text: src.slice(i, open) });
      i = open + 1;
      parts.push({ steps: steps(true) });
    }
    return parts;
  }
  parsePath.bare = false;
  /** The steps of an expression that stands without braces. */
  parsePath.inside = (text) => {
    const was = parsePath.bare;
    parsePath.bare = true;
    try {
      return /** @type {any[]} */ (parsePath(text));
    } finally {
      parsePath.bare = was;
    }
  };
  const OPS = {
    "==": (a, b) => a === b,
    "!=": (a, b) => a !== b,
    "<": (a, b) => a < b,
    ">": (a, b) => a > b,
    "<=": (a, b) => a <= b,
    ">=": (a, b) => a >= b,
  };
  /** What an expression finds in a value: a list. */
  function walk(steps, value) {
    let now = [value];
    for (const s of steps) {
      if ("text" in s) now = [s.text];
      else if (s.field !== undefined)
        now = now.flatMap((v) => (s.field === "" ? [v] : U.isObj(v) && s.field in v ? [v[s.field]] : []));
      else if (s.all) now = now.flatMap((v) => (v && typeof v === "object" ? Object.values(sorted(v)) : []));
      else if (s.deep !== undefined) {
        const found = [];
        const down = (v) => {
          if (!v || typeof v !== "object") return;
          if (!s.deep) found.push(v);
          else if (U.isObj(v) && s.deep in v) found.push(v[s.deep]);
          for (const x of Object.values(Array.isArray(v) ? v : sorted(v))) down(x);
        };
        now.forEach(down);
        now = found;
      } else if (s.union) now = now.flatMap((v) => s.union.flatMap((u) => walk(u, v)));
      else if (s.filter) {
        const [left, op, right] = s.filter;
        now = now.flatMap((v) => {
          if (!Array.isArray(v))
            return v === null || v === undefined
              ? []
              : bad(`${goText(v)} is not array or slice and cannot be filtered`);
          return v.filter((x) => {
            const l = walk(left, x);
            if (!op) return l.length > 0 && l[0] !== undefined;
            if (!l.length) return false;
            if (l.length > 1) bad("can only compare one element at a time");
            const r = walk(right, x);
            if (!r.length) return false;
            if (!OPS[op]) bad(`unrecognized filter operator ${op}`);
            return OPS[op](l[0], r[0]);
          });
        });
      } else if (s.slice)
        now = now.flatMap((v) => {
          if (v === null || v === undefined) return [];
          if (!Array.isArray(v)) return bad(`${goText(v)} is not array or slice`);
          const n = v.length;
          const [from, to, step = 1] = s.slice;
          if (to === null) {
            const at = from === undefined ? 0 : from;
            if (at >= n || at < -n) bad(`array index out of bounds: index ${at}, length ${n}`);
            return [v[at < 0 ? at + n : at]];
          }
          if (step <= 0) bad("step must be > 0");
          return v.slice(from === undefined ? 0 : from, to === undefined ? n : to).filter((_, i) => i % step === 0);
        });
    }
    return now;
  }
  /** A value as Go's %v prints it. */
  function goText(v) {
    if (v === null || v === undefined) return "<nil>";
    if (Array.isArray(v)) return `[${v.map(goText).join(" ")}]`;
    if (U.isObj(v))
      return `map[${Object.keys(v)
        .sort()
        .map((k) => `${k}:${goText(v[k])}`)
        .join(" ")}]`;
    return String(v);
  }
  /** A value as Go's %#v prints it. */
  function goSyntax(v) {
    if (v === null || v === undefined) return "interface {}(nil)";
    if (Array.isArray(v)) return `[]interface {}{${v.map(goSyntax).join(", ")}}`;
    if (U.isObj(v))
      return `map[string]interface {}{${Object.keys(v)
        .sort()
        .map((k) => `${JSON.stringify(k)}:${goSyntax(v[k])}`)
        .join(", ")}}`;
    return typeof v === "string" ? JSON.stringify(v) : String(v);
  }
  /** The text of a JSONPath template for an object. */
  function jsonpath(template, obj, asJson = false) {
    let parts;
    try {
      parts = parsePath(template);
    } catch (e) {
      if (!(e instanceof PathError)) throw e;
      return no(`error: error parsing jsonpath ${template}, ${e.message}`);
    }
    const flat = parts.flatMap((p) => {
      if (!p.steps) return [p];
      // {range …} and {end} stand alone; {.a}{.b} are two results
      if (p.steps[0] && p.steps[0].range) return [{ range: p.steps.slice(1) }];
      if (p.steps[0] && p.steps[0].end) return [{ end: true }];
      return [p];
    });
    const show = (list) => {
      if (asJson) return json(list);
      return list
        .map((v) => (v && typeof v === "object" ? compact(v) : v === null || v === undefined ? "" : String(v)))
        .join(" ");
    };
    const run = (from, to, value) => {
      let out = "";
      for (let i = from; i < to; i++) {
        const p = flat[i];
        if (p.range) {
          let end = i + 1;
          for (let depth = 1; end < to; end++) {
            if (flat[end].range) depth++;
            if (flat[end].end && !--depth) break;
          }
          for (const item of walk(p.range, value)) out += run(i + 1, Math.min(end, to), item);
          i = end;
        } else if (p.end) bad("not in range, nothing to end");
        else if (p.steps) out += p.steps.length ? show(walk(p.steps, value)) : "";
        else out += p.text;
      }
      return out;
    };
    try {
      return run(0, flat.length, obj);
    } catch (e) {
      if (!(e instanceof PathError)) throw e;
      return no(
        `error: error executing jsonpath ${JSON.stringify(template)}: Error executing template: ${e.message}. Printing more information for debugging the template:\n\ttemplate was:\n\t\t${template}\n\tobject given to jsonpath engine was:\n\t\t${goSyntax(obj)}\n\n`,
      );
    }
  }
  /** "metadata.name", ".metadata.name" and "{.metadata.name}" mean the same for --sort-by and custom columns. */
  function relaxed(path) {
    const m = /^\{\.?([^{}]+)\}$|^\.?([^{}]+)$/.exec(path);
    if (!m)
      no(
        "error: unexpected path string, expected a 'name1.name2' or '.name1.name2' or '{name1.name2}' or '{.name1.name2}'",
      );
    try {
      return parsePath.inside(`.${m[1] || m[2]}`);
    } catch (e) {
      if (!(e instanceof PathError)) throw e;
      return no(`error: ${e.message}`);
    }
  }
  const find = (steps, obj) => {
    try {
      return walk(steps, obj);
    } catch (e) {
      if (!(e instanceof PathError)) throw e;
      return no(`error: ${e.message}`);
    }
  };

  /* ================================================================ the columns of every kind */
  const none = (s) => (s === undefined || s === null || s === "" ? "<none>" : String(s));
  /** {a: "1", b: "2"} → a=1,b=2 */
  const pairs = (o, by = ",") =>
    Object.keys(o || {})
      .sort()
      .map((k) => `${k}=${o[k]}`)
      .join(by);
  /** A selector with matchLabels and matchExpressions, or a map of labels. */
  function selector(s) {
    if (!s) return "<none>";
    if (!s.matchLabels && !s.matchExpressions) return pairs(s.matchLabels ? s.matchLabels : s) || "<none>";
    const more = (s.matchExpressions || []).map((e) => {
      const list = `(${(e.values || []).slice().sort().join(",")})`;
      return { In: `${e.key} in ${list}`, NotIn: `${e.key} notin ${list}`, Exists: e.key, DoesNotExist: `!${e.key}` }[
        e.operator
      ];
    });
    return [pairs(s.matchLabels)].concat(more).filter(Boolean).join(",") || "<none>";
  }
  const yes = (b) => (b ? "True" : "False");
  const MODES = { ReadWriteOnce: "RWO", ReadOnlyMany: "ROX", ReadWriteMany: "RWX", ReadWriteOncePod: "RWOP" };
  const modes = (list) => [...new Set(list || [])].map((m) => MODES[m] || m).join(",");
  const boxes = (spec) => [
    (spec.containers || []).map((c) => c.name).join(","),
    (spec.containers || []).map((c) => c.image).join(","),
  ];
  /** The first n of a list and how many more there are. */
  const few = (list, n = 3, more = (k) => ` + ${k} more...`) =>
    list.slice(0, n).join(",") + (list.length > n ? more(list.length - n) : "");
  const ports = (s) =>
    (s.ports || []).map((p) => `${p.port}${p.nodePort ? ":" + p.nodePort : ""}/${p.protocol || "TCP"}`).join(",") ||
    "<none>";
  const balancers = (o) =>
    (((o.status || {}).loadBalancer || {}).ingress || []).map((i) => i.ip || i.hostname).join(",");
  function externalIp(o) {
    const own = (o.spec.externalIPs || []).join(",");
    if (o.spec.type === "ExternalName") return o.spec.externalName;
    if (o.spec.type === "LoadBalancer") return [balancers(o), own].filter(Boolean).join(",") || "<pending>";
    return own || "<none>";
  }
  /** cpu: 12%/50%, memory: 20Mi/100Mi */
  function targets(h) {
    const now = (h.status || {}).currentMetrics || [];
    const list = (h.spec.metrics || []).map((m) => {
      const part = { Resource: "resource", ContainerResource: "containerResource", Pods: "pods", Object: "object" };
      const is = m[part[m.type] || "external"] || {};
      const cur = now.find((c) => c.type === m.type && (c[part[m.type]] || {}).name === is.name);
      const has = (cur && cur[part[m.type]].current) || {};
      const t = is.target || {};
      const name = is.name ? `${is.name}: ` : "";
      if (t.averageUtilization !== undefined)
        return `${name}${has.averageUtilization === undefined ? "<unknown>" : has.averageUtilization + "%"}/${t.averageUtilization}%`;
      return `${name}${has.averageValue || has.value || "<unknown>"}/${t.averageValue || t.value}`;
    });
    if (!list.length) return "<none>";
    return list.slice(0, 2).join(", ") + (list.length > 2 ? ` + ${list.length - 2} more...` : "");
  }
  const jobStatus = (o) => {
    const is = (t) => ((o.status || {}).conditions || []).some((c) => c.type === t && c.status === "True");
    if (is("Complete")) return "Complete";
    if (is("Failed")) return "Failed";
    if (o.metadata.deletionTimestamp) return "Terminating";
    return ["Suspended", "FailureTarget", "SuccessCriteriaMet"].find(is) || "Running";
  };
  function endpointList(o) {
    const list = (o.subsets || []).flatMap((s) =>
      s.ports && s.ports.length
        ? s.ports.flatMap((p) => (s.addresses || []).map((a) => `${a.ip}:${p.port}`))
        : (s.addresses || []).map((a) => a.ip),
    );
    return list.length ? few(list) : "<none>";
  }
  const roles = (n) => {
    const all = Object.keys(n.metadata.labels || {})
      .map((k) => (/^node-role\.kubernetes\.io\/(.+)$/.exec(k) || [])[1])
      .filter(Boolean);
    return [...new Set(all)].sort().join(",") || "<none>";
  };
  function nodeStatus(n) {
    const c = ((n.status || {}).conditions || []).find((x) => x.type === "Ready");
    return (
      (!c ? "Unknown" : c.status === "True" ? "Ready" : "NotReady") +
      ((n.spec || {}).unschedulable ? ",SchedulingDisabled" : "")
    );
  }
  const address = (n, type) => ((n.status.addresses || []).find((a) => a.type === type) || {}).address || "<none>";
  const people = (o, kind) =>
    (o.subjects || [])
      .filter((s) => s.kind === kind)
      .map((s) => (kind === "ServiceAccount" ? `${s.namespace}/${s.name}` : s.name))
      .join(", ");
  const bindings = {
    heads: ["ROLE", "AGE"],
    wide: ["USERS", "GROUPS", "SERVICEACCOUNTS"],
    row: (o, x) => [
      `${o.roleRef.kind}/${o.roleRef.name}`,
      x.age(o),
      people(o, "User"),
      people(o, "Group"),
      people(o, "ServiceAccount"),
    ],
  };
  const sets = {
    heads: ["DESIRED", "CURRENT", "READY", "AGE"],
    wide: ["CONTAINERS", "IMAGES", "SELECTOR"],
    row: (o, x) => [
      o.spec.replicas,
      o.status.replicas || 0,
      o.status.readyReplicas || 0,
      x.age(o),
      ...boxes(o.spec.template.spec),
      selector(o.spec.selector),
    ],
  };
  const created = { heads: ["CREATED AT"], row: (o) => [o.metadata.creationTimestamp] };
  const byType = (o) => Object.fromEntries(((o.status || {}).conditions || []).map((c) => [c.type, c]));
  /** The columns after NAME: heads, those of -o wide, and the cells of an object. x: {age(o), since(time), cl}. */
  const COLUMNS = {
    Pod: {
      heads: ["READY", "STATUS", "RESTARTS", "AGE"],
      wide: ["IP", "NODE", "NOMINATED NODE", "READINESS GATES"],
      row(o, x) {
        const st = o.status || {};
        const list = st.containerStatuses || [];
        const seen = x.cl.podOf.get(o);
        const s = seen
          ? x.cl.podStatus(seen)
          : { readyN: 0, total: o.spec.containers.length, display: st.phase, restarts: 0 };
        const side = (st.initContainerStatuses || []).filter((c) =>
          (o.spec.initContainers || []).some((i) => i.name === c.name && i.restartPolicy === "Always"),
        );
        const last = Math.max(
          ...list.concat(side).map((c) => Date.parse(((c.lastState || {}).terminated || {}).finishedAt || "") || 0),
          0,
        );
        return [
          `${s.readyN}/${s.total}`,
          s.display,
          s.restarts && last ? `${s.restarts} (${x.since(last)} ago)` : s.restarts,
          x.age(o),
          none(st.podIP),
          none(o.spec.nodeName),
          none(st.nominatedNodeName),
          "<none>",
        ];
      },
    },
    // OpenShift's own kinds; a CRD's columns show what is not set as <no value>
    SecurityContextConstraints: {
      heads: ["PRIV", "CAPS", "SELINUX", "RUNASUSER", "FSGROUP", "SUPGROUP", "PRIORITY", "READONLYROOTFS", "VOLUMES"],
      row: (o) => {
        const cell = (v) =>
          v === undefined || v === null ? "<no value>" : typeof v === "object" ? JSON.stringify(v) : v;
        return [
          o.allowPrivilegedContainer,
          o.allowedCapabilities,
          (o.seLinuxContext || {}).type,
          (o.runAsUser || {}).type,
          (o.fsGroup || {}).type,
          (o.supplementalGroups || {}).type,
          o.priority,
          o.readOnlyRootFilesystem,
          o.volumes,
        ].map(cell);
      },
    },
    ClusterVersion: {
      heads: ["VERSION", "AVAILABLE", "PROGRESSING", "SINCE", "STATUS"],
      row: (o, x) => {
        const { Available: on = {}, Progressing: busy = {} } = byType(o);
        return [
          (o.status.history || [{}])[0].version || "",
          on.status || "",
          busy.status || "",
          x.since(Date.parse(busy.lastTransitionTime)),
          busy.message || "",
        ];
      },
    },
    ClusterOperator: {
      heads: ["VERSION", "AVAILABLE", "PROGRESSING", "DEGRADED", "SINCE", "MESSAGE"],
      row: (o, x) => {
        const { Available: on = {}, Progressing: busy = {}, Degraded: bad = {} } = byType(o);
        const own = (o.status.versions || []).find((v) => v.name === "operator") || {};
        const why = [bad, busy, on].find((c, i) => c.message && c.status !== (i < 2 ? "False" : "True")) || {};
        return [
          own.version || "",
          on.status || "",
          busy.status || "",
          bad.status || "",
          x.since(Date.parse(on.lastTransitionTime)),
          why.message || "",
        ];
      },
    },
    PodTemplate: {
      heads: ["CONTAINERS", "IMAGES", "POD LABELS", "AGE"],
      row: (o, x) => [...boxes(o.template.spec), pairs(o.template.metadata.labels), x.age(o)],
    },
    ReplicaSet: sets,
    ReplicationController: sets,
    Deployment: {
      heads: ["READY", "UP-TO-DATE", "AVAILABLE", "AGE"],
      wide: ["CONTAINERS", "IMAGES", "SELECTOR"],
      row: (o, x) => [
        `${o.status.readyReplicas || 0}/${o.spec.replicas}`,
        o.status.updatedReplicas || 0,
        o.status.availableReplicas || 0,
        x.age(o),
        ...boxes(o.spec.template.spec),
        selector(o.spec.selector),
      ],
    },
    StatefulSet: {
      heads: ["READY", "AGE"],
      wide: ["CONTAINERS", "IMAGES"],
      row: (o, x) => [`${o.status.readyReplicas || 0}/${o.spec.replicas}`, x.age(o), ...boxes(o.spec.template.spec)],
    },
    DaemonSet: {
      heads: ["DESIRED", "CURRENT", "READY", "UP-TO-DATE", "AVAILABLE", "NODE SELECTOR", "AGE"],
      wide: ["CONTAINERS", "IMAGES", "SELECTOR"],
      row: (o, x) => [
        o.status.desiredNumberScheduled || 0,
        o.status.currentNumberScheduled || 0,
        o.status.numberReady || 0,
        o.status.updatedNumberScheduled || 0,
        o.status.numberAvailable || 0,
        pairs(o.spec.template.spec.nodeSelector) || "<none>",
        x.age(o),
        ...boxes(o.spec.template.spec),
        selector(o.spec.selector),
      ],
    },
    Job: {
      heads: ["STATUS", "COMPLETIONS", "DURATION", "AGE"],
      wide: ["CONTAINERS", "IMAGES", "SELECTOR"],
      row(o, x) {
        const s = o.status || {};
        const { completions: want, parallelism: side = 1 } = o.spec;
        const done = `${s.succeeded || 0}/${want === undefined ? (side > 1 ? `1 of ${side}` : 1) : want}`;
        const end = s.completionTime ? Date.parse(s.completionTime) : x.now;
        const took = s.startTime ? ago(end - Date.parse(s.startTime)) : "";
        return [jobStatus(o), done, took, x.age(o), ...boxes(o.spec.template.spec), selector(o.spec.selector)];
      },
    },
    CronJob: {
      heads: ["SCHEDULE", "TIMEZONE", "SUSPEND", "ACTIVE", "LAST SCHEDULE", "AGE"],
      wide: ["CONTAINERS", "IMAGES", "SELECTOR"],
      row: (o, x) => [
        o.spec.schedule,
        none(o.spec.timeZone),
        yes(o.spec.suspend),
        ((o.status || {}).active || []).length,
        (o.status || {}).lastScheduleTime ? x.since(Date.parse(o.status.lastScheduleTime)) : "<none>",
        x.age(o),
        ...boxes(o.spec.jobTemplate.spec.template.spec),
        selector(o.spec.jobTemplate.spec.selector),
      ],
    },
    Service: {
      heads: ["TYPE", "CLUSTER-IP", "EXTERNAL-IP", "PORT(S)", "AGE"],
      wide: ["SELECTOR"],
      row: (o, x) => [
        o.spec.type,
        none(o.spec.clusterIP),
        externalIp(o),
        ports(o.spec),
        x.age(o),
        pairs(o.spec.selector) || "<none>",
      ],
    },
    Ingress: {
      heads: ["CLASS", "HOSTS", "ADDRESS", "PORTS", "AGE"],
      row(o, x) {
        const hosts = (o.spec.rules || []).map((r) => r.host).filter(Boolean);
        const old = (o.metadata.annotations || {})["kubernetes.io/ingress.class"];
        return [
          none(o.spec.ingressClassName || old),
          hosts.length ? few(hosts) : "*",
          balancers(o),
          (o.spec.tls || []).length ? "80, 443" : "80",
          x.age(o),
        ];
      },
    },
    IngressClass: {
      heads: ["CONTROLLER", "PARAMETERS", "AGE"],
      star: "ingressclass.kubernetes.io/is-default-class",
      row(o, x) {
        const p = o.spec.parameters;
        return [o.spec.controller, p ? `${p.kind}${p.apiGroup ? "." + p.apiGroup : ""}/${p.name}` : "<none>", x.age(o)];
      },
    },
    Endpoints: { heads: ["ENDPOINTS", "AGE"], row: (o, x) => [endpointList(o), x.age(o)] },
    EndpointSlice: {
      heads: ["ADDRESSTYPE", "PORTS", "ENDPOINTS", "AGE"],
      row(o, x) {
        const all = (o.ports || []).map((p) => (p.port === undefined ? "*" : String(p.port)));
        const ips = (o.endpoints || []).flatMap((e) => e.addresses);
        return [o.addressType, all.length ? few(all) : "<unset>", ips.length ? few(ips) : "<unset>", x.age(o)];
      },
    },
    Node: {
      heads: ["STATUS", "ROLES", "AGE", "VERSION"],
      wide: ["INTERNAL-IP", "EXTERNAL-IP", "OS-IMAGE", "KERNEL-VERSION", "CONTAINER-RUNTIME"],
      row: (o, x) => [
        nodeStatus(o),
        roles(o),
        x.age(o),
        o.status.nodeInfo.kubeletVersion,
        address(o, "InternalIP"),
        address(o, "ExternalIP"),
        o.status.nodeInfo.osImage,
        `${o.status.nodeInfo.kernelVersion} (${o.status.nodeInfo.architecture})`,
        o.status.nodeInfo.containerRuntimeVersion,
      ],
    },
    Namespace: { heads: ["STATUS", "AGE"], row: (o, x) => [o.status.phase, x.age(o)] },
    Project: {
      heads: ["DISPLAY NAME", "STATUS"],
      row: (o) => [(o.metadata.annotations || {})["openshift.io/display-name"] || "", o.status.phase],
    },
    Secret: {
      heads: ["TYPE", "DATA", "AGE"],
      row: (o, x) => [o.type, Object.keys(o.data || {}).length, x.age(o)],
    },
    ConfigMap: {
      heads: ["DATA", "AGE"],
      row: (o, x) => [Object.keys(o.data || {}).length + Object.keys(o.binaryData || {}).length, x.age(o)],
    },
    PersistentVolume: {
      heads: [
        "CAPACITY",
        "ACCESS MODES",
        "RECLAIM POLICY",
        "STATUS",
        "CLAIM",
        "STORAGECLASS",
        "VOLUMEATTRIBUTESCLASS",
        "REASON",
        "AGE",
      ],
      wide: ["VOLUMEMODE"],
      row: (o, x) => [
        o.spec.capacity.storage,
        modes(o.spec.accessModes),
        o.spec.persistentVolumeReclaimPolicy,
        o.metadata.deletionTimestamp ? "Terminating" : o.status.phase,
        o.spec.claimRef ? `${o.spec.claimRef.namespace}/${o.spec.claimRef.name}` : "",
        o.spec.storageClassName || "",
        o.spec.volumeAttributesClassName || "<unset>",
        o.status.reason || "",
        x.age(o),
        o.spec.volumeMode || "Filesystem",
      ],
    },
    PersistentVolumeClaim: {
      heads: ["STATUS", "VOLUME", "CAPACITY", "ACCESS MODES", "STORAGECLASS", "VOLUMEATTRIBUTESCLASS", "AGE"],
      wide: ["VOLUMEMODE"],
      row(o, x) {
        const bound = !!o.spec.volumeName;
        return [
          o.metadata.deletionTimestamp ? "Terminating" : o.status.phase,
          o.spec.volumeName || "",
          bound ? (o.status.capacity || {}).storage || "" : "",
          bound ? modes(o.status.accessModes) : "",
          o.spec.storageClassName || "",
          o.spec.volumeAttributesClassName || "<unset>",
          x.age(o),
          o.spec.volumeMode || "Filesystem",
        ];
      },
    },
    StorageClass: {
      heads: ["PROVISIONER", "RECLAIMPOLICY", "VOLUMEBINDINGMODE", "ALLOWVOLUMEEXPANSION", "AGE"],
      star: "storageclass.kubernetes.io/is-default-class",
      row: (o, x) => [
        o.provisioner,
        o.reclaimPolicy || "Delete",
        o.volumeBindingMode || "Immediate",
        !!o.allowVolumeExpansion,
        x.age(o),
      ],
    },
    HorizontalPodAutoscaler: {
      heads: ["REFERENCE", "TARGETS", "MINPODS", "MAXPODS", "REPLICAS", "AGE"],
      row: (o, x) => [
        `${o.spec.scaleTargetRef.kind}/${o.spec.scaleTargetRef.name}`,
        targets(o),
        o.spec.minReplicas === undefined ? "<unset>" : o.spec.minReplicas,
        o.spec.maxReplicas,
        (o.status || {}).currentReplicas || 0,
        x.age(o),
      ],
    },
    PodDisruptionBudget: {
      heads: ["MIN AVAILABLE", "MAX UNAVAILABLE", "ALLOWED DISRUPTIONS", "AGE"],
      row: (o, x) => [
        o.spec.minAvailable === undefined ? "N/A" : o.spec.minAvailable,
        o.spec.maxUnavailable === undefined ? "N/A" : o.spec.maxUnavailable,
        (o.status || {}).disruptionsAllowed || 0,
        x.age(o),
      ],
    },
    NetworkPolicy: { heads: ["POD-SELECTOR", "AGE"], row: (o, x) => [selector(o.spec.podSelector), x.age(o)] },
    RoleBinding: bindings,
    ClusterRoleBinding: bindings,
    ResourceQuota: {
      heads: ["REQUEST", "LIMIT", "AGE"],
      row(o, x) {
        const { hard = {}, used = {} } = o.status || {};
        const show = (limits) =>
          Object.keys(hard)
            .sort()
            .filter((k) => /limits/.test(k) === limits)
            .map((k) => `${k}: ${used[k] || 0}/${hard[k]}`)
            .join(", ");
        return [show(false), show(true), x.age(o)];
      },
    },
    PriorityClass: {
      heads: ["VALUE", "GLOBAL-DEFAULT", "AGE", "PREEMPTIONPOLICY"],
      row: (o, x) => [o.value, !!o.globalDefault, x.age(o), o.preemptionPolicy || "PreemptLowerPriority"],
    },
    RuntimeClass: { heads: ["HANDLER", "AGE"], row: (o, x) => [o.handler, x.age(o)] },
    Lease: { heads: ["HOLDER", "AGE"], row: (o, x) => [o.spec.holderIdentity || "", x.age(o)] },
    ControllerRevision: {
      heads: ["CONTROLLER", "REVISION", "AGE"],
      row(o, x) {
        const by = (o.metadata.ownerReferences || []).find((r) => r.controller);
        const group = by && by.apiVersion.split("/")[0];
        return [by ? `${by.kind.toLowerCase()}.${group}/${by.name}` : "<none>", o.revision, x.age(o)];
      },
    },
    CSINode: { heads: ["DRIVERS", "AGE"], row: (o, x) => [(o.spec.drivers || []).length, x.age(o)] },
    CSIDriver: {
      heads: [
        "ATTACHREQUIRED",
        "PODINFOONMOUNT",
        "STORAGECAPACITY",
        "TOKENREQUESTS",
        "REQUIRESREPUBLISH",
        "MODES",
        "AGE",
      ],
      row: (o, x) => [
        o.spec.attachRequired !== false,
        !!o.spec.podInfoOnMount,
        !!o.spec.storageCapacity,
        (o.spec.tokenRequests || []).map((t) => t.audience).join(",") || "<unset>",
        !!o.spec.requiresRepublish,
        (o.spec.volumeLifecycleModes || ["Persistent"]).join(","),
        x.age(o),
      ],
    },
    VolumeAttachment: {
      heads: ["ATTACHER", "PV", "NODE", "ATTACHED", "AGE"],
      row: (o, x) => [
        o.spec.attacher,
        o.spec.source.persistentVolumeName || "",
        o.spec.nodeName,
        !!(o.status || {}).attached,
        x.age(o),
      ],
    },
    CertificateSigningRequest: {
      heads: ["AGE", "SIGNERNAME", "REQUESTOR", "REQUESTEDDURATION", "CONDITION"],
      row(o, x) {
        const list = ((o.status || {}).conditions || []).map((c) => c.type);
        const state = [list.includes("Denied") ? "Denied" : list.includes("Approved") ? "Approved" : "Pending"];
        if (list.includes("Failed")) state.push("Failed");
        if ((o.status || {}).certificate) state.push("Issued");
        const s = o.spec.expirationSeconds;
        return [x.age(o), o.spec.signerName, o.spec.username || "", s ? ago(s * 1000) : "<none>", state.join(",")];
      },
    },
    APIService: {
      heads: ["SERVICE", "AVAILABLE", "AGE"],
      row(o, x) {
        const { service: s } = o.spec;
        const c = ((o.status || {}).conditions || []).find((y) => y.type === "Available") || {};
        return [
          s ? `${s.namespace}/${s.name}` : "Local",
          c.status === "True" ? "True" : `False (${c.reason || "Unknown"})`,
          x.age(o),
        ];
      },
    },
    Event: {
      bare: true,
      heads: ["LAST SEEN", "TYPE", "REASON", "OBJECT", "MESSAGE"],
      wide: ["LAST SEEN", "TYPE", "REASON", "OBJECT", "SUBOBJECT", "SOURCE", "MESSAGE", "FIRST SEEN", "COUNT", "NAME"],
      row(o, x, more) {
        const { first, last, count } = moments(o);
        const seen = (t) => (t ? x.since(t) : "<unknown>");
        const on = o.involvedObject;
        const from = [o.reportingComponent || (o.source || {}).component, o.reportingInstance || (o.source || {}).host];
        const head = [seen(last), o.type, o.reason, `${on.kind.toLowerCase()}/${on.name}`];
        const said = (o.message || "").trim();
        if (!more) return head.concat(said);
        return head.concat(
          on.fieldPath || "",
          from.filter(Boolean).join(", "),
          said,
          seen(first),
          String(count),
          o.metadata.name,
        );
      },
    },
    ComponentStatus: {
      heads: ["STATUS", "MESSAGE", "ERROR"],
      row(o) {
        const c = o.conditions[0];
        return [c.status === "True" ? "Healthy" : "Unhealthy", c.message, c.error || ""];
      },
    },
    Route: {
      heads: ["HOST/PORT", "PATH", "SERVICES", "PORT", "TERMINATION", "WILDCARD"],
      row(o) {
        const { host = "", path = "", to, port, tls, alternateBackends: others = [] } = o.spec;
        const by = others.length
          ? [to]
              .concat(others)
              .map((b) => `${b.name}(${b.weight === undefined ? 100 : b.weight})`)
              .join(",")
          : to.name;
        const how = tls
          ? tls.termination + (tls.insecureEdgeTerminationPolicy ? "/" + tls.insecureEdgeTerminationPolicy : "")
          : "";
        return [host, path, by, port ? port.targetPort : "<all>", how, o.spec.wildcardPolicy || "None"];
      },
    },
    Role: created,
    ClusterRole: created,
    LimitRange: created,
    CustomResourceDefinition: {
      heads: ["SCOPE", "VERSIONS", "CREATED AT"],
      wide: ["GROUP", "KIND", "SHORTNAMES", "ESTABLISHED"],
      row(o) {
        const { scope, versions, group, names } = o.spec;
        const is = ((o.status || {}).conditions || []).find((c) => c.type === "Established");
        return [
          scope,
          versions
            .filter((v) => v.served !== false)
            .map((v) => v.name + (v.storage ? "(storage)" : ""))
            .join(","),
          o.metadata.creationTimestamp,
          group,
          names.kind,
          (names.shortNames || []).join(","),
          is ? String(is.status).toLowerCase() : "false",
        ];
      },
    },
  };
  const PLAIN = { heads: ["AGE"], row: (o, x) => [x.age(o)] };

  /** The rows of a table, its header first. o: {wide, namespaces (-A), labels ([names] of -L), showLabels, prefix, heads}. */
  function rowsOf(kind, list, x, o = {}) {
    const c = COLUMNS[kind] || PLAIN;
    const heads = c.bare ? (o.wide ? c.wide : c.heads) : ["NAME"].concat(c.heads, (o.wide && c.wide) || []);
    const labels = o.labels || [];
    const rows = list.map((obj) => {
      const cells = c
        .row(obj, x, o.wide)
        .map((v) => String(v === undefined || v === null ? "" : v).replace(/\n/g, "\\n"));
      const row = c.bare
        ? cells
        : [
            `${o.prefix || ""}${obj.metadata.name}${c.star && (obj.metadata.annotations || {})[c.star] === "true" ? " (default)" : ""}`,
          ]
            .concat(cells)
            .slice(0, heads.length);
      if (o.namespaces) row.unshift(obj.metadata.namespace || "");
      const has = obj.metadata.labels || {};
      for (const l of labels) row.push(has[l] === undefined ? "" : has[l]);
      if (o.showLabels) row.push(pairs(has) || "<none>");
      return row;
    });
    const head = (o.namespaces ? ["NAMESPACE"] : []).concat(
      heads,
      labels.map((l) => l.split("/").pop().toUpperCase()),
      o.showLabels ? ["LABELS"] : [],
    );
    return o.heads === false ? rows : [head].concat(rows);
  }

  /* ================================================================ -o */
  const FORMATS =
    "custom-columns,custom-columns-file,go-template,go-template-file,json,jsonpath,jsonpath-as-json,jsonpath-file,kyaml,name,template,templatefile,wide,yaml";
  /** What -o asks for: {is, arg}. "" is the usual output. list: the formats this command knows. */
  function format(o, template, list = FORMATS) {
    if (!o) return { is: template ? "go-template" : "", arg: template };
    const at = o.indexOf("=");
    const [is, arg = template] = at < 0 ? [o] : [o.slice(0, at), o.slice(at + 1)];
    if (!list.split(",").includes(is))
      no(`error: unable to match a printer suitable for the output format "${o}", allowed formats are: ${list}`);
    if (/^(go-template|jsonpath|template)/.test(is) && !arg)
      no("error: template format specified but no template given");
    if (/^custom-columns/.test(is) && !arg) no("error: custom-columns format specified but no custom columns given");
    return { is, arg };
  }
  function customColumns(spec, list, heads) {
    const cols = spec.split(",").map((part) => {
      const at = part.indexOf(":");
      if (at < 0) no(`error: unexpected custom-columns spec: ${part}, expected <header>:<json-path-expr>`);
      return { head: part.slice(0, at), steps: relaxed(part.slice(at + 1)) };
    });
    const rows = list.map((o) => cols.map((c) => find(c.steps, o).map(goText).join(",") || "<none>"));
    return table((heads ? [cols.map((c) => c.head)] : []).concat(rows)) + "\n";
  }
  function template(text, obj) {
    try {
      return IG.gotpl.render(text, obj, "output", {}, { none: "<no value>" });
    } catch (e) {
      if (!(e instanceof IG.gotpl.TplError)) throw e;
      return no(`error: error parsing template ${text}, ${e.message}`);
    }
  }

  IG.kubePrint = {
    PrintError,
    moments,
    FORMATS,
    COLUMNS,
    tabs,
    table,
    ago,
    natural,
    yaml,
    kyaml,
    json,
    compact,
    sorted,
    goText,
    jsonpath,
    relaxed,
    find,
    pairs,
    selector,
    modes,
    none,
    few,
    ports,
    balancers,
    externalIp,
    targets,
    roles,
    rowsOf,
    format,
    customColumns,
    template,
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
