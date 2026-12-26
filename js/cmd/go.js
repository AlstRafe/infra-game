/* Go: enough for the builds in several stages that every introduction to Docker shows. "go build" checks the sources
   and makes a program of them; when that runs, its sources are read rather than executed: what main() prints, and what
   the handlers of a web server answer. Lines that this reader does not know are named in a hint. */
(function (IG) {
  "use strict";
  const C = (IG.commands = IG.commands || {});
  const { VFS } = IG;
  const HEAD = "\x7fELF\ngo:";
  const STD =
    /^(bufio|bytes|context|crypto|database|embed|encoding|errors|expvar|flag|fmt|hash|html|io|iter|log|maps|math|mime|net|os|path|reflect|regexp|runtime|slices|sort|strconv|strings|sync|syscall|testing|text|time|unicode|unsafe)(\/|$)/;
  const versionOf = (h) =>
    (h.inside && h.inside.env && h.inside.env.GOLANG_VERSION) || (h.inside ? "1.23.4" : "1.18.1");
  const fail = (stderr, code = 1) => ({ stdout: "", stderr: stderr.replace(/\n*$/, "\n"), code });

  /* ================================================================ the sources */
  /** A text without its comments and with its strings emptied: what stands where is kept. */
  const bare = (t) =>
    t.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|`[^`]*`|'(?:\\.|[^'\\\n])+'/g, (m) =>
      /^["`']/.test(m) ? m[0] + m.slice(1, -1).replace(/[^\n]/g, "_") + m[0] : m.replace(/[^\n]/g, " "),
    );
  const placeOf = (t, i) => {
    const before = t.slice(0, i).split("\n");
    return `${before.length}:${before[before.length - 1].length + 1}`;
  };
  /** The place after the bracket that closes the one at i. */
  function closed(text, i) {
    let depth = 0;
    for (let k = i; k < text.length; k++) {
      if (/[({[]/.test(text[k])) depth++;
      else if (/[)}\]]/.test(text[k]) && --depth === 0) return k + 1;
    }
    return -1;
  }
  const importsOf = (text) => {
    const out = [];
    const re = /^import\s+(?:\(([^)]*)\)|(?:(\w+|\.|_)\s+)?"([^"]+)")/gm;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (m[3]) out.push({ as: m[2], path: m[3], at: m.index + m[0].indexOf('"') });
      else {
        const from = m.index + m[0].indexOf(m[1]);
        for (const x of m[1].matchAll(/(?:(\w+|\.|_)\s+)?"([^"]+)"/g))
          out.push({ as: x[1], path: x[2], at: from + x.index });
      }
    }
    return out;
  };
  const funcsOf = (text) => {
    const flat = bare(text);
    const out = {};
    for (const m of flat.matchAll(/^func\s+(\w+)\(([^)]*)\)[^\n{]*\{/gm)) {
      const open = m.index + m[0].length - 1;
      const end = closed(flat, open);
      out[m[1]] = {
        args: m[2].split(",").map((a) => a.trim().split(/\s+/)[0]),
        body: text.slice(open + 1, end - 1),
        at: open + 1,
      };
    }
    return out;
  };

  // the words of the language, its types and its functions
  const WORDS = new Set(
    `break case chan const continue default defer else fallthrough for func go goto if import interface map package
    range return select struct switch type var any bool byte comparable complex64 complex128 error float32 float64 int
    int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr true false iota nil append cap clear
    close complex copy delete imag len make max min new panic print println real recover`.split(/\s+/),
  );
  const FMT = new Set(
    `Append Appendf Appendln Errorf FormatString Formatter Fprint Fprintf Fprintln Fscan Fscanf Fscanln GoStringer Print
    Printf Println Scan ScanState Scanf Scanln Scanner Sprint Sprintf Sprintln Sscan Sscanf Sscanln State Stringer`.split(
      /\s+/,
    ),
  );
  /** Every name that the sources declare somewhere. */
  function declared(files) {
    const names = new Set();
    const add = (list) => (list.match(/[A-Za-z_]\w*/g) || []).forEach((n) => names.add(n));
    for (const text of Object.values(files)) {
      const flat = bare(text);
      for (const { as, path } of importsOf(text)) names.add(as || wordOf(path));
      for (const re of [/^func\b[^{]*/gm, /^func\b[^\n]*/gm, /\bfunc\s*\([^)]*\)/g])
        for (const m of flat.matchAll(re)) add(m[0]);
      for (const m of flat.matchAll(/(\w+(?:\s*,\s*\w+)*)\s*:=/g)) add(m[1]);
      for (const m of flat.matchAll(/\b(?:var|const|type)\s+(\w+(?:\s*,\s*\w+)*)/g)) add(m[1]);
      for (const m of flat.matchAll(/\b(?:var|const|type)\s*\(|\b(?:struct|interface)\s*\{/g)) {
        const from = m.index + m[0].length - 1;
        add(flat.slice(from, closed(flat, from)));
      }
      for (const m of flat.matchAll(/^\s*(\w+):\s*$/gm)) add(m[1]);
    }
    return names;
  }
  const wordOf = (path) => {
    const last = path.split("/").filter((p) => !/^v\d+$/.test(p));
    return last[last.length - 1].replace(/^go-|\.v\d+$|-go$/g, "");
  };
  /** The names in the functions that nothing declares: [place, name]. */
  function unknown(text, names) {
    const flat = bare(text);
    const out = [];
    for (const m of flat.matchAll(/^func\s+(?:\([^)]*\)\s*)?\w+\([^)]*\)[^\n{]*\{/gm)) {
      const open = m.index + m[0].length - 1;
      const body = flat.slice(open, closed(flat, open));
      for (const w of body.matchAll(/(?<![\w"'`])[A-Za-z_]\w*/g)) {
        const [name] = w;
        const before = body.slice(0, w.index).trimEnd();
        const field = before.endsWith(".") && !before.endsWith("...");
        if (field) {
          if (name[0] !== "_" && /\bfmt\.$/.test(before) && names.has("fmt") && !FMT.has(name))
            out.push([open + w.index, `fmt.${name}`]);
          continue;
        }
        if (names.has(name) || WORDS.has(name) || /^_+$/.test(name)) continue;
        if (/^\s*:(?!=)/.test(body.slice(w.index + name.length))) continue;
        out.push([open + w.index, name]);
      }
    }
    return out;
  }

  /** Where a line ends in the middle of the arguments of a call, or -1. */
  function lineEnds(flat) {
    const open = [];
    for (let i = 0; i < flat.length; i++) {
      const ch = flat[i];
      if (/[({[]/.test(ch)) open.push(ch === "(" && /\b(import|var|const|type)\s*$/.test(flat.slice(0, i)) ? "" : ch);
      else if (/[)}\]]/.test(ch)) open.pop();
      else if (ch === "\n" && open[open.length - 1] === "(" && /[\w"'`)\]}]\s*$/.test(flat.slice(0, i))) return i;
    }
    return -1;
  }

  /** What the compiler says about the sources: lines, or none. */
  function errorsOf(files, mod) {
    /** @type {any} */
    const out = [];
    const names = declared(files);
    for (const [name, text] of Object.entries(files)) {
      const flat = bare(text);
      /** @type {[number, string][]} */
      const found = [];
      const say = (i, what) => found.push([i, `./${name}:${placeOf(text, i)}: ${what}`]);
      let depth = 0;
      for (const ch of flat) if (/[{}]/.test(ch)) depth += ch === "{" ? 1 : -1;
      const early = lineEnds(flat);
      if (early >= 0) say(early, "syntax error: unexpected newline in argument list; possibly missing comma or )");
      else if (depth > 0) say(text.length, "syntax error: unexpected EOF, expected }");
      if (found.length) {
        out.push(found[0][1]);
        continue;
      }
      for (const { as, path, at } of importsOf(text)) {
        const word = as || wordOf(path);
        if (!STD.test(path) && !(mod && (mod.includes(path.split("/").slice(0, 3).join("/")) || own(mod, path)))) {
          out.unshift(
            `${name}:${placeOf(text, at)}: no required module provides package ${path}; to add it:\n\tgo get ${path}`,
          );
          out.missing = true;
        } else if (
          as !== "_" &&
          as !== "." &&
          !new RegExp(`\\b${word}\\.`).test(flat.replace(/^import[\s\S]*?\)/m, ""))
        )
          say(at, `${JSON.stringify(path)} imported and not used`);
      }
      for (const [, f] of Object.entries(funcsOf(text))) {
        const inner = bare(f.body);
        for (const m of inner.matchAll(/^([ \t]*)(\w+(?:, \w+)*) := /gm))
          for (const v of m[2].split(", "))
            if (v !== "_" && inner.match(new RegExp(`\\b${v}\\b`, "g")).length === 1)
              say(f.at + m.index + m[1].length + m[2].indexOf(v), `declared and not used: ${v}`);
      }
      if (!names.has(".")) for (const [i, what] of unknown(text, names)) say(i, `undefined: ${what}`);
      out.push(...found.sort((a, b) => a[0] - b[0]).map((x) => x[1]));
    }
    if (out.length > 10) out.splice(10, out.length, "too many errors");
    return out;
  }
  const own = (mod, path) => {
    const m = /^module\s+(\S+)/m.exec(mod);
    return !!m && (path === m[1] || path.startsWith(`${m[1]}/`));
  };

  /* ================================================================ a program that runs */
  const REASON = { 200: "OK", 201: "Created", 204: "NoContent", 301: "MovedPermanently", 302: "Found" };
  Object.assign(REASON, { 400: "BadRequest", 401: "Unauthorized", 403: "Forbidden", 404: "NotFound" });
  Object.assign(REASON, { 405: "MethodNotAllowed", 500: "InternalServerError", 503: "ServiceUnavailable" });
  const split = (text, by) => {
    const flat = bare(text);
    const out = [];
    let from = 0;
    let depth = 0;
    for (let i = 0; i < flat.length; i++) {
      if (/[({[]/.test(flat[i])) depth++;
      else if (/[)}\]]/.test(flat[i])) depth--;
      else if (!depth && flat.startsWith(by, i)) {
        out.push(text.slice(from, i));
        from = i + by.length;
      }
    }
    return out.concat(text.slice(from)).map((s) => s.trim());
  };
  class Program {
    /* o: {env, args, host, out, err, now, sleep} */
    constructor(text, o) {
      this.o = o;
      this.text = text;
      this.funcs = funcsOf(text);
      this.routes = [];
      this.odd = new Set(); // lines that this reader does not understand
      this.vars = {};
      const outside = Object.values(this.funcs).reduce((t, f) => t.replace(f.body, ""), text);
      for (const m of outside.matchAll(
        /^(?:var|const)\s+(\w+)(?:\s+\w+)?\s*=\s*(.+)$|^\t(\w+)(?:\s+\w+)?\s*=\s*(.+)$/gm,
      ))
        this.vars[m[1] || m[3]] = this.val(m[2] || m[4], this.vars);
    }
    /** The value of an expression; undefined when it is beyond this reader. */
    val(text, v) {
      const e = text.trim();
      const sum = split(e, " + ").length > 1 ? split(e, " + ") : split(e, "+");
      if (sum.length > 1) return sum.map((x) => this.val(x, v)).reduce((a, b) => (a === undefined ? b : a + b));
      if (/^"/.test(e)) {
        try {
          return JSON.parse(e.replace(/\\x([\da-f]{2})/gi, "\\u00$1"));
        } catch {
          return undefined;
        }
      }
      if (/^`[^`]*`$/.test(e)) return e.slice(1, -1);
      if (/^-?\d+(\.\d+)?$/.test(e)) return Number(e);
      if (/^(true|false)$/.test(e)) return e === "true";
      if (e in v) return v[e];
      const { req } = v;
      const known = {
        "runtime.GOOS": "linux",
        "runtime.GOARCH": "amd64",
        "runtime.Version()": `go${this.o.version}`,
        "len(os.Args)": this.o.args.length + 1,
        "time.Now().Year()": Number(IG.strftime("%Y", this.o.now())),
        "r.URL.Path": req && req.path.split("?")[0],
        "r.Method": req && req.method,
        "r.Host": req && req.headers.Host,
        "r.RemoteAddr": req && `${req.from}:41234`,
        "r.UserAgent()": req && req.agent,
      };
      if (e in known) return known[e];
      const call = /^([\w.]+(?:\(\)\.\w+)*|\[\]byte)\(([\s\S]*)\)$/.exec(e);
      if (!call) {
        const arg = /^os\.Args\[(\d)\]$/.exec(e);
        return arg ? [this.o.name].concat(this.o.args)[Number(arg[1])] : undefined;
      }
      const args = call[2].trim() ? split(call[2], ",").map((x) => this.val(x, v)) : [];
      switch (call[1]) {
        case "os.Getenv":
          return this.o.env[args[0]] || "";
        case "[]byte":
        case "string":
        case "strconv.Itoa":
        case "fmt.Sprint":
        case "html.EscapeString":
          return args.map(String).join("");
        case "fmt.Sprintf":
          return this.format(args);
        case "strings.ToUpper":
          return String(args[0]).toUpperCase();
        case "strings.ToLower":
          return String(args[0]).toLowerCase();
        case "len":
          return args[0] === undefined ? undefined : args[0].length;
        case "r.URL.Query().Get":
        case "r.FormValue": {
          const q = IG.util.query((req.path.split("?")[1] || "") + (call[1][2] === "F" ? `&${req.body || ""}` : ""));
          return (q.find(([k]) => k === args[0]) || [])[1] || "";
        }
        case "r.PathValue":
          return (v.path || {})[args[0]] || "";
      }
      return undefined;
    }
    format(/** @type {any[]} */ [f, ...args]) {
      let i = 0;
      return String(f).replace(/%([-+0#]*)(\d*)(?:\.(\d+))?([a-zA-Z%])/g, (m, flags, width, dec, verb) => {
        if (verb === "%") return "%";
        const v = args[i++];
        let s = v === undefined ? `%!${verb}(MISSING)` : verb === "q" ? JSON.stringify(v) : String(v);
        if (verb === "f" && typeof v === "number") s = v.toFixed(dec === "" || dec === undefined ? 6 : Number(dec));
        if (verb === "T") s = typeof v === "number" ? "int" : typeof v === "boolean" ? "bool" : "string";
        return flags.includes("-") ? s.padEnd(width) : s.padStart(width, flags.includes("0") ? "0" : " ");
      });
    }
    truth(text, v) {
      const or = split(text, " || ");
      if (or.length > 1) return or.some((x) => this.truth(x, v));
      const and = split(text, " && ");
      if (and.length > 1) return and.every((x) => this.truth(x, v));
      const m = /^([\s\S]+?) (==|!=|<=|>=|<|>) ([\s\S]+)$/.exec(text);
      if (!m) return this.val(text.replace(/^!/, ""), v) === !/^!/.test(text);
      if (/^(nil|err)$/.test(m[3]) || /^err/.test(m[1])) return m[2] === "=="; // nothing goes wrong here
      const [a, b] = [this.val(m[1], v), this.val(m[3], v)];
      if (a === undefined || b === undefined) return false;
      return { "==": a === b, "!=": a !== b, "<": a < b, ">": a > b, "<=": a <= b, ">=": a >= b }[m[2]];
    }
    /** Runs the lines of a body; true when the function is left. */
    run(body, v, at) {
      const flat = bare(body);
      let i = 0;
      while (i < body.length) {
        let end = i;
        let depth = 0;
        for (; end < flat.length && (depth || flat[end] !== "\n"); end++) {
          if (/[({[]/.test(flat[end])) depth++;
          else if (/[)}\]]/.test(flat[end])) depth--;
        }
        const line = body.slice(i, end).trim();
        const quiet = !flat.slice(i, end).trim();
        if (!quiet && this.step(line, v, at + i)) return true;
        i = end + 1;
      }
      return false;
    }
    step(line, v, at) {
      const { o } = this;
      const log = (t) => o.err(`${IG.strftime("%Y/%m/%d %T", o.now())} ${t.replace(/\n?$/, "\n")}`);
      const list = (t) => (t.trim() ? split(t, ",").map((x) => this.val(x, v)) : []);
      const odd = () => void this.odd.add(this.text.slice(0, at).split("\n").length);
      let m = /^if\s+(?:([^{;]*);\s*)?([^{]*?)\s*(\{[\s\S]*)$/.exec(line);
      if (m) {
        const served = /ListenAndServe/.test(m[1] || "") && this.step(m[1].replace(/^\w+ :?= /, ""), v, at);
        if (served) return true;
        if (m[1]) this.step(m[1], v, at);
        const close = closed(bare(m[3]), 0);
        const rest = m[3].slice(close).trim();
        if (this.truth(m[2], v)) return this.run(m[3].slice(1, close - 1), v, at + line.length - m[3].length + 1);
        const other = /^else\s*(if\b[\s\S]*|\{[\s\S]*\})$/.exec(rest);
        if (!other) return false;
        if (/^if/.test(other[1])) return this.step(other[1], v, at);
        return this.run(other[1].slice(1, -1), v, at + line.lastIndexOf(other[1]) + 1);
      }
      m = /^for\s+(\w+) := (?:range (\w+)|(\w+); \1 (<=?) (\w+); \1\+\+) \{([\s\S]*)\}$/.exec(line);
      if (m) {
        const from = m[3] ? this.val(m[3], v) : 0;
        const to = this.val(m[2] || m[5], v);
        for (let k = from; m[4] === "<=" ? k <= to : k < to; k++) {
          if (k - from > 1000) return true;
          v[m[1]] = k;
          if (this.run(m[6], v, at + line.indexOf(m[6]))) return true;
        }
        return false;
      }
      m = /^for (\w+), (\w+) := range \[\]\w+\{([^}]*)\} \{([\s\S]*)\}$/.exec(line);
      if (m) {
        const all = list(m[3]);
        for (let k = 0; k < all.length; k++) {
          Object.assign(v, { [m[1]]: k, [m[2]]: all[k] });
          if (this.run(m[4], v, at + line.indexOf(m[4]))) return true;
        }
        return false;
      }
      if (/^(return|os\.Exit\()/.test(line)) {
        const code = /^os\.Exit\((\d+)\)/.exec(line);
        if (code) this.code = Number(code[1]);
        return true;
      }
      if (/^(defer|go) /.test(line)) return false;
      m = /^(?:log\.Fatal\(|_ = |err :?= )?(?:(\w+)\.)?ListenAndServe\(([\s\S]*?)\)?\)$/.exec(line);
      if (m) {
        const addr = m[1] === "http" ? list(m[2])[0] : v[`${m[1]}.Addr`];
        this.addr = String(addr === undefined ? ":8080" : addr);
        return true;
      }
      m = /^(\w+) := &?http\.Server\{([\s\S]*)\}$/.exec(line);
      if (m) {
        const a = /Addr:\s*([^\n]*?),?\s*(?:\n|$)/.exec(m[2]) || /Addr:\s*([^,]+)/.exec(m[2]);
        if (a) v[`${m[1]}.Addr`] = this.val(a[1], v);
        return false;
      }
      if (/^\w+ := http\.NewServeMux\(\)$/.test(line)) return false;
      m = /^(?:\w+)\.HandleFunc\(("[^"]*"), ([\s\S]*)\)$/.exec(line);
      if (m) {
        const own1 = /^func\((\w+)[^)]*\) \{([\s\S]*)\}$/.exec(m[2]);
        const f = own1 ? { body: own1[2], at: at + line.indexOf(own1[2]) } : this.funcs[m[2]];
        if (!f) return odd();
        this.routes.push({ path: this.val(m[1], v), f, v });
        return false;
      }
      m = /^(fmt|log)\.(Println|Printf|Print|Fatal|Fatalf|Fatalln)\(([\s\S]*)\)$/.exec(line);
      if (m) {
        const args = list(m[3]);
        if (args.includes(undefined)) odd();
        const text = /f$/.test(m[2])
          ? this.format(args)
          : args.map((a) => (a === undefined ? "?" : String(a))).join(/ln$/.test(m[2]) ? " " : "") +
            (/ln$/.test(m[2]) ? "\n" : "");
        if (m[1] === "fmt") o.out(text);
        else log(text);
        if (/^Fatal/.test(m[2])) this.code = 1;
        return /^Fatal/.test(m[2]);
      }
      m = /^time\.Sleep\((?:(\d+) \* )?time\.(Second|Millisecond|Minute)\)$/.exec(line);
      if (m) return void o.sleep(Number(m[1] || 1) * { Second: 1000, Millisecond: 1, Minute: 60000 }[m[2]]);
      const { answer } = v;
      if (answer) {
        m = /^fmt\.Fprint(ln|f)?\(w, ([\s\S]*)\)$/.exec(line);
        if (m) {
          const args = list(m[2]);
          return void (answer.body +=
            m[1] === "f" ? this.format(args) : args.join(m[1] ? " " : "") + (m[1] ? "\n" : ""));
        }
        m = /^(?:_, _ = )?(?:w\.Write|io\.WriteString)\((?:w, )?([\s\S]*)\)$/.exec(line);
        if (m) return void (answer.body += this.val(m[1], v) || "");
        m = /^w\.WriteHeader\((?:http\.Status(\w+)|(\d+))\)$/.exec(line);
        if (m) return void (answer.status = Number(m[2] || Object.keys(REASON).find((k) => REASON[k] === m[1]) || 200));
        m = /^w\.Header\(\)\.(?:Set|Add)\(([\s\S]*)\)$/.exec(line);
        if (m) {
          const [k, x] = list(m[1]);
          return void (answer.headers[k] = String(x));
        }
        m = /^http\.Error\(w, ([\s\S]*), (?:http\.Status(\w+)|(\d+))\)$/.exec(line);
        if (m) {
          answer.body += `${this.val(m[1], v)}\n`;
          answer.status = Number(m[3] || Object.keys(REASON).find((k) => REASON[k] === m[2]) || 500);
          answer.headers["X-Content-Type-Options"] = "nosniff";
          return false;
        }
        m = /^json\.NewEncoder\(w\)\.Encode\(map\[string\]\w+(?:\{\})?\{([\s\S]*)\}\)$/.exec(line);
        if (m) {
          const all = split(m[1], ",")
            .filter(Boolean)
            .map((x) => x.split(/:\s*/))
            .map(([k, ...x]) => [this.val(k, v), this.val(x.join(": "), v)]);
          answer.body += `${JSON.stringify(Object.fromEntries(all.sort(([a], [b]) => (a < b ? -1 : 1))))}\n`;
          return false;
        }
      }
      m = /^(?:var |const )?(\w+)(?:, \w+)?(?: \w+)? :?= ([\s\S]*)$/.exec(line);
      if (m) {
        v[m[1]] = m[2] === "os.Hostname()" ? o.host : this.val(m[2], v);
        return v[m[1]] === undefined ? odd() : false;
      }
      m = /^(\w+)(\+\+|--)$/.exec(line);
      if (m) return void (v[m[1]] += m[2] === "++" ? 1 : -1);
      m = /^(\w+)\(([\s\S]*)\)$/.exec(line);
      if (m && this.funcs[m[1]]) {
        const f = this.funcs[m[1]];
        const args = list(m[2]);
        this.run(f.body, Object.assign({}, this.vars, Object.fromEntries(f.args.map((a, i) => [a, args[i]]))), f.at);
        return this.code !== undefined;
      }
      return odd();
    }
    /** The answer to a request, as net/http gives it. */
    serve(req, from) {
      const path = req.path.split("?")[0];
      const fits = this.routes
        .map((r) => {
          const [, method, pattern] = /^(?:([A-Z]+) )?(.*)$/.exec(r.path);
          const names = [];
          const re = pattern.replace(/\{\$\}$/, "").replace(/\{(\w+)\}/g, (m, n) => (names.push(n), "([^/]+)"));
          const open = /\/$/.test(pattern);
          const m = new RegExp(`^${re}${open ? "" : "$"}`).exec(path);
          return m && { r, method, size: pattern.length, path: Object.fromEntries(names.map((n, i) => [n, m[i + 1]])) };
        })
        .filter(Boolean)
        .sort((a, b) => b.size - a.size);
      const plain = { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" };
      if (!fits.length) return { status: 404, body: "404 page not found\n", headers: plain, server: "go" };
      const hit = fits.find(
        (f) => !f.method || f.method === req.method || (f.method === "GET" && req.method === "HEAD"),
      );
      if (!hit)
        return {
          status: 405,
          body: "Method Not Allowed\n",
          headers: Object.assign({ Allow: fits.map((f) => f.method).join(", ") }, plain),
          server: "go",
        };
      const answer = { status: 200, body: "", headers: {}, server: "go" };
      const v = Object.assign({}, this.vars, hit.r.v, {
        answer,
        req: Object.assign({}, req, { from }),
        path: hit.path,
      });
      this.run(hit.r.f.body, v, hit.r.f.at);
      if (!answer.headers["Content-Type"] && answer.body)
        answer.headers["Content-Type"] =
          /^\s*<(!doctype html|html|head|body|h1|div|p|a|b|table|title|style|script|br)\b/i.test(answer.body)
            ? "text/html; charset=utf-8"
            : "text/plain; charset=utf-8";
      return answer;
    }
  }

  /** Runs a program that "go build" has made. */
  IG.runGo = (path, argv, ctx) => {
    const sh = ctx.shell;
    const h = ctx.host;
    const made = JSON.parse(ctx.vfs.read(path).slice(HEAD.length));
    const state = { say: null };
    const p = new Program(Object.values(made.files).join("\n"), {
      env: ctx.env,
      args: argv.slice(1),
      name: argv[0],
      host: h.name,
      version: made.version,
      out: (t) => (state.say ? state.say(1, t) : ctx.out(t)),
      err: (t) => (state.say ? state.say(2, t) : ctx.err(t)),
      now: () => (state.say ? ctx.world.now() : sh.time()),
      sleep: (ms) => sh.pass(ms),
    });
    p.run((p.funcs.main || { body: "" }).body, Object.assign({}, p.vars), (p.funcs.main || { at: 0 }).at);
    const hint = () => {
      if (!p.odd.size) return;
      ctx.err(
        IG.t("ℹ このシミュレータの Go は、簡単な出力と Web サーバーだけに対応しています（読み飛ばした行: {0}）。\n", {
          0: [...p.odd].sort((a, b) => a - b).join(", "),
        }),
      );
      p.odd.clear();
    };
    hint();
    if (p.addr === undefined) return { stdout: "", code: p.code || 0 };
    const [, host, port] = /^(.*):(\d+)$/.exec(p.addr) || [];
    const net = h.net || h;
    const bad = !port
      ? `listen tcp: address ${p.addr}: ${/:/.test(p.addr) ? "unknown port" : "missing port in address"}`
      : net.sockets().some((s) => s.port === Number(port) && s.proto.startsWith("tcp"))
        ? `listen tcp ${p.addr}: bind: address already in use`
        : Number(port) < 1024 && !h.inside && sh.user !== "root"
          ? `listen tcp ${p.addr}: bind: permission denied`
          : null;
    if (bad) return fail(`${IG.strftime("%Y/%m/%d %T", sh.time())} ${bad}`);
    const no = IG.listen(ctx, {
      ports: [Number(port)],
      addr: host || "0.0.0.0",
      host: net,
      proc: VFS.base(path),
      make: ({ say }) => {
        state.say = say;
        return { at: h, serve: (req, from) => p.serve(req, from) };
      },
    });
    if (no) return no;
    if (sh.job && sh.job.log) sh.job.server = { procs: [[sh.user, argv.join(" ")]], stops: 2 };
    return { stdout: "", endless: !!sh.job };
  };

  /* ================================================================ go */
  const USAGE = `Go is a tool for managing Go source code.

Usage:

	go <command> [arguments]

The commands are:

	build       compile packages and dependencies
	env         print Go environment information
	fmt         gofmt (reformat) package sources
	get         add dependencies to current module and install them
	mod         module maintenance
	run         compile and run Go program
	test        test packages
	version     print Go version
	vet         report likely mistakes in packages

Use "go help <command>" for more information about a command.
`;
  C.go = (argv, ctx) => {
    const { vfs } = ctx;
    const h = ctx.host;
    const V = versionOf(h);
    const [verb, ...rest] = argv;
    const rootOf = () => {
      for (let d = ctx.cwd; ; d = VFS.parent(d)) {
        if (vfs.isFile(VFS.norm("go.mod", d))) return d;
        if (d === "/") return null;
      }
    };
    const root = rootOf();
    const mod = root ? vfs.read(VFS.norm("go.mod", root)) : "";
    const NOMOD = "go: go.mod file not found in current directory or any parent directory; see 'go help modules'";
    /** The sources that a command names: {files, title, name} or {bad}. */
    const sources = (args) => {
      const named = args.filter((a) => /\.go$/.test(a));
      if (!named.length && !root) return { bad: fail(NOMOD) };
      const dir = named.length ? ctx.cwd : ctx.resolve(args[0] || ".");
      const list = named.length
        ? named.map((n) => ctx.resolve(n))
        : (vfs.children(dir) || [])
            .filter((k) => /\.go$/.test(k.name) && !/_test\.go$/.test(k.name))
            .map((k) => k.path);
      if (!named.length && !vfs.isDir(dir)) return { bad: fail(`${args[0]}: directory not found`) };
      const gone = list.find((f) => !vfs.isFile(f));
      if (gone)
        return { bad: fail(`no required module provides package ${named[0]}; to add it:\n\tgo get ${named[0]}`) };
      if (!list.length) return { bad: fail(`no Go files in ${dir}`) };
      const files = Object.fromEntries(list.map((f) => [VFS.base(f), vfs.read(f)]));
      const inMod = (/^module\s+(\S+)/m.exec(mod) || [])[1] || "";
      const title = named.length ? "command-line-arguments" : inMod + (dir === root ? "" : dir.slice(root.length));
      const errors = errorsOf(files, mod);
      if (errors.length) return { bad: fail(`${errors.missing ? "" : `# ${title}\n`}${errors.join("\n")}`) };
      return { files, title, name: named.length ? VFS.base(named[0]).replace(/\.go$/, "") : title.split("/").pop() };
    };
    const make = (path, /** @type {any} */ { files }, strip) => {
      const code = Object.values(files).join("\n");
      const net = importsOf(code).some((x) => /^(net|os\/user)/.test(x.path));
      const gcc = ctx.shell.which("gcc");
      const size = (net ? 7.4e6 : 2.1e6) * (strip ? 0.68 : 1) + code.length;
      vfs.write(
        path,
        HEAD + JSON.stringify({ files, version: V, dynamic: net && !!gcc && ctx.env.CGO_ENABLED !== "0" }),
        { mode: 0o755, size: Math.round(size), owner: ctx.user, group: h.primaryGroup(ctx.user), mkdirs: true },
      );
    };
    switch (verb) {
      case undefined:
        return fail(USAGE, 2);
      case "help":
        return USAGE;
      case "version":
        return `go version go${V} linux/amd64\n`;
      case "env": {
        const all = {
          CGO_ENABLED: ctx.env.CGO_ENABLED || "1",
          GOARCH: "amd64",
          GOCACHE: `${ctx.shell.home()}/.cache/go-build`,
          GOMOD: root ? VFS.norm("go.mod", root) : "/dev/null",
          GOMODCACHE: `${ctx.env.GOPATH || `${ctx.shell.home()}/go`}/pkg/mod`,
          GOOS: "linux",
          GOPATH: ctx.env.GOPATH || `${ctx.shell.home()}/go`,
          GOPROXY: "https://proxy.golang.org,direct",
          GOROOT: h.inside ? "/usr/local/go" : "/usr/lib/go-1.18",
          GOTOOLCHAIN: ctx.env.GOTOOLCHAIN || "auto",
          GOVERSION: `go${V}`,
        };
        const names = rest.filter((a) => !/^-/.test(a));
        if (names.length) return `${names.map((n) => all[n] || "").join("\n")}\n`;
        return `${Object.entries(all)
          .map(([k, x]) => `${k}='${x}'`)
          .join("\n")}\n`;
      }
      case "mod": {
        const [what, name] = rest;
        if (what === "init") {
          if (vfs.isFile(ctx.resolve("go.mod"))) return fail(`go: ${ctx.resolve("go.mod")} already exists`);
          if (!name)
            return fail(
              `go: cannot determine module path for source directory ${ctx.cwd} (outside GOPATH, module path must be specified)\n\nExample usage:\n\t'go mod init example.com/m' to initialize a v0 or v1 module\n\t'go mod init example.com/m/v2' to initialize a v2 module\n\nRun 'go help mod init' for more information.`,
            );
          vfs.write(ctx.resolve("go.mod"), `module ${name}\n\ngo ${V}\n`, {
            owner: ctx.user,
            group: h.primaryGroup(ctx.user),
          });
          const any = vfs.children(ctx.cwd).some((k) => /\.go$/.test(k.name));
          return fail(
            `go: creating new go.mod: module ${name}${any ? "\ngo: to add module requirements and sums:\n\tgo mod tidy" : ""}`,
            0,
          );
        }
        if (!root) return fail(NOMOD);
        if (what === "download")
          return /^\s*(require|\t\S+ v\d)/m.test(mod) ? "" : fail("go: no module dependencies to download", 0);
        if (/^(tidy|verify|vendor)$/.test(what || "")) return what === "verify" ? "all modules verified\n" : "";
        return fail(`go mod ${what}: unknown command\nRun 'go help mod' for usage.`, 2);
      }
      case "build":
      case "install":
      case "run": {
        let o = null;
        let strip = false;
        let i = 0;
        for (; i < rest.length && /^-/.test(rest[i]); i++) {
          const [name, given] = rest[i].replace(/^--?/, "").split(/=(.*)/s);
          const wants = /^(o|ldflags|gcflags|tags|mod|p|buildmode)$/.test(name) && given === undefined;
          const value = wants ? rest[++i] : given;
          if (name === "o") o = value;
          if (name === "ldflags") strip = /-s\b/.test(value || "");
        }
        const args = rest.slice(i);
        if (verb === "run" && !args.length) return fail("go: no go files listed");
        const s = sources(verb === "run" && !/\.go$/.test(args[0]) ? args.slice(0, 1) : args);
        if (s.bad) return s.bad;
        if (verb === "run") {
          const path = `/tmp/go-build${IG.util.hash(s.title) % 1e9}/b001/exe/${s.name}`;
          make(path, s, false);
          const own1 = args.filter((a) => !/\.go$/.test(a)).slice(/\.go$/.test(args[0]) ? 0 : 1);
          const r = IG.runGo(path, [path, ...own1], ctx);
          if (r.code) ctx.err(`exit status ${r.code}\n`);
          return r.code ? Object.assign(r, { code: 1 }) : r;
        }
        const to =
          verb === "install"
            ? `${ctx.env.GOPATH || `${ctx.shell.home()}/go`}/bin/${s.name}`
            : o === null
              ? ctx.resolve(s.name)
              : vfs.isDir(ctx.resolve(o)) || /\/$/.test(o)
                ? VFS.norm(s.name, ctx.resolve(o))
                : ctx.resolve(o);
        const up = VFS.parent(to);
        if (vfs.isDir(up) && !ctx.shell.canWrite(to))
          return fail(`go: writing output: open ${o || s.name}: permission denied`);
        make(to, s, strip);
        return "";
      }
      case "test": {
        const s = sources(rest.filter((a) => !/^-/.test(a) && a !== "./..."));
        return s.bad || `?   \t${s.title}\t[no test files]\n`;
      }
      case "vet":
      case "fmt": {
        if (!root) return fail(NOMOD);
        const s = verb === "vet" ? sources(rest.filter((a) => a !== "./...")) : {};
        return s.bad || "";
      }
      case "get":
        return root
          ? fail(IG.t("ℹ {0} の実行はこのシミュレータでは未対応です。\n", { 0: `go ${verb}` }))
          : fail(
              "go: go.mod file not found in current directory or any parent directory.\n\t'go get' is no longer supported outside a module.\n\tTo build and install a command, use 'go install' with a version,\n\tlike 'go install example.com/cmd@latest'\n\tFor more information, see https://golang.org/doc/go-get-install-deprecation\n\tor run 'go help get' or 'go help install'.",
            );
    }
    return fail(`go ${verb}: unknown command\nRun 'go help' for usage.`, 2);
  };
  C.gofmt = (argv, ctx) => {
    const files = argv.filter((a) => !/^-/.test(a));
    const gone = files.find((f) => !ctx.vfs.isFile(ctx.resolve(f)));
    if (gone) return fail(`lstat ${gone}: no such file or directory`, 2);
    return argv.some((a) => /^-[lwd]/.test(a)) ? "" : files.map((f) => ctx.vfs.read(ctx.resolve(f))).join("");
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
