/* ls, dir and vdir of the GNU coreutils 8.32: how names are quoted, put in columns and coloured. BusyBox has fewer options
 * and columns of one width. */
(function (IG) {
  "use strict";
  const C = IG.commands;
  const { VFS } = IG;
  const OPTIONS = "abcdfghiklmnopqrstuvw:xABCDFGHI:LNQRST:UXZ1";
  const LONG = { "all": "a", "almost-all": "A", "author": "", "block-size": ":", "classify": "F", "color": "?", "context": "Z", "dereference": "L", "dereference-command-line": "H", "dereference-command-line-symlink-to-dir": "", "directory": "d", "dired": "D", "escape": "b", "file-type": "", "format": ":", "full-time": "", "group-directories-first": "", "hide": ":", "hide-control-chars": "q", "human-readable": "h", "hyperlink": "?", "ignore": "I", "ignore-backups": "B", "indicator-style": ":", "inode": "i", "kibibytes": "k", "literal": "N", "no-group": "G", "numeric-uid-gid": "n", "quote-name": "Q", "quoting-style": ":", "recursive": "R", "reverse": "r", "show-control-chars": "", "si": "", "size": "s", "sort": ":", "tabsize": "T", "time": ":", "time-style": ":", "width": "w" }; // prettier-ignore
  const WORDS = {
    "color": [["always", "yes", "force"], ["never", "no", "none"], ["auto", "tty", "if-tty"]], // prettier-ignore
    "sort": [["none"], ["time"], ["size"], ["extension"], ["version"]],
    "format": [["verbose", "long"], ["commas"], ["horizontal", "across"], ["vertical"], ["single-column"]],
    "quoting-style": [["literal"], ["shell"], ["shell-always"], ["shell-escape"], ["shell-escape-always"], ["c"], ["c-maybe"], ["escape"], ["locale"], ["clocale"]], // prettier-ignore
    "indicator-style": [["none"], ["slash"], ["file-type"], ["classify"]],
    "time": [
      ["atime", "access", "use"],
      ["ctime", "status"],
      ["birth", "creation"],
    ],
  };
  const COLOURS = { di: "01;34", ln: "01;36", pi: "33", so: "01;35", bd: "01;33", cd: "01;33", or: "", mi: "", su: "37;41", sg: "30;43", tw: "30;42", ow: "34;42", st: "37;44", ex: "01;32" }; // prettier-ignore

  /** The control characters of a name, as C writes them. */
  const escaped = (ch) => ({ "\n": "\\n", "\t": "\\t", "\r": "\\r", "\x07": "\\a", "\b": "\\b", "\f": "\\f", "\v": "\\v" })[ch] || `\\${ch.charCodeAt(0).toString(8).padStart(3, "0")}`; // prettier-ignore
  const odd = /[\x00-\x1f\x7f]/;
  /** Has this name to be quoted for a shell? */
  const needs = (name) => !name || /[\s!"$&'()*;<=>?[\\^`|\x00-\x1f\x7f]/.test(name) || /^[#~]/.test(name) || /^[{}]$/.test(name); // prettier-ignore
  /** A name as the shell would read it back. always: quotes also where none are needed */
  function quoted(name, always = false) {
    if (!always && !needs(name)) return name;
    if (name.includes("'") && /^[\w\s'%+,./:@{}\]-]*$/.test(name) && !odd.test(name)) return `"${name}"`;
    let s = "";
    let open = true;
    for (const ch of name) {
      if (odd.test(ch)) {
        s += `${open ? "'" : ""}${open ? "$'" : ""}${escaped(ch)}`;
        open = false;
        continue;
      }
      if (!open) s += "''";
      open = true;
      s += ch === "'" ? "'\\''" : ch;
    }
    return `'${s}'`.replace(/^''(?=\$')/, "''");
  }
  /** The name of a file in a message ("cat: 'a b': No such file or directory"). */
  IG.quotef = (name) => quoted(name);
  /** The same with quotes in any case ("cp: cannot stat 'x'"). */
  IG.quoteaf = (name) => quoted(name, true);
  /** What somebody has typed, in a message: ‘x’ */
  IG.quote = (text) => `‘${String(text).replace(/[\x00-\x1f\x7f\\’]/g, (c) => (c >= " " && c !== "\x7f" ? `\\${c}` : { "\t": "\\t", "\n": "\\n", "\r": "\\r" }[c] || `\\${c.charCodeAt(0).toString(8).padStart(3, "0")}`))}’`; // prettier-ignore

  // the cells that a text takes on the terminal: letters of Japanese, Chinese and Korean take two
  const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|[\ud83c-\ud83e][\udc00-\udfff]/; // prettier-ignore
  const cells = (s) => (/^[\x20-\x7e]*$/.test(s) ? s.length : [...s].reduce((n, c) => n + (WIDE.test(c) ? 2 : 1), 0));
  /* The names in as many columns as fit (names: [{text, width}]). across: from left to right; even: every column as wide
   * as the longest name (BusyBox). */
  function columns(names, width, { across = false, even = false } = {}) {
    const count = names.length;
    if (!count) return "";
    let cols = 1;
    let rows = count;
    let wide = [0];
    if (even) {
      const widest = Math.max(...names.map((n) => n.width)) + 2;
      cols = Math.max(1, Math.floor(width / widest));
      wide = new Array(cols).fill(widest);
    } else
      for (cols = Math.min(count, Math.ceil(width / 3) || 1); cols > 1; cols--) {
        rows = Math.ceil(count / cols);
        wide = new Array(cols).fill(3);
        names.forEach((n, i) => {
          const c = across ? i % cols : Math.floor(i / rows);
          wide[c] = Math.max(wide[c], n.width + (c === cols - 1 ? 0 : 2));
        });
        if (wide.reduce((a, b) => a + b, 0) < width) break;
      }
    rows = Math.ceil(count / cols);
    let out = "";
    for (let r = 0; r < rows; r++) {
      const row = [];
      for (let c = 0; c < cols; c++) {
        const i = across ? r * cols + c : c * rows + r;
        if (i < count) row.push([names[i], wide[c]]);
      }
      out += `${row.map(([n, w], c) => n.text + (c < row.length - 1 ? " ".repeat(Math.max(0, w - n.width)) : "")).join("")}\n`;
    }
    return out;
  }
  IG.inColumns = (words, width) => columns(words.map((text) => ({ text, width: cells(text) })), width); // prettier-ignore

  /** How names are ordered where this language is set: letter by letter for C, else as in a dictionary. */
  IG.nameOrder = (env) => {
    const lang = env.LC_ALL || env.LC_COLLATE || env.LANG || "C";
    const plain = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    if (/^(C|POSIX)(\.|$)/i.test(lang)) return plain;
    const key = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    // letters first; when they are all the same, small ones before capital ones
    return (a, b) => plain(key(a), key(b)) || plain(a.toLowerCase(), b.toLowerCase()) || plain(b, a);
  };
  /** 1.5K: rounded up, one digit after the point below 10. */
  const human = (n, base = 1024) => {
    const units = base === 1024 ? ["", "K", "M", "G", "T", "P"] : ["", "k", "M", "G", "T", "P"];
    let i = 0;
    while (n >= base && i < 5) {
      n /= base;
      i++;
    }
    if (!i) return String(n);
    const tenth = Math.ceil(n * 10 - 1e-9) / 10;
    return `${tenth < 10 ? tenth.toFixed(1) : Math.ceil(n - 1e-9)}${units[i]}`;
  };
  /** --block-size=M: [bytes, the letter that is shown]
   * @returns {[number, string] | null} */
  const blockSize = (text) => {
    const m = /^(\d*)([kKMGTPE]?)(iB|B)?$/.exec(text || "");
    if (!m || (!m[1] && !m[2])) return null;
    const power = m[2] ? "KMGTPE".indexOf(m[2].toUpperCase()) + 1 : 0;
    return [Number(m[1] || 1) * (m[3] === "B" ? 1000 : 1024) ** power, m[1] ? "" : m[2] + (m[3] || "")];
  };

  IG.ceilSize = human;
  IG.blockSize = blockSize;
  IG.cells = cells;

  function ls(argv, ctx) {
    const busy = !!(ctx.inside && ctx.inside.system.applets);
    const { f, pos, said, bad } = IG.getopt(argv, OPTIONS, LONG);
    const { name: cmd, vfs: fs, host: h, user } = ctx;
    if (bad) return ctx.err(`${cmd}: ${bad}\nTry '${cmd} --help' for more information.\n`) || end(2);
    const env = ctx.env;
    const now = ctx.world.now();
    const zone = IG.zoneFor(ctx, now);
    const term = !!(ctx.io.fd && ctx.io.fd[1] && ctx.io.fd[1].term);
    let code = 0;
    const err = (text, how = 2) => {
      ctx.err(`${cmd}: ${text}\n`);
      code = Math.max(code, how);
      return end(code);
    };
    /* ---------------- what is asked for */
    for (const [key, all] of Object.entries(WORDS)) {
      const v = f[key];
      if (v === undefined || v === true || (key === "color" && v === "")) continue;
      const hits = all.filter((words) => words.some((w) => w.startsWith(v)));
      if (hits.length === 1 || all.flat().includes(v)) continue;
      const shown = key === "time" ? all.slice(0, 3) : all;
      ctx.err(`${cmd}: invalid argument ‘${v}’ for ‘--${key}’\nValid arguments are:\n${shown.map((w) => `  - ${w.map((x) => `‘${x}’`).join(", ")}\n`).join("")}Try '${cmd} --help' for more information.\n`); // prettier-ignore
      return end(1);
    }
    let format = cmd === "vdir" ? "long" : cmd === "dir" ? "many" : term ? "many" : "one";
    let quoting = cmd === "ls" ? (term && !busy ? "shell-escape" : "literal") : "escape";
    if (env.QUOTING_STYLE) quoting = env.QUOTING_STYLE;
    let mark = "none"; // -F, -p, --file-type
    let sort = "name";
    let hides = term && cmd === "ls"; // control characters as ?
    let size = 1; // --block-size
    let letter = "";
    let scale = 0; // 1024 or 1000 for -h and --si
    /** @type {[number, string]} */
    let blocks = [1024, ""]; // for -s and the total
    let style = env.TIME_STYLE || "locale";
    const ignored = [];
    for (const [k, v] of said) {
      if ("lgno".includes(k)) format = "long";
      else if (k === "full-time") [format, style] = ["long", "full-iso"];
      else if (k === "1") format = format === "long" ? format : "one";
      else if (k === "C") format = "many";
      else if (k === "x") format = "across";
      else if (k === "m") format = "commas";
      else if (k === "format")
        format = { v: "long", l: "long", c: "commas", h: "across", a: "across", s: "one" }[v === "vertical" ? "" : v[0]] || "many"; // prettier-ignore
      else if (k === "Q") quoting = "c";
      else if (k === "N") quoting = "literal";
      else if (k === "b") quoting = "escape";
      else if (k === "quoting-style") quoting = v;
      else if (k === "q") hides = true;
      else if (k === "show-control-chars") hides = false;
      else if (k === "F") mark = "classify";
      else if (k === "p") mark = "slash";
      else if (k === "file-type") mark = "file-type";
      else if (k === "indicator-style") mark = v;
      else if (k === "S") sort = "size";
      else if (k === "t") sort = "time";
      else if (k === "X") sort = "extension";
      else if (k === "v") sort = "version";
      else if (k === "U") sort = "none";
      else if (k === "sort") sort = v;
      else if (k === "h") [scale, blocks] = [1024, [0, ""]];
      else if (k === "si") [scale, blocks] = [1000, [0, ""]];
      else if (k === "k") [blocks, scale] = [[1024, ""], 0];
      else if (k === "block-size") {
        const b = blockSize(v);
        if (!b && !/^(human-readable|si)$/.test(v)) return err(`invalid --block-size argument '${v}'`);
        if (b) {
          size = Number(b[0]);
          letter = String(b[1]);
          scale = 0;
          blocks = [size, letter];
        } else [scale, blocks] = [v === "si" ? 1000 : 1024, [0, ""]];
      } else if (k === "I" || k === "hide") ignored.push([IG.bash.globRe(v), k === "hide"]);
      else if (k === "B") ignored.push([/~$/, false]);
      else if (k === "time-style") style = v;
      else if (k === "f") [f.a, sort] = [1, "none"];
    }
    if (/^posix-/.test(style)) style = /^(C|POSIX)?$/.test(env.LC_ALL || env.LC_TIME || env.LANG || "") ? "locale" : style.slice(6); // prettier-ignore
    if (format === "long" && !/^(\+|(full-|long-)?iso$|locale$)/.test(style)) {
      ctx.err(`${cmd}: invalid argument ‘${style}’ for ‘time style’\nValid arguments are:\n  - [posix-]full-iso\n  - [posix-]long-iso\n  - [posix-]iso\n  - [posix-]locale\n  - +FORMAT (e.g., +%H:%M) for a 'date'-style format\nTry '${cmd} --help' for more information.\n`); // prettier-ignore
      return end(2);
    }
    if ((f.c || f.u || f.time) && format !== "long" && sort === "name") sort = "time";
    if (f.w !== undefined && !/^\d+$/.test(f.w)) return err(`invalid line width: ‘${f.w}’`);
    const width = f.w !== undefined ? Number(f.w) || Infinity : Number(env.COLUMNS) || (term ? ctx.shell.columns : 80);
    const all = !!f.a;
    const shows = (name) => {
      if (name.startsWith(".") && !all && !f.A) return false;
      return !ignored.some(([re, soft]) => !(soft && (all || f.A)) && re.test(name));
    };
    const quote = (name) => {
      if (/^shell-escape/.test(quoting)) return quoted(name, quoting === "shell-escape-always");
      const text = hides ? name.replace(new RegExp(odd, "g"), "?") : name;
      if (quoting === "literal") return text;
      if (quoting === "escape") return name.replace(/[\\ ]/g, "\\$&").replace(new RegExp(odd, "g"), escaped);
      const c = name.replace(/[\\"]/g, "\\$&").replace(new RegExp(odd, "g"), escaped);
      if (quoting === "c") return `"${c}"`;
      if (quoting === "c-maybe") return c === name ? name : `"${c}"`;
      if (quoting === "locale" || quoting === "clocale") return `‘${c.replace(/\\"/g, '"')}’`;
      const always = quoting === "shell-always"; // shell, shell-always: control characters stay as they are
      if (!always && !needs(text)) return text;
      return text.includes("'") && !/["$`\\]/.test(text) ? `"${text}"` : `'${text.replace(/'/g, "'\\''")}'`;
    };
    /* ---------------- colours */
    const when = f.color === undefined ? "never" : f.color === true || f.color === "" ? "always" : f.color;
    let colour = /^(a[lu]?w|always|y|f)/.test(when) || (/^(au|t|i)/.test(when) && term);
    if (!env.LS_COLORS && !env.COLORTERM && /^(dumb)?$/.test(env.TERM || "") && !busy) colour = false;
    const table = { ...COLOURS };
    const ends = [];
    for (const one of (env.LS_COLORS || "").split(":")) {
      const [key, v] = one.split("=");
      if (key.startsWith("*")) ends.unshift([key.slice(1), v]);
      else if (key) table[key] = v;
    }
    let begun = false;
    /** Shows a text. Before the first colour of all comes the code that takes colours away. */
    const say = (text) => {
      const at = begun ? -1 : text.indexOf("\x1b[");
      if (at >= 0) begun = true;
      ctx.out(at < 0 ? text : `${text.slice(0, at)}\x1b[0m${text.slice(at)}`);
    };
    const paint = (e, text) => {
      if (!colour) return text;
      const n = e.node;
      const target = n.type === "l" ? fs.node(e.path) : null;
      let c = "";
      if (n.type === "l") c = !target && table.or ? table.or : table.ln === "target" ? "" : table.ln;
      else if (n.type === "d")
        c = (n.mode & 0o1002) === 0o1002 ? table.tw : n.mode & 0o2 ? table.ow : n.mode & 0o1000 ? table.st : table.di; // prettier-ignore
      else if (n.fifo) c = table.pi;
      else if (n.dev) c = IG.modeStr(n)[0] === "b" ? table.bd : table.cd;
      else if (n.mode & 0o4000) c = table.su;
      else if (n.mode & 0o2000) c = table.sg;
      else if (n.mode & 0o111) c = table.ex;
      if (!c && n.type === "f" && !n.dev && !n.fifo) c = (ends.find(([end]) => e.name.toLowerCase().endsWith(end)) || [])[1] || ""; // prettier-ignore
      if (!c || c === "0" || c === "00") return text;
      return `\x1b[${c}m${text}\x1b[0m`;
    };
    /* ---------------- one entry: {name, path, node} */
    const node = (path, top) => {
      const n = fs.lnode(path);
      if (!n || n.type !== "l" || !(f.L || (top && f.H))) return n;
      return fs.node(path) || (f.L ? null : n);
    };
    const sign = (n) => {
      if (mark === "none") return "";
      if (n.type === "d") return "/";
      if (mark === "slash") return "";
      if (n.type === "l") return "@";
      if (n.fifo) return "|";
      return mark === "classify" && !n.dev && n.mode & 0o111 ? "*" : "";
    };
    const kib = (n) => fs.blocks(n);
    const inBlocks = (k) =>
      blocks[0] ? `${Math.ceil((k * 1024) / blocks[0])}${k ? blocks[1] : ""}` : human(k * 1024, scale);
    const long = format === "long";
    const time = (n) => (f.c || /^(c|s)/.test(f.time || "") ? n.ctime || n.mtime : n.mtime);
    const clock = (n) => {
      const t = time(n);
      if (style === "full-iso") return IG.strftime("%F %T.%N %z", t, zone);
      if (style === "long-iso") return IG.strftime("%F %R", t, zone);
      if (style.startsWith("+")) return IG.strftime(style.slice(1), t, zone);
      const recent = now - t < 15778476e3 && t <= now + 3600e3; // half a year
      if (style === "iso") return IG.strftime(recent ? "%m-%d %R" : "%F ", t, zone);
      return IG.strftime(recent ? "%b %e %R" : "%b %e  %Y", t, zone);
    };
    const idOf = (of, name) => String((of[name] ? (of[name].uid ?? of[name].gid) : name) ?? name);
    const seOn = !!f.Z && IG.selinux && IG.selinux.on(h);
    const label = (e) => (seOn ? IG.selinux.label(h, e.path) : "?");
    /** What stands in the columns before the name. */
    const parts = (e) => {
      const n = e.node;
      const bytes = n.type === "d" ? 4096 : fs.fileSize(n);
      const links = n.type === "d" ? 2 + fs.children(e.path).filter((c) => c.dir).length : fs.names(n);
      return {
        ino: String(IG.inode(n, e.path)),
        blk: inBlocks(kib(n)),
        mode: IG.modeStr(n) + (n.acl || n.dacl ? "+" : ""),
        links: String(links),
        user: f.n ? idOf(h.users, n.owner) : n.owner,
        group: f.n ? idOf(h.groups, n.group) : n.group,
        label: f.Z ? label(e) : "",
        size: n.rdev ? n.rdev : scale ? human(bytes, scale) : size > 1 || letter ? `${Math.ceil(bytes / size)}${letter}` : String(bytes), // prettier-ignore
        time: clock(n),
      };
    };
    const order = IG.nameOrder(env);
    const compare = {
      none: () => 0,
      size: (a, b) => fs.fileSize(b.node) - fs.fileSize(a.node),
      time: (a, b) => time(b.node) - time(a.node),
      extension: (a, b) => order(/\.[^.]*$/.exec(a.name)?.[0] || "", /\.[^.]*$/.exec(b.name)?.[0] || ""),
      version: (a, b) =>
        a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "variant", caseFirst: "upper" }),
      name: () => 0,
    }[Object.keys({ none: 1, size: 1, time: 1, extension: 1, version: 1, name: 1 }).find((x) => x.startsWith(sort))];
    const sorted = (list) => {
      const s = list.slice();
      if (!"none".startsWith(sort)) s.sort((a, b) => compare(a, b) || order(a.name, b.name));
      if (f.r) s.reverse();
      const dir = (e) => e.node.type === "d" || (e.node.type === "l" && fs.isDir(e.path));
      return f["group-directories-first"] ? s.filter(dir).concat(s.filter((e) => !dir(e))) : s;
    };
    /** beside: folders that are shown later but count for the width of the columns */
    const show = (list, beside = []) => {
      if (!list.length) return;
      const names = list.map((e) => quote(e.name));
      const pads = /^(shell|shell-escape|c-maybe)$/.test(quoting) && (long || (/^(many|across)$/.test(format) && width !== Infinity)) && list.concat(beside).some((e) => quote(e.name) !== e.name && /^['"$]/.test(quote(e.name))); // prettier-ignore
      const pad = (i) => (pads && !/^['"$]/.test(names[i]) ? " " : "");
      if (long) {
        const rows = list.map(parts);
        const wide = rows.concat(beside.map(parts));
        const w = {};
        for (const k of Object.keys(rows[0])) w[k] = Math.max(...wide.map((r) => r[k].length));
        list.forEach((e, i) => {
          const r = rows[i];
          const cols = [];
          if (f.i) cols.push(r.ino.padStart(w.ino));
          if (f.s) cols.push(r.blk.padStart(w.blk));
          cols.push(r.mode.padEnd(w.mode), r.links.padStart(w.links));
          if (!f.g) cols.push(r.user.padEnd(w.user));
          if (!f.o && !f.G) cols.push(r.group.padEnd(w.group));
          if (f.author !== undefined) cols.push(r.user.padEnd(w.user));
          if (f.Z) cols.push(r.label.padEnd(w.label));
          cols.push(r.size.padStart(w.size), r.time);
          const link = e.node.type === "l";
          const to = link && fs.node(e.path);
          const target = link ? ` -> ${paintTarget(e, to)}${to ? sign(to) : ""}` : sign(e.node);
          say(`${cols.join(" ")} ${pad(i)}${paint(e, names[i])}${target}\n`);
        });
        return;
      }
      const infos = f.i || f.s || f.Z ? list.map(parts) : null;
      const most = (k) => (format === "commas" ? 0 : Math.max(...infos.map((r) => r[k].length)));
      const cols = list.map((e, i) => {
        let before = "";
        if (f.i) before += `${infos[i].ino.padStart(most("ino"))} `;
        if (f.s) before += `${infos[i].blk.padStart(most("blk"))} `;
        if (f.Z) before += `${infos[i].label.padStart(most("label"))} `;
        before += pad(i);
        const after = sign(e.node);
        return { text: before + paint(e, names[i]) + after, width: cells(before + names[i] + after) };
      });
      if (format === "one" || (busy && !term)) say(cols.map((c) => `${c.text}\n`).join(""));
      else if (format === "commas") {
        let text = "";
        let at = 0;
        cols.forEach((c, i) => {
          if (i) {
            const fits = at + c.width + 2 < width;
            text += fits ? ", " : ",\n";
            at = fits ? at + 2 : 0;
          }
          text += c.text;
          at += c.width;
        });
        say(`${text}\n`);
      } else say(columns(cols, width, { across: format === "across", even: busy }));
    };
    const paintTarget = (e, to) => {
      const text = quote(e.node.target);
      return to && colour && ends.length + (env.LS_COLORS ? 1 : 0) ? paint({ name: e.node.target, path: fs.real(e.path), node: to }, text) : text; // prettier-ignore
    };
    /* ---------------- the files, then the folders */
    const files = [];
    const dirs = [];
    for (const name of pos.length ? pos : ["."]) {
      const path = ctx.resolve(name);
      const slash = /\/$/.test(name) && fs.exists(path);
      const missing = !name || !h.traversable(user, path) || !fs.lexists(path) || (f.L && !fs.exists(path)) || (slash && !fs.isDir(path)); // prettier-ignore
      if (missing) {
        err(`cannot access ${quoted(name, true)}: ${name && !h.traversable(user, path) ? "Permission denied" : name && slash ? "Not a directory" : "No such file or directory"}`); // prettier-ignore
        continue;
      }
      const n = slash ? fs.node(path) : node(path, true);
      const link = n.type === "l" && fs.isDir(path);
      const folder = !f.d && (n.type === "d" || (link && !long && mark !== "classify"));
      (folder ? dirs : files).push({ name, path, node: folder ? fs.node(path) : n });
    }
    show(sorted(files), dirs);
    const heads = (pos.length > 1 || f.R) && (files.length + dirs.length > 1 || f.R || pos.length > 1);
    let first = !files.length;
    const folder = (path, shown, top) => {
      const n = fs.node(path);
      if (!h.allowed(user, n, "r") || !h.traversable(user, `${path}/x`)) {
        err(`cannot open directory ${quoted(shown, true)}: Permission denied`, top ? 2 : 1);
        return;
      }
      let kids = fs.children(path).filter((c) => shows(c.name)).map((c) => ({ name: c.name, path: c.path, node: node(c.path, false) || c.node })); // prettier-ignore
      if (all) kids = [{ name: ".", path, node: n }, { name: "..", path: VFS.parent(path), node: fs.node(VFS.parent(path)) }].concat(kids).filter((e) => !ignored.some(([re, soft]) => !soft && re.test(e.name))); // prettier-ignore
      kids = sorted(kids);
      if (heads) ctx.out(`${first ? "" : "\n"}${quote(shown)}:\n`);
      first = false;
      if (long || f.s) ctx.out(`total ${inBlocks(kids.reduce((sum, k) => sum + kib(k.node), 0))}\n`);
      show(kids);
      if (!f.R) return;
      for (const k of kids) if (k.node.type === "d" && k.name !== "." && k.name !== "..") folder(k.path, `${shown.replace(/\/$/, "")}/${k.name}`, false); // prettier-ignore
    };
    for (const d of sorted(dirs)) folder(d.path, d.name, true);
    return end(code);
  }
  const end = (code) => ({ stdout: "", stderr: "", code });
  C.ls = ls;
  C.dir = ls;
  C.vdir = ls;
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
