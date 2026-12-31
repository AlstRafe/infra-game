/* Ansible: inventories (INI / YAML, groups, children, vars, ranges), ad-hoc commands, playbooks
 * (plays, tasks, handlers, when, loop, register, notify, --check, --diff, --limit), a Jinja subset
 * and the common modules. Modules run on the simulated hosts as the shell commands they stand for. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const Y = IG.yaml;
  const VFS = IG.VFS;
  const C = (IG.commands = IG.commands || {});
  const ok = (out, code = 0) => ({ out, code });
  const fail = (out, code = 1) => ({ out, code, err: true });
  /** What a YAML file holds, as PyYAML reads it. */
  const read = (text) => Y.parse(text, { py: true });
  const HINTS = {
    quote: `We could be wrong, but this one looks like it might be an issue with
missing quotes. Always quote template expression brackets when they
start a value. For instance:

    with_items:
      - {{ foo }}

Should be written as:

    with_items:
      - "{{ foo }}"
`,
    colon: `This one looks easy to fix. There seems to be an extra unquoted colon in the line
and this is confusing the parser. It was only expecting to find one free
colon. The solution is just add some quotes around the colon, or quote the
entire line after the first colon.

For instance, if the original line was:

    copy: src=file.txt dest=/path/filename:with_colon.txt

It can be written as:

    copy: src=file.txt dest='/path/filename:with_colon.txt'

Or:

    copy: 'src=file.txt dest=/path/filename:with_colon.txt'
`,
    tab: `There appears to be a tab character at the start of the line.

YAML does not use tabs for formatting. Tabs should be replaced with spaces.

For example:
    - name: update tooling
      vars:
        version: 1.2.3
# ^-- there is a tab there.

Should be written as:
    - name: update tooling
      vars:
        version: 1.2.3
# ^-- all spaces here.
`,
  };
  /** Where a file is wrong, with the line and a guess at the reason, as Ansible shows it. */
  function whereWrong(path, text, { line, col }) {
    const lines = text.split("\n");
    const [prev, target] = [line ? lines[line - 1] : "", lines[line] || ""].map((l) => l.trimEnd());
    let out = `The error appears to be in '${path}': line ${line + 1}, column ${col + 1}, but may\nbe elsewhere in the file depending on the exact syntax problem.\n`;
    if (!target) return out;
    out += `\nThe offending line appears to be:\n\n${prev}\n${target}\n${" ".repeat(col)}^ here\n`;
    if (target.includes("\t")) out += HINTS.tab;
    if (target.includes("{{") && target.includes("}}")) out += HINTS.quote;
    else if (target[col] === ":" && target.split(":").length > 2) out += HINTS.colon;
    return out;
  }
  const badYaml = (path, text, e) =>
    `ERROR! We were unable to read either as JSON nor YAML, these are the errors we got from each:\nJSON: Expecting value: line 1 column 1 (char 0)\n\nSyntax Error while loading YAML.\n  ${e.problem || e.message}\n\n${whereWrong(path, text, e.at || { line: 0, col: 0 }).trimEnd()}`;
  const CORE = "2.17.7";

  /* ================================================================ Jinja (subset) */
  class JinjaError extends Error {}
  class Undefined {
    constructor(name) {
      this.name = name;
    }
  }
  const isUndef = (v) => v instanceof Undefined;
  function tokens(src) {
    const out = [];
    const re =
      /\s*(?:(\d+(?:\.\d+)?)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|([A-Za-z_]\w*)|(==|!=|>=|<=|[|().,[\]<>+\-*/~:]))/y;
    let m;
    re.lastIndex = 0;
    while (re.lastIndex < src.length) {
      const at = re.lastIndex;
      if (!(m = re.exec(src))) {
        if (/^\s*$/.test(src.slice(at))) break;
        throw new JinjaError(
          `template error while templating string: unexpected char '${src.slice(at).trim()[0]}'. String: ${src}`,
        );
      }
      if (m[1]) out.push({ t: "num", v: Number(m[1]) });
      else if (m[2]) out.push({ t: "str", v: m[2].slice(1, -1).replace(/\\(.)/g, "$1") });
      else if (m[3]) out.push({ t: "id", v: m[3] });
      else out.push({ t: "op", v: m[4] });
    }
    return out;
  }
  const FILTERS = {
    default: (v, d = "", alsoFalse) => (isUndef(v) || (alsoFalse && !v) ? d : v),
    d: (v, d = "", alsoFalse) => FILTERS.default(v, d, alsoFalse),
    upper: (v) => String(v).toUpperCase(),
    lower: (v) => String(v).toLowerCase(),
    capitalize: (v) => String(v).charAt(0).toUpperCase() + String(v).slice(1).toLowerCase(),
    trim: (v) => String(v).trim(),
    join: (v, sep = "") => (Array.isArray(v) ? v.join(sep) : String(v)),
    length: (v) => (Array.isArray(v) || typeof v === "string" ? v.length : U.isObj(v) ? Object.keys(v).length : 0),
    count: (v) => FILTERS.length(v),
    int: (v) => parseInt(v, 10) || 0,
    float: (v) => parseFloat(v) || 0,
    string: (v) => String(v),
    bool: (v) => v === true || /^(yes|true|on|1)$/i.test(String(v)),
    first: (v) => (Array.isArray(v) ? v[0] : String(v)[0]),
    last: (v) => (Array.isArray(v) ? v[v.length - 1] : String(v).slice(-1)),
    sort: (v) => (Array.isArray(v) ? v.slice().sort() : v),
    unique: (v) => (Array.isArray(v) ? [...new Set(v)] : v),
    replace: (v, a, b) => String(v).split(a).join(b),
    to_json: (v) => JSON.stringify(v),
    to_yaml: (v) => Y.stringify(v),
    to_nice_yaml: (v) => Y.stringify(v),
    quote: (v) => `'${String(v).replace(/'/g, "'\"'\"'")}'`,
    b64encode: (v) => U.b64(String(v)),
    basename: (v) => VFS.base(String(v)),
    dirname: (v) => VFS.parent(String(v)),
    dict2items: (v) => Object.entries(v || {}).map(([key, value]) => ({ key, value })),
    list: (v) => (Array.isArray(v) ? v : [v]),
    mandatory: (v) => {
      if (isUndef(v)) throw new JinjaError(`Mandatory variable '${v.name}' not defined.`);
      return v;
    },
  };
  const TESTS = {
    defined: (v) => !isUndef(v),
    undefined: (v) => isUndef(v),
    none: (v) => v === null,
    string: (v) => typeof v === "string",
    number: (v) => typeof v === "number",
    changed: (v) => !!(v && v.changed),
    failed: (v) => !!(v && v.failed),
    failure: (v) => !!(v && v.failed),
    succeeded: (v) => !!(v && !v.failed),
    success: (v) => !!(v && !v.failed),
    skipped: (v) => !!(v && v.skipped),
    truthy: (v) => truthy(v),
    falsy: (v) => !truthy(v),
  };
  function truthy(v) {
    if (isUndef(v)) return false;
    if (typeof v === "string") return !/^(|false|no|off|0)$/i.test(v.trim());
    if (Array.isArray(v)) return v.length > 0;
    if (U.isObj(v)) return Object.keys(v).length > 0;
    return !!v;
  }
  function evalJ(src, vars) {
    const t = tokens(src);
    let p = 0;
    const peek = () => t[p] || { t: "eof" };
    const isOp = (v) => peek().t === "op" && peek().v === v;
    const isKw = (v) => peek().t === "id" && peek().v === v;
    function or() {
      let a = and();
      while (isKw("or")) {
        p++;
        const b = and();
        a = truthy(a) ? a : b;
      }
      return a;
    }
    function and() {
      let a = not();
      while (isKw("and")) {
        p++;
        const b = not();
        a = truthy(a) ? b : a;
      }
      return a;
    }
    function not() {
      if (isKw("not")) {
        p++;
        return !truthy(not());
      }
      return cmp();
    }
    function cmp() {
      let a = add();
      for (;;) {
        if (peek().t === "op" && ["==", "!=", "<", ">", "<=", ">="].includes(peek().v)) {
          const op = t[p++].v;
          const b = add();
          const x = isUndef(a) ? undefined : a,
            y = isUndef(b) ? undefined : b;
          a =
            op === "=="
              ? JSON.stringify(x) === JSON.stringify(y) || String(x) === String(y)
              : op === "!="
                ? !(JSON.stringify(x) === JSON.stringify(y) || String(x) === String(y))
                : op === "<"
                  ? x < y
                  : op === ">"
                    ? x > y
                    : op === "<="
                      ? x <= y
                      : x >= y;
        } else if (isKw("in") || (isKw("not") && t[p + 1] && t[p + 1].v === "in")) {
          const neg = isKw("not");
          p += neg ? 2 : 1;
          const b = add();
          const has = Array.isArray(b) ? b.includes(a) : U.isObj(b) ? a in b : String(b).includes(String(a));
          a = neg ? !has : has;
        } else if (isKw("is")) {
          p++;
          let neg = false;
          if (isKw("not")) {
            p++;
            neg = true;
          }
          const name = t[p++].v;
          if (!TESTS[name])
            throw new JinjaError(
              `template error while templating string: no test named '${name}'. String: {{ ${src} }}`,
            );
          a = neg ? !TESTS[name](a) : TESTS[name](a);
        } else return a;
      }
    }
    function add() {
      let a = filt();
      while (isOp("+") || isOp("-") || isOp("~") || isOp("*") || isOp("/")) {
        const op = t[p++].v;
        const b = filt();
        a =
          op === "~"
            ? String(a) + String(b)
            : op === "+"
              ? typeof a === "string" || Array.isArray(a)
                ? a.concat(b)
                : a + b
              : op === "-"
                ? a - b
                : op === "*"
                  ? a * b
                  : a / b;
      }
      return a;
    }
    function filt() {
      let v = post(prim());
      while (isOp("|")) {
        p++;
        const name = t[p++].v;
        const args = [];
        if (isOp("(")) {
          p++;
          while (!isOp(")")) {
            args.push(or());
            if (isOp(",")) p++;
          }
          p++;
        }
        if (!FILTERS[name])
          throw new JinjaError(
            `template error while templating string: Could not load "${name}": 'Could not find a filter named ${name}'. String: {{ ${src} }}`,
          );
        if (name !== "default" && name !== "d" && name !== "mandatory" && isUndef(v))
          throw new JinjaError(`'${v.name}' is undefined`);
        v = FILTERS[name](v, ...args);
      }
      return v;
    }
    function post(v) {
      for (;;) {
        if (isOp(".")) {
          p++;
          const k = t[p++].v;
          v = isUndef(v)
            ? v
            : v !== null && typeof v === "object" && k in v
              ? v[k]
              : new Undefined(`${describe(v)} object' has no attribute '${k}`);
        } else if (isOp("[")) {
          p++;
          const k = or();
          if (!isOp("]"))
            throw new JinjaError(`template error while templating string: expected ']'. String: {{ ${src} }}`);
          p++;
          v = isUndef(v)
            ? v
            : v !== null && typeof v === "object" && k in v
              ? v[k]
              : new Undefined(`${describe(v)} object' has no attribute '${k}`);
        } else return v;
      }
    }
    function describe(v) {
      return Array.isArray(v) ? "'list" : U.isObj(v) ? "'dict" : "'str";
    }
    function prim() {
      const k = t[p++] || { t: "eof" };
      if (k.t === "num" || k.t === "str") return k.v;
      if (k.t === "id") {
        if (k.v === "true" || k.v === "True") return true;
        if (k.v === "false" || k.v === "False") return false;
        if (k.v === "none" || k.v === "None") return null;
        return k.v in vars ? vars[k.v] : new Undefined(k.v);
      }
      if (k.t === "op" && k.v === "(") {
        const v = or();
        p++;
        return v;
      }
      if (k.t === "op" && k.v === "[") {
        const arr = [];
        while (!isOp("]")) {
          arr.push(or());
          if (isOp(",")) p++;
          if (peek().t === "eof") break;
        }
        p++;
        return arr;
      }
      if (k.t === "op" && k.v === "-") return -prim();
      throw new JinjaError(
        `template error while templating string: unexpected '${k.v === undefined ? "end of template" : k.v}'. String: {{ ${src} }}`,
      );
    }
    const v = or();
    if (p < t.length)
      throw new JinjaError(
        `template error while templating string: expected token 'end of print statement', got '${t[p].v}'. String: {{ ${src} }}`,
      );
    return v;
  }
  // render "{{ }}" / "{% if/for %}" in a string; a string that is one {{ expr }} keeps the value's type
  function templ(s, vars) {
    if (typeof s !== "string") {
      if (Array.isArray(s)) return s.map((x) => templ(x, vars));
      if (U.isObj(s)) return Object.fromEntries(Object.entries(s).map(([k, v]) => [k, templ(v, vars)]));
      return s;
    }
    if (!s.includes("{{") && !s.includes("{%")) return s;
    const whole = /^\s*\{\{\s*([\s\S]*?)\s*\}\}\s*$/.exec(s);
    if (whole && !whole[1].includes("}}")) {
      const v = evalJ(whole[1], vars);
      if (isUndef(v)) throw new JinjaError(`'${v.name}' is undefined`);
      return v;
    }
    return block(s, vars);
  }
  function block(src, vars) {
    // split into text / {{ }} / {% %}
    const parts = [];
    const re = /\{\{-?([\s\S]*?)-?\}\}|\{%-?\s*([\s\S]*?)\s*-?%\}|\{#[\s\S]*?#\}/g;
    let last = 0,
      m;
    while ((m = re.exec(src))) {
      parts.push({ text: src.slice(last, m.index) });
      if (m[1] !== undefined) parts.push({ expr: m[1].trim() });
      else if (m[2] !== undefined) parts.push({ stmt: m[2].trim(), trimAfter: /^\{%-?[\s\S]*%\}$/.test(m[0]) });
      last = re.lastIndex;
    }
    parts.push({ text: src.slice(last) });
    let i = 0;
    function run(stop) {
      let out = "";
      while (i < parts.length) {
        const x = parts[i];
        if (x.stmt !== undefined) {
          const kw = x.stmt.split(/\s+/)[0];
          if (stop.includes(kw)) return out;
          i++;
          if (kw === "if") {
            const branches = [[x.stmt.slice(2).trim(), null]];
            let chosen = null;
            let body = run(["elif", "else", "endif"]);
            branches[0][1] = body;
            if (chosen === null && truthy(evalJ(branches[0][0], vars))) chosen = body;
            for (;;) {
              const st = parts[i++];
              if (!st)
                throw new JinjaError(
                  "template error while templating string: Unexpected end of template. Jinja was looking for the following tags: 'endif'.",
                );
              const k = st.stmt.split(/\s+/)[0];
              if (k === "endif") break;
              body = run(["elif", "else", "endif"]);
              if (chosen === null && (k === "else" || truthy(evalJ(st.stmt.slice(4).trim(), vars)))) chosen = body;
            }
            out += chosen === null ? "" : chosen;
            // bodies were rendered eagerly with the same vars: fine for this subset
          } else if (kw === "for") {
            const fm = /^for\s+(\w+)(?:\s*,\s*(\w+))?\s+in\s+(.+)$/.exec(x.stmt);
            if (!fm) throw new JinjaError(`template error while templating string: expected 'in'. String: ${x.stmt}`);
            const start = i;
            const list = evalJ(fm[3], vars);
            if (isUndef(list)) throw new JinjaError(`'${list.name}' is undefined`);
            const items = Array.isArray(list) ? list.map((v) => [v]) : U.isObj(list) ? Object.entries(list) : [];
            if (!items.length) {
              const save = vars;
              vars = Object.assign({}, save);
              run(["endfor"]);
              vars = save;
            }
            items.forEach((it, n) => {
              i = start;
              const save = vars;
              vars = Object.assign(
                {},
                save,
                fm[2] ? { [fm[1]]: it[0], [fm[2]]: it[1] } : { [fm[1]]: it.length > 1 ? it[0] : it[0] },
                { loop: { index: n + 1, index0: n, first: n === 0, last: n === items.length - 1 } },
              );
              out += run(["endfor"]);
              vars = save;
            });
            if (!parts[i] || !/^endfor/.test(parts[i].stmt || ""))
              throw new JinjaError(
                "template error while templating string: Unexpected end of template. Jinja was looking for the following tags: 'endfor'.",
              );
            i++;
          } else if (kw === "set") {
            const sm = /^set\s+(\w+)\s*=\s*(.+)$/.exec(x.stmt);
            if (sm) vars = Object.assign({}, vars, { [sm[1]]: evalJ(sm[2], vars) });
          } else throw new JinjaError(`template error while templating string: Encountered unknown tag '${kw}'.`);
          continue;
        }
        i++;
        if (x.expr !== undefined) {
          const v = evalJ(x.expr, vars);
          if (isUndef(v)) throw new JinjaError(`'${v.name}' is undefined`);
          out += U.isObj(v) || Array.isArray(v) ? JSON.stringify(v) : v === null ? "None" : String(v);
        } else out += x.text;
      }
      return out;
    }
    return run([]);
  }
  IG.jinja = { templ, evalJ, truthy, JinjaError };

  /* ================================================================ inventory */
  function expandRange(name) {
    const m = /^(.*)\[(\d+):(\d+)\](.*)$/.exec(name);
    if (!m) return [name];
    const out = [];
    const w = m[2].length;
    for (let i = Number(m[2]); i <= Number(m[3]); i++)
      out.push(m[1] + String(i).padStart(m[2].startsWith("0") ? w : 0, "0") + m[4]);
    return out;
  }
  function kvParse(s) {
    const out = {};
    const re = /(\w+)=("(?:[^"\\]|\\.)*"|'[^']*'|\S+)/g;
    let m;
    while ((m = re.exec(s))) {
      const v = m[2].replace(/^(["'])([\s\S]*)\1$/, "$2");
      out[m[1]] = /^\d+$/.test(v) ? Number(v) : /^(true|false|yes|no)$/i.test(v) ? /^(true|yes)$/i.test(v) : v;
    }
    return out;
  }
  function parseInventory(text, file) {
    const inv = {
      hosts: {},
      groups: { all: { hosts: [], children: [], vars: {} }, ungrouped: { hosts: [], children: [], vars: {} } },
    };
    const grp = (g) => (inv.groups[g] = inv.groups[g] || { hosts: [], children: [], vars: {} });
    const addHost = (h, g, vars) => {
      inv.hosts[h] = Object.assign(inv.hosts[h] || {}, vars);
      if (!grp(g).hosts.includes(h)) grp(g).hosts.push(h);
    };
    if (/^\s*(all|[\w-]+)\s*:\s*$/m.test(text) && !/^\s*\[/m.test(text)) {
      let doc;
      try {
        doc = read(text);
      } catch (e) {
        throw new Error(`Unable to parse ${file} as an inventory source: ${e.message}`, { cause: e });
      }
      const walk = (name, node) => {
        grp(name);
        if (!U.isObj(node)) return;
        for (const [h, v] of Object.entries(node.hosts || {}))
          for (const x of expandRange(h)) addHost(x, name, U.isObj(v) ? v : {});
        Object.assign(grp(name).vars, node.vars || {});
        for (const [c, v] of Object.entries(node.children || {})) {
          if (!grp(name).children.includes(c)) grp(name).children.push(c);
          walk(c, v);
        }
      };
      for (const [k, v] of Object.entries(doc || {})) {
        walk(k, v);
        if (k !== "all" && !grp("all").children.includes(k)) grp("all").children.push(k);
      }
    } else {
      let cur = "ungrouped",
        mode = "hosts";
      text.split("\n").forEach((raw, n) => {
        const l = raw
          .replace(/\s[#;].*$/, "")
          .replace(/^[#;].*$/, "")
          .trim();
        if (!l) return;
        const sec = /^\[([^\]:]+)(?::(vars|children))?\]$/.exec(l);
        if (sec) {
          cur = sec[1];
          mode = sec[2] || "hosts";
          grp(cur);
          return;
        }
        if (/^\[/.test(l))
          throw new Error(
            `${file}:${n + 1}: Invalid section entry: '${l}'. Please make sure that there are no spaces or other characters in the section entry.`,
          );
        if (mode === "vars") {
          const eq = l.indexOf("=");
          if (eq < 0) throw new Error(`${file}:${n + 1}: Expected key=value, got: ${l}`);
          grp(cur).vars[l.slice(0, eq).trim()] = kvParse(l.replace(/\s*=\s*/, "="))[l.slice(0, eq).trim()];
        } else if (mode === "children") {
          grp(l);
          if (!grp(cur).children.includes(l)) grp(cur).children.push(l);
        } else {
          const [name, ...rest] = l.split(/\s+/);
          for (const h of expandRange(name)) addHost(h, cur, kvParse(rest.join(" ")));
        }
      });
      for (const g of Object.keys(inv.groups))
        if (
          g !== "all" &&
          !Object.values(inv.groups).some((x) => x.children.includes(g)) &&
          !grp("all").children.includes(g)
        )
          grp("all").children.push(g);
    }
    // a host in a named group is not "ungrouped"
    const named = new Set();
    for (const [g, x] of Object.entries(inv.groups))
      if (g !== "ungrouped" && g !== "all") x.hosts.forEach((h) => named.add(h));
    inv.groups.ungrouped.hosts = inv.groups.ungrouped.hosts.filter((h) => !named.has(h));
    return inv;
  }
  function groupHosts(inv, g, seen = new Set()) {
    if (seen.has(g) || !inv.groups[g]) return [];
    seen.add(g);
    if (g === "all") return Object.keys(inv.hosts);
    const out = inv.groups[g].hosts.slice();
    for (const c of inv.groups[g].children) for (const h of groupHosts(inv, c, seen)) if (!out.includes(h)) out.push(h);
    return out;
  }
  function groupsOf(inv, h) {
    return Object.keys(inv.groups).filter((g) => groupHosts(inv, g).includes(h));
  }
  function hostVars(inv, h) {
    const vars = {};
    const chain = groupsOf(inv, h).sort((a, b) => (a === "all" ? -1 : b === "all" ? 1 : 0));
    for (const g of chain) Object.assign(vars, inv.groups[g].vars);
    return Object.assign(vars, inv.hosts[h] || {});
  }
  function match(inv, pattern) {
    const all = Object.keys(inv.hosts);
    let sel = [];
    for (const part0 of String(pattern).split(/[,:]/).filter(Boolean)) {
      const neg = part0.startsWith("!");
      const inter = part0.startsWith("&");
      const part = part0.replace(/^[!&]/, "");
      let hs;
      if (part === "all" || part === "*") hs = all;
      else if (inv.groups[part]) hs = groupHosts(inv, part);
      else if (/[*?]/.test(part)) {
        const re = new RegExp(
          "^" +
            part
              .replace(/[.+^${}()|[\]\\]/g, "\\$&")
              .replace(/\*/g, ".*")
              .replace(/\?/g, ".") +
            "$",
        );
        hs = all
          .filter((h) => re.test(h))
          .concat(
            Object.keys(inv.groups)
              .filter((g) => re.test(g))
              .flatMap((g) => groupHosts(inv, g)),
          );
      } else hs = all.includes(part) ? [part] : [];
      if (neg) sel = sel.filter((h) => !hs.includes(h));
      else if (inter) sel = sel.filter((h) => hs.includes(h));
      else for (const h of hs) if (!sel.includes(h)) sel.push(h);
    }
    return sel;
  }
  // ansible.cfg in the current directory (or ~/.ansible.cfg) → { inventory, remote_user, become }
  function config(ctx) {
    for (const p of [ctx.cwd + "/ansible.cfg", ctx.shell.home() + "/.ansible.cfg", "/etc/ansible/ansible.cfg"]) {
      const t = ctx.vfs.read(p);
      if (t === null || t === undefined) continue;
      const cfg = { file: p };
      let sec = "";
      for (const raw of t.split("\n")) {
        const l = raw.replace(/[#;].*$/, "").trim();
        const s = /^\[(.+)\]$/.exec(l);
        if (s) sec = s[1];
        else if (l.includes("=")) {
          const [k, ...v] = l.split("=");
          cfg[sec + "." + k.trim()] = v.join("=").trim();
        }
      }
      return cfg;
    }
    return { file: null };
  }
  function loadInventory(ctx, a, cfg) {
    const srcs = U.list(a.flags.i || a.flags.inventory);
    if (!srcs.length && cfg["defaults.inventory"])
      srcs.push(cfg["defaults.inventory"].replace(/^\.\//, VFS.parent(cfg.file) + "/"));
    if (!srcs.length && ctx.vfs.isFile("/etc/ansible/hosts")) srcs.push("/etc/ansible/hosts");
    const warn = [];
    const inv = parseInventory("", "");
    for (const s of srcs) {
      if (s.includes(",") && !ctx.vfs.exists(ctx.resolve(s))) {
        for (const h of s.split(",").filter(Boolean)) ((inv.hosts[h] = {}), inv.groups.ungrouped.hosts.push(h));
        continue;
      }
      const p = ctx.resolve(s);
      if (!ctx.vfs.exists(p)) {
        warn.push(`[WARNING]: Unable to parse ${p} as an inventory source`);
        continue;
      }
      const files = ctx.vfs.isDir(p)
        ? ctx.vfs
            .children(p)
            .filter((c) => !c.dir)
            .map((c) => c.path)
        : [p];
      for (const f of files) {
        if (!ctx.host.canRead(ctx.user, f)) {
          warn.push(`[WARNING]: Unable to parse ${f} as an inventory source`);
          continue;
        }
        const one = parseInventory(ctx.vfs.read(f) || "", f);
        for (const [h, v] of Object.entries(one.hosts)) inv.hosts[h] = Object.assign(inv.hosts[h] || {}, v);
        for (const [g, x] of Object.entries(one.groups)) {
          const t = (inv.groups[g] = inv.groups[g] || { hosts: [], children: [], vars: {} });
          for (const h of x.hosts) if (!t.hosts.includes(h)) t.hosts.push(h);
          for (const c of x.children) if (!t.children.includes(c)) t.children.push(c);
          Object.assign(t.vars, x.vars);
        }
        // group_vars / host_vars next to the inventory file
        const base = ctx.vfs.isDir(p) ? p : VFS.parent(p);
        for (const [dir, kind] of [
          ["group_vars", "g"],
          ["host_vars", "h"],
        ])
          for (const c of ctx.vfs.isDir(base + "/" + dir) ? ctx.vfs.children(base + "/" + dir) : []) {
            if (c.dir) continue;
            const text = ctx.vfs.read(c.path);
            let v;
            try {
              v = read(text) || {};
            } catch (e) {
              throw new Error(badYaml(c.path, text, e), { cause: e });
            }
            const name = c.name.replace(/\.ya?ml$/, "");
            if (kind === "g" && inv.groups[name]) Object.assign(inv.groups[name].vars, v);
            if (kind === "h" && inv.hosts[name]) Object.assign(inv.hosts[name], v);
          }
      }
    }
    if (!srcs.length || !Object.keys(inv.hosts).length)
      warn.push("[WARNING]: No inventory was parsed, only implicit localhost is available");
    return { inv, warn };
  }

  /* ================================================================ hosts */
  function target(ctx, name, vars) {
    const w = ctx.world;
    const want = String(vars.ansible_host || name);
    let h = w.hosts[want] || Object.values(w.hosts).find((x) => x.ip === want);
    if (name === "localhost" && !vars.ansible_host) h = ctx.host;
    if (!h || (h !== ctx.host && !h.sshable))
      return {
        error: `Failed to connect to the host via ssh: ssh: Could not resolve hostname ${want}: Name or service not known`,
      };
    if (h.down || (w.isDown && w.isDown(h)))
      return { error: `Failed to connect to the host via ssh: ssh: connect to host ${want} port 22: No route to host` };
    const user = String(vars.ansible_user || vars.ansible_ssh_user || (h === ctx.host ? ctx.user : h.user));
    if (!h.users[user])
      return {
        error: `Failed to connect to the host via ssh: ${user}@${h.ip}: Permission denied (publickey,password).`,
      };
    return { host: h, user };
  }
  function facts(h, name) {
    const rhel = h.os === "rhel";
    return {
      inventory_hostname: name,
      ansible_hostname: h.hostname || h.name,
      ansible_fqdn: h.hostname || h.name,
      ansible_os_family: rhel ? "RedHat" : "Debian",
      ansible_distribution: rhel ? "RedHat" : "Ubuntu",
      ansible_distribution_major_version: rhel ? "9" : "24",
      ansible_distribution_version: rhel ? "9.4" : "24.04",
      ansible_pkg_mgr: rhel ? "dnf" : "apt",
      ansible_default_ipv4: { address: h.ip, interface: "eth0" },
      ansible_processor_vcpus: h.cpus,
      ansible_memtotal_mb: h.memMiB,
      ansible_kernel: h.kernel,
      ansible_service_mgr: "systemd",
    };
  }
  // run one shell command on the host as user (root with become); returns {rc, stdout, stderr}
  function sh(ctx, t, user, cmd) {
    const shl = ctx.shell;
    shl.login(t.host, user);
    try {
      const r = shl.exec(cmd, { alone: true });
      const pick = (s) =>
        r.chunks
          .filter((c) => c.stream === s)
          .map((c) => c.text)
          .join("");
      return { rc: r.code, stdout: pick("out").replace(/\n$/, ""), stderr: pick("err").replace(/\n$/, "") };
    } finally {
      shl.leave();
    }
  }
  const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
  const yes = (v) => v === true || /^(yes|true|on|1)$/i.test(String(v));

  /* ================================================================ modules */
  // each returns { changed, failed?, msg?, diff?, ...result }
  function diffOf(path, before, after) {
    if (before === after) return null;
    const a = (before || "").split("\n"),
      b = (after || "").split("\n");
    let s = 0;
    while (s < a.length && s < b.length && a[s] === b[s]) s++;
    let e = 0;
    while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
    const lines = [
      `--- before: ${path}`,
      `+++ after: ${path}`,
      `@@ -${s + 1},${a.length - s - e} +${s + 1},${b.length - s - e} @@`,
      ...a.slice(s, a.length - e).map((l) => "-" + l),
      ...b.slice(s, b.length - e).map((l) => "+" + l),
    ];
    return lines.join("\n");
  }
  function writeFile(ctx, t, user, args, path, content, check) {
    const h = t.host;
    const before = h.vfs.isFile(path) ? h.vfs.read(path) : null;
    if (h.vfs.isDir(path)) return { failed: true, msg: `Destination ${path} is a directory` };
    if (!h.vfs.isDir(VFS.parent(path)))
      return { failed: true, msg: `Destination directory ${VFS.parent(path)} does not exist` };
    const mode = args.mode !== undefined ? parseInt(String(args.mode).replace(/^0o/, ""), 8) : null;
    const node = h.vfs.isFile(path) ? h.vfs.node(path) : null;
    const owner = args.owner ? String(args.owner) : null;
    const group = args.group ? String(args.group) : null;
    const changed =
      before !== content ||
      (mode !== null && node && (node.mode & 0o7777) !== mode) ||
      (owner && node && node.owner !== owner) ||
      (group && node && node.group !== group);
    const res = { changed: !!changed, dest: path, diff: diffOf(path, before === null ? "" : before, content) };
    if (!changed || check) return res;
    if (user !== "root" && !h.canWriteFile(user, path))
      return { failed: true, msg: `Destination ${VFS.parent(path)} not writable`, changed: false };
    if (owner && !h.users[owner]) return { failed: true, msg: `failed to look up user ${owner}`, changed: false };
    if (owner && user !== "root" && owner !== user)
      return { failed: true, msg: `chown failed: [Errno 1] Operation not permitted: b'${path}'`, changed: false };
    h.vfs.write(
      path,
      content,
      Object.assign(
        { owner: owner || (node ? node.owner : user), group: group || (node ? node.group : h.primaryGroup(user)) },
        mode !== null ? { mode } : node ? { mode: node.mode & 0o7777 } : { mode: 0o644 },
      ),
    );
    return res;
  }
  function ctrlFile(ctx, play, rel, sub) {
    const tries = rel.startsWith("/") ? [rel] : [play.dir + "/" + sub + "/" + rel, play.dir + "/" + rel];
    for (const p of tries) if (ctx.vfs.isFile(p)) return { path: p, text: ctx.vfs.read(p) };
    return null;
  }
  const MODULES = {
    ping: () => ({ changed: false, ping: "pong" }),
    debug: (x) => {
      if (x.args.var !== undefined) {
        let v;
        try {
          v = evalJ(String(x.args.var), x.vars);
        } catch {
          v = undefined;
        }
        return { changed: false, [x.args.var]: isUndef(v) || v === undefined ? "VARIABLE IS NOT DEFINED!" : v };
      }
      return { changed: false, msg: x.args.msg !== undefined ? x.args.msg : "Hello world!" };
    },
    set_fact: (x) => {
      Object.assign(x.hostVars, x.args);
      return { changed: false, ansible_facts: x.args };
    },
    fail: (x) => ({ failed: true, changed: false, msg: x.args.msg || "Failed as requested from task" }),
    assert: (x) => {
      for (const c of [].concat(x.args.that || [])) {
        if (!truthy(evalJ(String(c), x.vars)))
          return {
            failed: true,
            changed: false,
            assertion: c,
            evaluated_to: false,
            msg: x.args.fail_msg || x.args.msg || "Assertion failed",
          };
      }
      return { changed: false, msg: x.args.success_msg || "All assertions passed" };
    },
    command: (x) => cmdModule(x, false),
    shell: (x) => cmdModule(x, true),
    raw: (x) => cmdModule(x, true),
    package: (x) => pkgModule(x),
    apt: (x) => pkgModule(x, "apt"),
    dnf: (x) => pkgModule(x, "dnf"),
    yum: (x) => pkgModule(x, "dnf"),
    service: (x) => svcModule(x),
    systemd: (x) => svcModule(x),
    systemd_service: (x) => svcModule(x),
    copy: (x) => {
      const dest = x.args.dest;
      if (!dest) return { failed: true, msg: "missing required arguments: dest" };
      let content = x.args.content;
      if (content === undefined) {
        if (!x.args.src) return { failed: true, msg: "src (or content) is required" };
        const f = ctrlFile(x.ctx, x.play, String(x.args.src), "files");
        if (!f)
          return {
            failed: true,
            msg: `Could not find or access '${x.args.src}'\nSearched in:\n\t${x.play.dir}/files/${x.args.src}\n\t${x.play.dir}/${x.args.src}\n on the Ansible Controller.\nIf you are using a module and expect the file to exist on the remote, see the remote_src option`,
          };
        content = f.text;
      }
      let path = String(dest);
      if (path.endsWith("/") || x.t.host.vfs.isDir(path))
        path = path.replace(/\/$/, "") + "/" + VFS.base(String(x.args.src || "content"));
      return writeFile(
        x.ctx,
        x.t,
        x.user,
        x.args,
        path,
        typeof content === "string" ? content : JSON.stringify(content),
        x.check,
      );
    },
    template: (x) => {
      if (!x.args.src || !x.args.dest)
        return { failed: true, msg: `missing required arguments: ${!x.args.src ? "src" : "dest"}` };
      const f = ctrlFile(x.ctx, x.play, String(x.args.src), "templates");
      if (!f)
        return {
          failed: true,
          msg: `Could not find or access '${x.args.src}'\nSearched in:\n\t${x.play.dir}/templates/${x.args.src}\n\t${x.play.dir}/${x.args.src}\n on the Ansible Controller.`,
        };
      let text;
      try {
        text = block(f.text, x.vars);
      } catch (e) {
        return {
          failed: true,
          msg: `AnsibleUndefinedVariable: ${e.message}. ${e.message.includes("undefined") ? "" : ""}`.trim(),
        };
      }
      return writeFile(x.ctx, x.t, x.user, x.args, String(x.args.dest), text, x.check);
    },
    lineinfile: (x) => {
      const path = String(x.args.path || x.args.dest || "");
      if (!path) return { failed: true, msg: "missing required arguments: path" };
      const h = x.t.host;
      const exists = h.vfs.isFile(path);
      if (!exists && !yes(x.args.create)) return { failed: true, rc: 257, msg: `Destination ${path} does not exist !` };
      const before = exists ? h.vfs.read(path) : "";
      if (exists && x.user !== "root" && !h.canRead(x.user, path))
        return { failed: true, msg: `[Errno 13] Permission denied: b'${path}'` };
      const lines = before.split("\n");
      if (lines[lines.length - 1] === "") lines.pop();
      const re = x.args.regexp || x.args.regex ? new RegExp(String(x.args.regexp || x.args.regex)) : null;
      const state = x.args.state || "present";
      let msg = "";
      if (state === "absent") {
        const keep = lines.filter((l) => !(re ? re.test(l) : l === String(x.args.line)));
        msg = keep.length < lines.length ? `${lines.length - keep.length} line(s) removed` : "";
        lines.splice(0, lines.length, ...keep);
      } else {
        const line = String(x.args.line ?? "");
        const idx = re
          ? lines
              .map((l, i) => (re.test(l) ? i : -1))
              .filter((i) => i >= 0)
              .pop()
          : lines.indexOf(line);
        if (idx !== undefined && idx >= 0) {
          if (lines[idx] !== line) {
            lines[idx] = line;
            msg = "line replaced";
          }
        } else if (!lines.includes(line)) {
          if (x.args.insertafter === "BOF" || x.args.insertbefore === "BOF") lines.unshift(line);
          else lines.push(line);
          msg = "line added";
        }
      }
      const after = lines.length ? lines.join("\n") + "\n" : "";
      const r = writeFile(x.ctx, x.t, x.user, x.args, path, after, x.check);
      return Object.assign(r, { msg, backup: "" });
    },
    file: (x) => {
      const path = String(x.args.path || x.args.dest || x.args.name || "");
      if (!path) return { failed: true, msg: "missing required arguments: path" };
      const h = x.t.host;
      const state = x.args.state || (h.vfs.exists(path) ? (h.vfs.isDir(path) ? "directory" : "file") : "file");
      const mode = x.args.mode !== undefined ? parseInt(String(x.args.mode).replace(/^0o/, ""), 8) : null;
      const node = h.vfs.lexists(path) ? h.vfs.lnode(path) : null;
      const canW = (p) => x.user === "root" || h.canWriteFile(x.user, p);
      const res = { path, state, changed: false };
      if (state === "absent") {
        if (!node) return res;
        res.changed = true;
        if (x.check) return res;
        if (!canW(path)) return { failed: true, msg: `rmtree failed: [Errno 13] Permission denied: '${path}'` };
        h.vfs.remove(path, true);
        return res;
      }
      if (state === "file" && !node)
        return { failed: true, msg: `file (${path}) is absent, cannot continue`, path, state: "absent" };
      if (state === "directory") {
        if (node && !h.vfs.isDir(path)) return { failed: true, msg: `${path} already exists as a file` };
        if (!node) {
          res.changed = true;
          if (!x.check) {
            if (!canW(path))
              return {
                failed: true,
                msg: `There was an issue creating ${path} as requested: [Errno 13] Permission denied: b'${path}'`,
              };
            h.vfs.mkdirp(path, {
              owner: x.args.owner ? String(x.args.owner) : x.user,
              group: x.args.group ? String(x.args.group) : h.primaryGroup(x.user),
              mode: mode ?? 0o755,
            });
          }
        }
      }
      if (state === "touch" && !node) {
        res.changed = true;
        if (!x.check) {
          if (!canW(path))
            return { failed: true, msg: `Error, could not touch target: [Errno 13] Permission denied: b'${path}'` };
          h.vfs.write(path, "", { owner: x.user, group: h.primaryGroup(x.user), mode: mode ?? 0o644 });
        }
      }
      if (state === "link") {
        if (!x.args.src) return { failed: true, msg: "src is required for creating new symlinks" };
        if (node && h.vfs.isLink(path) && node.target === String(x.args.src)) return res;
        res.changed = true;
        if (!x.check) {
          if (node) h.vfs.remove(path, false);
          h.vfs.symlink(String(x.args.src), path, { owner: x.user });
        }
        return res;
      }
      const n = h.vfs.lexists(path) ? h.vfs.node(path) : null;
      if (n && !x.check) {
        if (mode !== null && (n.mode & 0o7777) !== mode) {
          if (x.user !== "root" && n.owner !== x.user)
            return { failed: true, msg: `chmod failed: [Errno 1] Operation not permitted: b'${path}'` };
          n.mode = (n.mode & ~0o7777) | mode;
          res.changed = true;
        }
        for (const [k, f] of [
          ["owner", "owner"],
          ["group", "group"],
        ]) {
          if (x.args[k] === undefined || n[f] === String(x.args[k])) continue;
          if (x.user !== "root")
            return { failed: true, msg: `chown failed: [Errno 1] Operation not permitted: b'${path}'` };
          if (k === "owner" && !h.users[String(x.args[k])])
            return { failed: true, msg: `chown failed: failed to look up user ${x.args[k]}` };
          n[f] = String(x.args[k]);
          res.changed = true;
        }
      } else if (
        n &&
        x.check &&
        ((mode !== null && (n.mode & 0o7777) !== mode) ||
          (x.args.owner !== undefined && n.owner !== String(x.args.owner)))
      )
        res.changed = true;
      return res;
    },
    user: (x) => {
      const name = String(x.args.name || "");
      if (!name) return { failed: true, msg: "missing required arguments: name" };
      const h = x.t.host;
      const state = x.args.state || "present";
      const exists = !!h.users[name];
      if (state === "absent") {
        if (!exists) return { changed: false, name, state };
        if (x.check) return { changed: true, name, state };
        const r = sh(x.ctx, x.t, x.user, `userdel ${x.args.remove ? "-r " : ""}${q(name)}`);
        return r.rc ? { failed: true, msg: r.stderr, rc: r.rc } : { changed: true, name, state };
      }
      const groups =
        x.args.groups === undefined
          ? []
          : []
              .concat(x.args.groups)
              .flatMap((g) => String(g).split(","))
              .map((g) => g.trim())
              .filter(Boolean);
      const have = exists ? h.groupsOf(name) : [];
      const missing = groups.filter((g) => !have.includes(g));
      const shell = x.args.shell ? String(x.args.shell) : null;
      if (exists && !missing.length && (!shell || h.users[name].shell === shell))
        return { changed: false, name, state, uid: h.users[name].uid };
      if (x.check) return { changed: true, name, state };
      for (const g of groups) if (!h.groups[g]) return { failed: true, msg: `Group ${g} does not exist`, name };
      const cmd = exists
        ? `usermod ${missing.length ? (yes(x.args.append) ? "-aG " : "-G ") + q((yes(x.args.append) ? missing : groups).join(",")) + " " : ""}${shell ? "-s " + q(shell) + " " : ""}${q(name)}`
        : `useradd -m ${groups.length ? "-G " + q(groups.join(",")) + " " : ""}${shell ? "-s " + q(shell) + " " : ""}${q(name)}`;
      const r = sh(x.ctx, x.t, x.user, cmd);
      if (r.rc) return { failed: true, msg: r.stderr.replace(/\nℹ[\s\S]*$/, ""), rc: r.rc, cmd };
      return { changed: true, name, state, uid: (h.users[name] || {}).uid };
    },
    ufw: (x) => {
      const h = x.t.host;
      const cmds = [];
      if (x.args.rule) {
        const port =
          x.args.port !== undefined
            ? String(x.args.port) + (x.args.proto && x.args.proto !== "any" ? "/" + x.args.proto : "")
            : "";
        cmds.push(
          `ufw ${x.args.rule} ${x.args.from_ip || x.args.src ? `from ${x.args.from_ip || x.args.src} to any port ${x.args.port}` : port}`.trim(),
        );
      }
      if (x.args.state === "enabled") cmds.push("ufw --force enable");
      if (x.args.state === "disabled") cmds.push("ufw disable");
      if (!cmds.length) return { failed: true, msg: "one of the following is required: state, default, rule, logging" };
      const before = JSON.stringify(h.firewall);
      if (x.check) return { changed: true, commands: cmds };
      for (const c of cmds) {
        const r = sh(x.ctx, x.t, x.user, c);
        if (r.rc) return { failed: true, msg: r.stderr || r.stdout, rc: r.rc };
      }
      return { changed: JSON.stringify(h.firewall) !== before, commands: cmds };
    },
  };
  function cmdModule(x, viaShell) {
    const a = x.args;
    let cmd =
      a._raw_params !== undefined
        ? String(a._raw_params)
        : a.cmd !== undefined
          ? String(a.cmd)
          : a.argv
            ? [].concat(a.argv).map(q).join(" ")
            : "";
    if (!cmd.trim()) return { failed: true, rc: 256, msg: "no command given" };
    const h = x.t.host;
    if (a.creates && h.vfs.exists(String(a.creates)))
      return {
        changed: false,
        rc: 0,
        stdout: `skipped, since ${a.creates} exists`,
        msg: "Did not run command since '" + a.creates + "' exists",
      };
    if (a.removes && !h.vfs.exists(String(a.removes)))
      return {
        changed: false,
        rc: 0,
        stdout: `skipped, since ${a.removes} does not exist`,
        msg: "Did not run command since '" + a.removes + "' does not exist",
      };
    if (x.check) return { changed: false, skipped: true, msg: "Command would have run if not in check mode" };
    if (!viaShell && /[|&;<>$`]/.test(cmd.replace(/'[^']*'|"[^"]*"/g, ""))) {
      // the command module does not use a shell: | > && are passed as arguments
      const first = cmd.trim().split(/\s+/)[0];
      cmd = cmd.replace(/([|&;<>])/g, "\\$1");
      void first;
    }
    if (a.chdir) cmd = `cd ${q(a.chdir)} && ${cmd}`;
    const start = x.ctx.world.now();
    const r = sh(x.ctx, x.t, x.user, cmd);
    const res = {
      changed: true,
      cmd: a._raw_params !== undefined ? String(a._raw_params) : cmd,
      rc: r.rc,
      stdout: r.stdout,
      stderr: r.stderr,
      stdout_lines: r.stdout ? r.stdout.split("\n") : [],
      stderr_lines: r.stderr ? r.stderr.split("\n") : [],
      start: new Date(start).toISOString().replace("T", " ").replace("Z", ""),
    };
    if (r.rc === 127 && !viaShell)
      return Object.assign(res, {
        failed: true,
        rc: 2,
        msg: `[Errno 2] No such file or directory: b'${cmd.split(/\s+/)[0]}'`,
      });
    if (r.rc) return Object.assign(res, { failed: true, msg: "non-zero return code" });
    return res;
  }
  function pkgModule(x, mgr) {
    const h = x.t.host;
    const rhel = h.os === "rhel";
    const use = mgr || (rhel ? "dnf" : "apt");
    if ((use === "apt" && rhel) || (use === "dnf" && !rhel))
      return {
        failed: true,
        msg:
          use === "apt"
            ? "Could not import python modules: apt, apt_pkg. Please install python3-apt package."
            : "Could not import the dnf python module using /usr/bin/python3 (3.12.3). Please install `python3-dnf` package or ensure you have specified the correct ansible_python_interpreter.",
      };
    const names = []
      .concat(x.args.name || x.args.pkg || [])
      .flatMap((n) => String(n).split(","))
      .map((n) => n.trim())
      .filter(Boolean);
    const state = String(x.args.state || "present");
    if (!names.length && !yes(x.args.update_cache))
      return { failed: true, msg: "one of the following is required: name, pkg, upgrade, update_cache" };
    const absent = state === "absent" || state === "removed";
    const todo = names.filter((n) => (absent ? h.pkgs.has(n) : !h.pkgs.has(n) || state === "latest"));
    const realTodo = state === "latest" ? names.filter((n) => !h.pkgs.has(n)) : todo;
    if (!realTodo.length) return { changed: false, cache_updated: !!yes(x.args.update_cache) };
    if (x.check) return { changed: true };
    if (x.user !== "root")
      return use === "apt"
        ? {
            failed: true,
            msg: "Failed to lock apt for exclusive operation: Failed to lock directory /var/lib/apt/lists/: E:Could not open lock file /var/lib/apt/lists/lock - open (13: Permission denied)",
          }
        : { failed: true, msg: "This command has to be run under the root user.", rc: 1, results: [] };
    const cmd =
      use === "apt"
        ? `apt-get ${absent ? "remove" : "install"} -y ${realTodo.join(" ")}`
        : `dnf ${absent ? "remove" : "install"} -y ${realTodo.join(" ")}`;
    const r = sh(x.ctx, x.t, "root", cmd);
    if (r.rc) {
      const miss = realTodo.find((n) => !h.pkgs.has(n));
      return use === "apt"
        ? { failed: true, msg: `No package matching '${miss}' is available` }
        : {
            failed: true,
            msg: `Failed to install some of the specified packages`,
            failures: [`No package ${miss} available.`],
            rc: 1,
            results: [],
          };
    }
    return { changed: true, stdout: r.stdout.split("\n").slice(-3).join("\n") };
  }
  function svcModule(x) {
    const h = x.t.host;
    const name = String(x.args.name || "");
    if (yes(x.args.daemon_reload) && !name) {
      if (!x.check) sh(x.ctx, x.t, x.user, "systemctl daemon-reload");
      return { changed: true };
    }
    if (!name) return { failed: true, msg: "missing required arguments: name" };
    const s = h.svcName(name);
    if (!h.knownService(s)) return { failed: true, msg: `Could not find the requested service ${name}: host` };
    if (yes(x.args.daemon_reload) && !x.check) sh(x.ctx, x.t, x.user, "systemctl daemon-reload");
    const cmds = [];
    const active = h.svcState(s) === "active";
    const st = x.args.state;
    if (st === "started" && !active) cmds.push("start");
    if (st === "stopped" && active) cmds.push("stop");
    if (st === "restarted") cmds.push("restart");
    if (st === "reloaded") cmds.push(active ? "reload" : "start");
    if (x.args.enabled !== undefined) {
      const en = sh(x.ctx, x.t, x.user, `systemctl is-enabled ${s}`).stdout.trim() === "enabled";
      if (yes(x.args.enabled) !== en) cmds.push(yes(x.args.enabled) ? "enable" : "disable");
    }
    if (!cmds.length)
      return {
        changed: false,
        name,
        state: active ? "started" : "stopped",
        status: { ActiveState: active ? "active" : "inactive" },
      };
    if (x.check) return { changed: true, name };
    for (const c of cmds) {
      const r = sh(x.ctx, x.t, x.user, `systemctl ${c} ${s}`);
      if (r.rc) {
        const why = /Interactive authentication required/.test(r.stderr)
          ? `Unable to ${c} service ${s}: Failed to ${c} ${s}.service: Interactive authentication required.\nSee system logs and 'systemctl status ${s}.service' for details.\n`
          : `Unable to ${c} service ${s}: Job for ${s}.service failed because the control process exited with error code.\nSee "systemctl status ${s}.service" and "journalctl -xeu ${s}.service" for details.\n`;
        return { failed: true, msg: why, changed: false };
      }
    }
    return {
      changed: true,
      name,
      state: h.svcState(s) === "active" ? "started" : "stopped",
      enabled: x.args.enabled !== undefined ? yes(x.args.enabled) : undefined,
    };
  }
  const ALIAS = { "ansible.builtin.": "", "ansible.posix.": "", "community.general.": "" };
  function modName(k) {
    for (const p of Object.keys(ALIAS)) if (k.startsWith(p)) return k.slice(p.length);
    return k;
  }
  const TASK_KEYS = new Set([
    "name",
    "become",
    "become_user",
    "when",
    "loop",
    "with_items",
    "notify",
    "register",
    "ignore_errors",
    "changed_when",
    "failed_when",
    "tags",
    "vars",
    "check_mode",
    "diff",
    "args",
    "delegate_to",
    "run_once",
    "no_log",
    "listen",
  ]);

  /* ================================================================ output */
  const banner = (s) => {
    const w = [...s].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e7f ? 2 : 1), 0);
    return s + " " + "*".repeat(Math.max(3, 79 - w));
  };
  const jdump = (o) => JSON.stringify(o, null, 4);
  // one-line JSON as Python's json.dumps writes it ("a": 1, "b": 2)
  const pyjson = (v) =>
    Array.isArray(v)
      ? "[" + v.map(pyjson).join(", ") + "]"
      : U.isObj(v)
        ? "{" +
          Object.entries(v)
            .filter(([, x]) => x !== undefined)
            .map(([k, x]) => JSON.stringify(k) + ": " + pyjson(x))
            .join(", ") +
          "}"
        : JSON.stringify(v ?? null);
  function shown(res) {
    const o = {};
    for (const [k, v] of Object.entries(res)) if (v !== undefined && k !== "diff" && !k.startsWith("_")) o[k] = v;
    return o;
  }
  function recap(stats) {
    const lines = [banner("PLAY RECAP")];
    for (const h of Object.keys(stats).sort()) {
      const s = stats[h];
      lines.push(
        h.padEnd(26) +
          " : " +
          [
            ["ok", s.ok],
            ["changed", s.changed],
            ["unreachable", s.unreachable],
            ["failed", s.failed],
            ["skipped", s.skipped],
            ["rescued", 0],
            ["ignored", s.ignored],
          ]
            .map(([k, v]) => `${k}=${String(v).padEnd(4)}`)
            .join(" ")
            .trimEnd(),
      );
    }
    return lines.join("\n");
  }

  /* ================================================================ run a task on a host */
  function runTask(ctx, play, task, hostName, st, opt) {
    const modKey = Object.keys(task).filter((k) => !TASK_KEYS.has(k));
    const mod = modName(modKey[0]);
    const become = task.become !== undefined ? yes(task.become) : play.become;
    const user = become ? String(task.become_user || play.becomeUser || "root") : st.t.user;
    const vars = Object.assign({}, play.vars, st.vars, st.facts, st.registered, task.vars || {}, opt.extra);
    if (task.when !== undefined) {
      const conds = [].concat(task.when);
      try {
        if (
          !conds.every((c) =>
            typeof c === "boolean" ? c : truthy(evalJ(String(c).replace(/^\{\{\s*|\s*\}\}$/g, ""), vars)),
          )
        )
          return [{ status: "skipping", res: { changed: false, skip_reason: "Conditional result was False" } }];
      } catch (e) {
        return [
          {
            status: "failed",
            res: {
              msg: `The conditional check '${conds.join(" and ")}' failed. The error was: error while evaluating conditional (${conds.join(" and ")}): ${e.message}`,
            },
          },
        ];
      }
    }
    let items = null;
    const loopSrc = task.loop !== undefined ? task.loop : task.with_items;
    if (loopSrc !== undefined) {
      try {
        items = templ(loopSrc, vars);
      } catch (e) {
        return [{ status: "failed", res: { msg: `'${e.message}'` } }];
      }
      if (!Array.isArray(items))
        return [
          {
            status: "failed",
            res: {
              msg: `Invalid data passed to 'loop', it requires a list, got this instead: ${items}. Hint: If you passed a list/dict of just one element, try adding wantlist=True to your lookup invocation or use q/query instead of lookup.`,
            },
          },
        ];
      if (task.with_items !== undefined) items = items.flat();
    }
    const out = [];
    for (const item of items === null ? [undefined] : items) {
      const v = item === undefined ? vars : Object.assign({}, vars, { item });
      let raw = task[modKey[0]];
      if (typeof raw === "string") raw = /^(command|shell|raw)$/.test(mod) ? { _raw_params: raw } : kvParse(raw);
      raw = Object.assign({}, raw || {}, task.args || {});
      let args;
      try {
        args = templ(raw, v);
      } catch (e) {
        out.push({
          status: "failed",
          item,
          res: { msg: `The task includes an option with an undefined variable. The error was: ${e.message}` },
        });
        continue;
      }
      let res;
      try {
        res = MODULES[mod]({
          ctx,
          t: st.t,
          user,
          args,
          vars: v,
          hostVars: st.registered,
          play,
          check: opt.check || task.check_mode === true,
        });
      } catch (e) {
        res = { failed: true, msg: `MODULE FAILURE\nSee stdout/stderr for the exact error\n${e.message}` };
      }
      if (task.changed_when !== undefined)
        res.changed = truthy(
          typeof task.changed_when === "boolean"
            ? task.changed_when
            : evalJ(String(task.changed_when), Object.assign({}, v, task.register ? { [task.register]: res } : {})),
        );
      if (task.failed_when !== undefined)
        res.failed = truthy(
          typeof task.failed_when === "boolean"
            ? task.failed_when
            : evalJ(String(task.failed_when), Object.assign({}, v, task.register ? { [task.register]: res } : {})),
        );
      const status = res.failed ? "failed" : res.skipped ? "skipping" : res.changed ? "changed" : "ok";
      out.push({ status, item, res });
    }
    if (task.register) {
      const one =
        out.length === 1 && items === null
          ? Object.assign({}, out[0].res)
          : {
              changed: out.some((x) => x.status === "changed"),
              results: out.map((x) => Object.assign({ item: x.item }, x.res)),
              failed: out.some((x) => x.status === "failed"),
            };
      delete one.diff;
      st.registered[task.register] = one;
    }
    return out;
  }
  function lineFor(name, r, verbose, isDebug, loop) {
    const it = loop ? ` => (item=${typeof r.item === "object" ? JSON.stringify(r.item) : r.item})` : "";
    if (r.status === "failed")
      return `${loop ? "failed" : "fatal"}: [${name}]${loop ? it : ""}: FAILED! => ${pyjson(Object.assign({ changed: false }, shown(r.res), { failed: undefined }))}`.replace(
        /(\]\s=> \(item=[^)]*\)): FAILED!/,
        "$1",
      );
    if (r.status === "skipping") return `skipping: [${name}]${it}`;
    if (isDebug) {
      const o = shown(r.res);
      delete o.changed;
      return `ok: [${name}]${it} => ${jdump(o)}`;
    }
    const base = `${r.status}: [${name}]${it}`;
    if (verbose) return `${base} => ${pyjson(shown(r.res))}`;
    return base;
  }

  /* ================================================================ playbook */
  function runPlaybook(ctx, a, path, inv, opt) {
    const text = ctx.vfs.read(path);
    let plays;
    try {
      plays = read(text);
    } catch (e) {
      return fail(badYaml(path, text, e), 4);
    }
    if (!Array.isArray(plays))
      return fail(
        `ERROR! A playbook must be a list of plays, got a ${U.isObj(plays) ? "AnsibleMapping" : "str"} instead\n\nThe error appears to be in '${path}': line 1, column 1, but may\nbe elsewhere in the file depending on the exact syntax problem.`,
        4,
      );
    // validate before running anything (as ansible-playbook does)
    for (const p of plays) {
      if (!U.isObj(p))
        return fail(`ERROR! playbook entries must be either valid plays or 'import_playbook' statements`, 4);
      if (p.roles)
        return fail(
          IG.t(
            "ERROR! the role '{0}' was not found\nℹ このシミュレータはロールに対応していません。tasks に直接書いてください。",
            { 0: [].concat(p.roles)[0] },
          ),
          1,
        );
      if (p.hosts === undefined) return fail(`ERROR! the field 'hosts' is required but was not set`, 4);
      for (const [sec, list] of [
        ["tasks", p.tasks],
        ["handlers", p.handlers],
        ["pre_tasks", p.pre_tasks],
        ["post_tasks", p.post_tasks],
      ]) {
        if (list === undefined || list === null) continue;
        if (!Array.isArray(list)) return fail(`ERROR! A malformed block was encountered while loading ${sec}`, 4);
        for (const t of list) {
          if (!U.isObj(t)) return fail(`ERROR! A malformed block was encountered while loading ${sec}`, 4);
          const mods = Object.keys(t).filter((k) => !TASK_KEYS.has(k));
          if (!mods.length)
            return fail(
              `ERROR! no module/action detected in task.\n\nThe error appears to be in '${path}'. The offending task: ${t.name || "(unnamed)"}`,
              4,
            );
          if (mods.length > 1)
            return fail(
              `ERROR! conflicting action statements: ${mods.join(", ")}\n\nThe error appears to be in '${path}'. The offending task: ${t.name || "(unnamed)"}`,
              4,
            );
          if (!MODULES[modName(mods[0])])
            return fail(
              `ERROR! couldn't resolve module/action '${mods[0]}'. This often indicates a misspelling, missing collection, or incorrect module path.\n\nThe error appears to be in '${path}'. The offending task: ${t.name || mods[0]}`,
              4,
            );
        }
      }
    }
    if (a.flags["syntax-check"]) return ok(`\nplaybook: ${a.pos[0]}`);
    const out = [];
    const stats = {};
    const bump = (h, k) => {
      stats[h] = stats[h] || { ok: 0, changed: 0, unreachable: 0, failed: 0, skipped: 0, ignored: 0 };
      if (k) stats[h][k]++;
    };
    const dead = new Set();
    const limit = U.first(a.flags.l || a.flags.limit);
    const listTasks = a.flags["list-tasks"],
      listHosts = a.flags["list-hosts"];
    if (listTasks || listHosts) {
      const lines = ["", `playbook: ${a.pos[0]}`];
      plays.forEach((p, i) => {
        let hs = match(inv, templ(String(p.hosts), opt.extra));
        if (limit) hs = hs.filter((h) => match(inv, limit).includes(h));
        lines.push("", `  play #${i + 1} (${p.hosts}): ${p.name || p.hosts}\tTAGS: []`);
        if (listHosts)
          lines.push(`    pattern: ['${p.hosts}']`, `    hosts (${hs.length}):`, ...hs.map((h) => "      " + h));
        if (listTasks)
          lines.push(
            "    tasks:",
            ...[]
              .concat(p.pre_tasks || [], p.tasks || [], p.post_tasks || [])
              .map((t) => `      ${t.name || Object.keys(t).find((k) => !TASK_KEYS.has(k))}\tTAGS: []`),
          );
      });
      return ok(lines.join("\n"));
    }
    for (const p of plays) {
      const pattern = templ(String(p.hosts), opt.extra);
      let hs = match(inv, pattern);
      if (limit) hs = hs.filter((h) => match(inv, limit).includes(h));
      out.push("", banner(`PLAY [${p.name || pattern}]`));
      if (!hs.length) {
        out.push("skipping: no hosts matched");
        continue;
      }
      const play = {
        become: yes(p.become),
        becomeUser: p.become_user,
        vars: Object.assign({}, p.vars || {}),
        dir: VFS.parent(path),
      };
      for (const vf of [].concat(p.vars_files || [])) {
        const f = ctx.resolve(VFS.norm(String(vf), play.dir, play.dir));
        if (!ctx.vfs.isFile(f))
          return fail(
            `ERROR! vars file ${vf} was not found\nCould not find file on the Ansible Controller.\nIf you are using a module and expect the file to exist on the remote, see the remote_src option`,
            1,
          );
        Object.assign(play.vars, read(ctx.vfs.read(f)) || {});
      }
      const states = {};
      for (const h of hs) {
        const vars = hostVars(inv, h);
        states[h] = {
          name: h,
          vars: Object.assign(
            {
              inventory_hostname: h,
              groups: Object.fromEntries(Object.keys(inv.groups).map((g) => [g, groupHosts(inv, g)])),
              group_names: groupsOf(inv, h).filter((g) => g !== "all" && g !== "ungrouped"),
            },
            vars,
          ),
          facts: {},
          registered: {},
          t: target(ctx, h, vars),
          notified: [],
        };
        bump(h);
      }
      const live = () => hs.filter((h) => !dead.has(h));
      if (p.gather_facts !== false && !/^(no|false)$/i.test(String(p.gather_facts))) {
        out.push("", banner("TASK [Gathering Facts]"));
        for (const h of live()) {
          const s = states[h];
          if (s.t.error) {
            out.push(`fatal: [${h}]: UNREACHABLE! => ${pyjson({ changed: false, msg: s.t.error, unreachable: true })}`);
            bump(h, "unreachable");
            dead.add(h);
            continue;
          }
          s.facts = facts(s.t.host, h);
          out.push(`ok: [${h}]`);
          bump(h, "ok");
        }
      }
      const runList = (list, isHandler) => {
        for (const task of list || []) {
          const mod = modName(Object.keys(task).find((k) => !TASK_KEYS.has(k)));
          const tn = task.name ? templ(String(task.name), Object.assign({}, play.vars, opt.extra)) : mod;
          if (!live().length) break;
          const targets = isHandler
            ? live().filter(
                (h) =>
                  states[h].notified.includes(task.name) ||
                  [].concat(task.listen || []).some((l) => states[h].notified.includes(l)),
              )
            : live();
          if (!targets.length) continue;
          out.push("", banner(`${isHandler ? "RUNNING HANDLER" : "TASK"} [${tn}]`));
          for (const h of targets) {
            const s = states[h];
            if (s.t.error) {
              out.push(
                `fatal: [${h}]: UNREACHABLE! => ${pyjson({ changed: false, msg: s.t.error, unreachable: true })}`,
              );
              bump(h, "unreachable");
              dead.add(h);
              continue;
            }
            const rs = runTask(ctx, play, task, h, s, opt);
            const loop = rs.length > 1 || (rs[0] && rs[0].item !== undefined);
            for (const r of rs) {
              if (opt.diff && r.res.diff && r.status === "changed") out.push(r.res.diff);
              out.push(lineFor(h, r, opt.verbose, mod === "debug", loop));
            }
            const failed = rs.some((r) => r.status === "failed");
            const changed = rs.some((r) => r.status === "changed");
            const skipped = rs.every((r) => r.status === "skipping");
            if (failed && task.ignore_errors && yes(task.ignore_errors)) {
              out.push("...ignoring");
              bump(h, "ok");
              bump(h, "ignored");
              continue;
            }
            if (failed) {
              bump(h, "failed");
              dead.add(h);
              continue;
            }
            if (skipped) {
              bump(h, "skipped");
              continue;
            }
            bump(h, "ok");
            if (changed) {
              bump(h, "changed");
              for (const n of [].concat(task.notify || [])) if (!s.notified.includes(n)) s.notified.push(n);
            }
          }
          if (!live().length) {
            out.push("", "NO MORE HOSTS LEFT " + "*".repeat(61));
            break;
          }
        }
      };
      runList(p.pre_tasks);
      runList(p.tasks);
      runList(p.handlers, true);
      runList(p.post_tasks);
      for (const h of hs) states[h].notified = [];
    }
    out.push("", recap(stats));
    const code = Object.values(stats).some((s) => s.unreachable)
      ? 4
      : Object.values(stats).some((s) => s.failed)
        ? 2
        : 0;
    ctx.world.ansibleRuns = (ctx.world.ansibleRuns || []).concat([
      { at: ctx.world.now(), file: path, check: !!opt.check, stats, code },
    ]);
    return { out: out.join("\n").replace(/^\n/, ""), code, err: false };
  }

  /* ================================================================ commands */
  const VF = [
    "i",
    "inventory",
    "m",
    "module-name",
    "a",
    "args",
    "e",
    "extra-vars",
    "u",
    "user",
    "l",
    "limit",
    "become-user",
    "f",
    "forks",
    "t",
    "tags",
    "start-at-task",
    "M",
  ];
  function extraVars(ctx, a) {
    const out = {};
    for (const e of U.list(a.flags.e || a.flags["extra-vars"])) {
      const s = String(e);
      if (s.startsWith("@")) {
        const p = ctx.resolve(s.slice(1));
        if (!ctx.vfs.isFile(p)) throw new Error(`ERROR! the file_name '${p}' does not exist, or is not readable`);
        Object.assign(out, read(ctx.vfs.read(p)) || {});
      } else if (/^\s*\{/.test(s)) Object.assign(out, JSON.parse(s));
      else Object.assign(out, kvParse(s));
    }
    return out;
  }
  function common(argv, ctx) {
    const args = argv.map((x) => (x === "-vv" || x === "-vvv" || x === "-vvvv" ? "-v" : x));
    const a = U.args(args, VF);
    const cfg = config(ctx);
    let invr;
    try {
      invr = loadInventory(ctx, a, cfg);
    } catch (e) {
      return { error: fail(e.message, 1) };
    }
    let extra;
    try {
      extra = extraVars(ctx, a);
    } catch (e) {
      return { error: fail(e.message, 1) };
    }
    return { a, cfg, inv: invr.inv, warn: invr.warn, extra };
  }
  function version(name, ctx, cfg) {
    return `${name} [core ${CORE}]\n  config file = ${cfg.file || "None"}\n  configured module search path = ['${ctx.shell.home()}/.ansible/plugins/modules', '/usr/share/ansible/plugins/modules']\n  ansible python module location = /usr/lib/python3/dist-packages/ansible\n  ansible collection location = ${ctx.shell.home()}/.ansible/collections:/usr/share/ansible/collections\n  executable location = /usr/bin/${name}\n  python version = 3.12.3 (main, Nov  6 2024, 18:32:19) [GCC 13.2.0] (/usr/bin/python3)\n  jinja version = 3.1.2\n  libyaml = True`;
  }
  C.ansible = (argv, ctx) => {
    const c = common(argv, ctx);
    if (c.error) return c.error;
    const { a, inv, warn, extra, cfg } = c;
    if (a.flags.version) return ok(version("ansible", ctx, cfg));
    if (a.flags.help || a.flags.h || !a.pos[0])
      return fail(
        "usage: ansible [-h] [--version] [-v] [-b] [--become-method BECOME_METHOD]\n               [--become-user BECOME_USER] [-K] [-i INVENTORY] [--list-hosts]\n               [-l SUBSET] [-P POLL_INTERVAL] [-B SECONDS] [-o] [-t TREE]\n               [--private-key PRIVATE_KEY_FILE] [-u REMOTE_USER] [-c CONNECTION]\n               [-T TIMEOUT] [-C] [-D] [-e EXTRA_VARS] [-f FORKS] [-M MODULE_PATH]\n               [-a MODULE_ARGS] [-m MODULE_NAME]\n               pattern\nansible: error: the following arguments are required: pattern",
        2,
      );
    let hs = match(inv, a.pos[0]);
    const limit = U.first(a.flags.l || a.flags.limit);
    if (limit) hs = hs.filter((h) => match(inv, limit).includes(h));
    if (a.flags["list-hosts"]) return ok(`  hosts (${hs.length}):\n` + hs.map((h) => "    " + h).join("\n"));
    if (!hs.length)
      return ok(
        warn
          .concat([
            `[WARNING]: Could not match supplied host pattern, ignoring: ${a.pos[0]}`,
            "[WARNING]: No hosts matched, nothing to do",
          ])
          .join("\n"),
      );
    const mod = modName(String(U.first(a.flags.m || a.flags["module-name"]) || "command"));
    if (!MODULES[mod])
      return fail(
        `ERROR! couldn't resolve module/action '${mod}'. This often indicates a misspelling, missing collection, or incorrect module path.`,
        1,
      );
    const rawArgs = U.first(a.flags.a || a.flags.args);
    if (/^(command|shell|raw)$/.test(mod) && !rawArgs) return fail(`ERROR! No argument passed to ${mod} module`, 1);
    const become = !!(a.flags.b || a.flags.become || yes(cfg["privilege_escalation.become"] || false));
    const out = warn.filter((x) => !/No inventory/.test(x));
    let code = 0;
    const play = { become, vars: {}, dir: ctx.cwd };
    for (const h of hs) {
      const vars = hostVars(inv, h);
      if (a.flags.u || a.flags.user) vars.ansible_user = U.first(a.flags.u || a.flags.user);
      const t = target(ctx, h, vars);
      if (t.error) {
        out.push(`${h} | UNREACHABLE! => ${jdump({ changed: false, msg: t.error, unreachable: true })}`);
        code = 4;
        continue;
      }
      const st = {
        t,
        vars: Object.assign({ inventory_hostname: h }, vars),
        facts: facts(t.host, h),
        registered: {},
        notified: [],
      };
      const task = {
        [mod]: /^(command|shell|raw)$/.test(mod) ? String(rawArgs) : rawArgs ? kvParse(String(rawArgs)) : {},
      };
      if (/^(command|shell|raw)$/.test(mod)) task[mod] = { _raw_params: String(rawArgs) };
      const [r] = runTask(ctx, play, task, h, st, { check: !!(a.flags.C || a.flags.check), extra });
      if (/^(command|shell|raw)$/.test(mod) && !r.res.skipped) {
        const body = [r.res.stdout, r.res.stderr].filter(Boolean).join("\n");
        if (r.status === "failed") {
          out.push(
            `${h} | FAILED | rc=${r.res.rc} >>\n${body}${body ? "" : ""}${r.res.msg === "non-zero return code" ? (body ? "" : "") + "non-zero return code" : r.res.msg}`,
          );
          code = 2;
        } else out.push(`${h} | CHANGED | rc=${r.res.rc} >>\n${body}`);
        continue;
      }
      const res = shown(r.res);
      if (mod === "ping") res.ansible_facts = { discovered_interpreter_python: "/usr/bin/python3" };
      const label =
        r.status === "failed"
          ? "FAILED!"
          : r.status === "changed"
            ? "CHANGED"
            : r.status === "skipping"
              ? "SKIPPED"
              : "SUCCESS";
      if (r.status === "failed") code = 2;
      if ((a.flags.D || a.flags.diff) && r.res.diff) out.push(r.res.diff);
      out.push(
        `${h} | ${label} => ${jdump(Object.assign(mod === "ping" ? { ansible_facts: res.ansible_facts } : {}, res))}`,
      );
    }
    ctx.world.ansibleAdhoc = (ctx.world.ansibleAdhoc || []).concat([{ at: ctx.world.now(), mod, hosts: hs, code }]);
    return { out: out.join("\n"), code, err: false };
  };
  C["ansible-playbook"] = (argv, ctx) => {
    const c = common(argv, ctx);
    if (c.error) return c.error;
    const { a, inv, warn, extra, cfg } = c;
    if (a.flags.version) return ok(version("ansible-playbook", ctx, cfg));
    if (a.flags.help || a.flags.h || !a.pos[0])
      return fail(
        "usage: ansible-playbook [-h] [--version] [-v] [--private-key PRIVATE_KEY_FILE]\n                        [-u REMOTE_USER] [-c CONNECTION] [-T TIMEOUT]\n                        [--ssh-common-args SSH_COMMON_ARGS] [--force-handlers]\n                        [--flush-cache] [-b] [--become-method BECOME_METHOD]\n                        [--become-user BECOME_USER] [-K] [-t TAGS]\n                        [--skip-tags SKIP_TAGS] [-C] [-D] [-i INVENTORY]\n                        [--list-hosts] [-l SUBSET] [-e EXTRA_VARS]\n                        [--syntax-check] [--list-tasks] [--start-at-task START_AT_TASK]\n                        playbook [playbook ...]\nansible-playbook: error: the following arguments are required: playbook",
        2,
      );
    const path = ctx.resolve(a.pos[0]);
    if (!ctx.vfs.isFile(path)) return fail(`ERROR! the playbook: ${a.pos[0]} could not be found`, 1);
    if (!ctx.host.canRead(ctx.user, path)) return fail(`ERROR! the playbook: ${a.pos[0]} could not be found`, 1);
    const r = runPlaybook(ctx, a, path, inv, {
      check: !!(a.flags.C || a.flags.check),
      diff: !!(a.flags.D || a.flags.diff),
      verbose: !!a.flags.v,
      extra,
    });
    if (r.err) return r;
    r.out = warn
      .filter((x) => !/No inventory/.test(x) || !Object.keys(inv.hosts).length)
      .concat([r.out])
      .join("\n");
    return r;
  };
  C["ansible-inventory"] = (argv, ctx) => {
    const c = common(argv, ctx);
    if (c.error) return c.error;
    const { a, inv, warn } = c;
    if (a.flags.graph) {
      const root = a.pos[0] || "all";
      if (!inv.groups[root]) return fail(`ERROR! Pattern must be valid group name when using --graph`, 1);
      const lines = [`@${root}:`];
      const walk = (g, pre) => {
        const kids = (
          g === "all"
            ? ["ungrouped"].concat(inv.groups.all.children.filter((x) => x !== "ungrouped"))
            : inv.groups[g].children
        ).filter((x) => inv.groups[x]);
        for (const k of kids) {
          lines.push(`${pre}|--@${k}:`);
          walk(k, pre + "|  ");
        }
        if (g !== "all") for (const h of inv.groups[g].hosts) lines.push(`${pre}|--${h}${a.flags.vars ? "" : ""}`);
      };
      walk(root, "  ");
      return ok(warn.concat(lines).join("\n"));
    }
    if (a.flags.host) {
      const h = a.flags.host === true ? a.pos[0] : a.flags.host;
      if (!inv.hosts[h]) return fail(`ERROR! You must pass a single valid host to --host parameter`, 1);
      return ok(JSON.stringify(hostVars(inv, h), null, 4));
    }
    if (a.flags.list || a.flags.yaml) {
      const o = {
        _meta: {
          hostvars: Object.fromEntries(
            Object.keys(inv.hosts)
              .map((h) => [h, hostVars(inv, h)])
              .filter(([, v]) => Object.keys(v).length),
          ),
        },
        all: { children: ["ungrouped"].concat(inv.groups.all.children.filter((x) => x !== "ungrouped")) },
      };
      for (const [g, x] of Object.entries(inv.groups)) {
        if (g === "all") continue;
        const e = {};
        if (x.hosts.length) e.hosts = x.hosts;
        if (x.children.length) e.children = x.children;
        if (Object.keys(e).length) o[g] = e;
      }
      return ok(a.flags.yaml ? Y.stringify(o).replace(/\n$/, "") : JSON.stringify(o, null, 4));
    }
    return fail(
      "usage: ansible-inventory [-h] [--version] [-v] [-i INVENTORY] [-l SUBSET]\n                         [--vault-id VAULT_IDS] [--playbook-dir BASEDIR]\n                         [-e EXTRA_VARS] [--list] [--host HOST] [--graph]\n                         [-y] [--toml] [--vars] [--export]\n                         [--output OUTPUT_FILE]\n                         [group]\nansible-inventory: error: No action selected, at least one of --host, --graph or --list needs to be specified.",
      2,
    );
  };
  const DOCS = {
    ping: "Try to connect to host, verify a usable python and return `pong' on success",
    command: "Execute commands on targets (no shell: | > && are not special)",
    shell: "Execute shell commands on targets",
    copy: "Copy files to remote locations (src= or content=, dest=, owner, group, mode)",
    template: "Template a file out to a target host (Jinja2: {{ var }}, {% if %}, {% for %})",
    file: "Manage files and file properties (state=file|directory|touch|link|absent, mode, owner)",
    lineinfile: "Manage lines in text files (path, regexp, line, state, create)",
    apt: "Manages apt-packages (name, state=present|latest|absent, update_cache)",
    dnf: "Manages packages with the dnf package manager",
    package: "Generic OS package manager",
    service: "Manage services (name, state=started|stopped|restarted|reloaded, enabled)",
    systemd: "Manage systemd units (adds daemon_reload)",
    user: "Manage user accounts (name, groups, append, shell, state)",
    ufw: "Manage firewall with UFW (rule=allow|deny, port, proto, state=enabled)",
    debug: "Print statements during execution (msg= or var=)",
    set_fact: "Set host variable(s) and fact(s)",
    assert: "Asserts given expressions are true (that, fail_msg)",
    fail: "Fail with custom message",
  };
  C["ansible-doc"] = (argv, ctx) => {
    const a = U.args(argv, []);
    if (a.flags.l || a.flags.list)
      return ok(
        Object.keys(DOCS)
          .sort()
          .map((m) => `ansible.builtin.${m.padEnd(16)} ${DOCS[m]}`)
          .join("\n"),
      );
    const m = a.pos[0] && modName(a.pos[0]);
    if (!m)
      return fail(
        "usage: ansible-doc [-h] [--version] [-v] [-M MODULE_PATH] [-l] [-s] [plugin ...]\nansible-doc: error: Incorrect options passed",
        2,
      );
    if (!DOCS[m]) return ok(`[WARNING]: ${a.pos[0]} was not found`);
    void ctx;
    return ok(
      `> ANSIBLE.BUILTIN.${m.toUpperCase()}    (/usr/lib/python3/dist-packages/ansible/modules/${m}.py)\n\n  ${DOCS[m]}\n\nEXAMPLES:\n\n- name: ${m}\n  ansible.builtin.${m}:` +
        (m === "apt"
          ? "\n    name: nginx\n    state: present"
          : m === "service"
            ? "\n    name: nginx\n    state: started\n    enabled: true"
            : m === "copy"
              ? '\n    src: index.html\n    dest: /var/www/html/index.html\n    mode: "0644"'
              : ""),
    );
  };
  IG.ansible = { parseInventory, match, MODULES, templ };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
