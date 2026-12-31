/* tar: GNU tar 1.34. An archive is a list of entries (cmd/compress.js: IG.archives), compressed or not. */
(function (IG) {
  "use strict";
  const C = IG.commands;
  const { VFS } = IG;
  const { TAR, held } = IG.archives;
  const MARK = IG.compressMarks;
  const VALUED = "fCTXbgFgHIKLNVMs".replace(/[Ms]/g, "");
  const PLAIN = "AcdtruxzjJavpPhkUwWmOSBRiloGns";
  /* The long options: a letter, or a name of its own; ":" at its end: it takes a value, "?": it may have one */
  const LONG = { "create": "c", "extract": "x", "get": "x", "list": "t", "append": "r", "update": "u", "catenate": "A", "concatenate": "A", "diff": "d", "compare": "d", "delete": "delete", "test-label": "testlabel", "file": "f:", "directory": "C:", "files-from": "T:", "exclude-from": "X:", "exclude": "exclude:", "gzip": "z", "gunzip": "z", "ungzip": "z", "bzip2": "j", "xz": "J", "zstd": "zstd", "lzma": "J", "auto-compress": "a", "no-auto-compress": "", "use-compress-program": "I:", "verbose": "v", "preserve-permissions": "p", "same-permissions": "p", "absolute-names": "P", "dereference": "h", "hard-dereference": "", "keep-old-files": "k", "skip-old-files": "skip", "keep-newer-files": "newer", "overwrite": "overwrite", "overwrite-dir": "", "unlink-first": "U", "recursive-unlink": "", "interactive": "w", "confirmation": "w", "verify": "W", "touch": "m", "to-stdout": "O", "strip-components": "strip:", "transform": "transform:", "xform": "transform:", "owner": "owner:", "group": "group:", "mode": "mode:", "mtime": "mtime:", "newer": "N:", "after-date": "N:", "newer-mtime": "N:", "numeric-owner": "numeric", "same-owner": "same", "preserve-order": "", "no-same-owner": "nosame", "no-same-permissions": "noperm", "recursion": "", "no-recursion": "flat", "remove-files": "remove", "one-file-system": "", "one-top-level": "top?", "wildcards": "wild", "no-wildcards": "", "anchored": "", "no-anchored": "", "ignore-case": "", "no-ignore-case": "", "wildcards-match-slash": "", "no-wildcards-match-slash": "", "full-time": "full", "totals": "totals", "checkpoint": "?", "checkpoint-action": ":", "sparse": "", "ignore-failed-read": "", "ignore-zeros": "", "format": "H:", "posix": "", "acls": "", "xattrs": "", "selinux": "", "no-acls": "", "no-xattrs": "", "no-selinux": "", "exclude-vcs": "vcs", "exclude-caches": "", "warning": ":", "null": "", "sort": "sort:", "listed-incremental": "g:", "show-transformed-names": "", "show-stored-names": "", "label": "V:", "blocking-factor": "b:", "occurrence": "?", "version": "version", "help": "help", "usage": "usage", "no-overwrite-dir": "", "force-local": "", "quoting-style": ":" }; // prettier-ignore
  const MORE = "Try 'tar --help' or 'tar --usage' for more information.\n";
  const FATAL = "tar: Error is not recoverable: exiting now\n";
  const FAILED = "tar: Exiting with failure status due to previous errors\n";
  const HELP = "Usage: tar [OPTION...] [FILE]...\nGNU 'tar' saves many files together into a single tape or disk archive, and can\nrestore individual files from the archive.\n\nExamples:\n  tar -cf archive.tar foo bar  # Create archive.tar from files foo and bar.\n  tar -tvf archive.tar         # List all files in archive.tar verbosely.\n  tar -xf archive.tar          # Extract all files from archive.tar.\n\n Main operation mode:\n\n  -A, --catenate, --concatenate   append tar files to an archive\n  -c, --create               create a new archive\n      --delete               delete from the archive (not on mag tapes!)\n  -d, --diff, --compare      find differences between archive and file system\n  -r, --append               append files to the end of an archive\n  -t, --list                 list the contents of an archive\n  -u, --update               only append files newer than copy in archive\n  -x, --extract, --get       extract files from an archive\n\n Overwrite control:\n\n  -k, --keep-old-files       don't replace existing files when extracting,\n                             treat them as errors\n      --keep-newer-files     don't replace existing files that are newer than\n                             their archive copies\n      --overwrite            overwrite existing files when extracting\n      --skip-old-files       don't replace existing files when extracting,\n                             silently skip over them\n\n Handling of file ownership and permissions:\n\n      --group=NAME           force NAME as group for added files\n      --mode=CHANGES         force (symbolic) mode CHANGES for added files\n      --mtime=DATE-OR-FILE   set mtime for added files from DATE-OR-FILE\n      --no-same-owner        extract files as yourself (default for ordinary users)\n      --numeric-owner        always use numbers for user/group names\n      --owner=NAME           force NAME as owner for added files\n  -p, --preserve-permissions, --same-permissions\n                             extract information about file permissions\n                             (default for superuser)\n\n Device selection and switching:\n\n  -f, --file=ARCHIVE         use archive file or device ARCHIVE\n\n Compression options:\n\n  -a, --auto-compress        use archive suffix to determine the compression\n                             program\n  -I, --use-compress-program=PROG\n                             filter through PROG (must accept -d)\n  -j, --bzip2                filter the archive through bzip2\n  -J, --xz                   filter the archive through xz\n  -z, --gzip, --gunzip, --ungzip   filter the archive through gzip\n      --zstd                 filter the archive through zstd\n\n Local file selection:\n\n  -C, --directory=DIR        change to directory DIR\n      --exclude=PATTERN      exclude files, given as a PATTERN\n  -T, --files-from=FILE      get names to extract or create from FILE\n  -X, --exclude-from=FILE    exclude patterns listed in FILE\n      --no-recursion         avoid descending automatically in directories\n  -N, --newer=DATE-OR-FILE   only store files newer than DATE-OR-FILE\n  -h, --dereference          follow symlinks; archive and dump the files they\n                             point to\n  -P, --absolute-names       don't strip leading '/'s from file names\n\n File name transformations:\n\n      --strip-components=NUMBER   strip NUMBER leading components from file\n                             names on extraction\n      --transform=EXPRESSION, --xform=EXPRESSION\n                             use sed replace EXPRESSION to transform file names\n\n Informative output:\n\n      --full-time            print file time to its full resolution\n      --totals               print total bytes after processing the archive\n  -v, --verbose              verbosely list files processed\n  -w, --interactive          ask for confirmation for every action\n\nReport bugs to <bug-tar@gnu.org>.\n"; // prettier-ignore

  /** Reads the words. Returns {f, items: [[folder, name]…]} or {stop: [text, code]}. */
  function read(argv) {
    /** @type {any} */
    const f = { exclude: [], X: [], modes: [] };
    const items = [];
    const words = argv.map(String);
    let dir = "";
    const bad = (text, code = 64) => ({ stop: [`tar: ${text}\n${MORE}`, code] });
    const set = (key, value) => {
      if (key === "C") dir = value.startsWith("/") || !dir ? value : `${dir}/${value}`;
      else if (key === "exclude") f.exclude.push(value);
      else if (key === "X") f.X.push(value);
      else if (key === "T") items.push({ dir, list: value });
      else if ("cxtruAd".includes(key) || key === "delete") f.modes.push(key);
      else if (key) f[key] = value === undefined ? (typeof f[key] === "number" ? f[key] + 1 : 1) : value;
      if (key === "C") f.C = dir;
    };
    // tar cvf x.tar: without a dash the values come after the first word, one after the other
    if (words[0] && !words[0].startsWith("-")) {
      const letters = words.shift();
      for (const ch of letters) {
        if (VALUED.includes(ch)) {
          if (!words.length) return bad(`Old option '${ch}' requires an argument.`, 2);
          set(ch, words.shift());
        } else if (PLAIN.includes(ch)) set(ch);
        else return bad(`invalid option -- '${ch}'`);
      }
    }
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (w === "--") {
        for (const name of words.slice(i + 1)) items.push({ dir, name });
        break;
      }
      if (w.startsWith("--")) {
        const [, word, value] = /^--([^=]*)(?:=([^]*))?$/.exec(w) || [];
        const hits = Object.hasOwn(LONG, word) ? [word] : Object.keys(LONG).filter((n) => n.startsWith(word));
        if (!hits.length) return bad(`unrecognized option '${w}'`);
        if (new Set(hits.map((n) => LONG[n])).size > 1)
          return bad(`option '${w}' is ambiguous; possibilities: ${hits.map((n) => `'--${n}'`).join(" ")}`);
        const spec = LONG[hits[0]];
        const takes = spec.endsWith(":");
        if (takes && value === undefined && i + 1 >= words.length) return bad(`option '--${hits[0]}' requires an argument`); // prettier-ignore
        if (!takes && !spec.endsWith("?") && value !== undefined) return bad(`option '--${hits[0]}' doesn't allow an argument`); // prettier-ignore
        set(spec.replace(/[:?]$/, ""), takes ? (value ?? words[++i]) : value);
      } else if (/^-./.test(w)) {
        for (let k = 1; k < w.length; k++) {
          const ch = w[k];
          if (VALUED.includes(ch)) {
            const value = w.slice(k + 1) || words[++i];
            if (value === undefined) return bad(`option requires an argument -- '${ch}'`);
            set(ch, value);
            break;
          }
          if (!PLAIN.includes(ch)) return bad(`invalid option -- '${ch}'`);
          set(ch);
        }
      } else items.push({ dir, name: w });
    }
    return { f, items };
  }

  /** A pattern of tar; * also stands for a slash. It is compared with the name and with each end of it. */
  const like = (pattern, anchored) => {
    let re = "";
    for (let i = 0; i < pattern.length; i++) {
      const ch = pattern[i];
      const end = ch === "[" ? pattern.indexOf("]", i + 2) : -1;
      if (ch === "*") re += "[^]*";
      else if (ch === "?") re += "[^]";
      else if (end > 0) {
        re += `[${pattern
          .slice(i + 1, end)
          .replace(/^!/, "^")
          .replace(/\\/g, "\\\\")}]`;
        i = end;
      } else if (ch === "\\" && i + 1 < pattern.length) re += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      else re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
    return new RegExp(`${anchored ? "^" : "(?:^|/)"}${re}$`);
  };
  /** s/old/new/flags, as sed writes it. */
  function changes(text) {
    const steps = text.split(/;(?=s)/).map((one) => {
      const sep = one[1];
      const parts = [""];
      for (let i = 2; i < one.length; i++) {
        if (one[i] === "\\" && one[i + 1] === sep) parts[parts.length - 1] += one[++i];
        else if (one[i] === "\\") parts[parts.length - 1] += one[i] + (one[++i] ?? "");
        else if (one[i] === sep) parts.push("");
        else parts[parts.length - 1] += one[i];
      }
      if (one[0] !== "s" || parts.length !== 3) return null;
      const [from, to, flags] = parts;
      const re = new RegExp(IG.posixRe(from, flags.includes("x")), (flags.includes("g") ? "g" : "") + (flags.includes("i") ? "i" : "")); // prettier-ignore
      return (name) => name.replace(re, (...m) => to.replace(/\\(\d)|\\(.)|&/g, (x, d, c) => (d !== undefined ? (m[Number(d)] ?? "") : c || m[0]))); // prettier-ignore
    });
    return steps.includes(null) ? null : (name) => steps.reduce((s, step) => step(s), name);
  }
  const zipped = (f, name) => {
    if (f.I) return /^(gzip|pigz|bzip2|pbzip2|xz|pixz|zstd)\b/.exec(f.I)?.[1].replace("pigz", "gzip").replace("pbzip2", "bzip2").replace("pixz", "xz") || ""; // prettier-ignore
    if (f.z) return "gzip";
    if (f.j) return "bzip2";
    if (f.J) return "xz";
    if (f.zstd) return "zstd";
    if (!f.a) return "";
    return /\.(t?gz|taz)$/.test(name) ? "gzip" : /\.(bz2|tbz2?|tz2)$/.test(name) ? "bzip2" : /\.t?xz$/.test(name) ? "xz" : /\.(zst|tzst)$/.test(name) ? "zstd" : ""; // prettier-ignore
  };

  C.tar = function* (argv, ctx) {
    const result = (code) => ({ stdout: "", stderr: "", code });
    const { f, items, stop } = read(argv);
    if (stop) return ctx.err(stop[0]) || result(stop[1]);
    if (f.help) return { stdout: HELP, stderr: "", code: 0 };
    if (f.version) return { stdout: "tar (GNU tar) 1.34\nCopyright (C) 2021 Free Software Foundation, Inc.\nLicense GPLv3+: GNU GPL version 3 or later <https://gnu.org/licenses/gpl.html>.\nThis is free software: you are free to change and redistribute it.\nThere is NO WARRANTY, to the extent permitted by law.\n\nWritten by John Gilmore and Jay Fenlason.\n", stderr: "", code: 0 }; // prettier-ignore
    const { vfs: fs, host: h, user } = ctx;
    const root = user === "root";
    const [mode] = f.modes;
    if (!mode) return ctx.err(`tar: You must specify one of the '-Acdtrux', '--delete' or '--test-label' options\n${MORE}`) || result(2); // prettier-ignore
    if (new Set(f.modes).size > 1) return ctx.err(`tar: You may not specify more than one '-Acdtrux', '--delete' or  '--test-label' option\n${MORE}`) || result(2); // prettier-ignore
    const file = f.f === undefined ? "-" : f.f;
    const piped = file === "-";
    const at = piped ? "" : ctx.resolve(file);
    const zone = IG.zoneFor(ctx, ctx.world.now());
    let code = 0;
    const err = (text) => {
      ctx.err(`tar: ${text}\n`);
      code = 2;
    };
    const fatal = (text) => ctx.err(`${text}${FATAL}`) || result(2);
    const finish = () => {
      if (code === 2) ctx.err(FAILED);
      ctx.world.reconcile();
      return result(code);
    };
    const change = f.transform === undefined ? null : changes(f.transform);
    if (f.transform !== undefined && !change)
      return ctx.err(`tar: Invalid transform expression\n${FATAL}`) || result(2);
    for (const list of f.X) {
      const p = ctx.resolve(list);
      if (!fs.isFile(p) || !ctx.shell.canRead(p))
        return fatal(`tar: ${list}: Cannot stat: No such file or directory\n`);
      f.exclude.push(...fs.read(p).split("\n").filter(Boolean));
    }
    const names = [];
    for (const it of items) {
      if (it.list === undefined) {
        names.push(it);
        continue;
      }
      const p = ctx.resolve(it.list);
      let text;
      if (it.list === "-" || it.list === "/dev/stdin") {
        const typed = [];
        if (ctx.io.stdin && ctx.io.stdin.tty) {
          for (let line; typeof (line = yield* ctx.ask("", { to: 2 })) === "string";) typed.push(line);
          text = typed.join("\n");
        } else text = ctx.stdin;
      } else if (!fs.isFile(p)) return fatal(`tar: ${it.list}: Cannot stat: No such file or directory\n`);
      else text = fs.read(p);
      for (const name of text.split("\n")) if (name) names.push({ dir: it.dir, name });
    }
    const outs = f.exclude.map((p) => like(p));
    if (f.vcs) outs.push(...[".git", ".gitignore", ".gitattributes", ".gitmodules", ".svn", ".hg", "CVS"].map((p) => like(p))); // prettier-ignore
    const verbose = f.v && ((mode === "c" || mode === "r" || mode === "u") && piped ? ctx.err : ctx.out);
    let wide = 19;
    /** A line of `tar tv`. */
    const line = (e) => {
      if (!(f.v > 1 || mode === "t") || !f.v) return `${e.path}\n`;
      const who = f.numeric ? `${e.uid ?? idOf(h.users, e.owner)}/${e.gid ?? idOf(h.groups, e.group)}` : `${e.owner || e.uid}/${e.group || e.gid}`; // prettier-ignore
      const size = String(e.rdev || held(e));
      wide = Math.max(wide, who.length + 1 + size.length);
      const kind = e.hard ? "h" : "";
      const mode1 = IG.modeStr({ type: e.type, mode: e.mode });
      return `${kind ? kind + mode1.slice(1) : mode1} ${who}${size.padStart(wide - who.length)} ${IG.strftime(f.full ? "%F %T" : "%F %R", e.mtime, zone)} ${e.path}${e.type === "l" ? ` -> ${e.target}` : e.hard ? ` link to ${e.hard}` : ""}\n`; // prettier-ignore
    };
    const sure = function* (word, name) {
      if (!f.w) return true;
      const answer = yield* ctx.ask(`${word} ‘${name}’?`, { to: 2, tty: true });
      return typeof answer === "string" && /^[yY]/.test(answer);
    };

    /* ================ reading an archive */
    const load = () => {
      let raw;
      if (piped) {
        if (ctx.io.stdin && ctx.io.stdin.tty) return ctx.err(`tar: Refusing to read archive contents from terminal (missing -f option?)\n${FATAL}`); // prettier-ignore
        raw = ctx.stdin;
      } else {
        const why = !h.traversable(user, at) ? "Permission denied" : !fs.exists(at) ? "No such file or directory" : !fs.isDir(at) && !ctx.shell.canRead(at) ? "Permission denied" : ""; // prettier-ignore
        if (why) return ctx.err(`tar: ${file}: Cannot open: ${why}\n${FATAL}`);
        if (fs.isDir(at)) return ctx.err(`tar: ${file}: Cannot read: Is a directory\ntar: At beginning of tape, quitting now\n${FATAL}`); // prettier-ignore
        raw = fs.read(at);
      }
      const kind = IG.compressedBy(raw);
      const asked = zipped({ ...f, a: 0 }, "");
      if (kind && asked && asked !== kind) return ctx.err(wrong(asked));
      if (!kind && asked) return ctx.err(wrong(asked));
      if (kind && piped && !asked) return ctx.err(`tar: Archive is compressed. Use ${{ gzip: "-z", bzip2: "-j", xz: "-J", zstd: "--zstd" }[kind]} option\n${FATAL}`); // prettier-ignore
      if (kind) raw = raw.slice(MARK[kind].length);
      if (raw && !raw.startsWith(TAR)) return ctx.err(`tar: This does not look like a tar archive\n${FAILED}`);
      return { kind, entries: raw ? JSON.parse(raw.slice(TAR.length)) : [] };
    };
    const wrong = (tool) =>
      `${{ gzip: "\ngzip: stdin: not in gzip format\ntar: Child returned status 1\n", bzip2: "bzip2: (stdin) is not a bzip2 file.\ntar: Child returned status 2\n", xz: "xz: (stdin): File format not recognized\ntar: Child returned status 1\n", zstd: "zstd: /*stdin*\\: unsupported format \ntar: Child returned status 1\n" }[tool]}${FATAL}`; // prettier-ignore
    /** Which entries are meant by the names on the command line; names that are not there are told at the end. */
    const chosen = () => {
      const met = names.map(() => false);
      const tests = names.map(({ name }) => {
        const bare = name.replace(/\/+$/, "");
        const re = f.wild ? like(bare, true) : null;
        return (p) => (re ? re.test(p) : p === bare || p.startsWith(`${bare}/`)) || p === bare;
      });
      const takes = (e) => {
        const p = e.path.replace(/\/$/, "");
        let hit = !names.length;
        tests.forEach((t, i) => {
          if (t(p)) hit = met[i] = true;
        });
        return hit && !outs.some((re) => re.test(p));
      };
      return { takes, missed: () => names.forEach(({ name }, i) => met[i] || err(`${name}: Not found in archive`)) };
    };
    const prefixTold = new Set();
    /** Without -P a name begins after its last ".." and its slashes. */
    const bareName = (name, what = "member names") => {
      if (f.P) return name;
      const cut = /^(?:.*(?:^|\/)\.\.(?=\/|$))?\/*/.exec(name)[0];
      if (cut && !prefixTold.has(cut + what)) {
        prefixTold.add(cut + what);
        ctx.err(`tar: Removing leading \`${cut}' from ${what}\n`);
      }
      return name.slice(cut.length) || (cut ? "." : name);
    };

    /* ================ writing an archive */
    const write = (entries, kind) => {
      const data = TAR + JSON.stringify(entries);
      const all = kind ? MARK[kind] + data : data;
      if (piped) ctx.out(all);
      else {
        const old = fs.node(at);
        if (old && old.dev) return undefined; // tar cf /dev/null
        fs.write(at, all, old ? {} : { owner: user, group: ctx.group, mode: 0o666 & ~ctx.shell.mask() });
        delete fs.node(at).origSize;
        fs.node(at).size = undefined;
      }
      return undefined;
    };
    if (mode === "c" || mode === "r" || mode === "u") {
      if (mode === "c" && !names.length && !items.length) return ctx.err(`tar: Cowardly refusing to create an empty archive\n${MORE}`) || result(2); // prettier-ignore
      const kind = zipped(f, file);
      if (piped && ctx.io.fd && ctx.io.fd[1] && ctx.io.fd[1].term) return fatal("tar: Refusing to write archive contents to terminal (missing -f option?)\n"); // prettier-ignore
      let entries = [];
      if (mode !== "c") {
        if (kind || (fs.isFile(at) && IG.compressedBy(fs.read(at))))
          return fatal("tar: Cannot update compressed archives\n");
        if (fs.exists(at)) {
          const was = load();
          if (!was) return result(2);
          ({ entries } = was);
        }
      }
      if (!piped) {
        const why = fs.isDir(at) ? "Is a directory" : IG.cannotWrite(ctx, at);
        if (why) return fatal(`tar: ${file}: Cannot open: ${why}\n`);
      }
      const newest = new Map(entries.map((e) => [e.path, e.mtime]));
      const since = f.N === undefined ? 0 : fs.exists(ctx.resolve(f.N)) && /^[./]/.test(f.N) ? fs.node(ctx.resolve(f.N)).mtime : IG.parseDate(f.N, ctx.world.now(), zone); // prettier-ignore
      const stamp = f.mtime === undefined ? null : /^[./]/.test(f.mtime) && fs.exists(ctx.resolve(f.mtime)) ? fs.node(ctx.resolve(f.mtime)).mtime : IG.parseDate(f.mtime, ctx.world.now(), zone); // prettier-ignore
      const seen = new Map(); // a file with two names is written once
      const self = piped ? null : fs.node(at);
      const removed = [];
      const { uid, gid } = { uid: (x) => idOf(h.users, x), gid: (x) => idOf(h.groups, x) };
      function* add(p, given) {
        const bare = given.replace(/\/+$/, "") || "/";
        if (outs.some((re) => re.test(bare))) return;
        const n = f.h ? fs.node(p) : fs.lnode(p);
        if (!h.traversable(user, p)) return void err(`${given}: Cannot stat: Permission denied`);
        if (!n) return void err(`${given}: Cannot stat: No such file or directory`);
        if (n === self || (!piped && fs.real(p) === fs.real(at))) return void ctx.err(`tar: ${given}: file is the archive; not dumped\n`); // prettier-ignore
        const dir = n.type === "d";
        const inner = bareName(dir ? `${bare.replace(/\/$/, "")}/` : bare);
        const path = change ? change(inner) : inner;
        if (n.type === "f" && !h.allowed(user, n, "r")) return void err(`${given}: Cannot open: Permission denied`);
        if (dir && !(h.allowed(user, n, "r") && h.allowed(user, n, "x"))) return void err(`${bare}: Cannot open: Permission denied`); // prettier-ignore
        if ((since && !dir && n.mtime < since) || (mode === "u" && !dir && newest.get(path) >= n.mtime)) return;
        if (!(yield* sure("add", given))) return;
        const [owner, group] = [f.owner === undefined ? n.owner : nameOf(h.users, f.owner), f.group === undefined ? n.group : nameOf(h.groups, f.group)]; // prettier-ignore
        /** @type {any} */
        const e = { path, type: n.type, content: n.type === "f" ? n.content : undefined, size: n.type === "f" ? n.size : undefined, target: n.target, mode: f.mode === undefined ? n.mode : modeOf(f.mode, n.mode), owner, group, uid: uid(owner), gid: gid(group), mtime: stamp ?? n.mtime }; // prettier-ignore
        if (n.type === "f" && fs.names(n) > 1) {
          if (seen.has(n)) Object.assign(e, { hard: seen.get(n), size: 0 });
          else {
            seen.set(n, path);
            bareName(given, "hard link targets");
          }
        }
        if (n.fifo) e.fifo = true;
        entries.push(e);
        if (verbose) verbose(line({ ...e, path: f.v > 1 ? path : dir ? `${bare.replace(/\/$/, "")}/` : given }));
        if (f.remove) removed.push(p);
        if (dir && !f.flat) for (const c of fs.children(p)) yield* add(c.path, `${bare.replace(/\/$/, "")}/${c.name}`);
      }
      for (const { dir, name } of names) {
        if (dir && !fs.isDir(ctx.resolve(dir))) return fatal(`tar: ${dir}: Cannot open: No such file or directory\n`);
        const inDir = dir ? ctx.resolve(dir) : ctx.cwd;
        yield* add(name.startsWith("/") || name.startsWith("~") ? VFS.norm(name, "/") : VFS.norm(name, inDir), name);
      }
      if (f.sort === "name") entries.sort((a, b) => (a.path < b.path ? -1 : 1));
      write(entries, kind);
      if (f.totals) ctx.err(`Total bytes written: ${IG.archives.size(entries)} (${IG.humanSize(IG.archives.size(entries))}iB, 11MiB/s)\n`); // prettier-ignore
      for (const p of removed.reverse()) if (fs.lexists(p) && !fs.children(p).length && ctx.shell.canDelete(p)) fs.remove(p, true); // prettier-ignore
      return finish();
    }

    if (mode === "A") {
      const all = [file, ...names.map((x) => x.name)].map((x) => (fs.isFile(ctx.resolve(x)) ? IG.archives.read(fs.read(ctx.resolve(x))) : null)); // prettier-ignore
      const missing = all.indexOf(null);
      if (missing >= 0) return fatal(`tar: ${[file, ...names.map((x) => x.name)][missing]}: Cannot open: No such file or directory\n`); // prettier-ignore
      write(all.flat(), "");
      return finish();
    }
    const got = load();
    if (!got) return result(2);
    const { takes, missed } = chosen();
    if (mode === "delete") {
      if (got.kind) return fatal("tar: Cannot update compressed archives\n");
      const left = got.entries.filter((e) => !takes(e));
      missed();
      write(left, "");
      return finish();
    }
    const strip = Number(f.strip) || 0;
    const stripped = (p) => {
      if (!strip) return p;
      const dir = p.endsWith("/");
      const parts = p.split("/").filter(Boolean).slice(strip);
      return parts.length ? parts.join("/") + (dir ? "/" : "") : "";
    };
    if (mode === "t") {
      for (const e of got.entries) {
        if (!takes(e)) continue;
        if (!f.P && /^\//.test(e.path)) bareName(e.path);
        ctx.out(line(e));
      }
      missed();
      return finish();
    }

    /* ================ taking files out of it */
    let base = f.C ? ctx.resolve(f.C) : ctx.cwd;
    if (f.C && !fs.isDir(base)) return fatal(`tar: ${f.C}: Cannot open: No such file or directory\n`);
    if (f.top) base = `${base === "/" ? "" : base}/${f.top === 1 ? VFS.base(file).replace(/\.(tar(\.\w+)?|t[gbx]z2?)$/, "") : f.top}`; // prettier-ignore
    if (f.top && !fs.isDir(base) && ctx.shell.canWrite(base)) fs.mkdirp(base, { owner: user, group: ctx.group });
    const keepsOwner = root ? !f.nosame : !!f.same;
    const keepsMode = root ? !f.noperm : !!f.p;
    const later = []; // the time and the rights of a folder come last
    const nodeOf = (e) => ({
      owner: keepsOwner && h.users[e.owner] ? e.owner : keepsOwner && e.uid !== undefined ? (nameOf(h.users, e.uid) ?? user) : user, // prettier-ignore
      group: keepsOwner && h.groups[e.group] ? e.group : keepsOwner && e.gid !== undefined ? (nameOf(h.groups, e.gid) ?? ctx.group) : ctx.group, // prettier-ignore
      mode: keepsMode ? e.mode : e.mode & ~ctx.shell.mask() & 0o777,
      ...(f.m ? {} : { mtime: e.mtime }),
    });
    const mkdir = (p, shown, opt) => {
      if (fs.isDir(p)) return true;
      const parent = VFS.parent(p);
      if (!fs.isDir(parent) && !mkdir(parent, shown.replace(/\/[^/]*$/, ""), {})) return false;
      if (!ctx.shell.canWrite(p)) return void err(`${shown}: Cannot mkdir: ${ctx.shell.refusal(p)}`);
      fs.mkdirp(p, { owner: user, group: ctx.group, mode: 0o777 & ~ctx.shell.mask(), ...opt });
      return true;
    };
    for (const e of got.entries) {
      if (!takes(e)) continue;
      const inner = stripped(bareName(e.path));
      if (!inner) continue;
      const name = change ? change(inner) : inner;
      const p = name.startsWith("/") ? VFS.norm(name, "/") : VFS.norm(name, base);
      const bare = name.replace(/\/$/, "");
      if (mode === "d") {
        const n = fs.lnode(p);
        const differs = (what) => {
          ctx.out(`${bare}: ${what}\n`);
          code = Math.max(code, 1);
        };
        if (f.v) ctx.out(`${e.path}\n`);
        if (!n) {
          ctx.err(`tar: ${bare}: Warning: Cannot stat: No such file or directory\n`);
          code = Math.max(code, 1);
          continue;
        }
        if ((n.mode & 0o7777) !== (e.mode & 0o7777) && e.type !== "l") differs("Mode differs");
        if (e.type === "f" && n.owner !== e.owner) differs("Uid differs");
        if (e.type === "f" && n.group !== e.group) differs("Gid differs");
        if (e.type === "f" && !e.hard && Math.floor(n.mtime / 1000) !== Math.floor(e.mtime / 1000)) differs("Mod time differs"); // prettier-ignore
        if (e.type === "f" && !e.hard && fs.fileSize(n) !== held(e)) differs("Size differs");
        else if (e.type === "f" && !e.hard && n.content !== e.content) differs("Contents differ");
        continue;
      }
      if (!(yield* sure("extract", e.path))) continue;
      if (verbose) (f.O ? ctx.err : verbose)(line({ ...e, path: f.v > 1 ? e.path : e.path }));
      if (f.O) {
        if (e.type === "f") ctx.out(e.content || "");
        continue;
      }
      const there = fs.lnode(p);
      if (e.type === "d") {
        if (!mkdir(p, bare, {})) continue;
        later.push([p, e]);
        continue;
      }
      if (!fs.isDir(VFS.parent(p)) && !mkdir(VFS.parent(p), bare.replace(/\/?[^/]*$/, ""), {})) {
        err(`${bare}: Cannot open: No such file or directory`);
        continue;
      }
      if (there && there.type === "d") {
        err(`${bare}: Cannot open: Is a directory`);
        continue;
      }
      if (there && f.k) {
        err(`${bare}: Cannot open: File exists`);
        continue;
      }
      if (there && f.skip) continue;
      if (there && f.newer && there.mtime >= e.mtime) {
        ctx.err(`tar: Current ‘${bare}’ is newer or same age\n`);
        continue;
      }
      if (!ctx.shell.canDelete(p)) {
        const why = ctx.shell.refusal(p);
        err(
          e.type === "l" ? `${bare}: Cannot create symlink to ‘${e.target}’: ${why}` : `${bare}: Cannot open: ${why}`,
        );
        continue;
      }
      if (there) fs.remove(p, true);
      const opt = nodeOf(e);
      if (e.type === "l") {
        fs.symlink(e.target, p, opt);
        continue;
      }
      const first = e.hard && fs.node(VFS.norm(change ? change(e.hard) : e.hard, base));
      if (first) fs.hardlink(first, p);
      else {
        const n = fs.write(p, e.content || "", { ...opt, size: e.size });
        n.mode = opt.mode;
        if (e.fifo) n.fifo = true;
      }
    }
    for (const [p, e] of later) {
      const n = fs.node(p);
      if (n) Object.assign(n, nodeOf(e));
    }
    if (mode !== "d") missed();
    return finish();
  };

  const idOf = (table, name) => (table[name] ? (table[name].uid ?? table[name].gid) : /^\d+$/.test(name) ? Number(name) : 0); // prettier-ignore
  /** --owner=0, --owner=bob, --owner=bob:1000 */
  const nameOf = (table, given) => {
    const [name] = String(given).split(":");
    if (!/^\+?\d+$/.test(name)) return name;
    return Object.keys(table).find((n) => (table[n].uid ?? table[n].gid) === Number(name)) || String(Number(name));
  };
  /** --mode=755, --mode=u+w,go-w */
  const modeOf = (text, old) => (IG.changedMode ? (IG.changedMode(text, old) ?? old) : /^[0-7]+$/.test(text) ? parseInt(text, 8) : old); // prettier-ignore
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
