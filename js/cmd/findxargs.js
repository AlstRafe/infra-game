/* find and xargs of the GNU findutils 4.8.0. Both start other programs: those run one after the other in the shell
 * (shell.launch), with nothing to read, as the real ones do it. */
(function (IG) {
  "use strict";
  const C = IG.commands;
  const { VFS } = IG;
  const done = (code) => ({ stdout: "", stderr: "", code });
  const typed = (ctx) => !!(ctx.io.stdin && ctx.io.stdin.tty);
  const nothing = (ctx) => Object.assign({}, ctx.io, { stdin: IG.bash.mkIn("") });
  /** The signal that ended a program, or 0. */
  const signal = (code) => (code > 128 && code < 160 ? code - 128 : 0);

  /* ================================================================ xargs */
  const XARGS = { "null": "0", "arg-file": "a", "delimiter": "d", "eof": "E?", "replace": "I?", "max-lines": "L?", "max-args": "n", "open-tty": "o", "interactive": "p", "no-run-if-empty": "r", "max-chars": "s", "show-limits": "", "verbose": "t", "exit": "x", "max-procs": "P", "process-slot-var": ":" }; // prettier-ignore
  const XARGS_HELP = `Usage: xargs [OPTION]... COMMAND [INITIAL-ARGS]...
Run COMMAND with arguments INITIAL-ARGS and more arguments read from input.

Mandatory and optional arguments to long options are also
mandatory or optional for the corresponding short option.
  -0, --null                   items are separated by a null, not whitespace;
                                 disables quote and backslash processing and
                                 logical EOF processing
  -a, --arg-file=FILE          read arguments from FILE, not standard input
  -d, --delimiter=CHARACTER    items in input stream are separated by CHARACTER,
                                 not by whitespace; disables quote and backslash
                                 processing and logical EOF processing
  -E END                       set logical EOF string; if END occurs as a line
                                 of input, the rest of the input is ignored
                                 (ignored if -0 or -d was specified)
  -e, --eof[=END]              equivalent to -E END if END is specified;
                                 otherwise, there is no end-of-file string
  -I R                         same as --replace=R
  -i, --replace[=R]            replace R in INITIAL-ARGS with names read
                                 from standard input, split at newlines;
                                 if R is unspecified, assume {}
  -L, --max-lines=MAX-LINES    use at most MAX-LINES non-blank input lines per
                                 command line
  -l[MAX-LINES]                similar to -L but defaults to at most one non-
                                 blank input line if MAX-LINES is not specified
  -n, --max-args=MAX-ARGS      use at most MAX-ARGS arguments per command line
  -o, --open-tty               Reopen stdin as /dev/tty in the child process
                                 before executing the command; useful to run an
                                 interactive application.
  -P, --max-procs=MAX-PROCS    run at most MAX-PROCS processes at a time
  -p, --interactive            prompt before running commands
      --process-slot-var=VAR   set environment variable VAR in child processes
  -r, --no-run-if-empty        if there are no arguments, then do not run COMMAND;
                                 if this option is not given, COMMAND will be
                                 run at least once
  -s, --max-chars=MAX-CHARS    limit length of command line to MAX-CHARS
      --show-limits            show limits on command-line length
  -t, --verbose                print commands before executing them
  -x, --exit                   exit if the size (see -s) is exceeded
      --help                   display this help and exit
      --version                output version information and exit

Please see also the documentation at https://www.gnu.org/software/findutils/.
You can report (and track progress on fixing) bugs in the "xargs"
program via the GNU findutils bug-reporting page at
https://savannah.gnu.org/bugs/?group=findutils or, if
you have no web access, by sending email to <bug-findutils@gnu.org>.
`;
  const VERSION = (name, by) =>
    `${name} (GNU findutils) 4.8.0\nCopyright (C) 2021 Free Software Foundation, Inc.\nLicense GPLv3+: GNU GPL version 3 or later <https://gnu.org/licenses/gpl.html>.\nThis is free software: you are free to change and redistribute it.\nThere is NO WARRANTY, to the extent permitted by law.\n\nWritten by ${by}.\n`; // prettier-ignore
  /** The options in front of the command: {said: [[letter, value]], rest} or {bad}. */
  function xargsWords(argv) {
    const said = [];
    let i = 0;
    for (; i < argv.length; i++) {
      const a = argv[i];
      if (a === "--") return { said, rest: argv.slice(i + 1) };
      if (!/^-./.test(a)) break;
      if (a.startsWith("--")) {
        const [, word, value] = /^--([^=]*)(?:=([^]*))?$/.exec(a) || [];
        const names = Object.keys(XARGS).concat("help", "version");
        const hits = names.includes(word) ? [word] : names.filter((n) => n.startsWith(word));
        if (!hits.length) return { bad: `unrecognized option '${a}'` };
        if (hits.length > 1) return { bad: `option '${a}' is ambiguous; possibilities: ${hits.map((n) => `'--${n}'`).join(" ")}` }; // prettier-ignore
        const [name] = hits;
        const kind = XARGS[name] || "";
        const letter = kind[0] && kind !== ":" ? kind[0] : name;
        const takes = kind === ":" || /^[adnsP]$/.test(kind);
        if (takes && value === undefined && i + 1 >= argv.length) return { bad: `option '--${name}' requires an argument` }; // prettier-ignore
        if (!takes && !kind.endsWith("?") && value !== undefined) return { bad: `option '--${name}' doesn't allow an argument` }; // prettier-ignore
        said.push([letter, takes ? (value ?? argv[++i]) : kind.endsWith("?") ? (value ?? { E: "", I: "{}", L: "1" }[letter]) : true]); // prettier-ignore
        continue;
      }
      for (let k = 1; k < a.length; k++) {
        const c = a[k];
        const rest = a.slice(k + 1);
        if ("0oprtx".includes(c)) said.push([c, true]);
        else if ("eil".includes(c)) {
          said.push([c.toUpperCase(), rest || { e: "", i: "{}", l: "1" }[c]]);
          break;
        } else if ("adEILnsP".includes(c)) {
          if (!rest && i + 1 >= argv.length) return { bad: `option requires an argument -- '${c}'` };
          said.push([c, rest || argv[++i]]);
          break;
        } else return { bad: `invalid option -- '${c}'` };
      }
    }
    return { said, rest: argv.slice(i) };
  }
  const ESCAPE = { "a": "\x07", "b": "\b", "f": "\f", "n": "\n", "r": "\r", "t": "\t", "v": "\v", "\\": "\\", "0": "\0" }; // prettier-ignore

  C.xargs = function* (argv, ctx) {
    const sh = ctx.shell;
    const fail = (text, code = 1) => {
      ctx.err(`xargs: ${text}\n`);
      return done(code);
    };
    const TRY = "\nTry 'xargs --help' for more information.";
    const { said, rest, bad } = xargsWords(argv);
    if (bad) return fail(bad + TRY);
    /** @type {any} */
    const f = {};
    let [most, lines, mark] = [0, 0, ""]; // -n, -L, -I: of these the last one counts
    const other = (one, two) => ctx.err(`xargs: warning: options ${one} and ${two} are mutually exclusive, ignoring previous ${one} value\n`); // prettier-ignore
    for (const [k, v] of said) {
      if (k === "help") return ctx.out(XARGS_HELP) || done(0);
      if (k === "version") return ctx.out(VERSION("xargs", "Eric B. Decker, Michael Rendell, and David MacKenzie")) || done(0); // prettier-ignore
      if (/^[nLPs]$/.test(k)) {
        const least = k === "P" ? 0 : 1;
        if (!/^\s*[-+]?\d+$/.test(v)) return fail(`invalid number "${v}" for -${k} option${TRY}`);
        if (Number(v) < least) return fail(`value ${v} for -${k} option should be >= ${least}${TRY}`);
      }
      if (k === "n" && Number(v) === 1 && mark) continue; // -I with -n 1 is what -I does anyway
      if (k === "n") {
        if (lines) other("--max-lines", "--max-args/-n");
        if (mark) other("--replace", "--max-args/-n");
        [most, lines, mark] = [Number(v), 0, ""];
      } else if (k === "L") {
        if (most) other("--max-args", "-L");
        if (mark) other("--replace", "-L");
        [most, lines, mark] = [0, Number(v), ""];
      } else if (k === "I") {
        if (most) other("--max-args", "--replace/-I/-i");
        if (lines) other("--max-lines", "--replace/-I/-i");
        [most, lines, mark] = [0, 0, v];
      } else if (k === "d") {
        const short = v === "\\\\" || v === "\\" ? "\\" : v.length === 1 ? v : null;
        const known = /^\\(?:([abfnrtv0\\])|x([0-9a-fA-F]{1,2})|([0-7]{1,3}))$/.exec(v);
        if (short === null && !known) {
          return v.startsWith("\\")
            ? fail(`Invalid escape sequence ${v} in input delimiter specification.`)
            : fail(`Invalid input delimiter specification ${v}: the delimiter must be either a single character or an escape sequence starting with \\.`); // prettier-ignore
        }
        f.d = short ?? (known[1] ? ESCAPE[known[1]] : String.fromCharCode(parseInt(known[2] || known[3], known[2] ? 16 : 8))); // prettier-ignore
        f.E = "";
      } else if (k === "0") f.d = "\0";
      else f[k] = v;
    }
    const cmd = rest.length ? rest : ["echo"];
    const slot = f["process-slot-var"];
    const room = Math.min(Number(f.s) || 131072, 2097152);
    const long = (words) => words.reduce((n, w) => n + IG.util.byteLength(w) + 1, 0);
    if (f["show-limits"])
      ctx.err(`Your environment variables take up ${long(Object.entries(ctx.env).map((x) => x.join("=")))} bytes\nPOSIX upper limit on argument length (this system): 2092924\nPOSIX smallest allowable upper limit on argument length (all systems): 4096\nMaximum length of command we could actually use: 2090743\nSize of command buffer we are actually using: ${room}\nMaximum parallelism (--max-procs must be no greater): 2147483647\n`); // prettier-ignore
    let text = null;
    if (f.a !== undefined && f.a !== "-") {
      const path = ctx.resolve(f.a);
      const why = !ctx.vfs.exists(path) ? IG.whyLost(ctx, f.a) : !sh.canRead(path) ? "Permission denied" : "";
      if (why) return fail(`Cannot open input file ‘${f.a}’: ${why}`);
      text = String(ctx.vfs.read(path) ?? "");
    }
    // the programs have nothing to read, unless the words come from a file (-a) or -o gives them the terminal
    const io = f.a !== undefined ? ctx.io : f.o ? Object.assign({}, ctx.io, { stdin: IG.bash.mkIn("", true) }) : nothing(ctx); // prettier-ignore
    let code = 0;
    let over = false; // nothing more is started
    /** Starts the command once. */
    function* run(words) {
      if (f.t || f.p) {
        const shown = words.map((w) => IG.quotef(w)).join(" ");
        if (!f.p) ctx.err(`${shown}\n`);
        else {
          const answer = yield* ctx.ask(`${shown}?...`, { to: 2, tty: true });
          if (typeof answer !== "string") {
            fail("Failed to read from stdin: No such file or directory");
            over = true;
            return;
          }
          if (!/^[yY]/.test(answer)) return;
        }
      }
      const env = slot ? Object.assign({}, ctx.env, { [slot]: "0" }) : null;
      let missing = 0;
      const no = (why, how) => {
        ctx.err(`xargs: ${words[0]}: ${/^(\/|\.)/.test(words[0]) && ctx.vfs.isDir(ctx.resolve(words[0])) ? "Permission denied" : why}\n`); // prettier-ignore
        missing = how;
        return how;
      };
      const how = yield* sh.launch(words, io, no, { by: ["xargs", ...ctx.argv], ...(env ? { env } : {}) });
      if (missing)
        [code, over] = [missing === 127 && /^(\/|\.)/.test(words[0]) && ctx.vfs.isDir(ctx.resolve(words[0])) ? 126 : missing, true]; // prettier-ignore
      else if (how === 255) {
        ctx.err(`xargs: ${words[0]}: exited with status 255; aborting\n`);
        [code, over] = [124, true];
      } else if (signal(how)) {
        ctx.err(`xargs: ${words[0]}: terminated by signal ${signal(how)}\n`);
        [code, over] = [125, true];
      } else if (how) code = 123;
    }
    /* ---------------- the input, letter by letter */
    let batch = [];
    let used = long(cmd);
    let rows = 0; // lines in this batch (-L)
    let ran = false;
    const flush = function* () {
      if (!batch.length || over) return;
      ran = true;
      const words = batch;
      [batch, used, rows] = [[], long(cmd), 0];
      yield* run(cmd.concat(words));
    };
    const tooLong = () => {
      fail("argument line too long");
      [code, over] = [1, true];
    };
    const add = function* (word) {
      if (over) return;
      if (mark) {
        const words = cmd.map((w) => w.split(mark).join(word));
        if (long(words) > room) return tooLong();
        ran = true;
        return yield* run(words);
      }
      const size = IG.util.byteLength(word) + 1;
      if (used + size > room) {
        if (!batch.length || f.x || lines) return tooLong();
        yield* flush();
        if (used + size > room) return tooLong();
      }
      batch.push(word);
      used += size;
      if (most && batch.length >= most) yield* flush();
    };
    let [word, begun, quote] = ["", false, ""]; // the item that is being read
    let ended = false; // the end that -E names has been read
    let told = false;
    const item = function* () {
      if (!begun) return;
      const now = word;
      [word, begun] = ["", false];
      if (f.E && now === f.E) ended = true;
      else yield* add(now);
    };
    const nul = () => {
      if (!told) ctx.err("xargs: WARNING: a NUL character occurred in the input.  It cannot be passed through in the argument list.  Did you mean to use the --null option?\n"); // prettier-ignore
      told = true;
    };
    const take = function* (part) {
      if (f.d !== undefined) {
        const items = (word + part).split(f.d);
        word = items.pop();
        for (const one of items) {
          const plain = f.d !== "\0" && one.includes("\0") ? one.slice(0, one.indexOf("\0")) : one;
          if (plain !== one) nul();
          yield* add(plain);
          if (lines && ++rows >= lines) yield* flush();
        }
        return;
      }
      for (let i = 0; i < part.length && !over && !ended; i++) {
        const c = part[i];
        if (quote) {
          if (c === "\n") {
            fail(`unmatched ${quote === '"' ? "double" : "single"} quote; by default quotes are special to xargs unless you use the -0 option`); // prettier-ignore
            [code, over] = [1, true];
          } else if (c === quote) quote = "";
          else word += c;
        } else if (c === "\\") {
          word += part[++i] ?? "";
          begun = true;
        } else if (c === '"' || c === "'") {
          quote = c;
          begun = true;
        } else if (c === "\n") {
          const blank = !begun && !/[ \t]/.test(part[i - 1] || "");
          yield* item();
          // a line that ends with a space goes on in the next one
          if (lines && batch.length && !blank && !/[ \t]/.test(part[i - 1] || "") && ++rows >= lines) yield* flush();
        } else if (/[ \t]/.test(c) && !(mark && begun)) yield* item();
        else if (c === "\0") {
          nul();
          const end = part.indexOf("\n", i);
          i = (end < 0 ? part.length : end) - 1;
        } else {
          word += c;
          begun = true;
        }
      }
    };
    if (text !== null || !typed(ctx)) yield* take(text ?? ctx.stdin);
    else
      for (sh.tellWaiting(); !over && !ended;) {
        const line = yield* ctx.ask("");
        if (typeof line !== "string") break;
        yield* take(`${line}\n`);
      }
    if (!over && quote) yield* take("\n");
    if (!over && f.d !== undefined && word) yield* add(word);
    else if (!over && !ended) yield* item();
    yield* flush();
    if (!ran && !over && !mark && !f.r) yield* run(cmd);
    ctx.world.reconcile();
    return done(code);
  };

  /* ================================================================ find */
  const FIND_USAGE = "Usage: find [-H] [-L] [-P] [-Olevel] [-D debugopts] [path...] [expression]\n";
  const FIND_HELP = `${FIND_USAGE}
default path is the current directory; default expression is -print
expression may consist of: operators, options, tests, and actions:
operators (decreasing precedence; -and is implicit where no others are given):
      ( EXPR )   ! EXPR   -not EXPR   EXPR1 -a EXPR2   EXPR1 -and EXPR2
      EXPR1 -o EXPR2   EXPR1 -or EXPR2   EXPR1 , EXPR2
positional options (always true): -daystart -follow -regextype

normal options (always true, specified before other expressions):
      -depth --help -maxdepth LEVELS -mindepth LEVELS -mount -noleaf
      --version -xdev -ignore_readdir_race -noignore_readdir_race
tests (N can be +N or -N or N): -amin N -anewer FILE -atime N -cmin N
      -cnewer FILE -ctime N -empty -false -fstype TYPE -gid N -group NAME
      -ilname PATTERN -iname PATTERN -inum N -iwholename PATTERN -iregex PATTERN
      -links N -lname PATTERN -mmin N -mtime N -name PATTERN -newer FILE
      -nouser -nogroup -path PATTERN -perm [-/]MODE -regex PATTERN
      -readable -writable -executable
      -wholename PATTERN -size N[bcwkMG] -true -type [bcdpflsD] -uid N
      -used N -user NAME -xtype [bcdpfls]      -context CONTEXT

actions: -delete -print0 -printf FORMAT -fprintf FILE FORMAT -print
      -fprint0 FILE -fprint FILE -ls -fls FILE -prune -quit
      -exec COMMAND ; -exec COMMAND {} + -ok COMMAND ;
      -execdir COMMAND ; -execdir COMMAND {} + -okdir COMMAND ;

Valid arguments for -D:
exec, opt, rates, search, stat, time, tree, all, help
Use '-D help' for a description of the options, or see find(1)

Please see also the documentation at https://www.gnu.org/software/findutils/.
You can report (and track progress on fixing) bugs in the "find"
program via the GNU findutils bug-reporting page at
https://savannah.gnu.org/bugs/?group=findutils or, if
you have no web access, by sending email to <bug-findutils@gnu.org>.
`;
  const REGEX = ["findutils-default", "ed", "emacs", "gnu-awk", "grep", "posix-awk", "awk", "posix-basic", "posix-egrep", "egrep", "posix-extended", "posix-minimal-basic", "sed"]; // prettier-ignore
  /** find was called in a wrong way. */
  class Bad extends Error {}
  /** The expression looks like one: a predicate, or one of ( ) ! , */
  const isWord = (a, first) => (/^-/.test(a) ? a.length > 1 : /^[)!(,]$/.test(a) && !(first && /^[),]$/.test(a)));
  const kindOf = (n) => (n.type === "d" ? "d" : n.type === "l" ? "l" : n.fifo ? "p" : n.socket ? "s" : n.dev ? (IG.modeStr(n)[0] === "b" ? "b" : "c") : "f"); // prettier-ignore

  C.find = function* (argv, ctx) {
    const { vfs: fs, host: h, shell: sh } = ctx;
    const now = ctx.world.now();
    const zone = IG.zoneFor(ctx, now);
    let code = 0;
    let held = ""; // what stands in the output buffer
    const flush = () => {
      if (held) ctx.out(held);
      held = "";
    };
    const say = (text) => {
      held += text;
      if (held.length > 4096) flush();
    };
    const err = (text) => {
      flush();
      ctx.err(`find: ${text}\n`);
    };
    const wrong = (text) => {
      err(text);
      code = 1;
    };
    /* ---------------- the words */
    let i = 0;
    let follow = "P";
    for (; i < argv.length; i++) {
      if (/^-[HLP]$/.test(argv[i])) follow = argv[i][1];
      else if (/^-O\d*$/.test(argv[i])) continue;
      else if (argv[i] === "-D") i++;
      else break;
    }
    if (argv[i] === "--") i++;
    const starts = [];
    while (i < argv.length && !isWord(argv[i], true)) starts.push(argv[i++]);
    if (!starts.length) starts.push(".");
    const words = argv.slice(i);
    /** @type {any} */
    const o = { min: 0, max: Infinity, regex: "findutils-default" };
    const batches = []; // -exec … +
    const files = new Map(); // -fprint: path → sink
    let at = 0;
    let acts = false; // something prints or does: no -print of its own
    let before = ""; // the last test: global options should stand in front of it

    const arg = (name) => {
      if (at >= words.length) throw new Bad(`missing argument to \`${name}'`);
      return words[at++];
    };
    const invalid = (name, text) => new Bad(`invalid argument \`${text}' to \`${name}'`);
    /** +5, -5 or 5: [sign, number]
     * @returns {[string, number]} */
    const number = (name, whole = true) => {
      const text = arg(name);
      const m = /^([-+]?)(\d+(?:\.\d*)?|\.\d+)$/.exec(text);
      if (!m || (whole && !/^\d+$/.test(m[2]))) throw invalid(name, text);
      return [m[1], Number(m[2])];
    };
    const compare = ([sign, n], v) => (sign === "+" ? v > n : sign === "-" ? v < n : v === n);
    const times = {
      a: (n) => n.atime ?? n.mtime,
      c: (n) => n.ctime ?? n.mtime,
      m: (n) => n.mtime,
      B: (n) => n.born ?? Math.min(n.mtime, n.ctime ?? n.mtime),
    };
    /** How old a file is, in days or minutes: -mtime 0 is less than a day ago, -mmin 1 less than one minute. */
    const age = (name, unit) => {
      const [sign, n] = number(name, false);
      const from = o.daystart ? midnight() : now;
      return (t) => {
        const old = (from - t) / unit;
        if (sign === "-") return old < n;
        if (unit === 60e3) return sign === "+" ? old > n : old >= n - 1 && old < n;
        return sign === "+" ? old >= n + 1 : old >= n && old < n + 1;
      };
    };
    const midnight = () => IG.parseDate(`${IG.strftime("%F", now, zone)} 00:00:00`, now, zone) + 86400e3;
    /** A file whose time counts (-newer FILE). */
    const reference = (name) => {
      const file = arg(name);
      const n = fs.node(ctx.resolve(file));
      if (!n) throw new Bad(`‘${file}’: ${IG.whyLost(ctx, file)}`);
      return n;
    };
    const glob = (text, any) => {
      const re = IG.bash.globRe(text);
      return any ? new RegExp(re.source, `${re.flags}i`) : re;
    };
    const pattern = (text, any) => {
      const plus = /^(findutils-default|emacs)$/.test(o.regex);
      // the usual ones: \( \) \| as in grep, but + and ? count without a backslash
      const basic = plus ? text.replace(/\\[^]|[+?]/g, (m) => (m === "+" || m === "?" ? `\\${m}` : m === "\\+" || m === "\\?" ? m[1] : m)) : text; // prettier-ignore
      const extended = /^(gnu-awk|posix-awk|awk|posix-egrep|egrep|posix-extended)$/.test(o.regex);
      return new RegExp(`^(?:${IG.posixRe(basic, extended)})$`, any ? "i" : "");
    };
    const sink = (name) => {
      const file = arg(name);
      if (file === "/dev/stdout") return say;
      if (file === "/dev/stderr") return (text) => ctx.err(text);
      const path = ctx.resolve(file);
      if (!files.has(path)) {
        const why = IG.cannotWrite(ctx, path);
        if (why) throw new Bad(`‘${file}’: ${why}`);
        fs.write(path, "", fs.exists(path) ? {} : { owner: ctx.user, group: ctx.group, mode: 0o666 & ~sh.mask() });
        files.set(path, (text) => fs.write(path, text, { append: true }));
      }
      return files.get(path);
    };
    const user = (n) => (h.users[n.owner] ? h.users[n.owner].uid : Number(n.owner) || 0);
    const group = (n) => (h.groups[n.group] ? h.groups[n.group].gid : Number(n.group) || 0);
    const bytes = (n) => (n.type === "d" ? 4096 : n.type === "l" ? n.target.length : n.dev || n.fifo ? 0 : fs.fileSize(n)); // prettier-ignore
    const links = (x) => (x.node.type === "d" ? 2 + fs.children(x.path).filter((c) => c.dir).length : fs.names(x.node));
    /** The entry that a link leads to: null when it leads nowhere. */
    const behind = (x) => (x.node.type === "l" ? fs.node(x.path) : x.node);
    const listed = (x) => {
      const n = x.node;
      const recent = now - n.mtime < 15778476e3 && n.mtime <= now + 3600e3;
      const size = n.rdev ? n.rdev : String(bytes(n));
      return `${String(IG.inode(n, x.path)).padStart(9)} ${String(fs.blocks(n)).padStart(6)} ${IG.modeStr(n)} ${String(links(x)).padStart(3)} ${n.owner.padEnd(8)} ${n.group.padEnd(8)} ${size.padStart(8)} ${IG.strftime(recent ? "%b %e %R" : "%b %e  %Y", n.mtime, zone)} ${x.shown.replace(/[ \\]/g, "\\$&")}${n.type === "l" ? ` -> ${n.target}` : ""}\n`; // prettier-ignore
    };
    /* ---------------- -printf */
    const clock = (t, k) => {
      const part = ".0000000000";
      if (k === "@") return `${Math.floor(t / 1000)}${part}`;
      if (k === "+") return `${IG.strftime("%F+%T", t, zone)}${part}`;
      if (k === "S" || k === "T" || k === "X") return IG.strftime(k === "S" ? "%S" : "%T", t, zone) + part;
      return IG.strftime(`%${k}`, t, zone);
    };
    const long = (t) => `${IG.strftime("%a %b %e %T", t, zone)}.0000000000 ${IG.strftime("%Y", t, zone)}`;
    const DIRECTIVE = {
      a: (x) => long(times.a(x.node)),
      b: (x) => String(fs.blocks(x.node) * 2),
      c: (x) => long(times.c(x.node)),
      d: (x) => String(x.depth),
      D: () => "66305",
      f: (x) =>
        x.shown
          .replace(/(.)\/+$/, "$1")
          .split("/")
          .pop() || "/",
      F: (x) => IG.storageFor(h, x.path).type,
      g: (x) => x.node.group,
      G: (x) => String(group(x.node)),
      h: (x) => {
        const plain = x.shown.replace(/(.)\/+$/, "$1");
        return plain.includes("/") ? plain.slice(0, plain.lastIndexOf("/")) : ".";
      },
      H: (x) => x.start,
      i: (x) => String(IG.inode(x.node, x.path)),
      k: (x) => String(fs.blocks(x.node)),
      l: (x) => (x.node.type === "l" ? x.node.target : ""),
      m: (x) => (x.node.mode & 0o7777).toString(8),
      M: (x) => IG.modeStr(x.node),
      n: (x) => String(links(x)),
      p: (x) => x.shown,
      P: (x) => x.shown.slice(x.start.length).replace(/^\//, ""),
      s: (x) => String(bytes(x.node)),
      S: (x) => {
        const size = bytes(x.node);
        return size ? String(Number(((fs.blocks(x.node) * 1024) / size).toPrecision(6))) : "1";
      },
      t: (x) => long(x.node.mtime),
      u: (x) => x.node.owner,
      U: (x) => String(user(x.node)),
      y: (x) => kindOf(x.node),
      Y: (x) => (behind(x) ? kindOf(behind(x)) : "N"),
      Z: (x) => (IG.selinux && IG.selinux.on(h) ? IG.selinux.label(h, x.path) : ""),
    };
    const LETTERS = { "a": "\x07", "b": "\b", "f": "\f", "n": "\n", "r": "\r", "t": "\t", "v": "\v", "0": "\0", "\\": "\\" }; // prettier-ignore
    /** Reads a format into functions, one per part. */
    const format = (text) => {
      /** @type {((x: any) => string)[]} */
      const parts = [];
      const plain = (s) => parts.push(() => s);
      for (let k = 0; k < text.length; k++) {
        const c = text[k];
        if (c === "\\") {
          const oct = /^[0-7]{1,3}/.exec(text.slice(k + 1));
          const e = text[k + 1];
          if (oct) {
            plain(String.fromCharCode(parseInt(oct[0], 8)));
            k += oct[0].length;
          } else if (e === "c") return parts;
          else if (e !== undefined && LETTERS[e] !== undefined) {
            plain(LETTERS[e]);
            k++;
          } else if (e === undefined) {
            err("warning: escape `\\' followed by nothing at all");
            plain("\\");
          } else {
            err(`warning: unrecognized escape \`\\${e}'`);
            plain(`\\${e}`);
            k++;
          }
          continue;
        }
        if (c !== "%") {
          const end = text.slice(k).search(/[\\%]/);
          plain(end < 0 ? text.slice(k) : text.slice(k, k + end));
          k = end < 0 ? text.length : k + end - 1;
          continue;
        }
        if (text[k + 1] === "%") {
          plain("%");
          k++;
          continue;
        }
        const [all, flags, width, cut] = /^%([-+ 0#]*)(\d*)(?:\.(\d*))?/.exec(text.slice(k)) || ["%", "", "", undefined]; // prettier-ignore
        const letter = text[k + all.length];
        if (letter === undefined) throw new Bad("error: % at end of format string");
        k += all.length;
        let make = DIRECTIVE[letter];
        if (/^[ACT]$/.test(letter)) {
          const kind = text[++k];
          if (kind === undefined) throw new Bad(`error: %${letter} at end of format string`);
          make = (x) => clock(times[letter === "A" ? "a" : letter === "C" ? "c" : "m"](x.node), kind);
        } else if (!make) {
          err(`warning: unrecognized format directive \`%${letter}'`);
          plain(all + letter);
          continue;
        }
        parts.push((x) => {
          let v = make(x);
          if (letter === "m" && flags.includes("#")) v = `0${v}`;
          if (cut !== undefined) v = v.slice(0, Number(cut) || 0);
          const fill = flags.includes("0") && letter === "m" ? "0" : " ";
          return flags.includes("-") ? v.padEnd(Number(width)) : v.padStart(Number(width), fill);
        });
      }
      return parts;
    };
    /* ---------------- programs: -exec, -ok */
    const inDir = (x) => ({ cwd: VFS.parent(x.path), name: x.path === "/" ? "/" : `./${VFS.base(x.path)}` });
    function* start(cmd, o2 = {}) {
      flush();
      const no = (why) => {
        ctx.err(`find: ‘${cmd[0]}’: ${why}\n`);
        return 127;
      };
      return yield* sh.launch(cmd, o2.quiet ? nothing(ctx) : ctx.io, no, { by: ["find", ...ctx.argv], ...(o2.cwd ? { cwd: o2.cwd } : {}) }); // prettier-ignore
    }
    const runs = (name) => {
      const [from, dir, asks] = [at, name.endsWith("dir"), name.startsWith("-ok")];
      let plus = false;
      let count = 0;
      for (; at < words.length && words[at] !== ";"; at++) {
        if (!asks && words[at] === "+" && at > from && words[at - 1].includes("{}")) {
          plus = true;
          break;
        }
        if (words[at].includes("{}")) count++;
      }
      if (at >= words.length) throw new Bad(`missing argument to \`${name}'`);
      const cmd = words.slice(from, at);
      if (!cmd.length) throw invalid(name, words[at]);
      at++;
      if (plus) {
        const last = cmd[cmd.length - 1];
        if (count > 1) throw new Bad(`Only one instance of {} is supported with ${name} ... +`);
        if (last !== "{}") throw new Bad(`In ‘${name} ... {} +’ the ‘{}’ must appear by itself, but you specified ‘${last}’`); // prettier-ignore
        const batch = { cmd: cmd.slice(0, -1), dir, names: [], cwd: "", used: 0 };
        batches.push(batch);
        return function* (x) {
          const [cwd, shown] = dir ? [inDir(x).cwd, inDir(x).name] : ["", x.shown];
          if (batch.names.length && (batch.cwd !== cwd || batch.used + shown.length + 1 > 131072)) yield* finish(batch);
          batch.cwd = cwd;
          batch.names.push(shown);
          batch.used += shown.length + 1;
          return true;
        };
      }
      return function* (x) {
        const [cwd, shown] = dir ? [inDir(x).cwd, inDir(x).name] : ["", x.shown];
        if (asks) {
          flush();
          if (!(yield* IG.saysYes(ctx, `< ${cmd[0]} ... ${x.shown} > ? `))) return false;
        }
        return (
          (yield* start(
            cmd.map((c) => c.split("{}").join(shown)),
            { quiet: asks, cwd },
          )) === 0
        );
      };
    };
    function* finish(batch) {
      if (!batch.names.length) return;
      const { names, cwd } = batch;
      batch.names = [];
      batch.used = 0;
      if (yield* start(batch.cmd.concat(names), { cwd })) code = 1;
    }
    /* ---------------- tests, options and actions: what the word means for an entry x */
    const yes = () => true;
    const act = (fn) => {
      acts = true;
      return fn;
    };
    /** @type {Record<string, (name: string) => any>} */
    const WORDS = {
      "-name": (name) => {
        const text = arg(name);
        if (text.includes("/") && typed(ctx)) err(`warning: ‘${name}’ matches against basenames only, but the given pattern contains a directory separator (‘/’), thus the expression will evaluate to false all the time.  Did you mean ‘${name === "-name" ? "-wholename" : "-iwholename"}’?`); // prettier-ignore
        const re = glob(text, name === "-iname");
        return (x) => re.test(x.base);
      },
      "-path": (name) => {
        const re = glob(arg(name), /^-i/.test(name));
        return (x) => re.test(x.shown);
      },
      "-lname": (name) => {
        const re = glob(arg(name), name === "-ilname");
        return (x) => x.node.type === "l" && re.test(x.node.target);
      },
      "-regex": (name) => {
        const re = pattern(arg(name), name === "-iregex");
        return (x) => re.test(x.shown);
      },
      "-type": (name) => {
        const text = arg(name);
        if (!text) throw new Bad(`Arguments to ${name} should contain at least one letter`);
        for (let k = 0; k < text.length; k += 2) {
          if (!/[bcdflpsD]/.test(text[k])) throw new Bad(`Unknown argument to ${name}: ${text[k]}`);
          if (text[k + 1] !== undefined && text[k + 1] !== ",") throw new Bad(`Must separate multiple arguments to ${name} using: ','`); // prettier-ignore
          if (text[k + 1] === "," && text[k + 2] === undefined) throw new Bad(`Last file type in list argument to ${name} is missing, i.e., list is ending on: ','`); // prettier-ignore
        }
        const kinds = text.split(",");
        if (name === "-type") return (x) => kinds.includes(kindOf(x.node));
        return (x) => {
          const n = follow === "L" ? fs.lnode(x.path) : behind(x);
          return kinds.includes(n ? kindOf(n) : "l");
        };
      },
      "-size": (name) => {
        const text = arg(name);
        const m = /^([-+]?)(\d*)([^]?)$/.exec(text);
        const last = text.slice(-1);
        if (!text) throw new Bad("invalid null argument to -size");
        if (!/[\dbcwkMG]/.test(last)) throw new Bad(`invalid -size type \`${last}'`);
        if (!m || !m[2]) throw new Bad(`Invalid argument \`${text}' to -size`);
        const unit = { "": 512, "b": 512, "c": 1, "w": 2, "k": 1024, "M": 1048576, "G": 1073741824 }[m[3]];
        return (x) => compare([m[1], Number(m[2])], Math.ceil(bytes(x.node) / unit));
      },
      "-empty": () => (x) => (x.node.type === "d" ? !fs.children(x.path).length : x.node.type === "f" && !x.node.dev && !x.node.fifo && !bytes(x.node)), // prettier-ignore
      "-newer": (name) => {
        const of = times[{ "-anewer": "a", "-cnewer": "c" }[name] || "m"];
        const than = reference(name).mtime;
        return (x) => of(x.node) > than;
      },
      "-user": (name) => {
        const who = arg(name);
        if (!h.users[who] && !/^\d+$/.test(who)) throw new Bad(`‘${who}’ is not the name of a known user`);
        return (x) => (h.users[who] ? x.node.owner === who : user(x.node) === Number(who));
      },
      "-group": (name) => {
        const who = arg(name);
        if (!h.groups[who] && !/^\d+$/.test(who)) throw new Bad(`‘${who}’ is not the name of an existing group`);
        return (x) => (h.groups[who] ? x.node.group === who : group(x.node) === Number(who));
      },
      "-uid": (name) => {
        const n = number(name);
        return (x) => compare(n, user(x.node));
      },
      "-gid": (name) => {
        const n = number(name);
        return (x) => compare(n, group(x.node));
      },
      "-nouser": () => (x) => !h.users[x.node.owner],
      "-nogroup": () => (x) => !h.groups[x.node.group],
      "-perm": (name) => {
        const text = arg(name);
        const spec = text.replace(/^[-/]/, "");
        const need = (dir) => IG.changedMode(spec, 0, { dir, umask: /^\+/.test(text) ? sh.mask() : 0 });
        if (need(false) === null || !spec) throw new Bad(`invalid mode ‘${text}’`);
        const [file, dir] = [need(false), need(true)];
        return (x) => {
          const want = x.node.type === "d" ? dir : file;
          const mode = x.node.mode & 0o7777;
          return text[0] === "-" ? (mode & want) === want : text[0] === "/" ? !want || !!(mode & want) : mode === want;
        };
      },
      "-links": (name) => {
        const n = number(name);
        return (x) => compare(n, links(x));
      },
      "-inum": (name) => {
        const n = number(name);
        return (x) => compare(n, IG.inode(x.node, x.path));
      },
      "-samefile": (name) => {
        const same = reference(name);
        return (x) => x.node === same;
      },
      "-fstype": (name) => {
        const type = arg(name);
        return (x) => IG.storageFor(h, x.path).type === type;
      },
      "-context": (name) => {
        const re = glob(arg(name), false);
        return (x) => !!(IG.selinux && IG.selinux.on(h)) && re.test(IG.selinux.label(h, x.path));
      },
      "-used": (name) => {
        const n = number(name, false);
        return (x) => compare(n, Math.floor((times.a(x.node) - times.c(x.node)) / 86400e3));
      },
      "-readable": () => (x) => sh.canRead(x.path),
      "-writable": () => (x) => h.canWriteFile(ctx.user, x.path),
      "-executable": () => (x) => !!behind(x) && h.traversable(ctx.user, x.path) && h.allowed(ctx.user, behind(x), "x"),
      "-true": () => yes,
      "-false": () => () => false,
      /* ---------------- options */
      "-maxdepth": (name) => {
        const text = arg(name);
        if (!/^\d+$/.test(text)) throw new Bad(`Expected a positive decimal integer argument to ${name}, but got ‘${text}’`); // prettier-ignore
        o[name === "-maxdepth" ? "max" : "min"] = Number(text);
        return yes;
      },
      "-depth": () => {
        o.depth = o.said = true;
        return yes;
      },
      "-xdev": () => {
        o.xdev = true;
        return yes;
      },
      "-daystart": () => {
        o.daystart = true;
        return yes;
      },
      "-follow": () => {
        follow = "L";
        return yes;
      },
      "-regextype": (name) => {
        const type = arg(name);
        if (!REGEX.includes(type)) throw new Bad(`Unknown regular expression type ‘${type}’; valid types are ${REGEX.map((x) => `‘${x}’`).join(", ")}.`); // prettier-ignore
        o.regex = type;
        return yes;
      },
      "-warn": () => yes,
      /* ---------------- actions */
      "-print": () =>
        act((x) => {
          say(`${x.shown}\n`);
          return true;
        }),
      "-print0": () =>
        act((x) => {
          say(`${x.shown}\0`);
          return true;
        }),
      "-fprint": (name) => {
        const to = sink(name);
        return act((x) => {
          to(x.shown + (name === "-fprint0" ? "\0" : "\n"));
          return true;
        });
      },
      "-ls": () =>
        act((x) => {
          say(listed(x));
          return true;
        }),
      "-fls": (name) => {
        const to = sink(name);
        return act((x) => {
          to(listed(x));
          return true;
        });
      },
      "-printf": (name) => {
        const to = name === "-fprintf" ? sink(name) : say;
        const parts = format(arg(name));
        return act((x) => {
          to(parts.map((part) => part(x)).join(""));
          return true;
        });
      },
      "-prune": () => {
        o.prune = true;
        return (x) => {
          x.prune = true;
          return true;
        };
      },
      "-quit": () => () => {
        throw new Quit();
      },
      "-delete": () => {
        o.depth = o.deletes = true;
        return act((x) => {
          const path = x.top ? fs.real(x.path, false) || x.path : x.path;
          if (path === ctx.cwd && x.shown === ".") return true;
          const why = !sh.canDelete(path)
            ? "Permission denied"
            : fs.lnode(path).type === "d" && fs.children(path).length
              ? "Directory not empty"
              : "";
          if (why) wrong(`cannot delete ‘${x.shown}’: ${why}`);
          else fs.remove(path);
          return !why;
        });
      },
    };
    class Quit extends Error {}
    const SAME = {
      "-iname": "-name", "-ipath": "-path", "-wholename": "-path", "-iwholename": "-path", "-ilname": "-lname", "-iregex": "-regex", "-xtype": "-type",
      "-anewer": "-newer", "-cnewer": "-newer", "-mindepth": "-maxdepth", "-d": "-depth", "-mount": "-xdev", "-nowarn": "-warn", "-noleaf": "-warn",
      "-ignore_readdir_race": "-warn", "-noignore_readdir_race": "-warn", "-fprint0": "-fprint", "-fprintf": "-printf",
    }; // prettier-ignore
    const GLOBAL = /^-(max|min)depth$|^-(d|depth|mount|xdev|noleaf|ignore_readdir_race|noignore_readdir_race)$/;
    /** What a word does: a function of the entry, or {run}: one that starts programs. */
    const meaning = (name) => {
      if (/^-(exec|ok)(dir)?$/.test(name)) return { run: act(runs(name)) };
      const old = /^-([acm])(time|min)$/.exec(name);
      if (old) {
        const test = age(name, old[2] === "min" ? 60e3 : 86400e3);
        return (x) => test(times[old[1]](x.node));
      }
      const newer = /^-newer([aBcm])([aBcmt])$/.exec(name);
      if (newer) {
        let than;
        if (newer[2] === "t") {
          const text = arg(name);
          than = IG.parseDate(text, now, zone);
          if (isNaN(than)) throw new Bad(`I cannot figure out how to interpret ‘${text}’ as a date or time`);
        } else than = times[newer[2]](reference(name));
        return (x) => times[newer[1]](x.node) > than;
      }
      if (/^-newer./.test(name)) throw new Bad(`invalid predicate \`${name}'`);
      const known = SAME[name] || name;
      if (!Object.hasOwn(WORDS, known)) throw new Bad(`unknown predicate \`${name}'`);
      if (GLOBAL.test(name) && before && typed(ctx)) err(`warning: you have specified the global option ${name} after the argument ${before}, but global options are not positional, i.e., ${name} affects tests specified before it as well as those specified after it.  Please specify global options before other arguments.`); // prettier-ignore
      return WORDS[known](name);
    };
    /* ---------------- the expression: {test}, {run}, {op, a, b} */
    const tokens = [];
    const BINARY = { "-o": "or", "-or": "or", "-a": "and", "-and": "and", ",": "comma" };
    const RANK = { comma: 1, or: 2, and: 3, not: 4 };
    /** Reads one operand and what follows it as long as it binds more tightly than `rank`. */
    let place = 0;
    function tree(rank, last) {
      const t = tokens[place];
      if (!t) {
        if (last === "(") throw new Bad("invalid expression; expected to find a ')' but didn't see one.  Perhaps you need an extra predicate after '('"); // prettier-ignore
        throw new Bad(`expected an expression after '${last}'`);
      }
      if (BINARY[t.name] && !t.test) throw new Bad(`invalid expression; you have used a binary operator '${t.name}' with nothing before it.`); // prettier-ignore
      let left;
      place++;
      if (t.name === ")") {
        if (last === "(") throw new Bad("invalid expression; empty parentheses are not allowed.");
        throw new Bad(last ? `expected an expression between '${last}' and ')'` : "invalid expression; you have too many ')'"); // prettier-ignore
      }
      if (t.name === "(") {
        left = tree(0, "(");
        if (!tokens[place]) throw new Bad("invalid expression; I was expecting to find a ')' somewhere but did not see one."); // prettier-ignore
        place++;
      } else if (t.name === "!" || t.name === "-not") left = { op: "not", a: tree(RANK.not, t.name) };
      else left = t;
      for (;;) {
        const next = tokens[place];
        if (!next || next.name === ")") return left;
        const op = (!next.test && !next.run && BINARY[next.name]) || "and";
        if (RANK[op] <= rank) return left;
        const said = !next.test && !next.run && BINARY[next.name];
        if (said) place++;
        left = { op, a: left, b: tree(RANK[op], said ? next.name : "-a") };
      }
    }
    let root = null;
    try {
      while (at < words.length) {
        const name = words[at];
        if (!isWord(name, false)) {
          err(`paths must precede expression: \`${name}'`);
          if (fs.lexists(ctx.resolve(name))) err(`possible unquoted pattern after predicate \`${before || "-name"}'?`);
          return done(1);
        }
        at++;
        if (/^-?-help$/.test(name)) {
          ctx.out(FIND_HELP);
          return done(0);
        }
        if (/^-?-version$/.test(name)) {
          ctx.out(`${VERSION("find", "Eric B. Decker, James Youngman, and Kevin Dalley")}Features enabled: D_TYPE O_NOFOLLOW(enabled) LEAF_OPTIMISATION FTS(FTS_CWDFD) CBO(level=2) \n`); // prettier-ignore
          return done(0);
        }
        if (/^([()!,]|-not|-o|-or|-a|-and)$/.test(name)) tokens.push({ name });
        else {
          const m = meaning(name);
          tokens.push(m.run ? { name, run: m.run } : { name, test: m });
          if (!GLOBAL.test(name) && !/^-(daystart|follow|regextype|warn|nowarn)$/.test(name)) before = name;
        }
      }
      if (tokens.length) {
        root = tree(0, "");
        if (tokens[place]) throw new Bad("you have too many ')'");
      }
      if (o.prune && o.deletes && !o.said) throw new Bad("The -delete action automatically turns on -depth, but -prune does nothing when -depth is in effect.  If you want to carry on anyway, just explicitly use the -depth option."); // prettier-ignore
    } catch (e) {
      if (!(e instanceof Bad)) throw e;
      err(e.message);
      return done(1);
    }
    function* holds(t, x) {
      if (t.test) return !!t.test(x);
      if (t.run) return yield* t.run(x);
      const a = yield* holds(t.a, x);
      if (t.op === "not") return !a;
      if (t.op === "and" ? !a : t.op === "or" && a) return a;
      return yield* holds(t.b, x);
    }
    /* ---------------- the walk */
    const visit = function* (path, shown, depth, base, top, start0) {
      const own = fs.lnode(path);
      if (!own) return; // gone in the meantime
      const goes = follow === "L" || (top && (follow === "H" || /.\/$/.test(shown)));
      const node = (goes && own.type === "l" && fs.node(path)) || own;
      const real = node === own ? path : fs.real(path);
      const x = { path: real, shown, base, node, depth, top, start: start0, prune: false };
      const look = function* () {
        if (depth < o.min || depth > o.max) return;
        const ok = root ? yield* holds(root, x) : true;
        if (ok && !acts) say(`${shown}\n`);
      };
      if (!o.depth) yield* look();
      const inside = node.type === "d" && depth < o.max && !(x.prune && !o.depth);
      if (inside && above.includes(node))
        wrong(`File system loop detected; ‘${shown}’ is part of the same file system loop as ‘${names[above.indexOf(node)]}’.`); // prettier-ignore
      else if (inside && !(o.xdev && !top && IG.storageFor(h, real).target !== disk)) {
        if (!h.allowed(ctx.user, node, "r")) wrong(`‘${shown}’: Permission denied`);
        else {
          above.push(node);
          names.push(shown);
          for (const k of fs.children(real))
            yield* visit(k.path, `${shown.replace(/\/$/, "")}/${k.name}`, depth + 1, k.name, false, start0);
          above.pop();
          names.pop();
        }
      }
      if (o.depth) yield* look();
    };
    const above = []; // the folders on the way down
    const names = [];
    let disk = "";
    try {
      for (const name of starts) {
        const path = ctx.resolve(name);
        if (!name || !fs.lexists(path) || !h.traversable(ctx.user, path) || (/.\/$/.test(name) && !fs.isDir(path))) {
          wrong(`‘${name}’: ${IG.whyLost(ctx, name)}`);
          continue;
        }
        const own = fs.real(path, false) || path;
        disk = IG.storageFor(h, own).target;
        yield* visit(
          own,
          name,
          0,
          name
            .replace(/(.)\/+$/, "$1")
            .split("/")
            .pop() || "/",
          true,
          name,
        );
      }
    } catch (e) {
      if (!(e instanceof Quit)) throw e;
    }
    for (const b of batches) yield* finish(b);
    flush();
    ctx.world.reconcile();
    return done(code);
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
