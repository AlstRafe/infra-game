/* vi / vim keys for the editor (DOM-free, so tests can drive it): a buffer (text + cursor as an index),
 * NORMAL / INSERT / REPLACE modes, counts, operators, registers, undo/redo, search and ex commands.
 *   const v = new IG.Vim("text"); v.key("d"); v.key("d"); v.text …
 * key() returns null, or an action for the screen: { ex: "w" } (an ex command the screen runs:
 * w, q, wq, q!…), { prompt: ":" | "/" | "?" } (open the command line), { msg: "…" } (status line). */
(function (IG) {
  "use strict";
  const isWord = (c) => /[\w]/.test(c || "");
  const isSpace = (c) => /\s/.test(c || "");

  class Vim {
    constructor(text = "") {
      this.text = String(text);
      this.pos = 0;
      this.mode = "NORMAL";
      this.pending = ""; // keys of a command not finished yet (counts, d, g, r…)
      this.reg = { text: "", line: false }; // the unnamed register
      this.undos = [];
      this.redos = [];
      this.last = null; // the last change, for "."
      this.search = null; // { re, back }
      this.goal = null; // column kept when moving up and down
    }
    /* ---- lines */
    lines() {
      return this.text.split("\n");
    }
    // [line index, column] of an index
    rc(p = this.pos) {
      const before = this.text.slice(0, p).split("\n");
      return [before.length - 1, before[before.length - 1].length];
    }
    at(row, col) {
      const ls = this.lines();
      row = Math.max(0, Math.min(ls.length - 1, row));
      let p = 0;
      for (let i = 0; i < row; i++) p += ls[i].length + 1;
      return p + Math.max(0, Math.min(col, Math.max(0, ls[row].length - (this.mode === "NORMAL" ? 1 : 0))));
    }
    lineStart(p = this.pos) {
      return this.text.lastIndexOf("\n", p - 1) + 1;
    }
    lineEnd(p = this.pos) {
      const e = this.text.indexOf("\n", p);
      return e < 0 ? this.text.length : e;
    }
    // f/F/t/T<char> on the current line, n times: the index, or -1
    findChar(c, n) {
      const t = this.text,
        ch = c[1];
      const s = this.lineStart(),
        e = this.lineEnd();
      let p = this.pos;
      for (let i = 0; i < n; i++) {
        const q = c[0] === "f" || c[0] === "t" ? t.indexOf(ch, p + 1) : t.lastIndexOf(ch, p - 1);
        if (q < s || q >= e || q < 0) return -1;
        p = q;
      }
      return c[0] === "t" ? p - 1 : c[0] === "T" ? p + 1 : p;
    }
    firstNonBlank() {
      let s = this.lineStart();
      while (this.text[s] === " " || this.text[s] === "\t") s++;
      return s;
    }
    clamp() {
      // in NORMAL mode the cursor sits on a character, never after the last one of a line
      const s = this.lineStart(),
        e = this.lineEnd(s);
      if (this.mode === "NORMAL" && this.pos >= e && e > s) this.pos = e - 1;
      this.pos = Math.max(0, Math.min(this.pos, this.text.length));
    }
    snapshot() {
      this.undos.push({ text: this.text, pos: this.pos });
      if (this.undos.length > 200) this.undos.shift();
      this.redos = [];
    }
    edit(from, to, insert = "") {
      this.text = this.text.slice(0, from) + insert + this.text.slice(to);
    }
    /* ---- motions: the index a motion lands on */
    wordFwd(p, end) {
      const t = this.text;
      if (end) {
        p++;
        while (p < t.length && isSpace(t[p])) p++;
        const w = isWord(t[p]);
        while (p + 1 < t.length && !isSpace(t[p + 1]) && isWord(t[p + 1]) === w) p++;
        return Math.min(p, t.length - 1);
      }
      const w = isWord(t[p]);
      if (!isSpace(t[p])) while (p < t.length && !isSpace(t[p]) && isWord(t[p]) === w) p++;
      while (p < t.length && isSpace(t[p]) && t[p] !== "\n") p++;
      if (t[p] === "\n") p++;
      while (p < t.length && t[p] === " ") p++;
      return Math.min(p, t.length);
    }
    wordBack(p) {
      const t = this.text;
      p--;
      while (p > 0 && isSpace(t[p])) p--;
      const w = isWord(t[p]);
      while (p > 0 && !isSpace(t[p - 1]) && isWord(t[p - 1]) === w) p--;
      return Math.max(0, p);
    }
    motion(k, n) {
      let p = this.pos;
      const [row, col] = this.rc();
      switch (k) {
        case "h":
        case "ArrowLeft":
          return Math.max(this.lineStart(), p - n);
        case "l":
        case "ArrowRight":
        case " ":
          return Math.min(Math.max(this.lineStart(), this.lineEnd() - 1), p + n);
        case "j":
        case "ArrowDown":
        case "k":
        case "ArrowUp": {
          const goal = this.goal ?? col;
          const r = row + (k === "j" || k === "ArrowDown" ? n : -n);
          const to = this.at(r, goal);
          this.goal = goal;
          return { pos: to, line: true, keepGoal: true };
        }
        case "w":
          for (let i = 0; i < n; i++) p = this.wordFwd(p, false);
          return p;
        case "e":
          for (let i = 0; i < n; i++) p = this.wordFwd(p, true);
          return { pos: p, inclusive: true };
        case "b":
          for (let i = 0; i < n; i++) p = this.wordBack(p);
          return p;
        case "0":
        case "Home":
          return this.lineStart();
        case "^":
          return this.firstNonBlank();
        case "$":
        case "End":
          return { pos: Math.max(this.lineStart(), this.lineEnd() - 1), inclusive: true };
        case "G":
          return { pos: this.at(this.count ? n - 1 : this.lines().length - 1, 0), line: true };
        case "gg":
          return { pos: this.at(this.count ? n - 1 : 0, 0), line: true };
        default:
          return null;
      }
    }
    /* ---- the keys */
    key(k) {
      if (this.mode === "INSERT" || this.mode === "REPLACE") return this.insertKey(k);
      if (k === "Escape") {
        this.pending = "";
        return null;
      }
      if (k.length > 1 && !/^(Arrow\w+|Home|End|Backspace|Delete|C-r)$/.test(k)) return null; // Shift, F1…
      this.pending += k === "Backspace" ? "h" : k === "Delete" ? "x" : k;
      const out = this.run(this.pending);
      if (out !== "more") this.pending = "";
      return out === "more" ? null : out;
    }
    insertKey(k) {
      if (k === "Escape") {
        this.mode = "NORMAL";
        if (this.pos > this.lineStart()) this.pos--;
        this.clamp();
        if (this.last && this.last.insert !== undefined) this.last.insert = this.typed;
        return null;
      }
      return { native: true }; // the textarea types it; the screen calls sync() afterwards
    }
    // the screen's textarea changed while typing in INSERT mode
    sync(text, pos) {
      if (this.mode === "INSERT" && this.typedFrom !== undefined)
        this.typed = text.slice(this.typedFrom, Math.max(this.typedFrom, pos));
      this.text = text;
      this.pos = pos;
    }
    startInsert(at, change) {
      this.snapshot();
      this.pos = at;
      this.mode = "INSERT";
      this.typedFrom = at;
      this.typed = "";
      this.last = Object.assign({ insert: "" }, change);
    }
    run(seq) {
      const m = seq.match(/^([1-9]\d*)?(.*)$/);
      const n = Number(m[1] || 1);
      this.count = !!m[1];
      const c = m[2];
      if (!c) return "more";
      const t = this.text;
      // operators: d c y > < with a motion, or doubled for whole lines
      const op = c.match(/^([dcy<>])([1-9]\d*)?(.*)$/);
      if (op) {
        const [, o, n2, rest] = op;
        const cnt = n * Number(n2 || 1);
        if (!rest) return "more";
        if (rest === o) return this.lineOp(o, cnt);
        if (rest === "g") return "more";
        if (rest === "i" || rest === "a" || /^[fFtT]$/.test(rest)) return "more";
        if (/^[fFtT].$/.test(rest)) {
          const p = this.findChar(rest, cnt);
          if (p < 0) return null;
          const fwd = rest[0] === "f" || rest[0] === "t";
          return this.rangeOp(o, fwd ? this.pos : p, fwd ? p + 1 : this.pos, false, seq);
        }
        if (/^[ia][wW]$/.test(rest)) {
          let s = this.pos,
            e = this.pos;
          const w = isWord(t[s]);
          while (s > 0 && isWord(t[s - 1]) === w && !isSpace(t[s - 1])) s--;
          while (e < t.length && isWord(t[e]) === w && !isSpace(t[e])) e++;
          if (rest[0] === "a") while (e < t.length && t[e] === " ") e++;
          return this.rangeOp(o, s, e, false, seq);
        }
        const to = this.motion(rest === "w" && o === "c" ? "e" : rest, cnt);
        if (to === null) return /^[0-9]$/.test(rest) ? "more" : { msg: "" };
        const target = typeof to === "number" ? { pos: to } : to;
        if (target.line) {
          const [r1] = this.rc(),
            [r2] = this.rc(target.pos);
          return this.lineOp(o, Math.abs(r2 - r1) + 1, Math.min(r1, r2));
        }
        let [a, b] = [this.pos, target.pos].sort((x, y) => x - y);
        if (target.inclusive || (rest === "w" && o === "c")) b++;
        if (rest === "w" && o !== "c" && t[b - 1] === "\n" && b - 1 > a) b--; // dw at the end of a line
        return this.rangeOp(o, a, b, false, seq);
      }
      if (c === "g" || c === "Z" || c === "r" || c === "f" || c === "F" || c === "t" || c === "T") return "more";
      if (c === "gg") return this.move(this.motion("gg", n));
      if (c === "ZZ") return { ex: "x" };
      if (c === "ZQ") return { ex: "q!" };
      if (c[0] === "r" && c.length === 2) {
        if (this.pos >= this.lineEnd()) return null;
        this.snapshot();
        this.edit(this.pos, this.pos + 1, c[1]);
        this.last = { keys: seq };
        return null;
      }
      if (/^[fFtT].$/.test(c)) {
        const p = this.findChar(c, n);
        if (p >= 0) this.pos = p;
        return null;
      }
      const mv = this.motion(c, n);
      if (mv !== null) return this.move(mv);
      const ls = this.lineStart(),
        le = this.lineEnd();
      switch (c) {
        case "i":
          this.startInsert(this.pos, { keys: "i" });
          return null;
        case "a":
          this.startInsert(Math.min(this.pos + (le > ls ? 1 : 0), le), { keys: "a" });
          return null;
        case "I":
          this.startInsert(this.firstNonBlank(), { keys: "I" });
          return null;
        case "A":
          this.startInsert(le, { keys: "A" });
          return null;
        case "o":
          this.snapshot();
          this.edit(le, le, "\n");
          this.startInsertAfterSnapshot(le + 1, { keys: "o" });
          return null;
        case "O":
          this.snapshot();
          this.edit(ls, ls, "\n");
          this.startInsertAfterSnapshot(ls, { keys: "O" });
          return null;
        case "x":
        case "X": {
          if (le === ls) return null;
          const a = c === "x" ? this.pos : Math.max(ls, this.pos - n);
          const b = c === "x" ? Math.min(le, this.pos + n) : this.pos;
          if (a === b) return null;
          return this.rangeOp("d", a, b, false, seq);
        }
        case "D":
          return this.rangeOp("d", this.pos, le, false, seq);
        case "C":
          return this.rangeOp("c", this.pos, le, false, seq);
        case "s":
          return this.rangeOp("c", this.pos, Math.min(le, this.pos + n), false, seq);
        case "S":
          return this.lineOp("c", n);
        case "Y":
          return this.lineOp("y", n);
        case "p":
        case "P":
          return this.put(c === "P", n, seq);
        case "J": {
          this.snapshot();
          for (let i = 0; i < Math.max(1, n - 1); i++) {
            const e = this.lineEnd();
            if (e >= this.text.length) break;
            let k2 = e + 1;
            while (this.text[k2] === " " || this.text[k2] === "\t") k2++;
            this.edit(e, k2, " ");
            this.pos = e;
          }
          this.last = { keys: seq };
          return null;
        }
        case "~": {
          this.snapshot();
          const b = Math.min(le, this.pos + n);
          const s2 = this.text.slice(this.pos, b);
          const sw = [...s2].map((ch) => (ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase())).join("");
          this.edit(this.pos, b, sw);
          this.pos = Math.min(b, Math.max(ls, le - 1));
          this.last = { keys: seq };
          return null;
        }
        case "u": {
          const u = this.undos.pop();
          if (!u) return { msg: "Already at oldest change" };
          this.redos.push({ text: this.text, pos: this.pos });
          this.text = u.text;
          this.pos = u.pos;
          this.clamp();
          return { msg: "1 change; before #" + (this.undos.length + 1) };
        }
        case "C-r": {
          const r = this.redos.pop();
          if (!r) return { msg: "Already at newest change" };
          this.undos.push({ text: this.text, pos: this.pos });
          this.text = r.text;
          this.pos = r.pos;
          this.clamp();
          return null;
        }
        case ".":
          return this.repeat();
        case ":":
          return { prompt: ":" };
        case "/":
        case "?":
          return { prompt: c };
        case "n":
        case "N":
          return this.findNext(c === "N");
        case "v":
        case "V":
          return { msg: "-- VISUAL -- (not available here: use counts with d, y, c — e.g. 3dd)" };
        default:
          return { msg: "" };
      }
    }
    startInsertAfterSnapshot(at, change) {
      this.pos = at;
      this.mode = "INSERT";
      this.typedFrom = at;
      this.typed = "";
      this.last = Object.assign({ insert: "" }, change);
    }
    move(mv) {
      const p = typeof mv === "number" ? mv : mv.pos;
      if (!(typeof mv === "object" && mv.keepGoal)) this.goal = null;
      this.pos = p;
      this.clamp();
      return null;
    }
    lineOp(o, n, fromRow) {
      const ls = this.lines();
      const r0 = fromRow ?? this.rc()[0];
      const r1 = Math.min(ls.length - 1, r0 + n - 1);
      const taken = ls.slice(r0, r1 + 1).join("\n") + "\n";
      if (o === "y") {
        this.reg = { text: taken, line: true };
        return n > 2 ? { msg: `${r1 - r0 + 1} lines yanked` } : null;
      }
      this.snapshot();
      if (o === ">" || o === "<") {
        const out = ls.map((l, i) =>
          i < r0 || i > r1 ? l : o === ">" ? (l ? "  " + l : l) : l.replace(/^( {1,2}|\t)/, ""),
        );
        this.text = out.join("\n");
        this.pos = this.at(r0, 0);
        this.pos = this.firstNonBlank();
        this.last = { keys: `${n}${o}${o}` };
        return null;
      }
      this.reg = { text: taken, line: true };
      if (o === "c") {
        const keep = ls.slice(0, r0).concat([""], ls.slice(r1 + 1));
        this.text = keep.join("\n");
        this.startInsertAfterSnapshot(this.at(r0, 0), { keys: `${n}cc` });
        return null;
      }
      const keep = ls.slice(0, r0).concat(ls.slice(r1 + 1));
      this.text = keep.join("\n");
      this.pos = this.at(Math.min(r0, keep.length - 1), 0);
      this.pos = this.firstNonBlank();
      this.last = { keys: `${n}dd` };
      return n > 2 ? { msg: `${r1 - r0 + 1} fewer lines` } : null;
    }
    rangeOp(o, a, b, line, keys) {
      const taken = this.text.slice(a, b);
      this.reg = { text: taken, line };
      if (o === "y") {
        this.pos = a;
        return null;
      }
      this.snapshot();
      this.edit(a, b);
      this.pos = a;
      if (o === "c") {
        this.startInsertAfterSnapshot(a, { keys: keys || null });
        return null;
      }
      this.clamp();
      this.last = { keys: keys || null };
      return null;
    }
    put(before, n, keys) {
      const r = this.reg;
      if (!r.text) return { msg: 'E353: Nothing in register "' };
      this.snapshot();
      const text = r.text.repeat(n);
      if (r.line) {
        const at = before ? this.lineStart() : this.lineEnd();
        const ins = before ? text : "\n" + text.replace(/\n$/, "");
        this.edit(at, at, before ? ins : ins);
        this.pos = before ? at : at + 1;
        this.pos = this.firstNonBlank();
      } else {
        const at = before ? this.pos : Math.min(this.lineEnd(), this.pos + 1);
        this.edit(at, at, text);
        this.pos = at + text.length - 1;
      }
      this.last = { keys };
      this.clamp();
      return null;
    }
    repeat() {
      const l = this.last;
      if (!l || !l.keys) return null;
      const keys = l.keys;
      const insert = l.insert;
      if (insert !== undefined) {
        // replay the keys, then the text typed, then Escape
        this.run(keys);
        if (this.mode === "INSERT") {
          this.edit(this.pos, this.pos, insert);
          this.pos += insert.length;
          this.typed = insert;
          this.insertKey("Escape");
        }
        return null;
      }
      this.run(keys);
      return null;
    }
    // "/pattern" or "?pattern" from the command line
    find(pattern, back) {
      let re;
      try {
        re = new RegExp(pattern.replace(/\\</g, "\\b").replace(/\\>/g, "\\b"), "g");
      } catch (e) {
        return { msg: `E486: Pattern not found: ${pattern}` };
      }
      this.search = { re, back, pattern };
      return this.findNext(false);
    }
    findNext(reverse) {
      if (!this.search) return { msg: "E35: No previous regular expression" };
      const { re, pattern } = this.search;
      const back = !!this.search.back !== reverse;
      const hits = [];
      re.lastIndex = 0;
      for (let m; (m = re.exec(this.text));) {
        hits.push(m.index);
        if (!m[0].length) re.lastIndex++;
      }
      if (!hits.length) return { msg: `E486: Pattern not found: ${pattern}` };
      let to = back ? [...hits].reverse().find((h) => h < this.pos) : hits.find((h) => h > this.pos);
      let wrapped = false;
      if (to === undefined) {
        to = back ? hits[hits.length - 1] : hits[0];
        wrapped = true;
      }
      this.pos = to;
      return {
        msg: wrapped
          ? back
            ? "search hit TOP, continuing at BOTTOM"
            : "search hit BOTTOM, continuing at TOP"
          : (back ? "?" : "/") + pattern,
      };
    }
    /* ex commands that change the buffer (:s, :d, :N); the screen runs :w :q itself */
    ex(cmd) {
      const c = cmd.trim();
      let m;
      if ((m = c.match(/^(\d+)$/))) {
        this.pos = this.at(Number(m[1]) - 1, 0);
        this.pos = this.firstNonBlank();
        return null;
      }
      if (c === "$") {
        this.pos = this.at(this.lines().length - 1, 0);
        return null;
      }
      if ((m = c.match(/^(%|\d+(?:,\d+)?|\.)?s(.)(.*?)\2(.*?)(?:\2([gi]*))?$/))) {
        const [, range, , pat, rep, flags = ""] = m;
        const ls = this.lines();
        const [row] = this.rc();
        let a = row,
          b = row;
        if (range === "%") [a, b] = [0, ls.length - 1];
        else if (range && range !== ".") {
          const [x, y] = range.split(",").map((v) => Number(v) - 1);
          [a, b] = [x, y ?? x];
        }
        let re;
        try {
          re = new RegExp(pat, (flags.includes("g") ? "g" : "") + (flags.includes("i") ? "i" : ""));
        } catch (e) {
          return { msg: `E486: Pattern not found: ${pat}` };
        }
        let n = 0;
        const out = ls.map((l, i) => {
          if (i < a || i > b || !re.test(l)) return l;
          re.lastIndex = 0;
          n++;
          return l.replace(re, rep.replace(/\\\//g, "/").replace(/&/g, "$$&"));
        });
        if (!n) return { msg: `E486: Pattern not found: ${pat}` };
        this.snapshot();
        this.text = out.join("\n");
        this.pos = this.at(b, 0);
        return { msg: n > 1 ? `${n} substitutions on ${n} lines` : "" };
      }
      if ((m = c.match(/^(\d+)?,?(\d+)?d$/))) {
        const ls = this.lines();
        const a = m[1] ? Number(m[1]) - 1 : this.rc()[0];
        const b = m[2] ? Number(m[2]) - 1 : a;
        return this.lineOp("d", b - a + 1 || 1, Math.min(a, ls.length - 1));
      }
      if (/^set\s/.test(c) || c === "noh" || c === "nohlsearch") return null;
      return undefined; // not a buffer command
    }
  }
  IG.Vim = Vim;
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
