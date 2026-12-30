/* YAML: reads it as go-yaml does, which kubectl, helm and docker compose use (a port of libyaml's scanner and parser: the
 * errors have the same words and the same line numbers), and writes it.
 * IG.yaml.parse(text, how) and parseAll: how.v1 reads yes, no, on, off, y and n as booleans too (YAML 1.1, as kubectl and
 * helm); how.py as PyYAML does. */
(function (IG) {
  "use strict";
  const util = IG.util;

  class YAMLError extends Error {
    /** context: what was being read, from: where that begins, at: where it went wrong ({line, col}, counted from 0).
     *  late: names the line where it went wrong (go-yaml 2: kubectl, helm), not the one where it begins (go-yaml 3). */
    constructor(problem, { context = "", from = null, at = null, scanner = false, late = false } = {}) {
      const mark = [from, at][late ? "reverse" : "slice"]().find((m) => m && m.line);
      const line = mark ? mark.line + (scanner ? 1 : 0) : 0;
      super(`yaml: ${line ? `line ${line}: ` : ""}${problem}`);
      Object.assign(this, { problem, context, from, at, scanner, line });
    }
  }

  const isBreak = (c) => c === "\n" || c === "\r" || c === "\x85" || c === "\u2028" || c === "\u2029";
  const isBlank = (c) => c === " " || c === "\t";
  /** The end of a word: a blank, the end of the line or of the text. */
  const isEnd = (c) => c === undefined || isBlank(c) || isBreak(c);

  /* ================================================================ from text to tokens */
  const ESCAPES = {
    "0": "\0",
    "a": "\x07",
    "b": "\b",
    "t": "\t",
    "\t": "\t",
    "n": "\n",
    "v": "\v",
    "f": "\f",
    "r": "\r",
    "e": "\x1b",
    " ": " ",
    '"': '"',
    "'": "'",
    "\\": "\\",
    "/": "/",
    "N": "\x85",
    "_": "\xa0",
    "L": "\u2028",
    "P": "\u2029",
  };
  class Scanner {
    constructor(text, how) {
      this.src = text.replace(/^\ufeff/, "");
      this.late = !!how.v1;
      this.i = 0;
      this.line = 0;
      this.col = 0;
      this.tokens = [];
      this.taken = 0; // how many tokens the parser has had
      this.flow = 0;
      this.indent = -1;
      this.indents = [];
      this.mayKey = true; // a key may begin here
      this.keys = [{ is: false }]; // what may turn out to be a key, for each level of brackets
      this.over = false;
    }
    mark() {
      return { line: this.line, col: this.col, i: this.i };
    }
    fail(problem, context = "", from = this.mark()) {
      throw new YAMLError(problem, { context, from, at: this.mark(), scanner: true, late: this.late });
    }
    at(n = 0) {
      return this.src[this.i + n];
    }
    skip(n = 1) {
      this.i += n;
      this.col += n;
    }
    /** Takes the end of a line; every kind of it counts as \n. */
    newline() {
      const c = this.at();
      this.i += c === "\r" && this.at(1) === "\n" ? 2 : 1;
      this.col = 0;
      this.line++;
      return c === "\u2028" || c === "\u2029" ? c : "\n";
    }
    /** "---" or "..." at the beginning of a line. */
    isMarker(word) {
      return this.col === 0 && this.src.startsWith(word, this.i) && isEnd(this.at(3));
    }
    /** The next token stays where it is. */
    peek() {
      while (!this.over) {
        // a token before which a key may have to be put waits for that
        if (this.tokens.length && !this.keys.some((k) => k.is && k.number === this.taken && this.mayStill(k))) break;
        this.fetch();
      }
      return this.tokens[0];
    }
    next() {
      const t = this.peek();
      this.tokens.shift();
      this.taken++;
      return t;
    }
    add(type, from, more = {}) {
      this.tokens.push(Object.assign({ type, from, to: this.mark() }, more));
    }
    /** A key has to end on its line and within 1024 characters. */
    mayStill(k) {
      if (k.is && (k.from.line !== this.line || this.i - k.from.i > 1024)) {
        if (k.must) this.fail("could not find expected ':'", "while scanning a simple key", k.from);
        k.is = false;
      }
      return k.is;
    }
    saveKey() {
      if (!this.mayKey) return;
      this.dropKey();
      this.keys[this.keys.length - 1] = {
        is: true,
        must: !this.flow && this.indent === this.col,
        number: this.taken + this.tokens.length,
        from: this.mark(),
      };
    }
    dropKey() {
      const k = this.keys[this.keys.length - 1];
      if (k.is && k.must) this.fail("could not find expected ':'", "while scanning a simple key", k.from);
      k.is = false;
    }
    /** Further in than before: a list or a mapping begins, before the token `number`. */
    roll(col, type, from, number) {
      if (this.flow || this.indent >= col) return;
      this.indents.push(this.indent);
      this.indent = col;
      this.tokens.splice(number === undefined ? this.tokens.length : number - this.taken, 0, { type, from, to: from });
    }
    unroll(col) {
      if (this.flow) return;
      while (this.indent > col) {
        this.add("block end", this.mark());
        this.indent = this.indents.pop();
      }
    }
    blanks() {
      for (;;) {
        const tabs = this.flow || !this.mayKey;
        while (this.at() === " " || (tabs && this.at() === "\t")) this.skip();
        if (this.at() === "#") while (this.at() !== undefined && !isBreak(this.at())) this.skip();
        if (this.at() === undefined || !isBreak(this.at())) return;
        this.newline();
        if (!this.flow) this.mayKey = true;
      }
    }
    fetch() {
      this.blanks();
      this.unroll(this.col);
      const c = this.at();
      const from = this.mark();
      const next = this.at(1);
      const simple = (type, n = 1) => {
        this.skip(n);
        this.add(type, from);
      };
      if (c === undefined) {
        if (this.col) {
          this.col = 0;
          this.line++;
        }
        this.unroll(-1);
        this.dropKey();
        this.mayKey = false;
        this.over = true;
        this.add("end", this.mark());
        return;
      }
      if (this.col === 0 && c === "%") {
        this.unroll(-1);
        this.dropKey();
        this.mayKey = false;
        this.directive();
        return;
      }
      const marker = ["---", "..."].find((m) => this.isMarker(m));
      if (marker) {
        this.unroll(-1);
        this.dropKey();
        this.mayKey = false;
        simple(marker, 3);
      } else if (c === "[" || c === "{") {
        this.saveKey();
        this.keys.push({ is: false });
        this.flow++;
        this.mayKey = true;
        simple(c);
      } else if (c === "]" || c === "}") {
        this.dropKey();
        if (this.flow) {
          this.flow--;
          this.keys.pop();
        }
        this.mayKey = false;
        simple(c);
      } else if (c === ",") {
        this.dropKey();
        this.mayKey = true;
        simple(c);
      } else if (c === "-" && isEnd(next)) {
        if (!this.flow) {
          if (!this.mayKey) this.fail("block sequence entries are not allowed in this context");
          this.roll(this.col, "list", from);
        }
        this.dropKey();
        this.mayKey = true;
        simple("-");
      } else if (c === "?" && (this.flow || isEnd(next))) {
        if (!this.flow) {
          if (!this.mayKey) this.fail("mapping keys are not allowed in this context");
          this.roll(this.col, "mapping", from);
        }
        this.dropKey();
        this.mayKey = !this.flow;
        simple("key");
      } else if (c === ":" && (this.flow || isEnd(next))) {
        const key = this.keys[this.keys.length - 1];
        if (this.mayStill(key)) {
          this.tokens.splice(key.number - this.taken, 0, { type: "key", from: key.from, to: key.from });
          this.roll(key.from.col, "mapping", key.from, key.number);
          key.is = false;
          this.mayKey = false;
        } else {
          if (!this.flow) {
            if (!this.mayKey) this.fail("mapping values are not allowed in this context");
            this.roll(this.col, "mapping", from);
          }
          this.mayKey = !this.flow;
        }
        simple("value");
      } else if (c === "*" || c === "&") {
        this.saveKey();
        this.mayKey = false;
        this.anchor(c);
      } else if (c === "!") {
        this.saveKey();
        this.mayKey = false;
        this.tag();
      } else if ((c === "|" || c === ">") && !this.flow) {
        this.dropKey();
        this.mayKey = true;
        this.block(c === "|");
      } else if (c === "'" || c === '"') {
        this.saveKey();
        this.mayKey = false;
        this.quoted(c);
      } else if (
        !/[-?:,[\]{}#&*!|>'"%@`\t]/.test(c) ||
        (c === "-" && !isBlank(next)) ||
        (!this.flow && /[?:]/.test(c))
      ) {
        this.saveKey();
        this.mayKey = false;
        this.plain();
      } else this.fail("found character that cannot start any token", "while scanning for the next token");
    }
    /** %YAML 1.1 and %TAG: known, but they change nothing here. */
    directive() {
      const from = this.mark();
      const about = "while scanning a directive";
      this.skip();
      const [name] = /^[\w-]*/.exec(this.src.slice(this.i, this.i + 99));
      this.skip(name.length);
      if (!name) this.fail("could not find expected directive name", about, from);
      if (!isEnd(this.at())) this.fail("found unexpected non-alphabetical character", about, from);
      if (name !== "YAML" && name !== "TAG") this.fail("found unknown directive name", about, from);
      while (this.at() !== undefined && !isBreak(this.at())) this.skip();
      this.add("directive", from);
    }
    tag() {
      const from = this.mark();
      this.skip(this.at(1) === "<" ? 2 : 1);
      while (/[\w;/?:@&=+$.!~*'()%,[\]-]/.test(this.at() || "") && !(this.flow && /[,[\]]/.test(this.at())))
        this.skip();
      if (this.src[from.i + 1] === "<") {
        if (this.at() !== ">") this.fail("did not find the expected '>'", "while scanning a tag", from);
        this.skip();
      }
      if (!isEnd(this.at())) this.fail("did not find expected whitespace or line break", "while scanning a tag", from);
      this.add("tag", from, { v: this.src.slice(from.i, this.i) });
    }
    anchor(c) {
      const from = this.mark();
      this.skip();
      const start = this.i;
      while (/[\w-]/.test(this.at() || "")) this.skip();
      const name = this.src.slice(start, this.i);
      if (!name || !(isEnd(this.at()) || /[?:,\]}%@`]/.test(this.at())))
        this.fail(
          "did not find expected alphabetic or numeric character",
          `while scanning an ${c === "*" ? "alias" : "anchor"}`,
          from,
        );
      this.add(c, from, { v: name });
    }
    /** The text behind | and >. */
    block(literal) {
      const from = this.mark();
      const about = "while scanning a block scalar";
      let chomp = "";
      let more = 0;
      this.skip();
      for (let n = 0; n < 2; n++)
        if (!chomp && /[+-]/.test(this.at() || "")) {
          chomp = this.at();
          this.skip();
        } else if (!more && /\d/.test(this.at() || "")) {
          more = Number(this.at());
          if (!more) this.fail("found an indentation indicator equal to 0", about, from);
          this.skip();
        }
      while (isBlank(this.at())) this.skip();
      if (this.at() === "#") while (this.at() !== undefined && !isBreak(this.at())) this.skip();
      if (!isEnd(this.at())) this.fail("did not find expected comment or line break", about, from);
      if (this.at() !== undefined) this.newline();
      let indent = more ? Math.max(this.indent, 0) + more : 0;
      /** Takes the empty lines and the indentation of the next line. */
      const breaks = () => {
        let out = "";
        let most = 0;
        for (;;) {
          while ((!indent || this.col < indent) && this.at() === " ") this.skip();
          most = Math.max(most, this.col);
          if ((!indent || this.col < indent) && this.at() === "\t")
            this.fail("found a tab character where an indentation space is expected", about, from);
          if (this.at() === undefined || !isBreak(this.at())) break;
          out += this.newline();
        }
        if (!indent) indent = Math.max(most, this.indent + 1, 1);
        return out;
      };
      let out = "";
      let lead = "";
      let trail = breaks();
      let wasBlank = false;
      while (this.col === indent && this.at() !== undefined) {
        const blank = isBlank(this.at());
        if (!literal && !wasBlank && !blank && lead === "\n") out += trail ? "" : " ";
        else out += lead;
        out += trail;
        wasBlank = blank;
        const start = this.i;
        while (this.at() !== undefined && !isBreak(this.at())) this.skip();
        out += this.src.slice(start, this.i);
        lead = this.at() === undefined ? "" : this.newline();
        trail = breaks();
      }
      if (chomp !== "-") out += lead;
      if (chomp === "+") out += trail;
      this.add("text", from, { v: out, style: literal ? "|" : ">" });
    }
    quoted(q) {
      const from = this.mark();
      this.skip();
      let out = "";
      for (;;) {
        if (this.isMarker("---") || this.isMarker("..."))
          this.fail("found unexpected document indicator", "while scanning a quoted scalar", from);
        if (this.at() === undefined)
          this.fail("found unexpected end of stream", "while scanning a quoted scalar", from);
        let folded = false;
        while (!isEnd(this.at())) {
          const c = this.at();
          if (q === "'" && c === "'" && this.at(1) === "'") {
            out += "'";
            this.skip(2);
          } else if (c === q) break;
          else if (q === '"' && c === "\\" && isBreak(this.at(1))) {
            this.skip();
            this.newline();
            folded = true;
            break;
          } else if (q === '"' && c === "\\") out += this.escape(from);
          else {
            out += c;
            this.skip();
          }
        }
        if (this.at() === q) break;
        let blanks = "";
        let first = "";
        let more = "";
        while (this.at() !== undefined && isEnd(this.at()))
          if (isBreak(this.at())) {
            const b = this.newline();
            if (folded) more += b;
            else [first, blanks, folded] = [b, "", true];
          } else {
            if (!folded) blanks += this.at();
            this.skip();
          }
        out += !folded ? blanks : first === "\n" ? more || " " : first + more;
      }
      this.skip();
      this.add("text", from, { v: out, style: q });
    }
    escape(from) {
      const c = this.at(1);
      const about = "while parsing a quoted scalar";
      const size = { x: 2, u: 4, U: 8 }[c];
      if (!size) {
        if (!(c in ESCAPES)) this.fail("found unknown escape character", about, from);
        this.skip(2);
        return ESCAPES[c];
      }
      this.skip(2);
      const [digits] = /^[\da-f]*/i.exec(this.src.substr(this.i, size));
      if (digits.length < size) this.fail("did not find expected hexdecimal number", about, from);
      const code = parseInt(digits, 16);
      if ((code >= 0xd800 && code <= 0xdfff) || code > 0x10ffff)
        this.fail("found invalid Unicode character escape code", about, from);
      this.skip(size);
      return String.fromCodePoint(code);
    }
    plain() {
      const from = this.mark();
      const indent = this.indent + 1;
      let out = "";
      let blanks = "";
      let first = "";
      let more = "";
      let folded = false;
      let to = from;
      for (;;) {
        if (this.isMarker("---") || this.isMarker("...") || this.at() === "#") break;
        while (!isEnd(this.at())) {
          const c = this.at();
          if ((c === ":" && isEnd(this.at(1))) || (this.flow && /[,?[\]{}]/.test(c))) break;
          if (folded) out += first === "\n" ? more || " " : first + more;
          else out += blanks;
          [blanks, first, more, folded] = ["", "", "", false];
          out += c;
          this.skip();
          to = this.mark();
        }
        if (this.at() === undefined || !isEnd(this.at())) break;
        while (this.at() !== undefined && isEnd(this.at()))
          if (isBreak(this.at())) {
            const b = this.newline();
            if (folded) more += b;
            else [first, blanks, folded] = [b, "", true];
          } else {
            if (folded && this.col < indent && this.at() === "\t")
              this.fail("found a tab character that violates indentation", "while scanning a plain scalar", from);
            if (!folded) blanks += this.at();
            this.skip();
          }
        if (!this.flow && this.col < indent) break;
      }
      this.tokens.push({ type: "text", from, to, v: out, style: "" });
      if (folded) this.mayKey = true;
    }
  }

  /* ================================================================ from tokens to values */
  /** Which words mean something else than their letters: [words that mean true, words that mean false] */
  const WORDS = {
    go: ["true True TRUE", "false False FALSE"],
    v1: ["y Y yes Yes YES true True TRUE on On ON", "n N no No NO false False FALSE off Off OFF"],
    py: ["yes Yes YES true True TRUE on On ON", "no No NO false False FALSE off Off OFF"],
  };
  const TABLES = {};
  for (const [name, [yes, no]] of Object.entries(WORDS)) {
    const t = (TABLES[name] = new Map([
      ["", null],
      ["~", null],
      ["null", null],
      ["Null", null],
      ["NULL", null],
    ]));
    for (const w of yes.split(" ")) t.set(w, true);
    for (const w of no.split(" ")) t.set(w, false);
    for (const w of ["inf", "Inf", "INF"]) {
      t.set("." + w, Infinity);
      t.set("+." + w, Infinity);
      t.set("-." + w, -Infinity);
    }
    for (const w of ["nan", "NaN", "NAN"]) t.set("." + w, NaN);
  }
  /** A whole number as Go reads it: 0x1F, 0b101, 0o17, 017. Undefined: it is none. */
  function whole(text) {
    const [, sign, digits] = /^([-+]?)(\w+)$/.exec(text) || [];
    if (!digits) return undefined;
    const n = /^0x[\da-f]+$/i.test(digits)
      ? parseInt(digits.slice(2), 16)
      : /^0b[01]+$/i.test(digits)
        ? parseInt(digits.slice(2), 2)
        : /^0o?[0-7]+$/i.test(digits)
          ? parseInt(digits.replace(/^0o/i, ""), 8)
          : /^(0|[1-9]\d*)$/.test(digits)
            ? Number(digits)
            : undefined;
    return n === undefined ? undefined : sign === "-" ? -n : n;
  }
  const isTime = (text) => /^\d{4}-\d\d?-\d\d?([Tt ]+\d\d?:\d\d:\d\d(\.\d+)?\s*(Z|[-+]\d\d?(:\d\d)?)?)?$/.test(text);
  /** What a word without quotes means. */
  function meaning(text, how) {
    const table = how.py ? TABLES.py : how.v1 ? TABLES.v1 : TABLES.go;
    if (table.has(text)) return table.get(text);
    if (how.py) {
      const bare = text.replace(/_/g, "");
      if (/^[-+]?(0b[01_]+|0[0-7_]*|[1-9][\d_]*|0x[\da-fA-F_]+)$/.test(text)) return whole(bare);
      if (/^[-+]?[1-9][\d_]*(:[0-5]?\d)+$/.test(text)) return bare.split(":").reduce((n, p) => n * 60 + Number(p), 0);
      return /^[-+]?(\d[\d_]*\.[\d_]*([eE][-+]\d+)?|\.[\d][\d_]*([eE][-+]\d+)?)$/.test(text) ? Number(bare) : text;
    }
    if (!/^[-+.\d]/.test(text)) return text;
    if (text[0] === ".") return /^\.\d+([eE][-+]?\d+)?$/.test(text) ? Number(text) : text;
    const bare = text.replace(/_/g, "");
    const n = whole(bare);
    if (n !== undefined) return n;
    if (!/^[-+]?(\.\d+|\d+(\.\d*)?)([eE][-+]?\d+)?$/.test(bare)) return text;
    return isFinite(Number(bare)) ? Number(bare) : text;
  }
  const kindOf = (v, text) =>
    v === null
      ? "!!null"
      : typeof v === "boolean"
        ? "!!bool"
        : typeof v === "number"
          ? Number.isInteger(v) && !/^[-+]?[\d_]*\.|^[-+]?[\d_]+e/i.test(text)
            ? "!!int"
            : "!!float"
          : "!!str";
  /** A value as Go's %#v writes it. */
  function goText(v, inner = false) {
    if (v === null) return inner ? "interface {}(nil)" : "<nil>";
    if (Array.isArray(v)) return `[]interface {}{${v.map((x) => goText(x, true)).join(", ")}}`;
    if (typeof v !== "object") return typeof v === "string" ? JSON.stringify(v) : String(v);
    const pairs = Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${goText(v[k], true)}`);
    return `map[interface {}]interface {}{${pairs.join(", ")}}`;
  }
  /** The value of an anchor that has not been read to its end. */
  const OPEN = Symbol("open");
  /** Reads the documents of a text one by one. */
  class Reader {
    constructor(text, how) {
      this.s = new Scanner(text, how);
      this.how = how;
    }
    fail(problem, context = "", from = null) {
      throw new YAMLError(problem, { context, from, at: this.s.peek().from, late: !!this.how.v1 });
    }
    /** What is wrong with a value is said once the document has been read; the lowest rank comes first. */
    wrong(rank, text) {
      if (!this.worst || rank < this.worst.rank) this.worst = { rank, text };
    }
    /** JSON knows no infinite number. */
    countable(v) {
      if (typeof v === "number" && !isFinite(v))
        this.wrong(3, `json: unsupported value: ${v > 0 ? "+Inf" : v < 0 ? "-Inf" : "NaN"}`);
      else if (v !== null && typeof v === "object") for (const x of Object.values(v)) this.countable(x);
    }
    is(...types) {
      return types.includes(this.s.peek().type);
    }
    /** The next document; undefined: there is none. */
    document(first) {
      while (this.is("...")) this.s.next();
      if (this.is("end")) return undefined;
      const explicit = this.is("directive", "---");
      while (this.is("directive")) this.s.next();
      if (this.is("---")) this.s.next();
      else if (explicit || !first) this.fail("did not find expected <document start>");
      this.anchors = Object.create(null);
      this.worst = null;
      this.endless = false;
      this.twice = [];
      const v = this.is("directive", "---", "...", "end") ? null : this.node(true, false);
      if (this.endless && this.how.v1) this.countable(v);
      if (this.twice.length) this.wrong(1, `yaml: unmarshal errors:\n  ${this.twice.join("\n  ")}`);
      if (this.worst) throw Object.assign(new YAMLError(""), { message: this.worst.text });
      return v;
    }
    all() {
      const docs = [];
      for (;;) {
        const d = this.document(!docs.length);
        if (d === undefined) return docs;
        docs.push(d);
      }
    }
    /** block: a list or a mapping by indentation may stand here. flush: a list as far out as its key. */
    node(block, flush) {
      const { s } = this;
      const start = s.peek().from;
      if (this.is("*")) {
        const { v } = s.next();
        if (!(v in this.anchors)) throw new YAMLError(`unknown anchor '${v}' referenced`);
        if (this.anchors[v] === OPEN) this.wrong(0, `yaml: anchor '${v}' value contains itself`);
        return this.anchors[v] === OPEN ? null : util.clone(this.anchors[v]);
      }
      let name = null;
      let tag = "";
      while ((this.is("&") && name === null) || (this.is("tag") && !tag)) {
        const t = s.next();
        if (t.type === "&") name = t.v;
        else tag = t.v.replace(/^!<(tag:yaml\.org,2002:)?(.*)>$/, (_, own, rest) => (own ? "!!" : "") + rest);
      }
      if (name !== null) this.anchors[name] = OPEN;
      const v = this.content(block, flush, start, tag, name !== null || !!tag);
      if (name !== null) this.anchors[name] = v;
      return v;
    }
    content(block, flush, start, tag, marked) {
      const { s } = this;
      if (flush && this.is("-")) return this.list(false);
      if (this.is("text")) {
        const { v, style } = s.next();
        return style && !tag ? v : this.scalar(v, tag);
      }
      if (this.is("[")) return this.flowList();
      if (this.is("{")) return this.flowMapping();
      if (block && this.is("list")) return this.list(true);
      if (block && this.is("mapping")) return this.mapping();
      if (marked) return this.scalar("", tag);
      return this.fail("did not find expected node content", `while parsing a ${block ? "block" : "flow"} node`, start);
    }
    scalar(text, tag) {
      if (tag === "!!binary") {
        const bare = text.replace(/[\r\n]/g, "");
        if (/^([A-Za-z\d+/]{4})*([A-Za-z\d+/]{2}==|[A-Za-z\d+/]{3}=)?$/.test(bare)) return util.unb64(bare);
        this.wrong(0, "yaml: !!binary value contains invalid base64 data");
        return "";
      }
      if (tag && !/^!!(bool|int|float|null|timestamp)$/.test(tag)) return text;
      const v = meaning(text, this.how);
      if (typeof v === "number" && !isFinite(v)) this.endless = true;
      const kind = tag === "!!timestamp" && isTime(text) ? tag : kindOf(v, text);
      if (tag && tag !== kind && !(tag === "!!float" && kind === "!!int"))
        this.wrong(0, `yaml: cannot decode ${kind} \`${text}\` as a ${tag}`);
      return v;
    }
    list(inner) {
      const { s } = this;
      const { from } = s.peek();
      if (inner) s.next();
      const out = [];
      while (this.is("-")) {
        s.next();
        const none = inner ? this.is("-", "block end") : this.is("-", "key", "value", "block end");
        out.push(none ? null : this.node(true, false));
      }
      if (!inner) return out;
      if (!this.is("block end"))
        this.fail("did not find expected '-' indicator", "while parsing a block collection", from);
      s.next();
      return out;
    }
    /** What a mapping holds, put together pair by pair: {out, add(key token, key, value), done()} */
    pairs() {
      const { v1, py } = this.how;
      const out = {};
      const lines = new Map();
      const before = this.twice.length;
      const own = [];
      /** @type {any[]} */
      const merges = [];
      const set = (k, v) =>
        Object.defineProperty(out, k, { value: v, writable: true, enumerable: true, configurable: true });
      const merge = (more, over) => {
        for (const m of Array.isArray(more) ? [...more].reverse() : [more])
          if (!util.isObj(m)) this.wrong(0, "yaml: map merge requires map or sequence of maps as the value");
          else for (const [k, x] of Object.entries(m)) if (over || !lines.has(k)) set(k, x);
      };
      const add = (at, key, v) => {
        if (key === "<<") {
          if (v1) merge(v, true);
          else merges.push(v);
          return;
        }
        if (key !== null && typeof key === "object") {
          this.wrong(0, `yaml: invalid map key: ${goText(key)}`);
          return;
        }
        if (key === null && v1)
          this.wrong(2, `unsupported map key of type: %!s(<nil>), key: <nil>, value: ${goText(v)}`);
        const k = key === null ? "null" : v1 && Math.abs(key) === Infinity ? (key > 0 ? ".inf" : "-.inf") : String(key);
        if (lines.has(k) && !v1 && !py)
          own.push(`line ${at.line + 1}: mapping key ${JSON.stringify(k)} already defined at line ${lines.get(k)}`);
        else lines.set(k, at.line + 1);
        set(k, v);
      };
      const done = () => {
        for (const m of merges) merge(m, false);
        if (own.length) this.twice.splice(before, Infinity, ...own);
        return out;
      };
      return { add, done };
    }
    mapping() {
      const { s } = this;
      const { from } = s.next();
      const p = this.pairs();
      while (!this.is("block end")) {
        if (!this.is("key")) this.fail("did not find expected key", "while parsing a block mapping", from);
        const at = s.next().from;
        const key = this.is("key", "value", "block end") ? null : this.node(true, true);
        let v = null;
        if (this.is("value")) {
          s.next();
          v = this.is("key", "value", "block end") ? null : this.node(true, true);
        }
        p.add(at, key, v);
      }
      s.next();
      return p.done();
    }
    flowList() {
      const { s } = this;
      const { from } = s.next();
      const out = [];
      for (let first = true; !this.is("]"); first = false) {
        if (!first) {
          if (!this.is(",")) this.fail("did not find expected ',' or ']'", "while parsing a flow sequence", from);
          s.next();
          if (this.is("]")) break;
        }
        if (!this.is("key")) {
          out.push(this.node(false, false));
          continue;
        }
        // [a: b]: a mapping with one key
        const at = s.next().from;
        const p = this.pairs();
        const key = this.is("value", ",", "]") ? null : this.node(false, false);
        let v = null;
        if (this.is("value")) {
          s.next();
          v = this.is(",", "]") ? null : this.node(false, false);
        }
        p.add(at, key, v);
        out.push(p.done());
      }
      s.next();
      return out;
    }
    flowMapping() {
      const { s } = this;
      const { from } = s.next();
      const p = this.pairs();
      for (let first = true; !this.is("}"); first = false) {
        if (!first) {
          if (!this.is(",")) this.fail("did not find expected ',' or '}'", "while parsing a flow mapping", from);
          s.next();
          if (this.is("}")) break;
        }
        const at = s.peek().from;
        let key = null;
        let v = null;
        if (this.is("key")) {
          s.next();
          if (!this.is("value", ",", "}")) key = this.node(false, false);
          if (this.is("value")) {
            s.next();
            if (!this.is(",", "}")) v = this.node(false, false);
          }
        } else key = this.node(false, false);
        p.add(at, key, v);
      }
      s.next();
      return p.done();
    }
  }

  /* ================================================================ from values to text */
  function needsQuote(s) {
    return (
      s === "" ||
      /^\s|\s$/.test(s) ||
      /^[-?:,[\]{}#&*!|>'"%@`]/.test(s) ||
      /: |\s#|:$/.test(s) ||
      /^(true|false|null|~|yes|no|on|off|y|n)$/i.test(s) ||
      /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(s)
    );
  }
  function scalarOut(v) {
    if (v === null || v === undefined) return "null";
    if (typeof v !== "string") return String(v);
    return needsQuote(v) ? JSON.stringify(v) : v;
  }
  function dump(v, ind, deep) {
    const indent = " ".repeat(ind);
    if (Array.isArray(v)) {
      if (!v.length) return indent + "[]\n";
      return v
        .map((item) => {
          if (util.isObj(item) && Object.keys(item).length)
            return indent + "- " + dump(item, ind + 2, deep).slice(ind + 2);
          if (Array.isArray(item) && item.length) return indent + "-\n" + dump(item, ind + 2, deep);
          if (util.isObj(item)) return indent + "- {}\n";
          return indent + "- " + scalarOut(item) + "\n";
        })
        .join("");
    }
    if (util.isObj(v)) {
      return Object.entries(v)
        .filter(([, x]) => x !== undefined)
        .map(([k, x]) => {
          const key = indent + (needsQuote(k) ? JSON.stringify(k) : k) + ":";
          if (Array.isArray(x)) return x.length ? key + "\n" + dump(x, ind + deep, deep) : key + " []\n";
          if (util.isObj(x)) return Object.keys(x).length ? key + "\n" + dump(x, ind + 2, deep) : key + " {}\n";
          if (typeof x === "string" && x.includes("\n")) {
            const body = x.endsWith("\n") ? x.slice(0, -1) : x;
            return (
              key +
              (x.endsWith("\n") ? " |\n" : " |-\n") +
              body
                .split("\n")
                .map((l) => (l ? indent + "  " + l : ""))
                .join("\n") +
              "\n"
            );
          }
          return key + " " + scalarOut(x) + "\n";
        })
        .join("");
    }
    return indent + scalarOut(v) + "\n";
  }

  /** A text falls into parts at the lines ---, each read by itself, as kubectl does it (their lines are counted anew). */
  function* parts(text) {
    let part = "";
    const lines = String(text).split("\n");
    if (!lines[lines.length - 1]) lines.pop();
    for (const line of lines) {
      const rest = line.startsWith("---") ? line.slice(3).trim() : null;
      if (rest && rest[0] !== "#")
        throw Object.assign(new YAMLError(""), { message: `invalid Yaml document separator: ${rest}` });
      if (rest !== null && part) {
        yield part;
        part = "";
      } else part += line.replace(/\r$/, "") + "\n";
    }
    if (part.trim()) yield part;
  }

  IG.yaml = {
    YAMLError,
    parts,
    /** The documents of a text; empty ones are left out. */
    parseAll(text, how = {}) {
      return new Reader(String(text), how).all().filter((d) => d !== null);
    },
    /** The first document; what comes after it is not looked at. Null: there is nothing in it. */
    parse(text, how = {}) {
      return new Reader(String(text), how).document(true) ?? null;
    },
    /** deep: the dash of a list stands further in than its key, as docker compose writes it */
    stringify(v, { deep = false } = {}) {
      return dump(v, 0, deep ? 2 : 0);
    },
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
