/* A bash-compatible interpreter (subset large enough for day-to-day ops work):
 * lexer → parser (AST) → expansion (brace, tilde, parameter, command substitution,
 * arithmetic, word splitting, pathname) → execution with fd-level redirections.
 * Control flow: if/elif/else, for (list & C-style), select, while/until, case, functions,
 * { } groups, ( ) subshells, [[ ]], (( )), &&, ||, !, pipelines, background &.
 * What it prints was compared with bash 5.1.16 (Ubuntu 22.04).
 * Commands can wait for what somebody types (read, passwd, sudo): what runs them is written as generators. A question
 * goes up to the shell that has the terminal (Shell.goOn in shell.js), and the answer comes back the same way. */
(function (IG) {
  "use strict";

  /** The text ends in the middle of a command. want: the sign that is missing; at: where the piece without it begins. */
  class Incomplete extends Error {
    constructor(want = "", at = 0) {
      super(want ? `unexpected EOF while looking for matching \`${want}'` : "syntax error: unexpected end of file");
      this.items = null; // the commands before it, as far as they are complete
      this.want = want;
      this.at = at;
    }
  }
  /** at: the place of the word that does not fit; before: what bash says first */
  class BashSyntax extends Error {
    constructor(message, at, before = "") {
      super(message);
      this.items = null;
      this.at = at;
      this.before = before;
    }
  }
  class Flow {
    constructor(kind, n = 1, code = 0) {
      this.kind = kind;
      this.n = n;
      this.code = code;
      this.typed = false; // Ctrl+C at a question
      /** @type {any} */
      this.limit = null; // of `timeout`: its time is up, and this `signal` was sent
      this.signal = "";
    }
  }
  /** Is this a program that may wait (a generator that has begun)? */
  const isTalk = (x) => !!x && typeof x === "object" && typeof x.next === "function";
  /** Runs one to its end where nobody can answer: in $( ), in a trap, in the background, for xargs. */
  function through(talk) {
    let now = talk.next();
    while (!now.done) now = talk.next(undefined);
    return now.value;
  }
  /** An expansion that cannot be done. fatal: a script ends there (${x:?}, set -u); else only its line does. */
  class Fault extends Error {
    constructor(message, fatal = false) {
      super(message);
      this.fatal = fatal;
    }
  }
  // the ends of what does not end by itself: a job goes on for ever, the time of `timeout` is up
  const STOPS = new Set(["endless", "timeout"]);
  // stdin is a consumable stream so `while read` loops and `cat` share one input
  const mkIn = (data, tty) => ({ data: String(data || ""), pos: 0, tty: !!tty });
  /** The files that stand behind the input and the numbers of an io: each has been opened once. */
  const opened = (io) => [io.stdin, ...Object.values(io.fd).map((x) => x && (x.in || x))].filter((x) => x && x.file);
  const readAll = (s) => {
    if (!s) return "";
    const t = s.data.slice(s.pos);
    s.pos = s.data.length;
    return t;
  };
  /** The next line of an input, null when there is none. */
  const nextLine = (s) => {
    if (!s || s.pos >= s.data.length) return null;
    const end = s.data.indexOf("\n", s.pos);
    const line = s.data.slice(s.pos, end < 0 ? undefined : end);
    s.pos = end < 0 ? s.data.length : end + 1;
    return line;
  };

  // the words that begin a compound command
  const OPENS = ["{", "if", "while", "until", "for", "select", "case", "[["];
  const OPS = [
    "&&",
    "||",
    ";;&",
    ";;",
    ";&",
    "<<<",
    "<<-",
    "<<",
    ">>",
    ">&",
    "<&",
    "<>",
    "&>>",
    "&>",
    "|&",
    ">|",
    "|",
    "&",
    ";",
    "(",
    ")",
    "<",
    ">",
  ];
  const REDIRS = ["<", ">", ">>", ">|", "<>", "<<", "<<-", "<<<", ">&", "<&", "&>", "&>>"];
  const CASE_ENDS = [";;", ";&", ";;&"];
  const RESERVED = new Set([
    "if",
    "then",
    "elif",
    "else",
    "fi",
    "for",
    "in",
    "do",
    "done",
    "while",
    "until",
    "case",
    "esac",
    "function",
    "{",
    "}",
    "!",
    "[[",
    "]]",
    "select",
    "time",
  ]);
  // only these take name=(a b c) among their words
  const DECLARE = new Set(["declare", "typeset", "local", "readonly", "export"]);

  /* ================================================================ lexer */
  /** The end of $'…' that begins at j. */
  function dollarQuote(src, j) {
    for (let k = j + 2; k < src.length; k++) {
      if (src[k] === "\\") k++;
      else if (src[k] === "'") return k + 1;
    }
    throw new Incomplete("'", j);
  }
  /** The end of '…' or `…` that begins at j. In `…` a \ keeps the next ` from ending it. */
  const quoteEnd = (src, j) => {
    let k = src.indexOf(src[j], j + 1);
    while (k > 0 && src[j] === "`" && (/\\+$/.exec(src.slice(j + 1, k)) || [""])[0].length % 2)
      k = src.indexOf("`", k + 1);
    if (k < 0) throw new Incomplete(src[j], j);
    return k + 1;
  };
  /* The end of a quoted or bracketed piece of `src`: `j` is the place after the opening sign, the answer
   * the place after the closing one. */
  function balanced(src, j, open, close) {
    const from = j - 1;
    let depth = 1;
    while (j < src.length) {
      const c = src[j];
      if (c === "\\") {
        j += 2;
        continue;
      }
      if (c === "$" && src[j + 1] === "'" && open !== "{") {
        j = dollarQuote(src, j);
        continue;
      }
      if ((c === "'" && open !== "{") || c === "`") {
        j = quoteEnd(src, j);
        continue;
      }
      if (c === '"') {
        j = dquote(src, j + 1);
        continue;
      }
      // a comment in $( ) of several lines
      if (c === "#" && open === "(" && /[\s;]/.test(src[j - 1])) {
        while (j < src.length && src[j] !== "\n") j++;
        continue;
      }
      if (c === "$" && src[j + 1] === "(") {
        j = balanced(src, j + 2, "(", ")");
        continue;
      }
      if (c === "$" && src[j + 1] === "{") {
        j = balanced(src, j + 2, "{", "}");
        continue;
      }
      if (c === open && open !== "{") depth++;
      else if (c === close) {
        depth--;
        if (!depth) return j + 1;
      }
      j++;
    }
    throw new Incomplete(close, from);
  }
  function dquote(src, j) {
    const from = j - 1;
    while (j < src.length) {
      const c = src[j];
      if (c === "\\") {
        j += 2;
        continue;
      }
      if (c === '"') return j + 1;
      if (c === "$" && src[j + 1] === "(") {
        j = balanced(src, j + 2, "(", ")");
        continue;
      }
      if (c === "$" && src[j + 1] === "{") {
        j = balanced(src, j + 2, "{", "}");
        continue;
      }
      if (c === "`") {
        j = quoteEnd(src, j);
        continue;
      }
      j++;
    }
    throw new Incomplete('"', from);
  }
  /** name[key]: the place after the ] of the [ at i, or 0 when there is none. */
  function subscript(src, i) {
    let depth = 0;
    let j = i;
    while (j < src.length && src[j] !== "\n") {
      const c = src[j];
      if (c === "\\") j += 2;
      else if (c === "'") {
        j = src.indexOf("'", j + 1) + 1;
        if (!j) return 0;
      } else if (c === '"') j = dquote(src, j + 1);
      else if (c === "$" && src[j + 1] === "(") j = balanced(src, j + 2, "(", ")");
      else if (c === "$" && src[j + 1] === "{") j = balanced(src, j + 2, "{", "}");
      else {
        if (c === "[") depth++;
        else if (c === "]" && !--depth) return j + 1;
        j++;
      }
    }
    return 0;
  }
  /** name=value, name[key]+=value: its parts, or null. */
  function assignment(w) {
    const m = /^[A-Za-z_]\w*/.exec(w);
    if (!m) return null;
    let i = m[0].length;
    let sub;
    if (w[i] === "[") {
      const e = subscript(w, i);
      if (!e) return null;
      sub = w.slice(i + 1, e - 1);
      i = e;
    }
    const add = w[i] === "+" && w[i + 1] === "=";
    if (add) i++;
    return w[i] === "=" ? { name: m[0], sub, add, value: w.slice(i + 1) } : null;
  }
  // <(commands) and >(commands): a file name that stands for the output or the input of the commands
  const isProcSub = (s, i) => (s[i] === "<" || s[i] === ">") && s[i + 1] === "(";
  // ?(a|b) *(a|b) +(a|b) @(a|b) !(a|b), after shopt -s extglob and in [[ ]]
  const isExtGlob = (s, i) => s[i + 1] === "(" && "?*+@!".includes(s[i]);
  const blank = (c) => c === " " || c === "\t";

  /** o.extglob: patterns like !(*.txt) are words (from this place on, if it is a number); o.file: a script, where a here-document may end with the text. */
  function lex(src, o = {}) {
    const toks = [];
    const heredocs = [];
    const extglob = (at) => o.extglob === true || (o.extglob > 0 && at >= o.extglob);
    let i = 0;
    const n = src.length;
    let inCond = false;
    let regex = false; // the word after =~: brackets and | belong to it
    const prevIsWordish = () => {
      const t = toks[toks.length - 1];
      return !!t && t.t === "w" && !RESERVED.has(t.v);
    };
    function readHeredocs() {
      // i points just after a newline
      for (const h of heredocs.splice(0)) {
        const lines = [];
        for (;;) {
          if (i >= n && o.file) {
            h.tok.unended = `line ${src.replace(/\n$/, "").split("\n").length}: warning: here-document at line ${h.tok.line} delimited by end-of-file (wanted \`${h.delim}')\n`;
            break;
          }
          if (i >= n) throw new Incomplete();
          let e = src.indexOf("\n", i);
          if (e < 0) e = n;
          const line = src.slice(i, e);
          i = e + 1;
          const cmp = h.strip ? line.replace(/^\t+/, "") : line;
          if (cmp === h.delim) break;
          lines.push(h.strip ? line.replace(/^\t+/, "") : line);
          if (e === n && !o.file) throw new Incomplete();
        }
        h.tok.body = lines.length ? lines.join("\n") + "\n" : "";
      }
    }
    // the place of each token in the text (a background job is listed by its own words) and its line
    let from = 0;
    let line = 1;
    let seen = 0;
    const place = () => {
      for (let k = toks.length - 1; k >= 0 && toks[k].end === undefined; k--) {
        while (seen < from) if (src[seen++] === "\n") line++;
        toks[k].at = from;
        toks[k].line = line;
        toks[k].end = i;
      }
      from = i;
    };
    /** Reads a word. inArray: one of the words of name=( ). Answers with the words in the brackets of name=( ). */
    function word(inArray) {
      const s = i;
      const assigns = !inArray && !prevIsWordish();
      while (i < n) {
        const d = src[i];
        if (blank(d) || d === "\n") break;
        if (!inCond && isProcSub(src, i)) {
          i = balanced(src, i + 2, "(", ")");
          continue;
        }
        if ((inCond || extglob(i)) && isExtGlob(src, i) && !regex) {
          i = balanced(src, i + 2, "(", ")");
          continue;
        }
        if (regex && d === "(") {
          i = balanced(src, i + 1, "(", ")");
          continue;
        }
        if (d === "(" && !inCond && !inArray && src[i - 1] === "=" && i > s) {
          const left = assignment(src.slice(s, i));
          if (left && !left.value) return elements();
        }
        if ("|&;()<>".includes(d)) {
          // inside [[ ]], ( ) | < > that are part of a word (e.g. a regex) stay in the word
          if (inCond && (i > s || regex) && d !== ";" && src.slice(i, i + 2) !== "&&" && src.slice(i, i + 2) !== "||") {
            i++;
            continue;
          }
          break;
        }
        if (d === "\\") {
          if (i + 1 >= n) throw new Incomplete();
          i += 2;
          continue;
        }
        if (d === "'" || d === "`") {
          i = quoteEnd(src, i);
          continue;
        }
        if (d === '"') {
          i = dquote(src, i + 1);
          continue;
        }
        if (d === "$" && src[i + 1] === "'") {
          i = dollarQuote(src, i);
          continue;
        }
        if (d === "$" && src[i + 1] === "(") {
          i = balanced(src, i + 2, "(", ")");
          continue;
        }
        if (d === "$" && src[i + 1] === "[") {
          i = balanced(src, i + 2, "[", "]");
          continue;
        }
        if (d === "$" && src[i + 1] === "{") {
          i = balanced(src, i + 2, "{", "}");
          continue;
        }
        // m[a b]=1 is one word
        if (d === "[" && (inArray ? i === s : assigns && /^[A-Za-z_]\w*$/.test(src.slice(s, i)))) {
          const e = subscript(src, i);
          if (e && /^\+?=/.test(src.slice(e, e + 2))) {
            i = e;
            continue;
          }
        }
        i++;
      }
      return null;
    }
    // the words between the brackets of name=( … ), which may stand on several lines
    function elements() {
      const items = [];
      const open = i++;
      for (;;) {
        while (i < n && (/\s/.test(src[i]) || (src[i] === "\\" && src[i + 1] === "\n"))) i += src[i] === "\\" ? 2 : 1;
        if (i >= n) throw new Incomplete(")", open);
        if (src[i] === "#") {
          while (i < n && src[i] !== "\n") i++;
          continue;
        }
        if (src[i] === ")") {
          i++;
          return items;
        }
        const op = !isProcSub(src, i) && OPS.find((x) => src.startsWith(x, i));
        if (op) throw new BashSyntax(`syntax error near unexpected token \`${op}'`, i);
        const s = i;
        word(true);
        items.push(src.slice(s, i));
      }
    }
    while (i < n) {
      place();
      const c = src[i];
      if (blank(c)) {
        i++;
        continue;
      }
      if (c === "\\" && src[i + 1] === "\n") {
        i += 2;
        continue;
      }
      if (c === "\n") {
        toks.push({ t: "nl" });
        i++;
        if (heredocs.length) {
          place();
          readHeredocs();
        }
        continue;
      }
      if (c === "#") {
        while (i < n && src[i] !== "\n") i++;
        continue;
      }
      // (( arithmetic command ))
      if (c === "(" && src[i + 1] === "(" && !prevIsWordish() && !regex) {
        const end = balanced(src, i + 2, "(", ")");
        if (src[end] !== ")") {
          /* not arithmetic: treat as subshell */
        } else {
          toks.push({ t: "arith", v: src.slice(i + 2, end - 1) });
          i = end + 1;
          continue;
        }
      }
      // io number: 2> 2>> 1>&2 etc.
      const io = /^(\d{1,3})(?=[<>])/.exec(src.slice(i, i + 4));
      // {log}> file: a free number, which is kept in $log
      const into =
        !inCond && src[i] === "{" && /^\{([A-Za-z_]\w*(?:\[[^\]\s]*\])?)\}(?=[<>](?!\())/.exec(src.slice(i, i + 200));
      if ((io || into) && !inCond) {
        i += io ? io[1].length : into[0].length;
        const op = OPS.find((x) => src.startsWith(x, i));
        toks.push(io ? { t: "op", v: op, fd: Number(io[1]) } : { t: "op", v: op, into: into[1] });
        i += op.length;
        if (op === "<<" || op === "<<-") pendingHeredoc(op);
        continue;
      }
      const op =
        !regex &&
        (inCond || !isProcSub(src, i)) &&
        !(extglob(i) && isExtGlob(src, i)) &&
        OPS.find((x) => src.startsWith(x, i));
      if (op) {
        toks.push({ t: "op", v: op });
        i += op.length;
        if (op === "<<" || op === "<<-") pendingHeredoc(op);
        continue;
      }
      // word
      const s = i;
      const first = !prevIsWordish();
      const array = word(false);
      const v = src.slice(s, i);
      toks.push(array ? { t: "w", v, array } : { t: "w", v });
      regex = false;
      if (v === "[[" && first) inCond = true;
      else if (v === "]]") inCond = false;
      else if (inCond && v === "=~") {
        while (blank(src[i])) i++;
        regex = i < n && src[i] !== "\n";
      }
    }
    if (heredocs.length) {
      if (!o.file) throw new Incomplete();
      place();
      readHeredocs();
    }
    place();
    return toks;

    function pendingHeredoc(op) {
      // delimiter word follows
      while (blank(src[i])) i++;
      const s = i;
      while (i < n && !/[\s|&;()<>]/.test(src[i])) {
        if (src[i] === "'" || src[i] === '"') {
          const k = src.indexOf(src[i], i + 1);
          i = k < 0 ? n : k + 1;
          continue;
        }
        i++;
      }
      const raw = src.slice(s, i);
      if (!raw) throw new BashSyntax("syntax error near unexpected token `newline'", i);
      const tok = { t: "w", v: raw, heredoc: true };
      toks.push(tok);
      heredocs.push({ tok, delim: raw.replace(/['"\\]/g, ""), strip: op === "<<-" });
      tok.quotedDelim = /['"\\]/.test(raw);
    }
  }

  /* ================================================================ parser */
  /** What a line or a script says. Its commands carry their line; o: see lex. */
  function parse(src, o) {
    const toks = lex(src, o);
    let p = 0;
    const peek = () => toks[p];
    const isW = (t, v) => t && t.t === "w" && (v === undefined || t.v === v);
    const isOp = (t, v) => t && t.t === "op" && (v === undefined || t.v === v);
    const isEnd = (t) => t && t.t === "op" && CASE_ENDS.includes(t.v);
    const skipNl = () => {
      while (peek() && peek().t === "nl") p++;
    };
    const err = (t) => {
      const said = !t || t.t === "nl" ? "newline" : t.t === "arith" ? "((" : t.v;
      return new BashSyntax(`syntax error near unexpected token \`${said}'`, t ? t.at : src.length);
    };
    const expectW = (v) => {
      skipNl();
      const t = peek();
      if (!isW(t, v)) {
        if (!t) throw new Incomplete();
        throw err(t);
      }
      p++;
    };

    let whole = []; // the commands of the text that are complete, for a mistake that comes later
    function list(stops) {
      const items = [];
      if (!stops) whole = items;
      skipNl();
      while (peek()) {
        const t = peek();
        if (stops && isW(t) && stops.includes(t.v)) break;
        if (stops && (isOp(t, ")") || isEnd(t))) break;
        const start = t.at;
        const node = andOr();
        const end = toks[p - 1].end;
        let op = ";";
        let nx = peek();
        if (isOp(nx, ";") || isOp(nx, "&")) {
          op = nx.v;
          p++;
          nx = peek();
        } else if (nx && nx.t !== "nl" && !(stops && (isOp(nx, ")") || isEnd(nx)))) throw err(nx);
        // nl: the last command of its line. When one fails to be read, bash goes on with the next line.
        const nl = !nx || nx.t === "nl";
        const until = nx ? nx.line : Infinity; // the line that it ends in
        items.push(op === "&" ? { node, op, nl, until, text: src.slice(start, end) } : { node, op, nl, until });
        skipNl();
      }
      if (stops && !stops.includes("esac") && !items.length && peek()) throw err(peek());
      return { type: "list", items };
    }
    function andOr() {
      const first = pipeline();
      const rest = [];
      while (isOp(peek(), "&&") || isOp(peek(), "||")) {
        const op = peek().v;
        p++;
        skipNl();
        if (!peek()) throw new Incomplete();
        rest.push({ op, node: pipeline() });
      }
      return rest.length ? { type: "andor", first, rest } : first;
    }
    function pipeline() {
      // `time` before a pipeline or a compound command; alone it is a command
      const nx = toks[p + 1];
      if (isW(peek(), "time") && nx && nx.t !== "nl" && (nx.t !== "op" || nx.v === "(")) {
        p++;
        const posix = isW(peek(), "-p");
        if (posix) p++;
        if (!peek()) throw new Incomplete();
        return { type: "time", posix, node: pipeline() };
      }
      let bang = false;
      while (isW(peek(), "!")) {
        bang = !bang;
        p++;
      }
      const cmds = [command()];
      const errPipe = [];
      while (isOp(peek(), "|") || isOp(peek(), "|&")) {
        errPipe.push(peek().v === "|&");
        p++;
        skipNl();
        if (!peek()) throw new Incomplete();
        cmds.push(command());
      }
      return cmds.length > 1 || bang ? { type: "pipe", cmds, bang, errPipe } : cmds[0];
    }
    function redirs(node) {
      while (isOp(peek()) && REDIRS.includes(peek().v)) {
        const op = peek();
        p++;
        const target = peek();
        if (!target || target.t !== "w") {
          if (!target) throw new Incomplete();
          throw err(target);
        }
        p++;
        const { v, body, quotedDelim, unended } = target;
        node.redirs.push({ op: op.v, fd: op.fd, into: op.into, target: v, body, quoted: quotedDelim, unended });
      }
      return node;
    }
    function command() {
      const t = peek();
      const node = commandAt(t);
      node.line = t.line;
      return node;
    }
    // do … done, or { … } as it may stand there
    function doBody() {
      if (isOp(peek(), ";")) p++;
      skipNl();
      const open = isW(peek(), "{") ? ["{", "}"] : ["do", "done"];
      expectW(open[0]);
      const body = list([open[1]]);
      expectW(open[1]);
      return body;
    }
    function commandAt(t) {
      if (!t) throw new Incomplete();
      if (t.t === "arith") {
        p++;
        return redirs({ type: "arith", expr: t.v, redirs: [] });
      }
      if (isOp(t, "(")) {
        p++;
        const body = list([]);
        if (!isOp(peek(), ")")) {
          if (!peek()) throw new Incomplete();
          throw err(peek());
        }
        p++;
        return redirs({ type: "subshell", body, redirs: [] });
      }
      if (isW(t)) {
        switch (t.v) {
          case "{": {
            p++;
            const body = list(["}"]);
            expectW("}");
            return redirs({ type: "group", body, redirs: [] });
          }
          case "if": {
            p++;
            const clauses = [];
            let cond = list(["then"]);
            expectW("then");
            let body = list(["elif", "else", "fi"]);
            clauses.push({ cond, body });
            let els = null;
            for (;;) {
              skipNl();
              const k = peek();
              if (!k) throw new Incomplete();
              if (isW(k, "elif")) {
                p++;
                cond = list(["then"]);
                expectW("then");
                body = list(["elif", "else", "fi"]);
                clauses.push({ cond, body });
                continue;
              }
              if (isW(k, "else")) {
                p++;
                els = list(["fi"]);
                expectW("fi");
                break;
              }
              if (isW(k, "fi")) {
                p++;
                break;
              }
              throw err(k);
            }
            return redirs({ type: "if", clauses, els, redirs: [] });
          }
          case "while":
          case "until": {
            p++;
            const cond = list(["do"]);
            expectW("do");
            const body = list(["done"]);
            expectW("done");
            return redirs({ type: "while", until: t.v === "until", cond, body, redirs: [] });
          }
          case "for":
          case "select": {
            p++;
            if (t.v === "for" && peek() && peek().t === "arith") {
              const parts = peek().v.split(";");
              if (parts.length !== 3) throw new BashSyntax("syntax error: arithmetic expression required", peek().at);
              p++;
              const [init, cond, step] = parts;
              return redirs({ type: "cfor", expr: parts, init, cond, step, body: doBody(), redirs: [] });
            }
            const v = peek();
            if (!isW(v)) {
              if (!v) throw new Incomplete();
              throw err(v);
            }
            p++;
            let words = null;
            skipNlIfIn();
            if (isW(peek(), "in")) {
              p++;
              words = [];
              while (isW(peek())) {
                words.push(peek().v);
                p++;
              }
              if (peek() && peek().t !== "nl" && !isOp(peek(), ";")) throw err(peek());
            }
            return redirs({ type: t.v, name: v.v, words, body: doBody(), redirs: [] });
          }
          case "case": {
            p++;
            const w = peek();
            if (!isW(w)) {
              if (!w) throw new Incomplete();
              throw err(w);
            }
            p++;
            skipNl();
            expectW("in");
            const items = [];
            for (;;) {
              skipNl();
              const k = peek();
              if (!k) throw new Incomplete();
              if (isW(k, "esac")) {
                p++;
                break;
              }
              if (isOp(k, "(")) p++;
              const pats = [];
              for (;;) {
                const pt = peek();
                if (!isW(pt)) {
                  if (!pt) throw new Incomplete();
                  throw err(pt);
                }
                pats.push(pt.v);
                p++;
                if (isOp(peek(), "|")) {
                  p++;
                  continue;
                }
                break;
              }
              if (!isOp(peek(), ")")) {
                if (!peek()) throw new Incomplete();
                throw err(peek());
              }
              p++;
              const body = list(["esac"]);
              const end = isEnd(peek()) ? peek().v : ";;";
              items.push({ pats, body, end });
              if (isEnd(peek())) p++;
              else if (!isW(peek(), "esac")) {
                if (!peek()) throw new Incomplete();
                throw err(peek());
              }
            }
            return redirs({ type: "case", word: w.v, items, redirs: [] });
          }
          case "function": {
            p++;
            const nm = peek();
            if (!isW(nm)) {
              if (!nm) throw new Incomplete();
              throw err(nm);
            }
            p++;
            if (isOp(peek(), "(")) {
              p++;
              if (!isOp(peek(), ")")) throw err(peek());
              p++;
            }
            skipNl();
            return { type: "func", name: nm.v, body: command() };
          }
          case "[[": {
            const from = ++p;
            const words = [];
            while (peek() && !isW(peek(), "]]")) {
              const k = peek();
              if (k.t !== "nl") words.push(k.t === "op" ? { op: k.v } : k.v);
              p++;
            }
            if (!peek()) throw new Incomplete();
            p++;
            checkCond(toks.slice(from, p));
            return redirs({ type: "cond", words, redirs: [] });
          }
          case "coproc": {
            p++;
            // coproc NAME { … }: only in front of a compound command it is a name
            const next = toks[p + 1];
            const named =
              isW(peek()) &&
              next &&
              (isOp(next, "(") || next.t === "arith" || (next.t === "w" && OPENS.includes(next.v)));
            const name = named ? toks[p++].v : "COPROC";
            return { type: "coproc", name, body: command() };
          }
          default:
            if (["then", "elif", "else", "fi", "do", "done", "esac", "}"].includes(t.v)) throw err(t);
        }
        // function definition name() { ... }
        if (isOp(toks[p + 1], "(") && isOp(toks[p + 2], ")") && /^[^\s$'"`=()]+$/.test(t.v)) {
          p += 3;
          skipNl();
          const body = command();
          if (body.type === "simple") throw err(toks.find((x) => x.line === body.line && x.t === "w" && x.at > t.at));
          return { type: "func", name: t.v, body };
        }
      }
      const node = { type: "simple", assigns: [], words: [], redirs: [] };
      for (;;) {
        const k = peek();
        if (!k) break;
        if (isOp(k) && REDIRS.includes(k.v)) {
          redirs(node);
          continue;
        }
        if (k.t !== "w") break;
        const left = !node.words.length && assignment(k.v);
        if (left) {
          // a=(x y) has its words apart from the text
          node.assigns.push(k.array ? { ...left, raw: k.v, array: k.array } : { ...left, raw: k.v });
          p++;
          continue;
        }
        if (k.array) {
          if (!DECLARE.has(node.words[0])) throw err({ t: "op", v: "(", at: k.at });
          (node.arrays || (node.arrays = {}))[node.words.length] = k.array;
        }
        node.words.push(k.v);
        p++;
      }
      if (!node.words.length && !node.assigns.length && !node.redirs.length) throw err(peek());
      if (isOp(peek(), "(")) throw err(node.words.length === 1 && toks[p + 1] ? toks[p + 1] : peek());
      return node;
    }
    /* What stands in [[ ]] has to be an expression. ks: its tokens, the last one is the ]] */
    function checkCond(ks) {
      let i = 0;
      const skip = () => {
        while (ks[i].t === "nl") i++;
      };
      const closes = () => isW(ks[i], "]]");
      const bad = (before, t = ks[i]) => {
        // the word of the line at the place where bash has stopped reading
        const from = src.lastIndexOf("\n", t.at - 1) + 1;
        const line = src.slice(from).split("\n")[0] + "\n";
        let at = Math.min(t.end - from, line.length - 1);
        while (at && /\s/.test(line[at])) at--;
        const end = at + 1;
        while (at && !" \n\t;|&".includes(line[at])) at--;
        while (at < end && /\s/.test(line[at])) at++;
        throw new BashSyntax(`syntax error near \`${line.slice(at, end)}'`, t.at, before);
      };
      const term = () => {
        skip();
        const t = ks[i];
        if (closes()) bad("");
        i++;
        if (isW(t, "!")) return term();
        if (isOp(t, "(")) {
          any();
          if (!isOp(ks[i], ")"))
            bad(ks[i].t === "op" ? `unexpected token \`${ks[i].v}', expected \`)'` : "expected `)'");
          i++;
        } else if (t.t !== "w") bad(`unexpected token \`${t.v}' in conditional command`, t);
        else if (/^-[a-hknoprstuvwxzGLNORS]$/.test(t.v)) {
          if (ks[i].t !== "w" || closes()) bad(`unexpected argument \`${ks[i].v}' to conditional unary operator`);
          i++;
        } else if (!closes() && !(ks[i].t === "op" && ["&&", "||", ")"].includes(ks[i].v)) && ks[i].t !== "nl") {
          if (!BIN.includes(ks[i].v) && !isOp(ks[i], "<") && !isOp(ks[i], ">"))
            bad(`${ks[i].t === "op" ? `unexpected token \`${ks[i].v}', ` : ""}conditional binary operator expected`);
          i++;
          if (ks[i].t !== "w" || closes())
            bad(`unexpected argument \`${ks[i].v ?? "newline"}' to conditional binary operator`);
          i++;
        }
        skip();
      };
      const all = () => {
        term();
        while (isOp(ks[i], "&&")) {
          i++;
          term();
        }
      };
      const any = () => {
        all();
        while (isOp(ks[i], "||")) {
          i++;
          all();
        }
      };
      any();
      if (!closes())
        bad(`syntax error in conditional expression${ks[i].t === "op" ? `: unexpected token \`${ks[i].v}'` : ""}`);
    }
    function skipNlIfIn() {
      let q = p;
      while (toks[q] && toks[q].t === "nl") q++;
      if (isW(toks[q], "in")) p = q;
    }

    try {
      const ast = list(null);
      if (p < toks.length) throw err(toks[p]);
      return ast;
    } catch (e) {
      // the line with the mistake is not run at all
      let k = whole.length;
      while (k > 0 && !whole[k - 1].nl) k--;
      if (e instanceof Incomplete || e instanceof BashSyntax) e.items = whole.slice(0, k);
      throw e;
    }
  }
  /* A script: {ast, fault}. bash reads and runs it line by line, so what stands before a mistake has run already:
   * `ast` holds that part, `fault` the message. */
  function parseScript(src, name, opts = {}) {
    // it counts from the line after `shopt -s extglob`
    const on = /^.*\bshopt\s+-s\s[\w ]*\bextglob\b.*$/m.exec(src);
    const o = { file: true, extglob: !!opts.extglob || (on ? on.index + on[0].length : false) };
    try {
      return { ast: parse(src, o), fault: "" };
    } catch (e) {
      if (!(e instanceof Incomplete || e instanceof BashSyntax)) throw e;
      const lines = src.split("\n");
      const last = lines.length + (lines[lines.length - 1] === "" ? 0 : 1);
      const lineOf = (at) => src.slice(0, at).split("\n").length;
      const at = lineOf(Math.min(e.at || 0, src.length));
      let ast = { type: "list", items: e.items || [] };
      for (let k = e.items ? 0 : Math.min(at, lines.length); k > 0; k--) {
        try {
          ast = parse(lines.slice(0, k).join("\n") + "\n", { extglob: o.extglob });
          break;
        } catch (short) {
          /* the command goes on in the next line */
        }
      }
      const say = (line, text) => `${name}: line ${line}: ${text}\n`;
      const eof = say(last, "syntax error: unexpected end of file");
      if (e instanceof BashSyntax)
        return {
          ast,
          fault: (e.before ? say(at, e.before) : "") + say(at, e.message) + say(at, `\`${lines[at - 1]}'`),
        };
      return { ast, fault: e.want ? say(at, e.message) + eof : eof };
    }
  }

  /* ================================================================ patterns */
  const CLASSES = {
    alpha: "a-zA-Z",
    digit: "0-9",
    alnum: "a-zA-Z0-9",
    upper: "A-Z",
    lower: "a-z",
    space: "\\s",
    blank: " \\t",
    punct: "!-\\/:-@\\[-`{-~",
    xdigit: "0-9A-Fa-f",
    print: " -~",
    graph: "!-~",
    cntrl: "\\x00-\\x1f",
    word: "\\w",
  };
  const literal = (c) => c.replace(/[.*+?^${}()|[\]\\/-]/, "\\$&");
  /** A pattern of the shell as a regular expression. A \ stands before what was quoted. lazy: as short as it can be. */
  function globSource(pat, lazy = false) {
    let re = "";
    for (let i = 0; i < pat.length; i++) {
      const c = pat[i];
      if (c === "\\") {
        re += literal(pat[++i] ?? "\\");
        continue;
      }
      if (isExtGlob(pat, i)) {
        // the alternatives between the brackets
        const parts = [""];
        let depth = 1;
        let j = i + 2;
        for (; j < pat.length; j++) {
          const d = pat[j];
          if (d === "\\") {
            parts[parts.length - 1] += d + (pat[++j] ?? "");
            continue;
          }
          if (d === "(") depth++;
          else if (d === ")" && !--depth) break;
          if (d === "|" && depth === 1) parts.push("");
          else parts[parts.length - 1] += d;
        }
        if (!depth) {
          const any = parts.map((x) => globSource(x, lazy)).join("|");
          const more = lazy ? "?" : "";
          re +=
            c === "!"
              ? `(?:(?!(?:${any})${globSource(pat.slice(j + 1))}$)[^]*${more})`
              : `(?:${any})${c === "@" ? "" : c + more}`;
          i = j;
          continue;
        }
      }
      if (c === "*") {
        while (pat[i + 1] === "*") i++;
        re += lazy ? "[^]*?" : "[^]*";
      } else if (c === "?") re += "[^]";
      else if (c === "[") {
        let j = i + 1;
        if (pat[j] === "!" || pat[j] === "^") j++;
        const from = j;
        if (pat[j] === "]") j++;
        while (j < pat.length && pat[j] !== "]") {
          const named = pat[j] === "[" && /^\[[:.=]\w+[:.=]\]/.exec(pat.slice(j, j + 12));
          j += named ? named[0].length : pat[j] === "\\" ? 2 : 1;
        }
        if (j >= pat.length) {
          re += "\\[";
          continue;
        }
        let cls = "";
        for (let k = from; k < j; k++) {
          const named = pat[k] === "[" && /^\[:(\w+):\]/.exec(pat.slice(k, k + 12));
          if (named) {
            cls += CLASSES[named[1]] || "";
            k += named[0].length - 1;
          } else if (pat[k] === "-" && k > from && k < j - 1) cls += "-";
          else cls += literal(pat[k] === "\\" ? pat[++k] : pat[k]);
        }
        re += `[${from > i + 1 ? "^" : ""}${cls}]`;
        i = j;
      } else re += literal(c);
    }
    return re;
  }
  function globRe(pat, anchored = true, flags = "") {
    const src = globSource(pat);
    try {
      return new RegExp(anchored ? "^(?:" + src + ")$" : src, flags);
    } catch (e) {
      return /[^\s\S]/; // [z-a]: nothing is like that
    }
  }
  /** Is there a * ? [ ] or !(…) in it that was not quoted? */
  const isPattern = (g) => /(^|[^\\])(\\\\)*([*?]|\[[^\]]*[^\\]\]|[+@!]\()/.test(g) || /(^|[^\\])\[[^\\\]]\]/.test(g);
  /** ${v#p} ${v##p} ${v%p} ${v%%p}: the value without the piece at its beginning or end. */
  function trimmed(value, op, pat) {
    const long = op.length === 2;
    if (value.length > 2000 && !pat.includes("(")) {
      const src = globSource(pat, op[0] === "#" ? !long : false);
      const re = op[0] === "#" ? `^(?:${src})` : `^([^]*${long ? "?" : ""})(?:${src})$`;
      const m = new RegExp(re).exec(value);
      return !m ? value : op[0] === "#" ? value.slice(m[0].length) : m[1];
    }
    const re = globRe(pat);
    const cuts = Array.from({ length: value.length + 1 }, (_, k) => k);
    if ((op[0] === "#") === long) cuts.reverse();
    for (const k of cuts) {
      if (re.test(op[0] === "#" ? value.slice(0, k) : value.slice(k)))
        return op[0] === "#" ? value.slice(k) : value.slice(0, k);
    }
    return value;
  }

  /* ================================================================ arithmetic */
  const TWO = { "=": "==", "!": "!=", ">": ">=", "<": "<=" };
  const DIGITS = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ@_";
  const NAME = "a name"; // the kinds of a word in an expression that are not signs
  const NUMBER = "a number";
  /* $(( )), (( )), let, and the numbers in [[ ]] and a[ ]: whole numbers of 64 bits. `get` and `set` know the
   * variables: get(name, sub), set(name, sub, value). The order of the steps, and with it every message, is that of
   * bash's expr.c. */
  function arith(expr, get, set, depth = 0) {
    const text = expr.replace(/^\s+/, "");
    if (!text) return 0;
    if (depth > 1000) throw new Fault(`${text}: expression recursion level exceeded (error token is "${text}")`);
    const wrap = (v) => BigInt.asIntN(64, v);
    let pos = 0;
    /** @type {any} */
    let tok = ""; // the word that was read last, and the one before it
    let last = "";
    let at = 0; // where it begins
    let val = 0n;
    let name = null; // {name, sub} of a variable
    let op = "";
    let off = 0; // not computed: the other side of && || ?:
    const fail = (why, end = text.length) => {
      throw new Fault(`${text.slice(0, end)}: ${why} (error token is "${text.slice(at, end)}")`);
    };
    const number = (word) => {
      const bad = (why) => fail(why, at + word.length);
      let base = 10;
      let digits = word;
      const m = /^(\d+)#(.*)$/.exec(word);
      if (m) {
        base = Number(m[1]);
        digits = m[2];
        if (base < 2 || base > 64) bad("invalid arithmetic base");
      } else if (/^0x/i.test(word)) {
        base = 16;
        digits = word.slice(2);
      } else if (word[0] === "0") base = 8;
      if (m && !digits) bad("invalid integer constant");
      let v = 0n;
      for (const c of digits) {
        let d = DIGITS.indexOf(c);
        if (d < 0) bad("invalid number");
        if (base <= 36 && d > 35) d -= 26;
        if (d >= base) bad("value too great for base");
        v = wrap(v * BigInt(base) + BigInt(d));
      }
      return v;
    };
    const valueOf = (v) => {
      const raw = String(get(v.name, v.sub) ?? "").trim();
      if (!raw) return 0n;
      return /^-?[1-9]\d*$|^0$/.test(raw) ? wrap(BigInt(raw)) : BigInt(arith(raw, get, set, depth + 1));
    };
    /** The next word is x++, or an = follows (then the value is not needed). */
    const peeked = () => /^\s*(\+\+|--|=(?!=))?/.exec(text.slice(pos))[1] || "";
    function read() {
      while (/\s/.test(text[pos] || "")) pos++;
      last = tok;
      const c = text[pos];
      if (c === undefined) {
        tok = "";
        return;
      }
      at = pos;
      if (/[A-Za-z_]/.test(c)) {
        const word = /^\w+/.exec(text.slice(pos))[0];
        pos += word.length;
        let sub;
        if (text[pos] === "[") {
          const e = subscript(text, pos);
          if (!e) fail("bad array subscript");
          sub = text.slice(pos + 1, e - 1);
          pos = e;
        }
        name = { name: word, sub };
        val = off || (peeked() === "=" && last !== "++x" && last !== "--x") ? 0n : valueOf(name);
        tok = NAME;
        return;
      }
      if (/\d/.test(c)) {
        const word = /^[\w#@]+/.exec(text.slice(pos))[0];
        val = number(word);
        pos += word.length;
        tok = NUMBER;
        return;
      }
      const two = text.slice(pos, pos + 2);
      const eq = (k) => text[pos + k] === "=";
      let sign = c;
      let length = 1;
      if (TWO[c] === two) sign = two;
      else if (two === "<<" || two === ">>") {
        sign = two;
        if (eq(2)) {
          op = two;
          sign = "op=";
          length = 3;
        }
      } else if (two === "&&" || two === "||" || two === "**") sign = two;
      else if (two === "++" || two === "--") {
        length = 2;
        if (tok === NAME) sign = "x" + two;
        else if (tok === NUMBER && (last === "++x" || last === "--x")) fail(`${two}: assignment requires lvalue`);
        else if (/^\s*[A-Za-z_]/.test(text.slice(pos + 2))) sign = two + "x";
        else length = 1;
      } else if ("*/%+-&^|".includes(c) && eq(1)) {
        op = c;
        sign = "op=";
        length = 2;
      } else if (!"=!<>&|*/%+-^~?:,()".includes(c))
        fail(
          !tok || ![NAME, NUMBER].includes(tok)
            ? "syntax error: operand expected"
            : "syntax error: invalid arithmetic operator",
        );
      pos += sign === two ? 2 : length;
      tok = sign;
    }
    const binary = (o, a, b) => {
      if (!b && (o === "/" || o === "%")) {
        if (!off) fail("division by 0");
        b = 1n;
      }
      switch (o) {
        case "*":
          return wrap(a * b);
        case "/":
          return wrap(a / b);
        case "%":
          return a % b;
        case "+":
          return wrap(a + b);
        case "-":
          return wrap(a - b);
        case "<<":
          return wrap(a << (b & 63n));
        case ">>":
          return a >> (b & 63n);
        case "&":
          return a & b;
        case "|":
          return a | b;
        case "^":
          return a ^ b;
        case "==":
          return a === b ? 1n : 0n;
        case "!=":
          return a !== b ? 1n : 0n;
        case "<=":
          return a <= b ? 1n : 0n;
        case ">=":
          return a >= b ? 1n : 0n;
        case "<":
          return a < b ? 1n : 0n;
        default:
          return a > b ? 1n : 0n;
      }
    };
    const store = (v, x) => {
      if (!off) set(v.name, v.sub, String(x));
      return x;
    };
    const LEVELS = [
      ["|"],
      ["^"],
      ["&"],
      ["==", "!="],
      ["<=", ">=", "<", ">"],
      ["<<", ">>"],
      ["+", "-"],
      ["*", "/", "%"],
    ];
    function comma() {
      let v = assign();
      while (tok === ",") {
        read();
        v = assign();
      }
      return v;
    }
    function assign() {
      const v = cond();
      if (tok !== "=" && tok !== "op=") return v;
      if (last !== NAME) fail("attempted assignment to non-variable");
      const how = tok === "op=" ? op : "";
      const to = name;
      read();
      const right = assign();
      return store(to, how ? binary(how, v, right) : right);
    }
    function either(yes, fn) {
      if (!yes) off++;
      try {
        return fn();
      } finally {
        if (!yes) off--;
      }
    }
    function cond() {
      const c = or();
      if (tok !== "?") return c;
      const a = either(c, () => {
        read();
        if (!tok || tok === ":") fail("expression expected");
        return comma();
      });
      if (tok !== ":") fail("`:' expected for conditional expression");
      const b = either(!c, () => {
        read();
        if (!tok) fail("expression expected");
        return cond();
      });
      last = "?";
      return c ? a : b;
    }
    function or() {
      let v = and();
      while (tok === "||") {
        const r = either(!v, () => (read(), and()));
        v = v || r ? 1n : 0n;
        last = "||";
      }
      return v;
    }
    function and() {
      let v = level(0);
      while (tok === "&&") {
        const r = either(v, () => (read(), level(0)));
        v = v && r ? 1n : 0n;
        last = "&&";
      }
      return v;
    }
    function level(k) {
      if (k === LEVELS.length) return power();
      let v = level(k + 1);
      while (LEVELS[k].includes(tok)) {
        const o = tok;
        read();
        v = binary(o, v, level(k + 1));
        last = NUMBER;
      }
      return v;
    }
    function power() {
      const v = unary();
      if (tok !== "**") return v;
      read();
      const e = power();
      last = NUMBER;
      if (e < 0n) fail("exponent less than 0");
      let out = 1n;
      for (let k = e, b = v; k; k >>= 1n, b = wrap(b * b)) if (k & 1n) out = wrap(out * b);
      return out;
    }
    function unary() {
      if (!["!", "~", "-", "+"].includes(tok)) return operand();
      const o = tok;
      read();
      const v = unary();
      last = NUMBER;
      return o === "!" ? (v ? 0n : 1n) : o === "~" ? ~v : o === "-" ? wrap(-v) : v;
    }
    function operand() {
      if (tok === "++x" || tok === "--x") {
        const by = tok === "++x" ? 1n : -1n;
        read();
        const v = store(name, wrap(val + by));
        tok = NUMBER;
        read();
        return v;
      }
      if (tok === "(") {
        read();
        const v = comma();
        if (tok !== ")") fail("missing `)'");
        read();
        return v;
      }
      if (tok !== NAME && tok !== NUMBER) fail("syntax error: operand expected");
      const v = val;
      if (tok === NAME) {
        const one = name;
        const then = peeked();
        read();
        if (then === "++" || then === "--") {
          if (tok === "x++" || tok === "x--") {
            store(one, wrap(v + (tok === "x++" ? 1n : -1n)));
            tok = NUMBER;
            read();
          }
        } else name = tok === NAME ? name : one;
        return v;
      }
      read();
      return v;
    }
    read();
    const v = comma();
    if (tok) fail("syntax error in expression");
    return Number.isSafeInteger(Number(v)) ? Number(v) : v;
  }

  /* ================================================================ quoting */
  /** A value in the words that bash itself would write: 'a b', $'a\nb', or as it is. */
  const ansiQuoted = (s) =>
    "$'" +
    s.replace(/[\x00-\x1f\x7f'\\]/g, (c) => {
      const named = { "\x07": "\\a", "\b": "\\b", "\x1b": "\\E", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t" }[
        c
      ];
      return (
        named || (c === "\v" ? "\\v" : /['\\]/.test(c) ? "\\" + c : "\\" + c.charCodeAt(0).toString(8).padStart(3, "0"))
      );
    }) +
    "'";
  const isControl = (/** @type {string} */ s) => /[\x00-\x1f\x7f]/.test(s);
  const single = (s) => (s === "'" ? "\\'" : `'${s.replace(/'/g, "'\\''")}'`);
  const META = /[\s'"\\|&;()<>!{}*[\]?^$`]|^[~#]|[=:]~/;
  const shellWord = (s) => (isControl(s) ? ansiQuoted(s) : s === "" ? "''" : META.test(s) ? single(s) : s);
  /** A word as set -x shows it. */
  const traced = (s) => (s === "" ? "''" : /[ \t\n'"\\|&;()<>!{}*[\]?^$`]|^[~#]|[=:]~/.test(s) ? single(s) : isControl(s) ? ansiQuoted(s) : s); // prettier-ignore
  /** "…" as `declare -p` writes a value. */
  const inQuotes = (s) => `"${s.replace(/["\\$`]/g, "\\$&")}"`;
  const doubled = (s) => (isControl(s) ? ansiQuoted(s) : inQuotes(s));
  const keyWord = (k) => (isControl(k) ? ansiQuoted(k) : META.test(k) || k === "" || k === "@" ? doubled(k) : k);
  /** What bash hashes a key to: the order in which an associative array is listed. */
  const hashOf = (key) => {
    let h = 2166136261;
    for (const b of new TextEncoder().encode(key)) h = (Math.imul(h, 16777619) ^ b) >>> 0;
    return h & 1023;
  };
  /** The keys of an array, in the order of bash; its values belong to them. */
  function keysOf(arr) {
    if (!(arr instanceof Map)) return Object.keys(arr);
    const all = [...arr.keys()].reverse();
    return all.map((k) => ({ k, h: hashOf(k) })).sort((a, b) => a.h - b.h).map((x) => x.k); // prettier-ignore
  }
  const valuesOf = (arr) => keysOf(arr).map((k) => (arr instanceof Map ? arr.get(k) : arr[k]));
  /** ([0]="a" [1]="b") */
  const listed = (arr) =>
    `(${keysOf(arr)
      .map((k) => `[${arr instanceof Map ? keyWord(k) : k}]=${doubled(arr instanceof Map ? arr.get(k) : arr[k])}`)
      .join(" ")}${arr instanceof Map && arr.size ? " " : ""})`;
  const ANSI = /\\(?:([0-7]{1,3})|x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|c(.)|(.))/gs;
  /** The inside of $'…'. Bytes above 7f are read as UTF-8. */
  function ansi(s) {
    const bytes = [];
    const out = [];
    const flush = () => {
      if (bytes.length) out.push(new TextDecoder().decode(new Uint8Array(bytes.splice(0))));
    };
    let at = 0;
    const put = (text) => {
      if (!text) return;
      flush();
      out.push(text);
    };
    const NAMED = { a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };
    for (const m of s.matchAll(ANSI)) {
      put(s.slice(at, m.index));
      at = m.index + m[0].length;
      const [, oct, hex, u4, u8, ctl, c] = m;
      const code = oct ? parseInt(oct, 8) & 255 : hex ? parseInt(hex, 16) : -1;
      if (code >= 128) bytes.push(code);
      else if (code >= 0) put(String.fromCharCode(code));
      else if (u4 || u8) put(String.fromCodePoint(Math.min(parseInt(u4 || u8, 16), 0x10ffff)));
      else if (ctl) put(String.fromCharCode(ctl.charCodeAt(0) & 31));
      else put(NAMED[c] || (/['"\\?]/.test(c) ? c : "\\" + c));
    }
    put(s.slice(at));
    flush();
    return out.join("");
  }

  /* ================================================================ commands as text ($BASH_COMMAND, declare -f, type) */
  /** The text of a function; without a name, of any command. */
  function printed(node, name = "") {
    const pad = (n) => " ".repeat(n * 4);
    // the texts of here-documents come after the line that asks for them. They need no ; behind them.
    let docs = [];
    let wasDoc = false;
    const flush = (sign = "") => {
      if (!docs.length) return sign;
      const text = `${sign}\n${docs.map((r) => `${r.body}${r.target.replace(/['"\\]/g, "")}\n`).join("")}${sign ? " " : ""}`;
      docs = [];
      wasDoc = true;
      return text;
    };
    const redirs = (n) =>
      (n.redirs || [])
        .map((r) => {
          const own = r.op.startsWith("<") ? 0 : 1;
          const given = r.fd !== undefined && (r.fd !== own || r.op.endsWith("&"));
          const fd = r.into ? `{${r.into}}` : given ? r.fd : r.op.endsWith("&") ? own : "";
          if (!r.op.startsWith("<<") || r.op === "<<<")
            return ` ${fd}${r.op}${r.op.endsWith("&") ? "" : " "}${r.target}`;
          docs.push(r);
          return ` ${fd}${r.op}${r.quoted ? `'${r.target.replace(/['"\\]/g, "")}'` : r.target}`;
        })
        .join("");
    /** Commands one below the other. After a & the next one stands in the same line. */
    const list = (l, d) =>
      l.items
        .map((it, k) => {
          const text = (k && l.items[k - 1].op !== "&" ? pad(d) : "") + one(it.node, d);
          const last = k === l.items.length - 1;
          if (it.op === "&") return text + flush(" &") + (last ? "" : " ");
          if (last) return text;
          if (docs.length) return `${text}${flush()}\n`;
          const sign = wasDoc ? "" : ";";
          wasDoc = false;
          return `${text}${sign}\n`;
        })
        .join("");
    /** … as the body of a loop or an if, up to the line with done, else or fi */
    const closed = (l, d) => (pad(d) + list(l, d) + flush()).replace(/[^&\n]$/, "$&;") + "\n";
    const test = (l, d) => (list(l, d) + flush()).replace(/[^&\n]$/, "$&;");
    const ifs = (n, k, d) => {
      const { cond, body } = n.clauses[k];
      const more = k < n.clauses.length - 1;
      const other = more ? `${pad(d + 1)}${ifs(n, k + 1, d + 1)};\n` : n.els ? closed(n.els, d + 1) : "";
      const text = `if ${test(cond, d)} then\n${closed(body, d + 1)}`;
      return `${text}${other ? `${pad(d)}else\n${other}` : ""}${pad(d)}fi`;
    };
    /** $'a\nb' stands there as what it means. */
    const word = (w) => {
      let out = "";
      for (let i = 0; i < w.length;) {
        const e = w[i] === "\\" ? i + 2 : w[i] === "'" || w[i] === "`" ? quoteEnd(w, i) : w[i] === '"' ? dquote(w, i + 1) : w[i] === "$" && w[i + 1] === "(" ? balanced(w, i + 2, "(", ")") : 0; // prettier-ignore
        const special = !e && w[i] === "$" && w[i + 1] === "'" ? dollarQuote(w, i) : 0;
        out += special ? `'${ansi(w.slice(i + 2, special - 1)).replace(/'/g, "'\\''")}'` : w.slice(i, e || i + 1);
        i = special || e || i + 1;
      }
      return out;
    };
    const loop = (head, n, d) => `${head}\n${closed(n.body, d + 1)}${pad(d)}done${redirs(n)}`;
    function one(n, d) {
      switch (n.type) {
        case "list":
          return list(n, d);
        case "simple":
          return [...n.assigns.map((a) => a.raw), ...n.words].map(word).join(" ") + redirs(n);
        case "andor":
          return one(n.first, d) + n.rest.map((r) => `${flush(` ${r.op} `)}${one(r.node, d)}`).join("");
        case "pipe": {
          const signs = n.cmds.map((c, k) => (n.errPipe[k] ? " 2>&1 |" : " |"));
          const stages = n.cmds.map((c, k) => one(c, d) + (k < n.cmds.length - 1 ? `${flush(signs[k])} ` : ""));
          return (n.bang ? "! " : "") + stages.join("");
        }
        case "time":
          return `time ${n.posix ? "-p " : ""}${one(n.node, d)}`;
        case "func":
          return `function ${n.name} () \n${pad(d)}${one(n.body, d)}`;
        case "coproc":
          return `coproc ${n.name} ${one(n.body, d)}`;
        case "group":
          return `{ \n${pad(d + 1)}${list(n.body, d + 1)}${flush()}\n${pad(d)}}` + redirs(n);
        case "subshell":
          return `( ${list(n.body, d)}${flush()} )` + redirs(n);
        case "if":
          return ifs(n, 0, d) + redirs(n);
        case "while":
          return loop(`${n.until ? "until" : "while"} ${test(n.cond, d)} do`, n, d);
        case "for":
        case "select":
          return loop(`${n.type} ${n.name} in ${n.words ? n.words.join(" ") : '"$@"'};\n${pad(d)}do`, n, d);
        case "cfor":
          return loop(`for ((${n.expr.map((e) => e.trim() || "1").join("; ")}))\n${pad(d)}do`, n, d);
        case "case": {
          const items = n.items.map((it) => {
            const body = it.body.items.length ? pad(d + 2) + list(it.body, d + 2) + flush() : "";
            return `${pad(d + 1)}${it.pats.join(" | ")})\n${body}\n${pad(d + 1)}${it.end}\n`;
          });
          return `case ${n.word} in \n${items.join("")}${pad(d)}esac${redirs(n)}`;
        }
        case "cond":
          return `[[ ${n.words.map((w) => (typeof w === "string" ? w : w.op)).join(" ")} ]]` + redirs(n);
        case "arith":
          return `((${n.expr}))` + redirs(n);
      }
      return "";
    }
    if (!name) return one(node, 0);
    const body = node.type === "group" ? one(node, 0) : `{ \n${pad(1)}${one(node, 1)}${flush()}\n}`;
    return `${name} () \n${body}${flush()}\n`;
  }

  /* ================================================================ interpreter */
  // `tail -f log | grep x` goes on, `ping host | head -3` ends: these commands read only so much
  const readsSome = (node) => {
    if (node.type !== "simple") return false;
    const [name, ...rest] = node.words;
    if (name === "grep") return rest.some((w) => /^-\w*[qm]/.test(w));
    if (name === "sed") return rest.some((w) => /^['"]?[\d$/].*q['"]?$/.test(w));
    return name === "head";
  };
  // `while true` with nothing in it that leaves the loop
  const isForever = (node) => {
    const cond = node.type === "while" && node.cond.items.length === 1 ? node.cond.items[0].node : null;
    const said =
      cond && (cond.type === "simple" ? cond.words.join(" ") : cond.type === "arith" ? cond.expr.trim() : "");
    const always = node.type === "cfor" ? !node.cond.trim() : node.until ? said === "false" : /^(true|:|1)$/.test(said);
    return always && !/"(break|exit|return|exec|read)"/.test(JSON.stringify(node.body));
  };
  const ROUNDS = 10; // so often such a loop runs
  // how ps shows a job: the words of its last command (nohup becomes the command), "-bash" for a loop or ( )
  const procOf = (node) => {
    if (node.type === "andor") return procOf(node.rest[node.rest.length - 1].node);
    if (node.type === "pipe") return procOf(node.cmds[node.cmds.length - 1]);
    if (node.type !== "simple" || !node.words.length) return "-bash";
    const words = node.words.map((w) => w.replace(/['"]/g, ""));
    return (words[0] === "nohup" ? words.slice(1) : words).join(" ") || "-bash";
  };

  /** The command that a list ends with, when it is a simple one. */
  const lastOf = (ast) => {
    const end = ast.type === "list" ? ast.items[ast.items.length - 1] : { node: ast, op: "" };
    if (!end || end.op === "&") return null;
    if (end.node.type === "andor") return lastOf(end.node.rest[end.node.rest.length - 1].node);
    return end.node.type === "simple" ? end.node : null;
  };

  class Interp {
    constructor(shell) {
      this.sh = shell;
      this.steps = 0;
      this.loops = 0; // how many loops are around the command that runs now
      this.read = null; // {lines, shown}: the text of the script, for set -v
      this.line = 1; // where the command that runs now stands in its script
      this.subs = 0; // how many $( ) have run: the last one gives the code of x=$( )
      this.reading = []; // the aliases whose text runs now: ls='ls -F' does not go on for ever
      this.fds = []; // the files that stand for <( ) and >( ) in the command that runs now
      this.tail = null; // of bash -c: the last command, which takes the place of the shell
    }

    /** The line of the command that runs. In a trap it is the line of what set the trap off. */
    now() {
      return this.pinned || this.line;
    }
    /** $BASH_COMMAND */
    shownCommand() {
      return this.current ? printed(this.current) : "";
    }

    // ---------------- expansion
    brace(word) {
      // find first unquoted {..} with comma or range
      let depth = 0,
        q = null,
        start = -1;
      for (let i = 0; i < word.length; i++) {
        const c = word[i];
        if (q) {
          if (c === q && word[i - 1] !== "\\") q = null;
          continue;
        }
        if (c === "\\") {
          i++;
          continue;
        }
        if (c === "'" || c === '"') {
          q = c;
          continue;
        }
        if ((c === "$" && word[i + 1] === "(") || isProcSub(word, i)) {
          i = balanced(word, i + 2, "(", ")") - 1;
          continue;
        }
        if (c === "$" && word[i + 1] === "{") {
          let d = 1;
          i += 2;
          while (i < word.length && d) {
            if (word[i] === "{") d++;
            if (word[i] === "}") d--;
            i++;
          }
          i--;
          continue;
        }
        if (c === "{") {
          if (depth === 0) start = i;
          depth++;
        } else if (c === "}" && depth) {
          depth--;
          if (depth === 0 && start >= 0) {
            const inner = word.slice(start + 1, i);
            const pre = word.slice(0, start),
              post = word.slice(i + 1);
            const range = inner.match(/^(-?\d+|[a-zA-Z])\.\.(-?\d+|[a-zA-Z])(?:\.\.(-?\d+))?$/);
            let parts = null;
            if (range) {
              const num = /\d/.test(range[1]);
              const a = num ? Number(range[1]) : range[1].charCodeAt(0),
                b = num ? Number(range[2]) : range[2].charCodeAt(0);
              const step = Math.abs(Number(range[3] || 1)) || 1;
              parts = [];
              const width = num && /^-?0\d/.test(range[1]) ? range[1].length : 0;
              for (let v = a; a <= b ? v <= b : v >= b; v += a <= b ? step : -step) {
                parts.push(num ? String(v).padStart(width, "0") : String.fromCharCode(v));
                if (parts.length > 10000) break;
              }
            } else {
              const items = [];
              let d = 0,
                s = 0,
                qq = null;
              for (let j = 0; j < inner.length; j++) {
                const ch = inner[j];
                if (qq) {
                  if (ch === qq) qq = null;
                  continue;
                }
                if (ch === "'" || ch === '"') {
                  qq = ch;
                  continue;
                }
                if (ch === "{") d++;
                else if (ch === "}") d--;
                else if (ch === "," && !d) {
                  items.push(inner.slice(s, j));
                  s = j + 1;
                }
              }
              items.push(inner.slice(s));
              if (items.length > 1) parts = items;
            }
            if (parts) return parts.flatMap((x) => this.brace(pre + x + post));
            start = -1;
          }
        }
      }
      return [word];
    }
    /** Expand one raw word into fields. opt.split, opt.glob: false = not done; assign: ~ also after a : */
    expand(raw, opt = {}) {
      const words = opt.noBrace ? [raw] : this.brace(raw);
      const out = [];
      for (const w of words) out.push(...this.expandOne(w, opt));
      return out;
    }
    /** The word as one text, as after = or in [[ ]] and case. */
    text(raw, opt = {}) {
      return this.expandOne(raw, { split: false, glob: false, ...opt }).join(" ");
    }
    /** A pattern, where a \ stands before every sign that was quoted. regex: for =~ */
    pattern(raw, regex = false) {
      return this.expandOne(raw, { split: false, glob: false, pattern: true, regex }).join(" ");
    }
    /** $x, $( ) and $(( )) in a here-document or an expression; quotes are nothing special there. */
    expandText(t, math = false) {
      const s = math ? t.replace(/"/g, "") : t;
      return /[$`\\]/.test(s) ? this.expandOne(s, { split: false, glob: false, here: true }).join(" ") : s;
    }
    expandOne(raw, opt) {
      const sh = this.sh;
      const special = opt.regex ? /[.*+?^${}()|[\]\\/]/g : /[*?[\]\\()|+@!]/g;
      const fields = [];
      let cur = null; // the field in progress: s its text, g the same as a pattern, quoted: it stays also when empty
      const ensure = () => cur || (cur = { s: "", g: "", quoted: false, none: false });
      const cut = () => {
        if (cur) fields.push(cur);
        cur = null;
      };
      const lit = (text, quoted) => {
        const c = ensure();
        c.s += text;
        c.g += quoted ? text.replace(special, "\\$&") : text;
        if (quoted) c.quoted = true;
      };
      /** What an unquoted $x gives: blanks and the signs of IFS cut it into fields. */
      const loose = (text) => {
        if (!text) return;
        const ifs = opt.split === false ? "" : (sh.getVar("IFS") ?? " \t\n");
        if (!ifs) return lit(text, false);
        const soft = (c) => c !== undefined && " \t\n".includes(c) && ifs.includes(c);
        const hard = (c) => c !== undefined && !" \t\n".includes(c) && ifs.includes(c);
        let i = 0;
        while (i < text.length) {
          const from = i;
          while (soft(text[i])) i++;
          if (hard(text[i])) {
            i++;
            while (soft(text[i])) i++;
            ensure().quoted = true; // a:: has an empty field
            cut();
          } else if (i > from) cut();
          else {
            while (i < text.length && !ifs.includes(text[i])) i++;
            lit(text.slice(from, i), false);
          }
        }
      };
      const many = (list, quoted) =>
        list.forEach((f, k) => {
          if (k && opt.split === false) lit(" ", quoted);
          else if (k) {
            if (quoted) ensure().quoted = true;
            cut();
          }
          if (quoted) {
            lit(f, true);
          } else loose(f);
        });
      const put = (r, quoted) => {
        if (r.word !== undefined) {
          if (quoted) double(r.word, 0, false, true);
          else plain(r.word, true);
        } else if (r.list) {
          if (quoted && !r.list.length) ensure().none = ensure().s === "";
          else many(r.list, quoted);
        } else if (quoted || r.literal) lit(r.value, quoted);
        else loose(r.value);
        return r.end;
      };
      /** The inside of double quotes from s[i] on, up to the closing one (closed) or the end of the text. */
      const double = (s, i, closed, word = false) => {
        while (i < s.length) {
          const d = s[i];
          if (d === '"' && closed) return i + 1;
          if (d === '"' && word) {
            i++; // the quotes in "${x:-"a b"}"
            continue;
          }
          if (
            d === "\\" &&
            (`$\`\\\n${opt.here && !word ? "" : '"'}${word ? "}" : ""}`.includes(s[i + 1]) || i + 1 >= s.length)
          ) {
            if (s[i + 1] !== "\n") lit(s[i + 1] ?? "\\", true);
            i += 2;
            continue;
          }
          if (d === "$" || d === "`") {
            i = put(this.dollar(s, i, true), true);
            continue;
          }
          let k = i + 1;
          while (k < s.length && !'\\$`"'.includes(s[k])) k++;
          lit(s.slice(i, k), true);
          i = k;
        }
        return i;
      };
      const plain = (s, word) => {
        const named = !word && /^[A-Za-z_]\w*=/.test(s); // foo=~/bar
        let i = 0;
        while (i < s.length) {
          const c = s[i];
          if (c === "'") {
            const j = s.indexOf("'", i + 1);
            const end = j < 0 ? s.length : j;
            lit(s.slice(i + 1, end), true);
            i = end + 1;
            continue;
          }
          if (c === "\\") {
            if (opt.regex && /[wWsSbB<>'`]/.test(s[i + 1] || "")) {
              ensure().g += "\\" + s[i + 1];
              cur.s += s[i + 1];
            } else if (s[i + 1] !== "\n") lit(s[i + 1] ?? "\\", true);
            i += 2;
            continue;
          }
          if (c === "$" && s[i + 1] === "'") {
            const j = dollarQuote(s, i);
            lit(ansi(s.slice(i + 2, j - 1)), true);
            i = j;
            continue;
          }
          if (c === '"' || (c === "$" && s[i + 1] === '"')) {
            ensure().quoted = true;
            i = double(s, i + (c === "$" ? 2 : 1), true);
            continue;
          }
          if (isProcSub(s, i) && !opt.regex) {
            const end = balanced(s, i + 2, "(", ")");
            lit(this.procSub(c, s.slice(i + 2, end - 1)), true);
            i = end;
            continue;
          }
          if (c === "$" || c === "`") {
            i = put(this.dollar(s, i, false), false);
            continue;
          }
          if (c === "~" && (i ? (named || opt.assign) && /[:=]/.test(s[i - 1]) : !cur) && !opt.regex) {
            const m = /^~([A-Za-z_][\w-]*|[+-]?\d+|[+-])?(?=\/|$|:)/.exec(s.slice(i));
            const user = m && m[1];
            const u = user && sh.host.users[user];
            const home = !m
              ? null
              : user && /\d$/.test(user) && /^[-+\d]/.test(user)
                ? sh.stackAt(user)
                : user === "+"
                  ? sh.cwd
                  : user === "-"
                    ? sh.special("OLDPWD")
                    : user
                      ? u && u.home
                      : sh.getVar("HOME");
            if (home !== null && home !== undefined) {
              lit(home, true);
              i += m[0].length;
              continue;
            }
          }
          let k = i + 1;
          while (k < s.length && !/['"\\$`<>~]/.test(s[k])) k++;
          if (word) loose(s.slice(i, k));
          else lit(s.slice(i, k), false);
          i = k;
        }
      };
      if (opt.here) double(raw, 0, false);
      else plain(raw, false);
      cut();
      const result = [];
      for (const f of fields) {
        if (f.none && f.s === "") continue;
        if (opt.pattern) {
          result.push(f.g);
          continue;
        }
        if (opt.glob !== false && !sh.opts.noglob && isPattern(f.g)) {
          const hits = this.glob(f.g);
          if (hits.length || sh.opts.nullglob) {
            result.push(...hits);
            continue;
          }
          if (sh.opts.failglob) throw new Fault(`no match: ${f.s}`);
        }
        if (f.s === "" && !f.quoted) continue;
        result.push(f.s);
      }
      return result;
    }
    /** The files that a pattern names, sorted; [] when there are none. */
    glob(pattern) {
      const sh = this.sh;
      const fs = sh.vfs();
      const { dotglob, globstar, nocaseglob } = sh.opts;
      const abs = pattern.startsWith("/");
      const parts = pattern.split(/\/(?![^(]*\))/).filter((x, k, all) => x !== "" || k === 0 || k === all.length - 1);
      let bases = [abs ? "/" : ""];
      for (let k = abs ? 1 : 0; k < parts.length; k++) {
        const part = parts[k];
        const next = [];
        const last = k === parts.length - 1;
        for (const b of bases) {
          const dir = b === "" ? sh.cwd : IG.VFS.norm(b, sh.cwd);
          const join = (name) => (b === "" || b === "/" ? b : b + "/") + name;
          if (part === "") {
            if (fs.isDir(dir)) next.push(b + "/"); // d*/
            continue;
          }
          if (part === "**" && globstar) {
            const walk = (d, shown) => {
              if (!last || shown) next.push(shown || b);
              for (const c of fs.children(d)) {
                if (c.name.startsWith(".") && !dotglob) continue;
                const to =
                  (shown || b) === "" || (shown || b) === "/" ? (shown || b) + c.name : `${shown || b}/${c.name}`;
                if (c.dir) walk(c.path, to);
                else if (last) next.push(to);
              }
            };
            if (fs.isDir(dir)) walk(dir, "");
            continue;
          }
          if (!isPattern(part)) {
            const cand = join(part.replace(/\\(.)/g, "$1"));
            if (fs.exists(IG.VFS.norm(cand, sh.cwd)) || fs.lexists(IG.VFS.norm(cand, sh.cwd))) next.push(cand);
            continue;
          }
          if (!fs.isDir(dir)) continue;
          const re = globRe(part, true, nocaseglob ? "i" : "");
          const names = fs.children(dir);
          const dots = part.startsWith(".")
            ? [
                { name: ".", dir: true },
                { name: "..", dir: true },
              ]
            : [];
          for (const c of [...dots, ...names]) {
            if (c.name.startsWith(".") && !/^\\?\./.test(part) && !dotglob) continue;
            if (!re.test(c.name)) continue;
            if (!last && !c.dir && !(c.link && fs.isDir(c.path))) continue;
            next.push(join(c.name));
          }
        }
        bases = next;
        if (!bases.length) break;
      }
      return [...new Set(bases)].sort();
    }
    /** "$*" */
    joined(list) {
      const ifs = this.sh.special("IFS");
      return list.join(ifs === undefined ? " " : ifs[0] || "");
    }
    /* Parse a $-expression or backquote at s[i]. Returns {end} and value, or list (the fields of "$@"), or word (the
     * text after :- in ${ }, still to be expanded). */
    dollar(s, i, inQuotes) {
      const sh = this.sh;
      if (s[i] === "`") {
        const j = quoteEnd(s, i);
        const inner = s.slice(i + 1, j - 1).replace(inQuotes ? /\\([$`\\"])/g : /\\([$`\\])/g, "$1");
        return { value: this.capture(inner), end: j };
      }
      const c = s[i + 1];
      if (c === "(" && s[i + 2] === "(") {
        const end = balanced(s, i + 3, "(", ")");
        if (s[end] === ")")
          return { value: String(this.arith(this.expandText(s.slice(i + 3, end - 1), true))), end: end + 1 };
      }
      if (c === "(") {
        const end = balanced(s, i + 2, "(", ")");
        return { value: this.capture(s.slice(i + 2, end - 1)), end };
      }
      if (c === "[") {
        // the old way to write $(( ))
        const end = balanced(s, i + 2, "[", "]");
        return { value: String(this.arith(this.expandText(s.slice(i + 2, end - 1), true))), end };
      }
      if (c === "{") {
        const end = balanced(s, i + 2, "{", "}");
        const r = this.param(s.slice(i + 2, end - 1), inQuotes);
        return typeof r === "string" ? { value: r, end } : { ...r, end };
      }
      const m = /^([A-Za-z_]\w*|[0-9]|[?#$!@*-])/.exec(s.slice(i + 1, i + 200));
      if (!m) return { value: "$", end: i + 1, literal: true };
      const name = m[1];
      const end = i + 1 + name.length;
      if (name === "@" || (name === "*" && !inQuotes)) return { list: sh.positional(), end };
      if (name === "*") return { value: this.joined(sh.positional()), end };
      const v = sh.special(name);
      if (v === undefined && sh.opts.nounset) throw new Fault(`${name}: unbound variable`, true);
      return { value: v ?? "", end };
    }
    /** An element of an array: name[sub]. */
    element(name, sub) {
      const { sh } = this;
      const arr = sh.arrayGet(name);
      if (arr instanceof Map) return arr.get(this.key(sub));
      return arr[this.index(name, sub, arr)];
    }
    /** The key of an associative array as it is written between the brackets. */
    key(sub) {
      return this.text(sub, { tilde: false });
    }
    index(name, sub, arr) {
      let k = Number(this.arith(this.expandText(sub, true)));
      if (k < 0) k += arr.length;
      if (k < 0) throw new Fault(`${name}[${sub}]: bad array subscript`);
      return k;
    }
    // the inside of ${ }
    param(inner, quoted) {
      const sh = this.sh;
      const bad = () => new Fault(`\${${inner}}: bad substitution`);
      const unbound = (name) => new Fault(`${name}: unbound variable`, true);
      const size = (v) => String([...v].length);
      let m;
      if (inner === "") throw bad();
      // ${#x}: how long; ${#a[@]}: how many
      if (inner[0] === "#" && inner.length > 1 && !/^#[-=+?:#%/]./.test(inner)) {
        if ((m = /^#(@|\*)$/.exec(inner))) return String(sh.positional().length);
        m = /^#([A-Za-z_]\w*|\d+|[?$!#-])(\[(.*)\])?$/s.exec(inner);
        if (!m) throw bad();
        if (m[3] === "@" || m[3] === "*") return String(valuesOf(sh.arrayGet(m[1])).length);
        const v = m[2] ? this.element(m[1], m[3]) : sh.special(m[1]);
        if (v === undefined && sh.opts.nounset) throw unbound(m[1]);
        return size(v ?? "");
      }
      if (inner[0] === "!" && inner.length > 1) {
        // ${!a[@]}: the keys; ${!pre*}: the names; ${!x}: the variable that x names
        if ((m = /^!([A-Za-z_]\w*)\[([@*])\]$/.exec(inner))) {
          const keys = keysOf(sh.arrayGet(m[1]));
          return m[2] === "*" && quoted ? this.joined(keys) : { list: keys };
        }
        if ((m = /^!([A-Za-z_]\w*)([@*])$/.exec(inner))) {
          const names = [...new Set([...Object.keys(sh.vars), ...Object.keys(sh.arrays)])]
            .filter((n) => n.startsWith(m[1]))
            .sort();
          return m[2] === "*" && quoted ? this.joined(names) : { list: names };
        }
        m = /^!([A-Za-z_]\w*|\d+|[#@*?])/.exec(inner);
        if (m) {
          const attrs = sh.attrs[m[1]] || "";
          if (attrs.includes("n") && inner.length === m[0].length) return sh.vars[m[1]] || "";
          const to = m[1] === "@" || m[1] === "*" ? sh.positional().join(" ") : sh.special(m[1]);
          if (to === undefined) {
            if (inner.length > m[0].length) return this.param(m[1] + inner.slice(m[0].length), quoted);
            throw new Fault(`${m[1]}: invalid indirect expansion`);
          }
          if (!/^([A-Za-z_]\w*(\[.*\])?|\d+|[@*#?$!-])$/s.test(to)) throw new Fault(`${to}: invalid variable name`);
          return this.param(to + inner.slice(m[0].length), quoted);
        }
      }
      m = /^([A-Za-z_]\w*|\d+|[?#$!@*-])/.exec(inner);
      if (!m) throw bad();
      const name = m[1];
      let at = name.length;
      let sub;
      if (inner[at] === "[" && /^[A-Za-z_]/.test(name)) {
        const e = subscript(inner, at);
        if (!e) throw bad();
        sub = inner.slice(at + 1, e - 1);
        if (!sub) throw new Fault(`${inner}: bad array subscript`);
        at = e;
      }
      const rest = inner.slice(at);
      const all = sub === undefined ? /^[@*]$/.exec(name) : /^[@*]$/.exec(sub);
      const list = !all ? null : sub === undefined ? sh.positional() : valuesOf(sh.arrayGet(name));
      const val = all ? undefined : sub === undefined ? sh.special(name) : this.element(name, sub);
      const unset = all ? !list.length : val === undefined;
      const shown = sub === undefined ? name : `${name}[${sub}]`;
      /** A list, as "$@" or as "$*". */
      const give = (values) => (all[0] === "*" && quoted ? this.joined(values) : { list: values });
      const each = (fn) => (all ? give(list.map(fn)) : fn(val ?? ""));
      if (rest === "") {
        if (unset && !all && sh.opts.nounset) throw unbound(shown);
        return all ? give(list) : (val ?? "");
      }
      if ((m = /^(:?)([-=+?])(.*)$/s.exec(rest))) {
        const [, colon, op, word] = m;
        const missing = unset || (!!colon && (all ? list.join("") === "" && list.length < 2 : val === ""));
        if (op === "+") return missing ? "" : { word };
        if (!missing) return all ? give(list) : val;
        if (op === "-") return { word };
        if (op === "=") {
          if (!/^[A-Za-z_]/.test(name)) throw new Fault(`$${name}: cannot assign in this way`);
          const v = this.text(word);
          this.assign({ name, sub, value: v });
          return v;
        }
        const why = word ? this.text(word) : colon ? "parameter null or not set" : "parameter not set";
        throw new Fault(`${shown}: ${why}`, true);
      }
      if (unset && !all && sh.opts.nounset && !/^@/.test(rest)) throw unbound(shown);
      if ((m = /^(##?|%%?)(.*)$/s.exec(rest))) {
        const pat = this.pattern(m[2]);
        return each((v) => (pat === "" ? v : trimmed(v, m[1], pat)));
      }
      if (rest[0] === "/") {
        const how = /^\/([/#%]?)/.exec(rest)[1];
        const body = rest.slice(1 + how.length);
        const cut = topLevel(body, "/");
        const pat = this.pattern(cut < 0 ? body : body.slice(0, cut));
        const rep = cut < 0 ? "" : this.text(body.slice(cut + 1));
        if (!pat && !/[#%]/.test(how)) return each((v) => v);
        const src = globSource(pat);
        const re = new RegExp(how === "#" ? `^(?:${src})` : how === "%" ? `(?:${src})$` : src, how === "/" ? "g" : "");
        return each((v) => (how === "/" ? v.replace(re, (x) => (x ? rep : "")) : v.replace(re, () => rep)));
      }
      if (rest[0] === ":") {
        // ${v:offset:length}, both of them expressions
        const cut = topLevel(rest.slice(1), ":");
        const number = (t) => Number(this.arith(this.expandText(t, true)));
        const from = cut < 0 ? rest.slice(1) : rest.slice(1, cut + 1);
        if (!from.trim() && cut < 0) throw bad();
        const off = number(from);
        const len = cut < 0 ? undefined : number(rest.slice(cut + 2));
        if (!all) {
          const chars = [...(val ?? "")];
          const start = off < 0 ? chars.length + off : off;
          if (start < 0 || start > chars.length) return "";
          if (len === undefined) return chars.slice(start).join("");
          const end = len < 0 ? chars.length + len : start + len;
          if (end < start) throw new Fault(`${rest.slice(cut + 2).trim()}: substring expression < 0`);
          return chars.slice(start, end).join("");
        }
        if (len !== undefined && len < 0) throw new Fault(`${rest.slice(cut + 2).trim()}: substring expression < 0`);
        if (sub === undefined) {
          // "${@:1:2}": number 0 is the name of the script
          const words = [sh.special("0"), ...list];
          const start = off < 0 ? words.length + off : off;
          if (start < 0) return give([]);
          return give(
            off === 0 || start > 0 || len !== undefined
              ? words.slice(start, len === undefined ? undefined : start + len)
              : list,
          );
        }
        const arr = sh.arrayGet(name);
        const keys = keysOf(arr);
        const start = off < 0 && !(arr instanceof Map) ? arr.length + off : off;
        const picked = arr instanceof Map ? keys.slice(Math.max(0, start - 1)) : keys.filter((k) => Number(k) >= start);
        const taken = start < 0 ? [] : picked.slice(0, len);
        return give(taken.map((k) => (arr instanceof Map ? arr.get(k) : arr[k])));
      }
      if ((m = /^(\^\^?|,,?)(.*)$/s.exec(rest))) {
        const pat = m[2] ? globRe(this.pattern(m[2])) : null;
        const up = m[1][0] === "^";
        const turn = (c) => (pat && !pat.test(c) ? c : up ? c.toUpperCase() : c.toLowerCase());
        return each((v) =>
          m[1].length === 2 ? [...v].map(turn).join("") : [...v].map((c, k) => (k ? c : turn(c))).join(""),
        );
      }
      if ((m = /^@([UuLQEPAaKk])$/.exec(rest))) {
        const how = m[1];
        const attrs = sh.attrsOf(name);
        if (how === "a") return all ? give(list.map(() => attrs)) : unset && !attrs ? "" : attrs;
        if (how === "A") return !all && unset ? "" : sh.declared(name, true).replace(/^declare -- /, "").replace(/^(\w+)="(.*)"$/s, (x, n) => `${n}=${quotedWord(val)}`); // prettier-ignore
        if (how === "K" && all) return keysOf(sh.arrayGet(name)).map((k) => `${keyWord(k)} ${doubled(String(this.element(name, k)))}`).join(" "); // prettier-ignore
        if (unset && !all) return "";
        return each(
          {
            U: (v) => v.toUpperCase(),
            u: (v) => v.charAt(0).toUpperCase() + v.slice(1),
            L: (v) => v.toLowerCase(),
            E: ansi,
            P: (v) => sh.promptText(v),
            K: quotedWord,
            k: quotedWord,
            Q: quotedWord,
          }[how],
        );
      }
      throw bad();
    }
    /** name=value, name[sub]+=value, name=(words). a.array: the raw words */
    assign(a) {
      const { sh } = this;
      if (a.array) {
        const old = sh.arrayGet(a.name);
        const keyed = old instanceof Map || (sh.attrs[a.name] || "").includes("A");
        const value = this.compound(a.array, keyed, a.add ? old : null, sh.attrs[a.name] || "");
        sh.arraySet(a.name, value);
        return;
      }
      if (a.sub === undefined) {
        const before = a.add ? (sh.special(a.name) ?? "") : "";
        sh.setVar(a.name, this.fits(this.changed(a.name, before, a.value, a.add)));
        return;
      }
      if (a.sub === "") throw new Fault(`${a.name}[]: bad array subscript`);
      const arr = sh.arrayGet(a.name);
      const map = arr instanceof Map;
      const k = map ? this.key(a.sub) : this.index(a.name, a.sub, arr);
      const before = a.add ? ((map ? arr.get(k) : arr[k]) ?? "") : "";
      const v = this.fits(this.changed(a.name, before, a.value, a.add));
      const next = map ? new Map(arr) : arr.slice();
      if (map) next.set(k, v);
      else next[k] = v;
      sh.arraySet(a.name, next);
    }
    /** The value as the attributes of the variable make it (declare -i, -l, -u). */
    changed(name, before, value, add) {
      const attrs = this.sh.attrs[name];
      if (!attrs) return add ? before + value : value;
      if (attrs.includes("i")) return String(this.arith(add ? `${before || 0}+(${value || 0})` : value || "0"));
      const v = add ? before + value : value;
      return attrs.includes("l") ? v.toLowerCase() : attrs.includes("u") ? v.toUpperCase() : v;
    }
    /** (a b [5]=c): an array, or a map when it is an associative one. */
    compound(items, keyed, old, attrs = "") {
      const next = keyed ? new Map(old instanceof Map ? old : []) : old && !(old instanceof Map) ? old.slice() : [];
      const turn = (v) =>
        attrs.includes("i")
          ? String(this.arith(v || "0"))
          : attrs.includes("l")
            ? v.toLowerCase()
            : attrs.includes("u")
              ? v.toUpperCase()
              : v;
      const bare = [];
      let at = next instanceof Map ? 0 : next.length;
      for (const raw of items) {
        const e = raw[0] === "[" ? subscript(raw, 0) : 0;
        const m = e ? /^\+?=/.exec(raw.slice(e)) : null;
        if (!m) {
          if (next instanceof Map) bare.push(...this.expand(raw));
          else for (const v of this.expand(raw)) next[at++] = turn(v);
          continue;
        }
        const v = this.text(raw.slice(e + m[0].length), { assign: true });
        const sub = raw.slice(1, e - 1);
        const k = /** @type {any} */ (next instanceof Map ? this.key(sub) : Number(this.arith(this.expandText(sub, true)))); // prettier-ignore
        const was = m[0] === "+=" ? ((next instanceof Map ? next.get(k) : next[k]) ?? "") : "";
        if (next instanceof Map) next.set(k, turn(was + v));
        else {
          next[k] = turn(was + v);
          at = k + 1;
        }
      }
      // m=(k1 v1 k2 v2), since bash 5.1
      for (let k = 0; k < bare.length; k += 2) next.set(bare[k], turn(bare[k + 1] ?? ""));
      return next;
    }
    /** name: the command that the expression belongs to (let, "((", "[["); the messages begin with it. */
    arith(expr, name = "") {
      const { sh } = this;
      const get = (n, sub) => {
        const v = sub === undefined ? sh.special(n) : this.element(n, sub);
        if (v === undefined && sh.opts.nounset)
          throw new Fault(`${sub === undefined ? n : `${n}[${sub}]`}: unbound variable`, true);
        return v;
      };
      try {
        return arith(expr, get, (n, sub, v) => this.assign({ name: n, sub, value: v }));
      } catch (e) {
        if (e instanceof Fault && name && !e.fatal) e.message = `${name}: ${e.message}`;
        throw e;
      }
    }
    // $( ): what the commands print, without the line ends at its end
    capture(src) {
      this.subs++;
      const only = /^\s*<\s*([^\s<>&|;]+)\s*$/.exec(src); // $(<file)
      const buf = { text: "" };
      this.inSubshell(
        only ? `cat ${src}` : src,
        { stdin: this.io ? this.io.stdin : mkIn(""), fd: { ...(this.io ? this.io.fd : {}), 1: { buf } } },
        true,
      );
      return buf.text.replace(/\n+$/, "").replace(/\0/g, "");
    }
    inSubshell(src, io, captures = false) {
      const { sh } = this;
      const sub = sh.subshell();
      const it = sub.interp;
      if (captures) {
        sub.opts.errexit = false; // $( ) goes on after a mistake, whatever set -e says
        sub.traced = (sh.traced || 1) + 1;
      }
      sub.jobs = sh.jobs.slice(); // kill $(jobs -p)
      sub.lastCode = 0;
      it.line = this.line;
      it.base = this.line - 1;
      sub.lastCode = sh.lastCode;
      let code;
      try {
        code = through(it.whole(sh.parse(src), io));
      } catch (e) {
        if (e instanceof Flow && STOPS.has(e.kind)) throw e;
        if (e instanceof Flow && e.kind === "exit") code = e.code;
        else if (e instanceof Flow) code = e.kind === "discard" ? 1 : sub.lastCode;
        else {
          this.complain(
            io,
            `${captures ? "command substitution: " : ""}${captures ? `line ${this.line + 1}: ` : ""}${e.message}`,
          );
          code = e instanceof BashSyntax || e instanceof Incomplete ? 2 : 1;
        }
      }
      sh.lastCode = code;
      this.steps = Math.max(this.steps, it.steps);
      return code;
    }
    /** A message of the shell itself. */
    complain(io, text) {
      this.sh.writeTo(io, 2, this.sh.inWords(`bash: ${text}\n`));
    }
    /* <(cmd) is a file with what cmd prints, >(cmd) one whose content cmd reads: the name of the file. It lives
     * as long as the command that uses it. */
    procSub(sign, src) {
      const sh = this.sh;
      const fs = sh.vfs();
      let n = 63;
      while (fs.exists(`/dev/fd/${n}`)) n--;
      const path = `/dev/fd/${n}`;
      const own = { mkdirs: true, owner: sh.user, mode: 0o600 };
      fs.write(path, "", own);
      this.fds.push({ fs, path, src: sign === ">" ? src : null });
      if (sign === "<") {
        const buf = { text: "" };
        const code = sh.lastCode;
        this.inSubshell(src, { stdin: mkIn(""), fd: { 1: { buf }, 2: this.io ? this.io.fd[2] : { term: "err" } } });
        sh.lastCode = code;
        fs.write(path, buf.text, own);
      }
      return path;
    }
    // runs `fn`; the files of its <( ) and >( ) go afterwards, and the commands in >( ) read what they got
    *withProcSubs(io, fn) {
      const from = this.fds.length;
      try {
        return yield* fn();
      } finally {
        for (const f of this.fds.splice(from)) {
          const text = f.fs.read(f.path) || "";
          f.fs.remove(f.path);
          if (f.src !== null) {
            const code = this.sh.lastCode;
            this.inSubshell(f.src, { stdin: mkIn(text), fd: io.fd });
            this.sh.lastCode = code;
          }
        }
      }
    }

    // ---------------- execution
    *run(node, io) {
      const prev = this.io;
      this.io = io;
      try {
        return yield* this.exec(node, io);
      } finally {
        this.io = prev;
      }
    }
    /** A script, a line, or the commands of a subshell: its EXIT trap runs at the end, whatever ended it. */
    *whole(ast, io, last = () => null) {
      const own = { ...io, fd: { ...io.fd } }; // exec 9> file is for this shell alone
      return yield* this.closing(own, io, this.all(ast, own, last));
    }
    *all(ast, io, last) {
      let end = null;
      let code;
      const only = ast.type === "list" && ast.items.length === 1 && ast.items[0].op !== "&" ? ast.items[0].node : ast;
      this.sh.direct = only.type === "simple" && !!this.sh.parentShell && !this.sh.frame.one;
      try {
        code = yield* this.lines(ast, io);
        code = last() ?? code;
      } catch (e) {
        if (e instanceof Flow && e.kind === "abort" && e.code === 130) this.interrupted(e, io);
        // killed by `timeout`: bash still runs its EXIT trap, dash does not
        const ended = e instanceof Flow && e.kind === "exit";
        const killed = e instanceof Flow && !ended && e.signal && e.signal !== "KILL";
        if (killed && !this.sh.interactive && this.sh.shellKind === "bash")
          this.atExit(io, 128 + IG.signalNumber(e.signal));
        if (!ended) throw e;
        end = e;
        code = e.code;
      }
      const after = this.atExit(io, code, end && end.signal ? 0 : code);
      if (!this.sh.interactive) this.sh.tellJobs(Infinity);
      if (end) throw new Flow("exit", 0, after);
      return after;
    }
    /** What never ends is stopped, as Ctrl+C does it: a script still runs its traps for INT and EXIT. */
    interrupted(flow, io) {
      const { sh } = this;
      const { INT } = sh.traps;
      let code = 130;
      if (!INT && !sh.traps.EXIT) return;
      if (!flow.told) sh.tellStopped();
      flow.told = true;
      this.steps = 0;
      try {
        if (INT) through(this.run(sh.parse(INT), io));
      } catch (e) {
        if (!(e instanceof Flow)) throw e;
        if (e.kind === "exit") code = e.code;
      }
      this.atExit(io, code);
    }
    /** Runs the EXIT trap. Its own `exit 3` counts, else the code stays. */
    atExit(io, code, shown = code) {
      const { sh } = this;
      const todo = sh.traps.EXIT;
      if (!todo) return code;
      delete sh.traps.EXIT;
      sh.lastCode = shown;
      try {
        through(this.run(sh.parse(todo), io));
      } catch (e) {
        if (!(e instanceof Flow)) throw e;
        if (e.kind === "exit") return e.code;
      }
      return code;
    }
    /** The commands of a script one by one: one that cannot be expanded ends its line, and the next line goes on. */
    *lines(ast, io) {
      const { sh } = this;
      let code = 0;
      if (ast.type !== "list") return yield* this.run(ast, io);
      for (let k = 0; k < ast.items.length; k++) {
        this.echoed(io, ast.items[k].until);
        try {
          code = yield* this.run({ type: "list", items: [ast.items[k]] }, io);
        } catch (e) {
          if (!(e instanceof Flow) || e.kind !== "discard") throw e;
          code = sh.lastCode = 1;
          while (k < ast.items.length && !ast.items[k].nl) k++;
        }
      }
      this.echoed(io, Infinity);
      return code;
    }
    /** set -v: the lines of the script up to this one, as they are read. */
    echoed(io, until) {
      const { read } = this;
      if (!read) return;
      const upTo = Math.min(until, read.lines.length);
      if (this.sh.opts.verbose && upTo > read.shown)
        this.sh.writeTo(io, 2, read.lines.slice(read.shown, upTo).join("\n") + "\n");
      read.shown = Math.max(read.shown, upTo);
    }
    step() {
      if (++this.steps > 20000) throw new Flow("abort", 0, 130);
    }
    /** x=$x$x again and again: a shell with a limit is killed when a value does not fit into its memory. */
    fits(value) {
      if (value.length < 1 << 23) return value;
      const { host } = this.sh;
      const limit = host.inside && host.inside.room ? host.inside.room() : 0;
      if (value.length < Math.min(limit || Infinity, 1 << 26)) return value;
      if (!limit) throw new Flow("abort", 0, 130);
      IG.killedFull({ shell: this.sh, host });
      throw new Flow("exit", 0, 137);
    }
    /** trap 'commands' ERR, DEBUG or RETURN. */
    trapped(name, io, code) {
      const { sh } = this;
      const todo = sh.traps[name];
      if (!todo || this.inTrap) return;
      this.inTrap = true;
      const { line } = this;
      const kept = sh.lastCode;
      sh.lastCode = code;
      try {
        this.pinned = line; // $LINENO is the line of the command, not one of the trap
        through(this.exec(sh.parse(todo), io));
      } finally {
        this.inTrap = false;
        this.pinned = 0;
        this.line = line;
        sh.lastCode = kept;
      }
    }
    /** A command has ended with `code`: the ERR trap and set -e, unless somebody asks for the code (if, &&, !). */
    ended(code, io) {
      const { sh } = this;
      sh.lastCode = code;
      if (!code || this.inCond) return code;
      this.trapped("ERR", io, code);
      if (sh.opts.errexit) throw new Flow("exit", 0, code);
      return code;
    }
    /** An expansion that failed: said, then a script ends, or only this line does. */
    fault(e, io) {
      if (!(e instanceof Fault)) throw e;
      this.complain(io, e.message);
      this.sh.lastCode = 1;
      throw e.fatal && !this.sh.interactive ? new Flow("exit", 0, 1) : new Flow("discard", 0, 1);
    }
    *exec(node, io) {
      const sh = this.sh;
      this.step();
      if (sh.opts.noexec && !sh.interactive) return 0;
      if (node.line && !this.pinned) this.line = node.line + (this.base || 0);
      switch (node.type) {
        case "list": {
          let code = 0;
          for (const it of node.items) {
            if (it.op === "&") {
              code = this.background(it, io);
              sh.lastCode = code;
            } else code = yield* this.exec(it.node, io);
          }
          return code;
        }
        case "andor": {
          let code = yield* this.condExec(node.first, io, true);
          for (const r of node.rest) {
            if ((r.op === "&&" && code === 0) || (r.op === "||" && code !== 0))
              code = yield* this.condExec(r.node, io, r !== node.rest[node.rest.length - 1]);
          }
          sh.lastCode = code;
          return code;
        }
        case "pipe": {
          const code = yield* this.pipe(node, io);
          return node.bang ? (sh.lastCode = code) : this.ended(code, io);
        }
        case "simple": {
          const other = node.words.length ? this.aliased(node) : null;
          if (other) {
            const { line, base } = this;
            this.base = line - 1;
            this.reading.push(node.words[0]);
            try {
              return yield* this.exec(other, io);
            } finally {
              this.reading.pop();
              Object.assign(this, { line, base });
            }
          }
          if (!this.inTrap) this.current = node;
          if (sh.traps.DEBUG) this.trapped("DEBUG", io, sh.lastCode);
          let code;
          try {
            code = yield* this.withProcSubs(io, () => this.simple(node, io));
          } catch (e) {
            // Ctrl+C at a question, or the signal of `timeout`: a script that has a trap for it goes on
            const signal = e instanceof Flow && (e.typed ? "INT" : e.signal);
            if (!signal || sh.interactive || !sh.traps[signal]) throw e;
            if (signal !== "INT") sh.writeTo(io, 2, "Terminated\n");
            code = 128 + IG.signalNumber(signal);
            this.trapped(signal, io, code);
          }
          sh.pipeCodes = [String(code)];
          return this.ended(code, io);
        }
        case "time": {
          const from = sh.time();
          const code = yield* this.exec(node.node, io);
          sh.writeTo(io, 2, sh.timing(sh.time() - from, node.posix));
          sh.judge([], 0, false);
          return code;
        }
        case "func":
          if (sh.readonlyFuncs && sh.readonlyFuncs.has(node.name))
            return (this.complain(io, `${node.name}: readonly function`), 1);
          sh.funcs[node.name] = node.body;
          node.body.from = sh.where;
          sh.lastCode = 0;
          return 0;
        default: {
          let code;
          try {
            code = yield* this.withRedirs(node, io, (rio) => this.compoundNode(node, rio));
          } catch (e) {
            if (e instanceof Flow) throw e;
            return this.fault(e, io);
          }
          if (["subshell", "cond", "arith"].includes(node.type)) return this.ended(code, io);
          sh.lastCode = code;
          return code;
        }
      }
    }
    *condExec(node, io, inCond) {
      const was = this.inCond;
      this.inCond = inCond || was;
      try {
        return yield* this.exec(node, io);
      } finally {
        this.inCond = was;
      }
    }
    *compoundNode(node, io) {
      const sh = this.sh;
      switch (node.type) {
        case "coproc":
          sh.writeTo(
            io,
            2,
            IG.t(
              "ℹ coproc はこのシミュレータでは未対応です。名前付きパイプ（mkfifo）か、一時ファイルで代えられます。\n",
            ),
          );
          return 1;
        case "group":
          return yield* this.exec(node.body, io);
        case "subshell": {
          const sub = sh.subshell();
          Object.assign(sub.interp, { line: this.line, inCond: this.inCond, base: this.base, loops: this.loops });
          try {
            return yield* sub.interp.whole(node.body, io);
          } catch (e) {
            if (e instanceof Flow && e.kind === "exit") return e.code;
            if (e instanceof Flow && e.kind === "discard") return 1;
            if (e instanceof Flow && /^(break|continue)$/.test(e.kind)) return 0;
            throw e;
          }
        }
        case "if": {
          for (const c of node.clauses)
            if ((yield* this.condExec(c.cond, io, true)) === 0) return yield* this.exec(c.body, io);
          return node.els ? yield* this.exec(node.els, io) : 0;
        }
        case "while": {
          let code = 0;
          const forever = isForever(node);
          let { heard } = sh.tty;
          for (let round = 0; ; round++) {
            this.step();
            if (heard !== sh.tty.heard) [round, heard] = [0, sh.tty.heard]; // a menu goes on as long as somebody answers
            if (forever && round === (sh.rounds || ROUNDS)) this.goesOn();
            const c = yield* this.condExec(node.cond, io, true);
            if (node.until ? c === 0 : c !== 0) break;
            const r = yield* this.round(node.body, io);
            code = r.code;
            if (r.leave) break;
          }
          return code;
        }
        case "for": {
          const words = node.words === null ? sh.positional() : node.words.flatMap((w) => this.expand(w));
          if (!/^[A-Za-z_]\w*$/.test(node.name)) {
            this.complain(io, `\`${node.name}': not a valid identifier`);
            return 1;
          }
          let code = 0;
          for (const w of words) {
            if (sh.opts.xtrace) this.trace(io, `for ${node.name} in ${node.words ? node.words.join(" ") : '"$@"'}`);
            sh.setVar(node.name, w);
            const r = yield* this.round(node.body, io);
            code = r.code;
            if (r.leave) break;
          }
          return code;
        }
        case "select":
          return yield* this.select(node, io);
        case "cfor": {
          let code = 0;
          const math = (e, i) => {
            if (!e.trim()) return 1;
            const text = this.expandText(e, true);
            if (sh.opts.xtrace) this.trace(io, `(( ${node.expr[i].trim()} ))`);
            return this.arith(text, "((");
          };
          try {
            math(node.init, 0);
            const forever = isForever(node);
            let { heard } = sh.tty;
            for (let round = 0; ; round++) {
              this.step();
              if (heard !== sh.tty.heard) [round, heard] = [0, sh.tty.heard];
              if (forever && round === (sh.rounds || ROUNDS)) this.goesOn();
              if (!math(node.cond, 1)) break;
              const r = yield* this.round(node.body, io);
              code = r.code;
              if (r.leave) break;
              math(node.step, 2);
            }
          } catch (e) {
            if (!(e instanceof Fault) || e.fatal) throw e;
            this.complain(io, e.message);
            return 1;
          }
          return code;
        }
        case "case": {
          if (sh.opts.xtrace) this.trace(io, `case ${node.word} in`);
          const word = this.text(node.word);
          const flags = sh.opts.nocasematch ? "i" : "";
          let code = 0;
          let falls = false;
          for (const it of node.items) {
            if (!falls && !it.pats.some((p) => globRe(this.pattern(p), true, flags).test(word))) continue;
            code = yield* this.exec(it.body, io);
            if (it.end === ";;") break;
            falls = it.end === ";&";
          }
          return code;
        }
        case "cond":
          try {
            return this.condExpr(node.words, io) ? 0 : 1;
          } catch (e) {
            if (!(e instanceof Fault) || e.fatal) throw e;
            this.complain(io, e.message);
            return 1;
          }
        case "arith":
          if (sh.opts.xtrace) this.trace(io, `((${node.expr}))`.replace(/^\(\((.*)\)\)$/s, "((  $1 ))").replace(/^\(\( {2}/, "(( ")); // prettier-ignore
          try {
            return this.arith(this.expandText(node.expr, true), "((") ? 0 : 1;
          } catch (e) {
            if (!(e instanceof Fault) || e.fatal) throw e;
            this.complain(io, e.message);
            return 1;
          }
      }
      return 0;
    }
    /** One round of a loop: {code, leave} (break). */
    *round(body, io) {
      this.loops++;
      try {
        return { code: yield* this.exec(body, io), leave: false };
      } catch (e) {
        if (!this.loopFlow(e)) throw e;
        return { code: 0, leave: e.kind === "break" };
      } finally {
        this.loops--;
      }
    }
    /** select x in a b; do …: a menu, and a number that is read from the input. */
    *select(node, io) {
      const { sh } = this;
      const words = node.words === null ? sh.positional() : node.words.flatMap((w) => this.expand(w));
      if (!words.length) return 0;
      const menu = () => {
        const wide = String(words.length).length;
        const cells = words.map((w, k) => `${String(k + 1).padStart(wide)}) ${w}`);
        const col = Math.max(...cells.map((c) => c.length)) + 2;
        const cols = Math.max(1, Math.floor(80 / col));
        // few words stand below each other, many in columns
        const rows =
          cols > 1 && words.length > 9 ? Math.ceil(words.length / Math.min(cols, words.length)) : words.length;
        const lines = [];
        for (let r = 0; r < rows; r++) {
          const row = [];
          for (let k = r; k < cells.length; k += rows)
            row.push(k + rows < cells.length ? cells[k].padEnd(col) : cells[k]);
          lines.push(row.join(""));
        }
        sh.writeTo(io, 2, lines.join("\n") + "\n");
      };
      let code;
      menu();
      for (;;) {
        this.step();
        const reply = yield* sh.ask(io, sh.special("PS3") ?? "#? ", { to: 2 });
        if (typeof reply !== "string") {
          sh.writeTo(io, 1, "\n");
          return 1;
        }
        sh.setVar("REPLY", reply);
        if (!reply.trim()) {
          menu();
          continue;
        }
        sh.setVar(node.name, (/^\s*\d+\s*$/.test(reply) && words[Number(reply) - 1]) || "");
        const r = yield* this.round(node.body, io);
        code = r.code;
        if (r.leave) return code;
      }
    }
    // a job goes on with what has no end; in the foreground somebody has to stop it
    goesOn() {
      this.sh.pass(Infinity);
      throw new Flow("abort", 0, 130);
    }
    loopFlow(e) {
      if (!(e instanceof Flow) || (e.kind !== "break" && e.kind !== "continue")) return false;
      if (e.n > 1) {
        e.n--;
        throw e;
      }
      return true;
    }
    /* cmd &: a subshell does the work at once, but the time it needs (sleep) passes only for the job: until then,
     * or until somebody ends it, it is listed as running, and what it prints after a sleep comes later. */
    background(item, io) {
      const sh = this.sh;
      const sub = sh.subshell();
      const job = sh.addJob(item.text, procOf(item.node));
      Object.assign(sub, { job, limits: [] });
      const { node } = item;
      job.free = node.type === "simple" && !!node.words.length && !(node.words[0] in sh.funcs);
      // the files that it has as well: sleep 9 9>&- & leaves this one out
      const shut = item.node.type === "simple" ? item.node.redirs.filter((r) => r.target === "-").map((r) => r.fd) : [];
      const has = Object.entries(io.fd).filter(([n]) => !shut.includes(Number(n)));
      job.fds = opened({ stdin: null, fd: Object.fromEntries(has) });
      const stdin = Object.assign(mkIn(""), { back: sh.interactive && !!(io.stdin && io.stdin.tty) });
      if (sh.interactive) sh.writeTo(io, 2, `[${job.n}] ${job.pid}\n`);
      // what it writes into a pipe comes there when its time has passed
      const late = (to) => (to && to.buf ? { buf: to.buf, late: job } : to);
      const fd = Object.fromEntries(Object.entries(io.fd).map(([n, to]) => [n, late(to)]));
      try {
        job.code = through(sub.interp.whole(item.node, { stdin, fd }));
      } catch (e) {
        if (!(e instanceof Flow)) throw e;
        if (e.kind === "exit") job.code = e.code;
        else job.ms = Infinity; // a loop or a command without an end
      }
      return 0;
    }
    /** a | b | c: each of them is a shell of its own, so `… | read x` leaves no x behind (but shopt -s lastpipe). */
    *pipe(node, io) {
      const sh = this.sh;
      let input = io.stdin;
      let code = 0;
      let endless = null;
      const codes = [];
      const alone = node.cmds.length === 1;
      for (const [k, c] of node.cmds.entries()) {
        const last = k === node.cmds.length - 1;
        const buf = { text: "" };
        const fd = last ? io.fd : Object.assign({}, io.fd, { 1: { buf } }, node.errPipe[k] ? { 2: { buf } } : {});
        const here = alone || (last && sh.opts.lastpipe && !sh.interactive);
        const it = here ? this : this.stage();
        const was = it.inCond;
        try {
          it.inCond = true; // the pipeline as a whole counts for set -e
          code = yield* here ? it.exec(c, { stdin: input, fd }) : it.whole(c, { stdin: input, fd });
          if (readsSome(c)) endless = null;
        } catch (e) {
          if (here && !(e instanceof Flow && STOPS.has(e.kind))) throw e;
          if (e instanceof Flow && STOPS.has(e.kind)) endless = e;
          else if (e instanceof Flow && (e.kind === "exit" || e.kind === "return")) code = e.code;
          else if (e instanceof Flow && e.kind === "discard") code = 1;
          else if (e instanceof Flow && e.kind !== "abort") code = 0;
          else throw e;
        } finally {
          it.inCond = was;
          if (!here) this.back(it);
        }
        codes.push(code);
        input = mkIn(buf.text);
      }
      if (endless) throw endless;
      const all = codes.map(String);
      if (sh.opts.pipefail) code = codes.reverse().find((c) => c !== 0) || 0;
      if (node.bang) code = code === 0 ? 1 : 0;
      sh.pipeCodes = all;
      return code;
    }
    /** The shell of one command of a pipeline. It knows the jobs of the shell that began it. */
    stage() {
      const sub = this.sh.subshell();
      sub.jobs = this.sh.jobs;
      Object.assign(sub.interp, { line: this.line, base: this.base, io: this.io });
      return sub.interp;
    }
    // what a command at the end of a pipeline has asked the terminal for: an editor, an empty screen
    back(it) {
      const { sh } = this;
      if (it.sh.pendingEditor) sh.pendingEditor = it.sh.pendingEditor;
      if (it.sh.pendingClear) sh.pendingClear = it.sh.pendingClear;
      this.steps = Math.max(this.steps, it.steps);
    }
    // apply redirections for compound commands
    *withRedirs(node, io, fn) {
      if (!node.redirs || !node.redirs.length) return yield* fn(io);
      const it = this;
      return yield* this.withProcSubs(io, function* () {
        const rio = it.redirect(node.redirs, io);
        if (!rio.error) return yield* it.closing(rio, io, fn(rio));
        it.sh.writeTo(io, 2, it.sh.inWords(rio.error));
        return 1;
      });
    }
    /** Goes on with `talk`, and closes the files behind it that rio has and io does not (see letGo). */
    *closing(rio, io, talk) {
      const { sh } = this;
      let open = false;
      try {
        return yield* talk;
      } catch (e) {
        open = !!sh.job && e instanceof Flow && e.kind === "endless"; // a job without an end keeps them
        throw e;
      } finally {
        if (!open && sh.vfs().locks.length) sh.letGo(opened(rio), opened(io));
      }
    }
    redirect(redirs, io) {
      const sh = this.sh;
      if (!redirs.length) return io;
      const fd = Object.assign({}, io.fd);
      let stdin = io.stdin;
      /** Something to read from: the input, or another number (exec 3< list) */
      const read = (n, s) => {
        if (n) fd[n] = { in: s };
        else stdin = s;
      };
      const dup = (n) => fd[n] || (n > 2 ? null : { term: n === 2 ? "err" : "out" });
      const kept = []; // the numbers of {name}>: they stay open after the command
      for (const r of redirs) {
        let n = r.fd ?? (r.op.startsWith("<") ? 0 : 1);
        if (r.into) {
          const name = r.into.replace(/\[.*/s, "");
          if (r.op.endsWith("&") && r.target === "-") {
            const at = this.expandText(`\${${r.into}}`);
            if (!/^\d+$/.test(at)) return { error: `bash: ${r.into}: ambiguous redirect\n` };
            n = Number(at);
          } else {
            if (sh.readonly.has(name))
              return { error: `bash: ${name}: readonly variable\nbash: ${name}: cannot assign fd to variable\n` };
            for (n = 10; fd[n];) n++;
            sh.setVar(r.into, n);
          }
          kept.push(n);
        }
        if (r.op === "<<" || r.op === "<<-") {
          if (r.unended && sh.where) sh.writeTo(io, 2, `${sh.where}: ${r.unended}`);
          read(n, mkIn(r.quoted ? r.body : this.expandText(r.body)));
          continue;
        }
        if (r.op === "<<<") {
          read(n, mkIn(this.text(r.target) + "\n"));
          continue;
        }
        const tw = this.expand(r.target);
        if (tw.length !== 1) return { error: `bash: ${r.target}: ambiguous redirect\n` };
        const target = tw[0];
        if (r.op === ">&" || r.op === "<&") {
          if (target === "-") {
            fd[n] = undefined;
            if (!n) stdin = Object.assign(mkIn(""), { shut: true });
            continue;
          }
          const from = /^(\d+)(-?)$/.exec(target);
          if (from) {
            const m = Number(from[1]);
            if (r.op === "<&" || !n) {
              const s = m ? fd[m] && fd[m].in : stdin;
              if (!s && !dup(m)) return { error: `bash: ${r.target}: Bad file descriptor\n` };
              read(n, s || mkIn(""));
            } else if (dup(m)) fd[n] = m ? dup(m) : { term: "out" };
            else return { error: `bash: ${r.target}: Bad file descriptor\n` };
            if (from[2]) fd[m] = undefined;
            continue;
          }
          // >&file  means &>file
          const f = sh.openFile(target, false);
          if (f.error) return f;
          fd[1] = f;
          fd[2] = f;
          continue;
        }
        if (r.op === "<") {
          const p = sh.resolve(target);
          const fs = sh.vfs();
          if (!fs.exists(p)) return { error: `bash: ${target}: No such file or directory\n` };
          if (!sh.canRead(p)) return { error: `bash: ${target}: Permission denied\n` };
          const data = () => fs.read(p) || IG.device.read(fs === sh.host.vfs ? sh.host : null, p);
          read(n, Object.assign(mkIn(fs.isDir(p) ? "" : data()), { file: p }));
          if (fs.isDir(p)) return { error: `bash: ${target}: Is a directory\n` };
          continue;
        }
        // /dev/stdout, /dev/fd/3: what the command has there already
        const own = /^\/dev\/(?:std(out|err)|fd\/(\d+))$/.exec(target);
        const m = own ? Number(own[2] ?? (own[1] === "out" ? 1 : 2)) : 0;
        if (m && dup(m)) {
          const sink = dup(m);
          if (r.op === "&>" || r.op === "&>>") fd[1] = fd[2] = sink;
          else fd[n] = sink;
          continue;
        }
        const f = sh.openFile(
          target,
          r.op === ">>" || r.op === "&>>" || r.op === "<>",
          r.op === ">|" || !sh.opts.noclobber,
        );
        if (f.error) return f;
        if (r.op === "&>" || r.op === "&>>") {
          fd[1] = f;
          fd[2] = f;
        } else fd[n] = f;
      }
      for (const n of kept) io.fd[n] = fd[n];
      return { stdin, fd };
    }
    /** set -x: + and the words, one more + for every $( ) around them. */
    trace(io, text) {
      const { sh } = this;
      const ps4 = this.traces ? "+ " : (sh.special("PS4") ?? "+ ");
      let shown = ps4;
      if (/[$`]/.test(ps4)) {
        this.traces = true;
        try {
          shown = this.expandText(ps4);
        } finally {
          this.traces = false;
        }
      }
      const { chunks } = sh;
      const { length } = chunks;
      sh.writeTo(io, 2, (shown[0] || "").repeat(sh.traced || 1) + shown.slice(1) + text + "\n");
      sh.judge(chunks, length, false);
    }
    /* The command as it reads with the text of an alias in place of its name, or null when that is no alias. What
     * stood around the name (x=1, > file) goes with it. */
    aliased(node) {
      const { sh } = this;
      const isAlias = (w) => w !== undefined && w in sh.aliases && !this.reading.includes(w);
      if (!(sh.interactive || sh.opts.expand_aliases) || !isAlias(node.words[0])) return null;
      const words = node.words.slice();
      for (let k = 0; isAlias(words[k]); k++) {
        words[k] = sh.aliases[words[k]];
        if (!/\s$/.test(words[k])) break; // sudo='sudo ': the next word may be an alias as well
      }
      let ast;
      try {
        ast = sh.parse(words.join(" "));
      } catch (e) {
        return null;
      }
      const ends = (n, last) => {
        const k = last ? "length" : 0;
        const at = (list) => list[k === "length" ? list.length - 1 : 0];
        if (n.type === "list") return n.items.length ? ends(at(n.items).node, last) : null;
        if (n.type === "andor") return ends(last && n.rest.length ? n.rest[n.rest.length - 1].node : n.first, last);
        return n.type === "pipe" ? ends(at(n.cmds), last) : n;
      };
      const first = ends(ast, false);
      const end = ends(ast, true);
      if (first && first.assigns) first.assigns = [...node.assigns, ...first.assigns];
      if (end) end.redirs = [...(end.redirs || []), ...node.redirs];
      return ast;
    }
    *simple(node, io) {
      const sh = this.sh;
      const { arrays } = node;
      const before = this.subs;
      const declares = DECLARE.has(node.words[0]);
      let words;
      const assigns = [];
      const lists = {}; // the words of declare a=(x y), by their place
      try {
        words = [];
        node.words.forEach((w, k) => {
          if (arrays && arrays[k]) {
            lists[words.length] = arrays[k];
            words.push(w);
          } else if (declares && k && assignment(w))
            words.push(this.expandOne(w, { split: false, glob: false, assign: true }).join(" "));
          else words.push(...this.expand(w));
        });
        for (const a of node.assigns) assigns.push(a.array ? a : { ...a, value: this.text(a.value, { assign: true }) });
      } catch (e) {
        return this.fault(e, io);
      }
      let rio;
      try {
        rio = this.redirect(node.redirs, io);
      } catch (e) {
        return this.fault(e, io);
      }
      if (rio.error) {
        sh.writeTo(io, 2, sh.inWords(rio.error));
        return 1;
      }
      if (sh.opts.xtrace) {
        for (const a of assigns)
          this.trace(
            io,
            a.array
              ? a.raw
              : `${a.raw.slice(0, a.raw.length - this.rawValue(a).length)}${a.value === "" ? "" : traced(a.value)}`,
          );
        if (words.length) this.trace(io, words.map((w, k) => (lists[k] ? single(w) : traced(w))).join(" "));
      }
      if (!words.length) {
        try {
          for (const a of assigns) {
            if (sh.readonly.has(a.name)) throw new Fault(`${a.name}: readonly variable`, true);
            this.assign(a);
          }
        } catch (e) {
          return this.fault(e, io);
        }
        return this.subs > before ? sh.lastCode : 0;
      }
      if (Object.keys(lists).length) rio = { ...rio, lists };
      if (words[0] === "exec" && words.length === 1) {
        // exec > log 2>&1, exec 3< list: for all that follows
        const had = opened(io);
        for (const k of Object.keys(io.fd)) if (!(k in rio.fd)) delete io.fd[k];
        Object.assign(io.fd, rio.fd);
        io.stdin = rio.stdin;
        sh.letGo(had, opened(io));
        return 0;
      }
      if (!assigns.length) {
        const talk = sh.invoking(words, rio);
        return yield* rio === io ? talk : this.closing(rio, io, talk);
      }
      // x=1 command: the variable is there for this command only
      const saved = [];
      for (const a of assigns) {
        if (sh.readonly.has(a.name)) {
          this.complain(io, `${a.name}: readonly variable`);
          continue;
        }
        saved.push([a.name, sh.keep(a.name)]);
        this.assign(a);
        sh.exported.add(a.name);
      }
      try {
        return yield* this.closing(rio, io, sh.invoking(words, rio));
      } finally {
        for (const [name, kept] of saved.reverse()) sh.restore(name, kept);
      }
    }
    // the value in the text of name=value
    rawValue(a) {
      const { value } = assignment(a.raw);
      return value;
    }
    // ---------------- [[ ]] and test
    condExpr(words, io) {
      const toks = words.map((w) => (typeof w === "object" ? { op: w.op } : { w, val: null }));
      const { sh } = this;
      let i = 0;
      let off = 0; // not computed: the other side of && and ||
      const val = (t) => (off || t.w === undefined ? t.op || "" : t.val !== null ? t.val : (t.val = this.text(t.w)));
      const said = (...parts) => {
        if (sh.opts.xtrace && !off) this.trace(io, `[[ ${parts.join(" ")} ]]`);
      };
      const orE = () => {
        let v = andE();
        while (toks[i] && toks[i].op === "||") {
          i++;
          if (v) off++;
          const r = andE();
          if (v) off--;
          v = v || r;
        }
        return v;
      };
      const andE = () => {
        let v = notE();
        while (toks[i] && toks[i].op === "&&") {
          i++;
          if (!v) off++;
          const r = notE();
          if (!v) off--;
          v = v && r;
        }
        return v;
      };
      const notE = () => {
        if (toks[i] && toks[i].w === "!") {
          i++;
          return !notE();
        }
        return prim();
      };
      const prim = () => {
        const t = toks[i];
        if (!t) return false;
        if (t.op === "(") {
          i++;
          const v = orE();
          i++;
          return v;
        }
        if (
          t.w &&
          /^-[a-zA-Z]$/.test(t.w) &&
          toks[i + 1] &&
          !(toks[i + 2] && BIN.includes(toks[i + 2].w) && toks[i + 1].w && BIN.includes(toks[i + 1].w))
        ) {
          i += 2;
          const v = val(toks[i - 1]);
          said(t.w, v || "''");
          return !off && sh.unaryTest(t.w, v, io);
        }
        const l = toks[i];
        i++;
        const opT = toks[i];
        const op = opT ? opT.op || opT.w : null;
        if (op && (BIN.includes(op) || op === "<" || op === ">")) {
          i++;
          const r = toks[i];
          i++;
          const L = val(l);
          if (off) return false;
          if (op === "==" || op === "=" || op === "!=") {
            const pat = this.pattern(r.w ?? "");
            said(
              L || "''",
              op,
              r.w && /['"\\]/.test(r.w) ? [...this.text(r.w)].map((c) => "\\" + c).join("") : pat || "''",
            );
            const ok = globRe(pat, true, sh.opts.nocasematch ? "i" : "").test(L);
            return op === "!=" ? !ok : ok;
          }
          if (op === "=~") {
            const src = this.pattern(r.w ?? "", true);
            said(L || "''", op, src);
            let m;
            try {
              m = new RegExp(IG.posixRe(src, true), sh.opts.nocasematch ? "i" : "").exec(L);
            } catch (e) {
              throw new Fault(`[[: invalid regular expression \`${this.text(r.w ?? "")}'`);
            }
            sh.arraySet("BASH_REMATCH", m ? [...m].map((x) => x ?? "") : []);
            return !!m;
          }
          const R = val(r);
          said(L || "''", op, R || "''");
          if (/^-(eq|ne|lt|le|gt|ge)$/.test(op)) {
            const a = BigInt(this.arith(L, "[["));
            const b = BigInt(this.arith(R, "[["));
            return { "-eq": a === b, "-ne": a !== b, "-lt": a < b, "-le": a <= b, "-gt": a > b, "-ge": a >= b }[op];
          }
          return sh.binaryTest(op, L, R);
        }
        const v = val(l);
        said("-n", v || "''");
        return v !== "";
      };
      return orE();
    }
  }
  const BIN = ["=", "==", "!=", "=~", "-eq", "-ne", "-lt", "-le", "-gt", "-ge", "-nt", "-ot", "-ef"];
  /** The first `sign` that is not in quotes, brackets or ${ }: ${v/a/b}, ${v:x?1:2:3}. -1: none */
  function topLevel(s, sign) {
    let asked = 0;
    for (let i = 0; i < s.length;) {
      const c = s[i];
      if (c === "\\") i += 2;
      else if (c === "'" && s.indexOf("'", i + 1) > 0) i = s.indexOf("'", i + 1) + 1;
      else if (c === '"') i = dquote(s, i + 1);
      else if (c === "`") i = quoteEnd(s, i);
      else if (c === "$" && s[i + 1] === "'") i = dollarQuote(s, i);
      else if (c === "$" && s[i + 1] === "{") i = balanced(s, i + 2, "{", "}");
      else if (c === "$" && s[i + 1] === "(") i = balanced(s, i + 2, "(", ")");
      else if (c === "(" && sign === ":") i = balanced(s, i + 1, "(", ")");
      else {
        if (c === sign && !asked) return i;
        if (sign === ":" && c === "?") asked++;
        else if (sign === ":" && c === ":") asked--;
        i++;
      }
    }
    return -1;
  }
  const quotedWord = (s) => (isControl(s) ? ansiQuoted(s) : `'${s.replace(/'/g, "'\\''")}'`);

  IG.bash = {
    lex,
    parse,
    parseScript,
    printed,
    assignment,
    Interp,
    Flow,
    Fault,
    STOPS,
    Incomplete,
    BashSyntax,
    globRe,
    arith,
    ansi,
    shellWord,
    ansiQuoted,
    isControl,
    shown: (s) => (isControl(s) ? ansiQuoted(s) : s), // a name in a message: $'\r'
    doubled,
    inQuotes,
    listed,
    keysOf,
    valuesOf,
    mkIn,
    opened,
    lastOf,
    readAll,
    nextLine,
    isTalk,
    through,
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
