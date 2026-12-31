/* The small commands around files as the GNU coreutils 8.32 have them: mkdir, rmdir, touch, chmod, chown, chgrp,
 * stat, readlink, realpath, basename, dirname, truncate and mktemp. */
(function (IG) {
  "use strict";
  const C = IG.commands;
  const { VFS } = IG;
  const done = (code) => ({ stdout: "", stderr: "", code });
  const under = (dir, name) => `${dir === "/" ? "" : dir.replace(/\/$/, "")}/${name}`;
  const octal = (mode) => (mode & 0o7777).toString(8).padStart(4, "0");
  const letters = (n, mode) => IG.modeStr(Object.assign({}, n, { mode })).slice(1);
  const TRY = (name) => `Try '${name} --help' for more information.\n`;

  /** The options of a command, or null once it has said what is wrong with them. */
  function read(ctx, argv, short, long, more) {
    const r = IG.getopt(argv, short, long, more);
    if (!r.bad) return r;
    ctx.err(`${ctx.name}: ${r.bad}\n${TRY(ctx.name)}`);
    return null;
  }
  /** Says what is wrong with the words of a call. */
  const misuse = (ctx, text) => {
    ctx.err(`${ctx.name}: ${text}\n${TRY(ctx.name)}`);
    return done(1);
  };
  /** Why nothing can be found at a path. */
  function lost(ctx, name) {
    const fs = ctx.vfs;
    const path = ctx.resolve(name);
    if (!name) return "No such file or directory";
    if (!ctx.host.traversable(ctx.user, path)) return "Permission denied";
    for (let up = VFS.parent(path); ; up = VFS.parent(up)) {
      if (fs.exists(up)) return fs.isDir(up) ? "No such file or directory" : "Not a directory";
      if (up === "/") return "No such file or directory";
    }
  }
  IG.whyLost = lost;
  /** The node of a name, or the reason why there is none: {n, path} or {why}. */
  function find(ctx, name, follow = true) {
    const fs = ctx.vfs;
    const path = ctx.resolve(name);
    const n = ctx.host.traversable(ctx.user, path) && name ? (follow || /.\/$/.test(name) ? fs.node(path) : fs.lnode(path)) : null; // prettier-ignore
    if (!n) return { why: lost(ctx, name) };
    if (/.\/$/.test(name) && n.type !== "d") return { why: "Not a directory" };
    return { n, path: fs.real(path, follow) || path };
  }
  const attrs = (n, re) => re.test(n.attrs || "");

  /* ================================================================ modes */
  const ALL = 0o7777;
  const WHO = { u: 0o4700, g: 0o2070, o: 0o1007, a: ALL };
  const BITS = { r: 0o444, w: 0o222, x: 0o111, X: 0, s: 0o6000, t: 0o1000 };
  /** Reads "u+x,go-w" or "755" into steps, or null when it is not a mode (mode_compile of gnulib). */
  function compiled(text) {
    if (/^[0-7]+$/.test(text)) {
      const value = parseInt(text, 8);
      if (value > ALL) return null;
      return [{ op: "=", who: ALL, value, mentioned: text.length < 5 ? (value & 0o6000) | 0o1777 : ALL }];
    }
    const steps = [];
    for (const clause of text.split(",")) {
      const m = /^([ugoa]*)((?:[-+=](?:[0-7]+|[ugo]|[rwxXst]*))+)$/.exec(clause);
      if (!m) return null;
      const who = [...m[1]].reduce((bits, c) => bits | WHO[c], 0);
      for (const [, op, what] of m[2].matchAll(/([-+=])([0-7]+|[ugo]|[rwxXst]*)/g)) {
        if (/^[0-7]/.test(what)) {
          const value = parseInt(what, 8);
          if (who || value > ALL) return null;
          steps.push({ op, who: ALL, value, mentioned: ALL });
          continue;
        }
        const copy = /^[ugo]$/.test(what);
        const value = copy ? WHO[what] & 0o777 : [...what].reduce((bits, c) => bits | BITS[c], 0);
        steps.push({ op, who, value, copy, any: what.includes("X"), mentioned: who ? who & value : value });
      }
    }
    return steps;
  }
  /** What a mode becomes (mode_adjust of gnulib). */
  function adjusted(old, dir, umask, steps) {
    let mode = old & ALL;
    for (const s of steps) {
      const kept = (dir ? 0o6000 : 0) & ~s.mentioned;
      let { value } = s;
      if (s.copy) {
        value &= mode;
        value |= (value & 0o444 ? 0o444 : 0) | (value & 0o222 ? 0o222 : 0) | (value & 0o111 ? 0o111 : 0);
      }
      if (s.any && (mode & 0o111 || dir)) value |= 0o111;
      value &= (s.who || ~umask) & ~kept;
      if (s.op === "=") mode = (mode & ((s.who ? ~s.who : 0) | kept)) | value;
      else if (s.op === "+") mode |= value;
      else mode &= ~value;
    }
    return mode & ALL;
  }
  /** The mode that a text makes out of an old one (tar --mode, install -m), or null. */
  IG.changedMode = (text, old, { dir = false, umask = 0o022 } = {}) => {
    const steps = compiled(String(text));
    return steps && adjusted(old, dir, umask, steps);
  };

  const CHMOD = { "changes": "c", "no-preserve-root": "", "preserve-root": "", "quiet": "f", "recursive": "R", "reference": ":", "silent": "f", "verbose": "v" }; // prettier-ignore
  C.chmod = (argv, ctx) => {
    const { vfs: fs } = ctx;
    // "-x" and "-rw" are modes, not options
    let spec = "";
    const rest = [];
    const end = argv.indexOf("--");
    argv.forEach((a, i) => {
      if (/^-[rwxXstugoa,+=0-7]/.test(a) && (end < 0 || i < end)) spec += (spec ? "," : "") + a;
      else rest.push(a);
    });
    const r = read(ctx, rest, "Rcfv", CHMOD);
    if (!r) return done(1);
    const { f, pos } = r;
    const surprises = !!spec;
    if (f.reference !== undefined) {
      if (spec) return misuse(ctx, "cannot combine mode and --reference options");
    } else if (!spec) spec = pos.shift() || "";
    if (!pos.length) return misuse(ctx, !spec || surprises ? "missing operand" : `missing operand after ‘${spec}’`);
    let steps;
    if (f.reference !== undefined) {
      const { n, why } = find(ctx, f.reference);
      if (!n) {
        ctx.err(`chmod: failed to get attributes of ${IG.quoteaf(f.reference)}: ${why}\n`);
        return done(1);
      }
      steps = [{ op: "=", who: ALL, value: n.mode & ALL, mentioned: ALL }];
    } else steps = compiled(spec);
    if (!steps) return misuse(ctx, `invalid mode: ‘${spec}’`);
    const umask = ctx.shell.mask();
    let code = 0;
    const no = (text) => {
      if (!f.f) ctx.err(`chmod: ${text}\n`);
      code = 1;
    };
    const told = (shown, how, n, old, now) => {
      if (how === "failed" ? f.v : f.v || (f.c && how === "changed")) {
        const [a, b] = [`${octal(old)} (${letters(n, old)})`, `${octal(now)} (${letters(n, now)})`];
        if (how === "changed") ctx.out(`mode of ${IG.quoteaf(shown)} changed from ${a} to ${b}\n`);
        else if (how === "kept") ctx.out(`mode of ${IG.quoteaf(shown)} retained as ${b}\n`);
        else ctx.out(`failed to change mode of ${IG.quoteaf(shown)} from ${a} to ${b}\n`);
      }
    };
    const NONE = { type: "f", mode: 0 };
    const change = (n, shown, path) => {
      if (n.type === "l") return;
      const old = n.mode & ALL;
      const now = adjusted(old, n.type === "d", umask, steps);
      if ((ctx.user !== "root" && n.owner !== ctx.user) || attrs(n, /[ia]/)) {
        no(`changing permissions of ${IG.quoteaf(shown)}: Operation not permitted`);
        told(shown, "failed", n, old, now);
      } else {
        fs.chmod(path, now);
        told(shown, old === now ? "kept" : "changed", n, old, now);
        const naive = adjusted(old, n.type === "d", 0, steps);
        if (surprises && now & ~naive)
          no(`${IG.quotef(shown)}: new permissions are ${letters(n, now)}, not ${letters(n, naive)}`);
      }
      if (!f.R || n.type !== "d") return;
      if (!ctx.shell.canRead(path)) return no(`cannot read directory ${IG.quoteaf(shown)}: Permission denied`);
      for (const c of fs.children(path)) change(c.node, under(shown, c.name), c.path);
    };
    for (const name of pos) {
      const { n, why, path } = find(ctx, name);
      if (n) change(n, name, path);
      else if (fs.isLink(ctx.resolve(name))) {
        no(`cannot operate on dangling symlink ${IG.quoteaf(name)}`);
        told(name, "failed", NONE, 0, 0);
      } else {
        no(`cannot access ${IG.quoteaf(name)}: ${why}`);
        told(name, "failed", NONE, 0, 0);
      }
    }
    return done(code);
  };

  /* ================================================================ owners */
  const CHOWN = { "changes": "c", "dereference": "", "from": ":", "no-dereference": "h", "no-preserve-root": "", "preserve-root": "", "quiet": "f", "recursive": "R", "reference": ":", "silent": "f", "verbose": "v" }; // prettier-ignore
  const number = (text) => /^\+?\d+$/.test(text);
  /** "bob:staff" as {user, group} (names where the host knows them, else the numbers), or {why}. */
  function whom(h, text) {
    const at = text.includes(":") ? text.indexOf(":") : -1;
    const read = (sep) => {
      const [u, g] = sep < 0 ? [text, null] : [text.slice(0, sep), text.slice(sep + 1)];
      const user = !u ? null : h.users[u] ? u : number(u) ? named(h.users, "uid", u) : undefined;
      if (user === undefined) return { why: `invalid user: ‘${text}’` };
      if (g === "" && u) {
        if (!h.users[user]) return { why: `invalid spec: ‘${text}’` };
        return { user, group: h.primaryGroup(user) };
      }
      const group = !g ? null : h.groups[g] ? g : number(g) ? named(h.groups, "gid", g) : undefined;
      if (group === undefined) return { why: `invalid group: ‘${text}’` };
      return { user, group };
    };
    const first = read(at);
    // the old spelling: chown bob.staff
    if (first.why && at < 0 && text.includes(".")) {
      const second = read(text.indexOf("."));
      if (!second.why) return second;
    }
    return first;
  }
  const named = (list, id, text) => Object.keys(list).find((n) => list[n][id] === Number(text)) || String(Number(text));
  function chown(argv, ctx) {
    const { vfs: fs, host: h, name: cmd } = ctx;
    const r = read(ctx, argv, "RcfhvHLP", cmd === "chgrp" ? Object.assign({}, CHOWN, { from: undefined }) : CHOWN);
    if (!r) return done(1);
    const { f, pos } = r;
    const spec = f.reference === undefined ? pos.shift() : undefined;
    if (f.reference === undefined && spec === undefined) return misuse(ctx, "missing operand");
    if (!pos.length) return misuse(ctx, spec === undefined ? "missing operand" : `missing operand after ‘${spec}’`);
    /** @type {any} */
    let to;
    if (f.reference !== undefined) {
      const { n, why } = find(ctx, f.reference);
      if (!n) {
        ctx.err(`${cmd}: failed to get attributes of ${IG.quoteaf(f.reference)}: ${why}\n`);
        return done(1);
      }
      to = cmd === "chgrp" ? { user: null, group: n.group } : { user: n.owner, group: n.group };
    } else if (cmd === "chgrp") {
      const group = h.groups[spec] ? spec : number(spec) ? named(h.groups, "gid", spec) : spec ? undefined : null;
      to = group === undefined ? { why: `invalid group: ‘${spec}’` } : { user: null, group };
    } else to = whom(h, spec);
    const only = f.from === undefined ? {} : whom(h, f.from);
    if (to.why || only.why) {
      ctx.err(`${cmd}: ${to.why || only.why}\n`);
      return done(1);
    }
    let code = 0;
    const no = (text) => {
      if (!f.f) ctx.err(`${cmd}: ${text}\n`);
      code = 1;
    };
    const spelled = (user, group) => [user, group].filter((x) => x !== null && x !== undefined).join(":");
    const thing = to.user || !to.group ? "ownership" : "group";
    const told = (shown, how, old) => {
      if (!(f.v || (f.c && how === "changed"))) return;
      const [now, was] = [spelled(to.user, to.group), old && spelled(to.user && old.owner, to.group && old.group)];
      const name = IG.quoteaf(shown);
      if (!now)
        ctx.out(how === "failed" ? `failed to change ownership of ${name}\n` : `ownership of ${name} retained\n`); // prettier-ignore
      else if (how === "changed") ctx.out(`changed ${thing} of ${name} from ${was} to ${now}\n`);
      else if (how === "kept") ctx.out(`${thing} of ${name} retained as ${now}\n`);
      else ctx.out(`failed to change ${thing} of ${name}${was ? ` from ${was}` : ""} to ${now}\n`);
    };
    const change = (n, shown, path, top) => {
      if (f.R && n.type === "d" && (top || !fs.isLink(path))) {
        if (!ctx.shell.canRead(path)) no(`cannot read directory ${IG.quoteaf(shown)}: Permission denied`);
        else for (const c of fs.children(path)) change(c.node, under(shown, c.name), c.path, false);
      }
      const old = { owner: n.owner, group: n.group };
      if ((only.user && only.user !== n.owner) || (only.group && only.group !== n.group)) return told(shown, "kept", old); // prettier-ignore
      const may =
        ctx.user === "root" ||
        (n.owner === ctx.user && (!to.user || to.user === n.owner) && (!to.group || h.inGroup(ctx.user, to.group)));
      if (!may || attrs(n, /[ia]/)) {
        no(`changing ${thing} of ${IG.quoteaf(shown)}: Operation not permitted`);
        return told(shown, "failed", old);
      }
      if (to.user) n.owner = to.user;
      if (to.group) n.group = to.group;
      if ((to.user || to.group) && n.type === "f") n.mode &= n.mode & 0o010 ? ~0o6000 : ~0o4000;
      n.ctime = ctx.world.now();
      told(shown, (to.user && to.user !== old.owner) || (to.group && to.group !== old.group) ? "changed" : "kept", old);
    };
    for (const name of pos) {
      const { n, why, path } = find(ctx, name, !(f.h || (f.R && !f.H && !f.L)));
      if (n) {
        change(n, name, path, true);
        continue;
      }
      no(`${!f.h && fs.isLink(ctx.resolve(name)) ? "cannot dereference" : "cannot access"} ${IG.quoteaf(name)}: ${why}`); // prettier-ignore
      told(name, "failed", null);
    }
    return done(code);
  }
  C.chown = chown;
  C.chgrp = chown;

  /* ================================================================ mkdir, rmdir */
  C.mkdir = (argv, ctx) => {
    const { vfs: fs, host: h } = ctx;
    const r = read(ctx, argv, "m:pvZ", { context: "?", mode: "m", parents: "p", verbose: "v" });
    if (!r) return done(1);
    const { f, pos } = r;
    if (!pos.length) return misuse(ctx, "missing operand");
    const umask = ctx.shell.mask();
    const mode = f.m === undefined ? 0o777 & ~umask : IG.changedMode(f.m, 0o777, { dir: true, umask });
    if (mode === null) {
      ctx.err(`mkdir: invalid mode ‘${f.m}’\n`);
      return done(1);
    }
    let code = 0;
    const own = { owner: ctx.user, group: ctx.group };
    for (const name of pos) {
      const no = (shown, why) => {
        ctx.err(`mkdir: cannot create directory ‘${shown}’: ${why}\n`);
        code = 1;
      };
      const made = (shown, how) => {
        const path = ctx.resolve(shown);
        fs.mkdirp(path, Object.assign({}, own, { mode: how }));
        if (f.v) ctx.out(`mkdir: created directory ${IG.quoteaf(shown)}\n`);
      };
      const may = (shown) => {
        const path = ctx.resolve(shown);
        if (!h.traversable(ctx.user, path)) return "Permission denied";
        return h.canWriteFile(ctx.user, path) ? null : ctx.shell.refusal(path);
      };
      if (!name) {
        no(name, "No such file or directory");
        continue;
      }
      const plain = name.replace(/(.)\/+$/, "$1");
      if (f.p) {
        // each folder on the way is made with the usual rights (and always open to its owner)
        const parts = plain.split("/");
        let bad = false;
        for (let i = 1; i < parts.length && !bad; i++) {
          const shown = parts.slice(0, i).join("/");
          if (!shown || fs.isDir(ctx.resolve(shown))) continue;
          const why = fs.lexists(ctx.resolve(shown)) ? "Not a directory" : may(shown);
          if (why) bad = true;
          if (why) no(shown, why);
          else made(shown, (0o777 & ~umask) | 0o300);
        }
        if (bad) continue;
        if (fs.isDir(ctx.resolve(plain))) continue;
      }
      const why = fs.lexists(ctx.resolve(plain))
        ? "File exists"
        : fs.isDir(VFS.parent(ctx.resolve(plain)))
          ? may(plain)
          : lost(ctx, plain);
      if (why) no(name, why);
      else made(name, mode);
    }
    return done(code);
  };

  C.rmdir = (argv, ctx) => {
    const { vfs: fs } = ctx;
    const r = read(ctx, argv, "pv", { "ignore-fail-on-non-empty": "", "parents": "p", "verbose": "v" });
    if (!r) return done(1);
    const { f, pos } = r;
    if (!pos.length) return misuse(ctx, "missing operand");
    let code = 0;
    const why = (name) => {
      const { n, why: gone, path } = find(ctx, name, false);
      if (!n) return gone;
      if (n.type !== "d") return "Not a directory";
      if (/(^|\/)\.\/*$/.test(name)) return "Invalid argument";
      if (path === "/") return "Device or resource busy";
      if (!ctx.shell.canDelete(path)) return "Permission denied";
      return fs.children(path).length ? "Directory not empty" : null;
    };
    const quiet = (text) => f["ignore-fail-on-non-empty"] && text === "Directory not empty";
    for (const name of pos) {
      if (f.v) ctx.out(`rmdir: removing directory, ${IG.quoteaf(name)}\n`);
      const bad = why(name);
      if (bad) {
        if (quiet(bad)) continue;
        ctx.err(`rmdir: failed to remove ${IG.quoteaf(name)}: ${bad}\n`);
        code = 1;
        continue;
      }
      fs.remove(ctx.resolve(name));
      if (!f.p) continue;
      for (let up = name.replace(/\/+$/, ""); up.includes("/");) {
        up = up.slice(0, up.lastIndexOf("/")).replace(/\/+$/, "");
        if (!up) break;
        if (f.v) ctx.out(`rmdir: removing directory, ${IG.quoteaf(up)}\n`);
        const no = why(up);
        if (no) {
          if (quiet(no)) break;
          ctx.err(`rmdir: failed to remove directory ${IG.quoteaf(up)}: ${no}\n`);
          code = 1;
          break;
        }
        fs.remove(ctx.resolve(up));
      }
    }
    return done(code);
  };

  /* ================================================================ touch */
  const TOUCH = { "date": "d", "no-create": "c", "no-dereference": "h", "reference": "r", "time": ":" };
  C.touch = (argv, ctx) => {
    const { vfs: fs } = ctx;
    const r = read(ctx, argv, "acd:fhmr:t:", TOUCH);
    if (!r) return done(1);
    const { f, pos } = r;
    const fail = (text) => {
      ctx.err(`touch: ${text}\n`);
      return done(1);
    };
    const now = ctx.world.now();
    const zone = IG.zoneFor(ctx, now);
    if (f.time !== undefined) {
      const kinds = { atime: "a", access: "a", use: "a", mtime: "m", modify: "m" };
      const hit = Object.keys(kinds).filter((k) => k.startsWith(f.time));
      if (!hit.length || !f.time)
        return misuse(ctx, `invalid argument ‘${f.time}’ for ‘--time’\nValid arguments are:\n  - ‘atime’, ‘access’, ‘use’\n  - ‘mtime’, ‘modify’`); // prettier-ignore
      f[kinds[hit[0]]] = 1;
    }
    const [access, modify] = [f.a || !f.m, f.m || !f.a];
    if (f.t !== undefined && (f.d !== undefined || f.r !== undefined))
      return misuse(ctx, "cannot specify times from more than one source");
    let when = [now, now]; // read, written
    if (f.r !== undefined) {
      const { n, why } = find(ctx, f.r, !f.h);
      if (!n) return fail(`failed to get attributes of ${IG.quoteaf(f.r)}: ${why}`);
      when = [n.atime ?? n.mtime, n.mtime];
    }
    if (f.d !== undefined) {
      when = when.map((t) => IG.parseDate(f.d, t, zone));
      if (isNaN(when[1])) return fail(`invalid date format ‘${f.d}’`);
    }
    if (f.t !== undefined) {
      const m = /^(\d\d)?(\d\d)?(\d\d)(\d\d)(\d\d)(\d\d)(?:\.(\d\d))?$/.exec(f.t); // [[CC]YY]MMDDhhmm[.ss]
      const year = !m || !m[1] ? new Date(now).getUTCFullYear() : m[2] ? +(m[1] + m[2]) : +m[1] + (+m[1] < 69 ? 2000 : 1900); // prettier-ignore
      const t = m ? IG.parseDate(`${year}-${m[3]}-${m[4]} ${m[5]}:${m[6]}:${m[7] || "00"}`, now, zone) : NaN;
      if (isNaN(t)) return fail(`invalid date format ‘${f.t}’`);
      when = [t, t];
    }
    if (!pos.length) return misuse(ctx, "missing file operand");
    let code = 0;
    const set = (n) => {
      if (access) n.atime = when[0];
      else n.atime ??= n.mtime;
      if (modify) n.mtime = when[1];
      n.ctime = now;
    };
    for (const name of pos) {
      const no = (text) => {
        ctx.err(`touch: ${text}\n`);
        code = 1;
      };
      if (name === "-") continue;
      const { n, why } = find(ctx, name, !f.h);
      if (n) {
        const mine = ctx.user === "root" || n.owner === ctx.user;
        const given = f.d !== undefined || f.t !== undefined || f.r !== undefined;
        if (attrs(n, /[ia]/) && !(attrs(n, /a/) && !given))
          no(`cannot touch ${IG.quoteaf(name)}: Operation not permitted`); // prettier-ignore
        else if (mine || (!given && ctx.host.allowed(ctx.user, n, "w"))) set(n);
        else if (ctx.host.allowed(ctx.user, n, "w"))
          no(`setting times of ${IG.quoteaf(name)}: Operation not permitted`);
        else no(`cannot touch ${IG.quoteaf(name)}: Permission denied`);
        continue;
      }
      if (f.c || f.h) {
        if (f.h && !f.c) no(`setting times of ${IG.quoteaf(name)}: ${why}`);
        continue;
      }
      const path = ctx.resolve(name);
      const real = fs.real(path) || path;
      const bad = /.\/$/.test(name)
        ? "No such file or directory"
        : !fs.isDir(VFS.parent(real))
          ? lost(ctx, name)
          : ctx.shell.canWrite(path)
            ? null
            : ctx.shell.refusal(path);
      if (bad) no(`${/.\/$/.test(name) ? "setting times of" : "cannot touch"} ${IG.quoteaf(name)}: ${bad}`);
      else set(fs.write(path, "", { owner: ctx.user, group: ctx.group, mode: 0o666 & ~ctx.shell.mask() }));
    }
    ctx.world.reconcile();
    return done(code);
  };

  /* ================================================================ stat */
  const KIND = (n, size) => {
    if (n.type === "d") return "directory";
    if (n.type === "l") return "symbolic link";
    if (n.fifo) return "fifo";
    if (n.socket) return "socket";
    if (n.dev) return n.block ? "block special file" : "character special file";
    return size ? "regular file" : "regular empty file";
  };
  const TYPE = (n) => ({ "d": 0o40000, "l": 0o120000 })[n.type] || (n.fifo ? 0o10000 : n.socket ? 0o140000 : n.dev ? (n.block ? 0o60000 : 0o20000) : 0o100000); // prettier-ignore
  const STAT = { "cached": ":", "dereference": "L", "file-system": "f", "format": "c", "printf": ":", "terse": "t" };
  const ESCAPES = { "a": "\x07", "b": "\b", "e": "\x1b", "f": "\f", "n": "\n", "r": "\r", "t": "\t", "v": "\v", "\\": "\\", '"': '"' }; // prettier-ignore
  C.stat = (argv, ctx) => {
    const { vfs: fs, host: h } = ctx;
    const r = read(ctx, argv, "c:fLt", STAT);
    if (!r) return done(1);
    const { f, pos } = r;
    if (!pos.length) return misuse(ctx, "missing operand");
    const format = f.printf ?? f.c;
    let code = 0;
    const uid = (name) => (h.users[name] ? h.users[name].uid : Number(name) || 0);
    const gid = (name) => (h.groups[name] ? h.groups[name].gid : Number(name) || 0);
    const time = (t) => IG.strftime("%F %T.%N %z", t, IG.zoneFor(ctx, t));
    const context = (path) => (IG.selinux && IG.selinux.on(h) ? IG.selinux.label(h, path) : "");
    const facts = (name, n, path) => {
      const size = n.type === "f" && !n.fifo && !n.dev ? fs.fileSize(n) : n.type === "d" ? 4096 : n.type === "l" ? n.target.length : 0; // prettier-ignore
      const m = IG.storageFor(h, path);
      const [read, change, born] = [n.atime ?? n.mtime, n.ctime ?? n.mtime, n.born ?? Math.min(n.mtime, n.ctime ?? n.mtime)]; // prettier-ignore
      const [major, minor] = n.rdev ? n.rdev.split(", ").map(Number) : [0, 0];
      const secs = (t) => String(Math.floor(t / 1000));
      const own = IG.deviceOf(h, path); // the disk that the file lies on
      return {
        a: (n.mode & ALL).toString(8),
        A: IG.modeStr(n),
        b: String(fs.blocks(n) * 2),
        B: "512",
        C: context(path) || "?",
        d: String(own),
        D: own.toString(16),
        f: (TYPE(n) | (n.mode & ALL)).toString(16),
        F: KIND(n, size),
        g: String(gid(n.group)),
        G: h.groups[n.group] ? n.group : "UNKNOWN",
        h: String(n.type === "d" ? 2 + fs.children(path).filter((c) => c.dir).length : fs.names(n)),
        i: String(IG.inode(n, path) % (n.dev ? 600 : Infinity)),
        m: m.target,
        n: name,
        N: IG.quoteaf(name) + (n.type === "l" ? ` -> ${IG.quoteaf(n.target)}` : ""),
        o: n.block && h.os === "rhel" ? "512" : "4096",
        s: String(size),
        t: major.toString(16),
        T: minor.toString(16),
        u: String(uid(n.owner)),
        U: h.users[n.owner] ? n.owner : "UNKNOWN",
        w: n.dev && h.os !== "rhel" ? "-" : time(born),
        W: secs(born),
        x: time(read),
        X: secs(read),
        y: time(n.mtime),
        Y: secs(n.mtime),
        z: time(change),
        Z: secs(change),
      };
    };
    const disk = (name, path) => {
      const m = IG.storageFor(h, path);
      const type = { "ext4": ["ext2/ext3", "ef53"], "xfs": ["xfs", "58465342"], "tmpfs": ["tmpfs", "1021994"], "overlay": ["overlayfs", "794c7630"], "devtmpfs": ["tmpfs", "1021994"] }[m.type] || [m.type, "0"]; // prettier-ignore
      const [all, free] = [Math.floor(m.size / 4096), Math.floor((m.size - m.used) / 4096)];
      const files = Math.floor(m.size / 16384);
      return {
        a: String(Math.floor(free * 0.95)),
        b: String(all),
        c: String(files),
        d: String(Math.floor(files * 0.93)),
        f: String(free),
        i: IG.util.hex(`fs:${h.name}:${m.target}`, 16),
        l: "255",
        n: name,
        s: "4096",
        S: "4096",
        t: type[1],
        T: type[0],
      };
    };
    /** %[flags][width][.precision]letter of a format; what is unknown shows "?". */
    const filled = (text, facts) =>
      text.replace(
        /%([-+ #0']*)(\d*)(?:\.(\d*))?([a-zA-Z%])?|\\([abefnrtv\\"]|[0-7]{1,3}|x[0-9a-fA-F]{1,2}|[^]?)/g,
        (all, flags, width, cut, letter, escape) => {
          // prettier-ignore
          if (escape !== undefined) {
          if (f.printf === undefined) return all;
          if (ESCAPES[escape] !== undefined) return ESCAPES[escape];
          if (/^[0-7]/.test(escape)) return String.fromCharCode(parseInt(escape, 8) & 255);
          if (/^x./.test(escape)) return String.fromCharCode(parseInt(escape.slice(1), 16));
          ctx.err(`stat: warning: ${escape ? `unrecognized escape '\\${escape}'` : "backslash at end of format"}\n`);
          return escape || "\\";
        }
          if (!letter) return all;
          if (letter === "%") return "%";
          let value = facts[letter] ?? "?";
          const numeric = /^[0-9a-f]+$/.test(value) && !/[nNmFUGACTwxyz]/.test(letter);
          if (flags.includes("#") && letter === "a") value = `0${value}`;
          if (flags.includes("#") && /[DftT]/.test(letter)) value = `0x${value}`;
          if (cut !== undefined && !numeric) value = value.slice(0, Number(cut) || 0);
          else if (cut !== undefined && /[XYZW]/.test(letter))
            value += Number(cut) ? `.${"0".repeat(Number(cut))}` : "";
          if (flags.includes("+") && numeric) value = `+${value}`;
          const size = Number(width) || 0;
          if (flags.includes("-")) return value.padEnd(size);
          return value.padStart(size, flags.includes("0") && numeric ? "0" : " ");
        },
      );
    const TERSE = "%n %s %b %f %u %g %D %i %h %t %T %X %Y %Z %W %o";
    const LONG = (n, path) =>
      "  File: %@\n  Size: %-10s\tBlocks: %-10b IO Block: %-6o %F\n" +
      `Device: %Dh/%dd\tInode: %-10i  Links: %-5h${n.dev ? " Device type: %t,%T" : ""}\n` +
      `Access: (%04a/%10.10A)  Uid: (%5u/%8U)   Gid: (%5g/%8G)\n` +
      `${context(path) ? "Context: %C\n" : ""}Access: %x\nModify: %y\nChange: %z\n Birth: %w`;
    const DISK =
      '  File: "%n"\n    ID: %-8i Namelen: %-7l Type: %T\nBlock size: %-10s Fundamental block size: %S\n' +
      "Blocks: Total: %-10b Free: %-10f Available: %a\nInodes: Total: %-10c Free: %d";
    for (const name of pos) {
      const { n, why, path } = find(ctx, name, !!(f.L || f.f));
      if (!n) {
        ctx.err(f.f ? `stat: cannot read file system information for ${IG.quoteaf(name)}: ${why}\n` : `stat: cannot statx ${IG.quoteaf(name)}: ${why}\n`); // prettier-ignore
        code = 1;
        continue;
      }
      const list = f.f ? disk(name, path) : facts(name, n, path);
      const plain = f.f ? DISK : LONG(n, path);
      const text = format ?? (f.t ? (f.f ? "%n %i %l %t %s %S %b %f %a %c %d" : TERSE) : plain);
      const shown = IG.quotef(name) + (n.type === "l" && !f.L ? ` -> ${IG.quotef(n.target)}` : "");
      const parts = text === plain ? text.split("%@") : [text];
      ctx.out(parts.map((part) => filled(part, list)).join(shown) + (f.printf === undefined ? "\n" : ""));
    }
    return done(code);
  };

  /* ================================================================ readlink, realpath */
  /** The place behind a name: `how` "e" (everything must exist), "f" (all but the last), "m" (nothing must). */
  function canonical(ctx, name, how) {
    const fs = ctx.vfs;
    if (!name) return { why: "No such file or directory" };
    const path = ctx.resolve(name);
    const real = fs.real(path);
    if (real && fs.exists(real)) return /.\/$/.test(name) && !fs.isDir(real) && how !== "m" ? { why: "Not a directory" } : { path: real }; // prettier-ignore
    if (how === "m") {
      // as far as it exists, then the rest as it was typed
      const rest = [];
      for (let up = path; ; up = VFS.parent(up)) {
        const at = fs.real(up);
        if (at && fs.exists(at)) return { path: rest.reduce(under, at) };
        rest.unshift(VFS.base(up));
      }
    }
    if (how === "e") return { why: lost(ctx, name) };
    const link = fs.lnode(path);
    if (link && link.type === "l") {
      const to = VFS.norm(link.target, VFS.parent(fs.real(path, false) || path));
      if (to === path) return { why: "Too many levels of symbolic links" };
      return canonical(ctx, to, how);
    }
    const dir = fs.real(VFS.parent(path));
    if (dir && fs.isDir(dir)) return { path: under(dir, VFS.base(path)) };
    return { why: lost(ctx, name) };
  }
  const READLINK = { "canonicalize": "f", "canonicalize-existing": "e", "canonicalize-missing": "m", "no-newline": "n", "quiet": "q", "silent": "s", "verbose": "v", "zero": "z" }; // prettier-ignore
  C.readlink = (argv, ctx) => {
    const r = read(ctx, argv, "efmnqsvz", READLINK);
    if (!r) return done(1);
    const { f, pos, said } = r;
    if (!pos.length) return misuse(ctx, "missing operand");
    const loud = (said.filter(([k]) => /^[qsv]$/.test(k)).pop() || [""])[0] === "v";
    const how = (said.filter(([k]) => /^[efm]$/.test(k)).pop() || [""])[0];
    if (f.n && pos.length > 1) ctx.err("readlink: ignoring --no-newline with multiple arguments\n");
    const end = f.z ? "\0" : f.n && pos.length === 1 ? "" : "\n";
    let code = 0;
    for (const name of pos) {
      /** @type {{path?: string, why?: string}} */
      let got;
      if (how) got = canonical(ctx, name, how);
      else {
        const { n, why } = find(ctx, name, false);
        got = !n ? { why } : n.type === "l" ? { path: n.target } : { why: "Invalid argument" };
      }
      if (got.path !== undefined) {
        ctx.out(got.path + end);
        continue;
      }
      code = 1;
      if (loud) ctx.err(`readlink: ${IG.quotef(name)}: ${got.why}\n`);
    }
    return done(code);
  };
  const REALPATH = { "canonicalize-existing": "e", "canonicalize-missing": "m", "logical": "L", "physical": "P", "quiet": "q", "relative-base": ":", "relative-to": ":", "strip": "s", "no-symlinks": "s", "zero": "z" }; // prettier-ignore
  C.realpath = (argv, ctx) => {
    const r = read(ctx, argv, "eLmPqsz", REALPATH);
    if (!r) return done(1);
    const { f, pos } = r;
    if (!pos.length) return misuse(ctx, "missing operand");
    const how = f.e ? "e" : f.m ? "m" : "f";
    const at = (name) => {
      if (!f.s) return canonical(ctx, name, how);
      const got = canonical(ctx, name, how);
      return got.why ? got : { path: ctx.resolve(name) };
    };
    const inside = (dir, path) => dir === "/" || path === dir || path.startsWith(`${dir}/`);
    const bases = {};
    for (const k of ["relative-to", "relative-base"]) {
      if (f[k] === undefined) continue;
      const got = at(f[k]);
      const why = got.why || (how === "e" && !ctx.vfs.isDir(got.path) ? "Not a directory" : "");
      if (why) {
        ctx.err(`realpath: ${IG.quotef(f[k])}: ${why}\n`);
        return done(1);
      }
      bases[k] = got.path;
    }
    const base = bases["relative-base"];
    const to = bases["relative-to"] ?? base;
    const relative = (path) => {
      if (to === undefined || (base !== undefined && (!inside(base, path) || !inside(base, to)))) return path;
      const [a, b] = [to, path].map((x) => x.split("/").filter(Boolean));
      let same = 0;
      while (same < a.length && same < b.length && a[same] === b[same]) same++;
      return [...a.slice(same).map(() => ".."), ...b.slice(same)].join("/") || ".";
    };
    let code = 0;
    for (const name of pos) {
      const { path, why } = at(name);
      if (path !== undefined) ctx.out(relative(path) + (f.z ? "\0" : "\n"));
      else {
        if (!f.q) ctx.err(`realpath: ${IG.quotef(name)}: ${why}\n`);
        code = 1;
      }
    }
    return done(code);
  };

  /* ================================================================ basename, dirname */
  C.basename = (argv, ctx) => {
    const r = read(ctx, argv, "as:z", { multiple: "a", suffix: "s", zero: "z" }, { posix: true });
    if (!r) return done(1);
    const { f, pos } = r;
    if (!pos.length) return misuse(ctx, "missing operand");
    const many = f.a || f.s !== undefined;
    if (!many && pos.length > 2) return misuse(ctx, `extra operand ‘${pos[2]}’`);
    const suffix = f.s ?? (many ? "" : pos[1] || "");
    for (const name of many ? pos : pos.slice(0, 1)) {
      let base = name && (name.replace(/\/+$/, "").split("/").pop() || "/");
      if (suffix && base !== suffix && base.endsWith(suffix)) base = base.slice(0, -suffix.length);
      ctx.out(base + (f.z ? "\0" : "\n"));
    }
    return done(0);
  };
  C.dirname = (argv, ctx) => {
    const r = read(ctx, argv, "z", { zero: "z" }, { posix: true });
    if (!r) return done(1);
    if (!r.pos.length) return misuse(ctx, "missing operand");
    for (const name of r.pos) {
      const plain = name.replace(/\/+$/, "");
      const dir = !plain && name ? "/" : plain.includes("/") ? plain.slice(0, plain.lastIndexOf("/")).replace(/\/+$/, "") || "/" : "."; // prettier-ignore
      ctx.out(dir + (r.f.z ? "\0" : "\n"));
    }
    return done(0);
  };

  /* ================================================================ truncate, mktemp */
  const UNIT = { "": 1, "K": 1024, "M": 1024 ** 2, "G": 1024 ** 3, "T": 1024 ** 4, "P": 1024 ** 5 };
  C.truncate = (argv, ctx) => {
    const { vfs: fs } = ctx;
    const r = read(ctx, argv, "cor:s:", { "io-blocks": "o", "no-create": "c", "reference": "r", "size": "s" });
    if (!r) return done(1);
    const { f, pos } = r;
    const fail = (text) => {
      ctx.err(`truncate: ${text}\n`);
      return done(1);
    };
    let [how, size] = ["", 0];
    if (f.s !== undefined) {
      const m = /^\s*([-+<>/%]?)\s*(\d+)(?:([KMGTP])(iB|B)?|([kmgtp])(iB|B)?)?$/.exec(f.s);
      if (!m) return fail(`Invalid number: ‘${f.s.replace(/^\s*[<>/%]\s*/, "")}’`);
      if (/[-+<>/%]\s*[-+<>/%]/.test(f.s)) return misuse(ctx, "multiple relative modifiers specified");
      const unit = (m[3] || m[5] || "").toUpperCase();
      how = m[1];
      size = Number(m[2]) * ((m[4] || m[6]) === "B" ? 1000 ** " KMGTP".indexOf(unit) : UNIT[unit]);
      if (/[/%]/.test(how) && !size) return fail("division by zero");
    }
    if (f.s === undefined && f.r === undefined) return misuse(ctx, "you must specify either ‘--size’ or ‘--reference’");
    if (f.r !== undefined && f.s !== undefined && !how)
      return misuse(ctx, "you must specify a relative ‘--size’ with ‘--reference’");
    if (f.o && f.s === undefined) return misuse(ctx, "‘--io-blocks’ was specified but ‘--size’ was not");
    if (!pos.length) return misuse(ctx, "missing file operand");
    let given = null;
    if (f.r !== undefined) {
      const { n, why } = find(ctx, f.r);
      if (!n) return fail(`cannot stat ${IG.quoteaf(f.r)}: ${why}`);
      given = fs.fileSize(n);
    }
    let code = 0;
    for (const name of pos) {
      const path = ctx.resolve(name);
      const no = (why) => {
        ctx.err(`truncate: cannot open ${IG.quoteaf(name)} for writing: ${why}\n`);
        code = 1;
      };
      const there = find(ctx, name).n;
      if (!there && f.c) continue;
      if (!there && !fs.isDir(VFS.parent(fs.real(path) || path))) no(lost(ctx, name));
      else if (there && there.type === "d") no("Is a directory");
      else if (!ctx.shell.canWrite(path)) no(ctx.shell.refusal(path));
      else if (there && attrs(there, /[ia]/)) no("Operation not permitted");
      else {
        const n = there || fs.write(path, "", { owner: ctx.user, group: ctx.group, mode: 0o666 & ~ctx.shell.mask() });
        const by = size * (f.o ? 4096 : 1);
        const old = given ?? fs.fileSize(n);
        const now = {
          "": () => (f.s === undefined ? old : by),
          "+": () => old + by,
          "-": () => Math.max(0, old - by),
          "<": () => Math.min(old, by),
          ">": () => Math.max(old, by),
          "/": () => Math.floor(old / by) * by,
          "%": () => Math.ceil(old / by) * by,
        }[how]();
        if (now <= n.content.length) {
          n.content = n.content.slice(0, now);
          n.size = undefined;
          n.hole = false;
        } else if (now !== fs.fileSize(n)) {
          n.hole = n.hole || n.size === undefined; // what is added takes no room on the disk
          n.size = now;
        }
        n.mtime = ctx.world.now();
        n.ctime = n.mtime;
      }
    }
    ctx.world.reconcile();
    return done(code);
  };

  const MKTEMP = { "directory": "d", "dry-run": "u", "quiet": "q", "suffix": ":", "tmpdir": "?" };
  C.mktemp = (argv, ctx) => {
    const { vfs: fs } = ctx;
    const r = read(ctx, argv, "dp:qtuV", MKTEMP);
    if (!r) return done(1);
    const { f, pos } = r;
    if (pos.length > 1) return misuse(ctx, "too many templates");
    const fail = (text) => {
      if (!f.q) ctx.err(`mktemp: ${text}\n`);
      return done(1);
    };
    const env = (ctx.env.TMPDIR || "") || "/tmp"; // prettier-ignore
    const given = f.p ?? (typeof f.tmpdir === "string" ? f.tmpdir : undefined);
    let template = pos[0] ?? "tmp.XXXXXXXXXX";
    let suffix;
    if (f.suffix !== undefined) {
      if (!template.endsWith("X")) return fail(`with --suffix, template ‘${template}’ must end in X`);
      ({ suffix } = f);
    } else {
      const last = template.lastIndexOf("X") + 1;
      [template, suffix] = last ? [template.slice(0, last), template.slice(last)] : [template, ""];
    }
    if (suffix.includes("/")) return fail(`invalid suffix ‘${suffix}’, contains directory separator`);
    const xs = (/X*$/.exec(template) || [""])[0].length;
    if (xs < 3) return fail(`too few X's in template ‘${template}${suffix}’`);
    let dir = "";
    if (!pos.length || f.t || f.p !== undefined || f.tmpdir !== undefined) {
      if (f.t) {
        dir = ctx.env.TMPDIR || given || "/tmp";
        if (template.includes("/"))
          return fail(`invalid template, ‘${template}${suffix}’, contains directory separator`);
      } else {
        dir = given || env;
        if (template.startsWith("/")) return fail(`invalid template, ‘${template}${suffix}’; with --tmpdir, it may not be absolute`); // prettier-ignore
      }
      dir = dir === "/" ? dir : `${dir.replace(/\/$/, "")}/`;
    }
    const LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    let name;
    do {
      let some = "";
      while (some.length < xs) some += LETTERS[Math.floor(IG.util.random() * LETTERS.length)];
      name = dir + template.slice(0, -xs) + some + suffix;
    } while (fs.lexists(ctx.resolve(name)));
    if (!f.u) {
      const path = ctx.resolve(name);
      const why = !fs.isDir(VFS.parent(path)) ? lost(ctx, name) : ctx.shell.canWrite(path) ? "" : ctx.shell.refusal(path); // prettier-ignore
      if (why) return fail(`failed to create ${f.d ? "directory" : "file"} via template ‘${dir}${template}${suffix}’: ${why}`); // prettier-ignore
      const own = { owner: ctx.user, group: ctx.group };
      if (f.d) fs.mkdirp(path, Object.assign(own, { mode: 0o700 }));
      else fs.write(path, "", Object.assign(own, { mode: 0o600 }));
    }
    ctx.out(`${name}\n`);
    return done(0);
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
