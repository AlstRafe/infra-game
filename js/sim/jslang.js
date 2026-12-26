/* A small JavaScript, for the programs of Node.js that people put into containers: the parser and the interpreter. What
 * the language has built in (strings, arrays, JSON, Map …) comes from the browser; the library of Node.js is
 * sim/node.js. IG.js = {parse, Realm, Bad, Endless} */
(function (IG) {
  "use strict";
  /** A syntax error: its text, the place in the source and how many characters it covers. */
  class Bad extends Error {
    constructor(text, at, n = 1) {
      super(text);
      this.at = at;
      this.n = n;
    }
  }
  /** The program does not end by itself: a loop without end. */
  class Endless extends Error {}
  /** Built-in functions that can make something big: how many bytes. The realm's take() is asked before the call. */
  const HEAVY = new Map(
    /** @type {[any, (self: any, args: any[]) => number][]} */ ([
      [String.prototype.repeat, (s, [n]) => String(s).length * n],
      [String.prototype.padStart, (_, [n]) => n],
      [String.prototype.padEnd, (_, [n]) => n],
      [Array.prototype.fill, (a) => (a ? a.length * 8 : 0)],
      [Array.from, (_, [x]) => (x && typeof x === "object" && !(Symbol.iterator in x) ? x.length * 8 : 0)],
    ]),
  );

  /* ================================================================ the parser */
  const RESERVED = new Set(
    "var const function return if else for while do break continue throw try catch finally new delete typeof instanceof in class extends super this null true false void switch case default import export debugger with enum".split(
      " ",
    ),
  );
  const PUNCT =
    /(?:>>>=|\.\.\.|===|!==|\*\*=|<<=|>>=|>>>|&&=|\|\|=|\?\?=|=>|==|!=|<=|>=|&&|\|\||\?\?|\?\.(?!\d)|\+\+|--|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|<<|>>|\*\*|[{}()[\];,<>+\-*/%&|^!~?:=.#@])/y;
  const NAME = /[\p{ID_Start}$_][\p{ID_Continue}$]*/uy;
  const NUM =
    /0[xX][\da-fA-F_]+n?|0[bB][01_]+n?|0[oO][0-7_]+n?|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?n?/y;
  const PREC = {
    "??": 1,
    "||": 2,
    "&&": 3,
    "|": 4,
    "^": 5,
    "&": 6,
    "==": 7,
    "!=": 7,
    "===": 7,
    "!==": 7,
    "<": 8,
    ">": 8,
    "<=": 8,
    ">=": 8,
    "instanceof": 8,
    "in": 8,
    "<<": 9,
    ">>": 9,
    ">>>": 9,
    "+": 10,
    "-": 10,
    "*": 11,
    "/": 11,
    "%": 11,
    "**": 12,
  };
  const ASSIGN = /^(?:[+\-*/%&|^]|\*\*|<<|>>|>>>|&&|\|\||\?\?)?=$/;
  const ESCAPES = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", 0: "\0" };

  class Parser {
    constructor(src, from = 0, to = src.length) {
      this.s = src;
      this.p = from;
      this.to = to;
      this.tok = null;
      this.depth = { fn: 0, async: 0, gen: 0 };
      this.scan();
    }
    /* -------- tokens */
    scan() {
      const { s, to } = this;
      const last = this.tok;
      let nl = false;
      for (;;) {
        const c = this.p < to ? s[this.p] : "";
        const d = s[this.p + 1];
        if (c === "\n") {
          nl = true;
          this.p++;
        } else if (c && /\s|\ufeff/.test(c)) this.p++;
        else if ((c === "/" && d === "/") || (c === "#" && d === "!" && !this.p)) {
          const e = s.indexOf("\n", this.p);
          this.p = e < 0 ? to : e;
        } else if (c === "/" && d === "*") {
          const e = s.indexOf("*/", this.p + 2);
          if (e < 0) throw new Bad("Invalid or unexpected token", this.p);
          if (s.slice(this.p, e).includes("\n")) nl = true;
          this.p = e + 2;
        } else break;
      }
      const at = this.p;
      const make = (t, v) => (this.tok = { t, v, at, end: this.p, nl, last: last || { at: 0, end: 0 } });
      if (at >= to) return make("eof", "");
      const c = s[at];
      const hit = (re) => {
        re.lastIndex = at;
        const m = re.exec(s);
        if (m) this.p += m[0].length;
        return m && m[0];
      };
      if (/[\d]/.test(c) || (c === "." && /\d/.test(s[at + 1] || ""))) {
        const m = hit(NUM).replace(/_/g, "");
        if (/[\p{ID_Start}$_]/u.test(s[this.p] || "")) throw new Bad("Invalid or unexpected token", at);
        return make("num", m.endsWith("n") ? BigInt(m.slice(0, -1)) : Number(m));
      }
      if (c === '"' || c === "'") return make("str", this.string(c));
      if (c === "`") return make("tpl", this.template());
      const word = hit(NAME);
      if (word) return make("name", word);
      // a slash after a value divides, anywhere else a pattern begins
      const value =
        last &&
        (last.t === "num" ||
          last.t === "str" ||
          last.t === "tpl" ||
          last.t === "re" ||
          (last.t === "name" &&
            !/^(return|typeof|case|in|of|delete|void|throw|new|else|do|await|yield)$/.test(last.v)) ||
          (last.t === "punc" && /^[)\]}]$/.test(last.v)));
      if (c === "/" && !value) {
        const m = /\/((?:[^/\\[\n]|\\.|\[(?:[^\]\\\n]|\\.)*\])+)\/([a-z]*)/y;
        m.lastIndex = at;
        const r = m.exec(s);
        if (!r) throw new Bad("Invalid regular expression: missing /", at);
        this.p += r[0].length;
        return make("re", [r[1], r[2]]);
      }
      const p = hit(PUNCT);
      if (!p) throw new Bad("Invalid or unexpected token", at);
      return make("punc", p);
    }
    escape() {
      // at the backslash; returns what it stands for
      const { s } = this;
      const c = s[++this.p];
      this.p++;
      if (c === "u" || c === "x") {
        const m = (c === "x" ? /[\da-fA-F]{2}/y : /[\da-fA-F]{4}|\{([\da-fA-F]+)\}/y).exec(s.slice(this.p));
        if (!m) throw new Bad(`Invalid ${c === "x" ? "hexadecimal" : "Unicode"} escape sequence`, this.p - 2);
        this.p += m[0].length;
        return String.fromCodePoint(parseInt(m[1] || m[0], 16));
      }
      if (c === "\n") return "";
      return ESCAPES[c] === undefined ? c : ESCAPES[c];
    }
    string(q) {
      const { s } = this;
      const at = this.p++;
      let out = "";
      for (;;) {
        const c = s[this.p];
        if (c === undefined || c === "\n" || this.p >= this.to) throw new Bad("Invalid or unexpected token", at);
        if (c === "\\") out += this.escape();
        else {
          this.p++;
          if (c === q) return out;
          out += c;
        }
      }
    }
    /** The pieces of a template: texts and expressions in turn. */
    template() {
      const { s } = this;
      const at = this.p++;
      const text = [""];
      const raw = [""];
      const values = [];
      for (;;) {
        const c = s[this.p];
        if (c === undefined || this.p >= this.to) throw new Bad("Unterminated template literal", at);
        if (c === "`") {
          this.p++;
          return { text, raw, values };
        }
        if (c === "$" && s[this.p + 1] === "{") {
          const inner = new Parser(s, this.p + 2, this.to);
          inner.depth = this.depth;
          values.push(inner.expression());
          if (!inner.is("}")) inner.unexpected();
          this.p = inner.tok.end;
          text.push("");
          raw.push("");
          continue;
        }
        const from = this.p;
        if (c === "\\") text[text.length - 1] += this.escape();
        else {
          text[text.length - 1] += c;
          this.p++;
        }
        raw[raw.length - 1] += s.slice(from, this.p);
      }
    }
    is(v) {
      return this.tok.v === v && (this.tok.t === "punc" || this.tok.t === "name");
    }
    eat(v) {
      if (!this.is(v)) return false;
      this.scan();
      return true;
    }
    need(v) {
      if (!this.eat(v)) this.unexpected();
    }
    unexpected(t = this.tok) {
      throw new Bad(
        t.t === "eof"
          ? "Unexpected end of input"
          : t.t === "num"
            ? "Unexpected number"
            : t.t === "str"
              ? "Unexpected string"
              : t.t === "tpl"
                ? "Unexpected template string"
                : t.t === "name" && !RESERVED.has(t.v)
                  ? `Unexpected identifier '${t.v}'`
                  : `Unexpected token '${t.t === "re" ? "/" : t.v}'`,
        t.at,
        t.end - t.at,
      );
    }
    /** Looks ahead: what `f` finds, with the parser back where it was. */
    peek(f) {
      const { p, tok } = this;
      try {
        return f();
      } catch (e) {
        if (e instanceof Bad) return false;
        throw e;
      } finally {
        this.p = p;
        this.tok = tok;
      }
    }
    semi() {
      if (this.eat(";")) return;
      if (this.is("}") || this.tok.t === "eof" || this.tok.nl) return;
      this.unexpected();
    }
    name() {
      const { t, v } = this.tok;
      if (t !== "name" || RESERVED.has(v)) this.unexpected();
      this.scan();
      return v;
    }
    /* -------- names on the left side */
    pattern() {
      const { at } = this.tok;
      if (this.eat("[")) {
        const list = [];
        while (!this.eat("]")) {
          if (this.eat(",")) {
            list.push(null);
            continue;
          }
          const rest = this.eat("...");
          const p = this.pattern();
          list.push(rest ? { k: "rest", p } : this.orElse(p));
          if (!this.is("]")) this.need(",");
        }
        return { k: "plist", list, at };
      }
      if (this.eat("{")) {
        const list = [];
        while (!this.eat("}")) {
          if (this.eat("...")) list.push({ rest: this.pattern() });
          else {
            const at1 = this.tok.at;
            const key = this.key();
            const p = this.eat(":") ? this.pattern() : { k: "pname", v: key.v, at: at1 };
            list.push({ key, p: this.orElse(p) });
          }
          if (!this.is("}")) this.need(",");
        }
        return { k: "pobj", list, at };
      }
      return { k: "pname", v: this.name(), at };
    }
    orElse(p) {
      return this.eat("=") ? { k: "por", p, or: this.assign() } : p;
    }
    /** An expression that turns out to stand on the left of `=`. */
    toPattern(n) {
      switch (n.k) {
        case "id":
          return { k: "pname", v: n.v, at: n.at };
        case "get":
        case "idx":
          return { k: "pget", n };
        case "arr":
          return {
            k: "plist",
            list: n.list.map((x) =>
              x === null ? null : x.k === "spread" ? { k: "rest", p: this.toPattern(x.e) } : this.toPattern(x),
            ),
          };
        case "obj":
          return {
            k: "pobj",
            list: n.list.map((x) =>
              x.spread ? { rest: this.toPattern(x.spread) } : { key: x.key, p: this.toPattern(x.v) },
            ),
          };
        case "set":
          if (n.op === "=") return { k: "por", p: n.p, or: n.e };
      }
      throw new Bad("Invalid destructuring assignment target", n.at);
    }
    /** The name of a property: {v} or {e} for [computed]. */
    key() {
      const { t, v } = this.tok;
      if (this.eat("[")) {
        const e = this.assign();
        this.need("]");
        return { e };
      }
      if (this.is("#")) {
        this.scan();
        return { v: "#" + this.word() };
      }
      if (t !== "name" && t !== "str" && t !== "num") this.unexpected();
      this.scan();
      return { v: String(v) };
    }
    word() {
      if (this.tok.t !== "name") this.unexpected();
      const { v } = this.tok;
      this.scan();
      return v;
    }
    /* -------- functions */
    params() {
      const list = [];
      this.need("(");
      while (!this.eat(")")) {
        const rest = this.eat("...");
        const p = this.pattern();
        list.push(rest ? { k: "rest", p } : this.orElse(p));
        if (!this.is(")")) this.need(",");
      }
      return list;
    }
    within(more, f) {
      const was = this.depth;
      this.depth = Object.assign({ fn: 1, async: 0, gen: 0 }, more);
      try {
        return f();
      } finally {
        this.depth = was;
      }
    }
    body() {
      this.need("{");
      const list = [];
      while (!this.is("}")) list.push(this.statement());
      const end = this.tok.at;
      this.scan();
      return { list, end };
    }
    func(at, { name = "", async = false, gen = false, method = false }) {
      return this.within({ async: async ? 1 : 0, gen: gen ? 1 : 0 }, () => {
        const params = this.params();
        return { k: "func", name, params, body: this.body().list, async, gen, method, at };
      });
    }
    arrow(at, async) {
      return this.within({ async: async ? 1 : 0 }, () => {
        const params = this.is("(") ? this.params() : [{ k: "pname", v: this.name() }];
        this.need("=>");
        if (this.is("{")) return { k: "func", name: "", params, body: this.body().list, async, arrow: true, at };
        return { k: "func", name: "", params, body: [{ k: "return", e: this.assign(), at }], async, arrow: true, at };
      });
    }
    isArrow() {
      if (this.tok.t === "name") return this.peek(() => (this.name(), this.is("=>") && !this.tok.nl));
      if (!this.is("(")) return false;
      return this.peek(() => {
        let n = 0;
        do {
          if (/^[([{]$/.test(this.tok.v) && this.tok.t === "punc") n++;
          if (/^[)\]}]$/.test(this.tok.v) && this.tok.t === "punc") n--;
          if (this.tok.t === "eof") return false;
          this.scan();
        } while (n);
        return this.is("=>");
      });
    }
    /** Methods and fields, of a class or an object: {key, v, get, set, static}. */
    member(inClass) {
      const { at } = this.tok;
      const next = (re) => this.peek(() => (this.scan(), !(this.tok.t === "punc" && re.test(this.tok.v))));
      const out = { at };
      if (inClass && this.is("static") && next(/^[(=;}]$/)) {
        this.scan();
        out.static = true;
        if (this.is("{")) return Object.assign(out, { block: this.within({}, () => this.body().list) });
      }
      let async = false;
      if (this.is("async") && next(/^[(,:=;}]$/)) {
        this.scan();
        async = true;
      }
      const gen = this.eat("*");
      const how = !async && !gen && (this.is("get") || this.is("set")) && next(/^[(,:=;}]$/) ? this.word() : null;
      const at1 = this.tok.at;
      out.plain = this.tok.t === "name";
      out.key = this.key();
      out.nameAt = at1;
      if (this.is("(")) {
        out.v = this.func(at, { name: out.key.v || "", async, gen, method: true });
        if (how) out.how = how;
        out.method = true;
      }
      return out;
    }
    class(at) {
      const name = this.tok.t === "name" && !this.is("extends") ? this.name() : "";
      const base = this.eat("extends") ? this.unary() : null;
      this.need("{");
      const list = [];
      while (!this.eat("}")) {
        if (this.eat(";")) continue;
        const m = this.member(true);
        if (!m.method && !m.block) {
          m.v = this.eat("=") ? this.within({}, () => this.assign()) : null;
          this.semi();
        }
        list.push(m);
      }
      return { k: "class", name, base, list, at };
    }
    /* -------- expressions */
    expression() {
      const e = this.assign();
      if (!this.is(",")) return e;
      const list = [e];
      while (this.eat(",")) list.push(this.assign());
      return { k: "seq", list, at: e.at };
    }
    assign() {
      const { at, v, t } = this.tok;
      if (t === "name" && v === "async" && this.peek(() => (this.scan(), !this.tok.nl && this.isArrow()))) {
        this.scan();
        return this.arrow(at, true);
      }
      if (this.isArrow()) return this.arrow(at, false);
      if (t === "name" && v === "yield" && this.depth.gen) {
        this.scan();
        const all = this.eat("*");
        const none = this.tok.nl || this.tok.t === "eof" || /^[)\]};,:]$/.test(this.tok.v);
        return { k: "yield", e: none ? null : this.assign(), all, at };
      }
      const left = this.binary(0);
      if (this.eat("?")) {
        const a = this.assign();
        this.need(":");
        return { k: "cond", c: left, a, b: this.assign(), at };
      }
      if (this.tok.t === "punc" && ASSIGN.test(this.tok.v)) {
        const op = this.tok.v;
        if (left.k === "arr" || left.k === "obj") {
          if (op !== "=") throw new Bad("Invalid left-hand side in assignment", at);
        } else if (!/^(id|get|idx)$/.test(left.k)) throw new Bad("Invalid left-hand side in assignment", at);
        const at1 = this.tok.at;
        this.scan();
        return { k: "set", op, p: this.toPattern(left), e: this.assign(), left, at, opAt: at1 };
      }
      return left;
    }
    binary(min) {
      let a = this.unary();
      for (;;) {
        const { v, t, at } = this.tok;
        const p = t === "str" || t === "tpl" ? 0 : PREC[v];
        if (!p || p <= min || (v === "in" && this.noIn)) return a;
        this.scan();
        const b = this.binary(v === "**" ? p - 1 : p);
        a = { k: /^(&&|\|\||\?\?)$/.test(v) ? "logic" : "bin", op: v, a, b, at };
      }
    }
    unary() {
      const { v, t, at } = this.tok;
      if (
        (t === "punc" && /^([!~+-]|\+\+|--)$/.test(v)) ||
        (t === "name" && /^(typeof|void|delete)$/.test(v)) ||
        (t === "name" && v === "await" && (this.depth.async || (!this.depth.fn && this.module)))
      ) {
        this.scan();
        const e = this.unary();
        if (v === "await") return { k: "await", e, at };
        if (v === "++" || v === "--") return { k: "step", op: v, e, pre: true, at };
        return { k: "un", op: v, e, at };
      }
      if (t === "name" && v === "await" && this.peek(() => (this.scan(), /^(name|str|num|tpl)$/.test(this.tok.t))))
        throw new Bad("await is only valid in async functions and the top level bodies of modules", at, 5);
      const e = this.calls(this.primary());
      if ((this.is("++") || this.is("--")) && !this.tok.nl) {
        const op = this.tok.v;
        this.scan();
        return { k: "step", op, e, at };
      }
      return e;
    }
    args() {
      const list = [];
      this.need("(");
      while (!this.eat(")")) {
        const { at } = this.tok;
        list.push(this.eat("...") ? { k: "spread", e: this.assign(), at } : this.assign());
        if (this.is(")")) continue;
        if (!this.is(",")) {
          const { last } = this.tok;
          throw new Bad("missing ) after argument list", last.at, last.end - last.at);
        }
        this.scan();
      }
      return list;
    }
    calls(from, noCall = false) {
      let e = from;
      for (;;) {
        const { at, t } = this.tok;
        if (t === "tpl") {
          const { v } = this.tok;
          this.scan();
          e = { k: "tag", f: e, t: v, at };
        } else if (this.eat("?.")) {
          if (this.is("(")) e = { k: "call", f: e, args: this.args(), opt: true, at: e.keyAt || e.at };
          else if (this.eat("[")) {
            e = { k: "idx", o: e, i: this.expression(), opt: true, at };
            this.need("]");
          } else {
            const keyAt = this.tok.at;
            e = { k: "get", o: e, v: this.word(), opt: true, at: e.at, keyAt };
          }
          e = { k: "chain", e, at: e.at };
        } else if (this.eat(".")) {
          const keyAt = this.tok.at;
          const v = this.eat("#") ? "#" + this.word() : this.word();
          e = this.on(e, (o) => ({ k: "get", o, v, at: o.at, keyAt }));
        } else if (this.eat("[")) {
          const i = this.expression();
          this.need("]");
          e = this.on(e, (o) => ({ k: "idx", o, i, at: o.at, keyAt: at + 1 }));
        } else if (this.is("(") && !noCall) {
          const args = this.args();
          e = this.on(e, (f) => ({ k: "call", f, args, at: f.keyAt || f.at }));
        } else return e;
      }
    }
    /** What follows a?.b belongs to the chain: a?.b.c is undefined when a is. */
    on(e, make) {
      return e.k === "chain" ? { k: "chain", e: make(e.e), at: e.at } : make(e);
    }
    primary() {
      const { t, v, at } = this.tok;
      if (t === "num" || t === "str") {
        this.scan();
        return { k: "val", v, at };
      }
      if (t === "tpl") {
        this.scan();
        return { k: "tpl", t: v, at };
      }
      if (t === "re") {
        this.scan();
        return { k: "re", v, at };
      }
      if (t === "punc") {
        if (this.eat("(")) {
          const e = this.expression();
          this.need(")");
          return e.k === "chain" || e.k === "obj" || e.k === "arr" ? { k: "paren", e, at } : e;
        }
        if (this.eat("[")) {
          const list = [];
          while (!this.eat("]")) {
            if (this.eat(",")) {
              list.push(null);
              continue;
            }
            const at1 = this.tok.at;
            list.push(this.eat("...") ? { k: "spread", e: this.assign(), at: at1 } : this.assign());
            if (!this.is("]")) this.need(",");
          }
          return { k: "arr", list, at };
        }
        if (this.eat("{")) return this.object(at);
        this.unexpected();
      }
      if (t === "eof") this.unexpected();
      switch (v) {
        case "function": {
          this.scan();
          const gen = this.eat("*");
          return this.func(at, { name: this.tok.t === "name" ? this.name() : "", gen });
        }
        case "async":
          if (this.peek(() => (this.scan(), this.is("function") && !this.tok.nl))) {
            this.scan();
            this.scan();
            const gen = this.eat("*");
            return this.func(at, { name: this.tok.t === "name" ? this.name() : "", async: true, gen });
          }
          break;
        case "class":
          this.scan();
          return this.class(at);
        case "new": {
          this.scan();
          if (this.eat(".")) {
            this.need("target");
            return { k: "target", at };
          }
          const f = this.is("new") ? this.primary() : this.calls(this.primary(), true);
          return { k: "new", f, args: this.is("(") ? this.args() : [], at };
        }
        case "this":
          this.scan();
          return { k: "this", at };
        case "super":
          this.scan();
          return { k: "super", at };
        case "null":
        case "true":
        case "false":
          this.scan();
          return { k: "val", v: { null: null, true: true, false: false }[v], at };
        case "import":
          this.scan();
          if (this.eat(".")) {
            this.need("meta");
            return { k: "meta", at };
          }
          if (!this.is("(")) throw new Bad("Cannot use import statement outside a module", at, 6);
          return { k: "import", args: this.args(), at };
      }
      if (RESERVED.has(v)) this.unexpected();
      this.scan();
      return { k: "id", v, at };
    }
    object(at) {
      const list = [];
      while (!this.eat("}")) {
        if (this.eat("...")) list.push({ spread: this.assign() });
        else {
          const m = this.member(false);
          if (!m.method) {
            if (this.eat(":")) m.v = this.assign();
            else if (m.plain && !RESERVED.has(m.key.v)) {
              m.v = { k: "id", v: m.key.v, at: m.nameAt };
              if (this.is("=")) {
                this.scan();
                m.v = { k: "set", op: "=", p: { k: "pname", v: m.key.v }, e: this.assign(), at: m.nameAt };
              }
            } else this.unexpected();
          }
          list.push(m);
        }
        if (!this.is("}")) this.need(",");
      }
      return { k: "obj", list, at };
    }
    /* -------- statements */
    program(module) {
      this.module = module;
      const list = [];
      while (this.tok.t !== "eof") list.push(this.statement());
      this.twice(list);
      return list;
    }
    /** Names that are declared twice. */
    twice(list) {
      const seen = new Map();
      const names = (p) =>
        !p
          ? []
          : p.k === "pname"
            ? [p]
            : p.k === "rest" || p.k === "por"
              ? names(p.p)
              : (p.list || []).flatMap((x) => names(p.k === "pobj" ? x.rest || x.p : x));
      for (const st of list) {
        const all =
          st.k === "decl"
            ? st.list.flatMap((d) => names(d.p).map((x) => [x.v, x.at, st.kind !== "var"]))
            : st.k === "class" && st.name
              ? [[st.name, st.at, true]]
              : [];
        for (const [v, at, own] of all) {
          if (seen.has(v) && (own || seen.get(v)))
            throw new Bad(`Identifier '${v}' has already been declared`, at, v.length);
          seen.set(v, own || !!seen.get(v));
        }
      }
    }
    block() {
      const { list } = this.body();
      this.twice(list);
      return { k: "block", list };
    }
    decl(kind) {
      const { at } = this.tok;
      this.scan();
      const list = [];
      do {
        const at1 = this.tok.at;
        const p = this.pattern();
        const init = this.eat("=") ? this.assign() : null;
        if (!init && !this.is("of") && !this.is("in")) {
          if (kind === "const") throw new Bad("Missing initializer in const declaration", this.tok.at);
          if (p.k !== "pname") throw new Bad("Missing initializer in destructuring declaration", at1);
        }
        list.push({ p, init, at: at1 });
      } while (this.eat(","));
      return { k: "decl", kind, list, at };
    }
    isDecl() {
      if (this.is("var") || this.is("const")) return true;
      return this.is("let") && this.peek(() => (this.scan(), this.tok.t === "name" || /^[[{]$/.test(this.tok.v)));
    }
    statement() {
      const { t, v, at } = this.tok;
      const n = this.stmt(t, v, at);
      if (n.at === undefined) n.at = at;
      return n;
    }
    stmt(t, v, at) {
      if (t === "punc") {
        if (v === "{") return this.block();
        if (this.eat(";")) return { k: "empty" };
      }
      if (this.isDecl()) {
        const d = this.decl(v);
        this.semi();
        return d;
      }
      const cond = () => {
        this.need("(");
        const e = this.expression();
        this.need(")");
        return e;
      };
      if (t === "name")
        switch (v) {
          case "function":
          case "class": {
            const e = this.primary();
            return Object.assign(e, { stmt: true });
          }
          case "async":
            if (this.peek(() => (this.scan(), this.is("function") && !this.tok.nl)))
              return Object.assign(this.primary(), { stmt: true });
            break;
          case "if": {
            this.scan();
            const c = cond();
            const a = this.statement();
            return { k: "if", c, a, b: this.eat("else") ? this.statement() : null };
          }
          case "for":
            return this.for();
          case "while": {
            this.scan();
            const c = cond();
            return { k: "while", c, body: this.statement() };
          }
          case "do": {
            this.scan();
            const body = this.statement();
            this.need("while");
            const c = cond();
            this.eat(";");
            return { k: "do", c, body };
          }
          case "return": {
            if (!this.depth.fn && this.module) throw new Bad("Illegal return statement", at, 6);
            this.scan();
            const none = this.is(";") || this.is("}") || this.tok.t === "eof" || this.tok.nl;
            const e = none ? null : this.expression();
            this.semi();
            return { k: "return", e };
          }
          case "break":
          case "continue": {
            this.scan();
            const label = this.tok.t === "name" && !this.tok.nl && !RESERVED.has(this.tok.v) ? this.name() : null;
            this.semi();
            return { k: v, label };
          }
          case "throw": {
            this.scan();
            if (this.tok.nl) throw new Bad("Illegal newline after throw", at);
            const e = this.expression();
            this.semi();
            return { k: "throw", e };
          }
          case "try": {
            this.scan();
            const body = this.block();
            let p = null;
            let c = null;
            if (this.eat("catch")) {
              if (this.eat("(")) {
                p = this.pattern();
                this.need(")");
              }
              c = this.block();
            }
            const f = this.eat("finally") ? this.block() : null;
            if (!c && !f) throw new Bad("Missing catch or finally after try", this.tok.at);
            return { k: "try", body, p, c, f };
          }
          case "switch": {
            this.scan();
            const e = cond();
            this.need("{");
            const cases = [];
            while (!this.eat("}")) {
              const c = this.eat("default") ? null : (this.need("case"), this.expression());
              this.need(":");
              const list = [];
              while (!this.is("case") && !this.is("default") && !this.is("}")) list.push(this.statement());
              cases.push({ c, list });
            }
            return { k: "switch", e, cases };
          }
          case "debugger":
            this.scan();
            this.semi();
            return { k: "empty" };
          case "import":
            if (this.peek(() => (this.scan(), !this.is("(") && !this.is(".")))) return this.import(at);
            break;
          case "export":
            return this.export(at);
        }
      const e = this.expression();
      if (e.k === "id" && this.is(":")) {
        this.scan();
        return Object.assign(this.statement(), { label: e.v });
      }
      this.semi();
      return { k: "expr", e };
    }
    for() {
      this.scan();
      const wait = this.eat("await");
      this.need("(");
      let init = null;
      const { at } = this.tok;
      if (!this.is(";")) {
        this.noIn = true;
        if (this.isDecl()) init = this.decl(this.tok.v);
        else init = { k: "expr", e: this.expression(), at };
        this.noIn = false;
      }
      if (this.is("of") || this.is("in")) {
        const { v } = this.tok;
        this.scan();
        const e = this.expression();
        this.need(")");
        const p = init.k === "decl" ? init.list[0].p : this.toPattern(init.e);
        return { k: v === "of" ? "forof" : "forin", kind: init.kind, p, e, wait, body: this.statement() };
      }
      this.need(";");
      const c = this.is(";") ? null : this.expression();
      this.need(";");
      const next = this.is(")") ? null : this.expression();
      this.need(")");
      return { k: "for", init, c, next, body: this.statement() };
    }
    import(at) {
      if (!this.module) throw new Bad("Cannot use import statement outside a module", at, 6);
      this.scan();
      const names = [];
      if (this.tok.t !== "str") {
        do {
          if (this.eat("*")) {
            this.need("as");
            names.push(["*", this.name()]);
          } else if (this.eat("{")) {
            while (!this.eat("}")) {
              const from = this.tok.t === "str" ? this.key().v : this.word();
              names.push([from, this.eat("as") ? this.name() : from]);
              if (!this.is("}")) this.need(",");
            }
          } else names.push(["default", this.name()]);
        } while (this.eat(","));
        this.need("from");
      }
      const from = this.tok;
      if (from.t !== "str") this.unexpected();
      this.scan();
      this.semi();
      return { k: "from", names, mod: from.v, at };
    }
    export(at) {
      if (!this.module) throw new Bad("Unexpected token 'export'", at, 6);
      this.scan();
      if (this.eat("default")) {
        const at1 = this.tok.at;
        const e = this.assign();
        this.semi();
        return { k: "out", e, at: at1 };
      }
      if (this.eat("{")) {
        const names = [];
        while (!this.eat("}")) {
          const v = this.word();
          names.push([v, this.eat("as") ? this.word() : v]);
          if (!this.is("}")) this.need(",");
        }
        this.semi();
        return { k: "outs", names };
      }
      return { k: "out", st: this.statement() };
    }
  }
  const parse = (src, { module = false } = {}) => new Parser(src).program(module);

  /** The names that a program declares with let, const and class at its top. */
  const lexical = (list) => {
    const names = (p) =>
      !p
        ? []
        : p.k === "pname"
          ? [p.v]
          : p.p
            ? names(p.p)
            : (p.list || []).flatMap((x) => names(x && (x.rest || x.p || x)));
    return list.flatMap((n) =>
      n.k === "decl" && n.kind !== "var"
        ? n.list.flatMap((d) => names(d.p))
        : n.k === "class" && n.stmt && n.name
          ? [n.name]
          : [],
    );
  };

  /* ================================================================ promises */
  /* Of our own, because a command must have its result at once: the jobs wait in the realm's queue. */
  function promises(realm) {
    class Promise {
      constructor(f) {
        this.state = "pending";
        this.jobs = [];
        /** @type {any} */
        this.value = undefined;
        this.seen = false; // somebody looks after it
        for (const k of ["state", "jobs", "value", "seen"])
          Object.defineProperty(this, k, { enumerable: false, writable: true, value: this[k] });
        let done = false;
        const once = (g) => (v) => {
          if (done) return;
          done = true;
          g(v);
        };
        const no = once((e) => this.settle("rejected", e));
        try {
          f(
            once((v) => this.follow(v)),
            no,
          );
        } catch (e) {
          if (e instanceof Endless || e instanceof Exit) throw e;
          no(e);
        }
      }
      follow(v) {
        if (v && (typeof v === "object" || typeof v === "function")) {
          let then;
          try {
            ({ then } = v);
          } catch (e) {
            return this.settle("rejected", e);
          }
          if (typeof then === "function")
            return void realm.micro.push(() => {
              let done = false;
              const once = (g) => (x) => {
                if (!done) g(x);
                done = true;
              };
              try {
                then.call(
                  v,
                  once((x) => this.follow(x)),
                  once((e) => this.settle("rejected", e)),
                );
              } catch (e) {
                once((x) => this.settle("rejected", x))(e);
              }
            });
        }
        this.settle("fulfilled", v);
      }
      settle(state, value) {
        Object.assign(this, { state, value });
        if (state === "rejected") realm.mark(value);
        if (state === "rejected" && !this.seen) realm.lost.push(this);
        for (const j of this.jobs) realm.micro.push(j);
        this.jobs = [];
      }
      then(ok, no) {
        this.seen = true;
        const next = new Promise(() => {});
        const job = () => {
          const f = this.state === "fulfilled" ? ok : no;
          if (typeof f !== "function")
            return this.state === "fulfilled"
              ? next.settle("fulfilled", this.value)
              : next.settle("rejected", this.value);
          try {
            next.follow(f(this.value));
          } catch (e) {
            if (e instanceof Endless || e instanceof Exit) throw e;
            next.settle("rejected", e);
          }
        };
        if (this.state === "pending") this.jobs.push(job);
        else realm.micro.push(job);
        return next;
      }
      catch(no) {
        return this.then(undefined, no);
      }
      finally(f) {
        return this.then(
          (v) => Promise.resolve(f()).then(() => v),
          (e) =>
            Promise.resolve(f()).then(() => {
              throw e;
            }),
        );
      }
      static resolve(v) {
        return v instanceof Promise ? v : new Promise((ok) => ok(v));
      }
      static reject(e) {
        return new Promise((ok, no) => no(e));
      }
      static all(list) {
        return Promise.many(list, (all, i, set, no) => [(v) => set(v), no]);
      }
      static allSettled(list) {
        return Promise.many(list, (all, i, set) => [
          (value) => set({ status: "fulfilled", value }),
          (reason) => set({ status: "rejected", reason }),
        ]);
      }
      static many(list, how) {
        return new Promise((ok, no) => {
          const all = [...list];
          const out = new Array(all.length);
          let left = all.length;
          if (!left) ok(out);
          all.forEach((p, i) => {
            const set = (v) => {
              out[i] = v;
              if (!--left) ok(out);
            };
            Promise.resolve(p).then(...how(all, i, set, no));
          });
        });
      }
      static race(list) {
        return new Promise((ok, no) => {
          for (const p of list) Promise.resolve(p).then(ok, no);
        });
      }
      static any(list) {
        return new Promise((ok, no) => {
          const all = [...list];
          const errors = [];
          for (const p of all)
            Promise.resolve(p).then(ok, (e) => {
              errors.push(e);
              if (errors.length === all.length) no(new AggregateError(errors, "All promises were rejected"));
            });
        });
      }
      static withResolvers() {
        const o = {};
        o.promise = new Promise((resolve, reject) => Object.assign(o, { resolve, reject }));
        return o;
      }
    }
    return Promise;
  }

  /* ================================================================ the interpreter */
  /** process.exit() */
  class Exit extends Error {
    constructor(code) {
      super("exit");
      this.code = code;
    }
  }
  const BREAK = { how: "break" };
  const NEXT = { how: "continue" };
  const LIMIT = 4e6;
  const META = new WeakMap(); // a function of the program → where it comes from
  const PRIVATE = new WeakMap(); // an object → its #fields

  class Scope {
    constructor(up, fn = null) {
      this.v = new Map();
      this.up = up;
      this.fn = fn || (up && up.fn); // {self, target, home, made}: `this` and its company
    }
    find(name) {
      let s = this;
      while (s) {
        const b = s.v.get(name);
        if (b) return b;
        s = s.up;
      }
      return null;
    }
    let(name, v, fixed = false) {
      this.v.set(name, { v, fixed, ready: true });
    }
  }
  /** The names of `var` in a body, through blocks but not through functions. */
  function varsOf(list) {
    if (list.vars) return list.vars;
    const out = new Set();
    const names = (p) => {
      if (!p) return;
      if (p.k === "pname") out.add(p.v);
      else if (p.p) names(p.p);
      else for (const x of p.list || []) names(x && (x.rest || x.p || x));
    };
    const walk = (n, deep) => {
      if (!n) return;
      if (n.k === "decl" && n.kind === "var") for (const d of n.list) names(d.p);
      if ((n.k === "forof" || n.k === "forin") && n.kind === "var") names(n.p);
      if (n.k === "func" && n.stmt && deep) out.add(n.name);
      if (n.k === "func" || n.k === "class") return;
      for (const k of ["a", "b", "body", "init", "c", "f", "st"]) if (n[k] && n[k].k) walk(n[k], true);
      if (n.k === "block" || n.k === "switch") for (const x of n.list || n.cases.flatMap((c) => c.list)) walk(x, true);
    };
    for (const x of list) walk(x, false);
    Object.defineProperty(list, "vars", { value: [...out] });
    return list.vars;
  }

  class Realm {
    /* o: {file, src, rounds} */
    constructor(o) {
      this.o = o;
      this.steps = 0;
      this.micro = [];
      this.ticks = [];
      this.lost = []; // promises that were rejected and that nobody looked after
      this.frames = [];
      this.born = new WeakMap(); // an error → where it was made
      this.running = null; // the promise of the async function that goes on
      this.big = 0; // bytes: what was made last, and all that stays in a list
      this.held = 0;
      /** @type {((bytes: number) => void) | null} */
      this.full = null;
      this.global = new Scope(null);
      /** @type {any} */
      this.globals = {};
      this.Promise = promises(this);
    }
    /* -------- errors */
    /** Text of the frames: the functions of the program, then those of Node.js, then who awaits. */
    trace(skip = 0) {
      const out = [];
      const say = (f, before = "") => {
        const at = `${f.file.name}:${this.place(f).join(":")}`;
        out.push(f.name ? `${before}${f.name} (${at})` : before + at);
      };
      for (let i = this.frames.length - 1 - skip; i >= 0; i--) {
        const f = this.frames[i];
        if (f.node) out.push(...f.node);
        else say(f);
      }
      for (let p = this.running; p && p.waiter; p = p.waiter.p) say(p.waiter.frame, "async ");
      return out
        .slice(0, 10)
        .map((l) => `\n    at ${l}`)
        .join("");
    }
    place({ file, at }) {
      const head = file.src.slice(0, at).split("\n");
      return [head.length, head[head.length - 1].length + 1];
    }
    /** An error gets the stack of the program instead of the simulator's own. */
    mark(e, target) {
      if (!(e instanceof Error) || e instanceof Exit || e instanceof Endless || this.marked.has(e)) return e;
      this.marked.add(e);
      // the constructors of the error's own class are left out
      let skip = 0;
      const top = () => this.frames[this.frames.length - 1 - skip];
      while (target && top() && top().ctor === target) skip++;
      if (top()) this.born.set(e, Object.assign({}, top()));
      const trace = this.trace(skip);
      const is = (value) =>
        Object.defineProperty(e, "stack", { value, writable: true, configurable: true, enumerable: false });
      // name and message are read when somebody asks for the stack
      Object.defineProperty(e, "stack", {
        configurable: true,
        enumerable: false,
        get: () =>
          is(`${errorName(e)}${e.message ? `: ${e.message}` : ""}${/** @type {any} */ (e).trail || ""}${trace}`).stack,
        set: is,
      });
      return e;
    }
    get marked() {
      return this.seenErrors || (this.seenErrors = new WeakSet());
    }
    at(n) {
      const f = this.frames[this.frames.length - 1];
      if (f) f.at = n;
    }
    fail(Kind, text, at) {
      if (at !== undefined) this.at(at);
      this.thrown = this.frames.length ? Object.assign({}, this.frames[this.frames.length - 1]) : null;
      return this.mark(new Kind(text));
    }
    /* -------- declarations */
    hoist(list, s) {
      for (const st of list) {
        const n = st.k === "out" && st.st ? st.st : st;
        if (n.k === "decl" && n.kind !== "var")
          for (const d of n.list) this.names(d.p, (v) => s.v.set(v, { ready: false }));
        else if (n.k === "class" && n.stmt && n.name) s.v.set(n.name, { ready: false });
      }
      for (const st of list) {
        const n =
          st.k === "out" && (st.st || (st.e.k === "func" && st.e.name && !st.e.arrow && st.e)) ? st.st || st.e : st;
        if (n.k === "func" && (n.stmt || st.k === "out") && n.name) s.let(n.name, this.func(n, s));
      }
    }
    names(p, f) {
      if (!p) return;
      if (p.k === "pname") f(p.v);
      else if (p.p) this.names(p.p, f);
      else for (const x of p.list || []) if (x) this.names(x.rest || (p.k === "pobj" ? x.p : x), f);
    }
    /** Gives a value to a pattern. how: "let" | "const" | "var" | null (to what exists already). */
    *bind(p, v, s, how) {
      switch (p.k) {
        case "pname": {
          if (how === "let" || how === "const") {
            s.v.set(p.v, { v, fixed: how === "const", ready: true });
            return;
          }
          const b = s.find(p.v);
          if (!b) throw this.fail(ReferenceError, `${p.v} is not defined`, p.at);
          if (!b.ready && how !== "var")
            throw this.fail(ReferenceError, `Cannot access '${p.v}' before initialization`, p.at);
          if (b.fixed) throw this.fail(TypeError, "Assignment to constant variable.", p.at);
          b.v = v;
          return;
        }
        case "pget":
          return void (yield* this.put(p.n, v, s));
        case "por":
          return yield* this.bind(p.p, v === undefined ? this.named(yield* this.ev(p.or, s), p.p) : v, s, how);
        case "plist": {
          if (v === null || v === undefined || typeof v[Symbol.iterator] !== "function")
            throw this.fail(TypeError, `${v === null || v === undefined ? v : "object"} is not iterable`, p.at);
          const it = v[Symbol.iterator]();
          let done = false;
          const next = () => {
            if (done) return undefined;
            const r = it.next();
            ({ done } = r);
            return done ? undefined : r.value;
          };
          for (const x of p.list) {
            if (x === null) next();
            else if (x.k === "rest") {
              const rest = [];
              for (;;) {
                const y = next();
                if (done) break;
                rest.push(y);
              }
              yield* this.bind(x.p, rest, s, how);
            } else yield* this.bind(x, next(), s, how);
          }
          return;
        }
        case "pobj": {
          if (v === null || v === undefined) {
            const first = p.list[0] && p.list[0].key;
            throw this.fail(
              TypeError,
              first && first.v
                ? `Cannot destructure property '${first.v}' of '${v}' as it is ${v}.`
                : `Cannot destructure '${v}' as it is ${v}.`,
              p.list[0] && p.list[0].p ? p.list[0].p.at : p.at,
            );
          }
          const used = new Set();
          for (const x of p.list) {
            if (x.rest) {
              yield* this.bind(x.rest, Object.fromEntries(Object.entries(v).filter(([k]) => !used.has(k))), s, how);
              continue;
            }
            const key = x.key.e ? yield* this.ev(x.key.e, s) : x.key.v;
            used.add(String(key));
            yield* this.bind(x.p, v[key], s, how);
          }
        }
      }
    }
    /** A function without a name gets that of its variable. */
    named(v, p) {
      if (typeof v === "function" && META.has(v) && !v.name && p && p.k === "pname") nameOf(v, p.v);
      return v;
    }
    /* -------- functions */
    func(n, s, home = null) {
      const realm = this;
      const meta = { n, s, home, file: this.file };
      let f;
      if (n.arrow) f = (...args) => realm.enter(meta, undefined, args);
      else if (n.method || n.async || n.gen)
        ({ f } = {
          f(...args) {
            return realm.enter(meta, this, args);
          },
        });
      else
        f = function (...args) {
          return new.target ? realm.build(f, args, new.target) : realm.enter(meta, this, args);
        };
      META.set(f, meta);
      meta.f = f;
      nameOf(f, n.name || "");
      const size = n.params.findIndex((p) => p.k === "por" || p.k === "rest");
      Object.defineProperty(f, "length", { value: size < 0 ? n.params.length : size, configurable: true });
      return f;
    }
    /** Runs a function that is called: from the program or from JavaScript itself (list.map(f)). */
    enter(meta, self, args, made = null) {
      const { n } = meta;
      if (n.gen) return this.generator(meta, self, args);
      if (n.async) return this.later(this.run(meta, self, args));
      const r = this.run(meta, self, args, made).next();
      if (!r.done) throw new Error("a function that is not async has waited");
      return r.value;
    }
    frame(meta, self, made) {
      const { n, f } = meta;
      const name = (f && f.name) || "";
      const cls =
        !n.arrow &&
        self &&
        typeof self === "object" &&
        n.method &&
        self.constructor &&
        self.constructor.name !== "Object"
          ? `${self.constructor.name}.`
          : n.method && self && typeof self === "object"
            ? "Object."
            : "";
      return {
        file: meta.file,
        at: n.at,
        name: made
          ? `new ${name}`
          : name
            ? `${n.async && !cls ? "" : ""}${cls}${name}`
            : cls
              ? `${cls}<anonymous>`
              : this.role || "",
      };
    }
    strict(n, file) {
      if (file.module) return true;
      const own = (list) => {
        const [st] = list;
        return !!st && st.k === "expr" && st.e.k === "val" && st.e.v === "use strict";
      };
      return own(n.body) || (file.tree ? own(file.tree) : false);
    }
    *run(meta, who, args, made = null) {
      const { n, s } = meta;
      // a plain function that is called without an object gets globalThis, unless it is strict
      const self = who === undefined && !n.arrow && !n.method && !this.strict(n, meta.file) ? this.globals : who;
      const scope = new Scope(s, n.arrow ? null : { self, home: meta.home, target: made && made.target, made });
      this.frames.push(Object.assign(this.frame(meta, self, made), made ? { ctor: made.target } : {}));
      this.role = "";
      const wasFile = this.file;
      this.file = meta.file;
      try {
        if (!n.arrow) scope.let("arguments", argumentsOf(args));
        for (let i = 0; i < n.params.length; i++) {
          const p = n.params[i];
          if (p.k === "rest") yield* this.bind(p.p, args.slice(i), scope, "let");
          else yield* this.bind(p, args[i], scope, "let");
        }
        for (const v of varsOf(n.body)) if (!scope.v.has(v)) scope.let(v, undefined);
        this.hoist(n.body, scope);
        const r = yield* this.list(n.body, scope);
        return r && r.how === "return" ? r.v : undefined;
      } catch (e) {
        this.mark(e);
        throw e;
      } finally {
        this.frames.pop();
        this.file = wasFile;
      }
    }
    /** An async function: runs until its first await, the rest follows from the queue. */
    later(it) {
      const { Promise } = this;
      let me = null;
      let first = null;
      const start = new Promise((ok, no) => {
        let own = null;
        const go = (how, v) => {
          const was = this.frames;
          const wasFile = this.file;
          const { running } = this;
          if (own) {
            [this.frames, this.file] = own;
            this.running = me;
          }
          let r;
          try {
            r = it[how](v);
          } catch (e) {
            this.running = running;
            if (own) [this.frames, this.file] = [was, wasFile];
            if (e instanceof Endless || e instanceof Exit) throw e;
            return no(e);
          }
          const top = this.frames;
          this.running = running;
          if (r.done) {
            if (own) [this.frames, this.file] = [was, wasFile];
            return ok(r.value);
          }
          // it waits: its frame is put aside
          if (!own) {
            own = [[top.pop()], this.file];
            this.file = wasFile;
          } else {
            own = [top, this.file];
            [this.frames, this.file] = [was, wasFile];
          }
          const { wait } = r.value;
          if (wait instanceof Promise) hidden(wait, "waiter", { p: me, frame: own[0][own[0].length - 1] });
          Promise.resolve(wait).then(
            (x) => go("next", x),
            (e) => go("throw", e),
          );
        };
        first = go;
      });
      me = start;
      first("next");
      return start;
    }
    /** function*: an iterator; async function*: one of promises. */
    generator(meta, self, args) {
      const it = this.run(meta, self, args);
      const realm = this;
      const { Promise } = this;
      const plain = (how) => (v) => {
        const r = it[how](v);
        return r.done ? { value: r.value, done: true } : { value: r.value.give, done: false };
      };
      const out = {
        next: plain("next"),
        throw: plain("throw"),
        return: (v) => (it.return(v), { value: v, done: true }),
      };
      if (!meta.n.async)
        return Object.assign(
          Object.create({
            [Symbol.iterator]() {
              return out;
            },
          }),
          out,
        );
      const later = (how) => (v) =>
        new Promise((ok, no) => {
          const go = (h, x) => {
            let r;
            try {
              r = it[h](x);
            } catch (e) {
              return no(realm.mark(e));
            }
            if (r.done) return ok({ value: r.value, done: true });
            if ("give" in r.value) return ok({ value: r.value.give, done: false });
            Promise.resolve(r.value.wait).then(
              (y) => go("next", y),
              (e) => go("throw", e),
            );
          };
          go(how, v);
        });
      const o = {
        next: later("next"),
        throw: later("throw"),
        return: (v) => Promise.resolve({ value: v, done: true }),
      };
      return Object.assign(
        Object.create({
          [Symbol.asyncIterator]() {
            return o;
          },
        }),
        o,
      );
    }
    /** new F(…) */
    build(F, args, target = F) {
      const meta = META.get(F);
      if (
        typeof F !== "function" ||
        (meta && (meta.n.arrow || meta.n.method || meta.n.async || meta.n.gen) && !meta.cls)
      )
        throw new TypeError(`${F && F.name ? F.name : typeof F} is not a constructor`);
      if (!meta) {
        const o = Reflect.construct(F, args, target);
        if (o instanceof Error) this.mark(o, target);
        return o;
      }
      const { cls } = meta;
      if (cls && cls.base) {
        const made = { target, meta, self: undefined };
        if (!cls.make) {
          const self = this.build(Object.getPrototypeOf(F), args, target);
          this.fields(cls, self);
          return self;
        }
        const r = this.enter(
          Object.assign({}, meta, { n: cls.make, s: cls.s, home: F.prototype }),
          undefined,
          args,
          made,
        );
        if (r && typeof r === "object") return r;
        if (made.self === undefined)
          throw this.fail(
            ReferenceError,
            "Must call super constructor in derived class before accessing 'this' or returning from derived constructor",
          );
        return made.self;
      }
      const self = Object.create(target.prototype || Object.prototype);
      if (cls) {
        this.fields(cls, self);
        if (cls.make)
          this.enter(Object.assign({}, meta, { n: cls.make, s: cls.s, home: F.prototype }), self, args, {
            target,
            meta,
            self,
          });
        return self;
      }
      const r = this.enter(meta, self, args, { target, meta, self });
      return r && (typeof r === "object" || typeof r === "function") ? r : self;
    }
    fields(cls, self) {
      for (const m of cls.list) {
        if (m.static || m.method || m.block) {
          if (m.method && !m.static && m.key.v && m.key.v[0] === "#")
            this.secret(self)[m.key.v] = this.func(m.v, cls.s, cls.proto);
          continue;
        }
        const s = new Scope(cls.s, { self, home: cls.proto });
        const v = m.v ? this.now(this.ev(m.v, s)) : undefined;
        if (m.key.v && m.key.v[0] === "#") this.secret(self)[m.key.v] = v;
        else
          Object.defineProperty(self, m.key.e ? this.now(this.ev(m.key.e, s)) : m.key.v, {
            value: this.named(v, { k: "pname", v: m.key.v }),
            enumerable: true,
            writable: true,
            configurable: true,
          });
      }
    }
    secret(o) {
      if (!PRIVATE.has(o)) PRIVATE.set(o, {});
      return PRIVATE.get(o);
    }
    now(it) {
      return it.next().value;
    }
    *class(n, s) {
      const base = n.base ? yield* this.ev(n.base, s) : null;
      if (n.base && base !== null && typeof base !== "function")
        throw this.fail(TypeError, `Class extends value ${this.show(base)} is not a constructor or null`, n.base.at);
      const realm = this;
      const inner = new Scope(s);
      const made = n.list.find((m) => m.method && !m.static && m.key.v === "constructor");
      const cls = { base: n.base, list: n.list, s: inner, make: made && made.v, proto: null };
      const f = {
        [n.name]: function (...args) {
          if (!new.target) throw new TypeError(`Class constructor ${n.name} cannot be invoked without 'new'`);
          return realm.build(f, args, new.target);
        },
      }[n.name];
      nameOf(f, n.name);
      META.set(f, { n: { params: [], body: [], at: n.at }, s: inner, cls, file: this.file, f });
      if (base) {
        Object.setPrototypeOf(f, base);
        f.prototype = Object.create(base.prototype, {
          constructor: { value: f, writable: true, configurable: true, enumerable: false },
        });
      }
      cls.proto = f.prototype;
      if (n.name) inner.let(n.name, f, true);
      for (const m of n.list) {
        if (m === made) continue;
        const on = m.static ? f : f.prototype;
        const self = new Scope(inner, { self: f, home: m.static ? Object.getPrototypeOf(f) : f.prototype });
        if (m.block) {
          yield* this.list(m.block, self);
          continue;
        }
        if (!m.method && !m.static) continue;
        const key = m.key.e ? yield* this.ev(m.key.e, self) : m.key.v;
        const v = m.method ? this.func(m.v, inner, on) : m.v ? yield* this.ev(m.v, self) : undefined;
        if (typeof key === "string" && key[0] === "#") {
          if (m.static) this.secret(f)[key] = v;
          continue;
        }
        if (m.how) Object.defineProperty(on, key, { [m.how]: v, configurable: true, enumerable: false });
        else Object.defineProperty(on, key, { value: v, writable: true, configurable: true, enumerable: !m.method });
      }
      return f;
    }
    /* -------- statements: undefined, or {how: return | break | continue, v, label} */
    *list(list, s) {
      for (const n of list) {
        const r = yield* this.exec(n, s);
        if (r) return r;
      }
      return undefined;
    }
    *block(n, s) {
      const inner = new Scope(s);
      this.hoist(n.list, inner);
      return yield* this.list(n.list, inner);
    }
    /** What a loop does with the end of its body: true = leave it with `r`. */
    leaves(r, n) {
      if (!r) return null;
      const mine = !r.label || r.label === n.label;
      if (r.how === "break" && mine) return { r: undefined };
      if (r.how === "continue" && mine) return null;
      return { r };
    }
    count() {
      if (++this.steps > LIMIT) throw new Endless();
    }
    *exec(n, s) {
      this.count();
      switch (n.k) {
        case "expr":
          this.last = yield* this.ev(n.e, s);
          return undefined;
        case "decl":
          for (const d of n.list) {
            if (!d.init && n.kind === "var") continue;
            const v = d.init ? this.named(yield* this.ev(d.init, s), d.p) : undefined;
            if (n.kind === "var") yield* this.bind(d.p, v, s, "var");
            else yield* this.declare(d.p, v, s, n.kind);
          }
          return undefined;
        case "func": {
          // a function that stands in a block is known outside of it once the block has run
          const b = !this.file.module && n.name && s.v.get(n.name);
          const out = b && s.up && s.up.find(n.name);
          if (out && !out.fixed) Object.assign(out, { v: b.v, ready: true });
          return undefined;
        }
        case "empty":
          return undefined;
        case "class":
          s.let(n.name, yield* this.class(n, s));
          return undefined;
        case "return":
          return { how: "return", v: n.e ? yield* this.ev(n.e, s) : undefined };
        case "if":
          if (yield* this.ev(n.c, s)) return yield* this.exec(n.a, s);
          return n.b ? yield* this.exec(n.b, s) : undefined;
        case "block": {
          const r = yield* this.block(n, s);
          return r && r.how === "break" && r.label && r.label === n.label ? undefined : r;
        }
        case "for": {
          let at = new Scope(s);
          if (n.init) yield* this.exec(n.init, at);
          for (;;) {
            this.count();
            if (n.c && !(yield* this.ev(n.c, at))) return undefined;
            const out = this.leaves(yield* this.exec(n.body, at), n);
            if (out) return out.r;
            // every turn has variables of its own
            const next = new Scope(s);
            for (const [k, b] of at.v) next.v.set(k, Object.assign({}, b));
            at = next;
            if (n.next) yield* this.ev(n.next, at);
          }
        }
        case "forof": {
          let list = yield* this.ev(n.e, s);
          if (list === null || list === undefined || !(list[Symbol.iterator] || (n.wait && list[Symbol.asyncIterator])))
            throw this.fail(TypeError, `${this.text(n.e)} is not iterable`, n.e.at);
          const later = n.wait && list[Symbol.asyncIterator];
          list = later ? list[Symbol.asyncIterator]() : list[Symbol.iterator]();
          for (;;) {
            this.count();
            let r = list.next();
            if (later) r = yield { wait: r };
            if (r.done) return undefined;
            const v = n.wait && !later ? yield { wait: r.value } : r.value;
            const at = new Scope(s);
            yield* this.bind(n.p, v, at, n.kind === "var" ? "var" : n.kind || null);
            const out = this.leaves(yield* this.exec(n.body, at), n);
            if (out) {
              if (list.return) list.return();
              return out.r;
            }
          }
        }
        case "forin": {
          const o = yield* this.ev(n.e, s);
          for (const k in Object(o)) {
            const at = new Scope(s);
            yield* this.bind(n.p, k, at, n.kind === "var" ? "var" : n.kind || null);
            const out = this.leaves(yield* this.exec(n.body, at), n);
            if (out) return out.r;
          }
          return undefined;
        }
        case "while":
          while (yield* this.ev(n.c, s)) {
            this.count();
            const out = this.leaves(yield* this.exec(n.body, s), n);
            if (out) return out.r;
          }
          return undefined;
        case "do":
          do {
            this.count();
            const out = this.leaves(yield* this.exec(n.body, s), n);
            if (out) return out.r;
          } while (yield* this.ev(n.c, s));
          return undefined;
        case "break":
          return n.label ? { how: "break", label: n.label } : BREAK;
        case "continue":
          return n.label ? { how: "continue", label: n.label } : NEXT;
        case "throw": {
          const e = yield* this.ev(n.e, s);
          this.at(n.at);
          this.thrown = Object.assign({}, this.frames[this.frames.length - 1]);
          throw e;
        }
        case "try": {
          let r;
          const { frames, file } = this;
          const deep = frames.length;
          try {
            try {
              r = yield* this.block(n.body, s);
            } catch (e) {
              if (e instanceof Endless || e instanceof Exit || !n.c) throw e;
              // a native stack that is full is an error of the program too
              const err = /call stack|too much recursion/i.test((e && e.message) || "")
                ? new RangeError("Maximum call stack size exceeded")
                : e;
              this.mark(err);
              this.frames = frames;
              this.file = file;
              frames.length = deep;
              const at = new Scope(s);
              if (n.p) yield* this.bind(n.p, err, at, "let");
              r = yield* this.block(n.c, at);
            }
          } finally {
            if (n.f) {
              const last = yield* this.block(n.f, s);
              // eslint-disable-next-line no-unsafe-finally
              if (last) return last;
            }
          }
          return r;
        }
        case "switch": {
          const v = yield* this.ev(n.e, s);
          const at = new Scope(s);
          for (const c of n.cases) this.hoist(c.list, at);
          let from = -1;
          for (let i = 0; i < n.cases.length && from < 0; i++)
            if (n.cases[i].c && (yield* this.ev(n.cases[i].c, at)) === v) from = i;
          if (from < 0) from = n.cases.findIndex((c) => !c.c);
          if (from < 0) return undefined;
          for (const c of n.cases.slice(from)) {
            const r = yield* this.list(c.list, at);
            if (r) return r.how === "break" && (!r.label || r.label === n.label) ? undefined : r;
          }
          return undefined;
        }
        case "from": {
          const mod = this.o.load(n.mod, this.file, n.at, true);
          for (const [from, to] of n.names) {
            const v = from === "*" ? mod.all : from === "default" ? mod.main : mod.all[from];
            if (v === undefined && from !== "default" && !(from in Object(mod.all)))
              throw this.fail(
                SyntaxError,
                `The requested module '${n.mod}' does not provide an export named '${from}'`,
                n.at,
              );
            s.let(to, v, true);
          }
          return undefined;
        }
        case "out": {
          const { out } = this.file;
          if (n.st) {
            yield* this.exec(n.st, s);
            const give = (v) =>
              Object.defineProperty(out, v, { get: () => s.find(v).v, enumerable: true, configurable: true });
            if (n.st.k === "decl") for (const d of n.st.list) this.names(d.p, give);
            else give(n.st.name);
          } else out.default = this.named(yield* this.ev(n.e, s), { k: "pname", v: "default" });
          return undefined;
        }
        case "outs":
          for (const [v, as] of n.names)
            Object.defineProperty(this.file.out, as, { get: () => s.find(v).v, enumerable: true, configurable: true });
          return undefined;
      }
      throw new Error(`statement ${n.k}`);
    }
    *declare(p, v, s, kind) {
      yield* this.bind(p, v, s, kind);
    }
    /* -------- expressions */
    /** The source of an expression, as error messages name it. */
    text(n) {
      switch (n.k) {
        case "id":
          return n.v;
        case "this":
          return "this";
        case "super":
          return "(intermediate value)";
        case "get":
          return `${this.text(n.o)}.${n.v}`;
        case "idx":
          return `${this.text(n.o)}[...]`;
        case "call":
          return `${this.text(n.f)}(...)`;
        case "chain":
        case "paren":
          return this.text(n.e);
        case "val":
          return typeof n.v === "string" ? `"${n.v}"` : String(n.v);
        case "arr":
          return `[${n.list.map((x) => (x ? this.text(x) : "")).join(",")}]`;
        case "obj":
          return `{${n.list.map(() => "(intermediate value)").join("")}}`;
      }
      return "(intermediate value)";
    }
    show(v) {
      return typeof v === "string"
        ? `"${v}"`
        : typeof v === "function"
          ? `class ${v.name}`
          : v && typeof v === "object"
            ? "#<Object>"
            : String(v);
    }
    read(o, key, n) {
      if (o === null || o === undefined)
        throw this.fail(
          TypeError,
          `Cannot read properties of ${o} (reading '${typeof key === "symbol" ? String(key) : key}')`,
          n.keyAt || n.at,
        );
      if (typeof key === "string" && key[0] === "#" && n.k === "get") {
        const own = PRIVATE.get(o);
        if (!own || !(key in own))
          throw this.fail(
            TypeError,
            `Cannot read private member ${key} from an object whose class did not declare it`,
            n.keyAt,
          );
        return own[key];
      }
      if (typeof o === "function" && key === "constructor" && !META.has(o)) return this.Function;
      const v = o[key];
      return v === Function ? this.Function : v;
    }
    get Function() {
      return (
        this.fn ||
        (this.fn = function Function() {
          throw new EvalError("Code generation from strings disallowed for this context");
        })
      );
    }
    *put(n, v, s) {
      const o = yield* this.ev(n.o, s);
      const key = n.k === "get" ? n.v : yield* this.ev(n.i, s);
      return this.store(o, key, v, n);
    }
    store(o, key, v, n) {
      if (o === null || o === undefined)
        throw this.fail(TypeError, `Cannot set properties of ${o} (setting '${String(key)}')`, n.keyAt || n.at);
      if (typeof key === "string" && key[0] === "#" && n.k === "get") return (this.secret(o)[key] = v);
      if (typeof v === "function" && META.has(v) && !v.name && typeof key === "string") nameOf(v, key);
      if ((typeof o === "object" || typeof o === "function") && !Reflect.set(o, key, v, o) && this.file.module)
        throw this.fail(
          TypeError,
          `Cannot assign to read only property '${String(key)}' of object '[object Object]'`,
          n.keyAt,
        );
      return v;
    }
    *args(list, s) {
      const out = [];
      for (const a of list)
        if (a.k === "spread") {
          const v = yield* this.ev(a.e, s);
          if (v === null || v === undefined || !v[Symbol.iterator])
            throw this.fail(TypeError, "Spread syntax requires ...iterable[Symbol.iterator] to be a function", a.at);
          out.push(...v);
        } else out.push(yield* this.ev(a, s));
      return out;
    }
    *ev(n, s) {
      switch (n.k) {
        case "val":
          return n.v;
        case "id": {
          const b = s.find(n.v);
          if (b) {
            if (!b.ready) throw this.fail(ReferenceError, `Cannot access '${n.v}' before initialization`, n.at);
            return b.v;
          }
          if (n.v === "undefined") return undefined;
          if (this.globals && n.v in this.globals) return this.globals[n.v];
          throw this.fail(ReferenceError, `${n.v} is not defined`, n.at);
        }
        case "tpl": {
          let out = n.t.text[0];
          for (let i = 0; i < n.t.values.length; i++) {
            const v = yield* this.ev(n.t.values[i], s);
            if (typeof v === "symbol") throw this.fail(TypeError, "Cannot convert a Symbol value to a string", n.at);
            out += `${v}${n.t.text[i + 1]}`;
          }
          return out;
        }
        case "tag": {
          const f = yield* this.ev(n.f, s);
          const values = [];
          for (const v of n.t.values) values.push(yield* this.ev(v, s));
          return f(Object.assign(n.t.text.slice(), { raw: n.t.raw }), ...values);
        }
        case "re":
          return new RegExp(n.v[0], n.v[1]);
        case "paren":
          return yield* this.ev(n.e, s);
        case "seq": {
          let v;
          for (const x of n.list) v = yield* this.ev(x, s);
          return v;
        }
        case "arr": {
          const out = [];
          for (const x of n.list)
            if (x === null) out.length++;
            else if (x.k === "spread") out.push(...(yield* this.args([x], s)));
            else out.push(yield* this.ev(x, s));
          return out;
        }
        case "obj": {
          const o = {};
          for (const m of n.list) {
            if (m.spread) {
              Object.assign(o, yield* this.ev(m.spread, s));
              continue;
            }
            const key = m.key.e ? yield* this.ev(m.key.e, s) : m.key.v;
            const v = m.method ? this.func(m.v, s, Object.prototype) : yield* this.ev(m.v, s);
            if (typeof v === "function" && META.has(v) && !v.name) nameOf(v, String(key));
            if (m.how) Object.defineProperty(o, key, { [m.how]: v, configurable: true, enumerable: true });
            else if (key === "__proto__" && !m.method) Object.setPrototypeOf(o, v);
            else o[key] = v;
          }
          return o;
        }
        case "func": {
          if (n.name && !n.arrow) {
            const own = new Scope(s);
            const f = this.func(n, own);
            own.let(n.name, f);
            return f;
          }
          return this.func(n, s);
        }
        case "class":
          return yield* this.class(n, s);
        case "this": {
          if (s.fn && s.fn.made && s.fn.made.meta.cls && s.fn.made.meta.cls.base) {
            if (s.fn.made.self === undefined)
              throw this.fail(
                ReferenceError,
                "Must call super constructor in derived class before accessing 'this' or returning from derived constructor",
                n.at,
              );
            return s.fn.made.self;
          }
          return s.fn ? s.fn.self : undefined;
        }
        case "target":
          return s.fn ? s.fn.target || undefined : undefined;
        case "meta":
          return this.file.meta;
        case "import": {
          const [name] = yield* this.args(n.args, s);
          const { Promise } = this;
          return new Promise((ok) => ok(this.o.load(name, this.file, n.at, true).all));
        }
        case "chain": {
          const r = yield* this.chain(n.e, s);
          return r === NOTHING ? undefined : r;
        }
        case "get":
        case "idx":
        case "call": {
          const r = yield* this.chain(n, s);
          return r === NOTHING ? undefined : r;
        }
        case "new": {
          const F = yield* this.ev(n.f, s);
          const args = yield* this.args(n.args, s);
          const meta = META.get(F);
          if (typeof F !== "function" || (meta && !meta.cls && (meta.n.arrow || meta.n.method || meta.n.async)))
            throw this.fail(TypeError, `${this.text(n.f)} is not a constructor`, n.at);
          this.at(n.at);
          try {
            return this.build(F, args);
          } catch (e) {
            throw this.mark(e);
          }
        }
        case "cond":
          return (yield* this.ev(n.c, s)) ? yield* this.ev(n.a, s) : yield* this.ev(n.b, s);
        case "logic": {
          const a = yield* this.ev(n.a, s);
          if (n.op === "&&" ? !a : n.op === "||" ? a : a !== null && a !== undefined) return a;
          return yield* this.ev(n.b, s);
        }
        case "bin":
          return this.bin(n.op, yield* this.ev(n.a, s), yield* this.ev(n.b, s), n);
        case "un": {
          if (n.op === "typeof" && n.e.k === "id" && !s.find(n.e.v) && !(this.globals && n.e.v in this.globals))
            return "undefined";
          if (n.op === "delete") {
            const t = n.e.k === "chain" ? n.e.e : n.e;
            if (t.k !== "get" && t.k !== "idx") return true;
            const o = yield* this.ev(t.o, s);
            return o === null || o === undefined
              ? true
              : Reflect.deleteProperty(Object(o), t.k === "get" ? t.v : yield* this.ev(t.i, s));
          }
          const v = yield* this.ev(n.e, s);
          switch (n.op) {
            case "!":
              return !v;
            case "-":
              return -v;
            case "+":
              return +v;
            case "~":
              return ~v;
            case "typeof":
              return typeof v;
          }
          return undefined;
        }
        case "step": {
          if (!/^(id|get|idx)$/.test(n.e.k))
            throw this.fail(SyntaxError, "Invalid left-hand side expression in postfix operation", n.at);
          const by = n.op === "++" ? 1 : -1;
          if (n.e.k === "id") {
            const was = yield* this.ev(n.e, s);
            const now = typeof was === "bigint" ? was + BigInt(by) : Number(was) + by;
            yield* this.bind({ k: "pname", v: n.e.v, at: n.e.at }, now, s, null);
            return n.pre ? now : typeof was === "bigint" ? was : Number(was);
          }
          const o = yield* this.ev(n.e.o, s);
          const key = n.e.k === "get" ? n.e.v : yield* this.ev(n.e.i, s);
          const was = this.read(o, key, n.e);
          const now = typeof was === "bigint" ? was + BigInt(by) : Number(was) + by;
          this.store(o, key, now, n.e);
          return n.pre ? now : typeof was === "bigint" ? was : Number(was);
        }
        case "set": {
          if (n.op === "=") {
            if (n.p.k === "pget") {
              const t = n.p.n;
              const o = yield* this.ev(t.o, s);
              const key = t.k === "get" ? t.v : yield* this.ev(t.i, s);
              return this.store(o, key, yield* this.ev(n.e, s), t);
            }
            const v = this.named(yield* this.ev(n.e, s), n.p);
            yield* this.bind(n.p, v, s, null);
            return v;
          }
          const op = n.op.slice(0, -1);
          const t = n.left;
          const o = t.k === "id" ? null : yield* this.ev(t.o, s);
          const key = t.k === "get" ? t.v : t.k === "idx" ? yield* this.ev(t.i, s) : null;
          const was = t.k === "id" ? yield* this.ev(t, s) : this.read(o, key, t);
          if (
            /^(&&|\|\||\?\?)$/.test(op) &&
            (op === "&&" ? !was : op === "||" ? was : was !== null && was !== undefined)
          )
            return was;
          const more = yield* this.ev(n.e, s);
          const v = /^(&&|\|\||\?\?)$/.test(op) ? more : this.bin(op, was, more, n);
          if (t.k === "id") yield* this.bind(n.p, v, s, null);
          else this.store(o, key, v, t);
          return v;
        }
        case "await":
          return yield { wait: yield* this.ev(n.e, s) };
        case "yield": {
          const v = n.e ? yield* this.ev(n.e, s) : undefined;
          if (!n.all) return yield { give: v };
          for (const x of v) yield { give: x };
          return undefined;
        }
        case "super":
          throw new Bad("'super' keyword unexpected here", n.at, 5);
        case "spread":
          throw new Bad("Unexpected token '...'", n.at, 3);
      }
      throw new Error(`expression ${n.k}`);
    }
    /** a.b, a[b] and a(b), with ?. on the way. */
    *chain(n, s) {
      if (n.k === "chain") return yield* this.chain(n.e, s);
      if (n.k === "get" || n.k === "idx") {
        if (n.o.k === "super") {
          const key = n.k === "get" ? n.v : yield* this.ev(n.i, s);
          return this.above(s)[key];
        }
        const o = yield* this.chain(n.o, s);
        if (o === NOTHING || (n.opt && (o === null || o === undefined))) return NOTHING;
        return this.read(o, n.k === "get" ? n.v : yield* this.ev(n.i, s), n);
      }
      if (n.k !== "call") return yield* this.ev(n, s);
      const t = n.f.k === "chain" ? n.f.e : n.f;
      let self;
      let f;
      if (t.k === "super") return yield* this.parent(n, s);
      if (t.k === "get" || t.k === "idx") {
        const up = t.o.k === "super";
        self = up ? yield* this.ev({ k: "this", at: t.at }, s) : yield* this.chain(t.o, s);
        if (self === NOTHING || (t.opt && (self === null || self === undefined))) return NOTHING;
        const key = t.k === "get" ? t.v : yield* this.ev(t.i, s);
        f = up ? this.above(s)[key] : this.read(self, key, t);
      } else f = yield* this.chain(t, s);
      if (f === NOTHING || (n.opt && (f === null || f === undefined))) return NOTHING;
      const args = yield* this.args(n.args, s);
      if (typeof f !== "function") throw this.fail(TypeError, `${this.text(t)} is not a function`, t.keyAt || t.at);
      this.at(n.at);
      this.count();
      const { frames } = this;
      const deep = frames.length;
      if (f === Array.prototype.push) this.hold();
      else if (HEAVY.has(f)) this.take(HEAVY.get(f)(self, args));
      try {
        return Reflect.apply(f, self, args);
      } catch (e) {
        if (e instanceof Endless || e instanceof Exit) throw e;
        if (this.frames === frames) frames.length = deep;
        if (!this.marked.has(e)) this.thrown = Object.assign({}, frames[deep - 1]);
        throw this.mark(e);
      }
    }
    /** Memory for n bytes at once, when that is a lot: full(bytes in use) ends a program that may not have them. */
    take(n) {
      if (!(n >= 65536)) return;
      this.big = n;
      if (this.full) this.full(this.held + n);
    }
    /** What was made last stays in a list. */
    hold() {
      this.held += this.big;
      this.big = 0;
    }
    /** What `super` stands for in a method. */
    above(s) {
      return Object.getPrototypeOf((s.fn && s.fn.home) || Object.prototype) || Object.prototype;
    }
    /** super(…) in a constructor. */
    *parent(n, s) {
      const { made } = s.fn || {};
      if (!made) throw new Bad("'super' keyword unexpected here", n.at, 5);
      const args = yield* this.args(n.args, s);
      if (made.self !== undefined) throw this.fail(ReferenceError, "Super constructor may only be called once", n.at);
      this.at(n.at);
      made.self = this.build(Object.getPrototypeOf(made.meta.f), args, made.target);
      this.fields(made.meta.cls, made.self);
      return made.self;
    }
    bin(op, a, b, n) {
      try {
        switch (op) {
          case "+":
            return a + b;
          case "-":
            return a - b;
          case "*":
            return a * b;
          case "/":
            return a / b;
          case "%":
            return a % b;
          case "**":
            return a ** b;
          case "===":
            return a === b;
          case "!==":
            return a !== b;
          case "==":
            return a == b;
          case "!=":
            return a != b;
          case "<":
            return a < b;
          case ">":
            return a > b;
          case "<=":
            return a <= b;
          case ">=":
            return a >= b;
          case "&":
            return a & b;
          case "|":
            return a | b;
          case "^":
            return a ^ b;
          case "<<":
            return a << b;
          case ">>":
            return a >> b;
          case ">>>":
            return a >>> b;
          case "instanceof":
            if (typeof b !== "function") throw new TypeError("Right-hand side of 'instanceof' is not callable");
            return a instanceof b;
          case "in":
            if (b === null || (typeof b !== "object" && typeof b !== "function"))
              throw new TypeError(`Cannot use 'in' operator to search for '${String(a)}' in ${String(b)}`);
            return a in b;
        }
      } catch (e) {
        if (e instanceof TypeError) {
          this.at(n.a ? n.a.at : n.at);
          this.thrown = Object.assign({}, this.frames[this.frames.length - 1]);
        }
        throw this.mark(e);
      }
      throw new Error(`operator ${op}`);
    }
    /* -------- files */
    /** Runs a file: {name, src, module, out, meta}. Returns a promise for a module, whose top may wait. */
    file1(file, scope, self) {
      let tree;
      try {
        tree = parse(file.src, { module: !!file.module });
      } catch (e) {
        if (!(e instanceof Bad)) throw e;
        const err = new SyntaxError(e.message);
        this.marked.add(err);
        Object.assign(err, { place: { file, at: e.at, n: e.n } });
        Object.defineProperty(err, "place", { enumerable: false });
        throw err;
      }
      Object.defineProperty(file, "tree", { value: tree, writable: true, enumerable: false });
      const meta = {
        n: { params: [], body: tree, at: 0, async: !!file.module, arrow: false, name: "" },
        s: scope,
        file,
        f: { name: file.module ? "" : "Object.<anonymous>" },
      };
      const was = this.file;
      this.file = file;
      try {
        return file.module ? this.later(this.run(meta, undefined, [])) : this.enter(meta, self, []);
      } finally {
        this.file = was;
      }
    }
    /** A line of the REPL or `node -e`: its names stay in the scope. Returns a promise with the value of the last one. */
    script(file, scope) {
      const tree = parse(file.src, { module: true });
      const realm = this;
      const meta = { n: { at: 0, arrow: true, async: true }, f: { name: "" }, file };
      const all = (function* () {
        realm.frames.push(realm.frame(meta, undefined, null));
        const was = realm.file;
        realm.file = file;
        try {
          for (const v of varsOf(tree)) if (!scope.v.has(v)) scope.let(v, undefined);
          realm.hoist(tree, scope);
          realm.last = undefined;
          yield* realm.list(tree, scope);
          return realm.last;
        } catch (e) {
          realm.mark(e);
          throw e;
        } finally {
          realm.frames.pop();
          realm.file = was;
        }
      })();
      return this.later(all);
    }
    /** The jobs that wait: process.nextTick first, then promises. */
    drain() {
      while (this.ticks.length || this.micro.length) {
        this.count();
        (this.ticks.length ? this.ticks : this.micro).shift()();
      }
    }
  }
  const NOTHING = Symbol("nothing");
  const hidden = (o, k, value) =>
    Object.defineProperty(o, k, { value, writable: true, configurable: true, enumerable: false });
  const nameOf = (f, v) => Object.defineProperty(f, "name", { value: v, configurable: true });
  const argumentsOf = (args) => args.slice();
  const errorName = (e) => (e.name === undefined ? "Error" : String(e.name));

  IG.js = { parse, lexical, Realm, Scope, Bad, Endless, Exit, META, HEAVY };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
