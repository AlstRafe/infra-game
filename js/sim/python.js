/* A small Python: enough of the language for the scripts and the web apps that people write while they learn to run
 * them on a server or in a container (functions, classes, exceptions, comprehensions, f-strings …). It walks over the
 * tree of the program; what the program sees of the world (files, time, network) comes from sim/pylib.js.
 * IG.python.run(source, options) runs a file, IG.Py is the interpreter itself. */
(function (IG) {
  "use strict";
  /* ================================================================ values
   * int: a JavaScript number, float: F, str: string, list: array, tuple: T, dict: D, set: S, None: null. */
  class F {
    constructor(v) {
      this.v = v;
    }
  }
  const T = /** @type {any} */ (class T extends Array {});
  const tuple = (list) => T.from(list);
  /** A tuple whose places have names: namedtuple, sys.version_info, time.localtime(). */
  const named = (name, names, values, more) => Object.assign(tuple(values), { typeName: name, names }, more);
  const isInt = (v) => typeof v === "number" || typeof v === "bigint";
  // an int beyond what a JavaScript number holds exactly is a BigInt
  const small = (b) => (b >= -9007199254740991n && b <= 9007199254740991n ? Number(b) : b);
  const keyOf = (v, py) => {
    if (typeof v === "string") return "s" + v;
    if (isInt(v)) return "n" + v;
    if (typeof v === "boolean") return "n" + (v ? 1 : 0);
    if (v instanceof F) return "n" + v.v;
    if (v === null) return "None";
    if (v instanceof T) return "t(" + v.map((x) => keyOf(x, py)).join("\u0001") + ")";
    if (v instanceof Bytes) return "b" + v.v;
    if (v instanceof S && v.frozen)
      return (
        "f(" +
        v.list
          .map((x) => keyOf(x, py))
          .sort()
          .join("\u0001") +
        ")"
      );
    if (Array.isArray(v) || v instanceof D || v instanceof S)
      throw py.err("TypeError", `unhashable type: '${typeName(v)}'`);
    if (v instanceof Obj) {
      const f = v.cls.find("__hash__");
      if (f) return "h" + py.call(f, [v]);
      if (v.cls.find("__eq__")) throw py.err("TypeError", `unhashable type: '${v.cls.name}'`);
    }
    if (v.key !== undefined && typeof v.key === "function") return "k" + v.key();
    if (!v.uid) v.uid = ++uid;
    return "o" + v.uid;
  };
  let uid = 0;
  const D = /** @type {any} */ (
    class D {
      constructor(py, entries = []) {
        this.py = py;
        this.m = new Map();
        for (const [k, v] of entries) this.set(k, v);
      }
      set(k, v) {
        const id = keyOf(k, this.py);
        const e = this.m.get(id);
        if (e) e[1] = v;
        else this.m.set(id, [k, v]);
      }
      get(k) {
        const e = this.m.get(keyOf(k, this.py));
        return e ? e[1] : undefined;
      }
      has(k) {
        return this.m.has(keyOf(k, this.py));
      }
      delete(k) {
        return this.m.delete(keyOf(k, this.py));
      }
      get list() {
        return [...this.m.values()];
      }
    }
  );
  const S = /** @type {any} */ (
    class S {
      constructor(py, items = []) {
        this.py = py;
        this.m = new Map();
        for (const x of items) this.add(x);
      }
      add(x) {
        this.m.set(keyOf(x, this.py), x);
      }
      has(x) {
        return this.m.has(keyOf(x, this.py));
      }
      get list() {
        const all = [...this.m.values()];
        return all.every((x) => typeof x === "number") ? slots(all) : all;
      }
    }
  );
  // the order of a set of ints: their places in the table that Python keeps
  function slots(all) {
    let size = 8;
    let table = new Map();
    let n = 0;
    const put = (x) => {
      const mask = size - 1;
      let h = Math.abs(x) === 1 && x < 0 ? -2 : x;
      let i = ((h % size) + size) % size;
      h = Math.abs(h);
      for (;;) {
        for (let k = 0; k <= (i + 9 <= mask ? 9 : 0); k++)
          if (!table.has(i + k)) {
            table.set(i + k, x);
            return;
          }
        h = Math.floor(h / 32);
        i = (i * 5 + 1 + h) & mask;
      }
    };
    for (const x of all) {
      put(x);
      n++;
      if (n * 5 < (size - 1) * 3) continue;
      const want = n > 50000 ? n * 2 : n * 4;
      size = 8;
      while (size <= want) size *= 2;
      const old = [...table].sort((a, b) => a[0] - b[0]);
      table = new Map();
      for (const [, y] of old) put(y);
    }
    return [...table].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
  }
  /** What keys(), values() and items() give: it follows the dict. */
  class View {
    constructor(d, what) {
      this.d = d;
      this.what = what;
    }
    get typeName() {
      return `dict_${this.what}`;
    }
    *[Symbol.iterator]() {
      for (const [k, v] of this.d.m.values())
        yield this.what === "keys" ? k : this.what === "values" ? v : tuple([k, v]);
    }
    size() {
      return this.d.m.size;
    }
    has(x) {
      return this.what === "keys" ? this.d.has(x) : [...this].some((y) => this.d.py.equal(x, y));
    }
    repr() {
      return `dict_${this.what}(${this.d.py.repr([...this])})`;
    }
    equals(o) {
      return this.d.py.equal(this.set(), o instanceof View ? o.set() : o);
    }
    set() {
      return new S(this.d.py, this);
    }
    operate(op, b) {
      return /^[&|^-]$/.test(op) ? this.d.py.binary(op, this.set(), new S(this.d.py, this.d.py.iter(b))) : undefined;
    }
  }
  const Bytes = /** @type {any} */ (
    class Bytes {
      constructor(v) {
        this.v = v; // one character for every byte
      }
    }
  );
  const Range = /** @type {any} */ (
    class Range {
      constructor(a, b, step) {
        this.a = a;
        this.b = b;
        this.step = step;
      }
      get length() {
        return Math.max(0, Math.ceil((this.b - this.a) / this.step));
      }
      *[Symbol.iterator]() {
        for (let i = this.a; this.step > 0 ? i < this.b : i > this.b; i += this.step) yield i;
      }
    }
  );
  const Class = /** @type {any} */ (
    class Class {
      constructor(name, bases = [], attrs = {}) {
        this.name = name;
        this.bases = bases;
        this.attrs = Object.assign(Object.create(null), attrs);
      }
      get mro() {
        const out = [this];
        for (const b of this.bases) for (const c of b.mro) if (!out.includes(c)) out.push(c);
        return out;
      }
      find(name) {
        for (const c of this.mro) if (name in c.attrs) return c.attrs[name];
        return undefined;
      }
      is(other) {
        return this.mro.includes(other);
      }
    }
  );
  const Obj = /** @type {any} */ (
    class Obj {
      constructor(cls, attrs = {}) {
        this.cls = cls;
        this.attrs = Object.assign(Object.create(null), attrs);
      }
    }
  );
  const Module = /** @type {any} */ (
    class Module {
      constructor(name, attrs = {}) {
        this.name = name;
        this.attrs = Object.assign(Object.create(null), attrs);
      }
    }
  );
  const Fn = /** @type {any} */ (
    class Fn {
      constructor(o) {
        Object.assign(this, o); // {name, params, body, env, lazy, isMethod kinds}
        this.attrs = Object.create(null);
      }
    }
  );
  class Bound {
    constructor(fn, self) {
      this.fn = fn;
      this.self = self;
    }
  }
  const PyErr = /** @type {any} */ (
    class PyErr extends Error {
      constructor(obj, frames) {
        super(obj.cls.name);
        this.obj = obj;
        this.frames = frames;
      }
    }
  );
  /** The program goes on forever, or waits: whoever runs it decides. {server} or nothing */
  class Endless extends Error {
    constructor(server) {
      super("endless");
      this.server = server || null;
    }
  }

  /** The memory that the program may use is full: the kernel has killed it. */
  class Full extends Error {}

  const isNum = (v) => typeof v === "number" || v instanceof F || typeof v === "boolean" || typeof v === "bigint";
  const nv = (v) => (v instanceof F ? v.v : Number(v));
  const typeName = (v) => {
    if (v === null || v === undefined) return "NoneType";
    if (typeof v === "string") return "str";
    if (typeof v === "boolean") return "bool";
    if (isInt(v)) return "int";
    if (v instanceof F) return "float";
    if (v instanceof T) return v.typeName || "tuple";
    if (Array.isArray(v)) return "list";
    if (v instanceof D) return v.kind || "dict";
    if (v instanceof S) return v.frozen ? "frozenset" : "set";
    if (v instanceof Bytes) return "bytes";
    if (v instanceof Range) return "range";
    if (v instanceof Obj) return v.cls.name;
    if (v instanceof Class) return "type";
    if (v instanceof Module) return "module";
    if (v instanceof Fn) return "function";
    if (v instanceof Bound) return "method";
    if (typeof v === "function") return v.shown ? "type" : "builtin_function_or_method";
    return v.typeName || "object";
  };
  const floatText = (x) => {
    if (Object.is(x, -0)) return "-0.0";
    if (x === Infinity) return "inf";
    if (x === -Infinity) return "-inf";
    if (Number.isNaN(x)) return "nan";
    const a = Math.abs(x);
    if (a !== 0 && (a >= 1e16 || a < 1e-4))
      return x
        .toExponential()
        .replace(/e([+-])(\d)$/, "e$10$2")
        .replace(/^(-?\d)e/, "$1e");
    return Number.isInteger(x) ? x.toFixed(1) : String(x);
  };
  const quote = (s) => {
    const q = s.includes("'") && !s.includes('"') ? '"' : "'";
    return (
      q +
      s
        .replace(/\\/g, "\\\\")
        .replace(/\n/g, "\\n")
        .replace(/\r/g, "\\r")
        .replace(/\t/g, "\\t")
        .replace(/[\u0000-\u001f\u007f-\u00a0\u00ad]/g, (c) => "\\x" + c.charCodeAt(0).toString(16).padStart(2, "0"))
        .replace(
          /[\u200b-\u200f\u2028-\u202e\u2060\ufeff\u3000]/g,
          (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
        )
        .replace(q === "'" ? /'/g : /(?!)/g, "\\'") +
      q
    );
  };

  /* ================================================================ reading a program */
  class SyntaxErr extends Error {
    // a to z: where in the text, for the ^^^ below the line
    constructor(message, line, kind = "SyntaxError", a = -1, z = a + 1) {
      super(message);
      Object.assign(this, { line, kind, a, z });
    }
  }
  const OPS =
    /^(\*\*=|\/\/=|>>=|<<=|\.\.\.|->|:=|\*\*|\/\/|>>|<<|<=|>=|==|!=|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|@=|[-+*/%@&|^~<>()[\]{},:.;=])/;
  function tokens(src) {
    const out = /** @type {any} */ ([]);
    const indents = [0];
    const opened = [];
    let i = 0,
      line = 1,
      depth = 0,
      fresh = true;
    const alts = [0];
    const push = (t, v, more) => out.push(Object.assign({ t, v, line, a: i }, more));
    const text = src.replace(/\r\n?/g, "\n");
    while (i < text.length) {
      if (out.length && out[out.length - 1].z === undefined) out[out.length - 1].z = i;
      if (fresh && !depth) {
        const m = /^[ \t]*/.exec(text.slice(i, i + 200))[0];
        const next = text[i + m.length];
        if (next === "\n" || next === "#" || next === undefined) {
          const end = text.indexOf("\n", i);
          if (end < 0) break;
          i = end + 1;
          line++;
          continue;
        }
        let w = 0;
        for (const c of m) w = c === "\t" ? Math.floor(w / 8) * 8 + 8 : w + 1;
        const mixed = () =>
          new SyntaxErr(
            "inconsistent use of tabs and spaces in indentation",
            line,
            "TabError",
            text.indexOf("\n", i) < 0 ? text.length : text.indexOf("\n", i),
          );
        const alt = m.length;
        i += m.length;
        if (w > indents[indents.length - 1]) {
          if (alt <= alts[alts.length - 1]) throw mixed();
          indents.push(w);
          alts.push(alt);
          push("indent");
        }
        while (w < indents[indents.length - 1]) {
          indents.pop();
          alts.pop();
          push("dedent");
        }
        if (w !== indents[indents.length - 1]) {
          const end = text.indexOf("\n", i);
          throw new SyntaxErr(
            "unindent does not match any outer indentation level",
            line,
            "IndentationError",
            end < 0 ? text.length : end,
          );
        }
        if (alt !== alts[alts.length - 1]) throw mixed();
        fresh = false;
      }
      const c = text[i];
      if (c === "\n") {
        if (!depth && out.length && out[out.length - 1].t !== "nl") push("nl");
        fresh = !depth;
        line++;
        i++;
        continue;
      }
      if (/\s/.test(c)) {
        i++;
        continue;
      }
      if (c === "\\" && text[i + 1] === "\n") {
        i += 2;
        line++;
        continue;
      }
      if (c === "#") {
        while (i < text.length && text[i] !== "\n") i++;
        continue;
      }
      const s = /^([rRbBfFuU]{0,2})("""|'''|"|')/.exec(text.slice(i, i + 5));
      if (s) {
        const pre = s[1].toLowerCase();
        const q = s[2];
        const from = line;
        let j = i + s[0].length;
        let body = "";
        for (;;) {
          if (j >= text.length || (q.length === 1 && text[j] === "\n"))
            throw new SyntaxErr(
              q.length === 1
                ? `unterminated string literal (detected at line ${from})`
                : `unterminated triple-quoted string literal (detected at line ${line})`,
              from,
              "SyntaxError",
              i + s[1].length,
            );
          if (text.startsWith(q, j)) break;
          if (text[j] === "\\") {
            if (text[j + 1] === "\n") line++;
            body += text[j] + (text[j + 1] || "");
            j += 2;
            continue;
          }
          if (text[j] === "\n") line++;
          body += text[j++];
        }
        out.push({
          t: "str",
          v: body,
          line: from,
          raw: pre.includes("r"),
          f: pre.includes("f"),
          b: pre.includes("b"),
          a: i,
          z: j + q.length,
          at: i + s[0].length,
        });
        i = j + q.length;
        continue;
      }
      const n = /^(0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(\d[\d_]*)?\.?\d[\d_]*\.?([eE][+-]?\d+)?)/.exec(
        text.slice(i, i + 60),
      );
      if (n && (/\d/.test(c) || (c === "." && /\d/.test(text[i + 1])))) {
        const raw = n[0].replace(/_/g, "");
        const after = text.slice(i + n[0].length, i + n[0].length + 1);
        if (/^[jJ]$/.test(after))
          throw new SyntaxErr(
            IG.t("このシミュレータの Python は複素数に対応していません"),
            line,
            "SyntaxError",
            i,
            i + n[0].length + 1,
          );
        if (
          /^\d/.test(raw) &&
          /^[a-zA-Z_]$/.test(after) &&
          !/^(and|or|if|else|in|is|for|not)\b/.test(text.slice(i + n[0].length, i + n[0].length + 5))
        )
          throw new SyntaxErr("invalid decimal literal", line, "SyntaxError", i + n[0].length - 1);
        if (/^0\d*[1-9]/.test(raw) && /^\d+$/.test(raw))
          throw new SyntaxErr(
            "leading zeros in decimal integer literals are not permitted; use an 0o prefix for octal integers",
            line,
            "SyntaxError",
            i,
            i + 1,
          );
        push("num", /^0[xXbBoO]/.test(raw) || /^\d+$/.test(raw) ? small(BigInt(raw)) : new F(Number(raw)));
        i += n[0].length;
        continue;
      }
      const id = /^[\p{L}_][\p{L}\p{N}_]*/u.exec(text.slice(i, i + 200));
      if (id) {
        push("name", id[0]);
        i += id[0].length;
        continue;
      }
      const op = OPS.exec(text.slice(i, i + 3));
      if (!op)
        throw new SyntaxErr(
          c.codePointAt(0) < 128
            ? "invalid syntax"
            : `invalid character '${String.fromCodePoint(text.codePointAt(i))}' (U+${text.codePointAt(i).toString(16).toUpperCase().padStart(4, "0")})`,
          line,
          "SyntaxError",
          i,
        );
      if (/^[([{]$/.test(op[0])) {
        depth++;
        opened.push({ v: op[0], line, a: i });
      }
      if (/^[)\]}]$/.test(op[0])) {
        const o = opened.pop();
        if (!o) throw new SyntaxErr(`unmatched '${op[0]}'`, line, "SyntaxError", i);
        if ("([{".indexOf(o.v) !== ")]}".indexOf(op[0]))
          throw new SyntaxErr(
            `closing parenthesis '${op[0]}' does not match opening parenthesis '${o.v}'${o.line === line ? "" : ` on line ${o.line}`}`,
            line,
            "SyntaxError",
            i,
          );
        depth--;
      }
      push("op", op[0]);
      i += op[0].length;
    }
    if (out.length && out[out.length - 1].z === undefined) out[out.length - 1].z = i;
    // a bracket that stays open: what comes before the end may be wrong already
    if (depth) {
      const { v, line: at, a } = opened.pop();
      out.open = new SyntaxErr(`'${v}' was never closed`, at, "SyntaxError", a);
      push("eof");
      return out;
    }
    if (out.length && out[out.length - 1].t !== "nl") push("nl");
    while (indents.length > 1) {
      indents.pop();
      push("dedent");
    }
    push("eof");
    return out;
  }
  const unescape = (s, bytes) =>
    s.replace(/\\(\n|x[\da-fA-F]{2}|u[\da-fA-F]{4}|U[\da-fA-F]{8}|[0-7]{1,3}|[\s\S])/g, (m, e) => {
      if (e === "\n") return "";
      if (/^x../.test(e)) return String.fromCharCode(parseInt(e.slice(1), 16));
      if (/^[uU]/.test(e) && e.length > 1 && !bytes) return String.fromCodePoint(parseInt(e.slice(1), 16));
      if (/^[0-7]/.test(e)) return String.fromCharCode(parseInt(e, 8));
      const one = {
        "n": "\n",
        "t": "\t",
        "r": "\r",
        "\\": "\\",
        "'": "'",
        '"': '"',
        "a": "\x07",
        "b": "\b",
        "f": "\f",
        "v": "\v",
      };
      return e in one ? one[e] : m;
    });

  const KEYWORDS = new Set(
    "False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield".split(
      " ",
    ),
  );
  /** The tree of a program. */
  function parse(src) {
    const toks = tokens(src);
    let p = 0;
    const cur = () => toks[p];
    const is = (v) => cur().v === v && (cur().t === "op" || cur().t === "name");
    const bad = (message, t = cur()) =>
      new SyntaxErr(message || "invalid syntax", t.line, "SyntaxError", t.a, t.t === "nl" ? t.a + 1 : t.z);
    // the place of a node in the text: from the token at `from` to the last one that was read
    const span = (n, from) => Object.assign(n, { p0: from, p1: toks[p - 1].z });
    const take = (v) => (is(v) ? toks[p++] : null);
    const want = (v) => {
      const t = take(v);
      if (!t) throw bad(v === ":" ? "expected ':'" : "invalid syntax");
      return t;
    };
    const ident = () => {
      const t = cur();
      if (t.t !== "name" || KEYWORDS.has(t.v)) throw bad();
      p++;
      return t.v;
    };
    const node = (k, more, line = cur().line) => Object.assign({ k, line }, more);
    // for "invalid syntax. Maybe you meant '==' …"
    let yields = false;

    /* ---------------- expressions */
    function expr() {
      if (is("lambda")) {
        const { line } = toks[p++];
        const params = parameters(":");
        want(":");
        return node("lambda", { params, body: expr() }, line);
      }
      if (is("yield")) {
        const { line } = toks[p++];
        yields = true;
        const from = !!take("from");
        const e = cur().t === "nl" || is(")") ? node("const", { v: null }) : list();
        return node("yield", { e, from }, line);
      }
      const from = cur().a;
      const a = or();
      if (is("if")) {
        p++;
        const test = or();
        if (!is("else"))
          throw new SyntaxErr("expected 'else' after 'if' expression", a.line, "SyntaxError", from, toks[p - 1].z);
        p++;
        return span(node("if", { test, yes: a, no: expr() }, a.line), from);
      }
      if (is(":=") && a.k === "name") {
        p++;
        return span(node("walrus", { id: a.id, e: expr() }, a.line), from);
      }
      return a;
    }
    function or() {
      let l = and();
      while (take("or")) l = node("or", { l, r: and() }, l.line);
      return l;
    }
    function and() {
      let l = not();
      while (take("and")) l = node("and", { l, r: not() }, l.line);
      return l;
    }
    function not() {
      if (is("not")) {
        const { line } = toks[p++];
        return node("not", { e: not() }, line);
      }
      const from = cur().a;
      const l = binary(0);
      const ops = [];
      for (;;) {
        let op;
        if (cur().t === "op" && /^(<|>|<=|>=|==|!=)$/.test(cur().v)) op = toks[p++].v;
        else if (is("in")) op = toks[p++].v;
        else if (is("not") && toks[p + 1].v === "in") {
          p += 2;
          op = "not in";
        } else if (is("is")) {
          p++;
          op = take("not") ? "is not" : "is";
        } else break;
        ops.push([op, binary(0)]);
      }
      return ops.length ? span(node("cmp", { l, ops }, l.line), from) : l;
    }
    const LEVELS = [["|"], ["^"], ["&"], ["<<", ">>"], ["+", "-"], ["*", "/", "//", "%", "@"]];
    function binary(n) {
      if (n === LEVELS.length) return unary();
      const from = cur().a;
      let l = binary(n + 1);
      while (cur().t === "op" && LEVELS[n].includes(cur().v)) {
        const { v: op, a: at } = toks[p++];
        l = span(node("bin", { op, l, r: binary(n + 1), at, end: at + op.length }, l.line), from);
      }
      return l;
    }
    function unary() {
      if (cur().t === "op" && /^[-+~]$/.test(cur().v)) {
        const { v, line, a: at } = toks[p++];
        return span(node("un", { op: v, e: unary() }, line), at);
      }
      if (is("await")) p++;
      const from = cur().a;
      const l = primary();
      const at = cur().a;
      if (take("**")) return span(node("bin", { op: "**", l, r: unary(), at, end: at + 2 }, l.line), from);
      return l;
    }
    function primary() {
      const from = cur().a;
      let e = atom();
      for (;;) {
        const { line, a: at } = cur();
        if (take(".")) e = span(node("attr", { e, name: ident() }, line), from);
        else if (take("("))
          e = span(node("call", { fn: e, args: args(at), open: at }, e.k === "attr" ? e.line : e.line || line), from);
        else if (take("[")) {
          const items = [];
          let comma = false;
          while (!is("]")) {
            items.push(slice());
            if (take(",")) comma = true;
            else break;
          }
          if (!items.length) throw bad();
          want("]");
          e = span(
            node("index", { e, i: comma ? node("tuple", { items }) : items[0], at, end: toks[p - 1].z }, line),
            from,
          );
        } else return e;
      }
    }
    function slice() {
      const { line } = cur();
      const part = () => (is(":") || is("]") || is(",") ? null : expr());
      const a = part();
      if (!is(":")) return a;
      p++;
      const b = part();
      const c = take(":") ? part() : null;
      return node("slice", { a, b, c }, line);
    }
    function args(open) {
      const out = [];
      while (!is(")")) {
        const { a: at, line } = cur();
        if (take("*")) out.push({ star: 1, e: expr() });
        else if (take("**")) out.push({ star: 2, e: expr() });
        else if (cur().t === "name" && toks[p + 1].v === "=" && toks[p + 1].t === "op") {
          const name = ident();
          p++;
          out.push({ name, e: expr() });
        } else {
          let e = expr();
          if (is("for") || is("async")) e = span(comprehension("gen", e), at);
          else if (is("="))
            throw new SyntaxErr(
              'expression cannot contain assignment, perhaps you meant "=="?',
              line,
              "SyntaxError",
              at,
              cur().z,
            );
          else if (out.some((x) => x.name))
            throw new SyntaxErr("positional argument follows keyword argument", line, "SyntaxError", toks[p].a);
          out.push({ e });
        }
        if (!take(",")) {
          if (!is(")") && /^(name|num|str)$/.test(cur().t) && !KEYWORDS.has(cur().v)) {
            const more = expr();
            throw new SyntaxErr(
              "invalid syntax. Perhaps you forgot a comma?",
              line,
              "SyntaxError",
              at,
              more.p1 || toks[p - 1].z,
            );
          }
          break;
        }
      }
      if (!is(")")) throw bad();
      p++;
      return out;
    }
    function comprehension(type, elt, value) {
      const gens = [];
      while (is("for") || is("async")) {
        take("async");
        want("for");
        const target = targets();
        want("in");
        const iter = or();
        const ifs = [];
        while (take("if")) ifs.push(expr1());
        gens.push({ target, iter, ifs });
      }
      return node("comp", { type, elt, value, gens }, elt.line);
    }
    // a condition without "x if y else z"
    const expr1 = () => (is("lambda") ? expr() : or());
    function atom() {
      const { a: at } = cur();
      return span(atom1(), at);
    }
    function atom1() {
      const t = cur();
      if (t.t === "num") {
        p++;
        return node("const", { v: t.v }, t.line);
      }
      if (t.t === "str") return string();
      if (t.t === "name") {
        if (t.v === "None" || t.v === "True" || t.v === "False") {
          p++;
          return node("const", { v: { None: null, True: true, False: false }[t.v] }, t.line);
        }
        if (KEYWORDS.has(t.v)) throw bad();
        p++;
        return node("name", { id: t.v }, t.line);
      }
      if (take("...")) return node("const", { v: ELLIPSIS }, t.line);
      if (take("(")) {
        if (take(")")) return node("tuple", { items: [] }, t.line);
        const e = is("yield") ? expr() : star();
        if (is("for") || is("async")) {
          const c = comprehension("gen", e);
          want(")");
          return c;
        }
        if (!is(",")) {
          want(")");
          return e.k === "star" ? node("tuple", { items: [e] }, t.line) : e;
        }
        const items = [e];
        while (take(",") && !is(")")) items.push(star());
        want(")");
        return node("tuple", { items }, t.line);
      }
      if (take("[")) {
        const items = [];
        while (!is("]")) {
          const e = star();
          if (is("for") || is("async")) {
            const c = comprehension("list", e);
            want("]");
            return c;
          }
          items.push(e);
          if (!take(",")) break;
        }
        comma("]", items);
        return node("list", { items }, t.line);
      }
      if (take("{")) {
        const items = [];
        let kind = "dict";
        while (!is("}")) {
          if (take("**")) items.push([null, or()]);
          else {
            const k = star();
            if (take(":")) {
              const v = expr();
              if (is("for") || is("async")) {
                const c = comprehension("dict", k, v);
                want("}");
                return c;
              }
              items.push([k, v]);
            } else {
              kind = "set";
              if (is("for") || is("async")) {
                const c = comprehension("set", k);
                want("}");
                return c;
              }
              items.push(k);
            }
          }
          if (!take(",")) break;
        }
        comma("}", items);
        return node(kind, { items }, t.line);
      }
      if (t.t === "indent") throw new SyntaxErr("unexpected indent", t.line, "IndentationError", t.a);
      throw bad();
    }
    // the end of a list: a value that follows another one has lost its comma
    function comma(end, items) {
      if (take(end)) return;
      const last = items[items.length - 1];
      const one = Array.isArray(last) ? last[1] : last;
      if (one && one.p0 !== undefined && /^(name|num|str)$/.test(cur().t) && !KEYWORDS.has(cur().v)) {
        const from = one.p0;
        const { line } = one;
        const more = expr();
        throw new SyntaxErr("invalid syntax. Perhaps you forgot a comma?", line, "SyntaxError", from, more.p1);
      }
      throw bad();
    }
    function star() {
      const { line } = cur();
      return take("*") ? node("star", { e: or() }, line) : expr();
    }
    function string() {
      const { line, b } = cur();
      const parts = [];
      while (cur().t === "str") {
        const t = toks[p++];
        if (t.f) parts.push(...fstring(t.raw ? t.v : t.v, t.raw, t.line));
        else parts.push(t.raw ? t.v : unescape(t.v, t.b));
      }
      if (b) return node("const", { v: new Bytes(parts.join("")) }, line);
      return parts.every((x) => typeof x === "string")
        ? node("const", { v: parts.join("") }, line)
        : node("fstr", { parts }, line);
    }
    // the parts of f"…{expr!r:spec}…": strings and {e, conv, spec}
    function fstring(s, raw, line) {
      const out = [];
      let lit = "";
      const flush = () => {
        if (lit) out.push(raw ? lit : unescape(lit));
        lit = "";
      };
      for (let i = 0; i < s.length; i++) {
        if ((s[i] === "{" || s[i] === "}") && s[i + 1] === s[i]) {
          lit += s[i++];
          continue;
        }
        if (s[i] === "}") throw new SyntaxErr("f-string: single '}' is not allowed", line);
        if (s[i] !== "{") {
          lit += s[i];
          continue;
        }
        flush();
        let depth = 0,
          j = i + 1,
          q = null;
        for (; j < s.length; j++) {
          if (q) {
            if (s[j] === q) q = null;
          } else if (s[j] === "'" || s[j] === '"') q = s[j];
          else if (/[([{]/.test(s[j])) depth++;
          else if (depth && /[)\]}]/.test(s[j])) depth--;
          else if (!depth && (s[j] === "}" || (s[j] === ":" && s[j + 1] !== "=") || (s[j] === "!" && s[j + 1] !== "=")))
            break;
        }
        if (j >= s.length) throw new SyntaxErr("f-string: expecting '}'", line);
        let code = s.slice(i + 1, j);
        let shown = "";
        if (/[^=!<>]=\s*$/.test(code)) {
          shown = code;
          code = code.replace(/=\s*$/, "");
        }
        if (!code.trim()) throw new SyntaxErr("f-string: valid expression required before '}'", line);
        let conv = null;
        if (s[j] === "!") {
          conv = s[j + 1];
          j += 2;
        }
        let spec = null;
        if (s[j] === ":") {
          let d = 0;
          const from = ++j;
          for (; j < s.length && (d || s[j] !== "}"); j++) d += s[j] === "{" ? 1 : s[j] === "}" ? -1 : 0;
          spec = fstring(s.slice(from, j), raw, line);
        }
        if (shown) out.push(shown);
        let e;
        try {
          e = parse(`(${code})`)[0].e;
        } catch (x) {
          if (!(x instanceof SyntaxErr)) throw x;
          throw new SyntaxErr(`f-string: ${x.message}`, line);
        }
        relocate(e, line);
        out.push({ e, conv: conv || (shown && !spec ? "r" : null), spec });
        i = j;
      }
      flush();
      return out;
    }
    function relocate(n, line) {
      if (!n || typeof n !== "object") return;
      if (n.line) n.line = line;
      if (n.p0 !== undefined) n.p0 = n.p1 = undefined;
      for (const v of Object.values(n)) if (v && typeof v === "object" && !(v instanceof F)) relocate(v, line);
    }
    // a, b = …   for a, b in …
    function list() {
      const from = cur().a;
      const e = is("yield") ? expr() : star();
      if (!is(",")) return e;
      const items = [e];
      while (take(",")) {
        if (cur().t === "nl" || (cur().t === "op" && /^[=)\]};:]$/.test(cur().v)) || is("in")) break;
        items.push(star());
      }
      return span(node("tuple", { items }, e.line), from);
    }
    function targets() {
      const from = cur().a;
      const one = () => {
        const { line } = cur();
        if (take("*")) return node("star", { e: primary() }, line);
        return primary();
      };
      const e = one();
      if (!is(",")) return e;
      const items = [e];
      while (take(",")) {
        if (is("in") || is("=")) break;
        items.push(one());
      }
      return span(node("tuple", { items }, e.line), from);
    }
    function parameters(end) {
      const out = [];
      let only = false;
      while (!is(end)) {
        if (take("/")) for (const q of out) q.place = true;
        else if (take("**")) out.push({ name: ident(), star: 2 });
        else if (take("*")) {
          only = true;
          if (cur().t === "name") out.push({ name: ident(), star: 1 });
        } else {
          const { a: at, z: to, line } = cur();
          const q = { name: ident(), only };
          if (end === ")" && take(":")) q.type = expr();
          if (take("=")) q.def = expr();
          else if (!only && out.some((x) => x.def))
            throw new SyntaxErr("non-default argument follows default argument", line, "SyntaxError", at, to);
          out.push(q);
        }
        if (end === ")" && out.length && out[out.length - 1].star && take(":")) expr();
        if (!take(",")) break;
      }
      return out;
    }

    /* ---------------- statements */
    function block(what) {
      if (is("="))
        throw new SyntaxErr(
          "invalid syntax. Maybe you meant '==' or ':=' instead of '='?",
          cur().line,
          "SyntaxError",
          what.a,
          sameLine(what.a),
        );
      if (!is(":") && cur().t !== "nl") throw bad();
      want(":");
      if (cur().t !== "nl") return simple();
      p++;
      if (cur().t !== "indent")
        throw new SyntaxErr(
          `expected an indented block after ${what.text} on line ${what.line}`,
          cur().line,
          "IndentationError",
          cur().a,
          cur().z,
        );
      p++;
      const out = [];
      while (cur().t !== "dedent" && cur().t !== "eof") out.push(...statement());
      if (cur().t === "dedent") p++;
      return out;
    }
    // the end of the expression that begins at `from`, after a "=" where a condition should be
    const sameLine = (from) => {
      let to = p + 1;
      while (toks[to].t !== "nl" && toks[to].t !== "eof" && toks[to].v !== ":") to++;
      return from === undefined ? from : toks[to - 1].z;
    };
    function simple() {
      const out = [];
      do {
        if (cur().t === "nl") break;
        const outer = yields;
        yields = false;
        const s = small();
        if (yields) s.y = true;
        out.push(s);
        yields = yields || outer;
      } while (take(";"));
      if (cur().t !== "nl" && cur().t !== "eof") {
        const prev = toks[p - 1];
        if (/^(str|name|num)$/.test(cur().t) && prev && /^(print|exec)$/.test(prev.v)) {
          const { line } = prev;
          let to = p;
          while (toks[to].t !== "nl" && toks[to].t !== "eof") to++;
          throw new SyntaxErr(
            `Missing parentheses in call to '${prev.v}'. Did you mean ${prev.v}(...)?`,
            line,
            "SyntaxError",
            prev.a,
            toks[to - 1].z,
          );
        }
        throw bad();
      }
      if (cur().t === "nl") p++;
      return out;
    }
    const st = (s, more, line) => Object.assign({ s, line }, more);
    function small() {
      const { line, a: at } = cur();
      if (take("pass")) return st("pass", {}, line);
      if (take("break")) return st("break", {}, line);
      if (take("continue")) return st("continue", {}, line);
      if (take("return")) return st("return", { e: cur().t === "nl" || is(";") ? null : list() }, line);
      if (take("raise")) {
        const e = cur().t === "nl" || is(";") ? null : expr();
        return span(st("raise", { e, from: take("from") ? expr() : null }, line), at);
      }
      if (is("global") || is("nonlocal")) {
        const s = toks[p++].v;
        const names = [ident()];
        while (take(",")) names.push(ident());
        return st(s, { names }, line);
      }
      if (take("del")) return st("del", { t: targets() }, line);
      if (take("assert")) {
        const test = expr();
        return st("assert", { test, msg: take(",") ? expr() : null }, line);
      }
      const dotted = () => {
        let n = ident();
        while (take(".")) n += "." + ident();
        return n;
      };
      if (take("import")) {
        const names = [];
        do {
          const m = dotted();
          names.push([m, take("as") ? ident() : null]);
        } while (take(","));
        return st("import", { names }, line);
      }
      if (take("from")) {
        let level = 0;
        while (is(".") || is("...")) level += toks[p++].v.length;
        const mod = is("import") ? "" : dotted();
        want("import");
        if (take("*")) return st("from", { mod, level, names: "*" }, line);
        const paren = !!take("(");
        const names = [];
        do {
          if (paren && is(")")) break;
          const n = ident();
          names.push([n, take("as") ? ident() : n]);
        } while (take(","));
        if (paren) want(")");
        return st("from", { mod, level, names }, line);
      }
      const e = list();
      if (take(":")) {
        const type = expr();
        const value = take("=") ? list() : null;
        // name: type — a class keeps the types of its fields
        return st("typed", { t: e, type, e: value }, line);
      }
      if (cur().t === "op" && /^(\+|-|\*|\/|\/\/|%|\*\*|&|\||\^|<<|>>)=$/.test(cur().v)) {
        const op = toks[p++].v.slice(0, -1);
        return st("aug", { op, t: e, e: list() }, line);
      }
      if (!is("=")) return st("expr", { e }, line);
      const left = [e];
      let value = null;
      while (take("=")) {
        value = list();
        left.push(value);
      }
      left.pop();
      for (const t of left)
        if (!/^(name|attr|index|tuple|list|star)$/.test(t.k)) {
          const what =
            t.k === "const"
              ? t.v === null
                ? "None"
                : typeof t.v === "boolean"
                  ? t.v
                    ? "True"
                    : "False"
                  : "literal"
              : { call: "function call", cmp: "comparison", bin: "expression", fstr: "f-string expression" }[t.k] ||
                "expression";
          throw new SyntaxErr(
            /^(None|True|False|comparison)$/.test(what)
              ? `cannot assign to ${what}`
              : `cannot assign to ${what} here. Maybe you meant '==' instead of '='?`,
            t.line,
            "SyntaxError",
            t.p0,
            t.p1,
          );
        }
      return st("assign", { targets: left, e: value, at }, line);
    }
    // a statement; with a yield somewhere in it (not in a function of its own) it is marked
    function statement() {
      const outer = yields;
      yields = false;
      const list = statement1();
      if (yields) for (const s of list) s.y = true;
      yields = yields || outer;
      return list;
    }
    function statement1() {
      const t = cur();
      const { line } = t;
      if (t.t === "indent") throw new SyntaxErr("unexpected indent", line, "IndentationError", t.a, t.a + 1);
      if (t.t === "name" && t.v === "match") {
        const m = matching(line);
        if (m) return [m];
      }
      if (t.t === "nl") {
        p++;
        return [];
      }
      const decos = [];
      while (take("@")) {
        decos.push(expr());
        if (cur().t === "nl") p++;
      }
      const coro = !!take("async");
      if (take("if")) return [conditional(line)];
      if (take("elif") || take("else")) {
        p--;
        throw bad();
      }
      if (take("while")) {
        const { a } = cur();
        const test = expr();
        const body = block({ text: "'while' statement", line, a });
        return [
          st("while", { test, body, orelse: take("else") ? block({ text: "'else' statement", line }) : null }, line),
        ];
      }
      if (take("for")) {
        const target = targets();
        want("in");
        const iter = list();
        const body = block({ text: "'for' statement", line });
        return [
          st(
            "for",
            { target, iter, body, orelse: take("else") ? block({ text: "'else' statement", line }) : null },
            line,
          ),
        ];
      }
      if (take("def")) {
        const name = ident();
        if (!is("(")) throw bad("expected '('");
        p++;
        const params = parameters(")");
        want(")");
        const back = take("->") ? expr() : null;
        const outer = yields;
        yields = false;
        const body = block({ text: "function definition", line });
        const lazy = yields;
        yields = outer;
        return [st("def", { name, params, body, decos, lazy, back, coro }, line)];
      }
      if (take("class")) {
        const name = ident();
        const bases = take("(") ? args() : [];
        return [st("class", { name, bases, body: block({ text: "class definition", line }), decos }, line)];
      }
      if (take("try")) {
        const body = block({ text: "'try' statement", line });
        const handlers = [];
        while (is("except")) {
          const from = toks[p++].line;
          const type = is(":") ? null : list();
          const as = take("as") ? ident() : null;
          handlers.push({ type, as, body: block({ text: "'except' statement", line: from }) });
        }
        const orelse = take("else") ? block({ text: "'else' statement", line }) : null;
        const final = take("finally") ? block({ text: "'finally' statement", line }) : null;
        if (!handlers.length && !final) throw bad("expected 'except' or 'finally' block");
        return [st("try", { body, handlers, orelse, final }, line)];
      }
      if (take("with")) {
        const items = [];
        const paren =
          is("(") &&
          /^with\s*\([\s\S]*?\)\s*:/.test(src.slice(toks[p - 1].a)) &&
          / as /.test(src.slice(cur().a, src.indexOf("):", cur().a))) &&
          !!take("(");
        do {
          if (paren && is(")")) break;
          const e = expr();
          items.push({ e, as: take("as") ? primary() : null });
        } while (take(","));
        if (paren) want(")");
        return [st("with", { items, body: block({ text: "'with' statement", line }) }, line)];
      }
      return simple();
    }
    /* match value: case [x, *rest] if x: … ("match" may also be an ordinary name) */
    function matching(line) {
      const from = p++;
      let e = null;
      try {
        if (!(cur().t === "op" && /^[=.,:)\]]$/.test(cur().v)) && cur().t !== "nl") e = list();
      } catch (x) {
        if (!(x instanceof SyntaxErr)) throw x;
      }
      if (!e || !is(":") || toks[p + 1].t !== "nl" || toks[p + 2].t !== "indent" || toks[p + 3].v !== "case") {
        p = from;
        return null;
      }
      p += 3;
      const cases = [];
      while (is("case")) {
        const { line: at } = toks[p++];
        const first = pattern();
        let pat = first;
        if (is(",")) {
          const items = [first];
          while (take(",")) if (!is(":") && !is("if")) items.push(pattern());
          pat = { m: "seq", items };
        }
        const guard = take("if") ? expr() : null;
        cases.push({ pat, guard, body: block({ text: "'case' statement", line: at }) });
      }
      if (cur().t === "dedent") p++;
      return st("match", { e, cases }, line);
    }
    function pattern() {
      const all = [pattern1()];
      while (take("|")) all.push(pattern1());
      const pat = all.length > 1 ? { m: "or", items: all } : all[0];
      return take("as") ? { m: "as", pat, name: ident() } : pat;
    }
    function pattern1() {
      const t = cur();
      if (take("*")) return { m: "star", name: ident() };
      if (is("[") || is("(")) {
        const end = t.v === "[" ? "]" : ")";
        p++;
        const items = [];
        let comma1 = false;
        while (!is(end)) {
          items.push(pattern());
          if (!take(",")) break;
          comma1 = true;
        }
        want(end);
        return end === ")" && items.length === 1 && !comma1 ? items[0] : { m: "seq", items };
      }
      if (take("{")) {
        const items = [];
        let rest = null;
        while (!is("}")) {
          if (take("**")) rest = ident();
          else {
            const k = primary();
            want(":");
            items.push([k, pattern()]);
          }
          if (!take(",")) break;
        }
        want("}");
        return { m: "map", items, rest };
      }
      if (t.t === "name" && !KEYWORDS.has(t.v) && !(toks[p + 1].t === "op" && /^[.(]$/.test(toks[p + 1].v))) {
        p++;
        return t.v === "_" ? { m: "any" } : { m: "name", name: t.v };
      }
      if (t.t === "name" && !KEYWORDS.has(t.v)) {
        let e = node("name", { id: ident() }, t.line);
        while (take(".")) e = node("attr", { e, name: ident() }, t.line);
        if (!take("(")) return { m: "value", e };
        const items = [];
        const kw = [];
        while (!is(")")) {
          if (cur().t === "name" && toks[p + 1].v === "=") {
            const name = ident();
            p++;
            kw.push([name, pattern()]);
          } else items.push(pattern());
          if (!take(",")) break;
        }
        want(")");
        return { m: "class", e, items, kw };
      }
      return { m: "value", e: unary() };
    }
    function conditional(line) {
      const { a } = cur();
      const test = expr();
      const body = block({ text: "'if' statement", line, a });
      let orelse = null;
      if (is("elif")) {
        const { line: at } = toks[p++];
        orelse = [conditional(at)];
      } else if (take("else")) orelse = block({ text: "'else' statement", line });
      return st("if", { test, body, orelse }, line);
    }
    const out = [];
    try {
      while (cur().t !== "eof") out.push(...statement());
    } catch (e) {
      // a bracket that is still open explains an error in a later line
      if (e instanceof SyntaxErr && toks.open && (cur().t === "eof" || cur().line > toks.open.line)) throw toks.open;
      throw e;
    }
    if (toks.open) throw toks.open;
    return out;
  }
  const ELLIPSIS = { typeName: "ellipsis", repr: () => "Ellipsis" };

  /* ================================================================ running a program */
  // the names that a function gives a value itself: they are its own, also before that line
  function ownNames(body) {
    if (body.own) return body.own;
    const own = new Set();
    const not = new Set();
    const target = (t) => {
      if (t.k === "name") own.add(t.id);
      else if (t.k === "star") target(t.e);
      else if (t.k === "tuple" || t.k === "list") t.items.forEach(target);
    };
    const pattern = (m) => {
      if (m.name) own.add(m.name);
      if (m.rest) own.add(m.rest);
      if (m.pat) pattern(m.pat);
      for (const x of m.items || []) pattern(Array.isArray(x) ? x[1] : x);
      for (const x of m.kw || []) pattern(x[1]);
    };
    const walk = (list) => {
      for (const s of list || []) {
        if (s.s === "assign") s.targets.forEach(target);
        else if (s.s === "aug" || (s.s === "typed" && s.e)) target(s.t);
        else if (s.s === "for") target(s.target);
        else if (s.s === "def" || s.s === "class") own.add(s.name);
        else if (s.s === "import") for (const [n, as] of s.names) own.add(as || n.split(".")[0]);
        else if (s.s === "from" && s.names !== "*") for (const [, as] of s.names) own.add(as);
        else if (s.s === "global" || s.s === "nonlocal") s.names.forEach((n) => not.add(n));
        else if (s.s === "with") for (const i of s.items) if (i.as) target(i.as);
        if (s.s === "try") for (const h of s.handlers) (h.as && own.add(h.as), walk(h.body));
        if (s.s === "match") for (const c of s.cases) (pattern(c.pat), walk(c.body));
        if (s.s !== "def" && s.s !== "class") for (const b of [s.body, s.orelse, s.final]) walk(b);
      }
    };
    walk(body);
    for (const n of not) own.delete(n);
    Object.defineProperty(body, "own", { value: own });
    return own;
  }
  // the yields in an expression or a simple statement, the inner ones first
  function yieldsIn(n) {
    if (n.ys) return n.ys;
    const out = [];
    const walk = (x) => {
      if (!x || typeof x !== "object" || x instanceof F || x.k === "lambda") return;
      if (Array.isArray(x)) return x.forEach(walk);
      for (const [key, v] of Object.entries(x)) if (key !== "ys") walk(v);
      if (x.k === "yield") out.push(x);
    };
    walk(n);
    Object.defineProperty(n, "ys", { value: out });
    return out;
  }
  const Env = /** @type {any} */ (
    class Env {
      constructor(parent, kind) {
        this.v = new Map();
        this.parent = parent;
        this.kind = kind; // module, function, class, comp
        this.top = parent ? parent.top : this;
        this.elsewhere = null; // names after global and nonlocal
      }
      home(name) {
        if (this.elsewhere && this.elsewhere.has(name)) return this.elsewhere.get(name);
        return this.kind === "comp" && this.parent && !this.v.has(name) ? this : this;
      }
      set(name, v) {
        const e = this.home(name);
        if (e === this) this.v.set(name, v);
        else e.v.set(name, v);
      }
      lookup(name) {
        for (let e = this.home(name); e; e = e.parent) {
          if (e.v.has(name) && (e === this || e.kind !== "class")) return e.v.get(name);
          if (e.own && e.own.has(name) && !(e.elsewhere && e.elsewhere.has(name)))
            return new Unbound(e === this || this.kind === "comp");
        }
        return undefined;
      }
    }
  );
  const NAMES = {
    "+": "add",
    "-": "sub",
    "*": "mul",
    "/": "truediv",
    "//": "floordiv",
    "%": "mod",
    "**": "pow",
    "&": "and",
    "|": "or",
    "^": "xor",
    "<<": "lshift",
    ">>": "rshift",
    "@": "matmul",
  };
  const COMPARE = { "<": "__lt__", ">": "__gt__", "<=": "__le__", ">=": "__ge__", "==": "__eq__", "!=": "__ne__" };
  const NOTHING = { typeName: "NotImplementedType", repr: () => "NotImplemented" };
  // the text that a function or a class begins with
  const docOf = (body) => {
    const s = body[0];
    if (!s || s.s !== "expr" || s.e.k !== "const" || typeof s.e.v !== "string") return null;
    const lines = s.e.v.split("\n");
    const least = Math.min(
      ...lines
        .slice(1)
        .filter((l) => l.trim())
        .map((l) => /^ */.exec(l)[0].length),
    );
    return Number.isFinite(least) ? [lines[0]].concat(lines.slice(1).map((l) => l.slice(least))).join("\n") : s.e.v;
  };
  const abstract = (v) => {
    const f = v && (v.property || v.staticFn || v.classFn || v);
    return !!(f && f.isAbstract);
  };
  // the methods of a value: which list of METHODS
  const kindOf = (o) => {
    const n =
      o instanceof T
        ? "tuple"
        : Array.isArray(o)
          ? "list"
          : o instanceof D
            ? "dict"
            : o instanceof S
              ? "set"
              : o instanceof Gen
                ? "generator"
                : typeName(o);
    return n === "bool" ? "int" : n;
  };
  /* The name that is meant: the costs of CPython's suggestions (a letter more, less or other: 2, another case: 1). */
  function nearest(name, among) {
    if (name.length > 40) return null;
    let best = null;
    let least = Infinity;
    const lower = (c) => c.toLowerCase();
    for (const w of [...new Set(among)].sort()) {
      if (w === name || (w.startsWith("_") && !name.startsWith("_"))) continue;
      const most = Math.floor(((name.length + w.length + 3) * 2) / 6);
      let row = Array.from({ length: w.length + 1 }, (x, i) => i * 2);
      for (let i = 1; i <= name.length; i++) {
        const next = [i * 2];
        for (let j = 1; j <= w.length; j++) {
          const [a, b] = [name[i - 1], w[j - 1]];
          next[j] = Math.min(row[j] + 2, next[j - 1] + 2, row[j - 1] + (a === b ? 0 : lower(a) === lower(b) ? 1 : 2));
        }
        row = next;
      }
      const d = row[w.length];
      if (d <= most && d < least) [best, least] = [w, d];
    }
    return best;
  }

  const Unbound = /** @type {any} */ (
    class Unbound {
      constructor(own) {
        this.own = own;
      }
    }
  );
  const ERRORS = {};
  const error = (name, base, more) => (ERRORS[name] = new Class(name, base ? [ERRORS[base]] : [], more));
  error("BaseException");
  error("Exception", "BaseException");
  for (const [base, names] of [
    ["BaseException", "SystemExit KeyboardInterrupt GeneratorExit"],
    [
      "Exception",
      "ArithmeticError LookupError ValueError TypeError NameError AttributeError ImportError OSError RuntimeError StopIteration AssertionError EOFError MemoryError SyntaxError Warning",
    ],
    ["ArithmeticError", "ZeroDivisionError OverflowError"],
    ["LookupError", "KeyError IndexError"],
    ["ValueError", "UnicodeError"],
    ["NameError", "UnboundLocalError"],
    ["ImportError", "ModuleNotFoundError"],
    [
      "OSError",
      "FileNotFoundError PermissionError ConnectionError TimeoutError FileExistsError IsADirectoryError NotADirectoryError ProcessLookupError",
    ],
    ["ConnectionError", "ConnectionRefusedError ConnectionResetError BrokenPipeError"],
    ["RuntimeError", "RecursionError NotImplementedError"],
    ["SyntaxError", "IndentationError"],
    ["UnicodeError", "UnicodeDecodeError UnicodeEncodeError"],
    ["Warning", "DeprecationWarning UserWarning"],
  ])
    for (const n of names.split(" ")) error(n, base);
  ERRORS.IOError = ERRORS.EnvironmentError = ERRORS.OSError;

  const LIMIT = 400000; // steps of a program at a stretch

  const Py = /** @type {any} */ (
    class Py {
      /* o: {file (as tracebacks name it), argv, version, out(text), err(text), stdin, env, sleep(ms), rounds, library(py)
       * → {name: () => Module}, find(name) → {file, code} or null (a module of the user)} */
      constructor(o) {
        this.o = Object.assign(
          { file: "<stdin>", argv: [""], version: "3.12.7", out: () => {}, err: () => {}, rounds: 10 },
          o,
        );
        this.frames = [];
        this.steps = 0;
        this.loaded = {};
        this.sources = {};
        this.exits = []; // atexit
        this.signals = {}; // signal.signal: {number: its handler}
        this.slept = 0; // how often the program has waited
        this.loose = false; // a template: a name that does not exist is empty
        this.statics = null; // str.upper, dict.fromkeys …
        this.builtins = builtins(this);
        this.library = this.o.library ? this.o.library(this) : {};
      }
      err(name, text, more) {
        const cls = name instanceof Class ? name : ERRORS[name];
        return new PyErr(
          new Obj(cls, Object.assign({ args: tuple(text === undefined ? [] : [text]) }, more)),
          this.frames.map((f) => Object.assign({}, f)),
        );
      }
      /** Memory for n bytes at once, when that is a lot. More than the program may use and the kernel kills it; more
       * than the simulator can hold is a MemoryError. */
      take(n) {
        if (n < 65536) return;
        this.big = n;
        // 9 MB: Python itself
        if (9e6 + (this.held || 0) + n > (this.o.room || Infinity)) throw new Full();
        if (n > 2e8) throw this.err("MemoryError");
      }
      /** What was made last stays in a list or a dict. */
      hold() {
        if (!this.big) return;
        this.held = (this.held || 0) + this.big;
        this.big = 0;
      }
      step(line, node) {
        if (++this.steps > LIMIT) throw new Endless();
        const f = this.frames[this.frames.length - 1];
        if (!f) return;
        if (line) f.line = line;
        f.at = node || null;
      }
      /** Marks the expression that is worked out now, for the ^^^ of a traceback. */
      at(n) {
        const f = this.frames[this.frames.length - 1];
        if (!f) return;
        if (n.line) f.line = n.line;
        f.at = n;
      }
      /** Runs a source; returns the exit code. A server or an endless loop comes out as Endless. */
      main(src) {
        const env = new Env(null, "module");
        env.v.set("__name__", "__main__");
        env.v.set("__file__", this.o.file);
        this.text = src.split("\n");
        this.sources[this.o.file] = this.o.file.startsWith("<") ? [] : this.text;
        this.frames = [{ file: this.o.file, name: "<module>", line: 1 }];
        this.globals = env;
        let code = 0;
        try {
          this.body(parse(src), env);
        } catch (e) {
          code = this.report(e);
        }
        for (const f of this.exits.splice(0).reverse()) this.call(f, []);
        return code;
      }
      /** The clock of the program. */
      now() {
        return this.o.now ? this.o.now() : Date.now();
      }
      /** Something that a command does with the program's modules (flask run, uvicorn main:app): the exit code. */
      within(fn) {
        this.text = [];
        this.frames = [];
        this.globals = new Env(null, "module");
        try {
          return fn();
        } catch (e) {
          return this.report(e);
        }
      }
      /** One entry at the >>> prompt: "more" when it goes on in the next line, else the exit code or null. */
      entry(src) {
        this.o.echo = true;
        if (!this.globals) {
          this.globals = new Env(null, "module");
          this.globals.v.set("__name__", "__main__");
        }
        this.sources[this.o.file] = [];
        this.frames = [{ file: this.o.file, name: "<module>", line: 1 }];
        this.steps = 0;
        const lines = src.replace(/\n+$/, "").split("\n");
        const open = /:\s*(#.*)?$/.test(lines[0]) || /^\s*@/.test(lines[0]);
        let tree;
        try {
          tree = parse(src + "\n");
        } catch (e) {
          if (!(e instanceof SyntaxErr)) throw e;
          const going =
            /was never closed|expected an indented block|unterminated triple/.test(e.message) || /\\$/.test(src);
          if (going && !(open && /\n\s*$/.test(src))) return "more";
          this.o.err(this.syntax(e, src));
          return null;
        }
        if (open && !/\n\s*$/.test(src)) return "more"; // a block ends with an empty line
        try {
          this.body(tree, this.globals);
        } catch (e) {
          if (e instanceof PyErr && e.obj.cls.is(ERRORS.SystemExit)) return this.report(e);
          this.report(e);
        }
        return null;
      }
      /** What an exception that nobody has caught prints; the exit code. */
      report(e) {
        if (e instanceof SyntaxErr) {
          this.o.err(this.syntax(e, this.text.join("\n")));
          return 1;
        }
        if (e instanceof RangeError) e = this.err("RecursionError", "maximum recursion depth exceeded");
        if (!(e instanceof PyErr)) throw e;
        if (e.obj.cls.is(ERRORS.SystemExit)) {
          const c = e.obj.attrs.code !== undefined ? e.obj.attrs.code : e.obj.attrs.args[0];
          if (c === undefined || c === null) return 0;
          if (typeof c === "number") return c & 255;
          this.o.err(this.str(c) + "\n");
          return 1;
        }
        this.o.err(this.traceback(e));
        return e.obj.cls.is(ERRORS.KeyboardInterrupt) ? 130 : 1;
      }
      syntax(e, src) {
        const lines = src.split("\n");
        const text = lines[e.line - 1] || "";
        const shown = text.trim();
        let mark = "";
        const bare = /^(unexpected indent|inconsistent use of tabs)/.test(e.message);
        if (e.a >= 0 && !bare && !e.message.startsWith("f-string")) {
          const start = lines.slice(0, e.line - 1).join("\n").length + (e.line > 1 ? 1 : 0);
          const from = Math.max(0, e.a - start - (text.length - text.trimStart().length));
          mark = `    ${" ".repeat(from)}${"^".repeat(e.kind === "IndentationError" ? 1 : Math.max(1, Math.min(e.z - e.a, shown.length - from)))}\n`;
        }
        return `  File "${e.file || this.o.file}", line ${e.line}\n    ${shown}\n${mark}${e.kind}: ${e.message}\n`;
      }
      // ~~^~~ below the part of the line that went wrong (since 3.11)
      marks(f, text) {
        if (f.mark !== undefined) {
          const [from, to, cut = from] = f.mark || [0, 0];
          return to
            ? `    ${" ".repeat(from)}${"~".repeat(this.old(13) ? 0 : cut - from)}${"^".repeat(to - (this.old(13) ? from : cut))}\n`
            : "";
        }
        if (f.col !== undefined && !this.old(11)) {
          // a line of the library: from the call to the end of the line
          const all = text.trim();
          const lead1 = text.length - text.trimStart().length;
          const part = all.slice(f.col - lead1);
          const cut = this.old(13) ? 0 : part.replace(/\(.*$/s, "").length;
          return `    ${" ".repeat(f.col - lead1)}${"~".repeat(cut)}${"^".repeat(part.length - cut)}\n`;
        }
        let n = f.at;
        if (n && n.open !== undefined && !this.old(13)) n = { p0: n.p0, p1: n.p1, at: n.open, end: n.p1 };
        if (!n || n.p0 === undefined || this.old(11) || !text) return "";
        const src = this.sources[f.file];
        const start = src.slice(0, f.line - 1).join("\n").length + (f.line > 1 ? 1 : 0);
        const lead = text.length - text.trimStart().length;
        const end = start + text.trimEnd().length;
        const from = Math.max(n.p0, start + lead);
        const to = Math.min(n.p1, end);
        if (to <= from || (n.at === undefined && from === start + lead && to === end)) return "";
        const wide = (s) => [...s].reduce((w, c) => w + (/[\u1100-\u115f\u2e80-\uffef]/.test(c) ? 2 : 1), 0);
        const part = (a, b, c) => c.repeat(Math.max(0, wide(text.slice(a - start, b - start))));
        const row =
          n.at !== undefined && n.at < end
            ? part(from, n.at, "~") + part(n.at, Math.min(n.end, to), "^") + part(Math.min(n.end, to), to, "~")
            : part(from, to, "^");
        return `    ${" ".repeat(wide(text.slice(lead, from - start)))}${row}\n`;
      }
      /** Is this Python older than 3.minor? */
      old(minor) {
        return Number(this.o.version.split(".")[1]) < minor;
      }
      traceback(e) {
        const { __cause__: from, __context__: also, __suppress_context__: quiet } = e.obj.attrs;
        const cause = from || (quiet ? null : also);
        const before =
          cause && cause.trace
            ? this.traceback(cause.trace) +
              (e.obj.attrs.__cause__
                ? "\nThe above exception was the direct cause of the following exception:\n\n"
                : "\nDuring handling of the above exception, another exception occurred:\n\n")
            : "";
        const rows = e.frames.slice(e.from || 0).map((f) => {
          const line = f.text !== undefined ? f.text : (this.sources[f.file] || [])[f.line - 1] || "";
          const text = line.trim();
          return `  File "${f.file}", line ${f.line}, in ${f.name}\n${text ? `    ${text}\n${this.marks(f, line)}` : ""}`;
        });
        // the same line again and again: a function that calls itself for ever
        const out = [];
        for (let i = 0; i < rows.length; i++) {
          let n = i;
          while (rows[n + 1] === rows[i]) n++;
          out.push(...rows.slice(i, Math.min(n + 1, i + 3)));
          if (n - i > 2) out.push(`  [Previous line repeated ${n - i - 2} more time${n - i > 3 ? "s" : ""}]\n`);
          i = n;
        }
        return `${before}Traceback (most recent call last):\n${out.join("")}${this.errorLine(e.obj)}${this.hint(e)}\n`;
      }
      errorLine(obj) {
        const { cls } = obj;
        const mod = cls.module
          ? cls.module + "."
          : this.old(11) && cls.is(ERRORS.BaseException) && cls.env
            ? "__main__."
            : "";
        const text = this.str(obj);
        return `${mod}${cls.name}${text ? ": " + text : ""}`;
      }
      // "Did you mean": what looks most like the name that does not exist
      hint(e) {
        const { missed, among, module } = e;
        if (missed === undefined) return "";
        const near = module || !among ? null : nearest(missed, among());
        if (near) return `. Did you mean: '${near}'?`;
        const std =
          module || (e.obj.cls === ERRORS.NameError && !this.old(12) && missed in this.library ? missed : null);
        return std ? `. Did you forget to import '${std}'?` : "";
      }

      /* ---------------------------------------------------------------- statements */
      body(list, env) {
        for (const s of list) {
          const r = this.exec(s, env);
          if (r) return r;
        }
        return null;
      }
      exec(s, env) {
        this.step(s.line);
        switch (s.s) {
          case "expr": {
            const v = this.eval(s.e, env);
            if (this.o.echo && env.kind === "module" && v !== null && v !== undefined) this.o.out(this.repr(v) + "\n");
            return null;
          }
          case "assign": {
            const v = this.eval(s.e, env);
            for (const t of s.targets) this.assign(t, v, env);
            return null;
          }
          case "typed":
            if (env.kind === "class" && s.t.k === "name") env.fields = (env.fields || []).concat([[s.t.id, s.type]]);
            if (s.e) this.assign(s.t, this.eval(s.e, env), env);
            return null;
          case "aug": {
            const old = this.eval(s.t, env);
            const v = this.eval(s.e, env);
            this.step(s.line);
            const own = old instanceof Obj && old.cls.find(`__i${NAMES[s.op]}__`);
            if (own) {
              this.assign(s.t, this.call(own, [old, v]), env);
              return null;
            }
            if (Array.isArray(old) && !(old instanceof T) && s.op === "+") {
              const more = this.iter(v);
              this.hold();
              for (const x of more) old.push(x);
              return null;
            }
            if (old instanceof D && s.op === "|") {
              for (const [k, x] of v.list) old.set(k, x);
              return null;
            }
            this.assign(s.t, this.binary(s.op, old, v, s.op + "="), env);
            return null;
          }
          case "if":
            return this.truth(this.eval(s.test, env))
              ? this.body(s.body, env)
              : s.orelse
                ? this.body(s.orelse, env)
                : null;
          case "while": {
            const forever = s.test.k === "const" && this.truth(s.test.v);
            for (let n = 1; this.truth(this.eval(s.test, env)); n++) {
              const slept = this.slept;
              const r = this.body(s.body, env);
              if (r && r.t === "break") return null;
              if (r && r.t === "return") return r;
              // a loop that waits in every round goes on until somebody stops it
              if (forever && this.slept !== slept && n >= this.o.rounds) throw new Endless();
              this.step(s.line);
            }
            return s.orelse ? this.body(s.orelse, env) : null;
          }
          case "for": {
            const over = this.eval(s.iter, env);
            this.at(s.iter);
            for (const v of this.iter(over)) {
              this.assign(s.target, v, env);
              const r = this.body(s.body, env);
              if (r && r.t === "break") return null;
              if (r && r.t === "return") return r;
              this.step(s.line);
            }
            return s.orelse ? this.body(s.orelse, env) : null;
          }
          case "def": {
            const decos = s.decos.map((d) => this.eval(d, env));
            let f = this.makeFn(s, env, s.name);
            for (const d of decos.reverse()) f = this.call(d, [f]);
            env.set(s.name, f);
            return null;
          }
          case "class": {
            const inner = new Env(env, "class");
            const bases = s.bases.filter((b) => !b.name).map((b) => this.eval(b.e, env));
            for (const b of bases)
              if (!(b instanceof Class) && !(b && (b.shown || b.typeName)))
                throw this.err("TypeError", `${typeName(b)}() takes no arguments`);
            const cls = new Class(
              s.name,
              bases.filter((b) => b instanceof Class && b !== this.builtins.object),
            );
            // class Color(str, Enum), class Stack(list)
            const plain = bases.find((b) => typeof b === "function" && b.shown);
            if (plain) cls.plain = plain;
            inner.qual = `${env.qual ? env.qual + "." : ""}${s.name}`;
            this.body(s.body, inner);
            const doc = docOf(s.body);
            if (doc !== null) cls.attrs.__doc__ = doc;
            for (const [k, v] of inner.v) {
              cls.attrs[k] = v;
              const f = v && (v.property || v.staticFn || v.classFn || v);
              if (f instanceof Fn) f.owner = cls;
              if (v && v.setter instanceof Fn) v.setter.owner = cls;
            }
            cls.fields = inner.fields || [];
            cls.env = env;
            cls.qual = inner.qual;
            for (const b of cls.mro.slice(1)) (b.below = b.below || []).push(cls);
            if (cls.mro.some((c) => c.members)) enumOf(this, cls);
            const builder = cls.mro.find((c) => c.build);
            if (builder) builder.build(cls);
            for (const [k, v] of Object.entries(cls.attrs))
              if (v instanceof Obj && v.cls.find("__set_name__")) this.call(v.cls.find("__set_name__"), [v, cls, k]);
            let out = cls;
            for (const d of s.decos.slice().reverse()) out = this.call(this.eval(d, env), [out]);
            env.set(s.name, out);
            return null;
          }
          case "match": {
            const v = this.eval(s.e, env);
            for (const c of s.cases) {
              const got = new Map();
              if (!this.matches(c.pat, v, env, got)) continue;
              for (const [name, x] of got) env.set(name, x);
              if (c.guard && !this.truth(this.eval(c.guard, env))) continue;
              return this.body(c.body, env);
            }
            return null;
          }
          case "return":
            return { t: "return", v: s.e ? this.eval(s.e, env) : null };
          case "break":
          case "continue":
            return s.s === "break" ? { t: "break" } : { t: "continue" };
          case "pass":
            return null;
          case "import":
            for (const [name, as] of s.names) {
              const m = this.load(name);
              env.set(as || name.split(".")[0], as ? m : this.load(name.split(".")[0]));
            }
            return null;
          case "from": {
            const m = s.mod ? this.load(s.mod) : null;
            if (s.names === "*") {
              for (const [k, v] of Object.entries(m.attrs)) if (!k.startsWith("_")) env.set(k, v);
              return null;
            }
            for (const [n, as] of s.names) {
              let v = m ? m.attrs[n] : undefined;
              if (v === undefined) v = this.tryLoad(`${s.mod ? s.mod + "." : ""}${n}`);
              if (v === undefined || (v === null && !(m && n in m.attrs))) {
                const e = this.err(
                  "ImportError",
                  `cannot import name '${n}' from '${s.mod || "."}' (${m && m.file ? m.file : "unknown location"})`,
                );
                if (m && !this.old(12)) Object.assign(e, { missed: n, among: () => Object.keys(m.attrs) });
                throw e;
              }
              env.set(as, v);
            }
            return null;
          }
          case "raise": {
            if (!s.e) {
              if (!this.handling) throw this.err("RuntimeError", "No active exception to reraise");
              throw this.handling;
            }
            let v = this.eval(s.e, env);
            this.at(s);
            if (v instanceof Class) v = this.call(v, []);
            if (!(v instanceof Obj) || !v.cls.is(ERRORS.BaseException))
              throw this.err("TypeError", "exceptions must derive from BaseException");
            const e = new PyErr(
              v,
              this.frames.map((f) => Object.assign({}, f)),
            );
            if (v.trace && v.trace === this.handling) throw v.trace;
            if (s.from) {
              let c = this.eval(s.from, env);
              if (c instanceof Class) c = this.call(c, []);
              v.attrs.__cause__ = c;
              v.attrs.__suppress_context__ = true;
            }
            if (this.handling && this.handling.obj !== v) v.attrs.__context__ = this.handling.obj;
            v.trace = e;
            throw e;
          }
          case "try":
            return this.attempt(s, env);
          case "with":
            return this.withItems(s, 0, env);
          case "global":
          case "nonlocal": {
            env.elsewhere = env.elsewhere || new Map();
            for (const n of s.names) {
              let e = env.top;
              if (s.s === "nonlocal") for (e = env.parent; e && !e.v.has(n); e = e.parent);
              env.elsewhere.set(n, e || env.top);
            }
            return null;
          }
          case "del": {
            for (const t of s.t.k === "tuple" ? s.t.items : [s.t]) {
              if (t.k === "name") {
                if (!env.home(t.id).v.has(t.id)) throw this.noName(t.id, env);
                env.home(t.id).v.delete(t.id);
              } else if (t.k === "attr") {
                const o = this.eval(t.e, env);
                if (!o || !o.attrs || !(t.name in o.attrs)) throw this.noAttr(o, t.name);
                delete o.attrs[t.name];
              } else {
                const o = this.eval(t.e, env);
                if (t.i.k === "slice" && Array.isArray(o)) {
                  const [a, b, step] = this.bounds(o.length, t.i, env);
                  for (let i = b - 1; i >= a; i--) if ((i - a) % step === 0) o.splice(i, 1);
                  continue;
                }
                this.dropItem(o, this.eval(t.i, env));
              }
            }
            return null;
          }
          case "assert":
            if (!this.truth(this.eval(s.test, env))) {
              const msg = s.msg ? this.eval(s.msg, env) : undefined;
              this.at(s.test);
              throw this.err("AssertionError", msg);
            }
            return null;
        }
        throw new Error("statement " + s.s);
      }
      attempt(s, env) {
        let r;
        const depth = this.frames.length;
        try {
          try {
            r = this.body(s.body, env);
            if (!r && s.orelse) r = this.body(s.orelse, env);
          } catch (e0) {
            const e = e0 instanceof RangeError ? this.err("RecursionError", "maximum recursion depth exceeded") : e0;
            if (!(e instanceof PyErr)) throw e;
            this.frames.length = depth;
            this.frames[depth - 1] = Object.assign({}, this.frames[depth - 1]);
            const h = this.handler(s, e, env);
            if (!h) throw e;
            // a traceback that is printed here begins with this function
            e.from = depth - 1;
            e.obj.trace = e;
            if (h.as) env.set(h.as, e.obj);
            const before = this.handling;
            this.handling = e;
            try {
              r = this.body(h.body, env);
            } catch (x) {
              if (x === e) e.from = 0;
              throw x;
            } finally {
              this.handling = before;
              if (h.as) env.home(h.as).v.delete(h.as);
            }
          }
        } catch (e) {
          if (s.final && e instanceof PyErr) {
            this.frames.length = depth;
            this.frames[depth - 1] = Object.assign({}, this.frames[depth - 1]);
            const f = this.body(s.final, env);
            if (f) return f;
          }
          throw e;
        }
        if (s.final) {
          const f = this.body(s.final, env);
          if (f) return f;
        }
        return r;
      }
      // the __exit__ of a value that "with" has opened
      enter(item, env) {
        const m = this.eval(item.e, env);
        this.at(item.e);
        const exit = this.findAttr(m, "__exit__");
        const enter = this.findAttr(m, "__enter__");
        if (!enter || !exit)
          throw this.err(
            this.old(11) ? "AttributeError" : "TypeError",
            this.old(11)
              ? enter
                ? "__exit__"
                : "__enter__"
              : `'${typeName(m)}' object does not support the context manager protocol`,
          );
        const v = this.call(enter, []);
        if (item.as) this.assign(item.as, v, env);
        return exit;
      }
      // is the exception dealt with?
      leave(exit, e, depth) {
        if (!(e instanceof PyErr)) return false;
        this.frames.length = depth;
        this.frames[depth - 1] = Object.assign({}, this.frames[depth - 1]);
        e.obj.trace = e;
        return this.truth(this.call(exit, [e.obj.cls, e.obj, { typeName: "traceback", trace: e }]));
      }
      withItems(s, n, env) {
        if (n === s.items.length) return this.body(s.body, env);
        const depth = this.frames.length;
        const exit = this.enter(s.items[n], env);
        let r;
        try {
          r = this.withItems(s, n + 1, env);
        } catch (e) {
          if (this.leave(exit, e, depth)) return null;
          throw e;
        }
        this.call(exit, [null, null, null]);
        return r;
      }

      /* ---------------------------------------------------------------- functions with a yield
       * They go on where they stopped: the statements around a yield run here as JavaScript generators, everything
       * without one as usual. */
      *flow(list, env) {
        for (const s of list) {
          const r = s.y ? yield* this.flowOne(s, env) : this.exec(s, env);
          if (r) return r;
        }
        return null;
      }
      // the yields of an expression, before the rest of it is worked out
      *given(n, env) {
        for (const y of yieldsIn(n)) {
          let got = null;
          if (y.from) {
            const src = this.iter(this.eval(y.e, env));
            if (src instanceof Gen) {
              for (;;) {
                const r = src.next();
                if (r.done) {
                  got = r.value === undefined ? null : r.value;
                  break;
                }
                yield r.value;
              }
            } else for (const v of src) yield v;
          } else got = yield this.eval(y.e, env);
          (env.got = env.got || new Map()).set(y, got === undefined ? null : got);
        }
      }
      *flowOne(s, env) {
        this.step(s.line);
        switch (s.s) {
          case "if":
            yield* this.given(s.test, env);
            if (this.truth(this.eval(s.test, env))) return yield* this.flow(s.body, env);
            return s.orelse ? yield* this.flow(s.orelse, env) : null;
          case "while":
            for (;;) {
              yield* this.given(s.test, env);
              if (!this.truth(this.eval(s.test, env))) break;
              const r = yield* this.flow(s.body, env);
              if (r && r.t === "break") return null;
              if (r && r.t === "return") return r;
              this.step(s.line);
            }
            return s.orelse ? yield* this.flow(s.orelse, env) : null;
          case "for":
            yield* this.given(s.iter, env);
            for (const v of this.iter(this.eval(s.iter, env))) {
              this.assign(s.target, v, env);
              const r = yield* this.flow(s.body, env);
              if (r && r.t === "break") return null;
              if (r && r.t === "return") return r;
              this.step(s.line);
            }
            return s.orelse ? yield* this.flow(s.orelse, env) : null;
          case "with":
            return yield* this.flowWith(s, 0, env);
          case "try":
            return yield* this.flowTry(s, env);
          case "match": {
            const v = this.eval(s.e, env);
            for (const c of s.cases) {
              const got = new Map();
              if (!this.matches(c.pat, v, env, got)) continue;
              for (const [name, x] of got) env.set(name, x);
              if (c.guard && !this.truth(this.eval(c.guard, env))) continue;
              return yield* this.flow(c.body, env);
            }
            return null;
          }
        }
        yield* this.given(s, env);
        return this.exec(s, env);
      }
      *flowWith(s, n, env) {
        if (n === s.items.length) return yield* this.flow(s.body, env);
        const exit = this.enter(s.items[n], env);
        let r;
        try {
          r = yield* this.flowWith(s, n + 1, env);
        } catch (e) {
          if (this.leave(exit, e, this.frames.length)) return null;
          throw e;
        }
        this.call(exit, [null, null, null]);
        return r;
      }
      *flowTry(s, env) {
        let r;
        try {
          try {
            r = yield* this.flow(s.body, env);
            if (!r && s.orelse) r = yield* this.flow(s.orelse, env);
          } catch (e) {
            if (!(e instanceof PyErr)) throw e;
            const h = this.handler(s, e, env);
            if (!h) throw e;
            e.obj.trace = e;
            e.from = this.frames.length - 1;
            if (h.as) env.set(h.as, e.obj);
            const before = this.handling;
            this.handling = e;
            try {
              r = yield* this.flow(h.body, env);
            } finally {
              this.handling = before;
            }
          }
        } catch (e) {
          if (s.final && e instanceof PyErr) {
            const f = yield* this.flow(s.final, env);
            if (f) return f;
          }
          throw e;
        }
        if (s.final) {
          const f = yield* this.flow(s.final, env);
          if (f) return f;
        }
        return r;
      }
      handler(s, e, env) {
        return s.handlers.find((x) => {
          if (!x.type) return true;
          const t = this.eval(x.type, env);
          return (Array.isArray(t) ? t : [t]).some((c) => {
            if (!(c instanceof Class) || !c.is(ERRORS.BaseException))
              throw this.err("TypeError", "catching classes that do not inherit from BaseException is not allowed");
            return e.obj.cls.is(c);
          });
        });
      }
      /** Does a value fit the pattern of a "case"? Its names go into `got`. */
      matches(m, v, env, got) {
        switch (m.m) {
          case "any":
            return true;
          case "name":
            got.set(m.name, v);
            return true;
          case "or":
            return m.items.some((x) => this.matches(x, v, env, got));
          case "as":
            if (!this.matches(m.pat, v, env, got)) return false;
            got.set(m.name, v);
            return true;
          case "value": {
            const w = this.eval(m.e, env);
            return w === null || typeof w === "boolean" ? w === v : this.equal(v, w);
          }
          case "seq": {
            if (!Array.isArray(v)) return false;
            const at = m.items.findIndex((x) => x.m === "star");
            if (at < 0) return v.length === m.items.length && m.items.every((x, i) => this.matches(x, v[i], env, got));
            const after = m.items.length - at - 1;
            if (v.length < m.items.length - 1) return false;
            if (m.items[at].name !== "_") got.set(m.items[at].name, [...v].slice(at, v.length - after));
            return m.items.every(
              (x, i) => i === at || this.matches(x, v[i < at ? i : v.length - (m.items.length - i)], env, got),
            );
          }
          case "map": {
            if (!(v instanceof D)) return false;
            const seen = [];
            for (const [k, x] of m.items) {
              const key = this.eval(k, env);
              seen.push(key);
              if (!v.has(key) || !this.matches(x, v.get(key), env, got)) return false;
            }
            if (m.rest)
              got.set(
                m.rest,
                new D(
                  this,
                  v.list.filter(([k]) => !seen.some((x) => this.equal(x, k))),
                ),
              );
            return true;
          }
          case "class": {
            const c = this.eval(m.e, env);
            if (!this.builtins.isinstance([v, c])) return false;
            if (m.items.length && !(c instanceof Class)) return this.matches(m.items[0], v, env, got);
            const names = c instanceof Class ? c.find("__match_args__") || c.fields.map((f) => f[0]) : [];
            return (
              m.items.every((x, i) => i < names.length && this.matches(x, this.findAttr(v, names[i]), env, got)) &&
              m.kw.every(([n, x]) => {
                const w = this.findAttr(v, n);
                return w !== undefined && this.matches(x, w, env, got);
              })
            );
          }
        }
        return false;
      }
      assign(t, v, env) {
        if (t.k === "name") return env.set(t.id, v);
        if (t.k === "attr") return this.setAttr(this.eval(t.e, env), t.name, v);
        if (t.k === "index")
          return this.setItem(this.eval(t.e, env), t.i.k === "slice" ? t.i : this.eval(t.i, env), v, env);
        if (t.k === "tuple" || t.k === "list") {
          const star = t.items.findIndex((x) => x.k === "star");
          const n = t.items.length;
          this.at(t);
          const list = [];
          for (const x of this.iter(v, (what) => `cannot unpack non-iterable ${what} object`)) {
            list.push(x);
            if (star < 0 && list.length > n) break; // it may go on for ever
          }
          if (star < 0) {
            if (list.length > n) throw this.err("ValueError", `too many values to unpack (expected ${n})`);
            if (list.length < n)
              throw this.err("ValueError", `not enough values to unpack (expected ${n}, got ${list.length})`);
            t.items.forEach((x, i) => this.assign(x, list[i], env));
            return;
          }
          if (list.length < n - 1)
            throw this.err(
              "ValueError",
              `not enough values to unpack (expected at least ${n - 1}, got ${list.length})`,
            );
          const after = n - star - 1;
          t.items.forEach((x, i) => {
            if (i < star) this.assign(x, list[i], env);
            else if (i === star) this.assign(x.e, list.slice(star, list.length - after), env);
            else this.assign(x, list[list.length - (n - i)], env);
          });
          return;
        }
        throw this.err("SyntaxError", "cannot assign");
      }

      /* ---------------------------------------------------------------- expressions */
      eval(n, env) {
        switch (n.k) {
          case "const":
            return n.v;
          case "name": {
            const v = env.lookup(n.id);
            if (v instanceof Unbound) {
              this.at(n);
              throw this.noName(n.id, env, v);
            }
            if (v !== undefined) return v;
            if (n.id in this.builtins) return this.builtins[n.id];
            if (n.id in ERRORS) return ERRORS[n.id];
            if (this.loose) return ""; // a template: a name that does not exist is empty
            this.at(n);
            throw this.noName(n.id, env);
          }
          case "fstr":
            return this.join(n.parts, env);
          case "list":
            return this.items(n.items, env);
          case "tuple":
            return tuple(this.items(n.items, env));
          case "set":
            return new S(this, this.items(n.items, env));
          case "dict": {
            const d = new D(this);
            for (const [k, v] of n.items)
              if (k === null) for (const [a, b] of this.pairs(this.eval(v, env))) d.set(a, b);
              else d.set(this.eval(k, env), this.eval(v, env));
            return d;
          }
          case "comp":
            return this.comprehend(n, env);
          case "bin": {
            const l = this.eval(n.l, env);
            const r = this.eval(n.r, env);
            this.at(n);
            return this.binary(n.op, l, r);
          }
          case "un": {
            const v = this.eval(n.e, env);
            const own = v instanceof Obj && v.cls.find({ "-": "__neg__", "+": "__pos__", "~": "__invert__" }[n.op]);
            if (own) return this.call(own, [v]);
            this.at(n);
            if (!isNum(v) || (n.op === "~" && v instanceof F))
              throw this.err("TypeError", `bad operand type for unary ${n.op}: '${typeName(v)}'`);
            if (v instanceof F) return new F(n.op === "-" ? -v.v : v.v);
            const x = BigInt(v);
            return small(n.op === "-" ? -x : n.op === "~" ? -x - 1n : x);
          }
          case "not":
            return !this.truth(this.eval(n.e, env));
          case "and": {
            const l = this.eval(n.l, env);
            return this.truth(l) ? this.eval(n.r, env) : l;
          }
          case "or": {
            const l = this.eval(n.l, env);
            return this.truth(l) ? l : this.eval(n.r, env);
          }
          case "cmp": {
            let l = this.eval(n.l, env);
            for (const [op, e] of n.ops) {
              const r = this.eval(e, env);
              this.at(n);
              const own = l instanceof Obj && COMPARE[op] && l.cls.find(COMPARE[op]);
              const is = own ? this.call(own, [l, r]) : this.compare(op, l, r);
              if (n.ops.length === 1 && is !== NOTHING) return is;
              if (!this.truth(is)) return false;
              l = r;
            }
            return true;
          }
          case "if":
            return this.eval(this.truth(this.eval(n.test, env)) ? n.yes : n.no, env);
          case "lambda":
            return this.makeFn(
              { params: n.params, body: n.asBody || (n.asBody = [{ s: "return", e: n.body, line: n.line }]) },
              env,
              "<lambda>",
            );
          case "walrus": {
            const v = this.eval(n.e, env);
            let e = env;
            while (e.kind === "comp") e = e.parent;
            e.set(n.id, v);
            return v;
          }
          case "attr": {
            const o = this.eval(n.e, env);
            if (!this.loose) {
              this.at(n);
              return this.attr(o, n.name);
            }
            const v = o instanceof D && o.has(n.name) ? o.get(n.name) : this.findAttr(o, n.name);
            return v === undefined ? "" : v;
          }
          case "index": {
            const o = this.eval(n.e, env);
            if (n.i.k === "slice" && !(o instanceof Obj)) return this.slice(o, n.i, env, n);
            const i = this.eval(n.i, env);
            this.at(n);
            return this.item(o, i);
          }
          case "call": {
            // super() needs to know where it stands
            if (n.fn.k === "name" && n.fn.id === "super" && !n.args.length) return this.superOf(env);
            const f = this.eval(n.fn, env);
            const args = [];
            const kw = {};
            for (const a of n.args)
              if (a.star === 1) args.push(...this.iter(this.eval(a.e, env)));
              else if (a.star === 2) for (const [k, v] of this.pairs(this.eval(a.e, env))) kw[k] = v;
              else if (a.name) kw[a.name] = this.eval(a.e, env);
              else args.push(this.eval(a.e, env));
            this.step(n.line, n);
            return this.call(f, args, kw);
          }
          case "yield":
            return env.got.get(n); // given() has asked for it
          case "slice": {
            const val = (e) => (e ? this.eval(e, env) : null);
            return this.builtins.slice([val(n.a), val(n.b), val(n.c)], {});
          }
          case "star":
            throw this.err("SyntaxError", "can't use starred expression here");
        }
        throw new Error("expression " + n.k);
      }
      items(list, env) {
        return list.flatMap((x) => (x.k === "star" ? [...this.iter(this.eval(x.e, env))] : [this.eval(x, env)]));
      }
      join(parts, env) {
        return parts
          .map((x) => {
            if (typeof x === "string") return x;
            let v = this.eval(x.e, env);
            if (x.conv) v = x.conv === "s" ? this.str(v) : this.repr(v);
            return this.format(v, x.spec ? this.join(x.spec, env) : "");
          })
          .join("");
      }
      comprehend(n, env) {
        const inner = new Env(env, "comp");
        if (n.type === "gen") return new Gen(this.lazily(n, 0, inner, this.iter(this.eval(n.gens[0].iter, env))));
        const out = [];
        const round = (i) => {
          if (i === n.gens.length) {
            this.step();
            out.push(
              n.type === "dict" ? [this.eval(n.elt, inner), this.eval(n.value, inner)] : this.eval(n.elt, inner),
            );
            return;
          }
          const g = n.gens[i];
          for (const v of this.iter(this.eval(g.iter, inner))) {
            this.assign(g.target, v, inner);
            if (g.ifs.every((c) => this.truth(this.eval(c, inner)))) round(i + 1);
          }
        };
        round(0);
        return n.type === "dict" ? new D(this, out) : n.type === "set" ? new S(this, out) : out;
      }
      // (x * x for x in …): one value at a time
      *lazily(n, i, env, first) {
        const g = n.gens[i];
        for (const v of first || this.iter(this.eval(g.iter, env))) {
          this.assign(g.target, v, env);
          if (!g.ifs.every((c) => this.truth(this.eval(c, env)))) continue;
          this.step();
          if (i + 1 < n.gens.length) yield* this.lazily(n, i + 1, env);
          else yield this.eval(n.elt, env);
        }
      }

      /* ---------------------------------------------------------------- calls */
      makeFn(s, env, name) {
        return new Fn({
          name,
          qual: `${env.qual ? env.qual + (env.kind === "class" ? "." : ".<locals>.") : ""}${name}`,
          params: s.params.map((q) => (q.def ? Object.assign({}, q, { value: this.eval(q.def, env) }) : q)),
          body: s.body,
          back: s.back,
          env,
          lazy: s.lazy,
          coro: s.coro,
          file: this.frames[this.frames.length - 1].file,
        });
      }
      call(f, args, kw = {}) {
        if (typeof f === "function") {
          const v = f(args, kw);
          return v === undefined ? null : v;
        }
        if (f instanceof Bound) return this.call(f.fn, [f.self].concat(args), kw);
        if (f instanceof Fn) return this.callFn(f, args, kw);
        if (f instanceof Class) {
          if (f.make) return f.make(args, kw, f);
          const base = f.mro.find((c) => c.make);
          const lacks = f.mro
            .slice()
            .reverse()
            .flatMap((c) => Object.keys(c.attrs))
            .filter((k, i, a) => a.indexOf(k) === i && f.find(k) && abstract(f.find(k)));
          if (lacks.length) {
            const names = lacks.sort().map((x) => (this.old(12) ? x : `'${x}'`));
            throw this.err(
              "TypeError",
              this.old(12)
                ? `Can't instantiate abstract class ${f.name} with abstract method${names.length > 1 ? "s" : ""} ${names.join(", ")}`
                : `Can't instantiate abstract class ${f.name} without an implementation for abstract method${names.length > 1 ? "s" : ""} ${names.join(", ")}`,
            );
          }
          const make = f.find("__new__");
          const o = make
            ? this.call(make.staticFn || make, [f].concat(args), kw)
            : base
              ? base.make(args, kw, f)
              : new Obj(f);
          if (make && !(o instanceof Obj && o.cls.is(f))) return o;
          if (f.is(ERRORS.BaseException) && !base) o.attrs.args = tuple(args);
          const init = f.find("__init__");
          // class Stack(list), class Celsius(float): the value it stands for
          const like = f.mro.find((c) => c.plain);
          if (like && o.plain === undefined) {
            const fills = /^(list|dict|set|bytearray)$/.test(like.plain.shown);
            o.plain = this.call(like.plain, fills && init ? [] : args, fills && init ? {} : kw);
            if (!init) return o;
          }
          if (init) this.call(init, [o].concat(args), kw);
          else if ((args.length || Object.keys(kw).length) && !f.is(ERRORS.BaseException) && !base && !make)
            throw this.err("TypeError", `${f.name}() takes no arguments`);
          return o;
        }
        if (f instanceof Obj && f.cls.find("__call__")) return this.call(f.cls.find("__call__"), [f].concat(args), kw);
        if (f && typeof f.call === "function" && f.callable) return f.call(args, kw);
        throw this.err("TypeError", `'${typeName(f)}' object is not callable`);
      }
      callFn(f, args, kw) {
        if (this.frames.length > 300) throw this.err("RecursionError", "maximum recursion depth exceeded");
        const env = new Env(f.env, "function");
        env.fn = f;
        env.qual = f.qual;
        env.own = ownNames(f.body);
        const names = Object.assign({}, kw);
        const plain = f.params.filter((q) => !q.star && !q.only);
        const rest = f.params.find((q) => q.star === 1);
        const more = f.params.find((q) => q.star === 2);
        const shown = f.qual || f.name;
        if (args.length > plain.length && !rest) {
          const least = plain.filter((q) => !("value" in q)).length;
          const only = f.params.filter((q) => q.only && q.name in kw).length;
          const given = only
            ? `${args.length} positional argument${args.length === 1 ? "" : "s"} (and ${only} keyword-only argument${only === 1 ? "" : "s"}) were`
            : `${args.length} ${args.length === 1 ? "was" : "were"}`;
          throw this.err(
            "TypeError",
            `${shown}() takes ${least < plain.length ? `from ${least} to ` : ""}${plain.length} positional argument${plain.length === 1 && least === 1 ? "" : "s"} but ${given} given`,
          );
        }
        const lost = [];
        const byPlace = f.params.filter((q) => q.place && q.name in names && !more).map((q) => q.name);
        if (byPlace.length)
          throw this.err(
            "TypeError",
            `${shown}() got some positional-only arguments passed as keyword arguments: '${byPlace.join(", ")}'`,
          );
        for (const q of f.params) {
          if (q.star) continue;
          const i = q.only ? -1 : plain.indexOf(q);
          if (i >= 0 && i < args.length) {
            if (q.name in names) throw this.err("TypeError", `${shown}() got multiple values for argument '${q.name}'`);
            env.v.set(q.name, args[i]);
          } else if (Object.prototype.hasOwnProperty.call(names, q.name)) {
            env.v.set(q.name, names[q.name]);
            delete names[q.name];
          } else if ("value" in q) env.v.set(q.name, q.value);
          else lost.push(q);
        }
        if (more) env.v.set(more.name, new D(this, Object.entries(names)));
        else if (Object.keys(names).length)
          throw this.err("TypeError", `${shown}() got an unexpected keyword argument '${Object.keys(names)[0]}'`);
        if (lost.length) {
          const kind = lost.some((q) => !q.only) ? "positional" : "keyword-only";
          const some = lost.filter((q) => kind === "keyword-only" || !q.only).map((q) => `'${q.name}'`);
          const last = some.pop();
          throw this.err(
            "TypeError",
            `${shown}() missing ${some.length + 1} required ${kind} argument${some.length ? "s" : ""}: ${some.length ? `${some.join(", ")}${some.length > 1 ? "," : ""} and ` : ""}${last}`,
          );
        }
        if (rest) env.v.set(rest.name, tuple(args.slice(plain.length)));
        const frame = { file: f.file, name: f.name, line: 0 };
        if (f.lazy) return this.generator(f, env, frame);
        this.frames.push(frame);
        const r = this.body(f.body, env);
        this.frames.pop();
        return r ? r.v : null;
      }
      // a function with a yield: nothing of it runs before somebody asks for the first value
      generator(f, env, frame) {
        const it = this.flow(f.body, env);
        const resume = (how, v) => {
          const depth = this.frames.length;
          this.frames.push(frame);
          const before = this.handling;
          const r = it[how](v);
          this.handling = before;
          this.frames.length = depth;
          return r.done ? { done: true, value: r.value ? r.value.v : null } : r;
        };
        return Object.assign(new Gen({ next: (v) => resume("next", v), throw: (e) => resume("throw", e) }), { fn: f });
      }
      noName(name, env, unbound) {
        if (unbound) {
          const text = unbound.own
            ? this.old(11)
              ? `local variable '${name}' referenced before assignment`
              : `cannot access local variable '${name}' where it is not associated with a value`
            : this.old(11)
              ? `free variable '${name}' referenced before assignment in enclosing scope`
              : `cannot access free variable '${name}' where it is not associated with a value in enclosing scope`;
          return this.err(unbound.own ? "UnboundLocalError" : "NameError", text);
        }
        const among = () => {
          const all = [];
          for (let e = env; e; e = e.parent) if (e === env || e.kind !== "class") all.push(...e.v.keys());
          return all.concat(Object.keys(this.builtins), Object.keys(ERRORS));
        };
        return Object.assign(this.err("NameError", `name '${name}' is not defined`), { missed: name, among });
      }
      noAttr(o, name) {
        const what =
          o instanceof Module
            ? `module '${o.name}'`
            : o instanceof Class || (typeof o === "function" && o.shown)
              ? `type object '${o.name && o instanceof Class ? o.name : o.shown}'`
              : `'${typeName(o)}' object`;
        const among = () =>
          o instanceof Obj
            ? Object.keys(o.attrs).concat(o.cls.mro.flatMap((c) => Object.keys(c.attrs)))
            : o && o.attrs
              ? Object.keys(o.attrs)
              : Object.keys(METHODS[kindOf(o)] || {});
        return Object.assign(this.err("AttributeError", `${what} has no attribute '${name}'`), { missed: name, among });
      }
      superOf(env) {
        let e = env;
        while (e && !(e.fn && e.fn.owner)) e = e.parent;
        if (!e) throw this.err("RuntimeError", "super(): no arguments");
        const self = e.v.get(e.fn.params[0].name);
        const cls = self instanceof Obj ? self.cls : self;
        const mro = cls.mro.slice(cls.mro.indexOf(e.fn.owner) + 1);
        return {
          typeName: "super",
          getAttr: (name) => {
            const c = mro.find((x) => name in x.attrs);
            if (c) {
              const v = c.attrs[name];
              if (v && v.property) return this.call(v.property, [self]);
              if (v && v.staticFn) return v.staticFn;
              return new Bound((v && v.classFn) || v, v && v.classFn ? cls : self);
            }
            const like = cls.mro.find((c) => c.plain);
            if (name === "__new__")
              return ([k, ...rest], kw) => {
                const o = new Obj(k);
                if (like) o.plain = this.call(like.plain, rest, kw);
                return o;
              };
            if (name === "__setattr__") return ([k, v]) => void (self.attrs[k] = v);
            if (name === "__init_subclass__") return () => null;
            if (name === "__init__")
              return (args, kw) => {
                if (cls.is(ERRORS.BaseException)) self.attrs.args = tuple(args);
                if (like && /^(list|dict|set|bytearray)$/.test(like.plain.shown))
                  self.plain = this.call(like.plain, args, kw);
                return null;
              };
            if (self instanceof Obj && self.plain !== undefined) {
              const f = this.findAttr(self.plain, name);
              if (f !== undefined) return f;
            }
            if (/^__(str|repr|eq|hash)__$/.test(name))
              return ([o]) =>
                name === "__eq__" ? self === o : name === "__hash__" ? self.uid || 1 : this.plainText(self);
            throw this.err("AttributeError", `'super' object has no attribute '${name}'`);
          },
        };
      }

      /* ---------------------------------------------------------------- attributes and items */
      attr(o, name) {
        const v = this.findAttr(o, name);
        if (v === undefined) throw this.noAttr(o, name);
        return v;
      }
      findAttr(o, name) {
        if (o instanceof Obj) {
          if (name in o.attrs) return o.attrs[name];
          if (name === "__class__") return o.cls;
          if (name === "__dict__") return new D(this, Object.entries(o.attrs));
          const v = o.cls.find(name);
          if (v === undefined) {
            if (o.cls.is(ERRORS.BaseException)) {
              if (name === "with_traceback") return () => o;
              if (name === "add_note") return ([t]) => void (o.notes = (o.notes || []).concat(t));
              if (name === "__traceback__") return o.trace ? { typeName: "traceback", trace: o.trace } : null;
              if (/^__(cause|context)__$/.test(name)) return null;
              if (name === "code" && o.cls.is(ERRORS.SystemExit)) return o.attrs.args[0] ?? null;
              if (name === "value" && o.cls.is(ERRORS.StopIteration)) return o.attrs.args[0] ?? null;
              if (name === "name" && o.cls.is(ERRORS.NameError)) return null;
            }
            if (name === "__doc__") return null;
            if (name === "__module__") return o.cls.module || "__main__";
            if (/^__(str|repr)__$/.test(name)) return () => (name === "__str__" ? this.str(o) : this.repr(o));
            if (name === "__setattr__") return ([k, x]) => void (o.attrs[k] = x);
            if (o.plain !== undefined) {
              const f = this.findAttr(o.plain, name);
              if (f !== undefined) return f;
            }
            const get = o.cls.find("__getattr__");
            return get ? this.call(get, [o, name]) : undefined;
          }
          if (v instanceof Fn || (typeof v === "function" && v.method)) return new Bound(v, o);
          if (v && v.property) return this.call(v.property, [o]);
          if (v && v.staticFn) return v.staticFn;
          if (v && v.classFn) return new Bound(v.classFn, o.cls);
          if (v && v.cached) return (o.attrs[name] = this.call(v.cached, [o]));
          if (v && typeof v.bind === "function" && v.callable) return v.bind(o);
          if (v instanceof Obj && v.cls.find("__get__")) return this.call(v.cls.find("__get__"), [v, o, o.cls]);
          return v;
        }
        if (o instanceof Class) {
          const v = o.find(name);
          if (v !== undefined) return v && v.staticFn ? v.staticFn : v && v.classFn ? new Bound(v.classFn, o) : v;
          if (name === "__name__") return o.name;
          if (name === "__qualname__") return o.qual || o.name;
          if (name === "__members__" && o.names) return new D(this, [...o.names]);
          if (name === "__mro__") return tuple(o.mro.concat(this.builtins.object));
          if (name === "mro") return () => o.mro.concat(this.builtins.object);
          if (name === "__bases__") return tuple(o.bases.length ? o.bases : [this.builtins.object]);
          if (name === "__dict__") return new D(this, Object.entries(o.attrs));
          if (name === "__doc__") return null;
          if (name === "__module__") return o.module || (o.env ? "__main__" : "builtins");
          if (name === "__subclasses__") return () => o.below || [];
          if (name === "__annotations__")
            return new D(
              this,
              (o.fields || []).map(([n, t]) => [n, this.eval(t, o.env)]),
            );
          if (name === "__new__") return ([k]) => new Obj(k);
          if (name === "__setattr__") return ([x, k, w]) => void (x.attrs[k] = w);
          if (/^__(str|repr)__$/.test(name)) return ([x]) => this.plainText(x);
          if (name === "__init__")
            return Object.assign((args) => void (args[0].attrs.args = tuple(args.slice(1))), { method: true });
          return undefined;
        }
        if (o instanceof Module) return o.attrs[name];
        if (o instanceof Fn) {
          if (name in o.attrs) return o.attrs[name];
          const more = {
            __name__: () => o.name,
            __qualname__: () => o.qual,
            __doc__: () => docOf(o.body),
            __module__: () => "__main__",
            __dict__: () => new D(this, Object.entries(o.attrs)),
            __defaults__: () => {
              const all = o.params.filter((q) => "value" in q && !q.only).map((q) => q.value);
              return all.length ? tuple(all) : null;
            },
            __annotations__: () =>
              new D(
                this,
                o.params
                  .filter((q) => q.type)
                  .map((q) => [q.name, this.eval(q.type, o.env)])
                  .concat(o.back ? [["return", this.eval(o.back, o.env)]] : []),
              ),
            __call__: () => (args, kw) => this.call(o, args, kw),
            __get__:
              () =>
              ([self]) =>
                new Bound(o, self),
          };
          return Object.prototype.hasOwnProperty.call(more, name) ? more[name]() : undefined;
        }
        if (o instanceof Bound) {
          if (name === "__self__") return o.self;
          if (name === "__func__") return o.fn;
          return this.findAttr(o.fn, name);
        }
        if (o instanceof T && o.names) {
          const i = o.names.indexOf(name);
          if (i >= 0) return o[i];
          if (o.more && name in o.more) return o.more[name];
        }
        if (typeof o === "function") {
          if (name === "__name__" || name === "__qualname__") return o.pyName || o.name;
          if (name === "__doc__") return null;
          if (o.attrs && name in o.attrs) return o.attrs[name];
          if (o.shown) {
            // str.lower, dict.fromkeys …
            const own = this.statics && this.statics[o.shown] && this.statics[o.shown][name];
            if (own) return own;
            const f = METHODS[o.shown] && METHODS[o.shown][name];
            if (f) return Object.assign((args, kw) => f(args[0], args.slice(1), kw, this), { pyName: name });
            if (name === "__mro__") return tuple([o, this.builtins.object]);
            if (/^__(str|repr|len|add|eq)__$/.test(name)) return ([x, ...more]) => this.call(this.attr(x, name), more);
          }
          return undefined;
        }
        if (o && o.getAttr) {
          const v = o.getAttr(name);
          if (v !== undefined) return v;
        }
        return /** @type {any} */ (this).method(o, name);
      }
      setAttr(o, name, v) {
        if (o instanceof Obj || o instanceof Class || o instanceof Module || o instanceof Fn) {
          const p = o instanceof Obj && o.cls.find(name);
          const own = o instanceof Obj && o.cls.find("__setattr__");
          const slots1 = o instanceof Obj && o.cls.find("__slots__");
          if (own) this.call(own, [o, name, v]);
          else if (p && p.setter) this.call(p.setter, [o, v]);
          else if (p && p.property)
            throw this.err(
              "AttributeError",
              this.old(11)
                ? `can't set attribute '${name}'`
                : `property '${name}' of '${o.cls.name}' object has no setter`,
            );
          else if (p instanceof Obj && p.cls.find("__set__")) this.call(p.cls.find("__set__"), [p, o, v]);
          else if (
            slots1 &&
            ![...this.iter(slots1)].includes(name) &&
            !o.cls.mro.slice(0, -1).some((c) => !("__slots__" in c.attrs))
          )
            throw this.err("AttributeError", `'${o.cls.name}' object has no attribute '${name}'`);
          else if (o instanceof Fn && name === "__name__") o.name = v;
          else if (o instanceof Fn && name === "__qualname__") o.qual = v;
          else o.attrs[name] = v;
        } else if (o && o.setAttr) o.setAttr(name, v);
        else throw this.noAttr(o, name);
      }
      position(list, i, what) {
        if (i instanceof Obj && i.cls.find("__index__")) i = this.call(i.cls.find("__index__"), [i]);
        if (!isNum(i) || i instanceof F)
          throw this.err(
            "TypeError",
            list.text1
              ? this.old(11)
                ? "string indices must be integers"
                : `string indices must be integers, not '${typeName(i)}'`
              : `${typeName(list)} indices must be integers or slices, not ${typeName(i)}`,
          );
        const n = Number(i) < 0 ? list.length + Number(i) : Number(i);
        if (n < 0 || n >= list.length)
          throw this.err(
            "IndexError",
            what === "pop "
              ? "pop index out of range"
              : `${list.text1 ? "string" : typeName(list)} ${what || ""}index out of range`,
          );
        return n;
      }
      item(o, i) {
        if (o instanceof D) {
          const v = o.get(i);
          if (v !== undefined) return v;
          if (o.missing) {
            const x = this.call(o.missing, []);
            o.set(i, x);
            return x;
          }
          if (o.kind === "Counter") return 0;
          throw o.lost ? o.lost(i) : this.err("KeyError", i);
        }
        if (typeof o === "string") {
          const all = Object.assign([...o], { text1: true });
          return all[this.position(all, i, "")];
        }
        if (Array.isArray(o)) return o[this.position(o, i)];
        if (i && i.typeName === "slice") return this.cut(o, i);
        if (o instanceof Range) {
          const n = nv(i) < 0 ? o.length + nv(i) : nv(i);
          if (n < 0 || n >= o.length) throw this.err("IndexError", "range object index out of range");
          return o.a + n * o.step;
        }
        if (o instanceof Bytes) return o.v.charCodeAt(this.position([...o.v], i));
        if (o && o.getItem) return o.getItem(i);
        if (o instanceof Obj && o.cls.find("__getitem__")) return this.call(o.cls.find("__getitem__"), [o, i]);
        if (o instanceof Obj && o.plain !== undefined) {
          const lost = o.plain instanceof D && !o.plain.has(i) && o.cls.find("__missing__");
          return lost ? this.call(lost, [o, i]) : this.item(o.plain, i);
        }
        // list[int], dict[str, int]
        if (typeof o === "function" && o.shown)
          return {
            typeName: "types.GenericAlias",
            repr: () =>
              `${o.shown}[${(i instanceof T ? [...i] : [i]).map((x) => (x && x.shown) || (x && x.name) || this.repr(x)).join(", ")}]`,
          };
        if (o instanceof Class && o.members) {
          const m = o.names.get(i);
          if (m) return m;
          throw this.err("KeyError", i);
        }
        if (o instanceof Class && o.find("__class_getitem__"))
          return this.call(o.find("__class_getitem__").classFn || o.find("__class_getitem__"), [o, i]);
        if (o instanceof Class || (typeof o === "function" && o.shown))
          throw this.err("TypeError", `type '${o.name}' is not subscriptable`);
        throw this.err("TypeError", `'${typeName(o)}' object is not subscriptable`);
      }
      /** What ** unpacks: the keys and values of a mapping. */
      pairs(v) {
        if (v instanceof Obj && v.plain instanceof D) return v.plain.list;
        if (v instanceof D) return v.list;
        if (v instanceof Obj && v.cls.find("keys"))
          return [...this.iter(this.call(v.cls.find("keys"), [v]))].map((k) => [k, this.item(v, k)]);
        throw this.err("TypeError", `'${typeName(v)}' object is not a mapping`);
      }
      dropItem(o, i) {
        if (o instanceof D) {
          if (!o.delete(i)) throw this.err("KeyError", i);
        } else if (o && o.delItem) o.delItem(i);
        else if (o instanceof Obj && o.cls.find("__delitem__")) this.call(o.cls.find("__delitem__"), [o, i]);
        else if (o instanceof Obj && o.plain !== undefined) this.dropItem(o.plain, i);
        else if (!Array.isArray(o) || o instanceof T)
          throw this.err("TypeError", `'${typeName(o)}' object doesn't support item deletion`);
        else o.splice(this.position(o, i, "assignment "), 1);
      }
      setItem(o, i, v, env) {
        this.hold();
        if (o instanceof D) return o.set(i, v);
        if (i && i.k === "slice" && Array.isArray(o) && !(o instanceof T)) {
          const [a, b, step] = this.bounds(o.length, i, env);
          const list = [...this.iter(v, () => "can only assign an iterable")];
          if (step === 1) return void o.splice(a, Math.max(0, b - a), ...list);
          const places = [];
          for (let k = a; step > 0 ? k < b : k > b; k += step) places.push(k);
          if (places.length !== list.length)
            throw this.err(
              "ValueError",
              `attempt to assign sequence of size ${list.length} to extended slice of size ${places.length}`,
            );
          places.forEach((k, n) => (o[k] = list[n]));
          return;
        }
        if (i && i.k === "slice") i = this.eval(i, env);
        if (o && o.setItem) return o.setItem(i, v);
        if (o instanceof Obj && o.cls.find("__setitem__")) return void this.call(o.cls.find("__setitem__"), [o, i, v]);
        if (o instanceof Obj && o.plain !== undefined) return this.setItem(o.plain, i, v, env);
        if (!Array.isArray(o) || o instanceof T)
          throw this.err("TypeError", `'${typeName(o)}' object does not support item assignment`);
        o[this.position(o, i, "assignment ")] = v;
      }
      bounds(n, s, env) {
        const val = (e) => {
          const v = e ? this.eval(e, env) : null;
          if (v !== null && (!isNum(v) || v instanceof F))
            throw this.err("TypeError", "slice indices must be integers or None or have an __index__ method");
          return v === null ? null : Number(v);
        };
        return this.limits(n, val(s.a), val(s.b), val(s.c));
      }
      limits(n, a, b, c) {
        const step = c ?? 1;
        const fix = (v, or) =>
          v === null || v === undefined
            ? or
            : v < 0
              ? Math.max(step < 0 ? -1 : 0, n + v)
              : Math.min(v, step < 0 ? n - 1 : n);
        return [fix(a, step < 0 ? n - 1 : 0), fix(b, step < 0 ? -1 : n), step];
      }
      slice(o, s, env, node) {
        const val = (e) => (e ? this.eval(e, env) : null);
        const i = this.builtins.slice([val(s.a), val(s.b), val(s.c)], {});
        if (node) this.at(node);
        return this.cut(o, i);
      }
      // o[a:b:step] with a slice that has been worked out
      cut(o, s) {
        if (o && o.getItem) return o.getItem(s);
        if (o instanceof Obj && o.plain !== undefined) o = o.plain;
        const all = typeof o === "string" ? [...o] : o instanceof Bytes ? [...o.v] : o instanceof Range ? [...o] : o;
        if (o instanceof D) throw this.err("TypeError", "unhashable type: 'slice'");
        if (!Array.isArray(all)) throw this.err("TypeError", `'${typeName(o)}' object is not subscriptable`);
        for (const v of [s.a, s.b, s.c])
          if (v !== null && (!isNum(v) || v instanceof F))
            throw this.err("TypeError", "slice indices must be integers or None or have an __index__ method");
        const [a, b, step] = this.limits(all.length, ...[s.a, s.b, s.c].map((v) => (v === null ? null : Number(v))));
        if (step === 0) throw this.err("ValueError", "slice step cannot be zero");
        const out = [];
        for (let i = a; step > 0 ? i < b : i > b; i += step) if (i < all.length) out.push(all[i]);
        return typeof o === "string"
          ? out.join("")
          : o instanceof Bytes
            ? new Bytes(out.join(""))
            : o instanceof T
              ? tuple(out)
              : o instanceof Range
                ? new Range(o.a + a * o.step, o.a + b * o.step, o.step * step)
                : out;
      }
      /** What a loop walks over. */
      iter(v, why) {
        if (typeof v === "string") return [...v];
        if (v instanceof D) return v.list.map(([k]) => k);
        if (v instanceof S) return v.list;
        if (v instanceof Bytes) return [...v.v].map((c) => c.charCodeAt(0));
        if (v instanceof Range || v instanceof Gen || v instanceof View) return v;
        if (Array.isArray(v)) return v;
        if (v && v.lines) return v.lines();
        if (v instanceof Class && v.members) return v.members;
        if (v instanceof Obj && v.cls.find("__iter__")) {
          const it = this.call(v.cls.find("__iter__"), [v]);
          return it instanceof Obj && it.cls.find("__next__") ? this.nexts(it) : this.iter(it);
        }
        if (v instanceof Obj && v.cls.find("__getitem__")) return this.byItem(v);
        if (v instanceof Obj && v.plain !== undefined) return this.iter(v.plain);
        if (v && typeof v === "object" && !(v instanceof Obj) && typeof v[Symbol.iterator] === "function") return v;
        throw this.err("TypeError", why ? why(typeName(v)) : `'${typeName(v)}' object is not iterable`);
      }
      // until StopIteration
      *nexts(it) {
        const f = it.cls.find("__next__");
        const depth = this.frames.length;
        for (;;) {
          let v;
          try {
            v = this.call(f, [it]);
          } catch (e) {
            if (!(e instanceof PyErr) || !e.obj.cls.is(ERRORS.StopIteration)) throw e;
            this.frames.length = depth;
            return;
          }
          yield v;
        }
      }
      *byItem(o) {
        const depth = this.frames.length;
        for (let i = 0; ; i++) {
          let v;
          try {
            v = this.call(o.cls.find("__getitem__"), [o, i]);
          } catch (e) {
            if (!(e instanceof PyErr) || !e.obj.cls.is(ERRORS.IndexError)) throw e;
            this.frames.length = depth;
            return;
          }
          yield v;
        }
      }

      /* ---------------------------------------------------------------- operators */
      truth(v) {
        if (v === null || v === undefined || v === false) return false;
        if (typeof v === "number" || typeof v === "string") return !!v;
        if (v instanceof F) return v.v !== 0;
        if (Array.isArray(v) || v instanceof Range) return v.length > 0;
        if (v instanceof D || v instanceof S) return v.m.size > 0;
        if (v instanceof Bytes) return !!v.v;
        if (v instanceof Obj) {
          const f = v.cls.find("__bool__") || v.cls.find("__len__");
          if (f) return this.truth(this.call(f, [v]));
          if (v.plain !== undefined) return this.truth(v.plain);
        }
        if (typeof v === "bigint") return true;
        if (typeof v.size === "function") return v.size() > 0;
        if (typeof v.truth === "function") return v.truth();
        return true;
      }
      equal(a, b) {
        if (a === b) return true;
        if (isNum(a) && isNum(b)) return typeof a === "bigint" || typeof b === "bigint" ? a == b : nv(a) === nv(b);
        if (a instanceof Obj && a.plain !== undefined && !a.cls.find("__eq__"))
          return this.equal(a.plain, b instanceof Obj && b.plain !== undefined ? b.plain : b);
        if (b instanceof Obj && b.plain !== undefined && !(a instanceof Obj)) return this.equal(b, a);
        if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
        if (Array.isArray(a) && Array.isArray(b))
          return a instanceof T === b instanceof T && a.length === b.length && a.every((x, i) => this.equal(x, b[i]));
        if (a instanceof D && b instanceof D)
          return a.m.size === b.m.size && a.list.every(([k, v]) => b.has(k) && this.equal(v, b.get(k)));
        if (a instanceof S && b instanceof S) return a.m.size === b.m.size && a.list.every((x) => b.has(x));
        if (a instanceof Bytes && b instanceof Bytes) return a.v === b.v;
        for (const [x, y] of [
          [a, b],
          [b, a],
        ]) {
          const f = x instanceof Obj && x.cls.find("__eq__");
          const r = f ? this.call(f, [x, y]) : NOTHING;
          if (r !== NOTHING) return this.truth(r);
        }
        return !!(a.equals && a.equals(b)) || !!(b.equals && b.equals(a));
      }
      compare(op, a, b) {
        switch (op) {
          case "==":
            return this.equal(a, b);
          case "!=":
            return !this.equal(a, b);
          case "is":
            return a === b;
          case "is not":
            return !this.compare("is", a, b);
          case "in":
            if (typeof b === "string") {
              if (typeof a !== "string")
                throw this.err("TypeError", `'in <string>' requires string as left operand, not ${typeName(a)}`);
              return b.includes(a);
            }
            if (b instanceof D || b instanceof S) return b.has(a);
            if (b && b.has && !(b instanceof Obj)) return b.has(a);
            if (b instanceof Bytes)
              return a instanceof Bytes ? b.v.includes(a.v) : b.v.includes(String.fromCharCode(a));
            if (b instanceof Obj && b.cls.find("__contains__"))
              return this.truth(this.call(b.cls.find("__contains__"), [b, a]));
            for (const x of this.iter(b, (n) => `argument of type '${n}' is not iterable`))
              if (this.equal(x, a)) return true;
            return false;
          case "not in":
            return !this.compare("in", a, b);
        }
        if (a instanceof S && b instanceof S) {
          const sub = (x, y) => x.list.every((v) => y.has(v));
          return {
            "<": sub(a, b) && a.m.size < b.m.size,
            "<=": sub(a, b),
            ">": sub(b, a) && a.m.size > b.m.size,
            ">=": sub(b, a),
          }[op];
        }
        for (const [x, y, how] of [
          [a, b, op],
          [b, a, { "<": ">", ">": "<", "<=": ">=", ">=": "<=" }[op]],
        ]) {
          const f = x instanceof Obj && x.cls.find(COMPARE[how]);
          const r = f ? this.call(f, [x, y]) : NOTHING;
          if (r !== NOTHING) return this.truth(r);
        }
        const d = this.order(a, b, op);
        if (Number.isNaN(d)) return false;
        return op === "<" ? d < 0 : op === ">" ? d > 0 : op === "<=" ? d <= 0 : d >= 0;
      }
      order(a, b, op = "<") {
        if (isNum(a) && isNum(b))
          return typeof a === "bigint" || typeof b === "bigint" ? (a < b ? -1 : a > b ? 1 : 0) : nv(a) - nv(b);
        if (a instanceof Obj && a.plain !== undefined && !a.cls.find("__lt__")) return this.order(a.plain, b, op);
        if (b instanceof Obj && b.plain !== undefined && !b.cls.find("__lt__")) return this.order(a, b.plain, op);
        if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
        if (Array.isArray(a) && Array.isArray(b) && a instanceof T === b instanceof T) {
          for (let i = 0; i < Math.min(a.length, b.length); i++)
            if (!this.equal(a[i], b[i])) return this.order(a[i], b[i], op);
          return a.length - b.length;
        }
        if (a instanceof Bytes && b instanceof Bytes) return a.v < b.v ? -1 : a.v > b.v ? 1 : 0;
        if (a && a.order && typeName(a) === typeName(b)) return a.order(b);
        const f = a instanceof Obj && a.cls.find("__lt__");
        if (f) {
          const r = this.call(f, [a, b]);
          if (r !== NOTHING) return this.truth(r) ? -1 : this.truth(this.call(f, [b, a])) ? 1 : 0;
        }
        const g = b instanceof Obj && b.cls.find("__gt__");
        if (g) {
          const r = this.call(g, [b, a]);
          if (r !== NOTHING) return this.truth(r) ? -1 : this.truth(this.call(g, [a, b])) ? 1 : 0;
        }
        throw this.err("TypeError", `'${op}' not supported between instances of '${typeName(a)}' and '${typeName(b)}'`);
      }
      binary(op, a, b, shown = op) {
        if (isNum(a) && isNum(b)) {
          const f = a instanceof F || b instanceof F;
          const x = nv(a),
            y = nv(b);
          const zero = (text) => this.err("ZeroDivisionError", text);
          if (f && !(op in { "&": 1, "|": 1, "^": 1, "<<": 1, ">>": 1, "@": 1 })) {
            if (!y && /^(\/|\/\/|%)$/.test(op))
              throw zero(
                op === "/"
                  ? "float division by zero"
                  : op === "%"
                    ? "float modulo"
                    : this.old(9)
                      ? "float divmod()"
                      : "float floor division by zero",
              );
            if (op === "//") return new F(Math.floor(x / y));
            if (op === "%") {
              const r = x % y;
              return new F(r && r < 0 !== y < 0 ? r + y : r);
            }
            if (op === "**") {
              if (!x && y < 0) throw zero("0.0 cannot be raised to a negative power");
              const r = x ** y;
              if (!Number.isFinite(r) && Number.isFinite(x) && Number.isFinite(y))
                throw this.err("OverflowError", new T(34, "Numerical result out of range"));
              return new F(r);
            }
            return new F(op === "+" ? x + y : op === "-" ? x - y : op === "*" ? x * y : x / y);
          }
          if (!f) {
            if (!y && /^(\/|\/\/|%)$/.test(op))
              throw zero(
                op === "/"
                  ? "division by zero"
                  : op === "%" && !this.old(11)
                    ? "integer modulo by zero"
                    : "integer division or modulo by zero",
              );
            if (op === "/") return new F(x / y);
            if (op === "**" && y < 0) {
              if (!x) throw zero("0.0 cannot be raised to a negative power");
              return new F(x ** y);
            }
            // plain numbers as long as the result is exact, else BigInt
            const quick =
              op === "+" ? x + y : op === "-" ? x - y : op === "*" ? x * y : op === "//" ? Math.floor(x / y) : NaN;
            if (Number.isSafeInteger(quick) && typeof a !== "bigint" && typeof b !== "bigint")
              return quick === 0 ? 0 : quick;
            const [p, q] = [BigInt(a), BigInt(b)];
            if ((op === "**" && q > 100000n) || (op === "<<" && q > 100000n)) throw new Endless();
            if ((op === "<<" || op === ">>") && q < 0n) throw this.err("ValueError", "negative shift count");
            const div = () => (p % q !== 0n && p < 0n !== q < 0n ? p / q - 1n : p / q);
            const make = {
              "+": () => p + q,
              "-": () => p - q,
              "*": () => p * q,
              "//": div,
              "%": () => p - div() * q,
              "**": () => p ** q,
              "&": () => p & q,
              "|": () => p | q,
              "^": () => p ^ q,
              "<<": () => p << q,
              ">>": () => p >> q,
            }[op];
            if (make) {
              const r = make();
              return typeof a === "boolean" && typeof b === "boolean" && /^[&|^]$/.test(op) ? !!r : small(r);
            }
          }
        }
        const own = (o, x) =>
          x instanceof Obj && x.plain !== undefined && !x.cls.find(`__${NAMES[op]}__`) ? x.plain : o;
        const [a1, b1] = [own(a, a), own(b, b)];
        if (a1 !== a || b1 !== b) return this.binary(op, a1, b1, shown);
        if (typeof a === "string") {
          if (op === "%") return this.percent(a, b);
          if (op === "+" && typeof b === "string") {
            this.take(a.length + b.length);
            return a + b;
          }
          if (op === "+") throw this.err("TypeError", `can only concatenate str (not "${typeName(b)}") to str`);
          if (op === "*" && isNum(b) && !(b instanceof F)) {
            const n = Math.max(0, nv(b));
            this.take(a.length * n);
            return a.repeat(n);
          }
        }
        const row = (v) => typeof v === "string" || Array.isArray(v) || v instanceof Bytes;
        if (op === "*" && row(b) && isNum(a) && !(a instanceof F)) return this.binary("*", b, a);
        if (op === "*" && (row(a) || row(b)) && !(b instanceof Obj) && !(row(a) && isNum(b) && !(b instanceof F)))
          throw this.err("TypeError", `can't multiply sequence by non-int of type '${typeName(row(a) ? b : a)}'`);
        if (op === "*" && a instanceof Bytes) {
          const n = Math.max(0, nv(b));
          this.take(a.v.length * n);
          return new Bytes(a.v.repeat(n));
        }
        if (Array.isArray(a)) {
          const same = (list) => (a instanceof T ? tuple(list) : list);
          if (op === "+" && Array.isArray(b) && a instanceof T === b instanceof T) return same(a.concat(b));
          if (op === "+")
            throw this.err("TypeError", `can only concatenate ${typeName(a)} (not "${typeName(b)}") to ${typeName(a)}`);
          if (op === "*" && isNum(b)) {
            const n = Math.max(0, nv(b));
            this.take(a.length * n * 8);
            const out = [];
            for (let i = 0; i < n; i++) for (const x of a) out.push(x);
            return same(out);
          }
        }
        if (a instanceof Bytes && b instanceof Bytes && op === "+") return new Bytes(a.v + b.v);
        if (a instanceof S && b instanceof S) {
          if (op === "|") return new S(this, a.list.concat(b.list));
          if (op === "&")
            return new S(
              this,
              a.list.filter((x) => b.has(x)),
            );
          if (op === "-")
            return new S(
              this,
              a.list.filter((x) => !b.has(x)),
            );
          if (op === "^") return new S(this, a.list.filter((x) => !b.has(x)).concat(b.list.filter((x) => !a.has(x))));
        }
        if (a instanceof D && b instanceof D) {
          if (op === "|") return new D(this, a.list.concat(b.list));
          if (a.kind === "Counter" && op === "+") {
            const c = Object.assign(
              new D(
                this,
                a.list.map((e) => e.slice()),
              ),
              { kind: "Counter" },
            );
            for (const [k, v] of b.list) c.set(k, (c.get(k) || 0) + v);
            return c;
          }
        }
        if (a && a.operate) {
          const r = a.operate(op, b);
          if (r !== undefined) return r;
        }
        if (b && b.reverse && !Array.isArray(b)) {
          const r = b.reverse(op, a);
          if (r !== undefined) return r;
        }
        const f = a instanceof Obj && a.cls.find(`__${NAMES[op]}__`);
        let r = f ? this.call(f, [a, b]) : NOTHING;
        const g = r === NOTHING && b instanceof Obj && b.cls.find(`__r${NAMES[op]}__`);
        if (g) r = this.call(g, [b, a]);
        if (r !== NOTHING) return r;
        // str | None
        if (op === "|" && [a, b].every((x) => x === null || x instanceof Class || (typeof x === "function" && x.shown)))
          return {
            typeName: "types.UnionType",
            repr: () => [a, b].map((x) => (x === null ? "None" : x.shown || x.name)).join(" | "),
            test: (v) => this.builtins.isinstance([v, tuple([a, b])]),
          };
        throw this.err(
          "TypeError",
          `unsupported operand type(s) for ${shown === "**" ? "** or pow()" : shown}: '${typeName(a)}' and '${typeName(b)}'`,
        );
      }

      /* ---------------------------------------------------------------- text */
      str(v) {
        if (typeof v === "string") return v;
        if (v instanceof Obj) {
          const f = v.cls.find("__str__") || v.cls.find("__repr__");
          if (f && (v.cls.find("__str__") || !v.cls.is(ERRORS.BaseException))) {
            const t = this.call(f, [v]);
            if (typeof t !== "string") throw this.err("TypeError", `__str__ returned non-string (type ${typeName(t)})`);
            return t;
          }
          return this.plainText(v);
        }
        if (v && v.text) return v.text();
        return this.repr(v);
      }
      // the text of an object without a __str__ of its own
      plainText(v) {
        if (v instanceof Obj && v.cls.is(ERRORS.BaseException)) {
          const { args } = v.attrs;
          if (!args || !args.length) return "";
          if (args.length > 1) return this.repr(args);
          return v.cls.is(ERRORS.KeyError) ? this.repr(args[0]) : this.str(args[0]);
        }
        if (v instanceof Obj && v.plain !== undefined) return this.str(v.plain);
        return this.repr(v);
      }
      repr(v) {
        if (v === null || v === undefined) return "None";
        if (typeof v === "string") return quote(v);
        if (typeof v === "boolean") return v ? "True" : "False";
        if (typeof v === "number" || typeof v === "bigint") {
          const t = String(v);
          if (t.length > 4300)
            throw this.err(
              "ValueError",
              `Exceeds the limit (4300 digits) for integer string conversion${this.old(11) ? "" : "; use sys.set_int_max_str_digits() to increase the limit"}`,
            );
          return t;
        }
        if (v instanceof F) return floatText(v.v);
        if (this.deep && this.deep.includes(v)) return v instanceof D ? "{...}" : Array.isArray(v) ? "[...]" : "...";
        if (v instanceof T || Array.isArray(v) || v instanceof D || v instanceof S) {
          const before = this.deep;
          this.deep = (before || []).concat([v]);
          try {
            return this.reprList(v);
          } finally {
            this.deep = before;
          }
        }
        if (v instanceof Bytes) {
          const t = "b" + quote(v.v).replace(/[\u0080-\u00ff]/g, (c) => "\\x" + c.charCodeAt(0).toString(16));
          return v.typeName ? `${v.typeName}(${t})` : t;
        }
        if (v instanceof Range) return `range(${v.a}, ${v.b}${v.step === 1 ? "" : ", " + v.step})`;
        if (v instanceof Class) return `<class '${v.module ? v.module + "." : v.builtin ? "" : "__main__."}${v.name}'>`;
        if (v instanceof Module) return `<module '${v.name}'${v.file ? ` from '${v.file}'` : " (built-in)"}>`;
        const id = this.address(v);
        if (v instanceof Fn) return `<function ${v.qual || v.name} at ${id}>`;
        if (v instanceof Bound)
          return v.fn instanceof Fn
            ? `<bound method ${v.fn.qual || v.fn.name} of ${this.repr(v.self)}>`
            : `<built-in method of ${typeName(v.self)} object at ${id}>`;
        if (typeof v === "function")
          return v.shown ? `<class '${v.shown}'>` : `<built-in function ${v.pyName || "function"}>`;
        if (v instanceof Obj) {
          const f = v.cls.find("__repr__");
          if (f) return this.call(f, [v]);
          if (v.cls.is(ERRORS.BaseException))
            return `${v.cls.name}(${[...(v.attrs.args || [])].map((x) => this.repr(x)).join(", ")})`;
          if (v.plain !== undefined) return this.repr(v.plain);
          return `<${v.cls.module || "__main__"}.${v.cls.qual || v.cls.name} object at ${id}>`;
        }
        if (v.repr) return v.repr();
        if (v instanceof Gen) {
          const n = v.fn ? v.fn.qual || v.fn.name : v.typeName === "generator" ? "<genexpr>" : null;
          return n ? `<generator object ${n} at ${id}>` : `<${v.typeName} object at ${id}>`;
        }
        return `<${typeName(v)} object at ${id}>`;
      }
      address(v) {
        return "0x7f" + IG.util.hex("py" + (v.uid || (v.uid = ++uid)), 10);
      }
      reprList(v) {
        const all = (list) => [...list].map((x) => this.repr(x)).join(", ");
        if (v instanceof T && v.names)
          return `${v.typeName}(${v.names.map((n, i) => `${n}=${this.repr(v[i])}`).join(", ")})`;
        if (v instanceof T) return v.length === 1 ? `(${all(v)},)` : `(${all(v)})`;
        if (Array.isArray(v)) return `[${all(v)}]`;
        if (v instanceof D) {
          const list = v.kind === "Counter" ? METHODS.dict.most_common(v, [undefined]) : v.list;
          const inner = `{${list.map(([k, x]) => `${this.repr(k)}: ${this.repr(x)}`).join(", ")}}`;
          if (v.kind === "defaultdict") return `defaultdict(${this.repr(v.missing)}, ${inner})`;
          if (v.kind === "OrderedDict" && this.old(12))
            return `OrderedDict(${v.m.size ? `[${v.list.map((e) => this.repr(tuple(e))).join(", ")}]` : ""})`;
          return v.kind ? `${v.kind}(${v.m.size ? inner : ""})` : inner;
        }
        if (v.frozen) return `frozenset(${v.m.size ? `{${all(v.list)}}` : ""})`;
        return v.m.size ? `{${all(v.list)}}` : "set()";
      }
      format(v, spec) {
        const own = v instanceof Obj && v.cls.find("__format__");
        if (own) return this.call(own, [v, spec]);
        if (!spec) return this.str(v);
        if (v && v.format) return v.format(spec);
        if (v instanceof Obj && v.plain !== undefined) return this.format(v.plain, spec);
        if (v === null || Array.isArray(v) || v instanceof D || v instanceof S || v instanceof Obj)
          throw this.err("TypeError", `unsupported format string passed to ${typeName(v)}.__format__`);
        const m = /^(?:(.)?([<>=^]))?([-+ ])?(#)?(0)?(\d+)?([,_])?(?:\.(\d+))?([bcdeEfFgGnosxX%])?$/su.exec(spec);
        if (!m)
          throw this.err(
            "ValueError",
            this.old(10) || (this.old(11) && !/\d$/.test(this.o.version))
              ? "Invalid format specifier"
              : this.old(11)
                ? "Invalid format specifier"
                : `Invalid format specifier '${spec}' for object of type '${typeName(v)}'`,
          );
        const [, fill, align, sign, alt, zero, width, group, digits, type] = m;
        let t;
        let numeric = false;
        if (isNum(v) && !(typeof v === "boolean" && !type)) {
          numeric = true;
          const x = nv(v);
          const a = Math.abs(x);
          const whole = typeof v === "bigint" ? (v < 0n ? -v : v) : a;
          const kind = type || (v instanceof F ? (digits ? "g" : "r") : "d");
          if (/[dn]/.test(kind) && v instanceof F)
            throw this.err("ValueError", `Unknown format code '${kind}' for object of type 'float'`);
          const p = digits === undefined ? 6 : Number(digits);
          if (!Number.isFinite(a)) t = floatText(a) + (kind === "%" ? "%" : "");
          else if (kind === "f" || kind === "F") t = fixed(a, p);
          else if (kind === "%") t = fixed(a * 100, p) + "%";
          else if (kind === "e" || kind === "E") t = a.toExponential(p).replace(/e([+-])(\d)$/, "e$10$2");
          else if (kind === "g" || kind === "G") {
            const exp = a ? Math.floor(Math.log10(a)) : 0;
            t =
              exp < -4 || exp >= (p || 1)
                ? a
                    .toExponential(Math.max(0, (p || 1) - 1))
                    .replace(/\.?0+e/, "e")
                    .replace(/e([+-])(\d)$/, "e$10$2")
                : plainNumber(Number(a.toPrecision(p || 1)));
            if (!type && v instanceof F && !/[.e]/.test(t)) t += ".0";
          } else if (kind === "x") t = (alt ? "0x" : "") + whole.toString(16);
          else if (kind === "X") t = (alt ? "0X" : "") + whole.toString(16).toUpperCase();
          else if (kind === "b") t = (alt ? "0b" : "") + whole.toString(2);
          else if (kind === "o") t = (alt ? "0o" : "") + whole.toString(8);
          else if (kind === "c") return this.format(String.fromCodePoint(x), spec.slice(0, -1));
          else if (kind === "r") t = floatText(a);
          else t = String(whole);
          if (group) t = t.replace(/^\d+/, (d) => d.replace(/\B(?=(\d{3})+$)/g, group));
          const s = x < 0 || Object.is(x, -0) ? "-" : sign === "+" ? "+" : sign === " " ? " " : "";
          if ((zero && !align) || align === "=")
            return s + t.padStart(Number(width || 0) - s.length, fill || (zero ? "0" : " "));
          t = s + t;
        } else {
          t = this.str(v);
          if (type && type !== "s")
            throw this.err("ValueError", `Unknown format code '${type}' for object of type '${typeName(v)}'`);
          if (sign) throw this.err("ValueError", "Sign not allowed in string format specifier");
          if (align === "=") throw this.err("ValueError", "'=' alignment not allowed in string format specifier");
          if (digits !== undefined) t = [...t].slice(0, Number(digits)).join("");
        }
        const w = Number(width || 0);
        const pad = Math.max(0, w - [...t].length);
        const f = fill || (zero ? "0" : " ");
        const how = align || (numeric ? ">" : "<");
        if (how === "^") return f.repeat(Math.floor(pad / 2)) + t + f.repeat(Math.ceil(pad / 2));
        return how === ">" ? f.repeat(pad) + t : t + f.repeat(pad);
      }
      // "%s is %d years" % (name, age)
      percent(text, args) {
        const list = args instanceof T ? args : [args];
        let n = 0;
        const out = text.replace(
          /%(?:\((\w+)\))?([-+ 0#]*)(\*|\d+)?(?:\.(\d+))?([diouxXeEfFgGcrsa%])/g,
          (m, key, flags, width, digits, type) => {
            if (type === "%") return "%";
            if (!key && n >= list.length) throw this.err("TypeError", "not enough arguments for format string");
            const v = key ? this.item(args, key) : list[n++];
            if (width === "*") {
              const w = v;
              return this.percent(`%${flags}${nv(w)}${digits ? "." + digits : ""}${type}`, tuple([list[n++]]));
            }
            if (type === "c") return typeof v === "string" ? v : String.fromCodePoint(nv(v));
            if (/[sra]/.test(type)) {
              let t = type === "s" ? this.str(v) : this.repr(v);
              if (digits) t = t.slice(0, Number(digits));
              return flags.includes("-") ? t.padEnd(Number(width || 0)) : t.padStart(Number(width || 0));
            }
            if (!isNum(v))
              throw this.err("TypeError", `%${type} format: a real number is required, not ${typeName(v)}`);
            const kind = /[diu]/.test(type) ? "d" : type;
            if (/[xXo]/.test(kind) && v instanceof F)
              throw this.err("TypeError", `%${type} format: an integer is required, not float`);
            const x = kind === "d" ? (typeof v === "bigint" ? v : Math.trunc(nv(v))) : v;
            return this.format(
              x,
              `${flags.includes("-") ? "<" : ""}${flags.includes("+") ? "+" : ""}${flags.includes("0") && !flags.includes("-") ? "0" : ""}${width || ""}${digits ? "." + digits : ""}${kind}`,
            );
          },
        );
        if (
          !(args instanceof D) &&
          n < list.length &&
          !(
            n === 0 &&
            !(args instanceof T) &&
            typeof args === "object" &&
            args !== null &&
            !Array.isArray(args) &&
            !isNum(args)
          )
        )
          throw this.err("TypeError", "not all arguments converted during string formatting");
        return out;
      }

      /* ---------------------------------------------------------------- modules */
      load(name) {
        const m = this.tryLoad(name);
        if (m) return m;
        const top = name.split(".")[0];
        if (name !== top && this.tryLoad(top))
          throw this.err("ModuleNotFoundError", `No module named '${name}'`, { name });
        throw this.err("ModuleNotFoundError", `No module named '${top}'`, { name: top });
      }
      tryLoad(name) {
        if (name in this.loaded) return this.loaded[name];
        const make = Object.prototype.hasOwnProperty.call(this.library, name) && this.library[name];
        if (make) {
          const m = make();
          return (this.loaded[name] = m === null ? null : m);
        }
        const own = this.o.find && this.o.find(name);
        if (!own) return null;
        const m = (this.loaded[name] = Object.assign(new Module(name), { file: own.file }));
        const env = new Env(null, "module");
        env.v.set("__name__", name);
        env.v.set("__file__", own.file);
        this.sources[own.file] = own.code.split("\n");
        this.frames.push({ file: own.file, name: "<module>", line: 1 });
        this.body(parse(own.code), env);
        this.frames.pop();
        for (const [k, v] of env.v) m.attrs[k] = v;
        return m;
      }
    }
  );
  // class Color(Enum): RED = 1
  function enumOf(py, cls) {
    const like = cls.mro.find((c) => c.plain);
    const has = (n) => cls.mro.some((c) => n in c.attrs);
    const members = [];
    const names = new Map();
    let last = 0;
    for (const [k, v] of Object.entries(cls.attrs)) {
      if (k.startsWith("_") || v instanceof Fn || typeof v === "function") continue;
      if (v && (v.property || v.staticFn || v.classFn || v.cached)) continue;
      const own = v && v.auto && cls.attrs._generate_next_value_;
      let value = own
        ? py.call(own.staticFn || own, [k, 1, members.length, members.map((m) => m.attrs.value)])
        : v && v.auto
          ? like && like.plain === py.builtins.str
            ? k.toLowerCase()
            : cls.flags
              ? 2 ** members.length
              : last + 1
          : v;
      if (typeof value === "number") last = value;
      const twin = members.find((m) => py.equal(m.attrs.value, value));
      if (twin) {
        cls.attrs[k] = twin; // another name of the same member
        names.set(k, twin);
        continue;
      }
      const m = new Obj(cls);
      if (like) m.plain = value instanceof T ? py.call(like.plain, [...value]) : value;
      const init = cls.find("__init__");
      Object.assign(m.attrs, { _name_: k, _value_: value, name: k, value });
      if (init) {
        py.call(init, [m, ...(value instanceof T ? value : [value])]);
        value = m.attrs._value_;
        m.attrs.value = value;
      }
      members.push((cls.attrs[k] = m));
      names.set(k, m);
    }
    cls.members = members;
    cls.names = names;
    cls.make = ([v]) => {
      const m = members.find((x) => x === v || py.equal(x.attrs.value, v));
      if (m) return m;
      const missing = cls.find("_missing_");
      const other = missing && py.call(missing.classFn || missing, [cls, v]);
      if (other) return other;
      throw py.err("ValueError", `${py.repr(v)} is not a valid ${cls.qual || cls.name}`);
    };
    const show = (f) => Object.assign(f, { method: true });
    const short = !!like && cls.mro.some((c) => /^(IntEnum|StrEnum|IntFlag)$/.test(c.name)) && !py.old(11);
    if (!has("__str__") || cls.find("__str__").made)
      cls.attrs.__str__ = Object.assign(
        show(([m]) => (short ? py.str(m.attrs.value) : `${cls.name}.${m.attrs.name}`)),
        { made: true },
      );
    if (!has("__repr__") || cls.find("__repr__").made)
      cls.attrs.__repr__ = Object.assign(
        show(([m]) => `<${cls.name}.${m.attrs.name}: ${py.repr(m.attrs.value)}>`),
        { made: true },
      );
    // f"{Color.RED}": until 3.11 the value of a member that is also a str or an int
    if (!has("__format__") || cls.find("__format__").made)
      cls.attrs.__format__ = Object.assign(
        show(([m, spec]) => py.format(like && (short || py.old(12)) ? m.plain : py.str(m), spec)),
        { made: true },
      );
  }
  /** What a generator, map() or zip() gives, one value after the other and each of them once. */
  const Gen = /** @type {any} */ (
    class Gen {
      constructor(source, name = "generator") {
        this.source = typeof source[Symbol.iterator] === "function" ? source[Symbol.iterator]() : source;
        this.typeName = name;
        this.done = false;
      }
      next(v) {
        if (this.done) return { done: true, value: undefined };
        const r = this.run("next", v);
        if (r.done) this.done = true;
        return r;
      }
      run(how, v) {
        try {
          return this.source[how](v);
        } catch (e) {
          this.done = true;
          throw e;
        }
      }
      *[Symbol.iterator]() {
        for (;;) {
          const r = this.next();
          if (r.done) return;
          yield r.value;
        }
      }
    }
  );
  // a number to p places; a tie goes to the even digit, as in Python
  function fixed(x, p) {
    if (x >= 1e21) return BigInt(x).toString() + (p ? "." + "0".repeat(p) : "");
    const t = x.toFixed(p);
    const more = x.toFixed(Math.min(100, p + 25));
    const rest = p ? more.slice(more.indexOf(".") + 1 + p) : more.slice(more.indexOf(".") + 1);
    if (!/^50*$/.test(rest)) return t;
    const down = p ? more.slice(0, more.indexOf(".") + 1 + p) : more.slice(0, more.indexOf("."));
    return Number(down.slice(-1)) % 2 ? t : down;
  }
  const plainNumber = (x) => (x !== 0 && Math.abs(x) < 1e-6 ? x.toFixed(20).replace(/0+$/, "") : String(x));

  /* ================================================================ built-in functions and methods */
  const METHODS = {
    str: {
      upper: (s) => s.toUpperCase(),
      lower: (s) => s.toLowerCase(),
      casefold: (s) => s.toLowerCase(),
      title: (s) => s.toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (m, a, b) => a + b.toUpperCase()),
      capitalize: (s) => s.slice(0, 1).toUpperCase() + s.slice(1).toLowerCase(),
      translate: (s, [t], kw, py) =>
        [...s]
          .map((c) => {
            const v = t.get(c.codePointAt(0));
            return v === undefined ? c : v === null ? "" : typeof v === "string" ? v : String.fromCodePoint(nv(v));
          })
          .join(""),
      format_map: (s, [d], kw, py) => METHODS.str.format(s, [], Object.fromEntries(d.list), py),
      isascii: (s) => /^[\u0000-\u007f]*$/.test(s),
      isprintable: (s) => !/[\u0000-\u001f\u007f-\u009f]/.test(s),
      istitle: (s) => s === METHODS.str.title(s) && s !== s.toLowerCase(),
      rindex: (s, [x], kw, py) => {
        if (!s.includes(x)) throw py.err("ValueError", "substring not found");
        return s.lastIndexOf(x);
      },
      swapcase: (s) => [...s].map((c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase())).join(""),
      strip: (s, [c]) => strip(s, c, 3),
      lstrip: (s, [c]) => strip(s, c, 1),
      rstrip: (s, [c]) => strip(s, c, 2),
      split: (s, [sep = null, max = -1], kw, py) => {
        if ((kw.sep ?? sep) === "") throw py.err("ValueError", "empty separator");
        return split(s, kw.sep !== undefined ? kw.sep : sep, kw.maxsplit ?? max);
      },
      rsplit: (s, [sep = null, max = -1], kw) => {
        const all = split(s, sep, -1);
        const n = kw.maxsplit ?? max;
        return n < 0 || all.length <= n + 1
          ? all
          : [all.slice(0, all.length - n).join(sep === null ? " " : sep)].concat(all.slice(all.length - n));
      },
      splitlines: (s, [keep], kw) =>
        (s.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) || []).map((l) =>
          keep || kw.keepends ? l : l.replace(/\r\n$|[\r\n]$/, ""),
        ),
      join: (s, [list], kw, py) => {
        const all = [...py.iter(list, () => "can only join an iterable")];
        const i = all.findIndex((x) => typeof x !== "string");
        if (i >= 0) throw py.err("TypeError", `sequence item ${i}: expected str instance, ${typeName(all[i])} found`);
        return all.join(s);
      },
      replace: (s, [a, b, n = -1], kw, py) => {
        for (const [i, x] of [a, b].entries())
          if (typeof x !== "string")
            throw py.err(
              "TypeError",
              `replace() argument ${i + 1} must be str, not ${typeName(x === undefined ? null : x)}`,
            );
        if (n < 0) return s.split(a).join(b);
        const parts = s.split(a);
        return parts.length <= n + 1 ? parts.join(b) : parts.slice(0, n + 1).join(b) + a + parts.slice(n + 1).join(a);
      },
      startswith: (s, [x, at = 0], kw, py) => ends(s, x, "startswith", py, (y) => s.startsWith(y, at)),
      endswith: (s, [x], kw, py) => ends(s, x, "endswith", py, (y) => s.endsWith(y)),
      find: (s, [x, at = 0, to]) => (to === undefined ? s : s.slice(0, to)).indexOf(x, at < 0 ? s.length + at : at),
      rfind: (s, [x]) => s.lastIndexOf(x),
      index: (s, [x, at = 0], kw, py) => {
        if (s.indexOf(x, at) < 0) throw py.err("ValueError", "substring not found");
        return s.indexOf(x, at);
      },
      count: (s, [x]) => (x === "" ? [...s].length + 1 : s.split(x).length - 1),
      format: (s, args, kw, py) => {
        let n = 0;
        return s.replace(
          /\{\{|\}\}|\{([^{}:!]*)(?:!([rsa]))?(?::((?:[^{}]|\{[^{}]*\})*))?\}/g,
          (m, name, conv, spec) => {
            if (m === "{{") return "{";
            if (m === "}}") return "}";
            const [, first, rest] = /^([^.[]*)(.*)$/.exec(name);
            let v = first === "" || /^\d+$/.test(first) ? args[first === "" ? n++ : Number(first)] : kw[first];
            if (v === undefined)
              throw first === "" || /^\d+$/.test(first)
                ? py.err("IndexError", `Replacement index ${first || n - 1} out of range for positional args tuple`)
                : py.err("KeyError", first);
            for (const [, attr, key] of rest.matchAll(/\.(\w+)|\[([^\]]*)\]/g))
              v = attr ? py.attr(v, attr) : py.item(v, /^\d+$/.test(key) ? Number(key) : key);
            if (conv) v = conv === "r" ? py.repr(v) : py.str(v);
            return py.format(
              v,
              (spec || "").replace(/\{(\w*)\}/g, (x, k) =>
                py.str(k === "" ? args[n++] : k in kw ? kw[k] : args[Number(k)]),
              ),
            );
          },
        );
      },
      zfill: (s, [n]) => (/^[-+]/.test(s) ? s[0] + s.slice(1).padStart(n - 1, "0") : s.padStart(n, "0")),
      ljust: (s, [n, c = " "]) => s + c.repeat(Math.max(0, n - [...s].length)),
      rjust: (s, [n, c = " "]) => c.repeat(Math.max(0, n - [...s].length)) + s,
      center: (s, [n, c = " "]) => {
        const pad = Math.max(0, n - [...s].length);
        const left = Math.floor(pad / 2) + (pad & n & 1);
        return c.repeat(left) + s + c.repeat(pad - left);
      },
      isdigit: (s) => /^\d+$/.test(s),
      isnumeric: (s) => /^\d+$/.test(s),
      isdecimal: (s) => /^\d+$/.test(s),
      isalpha: (s) => /^\p{L}+$/u.test(s),
      isalnum: (s) => /^[\p{L}\p{N}]+$/u.test(s),
      isspace: (s) => /^\s+$/.test(s),
      __len__: (s) => [...s].length,
      __contains__: (s, [x]) => s.includes(x),
      isupper: (s) => s !== s.toLowerCase() && s === s.toUpperCase(),
      islower: (s) => s !== s.toUpperCase() && s === s.toLowerCase(),
      isidentifier: (s) => /^[\p{L}_][\p{L}\p{N}_]*$/u.test(s),
      encode: (s) => new Bytes(unescapeUri(encodeURIComponent(s))),
      partition: (s, [x]) =>
        s.includes(x) ? tuple([s.slice(0, s.indexOf(x)), x, s.slice(s.indexOf(x) + x.length)]) : tuple([s, "", ""]),
      rpartition: (s, [x]) =>
        s.includes(x)
          ? tuple([s.slice(0, s.lastIndexOf(x)), x, s.slice(s.lastIndexOf(x) + x.length)])
          : tuple(["", "", s]),
      removeprefix: (s, [x]) => (s.startsWith(x) ? s.slice(x.length) : s),
      removesuffix: (s, [x]) => (x && s.endsWith(x) ? s.slice(0, -x.length) : s),
      expandtabs: (s, [n = 8]) => s.replace(/([^\t\n]*)\t/g, (m, a) => a.padEnd(Math.floor(a.length / n) * n + n)),
    },
    list: {
      append: (l, [x], kw, py) => {
        py.hold();
        l.push(x);
      },
      extend: (l, [x], kw, py) => {
        const more = py.iter(x);
        py.hold();
        for (const y of more) l.push(y);
      },
      insert: (l, [i, x]) => void l.splice(i < 0 ? Math.max(0, l.length + i) : i, 0, x),
      remove: (l, [x], kw, py) => {
        const i = l.findIndex((y) => py.equal(x, y));
        if (i < 0) throw py.err("ValueError", "list.remove(x): x not in list");
        l.splice(i, 1);
      },
      pop: (l, [i = -1], kw, py) => {
        if (!l.length) throw py.err("IndexError", "pop from empty list");
        return l.splice(py.position(l, i, "pop "), 1)[0];
      },
      clear: (l) => void (l.length = 0),
      copy: (l) => l.slice(),
      reverse: (l) => void l.reverse(),
      sort: (l, args, kw, py) => sorted(py, l.slice(), kw).forEach((x, i) => (l[i] = x)),
      __len__: (l) => l.length,
      __getitem__: (l, [i], kw, py) => py.item(l, i),
      __contains__: (l, [x], kw, py) => py.compare("in", x, l),
      index: (l, [x], kw, py) => {
        const i = l.findIndex((y) => py.equal(x, y));
        if (i < 0)
          throw py.err(
            "ValueError",
            l instanceof T ? "tuple.index(x): x not in tuple" : `${py.repr(x)} is not in list`,
          );
        return i;
      },
      count: (l, [x], kw, py) => l.filter((y) => py.equal(x, y)).length,
    },
    dict: {
      get: (d, [k, or = null]) => {
        const v = d.get(k);
        return v === undefined ? or : v;
      },
      keys: (d) => new View(d, "keys"),
      values: (d) => new View(d, "values"),
      items: (d) => new View(d, "items"),
      __len__: (d) => d.m.size,
      __contains__: (d, [k]) => d.has(k),
      __getitem__: (d, [k], kw, py) => py.item(d, k),
      move_to_end: (d, [k], kw) => {
        const v = d.get(k);
        const rest = d.list.filter(([x]) => !d.py.equal(x, k));
        d.m.clear();
        for (const [a, b] of kw.last === false ? [[k, v]].concat(rest) : rest.concat([[k, v]])) d.set(a, b);
      },
      elements: (d) =>
        new Gen(
          d.list.flatMap(([k, n]) => Array(Math.max(0, nv(n))).fill(k)),
          "itertools.chain",
        ),
      total: (d, a, kw, py) => d.list.reduce((s, [, v]) => py.binary("+", s, v), 0),
      subtract: (d, [o], kw, py) => {
        for (const [k, n] of o instanceof D ? o.list : [...py.iter(o)].map((x) => [x, 1]))
          d.set(k, py.binary("-", d.get(k) || 0, n));
      },
      pop: (d, [k, or], kw, py) => {
        const v = d.get(k);
        if (v === undefined) {
          if (or !== undefined) return or;
          throw py.err("KeyError", k);
        }
        d.delete(k);
        return v;
      },
      popitem: (d, a, kw, py) => {
        const last = d.list.pop();
        if (!last) throw py.err("KeyError", "popitem(): dictionary is empty");
        d.delete(last[0]);
        return tuple(last);
      },
      update: (d, [o], kw, py) => {
        if (d.kind === "Counter") {
          for (const [x, n] of o instanceof D ? o.list : [...py.iter(o || [])].map((y) => [y, 1]))
            d.set(x, py.binary("+", d.get(x) || 0, n));
        } else if (o) for (const [k, v] of o instanceof D ? o.list : py.iter(o)) d.set(k, v);
        for (const [k, v] of Object.entries(kw)) d.set(k, v);
        return null;
      },
      setdefault: (d, [k, v = null]) => {
        if (!d.has(k)) d.set(k, v);
        return d.get(k);
      },
      copy: (d, a, kw, py) => Object.assign(new D(py, d.list), d.kind ? { kind: d.kind, missing: d.missing } : {}),
      clear: (d) => void d.m.clear(),
      most_common: (d, [n]) => {
        const all = d.list.map((e, i) => [e, i]).sort((a, b) => nv(b[0][1]) - nv(a[0][1]) || a[1] - b[1]);
        return all.slice(0, n === undefined || n === null ? undefined : n).map(([e]) => tuple(e));
      },
    },
    set: {
      add: (s, [x]) => void s.add(x),
      remove: (s, [x], kw, py) => {
        if (!s.has(x)) throw py.err("KeyError", x);
        s.m.delete(keyOf(x, py));
      },
      discard: (s, [x], kw, py) => void s.m.delete(keyOf(x, py)),
      pop: (s, a, kw, py) => {
        if (!s.m.size) throw py.err("KeyError", "pop from an empty set");
        const x = s.list[0];
        s.m.delete(keyOf(x, py));
        return x;
      },
      update: (s, lists, kw, py) => void lists.forEach((l) => [...py.iter(l)].forEach((x) => s.add(x))),
      union: (s, lists, kw, py) =>
        new S(
          py,
          lists.reduce((a, l) => a.concat([...py.iter(l)]), s.list),
        ),
      isdisjoint: (s, [l], kw, py) => ![...py.iter(l)].some((x) => s.has(x)),
      intersection_update: (s, [l], kw, py) => {
        const keep = new S(py, py.iter(l));
        for (const x of s.list) if (!keep.has(x)) s.m.delete(keyOf(x, py));
      },
      difference_update: (s, [l], kw, py) => {
        for (const x of py.iter(l)) s.m.delete(keyOf(x, py));
      },
      intersection: (s, [l], kw, py) => py.binary("&", s, new S(py, py.iter(l))),
      difference: (s, [l], kw, py) => py.binary("-", s, new S(py, py.iter(l))),
      symmetric_difference: (s, [l], kw, py) => py.binary("^", s, new S(py, py.iter(l))),
      issubset: (s, [l], kw, py) => py.compare("<=", s, new S(py, py.iter(l))),
      issuperset: (s, [l], kw, py) => py.compare(">=", s, new S(py, py.iter(l))),
      copy: (s, a, kw, py) => new S(py, s.list),
      clear: (s) => void s.m.clear(),
    },
    bytes: {
      decode: (b, a, kw, py) => {
        try {
          return decodeURIComponent([...b.v].map((c) => "%" + c.charCodeAt(0).toString(16).padStart(2, "0")).join(""));
        } catch (e) {
          throw py.err("UnicodeDecodeError", "'utf-8' codec can't decode byte: invalid start byte");
        }
      },
      hex: (b) => [...b.v].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join(""),
      strip: (b) => new Bytes(b.v.trim()),
      split: (b, [x]) => split(b.v, x ? x.v : null, -1).map((y) => new Bytes(y)),
      startswith: (b, [x]) => b.v.startsWith(x.v),
      endswith: (b, [x]) => b.v.endsWith(x.v),
      join: (b, [l], kw, py) => new Bytes([...py.iter(l)].map((x) => x.v).join(b.v)),
      replace: (b, [x, y]) => new Bytes(b.v.split(x.v).join(y.v)),
      find: (b, [x]) => b.v.indexOf(x.v),
      upper: (b) => new Bytes(b.v.toUpperCase()),
      lower: (b) => new Bytes(b.v.toLowerCase()),
      extend: (b, [x], kw, py) => void (b.v += new Bytes(String.fromCharCode(...py.iter(x))).v),
      append: (b, [x]) => void (b.v += String.fromCharCode(x)),
    },
    int: {
      bit_length: (n) => (n ? (BigInt(n) < 0n ? -BigInt(n) : BigInt(n)).toString(2).length : 0),
      bit_count: (n) => (BigInt(n) < 0n ? -BigInt(n) : BigInt(n)).toString(2).replace(/0/g, "").length,
      to_bytes: (n, [len = 1, order = "big"], kw) => {
        const hex = BigInt(n)
          .toString(16)
          .padStart((kw.length || len) * 2, "0");
        const list = hex.match(/../g).map((h) => String.fromCharCode(parseInt(h, 16)));
        return new Bytes(((kw.byteorder || order) === "little" ? list.reverse() : list).join(""));
      },
      is_integer: () => true,
      conjugate: (n) => n,
      __str__: (n) => String(n),
      __add__: (n, [m], kw, py) => py.binary("+", n, m),
    },
    float: {
      is_integer: (n) => Number.isInteger(n.v),
      as_integer_ratio: (n) => {
        let d = 1;
        let x = n.v;
        while (!Number.isInteger(x) && d < 2 ** 52) ((x *= 2), (d *= 2));
        return tuple([x, d]);
      },
    },
    generator: {
      __next__: (g, a, kw, py) => py.builtins.next([g]),
      __iter__: (g) => g,
      send: (g, [v], kw, py) => {
        const r = g.next(v);
        if (r.done) throw py.err("StopIteration", r.value === null ? undefined : r.value);
        return r.value;
      },
      throw: (g, [x, y], kw, py) => {
        const o = x instanceof Class ? py.call(x, y === undefined ? [] : [y]) : x;
        const r = g.run(
          "throw",
          Object.assign(
            new PyErr(
              o,
              py.frames.map((f) => Object.assign({}, f)),
            ),
            {},
          ),
        );
        if (r.done) throw py.err("StopIteration");
        return r.value;
      },
      close: (g, a, kw, py) => {
        if (g.done || !g.source.throw || !g.fn) return void (g.done = true);
        try {
          g.run("throw", new PyErr(new Obj(ERRORS.GeneratorExit, { args: tuple([]) }), []));
        } catch (e) {
          if (!(e instanceof PyErr) || !(e.obj.cls.is(ERRORS.GeneratorExit) || e.obj.cls.is(ERRORS.StopIteration)))
            throw e;
        }
        g.done = true;
      },
    },
  };
  const ends = (s, x, name, py, test) => {
    const all = x instanceof T ? [...x] : [x];
    const no = all.find((y) => typeof y !== "string");
    if (no !== undefined)
      throw py.err("TypeError", `${name} first arg must be str or a tuple of str, not ${typeName(no)}`);
    return all.some(test);
  };
  METHODS.tuple = { index: METHODS.list.index, count: METHODS.list.count, __len__: METHODS.list.__len__ };
  METHODS.set.__len__ = (s) => s.m.size;
  METHODS.set.__contains__ = (s, [x]) => s.has(x);
  METHODS.bytearray = METHODS.bytes;
  const unescapeUri = (s) => s.replace(/%([0-9A-F]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
  function strip(s, chars, side) {
    const set = chars === undefined || chars === null ? null : new Set(chars);
    const off = (c) => (set ? set.has(c) : /\s/.test(c));
    let a = 0,
      b = s.length;
    if (side & 1) while (a < b && off(s[a])) a++;
    if (side & 2) while (b > a && off(s[b - 1])) b--;
    return s.slice(a, b);
  }
  function split(s, sep, max) {
    if (sep === null || sep === undefined) {
      const all = s.trim() ? s.trim().split(/\s+/) : [];
      if (max < 0 || all.length <= max + 1) return all;
      let rest = s.replace(/^\s+/, "");
      for (let i = 0; i < max; i++) rest = rest.replace(/^\S+\s+/, "");
      return all.slice(0, max).concat(rest);
    }
    const all = s.split(sep);
    return max < 0 || all.length <= max + 1 ? all : all.slice(0, max).concat(all.slice(max).join(sep));
  }
  function sorted(py, list, kw) {
    const key = kw.key ? (x) => py.call(kw.key, [x]) : (x) => x;
    const rows = list.map((x, i) => [key(x), i, x]);
    const down = kw.reverse && py.truth(kw.reverse) ? -1 : 1;
    // Python compares the later value with the earlier one: the order of the types in the message
    for (let i = 1; i < rows.length; i++)
      if (typeName(rows[i][0]) !== typeName(rows[i - 1][0])) py.order(rows[i][0], rows[i - 1][0]);
    rows.sort((a, b) => down * py.order(a[0], b[0]) || a[1] - b[1]);
    return rows.map((r) => r[2]);
  }
  Py.prototype.method = function (o, name) {
    if (o === null || o === undefined)
      return name === "__class__" ? this.builtins.type([o]) : name === "__doc__" ? null : undefined;
    const list = METHODS[kindOf(o)];
    const f = list && Object.prototype.hasOwnProperty.call(list, name) && list[name];
    if (f && !(o instanceof D && !o.kind && /^(most_common|elements|total|subtract|move_to_end)$/.test(name)))
      return Object.assign((args, kw) => f(o, args, kw, this), { pyName: name });
    if (name === "__class__") return this.builtins.type([o]);
    if (name === "__doc__") return null;
    if (name === "__iter__" && (Array.isArray(o) || o instanceof D || o instanceof S || typeof o === "string"))
      return () => this.builtins.iter([o]);
    if (/^__(str|repr)__$/.test(name) && typeof o !== "function")
      return () => (name === "__str__" ? this.str(o) : this.repr(o));
    // what a class that is built on str, list or dict asks its super() for
    const own = /^__(\w+)__$/.exec(name);
    const op = own && typeof o !== "function" && Object.keys(NAMES).find((k) => NAMES[k] === own[1]);
    if (op) return ([x]) => this.binary(op, o, x);
    const sign = own && Object.keys(COMPARE).find((k) => COMPARE[k] === name);
    if (sign && typeof o !== "function") return ([x]) => this.compare(sign, o, x);
    const holds = typeof o === "string" || Array.isArray(o) || o instanceof D || o instanceof S || o instanceof Bytes;
    if (holds)
      switch (name) {
        case "__len__":
          return () => this.builtins.len([o]);
        case "__contains__":
          return ([x]) => this.compare("in", x, o);
        case "__getitem__":
          return ([i]) => (i && i.typeName === "slice" ? this.cut(o, i) : this.item(o, i));
        case "__setitem__":
          return typeof o === "string" || o instanceof T || o instanceof S
            ? undefined
            : ([i, v]) => void this.setItem(o, i, v);
        case "__delitem__":
          return typeof o === "string" || o instanceof T || o instanceof S
            ? undefined
            : ([i]) => void this.dropItem(o, i);
      }
    if (isNum(o)) {
      if (name === "__int__") return () => this.builtins.int([o]);
      if (name === "__float__") return () => this.builtins.float([o]);
      if (name === "__bool__") return () => this.truth(o);
      if (name === "real" || name === "numerator") return o;
      if (name === "imag") return o instanceof F ? new F(0) : 0;
      if (name === "denominator") return 1;
    }
    return undefined;
  };

  function builtins(py) {
    const need = (v, what) => {
      if (!isNum(v)) throw py.err("TypeError", what(typeName(v)));
      return nv(v);
    };
    const toInt = (/** @type {any} */ v = 0, base = 10) => {
      if (v instanceof F) {
        if (Number.isNaN(v.v)) throw py.err("ValueError", "cannot convert float NaN to integer");
        if (!Number.isFinite(v.v)) throw py.err("OverflowError", "cannot convert float infinity to integer");
        return small(BigInt(Math.trunc(v.v)));
      }
      if (typeof v === "bigint") return v;
      if (isNum(v)) return Number(v);
      if (v instanceof Obj) {
        const f = v.cls.find("__int__") || v.cls.find("__index__");
        if (f) return py.call(f, [v]);
        if (v.plain !== undefined) return toInt(v.plain, base);
      }
      if (v instanceof Bytes) return toInt(v.v, base);
      if (typeof v !== "string")
        throw py.err(
          "TypeError",
          `int() argument must be a string, a bytes-like object or a real number, not '${typeName(v)}'`,
        );
      const t = v
        .trim()
        .replace(/_/g, "")
        .toLowerCase()
        .replace(base === 16 ? /^0x/ : base === 2 ? /^0b/ : base === 8 ? /^0o/ : /(?!)/, "");
      const digits = "0123456789abcdefghijklmnopqrstuvwxyz".slice(0, base);
      if (!new RegExp(`^[-+]?[${digits}]+$`).test(t))
        throw py.err("ValueError", `invalid literal for int() with base ${base}: ${py.repr(v)}`);
      const n = parseInt(t, base);
      return base === 10 && !Number.isSafeInteger(n) ? BigInt(t.replace(/^\+/, "")) : n;
    };
    const toFloat = (/** @type {any} */ v = 0) => {
      if (v instanceof Obj && v.plain !== undefined && !v.cls.find("__float__")) return toFloat(v.plain);
      if (isNum(v)) return new F(nv(v));
      if (v instanceof Obj && v.cls.find("__float__")) return py.call(v.cls.find("__float__"), [v]);
      const t = String(v).trim().toLowerCase();
      if (typeof v !== "string" || !/^[-+]?(\d[\d_]*\.?\d*(e[-+]?\d+)?|\.\d+(e[-+]?\d+)?|inf(inity)?|nan)$/.test(t))
        throw typeof v === "string"
          ? py.err("ValueError", `could not convert string to float: ${py.repr(v)}`)
          : py.err("TypeError", `float() argument must be a string or a real number, not '${typeName(v)}'`);
      return new F(
        /inf/.test(t) ? (t[0] === "-" ? -Infinity : Infinity) : t.endsWith("nan") ? NaN : Number(t.replace(/_/g, "")),
      );
    };
    const extreme = (args, kw, sign, name) => {
      const list = args.length === 1 ? [...py.iter(args[0])] : args;
      if (!list.length) {
        if ("default" in kw) return kw.default;
        throw py.err(
          "ValueError",
          `${name}() ${py.o.version < "3.11" ? "arg is an empty sequence" : "iterable argument is empty"}`,
        );
      }
      const key = kw.key ? (x) => py.call(kw.key, [x]) : (x) => x;
      return list.reduce((a, b) => (sign * py.order(key(b), key(a)) > 0 ? b : a));
    };
    // a type that is also a function: int("5"), isinstance(x, int)
    const type = (name, make, test) => Object.assign((args, kw) => make(args, kw), { shown: name, test, pyName: name });
    const only = (kw, name, names) => {
      const bad = Object.keys(kw).find((k) => !names.includes(k));
      if (bad)
        throw py.err(
          "TypeError",
          py.old(13)
            ? `'${bad}' is an invalid keyword argument for ${name}()`
            : `${name}() got an unexpected keyword argument '${bad}'`,
        );
    };
    // functions with one value: len(), abs(), next() …
    const one = (args, name) => {
      if (args.length !== 1) throw py.err("TypeError", `${name}() takes exactly one argument (${args.length} given)`);
      return args[0];
    };
    const b = {
      print: (args, kw) => {
        only(kw, "print", ["sep", "end", "file", "flush"]);
        const text =
          args.map((x) => py.str(x)).join(kw.sep === undefined || kw.sep === null ? " " : kw.sep) +
          (kw.end === undefined || kw.end === null ? "\n" : kw.end);
        if (kw.file) py.call(py.attr(kw.file, "write"), [text]);
        else py.o.out(text);
      },
      input: ([ask = ""]) => {
        py.o.out(py.str(ask));
        if (py.lines === undefined) py.lines = String(py.o.stdin || "").split("\n");
        if (py.lines.length <= 1 && !py.lines[0]) throw py.err("EOFError", "EOF when reading a line");
        return py.lines.shift();
      },
      len: (args) => {
        const v = one(args, "len");
        if (typeof v === "string") return [...v].length;
        if (v instanceof Bytes) return v.v.length;
        if (Array.isArray(v) || v instanceof Range) return v.length;
        if (v instanceof D || v instanceof S) return v.m.size;
        if (v instanceof Obj && v.cls.find("__len__")) return py.call(v.cls.find("__len__"), [v]);
        if (v instanceof Obj && v.plain !== undefined) return b.len([v.plain]);
        if (v && v.size !== undefined && typeof v.size === "function") return v.size();
        if (v instanceof Class && v.members) return v.members.length;
        throw py.err("TypeError", `object of type '${typeName(v)}' has no len()`);
      },
      range: type(
        "range",
        (args) => {
          const [a, c, s = 1] = args.length === 1 ? [0, args[0]] : args;
          for (const x of [a, c, s])
            if (typeof x !== "number")
              throw py.err("TypeError", `'${typeName(x)}' object cannot be interpreted as an integer`);
          if (s === 0) throw py.err("ValueError", "range() arg 3 must not be zero");
          return new Range(a, c, s);
        },
        (v) => v instanceof Range,
      ),
      int: type(
        "int",
        ([v, base], kw) => toInt(v, base || kw.base || 10),
        (v) => typeof v === "number" || typeof v === "boolean",
      ),
      float: type(
        "float",
        ([v]) => toFloat(v),
        (v) => v instanceof F,
      ),
      str: type(
        "str",
        (/** @type {any[]} */ [v = "", enc]) =>
          v instanceof Bytes && enc ? METHODS.bytes.decode(v, [], {}, py) : py.str(v),
        (v) => typeof v === "string",
      ),
      bool: type(
        "bool",
        ([v = false]) => py.truth(v),
        (v) => typeof v === "boolean",
      ),
      list: type(
        "list",
        ([v]) => (v === undefined ? [] : [...py.iter(v)]),
        (v) => Array.isArray(v) && !(v instanceof T),
      ),
      tuple: type(
        "tuple",
        ([v]) => tuple(v === undefined ? [] : [...py.iter(v)]),
        (v) => v instanceof T,
      ),
      set: type(
        "set",
        ([v]) => new S(py, v === undefined ? [] : py.iter(v)),
        (v) => v instanceof S,
      ),
      frozenset: type(
        "frozenset",
        ([v]) => Object.assign(new S(py, v === undefined ? [] : py.iter(v)), { frozen: true }),
        (v) => v instanceof S && !!v.frozen,
      ),
      slice: type(
        "slice",
        (args) => {
          const [a, c, s] = args.length === 1 ? [null, args[0], null] : args.concat([null, null]);
          const v = { typeName: "slice", a, b: c, c: s ?? null };
          return Object.assign(v, {
            getAttr: (n) => ({ start: v.a, stop: v.b, step: v.c })[n],
            repr: () => `slice(${[v.a, v.b, v.c].map((x) => py.repr(x)).join(", ")})`,
          });
        },
        (v) => !!v && v.typeName === "slice",
      ),
      bytearray: type(
        "bytearray",
        (args) => Object.assign(b.bytes(args, {}), { typeName: "bytearray" }),
        (v) => v instanceof Bytes && v.typeName === "bytearray",
      ),
      memoryview: ([v]) => v,
      Ellipsis: ELLIPSIS,
      dict: type(
        "dict",
        ([v], kw) =>
          new D(
            py,
            (v === undefined ? [] : v instanceof D ? v.list : [...py.iter(v)].map((e) => [...e])).concat(
              Object.entries(kw),
            ),
          ),
        (v) => v instanceof D,
      ),
      bytes: type(
        "bytes",
        ([v = new Bytes("")], kw, enc) =>
          typeof v === "string"
            ? METHODS.str.encode(v)
            : v instanceof Bytes
              ? new Bytes(v.v)
              : typeof v === "number"
                ? (py.take(v), new Bytes("\0".repeat(v)))
                : new Bytes(String.fromCharCode(...py.iter(v))),
        (v) => v instanceof Bytes,
      ),
      object: new Class("object"),
      type: type(
        "type",
        ([v]) => {
          if (v instanceof Obj) return v.cls;
          if (v instanceof Class) return b.type;
          const n = typeName(v);
          if (b[n] && b[n].shown) return b[n];
          return (types[n] = types[n] || Object.assign(new Class(n), { builtin: true }));
        },
        (v) => v instanceof Class || !!(v && v.shown),
      ),
      isinstance: ([v, t]) =>
        (t instanceof T ? [...t] : [t]).some((c) => {
          if (c instanceof T) return b.isinstance([v, c]);
          if (c === b.object) return true;
          if (c instanceof Class)
            return (
              (v instanceof Obj && v.cls.is(c)) || (!!c.test && c.test(v)) || (!!c.builtin && c.name === typeName(v))
            );
          if (!c || !c.test) {
            if (c && c.repr) return true;
            throw py.err("TypeError", `isinstance() arg 2 must be a type, a tuple of types, or a union`);
          }
          return (
            c.test(v instanceof Obj && v.plain !== undefined ? v.plain : v) || (typeof v === "number" && c === b.int)
          );
        }),
      issubclass: ([a, c]) =>
        c instanceof T
          ? [...c].some((x) => b.issubclass([a, x]))
          : c === b.object ||
            a === c ||
            (a === b.bool && c === b.int) ||
            (a instanceof Class && c instanceof Class && a.is(c)) ||
            (a instanceof Class && !!a.plain && a.plain === c),
      sorted: ([v], kw) => sorted(py, [...py.iter(v)], kw),
      reversed: ([v]) => {
        const f = v instanceof Obj && v.cls.find("__reversed__");
        if (f) return py.call(f, [v]);
        if (v instanceof S || v instanceof Gen) throw py.err("TypeError", `'${typeName(v)}' object is not reversible`);
        return new Gen(
          [...py.iter(v)].reverse(),
          Array.isArray(v) && !(v instanceof T) ? "list_reverseiterator" : "reversed",
        );
      },
      enumerate: ([v, from], kw) => {
        const src = py.iter(v);
        const at = from ?? kw.start ?? 0;
        return new Gen(
          (function* () {
            let i = at;
            for (const x of src) yield tuple([i++, x]);
          })(),
          "enumerate",
        );
      },
      zip: (lists, kw) => {
        const all = lists.map((l, i) => ones(py.iter(l, (t) => `'${t}' object is not iterable`)));
        return new Gen(
          (function* () {
            for (;;) {
              const row = [];
              for (const [i, it] of all.entries()) {
                const r = it.next();
                if (r.done) {
                  if (kw.strict && i)
                    throw py.err(
                      "ValueError",
                      `zip() argument ${i + 1} is shorter than argument${i > 1 ? `s 1-${i}` : " 1"}`,
                    );
                  if (kw.strict)
                    for (const [k, x] of all.entries())
                      if (k && !x.next().done)
                        throw py.err(
                          "ValueError",
                          `zip() argument ${k + 1} is longer than argument${k > 1 ? `s 1-${k}` : " 1"}`,
                        );
                  return;
                }
                row.push(r.value);
              }
              if (!all.length) return;
              yield tuple(row);
            }
          })(),
          "zip",
        );
      },
      map: ([f, ...lists]) => {
        const all = b.zip(lists, {});
        return new Gen(
          (function* () {
            for (const row of all) yield py.call(f, [...row]);
          })(),
          "map",
        );
      },
      filter: ([f, l]) => {
        const src = py.iter(l);
        return new Gen(
          (function* () {
            for (const x of src) if (py.truth(f === null ? x : py.call(f, [x]))) yield x;
          })(),
          "filter",
        );
      },
      sum: ([l, from], kw) => {
        let a = from ?? kw.start ?? 0;
        if (typeof a === "string") throw py.err("TypeError", "sum() can't sum strings [use ''.join(seq) instead]");
        const list = [...py.iter(l)];
        // since 3.12 floats are summed without losing the small parts
        if (!py.old(12) && list.length && list.some((x) => x instanceof F) && list.every(isNum) && isNum(a)) {
          let s = nv(a);
          let c = 0;
          for (const x of list.map(nv)) {
            const t = s + x;
            c += Math.abs(s) >= Math.abs(x) ? s - t + x : x - t + s;
            s = t;
          }
          return new F(s + (Number.isFinite(c) ? c : 0));
        }
        for (const x of list) a = py.binary("+", a, x);
        return a;
      },
      min: (args, kw) => extreme(args, kw, -1, "min"),
      max: (args, kw) => extreme(args, kw, 1, "max"),
      abs: (args) => {
        const v = one(args, "abs");
        if (v instanceof Obj && v.cls.find("__abs__")) return py.call(v.cls.find("__abs__"), [v]);
        if (typeof v === "bigint") return v < 0n ? -v : v;
        const x = Math.abs(need(v, (n) => `bad operand type for abs(): '${n}'`));
        return v instanceof F ? new F(x) : x;
      },
      round: ([v, n], kw) => {
        n = n ?? kw.ndigits;
        if (v instanceof Obj && v.cls.find("__round__"))
          return py.call(v.cls.find("__round__"), n === undefined ? [v] : [v, n]);
        const x = need(v, (t) => `type ${t} doesn't define __round__ method`);
        if (!(v instanceof F)) {
          if (n === undefined || n === null || n >= 0) return typeof v === "boolean" ? Number(v) : v;
          const at = 10 ** -n;
          const low = Math.floor(x / at);
          const rest = x - low * at;
          return (rest * 2 > at || (rest * 2 === at && low % 2) ? low + 1 : low) * at;
        }
        if (n === undefined || n === null) {
          if (Number.isNaN(x)) throw py.err("ValueError", "cannot convert float NaN to integer");
          const y = Number(fixed(Math.abs(x), 0)) * Math.sign(x);
          return small(BigInt(y || 0));
        }
        if (n < 0) return new F(nv(b.round([small(BigInt(Math.trunc(x))), n], {})));
        return new F(Number(fixed(Math.abs(x), Math.min(100, n))) * (x < 0 ? -1 : 1));
      },
      any: ([l]) => {
        for (const x of py.iter(l)) if (py.truth(x)) return true;
        return false;
      },
      all: ([l]) => {
        for (const x of py.iter(l)) if (!py.truth(x)) return false;
        return true;
      },
      divmod: ([x, y]) => tuple([py.binary("//", x, y), py.binary("%", x, y)]),
      pow: ([x, y, m]) => {
        if (m === undefined || m === null) return py.binary("**", x, y);
        if (!nv(m)) throw py.err("ValueError", "pow() 3rd argument cannot be 0");
        return small(modPow(BigInt(x), BigInt(y), BigInt(m)));
      },
      repr: ([v]) => py.repr(v),
      ascii: ([v]) =>
        py.repr(v).replace(/[^\u0000-\u007f]/gu, (c) => {
          const n = c.codePointAt(0);
          return n < 256
            ? "\\x" + n.toString(16)
            : n < 65536
              ? "\\u" + n.toString(16).padStart(4, "0")
              : "\\U" + n.toString(16).padStart(8, "0");
        }),
      format: ([v, s = ""]) => py.format(v, s),
      ord: ([c]) => {
        const s = c instanceof Bytes ? c.v : c;
        if (typeof s !== "string")
          throw py.err("TypeError", `ord() expected string of length 1, but ${typeName(c)} found`);
        if ([...s].length !== 1)
          throw py.err("TypeError", `ord() expected a character, but string of length ${[...s].length} found`);
        return s.codePointAt(0);
      },
      chr: ([n]) => {
        if (n < 0 || n > 0x10ffff) throw py.err("ValueError", "chr() arg not in range(0x110000)");
        return String.fromCodePoint(nv(n));
      },
      hex: ([n]) => based(n, 16, "0x"),
      bin: ([n]) => based(n, 2, "0b"),
      oct: ([n]) => based(n, 8, "0o"),
      hash: ([v]) => {
        const f = v instanceof Obj && v.cls.find("__hash__");
        if (f) return py.call(f, [v]);
        return typeof v === "number" ? v : typeof v === "boolean" ? Number(v) : IG.util.hash(String(keyOf(v, py)));
      },
      id: ([v]) => {
        if (v !== null && typeof v === "object") return 140000000000000 + (v.uid || (v.uid = ++uid)) * 48;
        return (
          140700000000000 +
          (IG.util.hash(typeof v === "function" ? v.pyName || "f" : String(keyOf(v, py))) % 100000) * 32
        );
      },
      callable: ([v]) =>
        typeof v === "function" ||
        v instanceof Fn ||
        v instanceof Bound ||
        v instanceof Class ||
        !!(v && v.callable) ||
        (v instanceof Obj && !!v.cls.find("__call__")),
      eval: ([src, g]) => {
        if (typeof src !== "string") return null;
        const env = g instanceof D ? envOf(g) : py.envNow();
        const e = parse(`(${src.trim()}\n)`)[0].e;
        return py.eval(e, env);
      },
      exec: ([src, g]) => {
        const env = g instanceof D ? envOf(g) : py.envNow();
        py.body(parse(src), env);
        if (g instanceof D) for (const [k, v] of env.v) g.set(k, v);
        return null;
      },
      compile: ([src]) => src,
      locals: () => new D(py, [...py.envNow().v]),
      __import__: ([name]) => py.load(name),
      help: ([v]) => {
        const doc = v === undefined ? null : py.findAttr(v, "__doc__");
        py.o.out(
          v instanceof Fn
            ? `Help on function ${v.name} in module __main__:\n\n${v.name}(${v.params.map((q) => (q.star ? "*".repeat(q.star) : "") + q.name + ("value" in q ? "=" + py.repr(q.value) : "")).join(", ")})\n${doc ? doc.replace(/^/gm, "    ") + "\n" : ""}\n`
            : doc
              ? `${doc}\n`
              : IG.t("ℹ このシミュレータの help() が説明できるのは、自分で書いた関数だけです。\n"),
        );
        return null;
      },
      breakpoint: () => null,
      delattr: ([o, n]) => void delete o.attrs[n],
      super: ([c, self]) => {
        const mro = (self instanceof Obj ? self.cls : self).mro;
        const rest = mro.slice(mro.indexOf(c) + 1);
        return {
          typeName: "super",
          getAttr: (name) => {
            const at = rest.find((x) => name in x.attrs);
            if (at) return new Bound(at.attrs[name], self);
            return name === "__init__" ? () => null : undefined;
          },
        };
      },
      getattr: ([o, n, or]) => {
        let v;
        try {
          v = py.findAttr(o, n);
        } catch (e) {
          if (or === undefined || !(e instanceof PyErr) || !e.obj.cls.is(ERRORS.AttributeError)) throw e;
        }
        return v === undefined ? (or === undefined ? py.attr(o, n) : or) : v;
      },
      hasattr: ([o, n]) => {
        const depth = py.frames.length;
        try {
          return py.findAttr(o, n) !== undefined;
        } catch (e) {
          if (!(e instanceof PyErr) || !e.obj.cls.is(ERRORS.AttributeError)) throw e;
          py.frames.length = depth;
          return false;
        }
      },
      setattr: ([o, n, v]) => void py.setAttr(o, n, v),
      vars: ([o]) => {
        if (o === undefined) return b.locals();
        if (!o || !o.attrs) throw py.err("TypeError", "vars() argument must have __dict__ attribute");
        return new D(py, Object.entries(o.attrs));
      },
      dir: ([o]) => {
        if (o === undefined) return [...py.envNow().v.keys()].sort();
        const all =
          o instanceof Obj
            ? Object.keys(o.attrs).concat(o.cls.mro.flatMap((c) => Object.keys(c.attrs)))
            : o instanceof Class
              ? o.mro.flatMap((c) => Object.keys(c.attrs))
              : o && o.attrs
                ? Object.keys(o.attrs)
                : Object.keys(METHODS[typeof o === "function" && o.shown ? o.shown : kindOf(o)] || {});
        return [...new Set(all)].sort();
      },
      iter: ([v, end]) => {
        if (end !== undefined)
          return new Gen(
            (function* () {
              for (;;) {
                const x = py.call(v, []);
                if (py.equal(x, end)) return;
                yield x;
              }
            })(),
            "callable_iterator",
          );
        if (v instanceof Obj && v.cls.find("__iter__")) return py.call(v.cls.find("__iter__"), [v]);
        if (v instanceof Gen) return v;
        const n = typeName(v);
        return new Gen(
          py.iter(v),
          /^(dict|dict_keys)$/.test(n) ? "dict_keyiterator" : n === "str" ? "str_ascii_iterator" : `${n}_iterator`,
        );
      },
      next: ([v, or]) => {
        const f = v instanceof Obj && v.cls.find("__next__");
        if (f) {
          const depth = py.frames.length;
          try {
            return py.call(f, [v]);
          } catch (e) {
            if (or === undefined || !(e instanceof PyErr) || !e.obj.cls.is(ERRORS.StopIteration)) throw e;
            py.frames.length = depth;
            return or;
          }
        }
        if (!(v instanceof Gen)) throw py.err("TypeError", `'${typeName(v)}' object is not an iterator`);
        const r = v.next();
        if (!r.done) return r.value;
        if (or !== undefined) return or;
        throw py.err("StopIteration", r.value === null ? undefined : r.value);
      },
      aiter: ([v]) => v,
      exit: ([c]) => {
        throw py.err("SystemExit", c === undefined ? undefined : c);
      },
      globals: () => new D(py, [...py.globals.v]),
      staticmethod: ([f]) => ({ staticFn: f }),
      classmethod: ([f]) => ({ classFn: f }),
      property: ([f, g], kw) => {
        const make = (o) =>
          Object.assign(
            {
              typeName: "property",
              getAttr: (n) =>
                n === "setter"
                  ? ([x]) => make(Object.assign({}, o, { setter: x }))
                  : n === "deleter" || n === "getter"
                    ? ([x]) => make(n === "getter" ? Object.assign({}, o, { property: x }) : o)
                    : n === "fget"
                      ? o.property
                      : undefined,
            },
            o,
          );
        return make(Object.assign({ property: f ?? kw.fget }, g || kw.fset ? { setter: g || kw.fset } : {}));
      },
      open: (args, kw) => py.library.__open(args, kw),
      NotImplemented: NOTHING,
      __name__: "__main__",
      __debug__: true,
    };
    const types = Object.create(null);
    const ones = (v) => (typeof v.next === "function" ? v : v[Symbol.iterator]());
    const based = (n, base, pre) => {
      if (n instanceof Obj && n.cls.find("__index__")) n = py.call(n.cls.find("__index__"), [n]);
      if (!isNum(n) || n instanceof F)
        throw py.err("TypeError", `'${typeName(n)}' object cannot be interpreted as an integer`);
      const x = BigInt(n);
      return (x < 0n ? "-" : "") + pre + (x < 0n ? -x : x).toString(base);
    };
    const envOf = (d) => {
      const env = new Env(null, "module");
      for (const [k, v] of d.list) env.v.set(k, v);
      return env;
    };
    // what belongs to the type itself: str.maketrans(…), dict.fromkeys(…)
    py.statics = {
      str: {
        maketrans: ([x, y, z]) => {
          const d = new D(py);
          if (x instanceof D) for (const [k, v] of x.list) d.set(typeof k === "string" ? k.codePointAt(0) : k, v);
          else [...x].forEach((c, i) => d.set(c.codePointAt(0), [...y][i].codePointAt(0)));
          for (const c of z || "") d.set(c.codePointAt(0), null);
          return d;
        },
      },
      dict: {
        fromkeys: ([l, v = null]) =>
          new D(
            py,
            [...py.iter(l)].map((k) => [k, v]),
          ),
      },
      int: {
        from_bytes: ([x, order = "big"], kw) => {
          const all = [...x.v].map((c) => c.charCodeAt(0));
          if ((kw.byteorder || order) === "little") all.reverse();
          return small(all.reduce((n, c) => n * 256n + BigInt(c), 0n));
        },
      },
      bytes: {
        fromhex: ([t]) =>
          new Bytes(
            (t.replace(/\s/g, "").match(/../g) || []).map((h) => String.fromCharCode(parseInt(h, 16))).join(""),
          ),
      },
      float: { fromhex: ([t]) => new F(Number(t)) },
    };
    b.quit = b.exit;
    for (const [k, f] of Object.entries(b)) if (typeof f === "function" && !f.pyName) Object.assign(f, { pyName: k });
    return b;
  }
  // the names that eval() and exec() see
  Py.prototype.envNow = function () {
    return this.globals;
  };
  const modPow = (x, y, m) => {
    let r = 1n;
    for (let a = BigInt(((x % m) + m) % m), n = y; n > 0n; n >>= 1n) {
      if (n & 1n) r = (r * a) % m;
      a = (a * a) % m;
    }
    return r;
  };

  IG.Py = Py;
  IG.python = {
    parse,
    F,
    T,
    D,
    S,
    Bytes,
    Class,
    Obj,
    Module,
    Fn,
    Bound,
    Gen,
    PyErr,
    Endless,
    Full,
    ERRORS,
    ELLIPSIS,
    NOTHING,
    View,
    Env,
    tuple,
    named,
    small,
    fixed,
    typeName,
    isNum,
    nv,
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
