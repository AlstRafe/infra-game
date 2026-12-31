/* YAML as PyYAML writes it: yaml.dump of the simulated Python, and `aws --output yaml`. Keys in the order of the
 * alphabet, lists right below their key, 'single quotes' where a text could be read as something else, long texts
 * folded at 80 columns. (kubectl, docker compose … write as core/yaml.js does.) */
(function (IG) {
  "use strict";
  /** A value that is written as it stands: 1.0, a date */
  class Plain {
    constructor(text) {
      this.text = text;
    }
  }
  // texts that YAML 1.1 takes for a truth value, a number, nothing, a date …
  const OTHER = [
    /^(yes|Yes|YES|no|No|NO|true|True|TRUE|false|False|FALSE|on|On|ON|off|Off|OFF)$/,
    /^([-+]?([0-9][0-9_]*)\.[0-9_]*([eE][-+][0-9]+)?|\.[0-9][0-9_]*([eE][-+][0-9]+)?|[-+]?[0-9][0-9_]*(:[0-5]?[0-9])+\.[0-9_]*|[-+]?\.(inf|Inf|INF)|\.(nan|NaN|NAN))$/,
    /^([-+]?0b[0-1_]+|[-+]?0[0-7_]+|[-+]?(0|[1-9][0-9_]*)|[-+]?0x[0-9a-fA-F_]+|[-+]?[1-9][0-9_]*(:[0-5]?[0-9])+)$/,
    /^(<<|=|~|null|Null|NULL|[!&*]|)$/,
    /^(\d{4}-\d\d-\d\d|\d{4}-\d\d?-\d\d?([Tt]|[ \t]+)\d\d?:\d\d:\d\d(\.\d*)?([ \t]*(Z|[-+]\d\d?(:\d\d)?))?)$/,
  ];
  const BREAK = "\n\x85\u2028\u2029";
  const BLANK = `\0 \t\r${BREAK}`;
  const ESCAPES = { "\0": "0", "\x07": "a", "\b": "b", "\t": "t", "\n": "n", "\v": "v", "\f": "f", "\r": "r", "\x1b": "e", '"': '"', "\\": "\\", "\x85": "N", "\xa0": "_", "\u2028": "L", "\u2029": "P" }; // prettier-ignore

  /** Which ways of writing a text would read back as the same text. */
  function looks(text, unicode) {
    if (!text) return { empty: true, lines: false, flow: false, block: true, single: true };
    const chars = [...text];
    const n = chars.length;
    let [inFlow, inBlock] = [/^(---|\.\.\.)/.test(text), /^(---|\.\.\.)/.test(text)];
    let [lines, special, breakSpace, spaceBreak] = [false, false, false, false];
    chars.forEach((c, i) => {
      const after = i + 1 >= n || BLANK.includes(chars[i + 1]);
      if (i ? ",?[]{}".includes(c) : "#,[]{}&*!|>'\"%@`?:".includes(c) || (c === "-" && after)) inFlow = true;
      if (i ? false : "#,[]{}&*!|>'\"%@`".includes(c) || ("?:-".includes(c) && after)) inBlock = true;
      if (i && c === ":") [inFlow, inBlock] = [true, inBlock || after];
      if (i && c === "#" && BLANK.includes(chars[i - 1])) inFlow = inBlock = true;
      if (BREAK.includes(c)) lines = true;
      if (c !== "\n" && !(c >= " " && c <= "~")) {
        const code = c.codePointAt(0);
        const letter = code === 0x85 || (code >= 0xa0 && code !== 0xfeff && !(code >= 0xd800 && code < 0xe000));
        if (!letter || !unicode) special = true;
      }
      if (i && c === " " && BREAK.includes(chars[i - 1])) breakSpace = true;
      if (i && BREAK.includes(c) && chars[i - 1] === " ") spaceBreak = true;
    });
    const ends = [chars[0], chars[n - 1]].some((c) => c === " " || BREAK.includes(c));
    const plain = !ends && !breakSpace && !spaceBreak && !special && !lines;
    return { empty: false, lines, flow: plain && !inFlow, block: plain && !inBlock, single: !breakSpace && !spaceBreak && !special }; // prettier-ignore
  }

  class Writer {
    constructor({ width = 80, indent = 2, sort = true, unicode = false, flow = false } = {}) {
      this.step = indent > 1 && indent < 10 ? indent : 2;
      this.width = width > this.step * 2 ? width : 80;
      this.sort = sort;
      this.unicode = unicode;
      this.flow = flow;
      this.out = "";
      this.column = 0;
      this.indent = null;
      this.level = 0; // how many [ and { are open
      this.blank = true; // a space or the margin was written last
      this.fresh = true; // nothing but the margin and signs stands on this line
    }
    put(text) {
      this.out += text;
      this.column += [...text].length;
    }
    line() {
      this.blank = this.fresh = true;
      this.out += "\n";
      this.column = 0;
    }
    /** To the indentation, on a new line where this one has something on it. */
    margin() {
      const to = this.indent || 0;
      if (!this.fresh || this.column > to || (this.column === to && !this.blank)) this.line();
      if (this.column < to) {
        this.blank = true;
        this.put(" ".repeat(to - this.column));
      }
    }
    sign(text, apart, { blank = false, fresh = false } = {}) {
      const lead = this.blank || !apart ? "" : " ";
      this.blank = blank;
      this.fresh = this.fresh && fresh;
      this.put(lead + text);
    }
    deeper(fn, { flow = false, same = false } = {}) {
      const before = this.indent;
      if (before === null) this.indent = flow ? this.step : 0;
      else if (!same) this.indent += this.step;
      fn();
      this.indent = before;
    }
    /** Where the node stands: in a mapping (as its key: key), in a list, at the top */
    node(v, { mapping = false, key = false } = {}) {
      const list = Array.isArray(v);
      if (v === null || typeof v !== "object" || v instanceof Plain) return this.deeper(() => this.scalar(v, key), { flow: true }); // prettier-ignore
      const items = list ? v : this.pairs(v);
      const simple = (x) => x === null || typeof x !== "object" || x instanceof Plain;
      const flat = this.flow === null ? (list ? v : items.flat()).every(simple) : this.flow;
      if (this.level || flat || !items.length) return this.flowing(list, items);
      this.deeper(
        () => {
          for (const x of items) {
            this.margin();
            if (list) {
              this.sign("-", true, { fresh: true });
              this.node(x);
            } else this.pair(x);
          }
        },
        { same: list && mapping && !this.fresh },
      );
    }
    pairs(v) {
      const all = v instanceof Map ? [...v] : Object.entries(v).filter(([, x]) => x !== undefined);
      const kinds = new Set(all.map(([k]) => typeof k));
      if (!this.sort || kinds.size > 1) return all;
      const text = (k) => (k instanceof Plain ? k.text : k);
      return all.sort(([a], [b]) => (text(a) < text(b) ? -1 : text(a) > text(b) ? 1 : 0));
    }
    pair([k, v]) {
      // a key that is empty, long or of several lines stands behind a question mark
      const long = typeof k === "string" ? !k || k.length >= 123 || /[\n\x85\u2028\u2029]/.test(k) : k !== null && typeof k === "object" && !(k instanceof Plain); // prettier-ignore
      if (!long) {
        this.node(k, { mapping: true, key: true });
        this.sign(":", false);
      } else {
        this.sign("?", true, { fresh: true });
        this.node(k, { mapping: true });
        if (!this.level || this.column > this.width) this.margin();
        this.sign(":", true, { fresh: true });
      }
      this.node(v, { mapping: true });
    }
    flowing(list, items) {
      this.sign(list ? "[" : "{", true, { blank: true });
      this.level++;
      this.deeper(
        () =>
          items.forEach((x, i) => {
            if (i) this.sign(",", false);
            if (this.column > this.width) this.margin();
            if (list) this.node(x);
            else this.pair(x);
          }),
        { flow: true },
      );
      this.level--;
      this.sign(list ? "]" : "}", false);
    }
    scalar(v, key) {
      if (typeof v !== "string") {
        const text = v instanceof Plain ? v.text : v === null ? "null" : String(v);
        return this.plain(text, false);
      }
      const at = looks(v, this.unicode);
      const other = OTHER.some((re) => re.test(v));
      if (!other && !(key && (at.empty || at.lines)) && (this.level ? at.flow : at.block)) return this.plain(v, !key);
      if (at.single && !(key && at.lines)) return this.single(v, !key);
      this.double(v, !key);
    }
    plain(text, fold) {
      if (!this.blank && text) this.put(" ");
      this.blank = this.fresh = false;
      for (const [piece] of text.matchAll(/ +|[^ ]+/g))
        if (piece === " " && this.column > this.width && fold) {
          this.margin();
          this.blank = this.fresh = false;
        } else this.put(piece);
    }
    single(text, fold) {
      this.sign("'", true);
      let at = 0;
      for (const [piece] of text.matchAll(/ +|[\n\x85\u2028\u2029]+|'|[^ \n\x85\u2028\u2029']+/g)) {
        const last = at + piece.length === text.length;
        if (piece === " " && this.column > this.width && fold && at && !last) this.margin();
        else if (BREAK.includes(piece[0])) {
          if (piece[0] === "\n") this.line();
          for (const c of piece) {
            if (c === "\n") this.line();
            else {
              this.out += c;
              Object.assign(this, { blank: true, fresh: true, column: 0 });
            }
          }
          this.margin();
        } else this.put(piece === "'" ? "''" : piece);
        at += piece.length;
      }
      this.sign("'", false);
    }
    double(text, fold) {
      const chars = [...text];
      const n = chars.length;
      this.sign('"', true);
      let start = 0;
      for (let end = 0; end <= n; end++) {
        const c = chars[end];
        const code = c === undefined ? 0 : c.codePointAt(0);
        const seen = c !== undefined && !'"\\\x85\u2028\u2029\ufeff'.includes(c) && ((c >= " " && c <= "~") || (this.unicode && ((code >= 0xa0 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd)))); // prettier-ignore
        if (!seen) {
          this.put(chars.slice(start, end).join(""));
          start = end;
          if (c !== undefined) {
            const hex = (size) => code.toString(16).toUpperCase().padStart(size, "0");
            this.put("\\" + (ESCAPES[c] || (code <= 0xff ? `x${hex(2)}` : code <= 0xffff ? `u${hex(4)}` : `U${hex(8)}`))); // prettier-ignore
            start = end + 1;
          }
        }
        if (end > 0 && end < n - 1 && (c === " " || start >= end) && this.column + (end - start) > this.width && fold) {
          this.put(chars.slice(start, end).join("") + "\\");
          start = Math.max(start, end);
          this.margin();
          this.blank = this.fresh = false;
          if (chars[start] === " ") this.put("\\");
        }
      }
      this.sign('"', false);
    }
  }
  /**
   * @param {any} v
   * @param {{width?: number, indent?: number, sort?: boolean, unicode?: boolean, flow?: boolean | null}} [how]
   */
  IG.pyYaml = (v, how) => {
    const w = new Writer(how);
    w.node(v);
    w.indent = null;
    w.margin();
    // a text that stands alone has no end of its own
    const alone = v === null || typeof v !== "object" || v instanceof Plain;
    return w.out + (alone && !/^['"]/.test(w.out) ? "...\n" : "");
  };
  IG.pyYaml.Plain = Plain;
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
