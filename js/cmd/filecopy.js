/* cp, mv, ln and rm of the GNU coreutils, and what they ask before a file is lost (-i, -I, or a file that is
 * write-protected). BusyBox has the same words for the most part. */
(function (IG) {
  "use strict";
  const C = IG.commands;
  const { VFS } = IG;
  const done = (code) => ({ stdout: "", stderr: "", code });

  /** A name as the coreutils show it. */
  const q = (name) => {
    if (!name.includes("'")) return `'${name}'`;
    return /["$`\\!]/.test(name) ? `'${name.replace(/'/g, "'\\''")}'` : `"${name}"`;
  };
  /** The place of an entry itself: links in the folders above it are followed, the last one is not. */
  const own = (fs, p) => fs.real(p, false) || p;
  const under = (dir, name) => `${dir === "/" ? "" : dir.replace(/\/$/, "")}/${name}`;
  const rights = (n) => [(n.mode & 0o7777).toString(8).padStart(4, "0"), IG.modeStr(n).slice(1)];
  const typed = (ctx) => !!(ctx.io.stdin && ctx.io.stdin.tty);
  /** A question on the terminal or to the standard input: only y… is a yes. */
  function* yes(ctx, question) {
    const answer = yield* ctx.ask(question, { to: 2 });
    return typeof answer === "string" && /^[yY]/.test(answer);
  }
  IG.saysYes = yes;
  /** Reads the options, or says what is wrong with them. */
  function read(ctx, argv, short, long) {
    const r = IG.getopt(argv, short, long);
    if (r.bad) ctx.err(`${ctx.name}: ${r.bad}\nTry '${ctx.name} --help' for more information.\n`);
    return r;
  }

  /* ================================================================ rm */
  const RM = { "dir": "d", "force": "f", "interactive": "?", "one-file-system": "", "no-preserve-root": "", "preserve-root": "?", "recursive": "r", "verbose": "v" }; // prettier-ignore
  C.rm = function* (argv, ctx) {
    const { f, pos, said, bad } = IG.getopt(argv, "dfiIrRv", RM);
    const { vfs: fs, host: h, user } = ctx;
    if (bad) {
      const file = argv.find((a) => /^-[^-]/.test(a) && fs.lexists(ctx.resolve(a)));
      ctx.err(`rm: ${bad}\n${file ? `Try 'rm ./${file}' to remove the file ${q(file)}.\n` : ""}Try 'rm --help' for more information.\n`); // prettier-ignore
      return done(1);
    }
    const odd = said.find(
      ([k, v]) => k === "interactive" && v !== true && !/^(never|no|none|once|always|yes)$/.test(v),
    );
    if (odd) {
      ctx.err(`rm: invalid argument ‘${odd[1]}’ for ‘--interactive’\nValid arguments are:\n  - ‘never’, ‘no’, ‘none’\n  - ‘once’\n  - ‘always’, ‘yes’\nTry 'rm --help' for more information.\n`); // prettier-ignore
      return done(1);
    }
    let ask = "some"; // "always", "some" (what is write-protected, on a terminal), "never"
    let forced = false; // -f: nothing is said about names that do not exist
    let once = false;
    for (const [k, v] of said) {
      const when = k !== "interactive" ? k : v === true || /^[ay]/.test(v) ? "i" : v === "once" ? "I" : "never";
      if (when === "f") [ask, forced, once] = ["never", true, false];
      else if (when === "i") [ask, forced, once] = ["always", false, false];
      else if (when === "I") [ask, forced, once] = ["some", false, true];
      else if (when === "never") [ask, once] = ["never", false];
    }
    if (!pos.length) {
      if (!forced) ctx.err("rm: missing operand\nTry 'rm --help' for more information.\n");
      return done(forced ? 0 : 1);
    }
    const all = !!(f.r || f.R);
    if (once && (all || pos.length > 3)) {
      const many = `${pos.length} argument${pos.length === 1 ? "" : "s"}`;
      if (!(yield* yes(ctx, `rm: remove ${many}${all ? " recursively" : ""}? `))) return done(0);
    }
    let code = 0;
    const no = (shown, why) => {
      ctx.err(`rm: cannot remove ${q(shown)}: ${why}\n`);
      code = 1;
      return "held";
    };
    const what = (n) => {
      if (n.type === "d") return "directory";
      if (n.type === "l") return "symbolic link";
      if (n.fifo) return "fifo";
      if (n.dev) return IG.modeStr(n)[0] === "b" ? "block special file" : "character special file";
      return fs.fileSize(n) ? "regular file" : "regular empty file";
    };
    /** Takes one entry away: "" when it is gone, else "held". */
    const gone = (path, shown, dir) => {
      if (dir && fs.children(path).length) return no(shown, "Directory not empty");
      if (!ctx.shell.canDelete(path)) return no(shown, "Permission denied");
      fs.remove(path, true);
      if (f.v) ctx.out(`removed ${dir ? "directory " : ""}${q(shown)}\n`);
      return "";
    };
    /* One entry with all that is in it. Returns "" when it is gone, "no" when somebody wants to keep it, "held" when
     * the folders around it have to stay too. */
    function* one(path, shown, top) {
      const n = fs.lnode(path);
      if (!n) return forced ? "" : no(shown, "No such file or directory");
      const dir = n.type === "d";
      const empty = dir && !fs.children(path).length;
      if (dir && !all && !(f.d && empty)) return no(shown, f.d ? "Directory not empty" : "Is a directory");
      if (top && /^\.\.?$/.test(VFS.base(shown))) {
        ctx.err(`rm: refusing to remove '.' or '..' directory: skipping ${q(shown)}\n`);
        code = 1;
        return "held";
      }
      if (top && path === "/" && !f["no-preserve-root"]) {
        ctx.err(`rm: it is dangerous to operate recursively on ${shown === "/" ? "'/'" : `${q(shown)} (same as '/')`}\nrm: use --no-preserve-root to override this failsafe\n`); // prettier-ignore
        code = 1;
        return "held";
      }
      const looks = ask !== "never" && !forced && (ask === "always" || typed(ctx)) && n.type !== "l";
      const locked = looks && !h.allowed(user, n, "w");
      const asks = locked || ask === "always";
      const question = (does) => `rm: ${does} ${locked ? "write-protected " : ""}${what(n)} ${q(shown)}? `;
      if (!dir) return asks && !(yield* yes(ctx, question("remove"))) ? "no" : gone(path, shown, false);
      if (asks && !(yield* yes(ctx, question(empty ? "remove" : "descend into")))) return "held";
      if (asks && empty) return gone(path, shown, true);
      if (!empty && !(h.allowed(user, n, "r") && h.allowed(user, n, "x"))) return no(shown, "Permission denied");
      let held = false;
      for (const c of fs.children(path)) held = (yield* one(c.path, under(shown, c.name), false)) === "held" || held;
      if (held) return "held";
      return asks && !(yield* yes(ctx, question("remove"))) ? "no" : gone(path, shown, true);
    }
    for (const t of pos) {
      const path = own(fs, ctx.resolve(t));
      // nobody is asked and nobody has a say: all of it at once
      const n = all && user === "root" && ask !== "always" && !f.v && path !== "/" ? fs.lnode(path) : null;
      const kept = n && (n.attrs || fs.walk(path).some((p) => fs.nodes.get(p).attrs));
      if (n && !kept && !/(^|\/)\.\.?\/*$/.test(t)) fs.remove(path, true);
      else yield* one(path, t, true);
    }
    ctx.world.reconcile();
    return done(code);
  };

  /* ================================================================ cp and mv */
  const INTO = { "target-directory": "t", "no-target-directory": "T", "suffix": "S", "backup": "?", "verbose": "v" };
  const CP = { ...INTO, "archive": "a", "attributes-only": "", "copy-contents": "", "dereference": "L", "force": "f", "interactive": "i", "link": "l", "no-clobber": "n", "no-dereference": "P", "one-file-system": "x", "parents": "", "preserve": "?", "no-preserve": ":", "recursive": "R", "remove-destination": "", "sparse": ":", "reflink": "?", "strip-trailing-slashes": "", "symbolic-link": "s", "update": "u", "context": "?" }; // prettier-ignore
  const MV = { ...INTO, "force": "f", "interactive": "i", "no-clobber": "n", "strip-trailing-slashes": "", "update": "u", "context": "Z" }; // prettier-ignore
  const LN = { ...INTO, "directory": "d", "force": "f", "interactive": "i", "logical": "L", "no-dereference": "n", "physical": "P", "relative": "r", "symbolic": "s" }; // prettier-ignore

  /* Where every file goes: [{from, shown, to, name}], shown and name as they were given. null: that does not go (told). */
  function targets(ctx, f, pos) {
    const { name, vfs: fs } = ctx;
    const no = (text, help = true) => {
      ctx.err(`${name}: ${text}\n${help ? `Try '${name} --help' for more information.\n` : ""}`);
      return null;
    };
    if (f.t !== undefined && f.T)
      return no("cannot combine --target-directory (-t) and --no-target-directory (-T)", false);
    if (!pos.length) return no("missing file operand");
    const files = pos.slice();
    let dir = f.t;
    if (dir !== undefined && !fs.exists(ctx.resolve(dir))) return no(`failed to access ${q(dir)}: No such file or directory`, false); // prettier-ignore
    if (dir !== undefined && !fs.isDir(ctx.resolve(dir))) return no(`target ${q(dir)} is not a directory`, false);
    if (dir === undefined && name === "ln" && pos.length === 1 && !f.T) dir = ".";
    if (dir === undefined) {
      if (pos.length < 2) return no(`missing destination file operand after ${q(pos[0])}`);
      if (f.T && pos.length > 2) return no(`extra operand ${q(pos[2])}`);
      const last = files.pop();
      const at = ctx.resolve(last);
      // ln -n: a link to a folder is a file like others
      if (!f.T && fs.isDir(at) && !(name === "ln" && f.n && fs.isLink(at))) dir = last;
      else if (files.length > 1 && name === "ln")
        return no(`target ${q(last)}: ${fs.exists(at) ? "Not a directory" : "No such file or directory"}`, false);
      else if (files.length > 1) return no(`target ${q(last)} is not a directory`, false);
      else return [{ from: ctx.resolve(files[0]), shown: files[0], to: at, name: last }];
    }
    return files.map((shown) => {
      const base = VFS.base(shown);
      const to = { to: under(ctx.resolve(dir), base), name: dir === "." && name === "ln" ? base : under(dir, base) };
      if (dir === "/") to.name = `/${base}`;
      return { from: ctx.resolve(shown), shown, ...to };
    });
  }
  /** -b and --backup: the old file under another name. Returns that name as it is shown, or "". */
  function backup(ctx, f, to, name) {
    if (!f.b && f.backup === undefined) return "";
    const how = f.backup === undefined || f.backup === true ? "existing" : f.backup;
    if (/^(none|off)$/.test(how)) return "";
    const fs = ctx.vfs;
    let end = f.S ?? "~";
    const numbers = fs.children(VFS.parent(to)).map((c) => c.name.startsWith(`${VFS.base(to)}.~`) && /^\.~(\d+)~$/.exec(c.name.slice(VFS.base(to).length))).filter(Boolean).map((m) => Number(m[1])); // prettier-ignore
    if (/^(t|numbered)$/.test(how) || (/^(nil|existing)$/.test(how) && numbers.length))
      end = `.~${Math.max(0, ...numbers) + 1}~`;
    if (fs.lexists(to + end)) fs.remove(to + end, true);
    fs.rename(to, to + end);
    return name + end;
  }
  /** The last one of -i, -n and -f counts. */
  const manner = (said, letters) => (said.filter(([k]) => letters.includes(k)).pop() || [""])[0];
  const saying = (name, back) => `${q(name)}${back ? ` (backup: ${q(back)})` : ""}`;
  /** May the file at `to` be written over? */
  function* replaces(ctx, n, name, moves) {
    const word = ctx.name;
    if (n.type === "l" || ctx.host.allowed(ctx.user, n, "w")) return yield* yes(ctx, `${word}: overwrite ${q(name)}? `);
    const [mode, letters] = rights(n);
    return yield* yes(ctx, moves ? `${word}: replace ${q(name)}, overriding mode ${mode} (${letters})? ` : `${word}: unwritable ${q(name)} (mode ${mode}, ${letters}); try anyway? `); // prettier-ignore
  }

  C.cp = function* (argv, ctx) {
    const { f, pos, said, bad } = read(ctx, argv, "abdfiHlLnprPRsS:t:TuvxZ", CP);
    if (bad) return done(1);
    const list = targets(ctx, f, pos);
    if (!list) return done(1);
    const { vfs: fs, host: h, user } = ctx;
    const all = !!(f.r || f.R || f.a);
    const how = manner(said, "in");
    // which links are followed: all of them, those of the command line, or none
    const last = manner(said, "aPdLH");
    const follow = last === "L" ? "all" : last === "H" ? "first" : last || (all && !f.l) ? "none" : "all";
    const keeps = new Set();
    const words = (v) => (v === true ? "mode,ownership,timestamps" : String(v)).split(",");
    for (const [k, v] of said) {
      if (k === "p") words(true).forEach((w) => keeps.add(w));
      if (k === "a") keeps.add("all");
      if (k === "preserve") words(v).forEach((w) => keeps.add(w));
      if (k === "no-preserve") words(v).forEach((w) => keeps.delete(w));
    }
    const kept = (what) => keeps.has(what) || keeps.has("all");
    const made = new Set(); // the files that this command has written
    let inside = []; // the folder being written, and the names it was given: a copy into itself ends there
    let code = 0;
    const no = (text) => {
      ctx.err(`cp: ${text}\n`);
      code = 1;
    };
    /** Owner, rights and time of the copy. */
    const like = (n, dir) => ({
      owner: kept("ownership") && user === "root" ? n.owner : user,
      group: kept("ownership") && (user === "root" || h.inGroup(user, n.group)) ? n.group : ctx.group,
      mode: kept("mode") ? n.mode : n.mode & ~ctx.shell.mask() & (dir ? 0o7777 : 0o777),
      ...(kept("timestamps") ? { mtime: n.mtime } : {}),
    });
    const extras = (n, copy) => {
      if (kept("mode") && n.acl) copy.acl = IG.util.clone(n.acl);
      if ((keeps.has("all") || keeps.has("context")) && n.secon) copy.secon = n.secon;
    };
    /** A disk as the source or the target: why it does not fit, or null. */
    const devices = (n, from, old, at, made) => {
      const own = fs === h.vfs ? h : null;
      const bytes = n.block ? IG.device.size(own, from) || 0 : fs.fileSize(n);
      if (old && old.dev) {
        const step = IG.device.write(own, at, bytes);
        if (!step && n.block) IG.device.copy(own, from, at);
        return step && (step.why || step.hint);
      }
      const place = IG.storageFor(h, at);
      const room = Math.floor(place.avail ?? place.size - place.used);
      fs.write(at, "", { ...(old ? {} : made()), size: Math.min(bytes, room) });
      return bytes > room ? "No space left on device" : null;
    };
    function* one({ from, shown, to, name }, first) {
      if (!h.traversable(user, from)) return no(`cannot stat ${q(shown)}: Permission denied`);
      const seen = fs.lnode(from);
      const n = follow === "all" || (follow === "first" && first) ? fs.node(from) : seen;
      if (!n) return no(`cannot stat ${q(shown)}: No such file or directory`);
      if (n.type === "d" && !all) return no(`-r not specified; omitting directory ${q(shown)}`);
      const at = own(fs, to);
      const source = n === seen ? own(fs, from) : fs.real(from);
      const link = fs.nodes.get(at);
      const there = link && (n.type === "l" || f.s || f.l || f["remove-destination"] ? link : fs.node(at));
      const parent = fs.node(VFS.parent(at));
      const dir = n.type === "d";
      const cannot = (why) => no(`cannot create ${dir ? "directory" : n.type === "l" || f.s ? "symbolic link" : f.l ? `hard link ${q(name)} to ${q(shown)}: ${why}` : "regular file"}${f.l && !dir ? "" : ` ${q(name)}: ${why}`}`); // prettier-ignore
      if (there && there === n && !dir && !f.b && f.backup === undefined && !(f.l || (f.s && f.f)))
        return no(`${q(shown)} and ${q(name)} are the same file`);
      if (dir && fs.nodes.get(at) === n) return no(`${q(shown)} and ${q(name)} are the same file`);
      if (there && f.l && !dir && link === n) return undefined; // the same file already
      if (there) {
        if (!dir && f.u && there.mtime >= n.mtime) return undefined;
        if (!dir && how === "n") return undefined;
        if (!dir && how === "i" && there.type !== "d" && !(yield* replaces(ctx, there, name, f.f || f["remove-destination"]))) return undefined; // prettier-ignore
        if (dir && there.type !== "d")
          return no(`cannot overwrite non-directory ${q(name)} with directory ${q(shown)}`);
        if (!dir && there.type === "d") return no(`cannot overwrite directory ${q(name)} with non-directory`);
        if (!dir && made.has(at)) return no(`will not overwrite just-created ${q(name)} with ${q(shown)}`);
      } else if (link && link.type === "l" && !(n.type === "l" || f.s || f.l))
        return no(`not writing through dangling symlink ${q(name)}`);
      if (!there && /\/$/.test(name) && !dir) return cannot("Not a directory");
      if (!parent) return cannot("No such file or directory");
      if (parent.type !== "d") return cannot("Not a directory");
      if (!h.traversable(user, at)) return cannot("Permission denied");
      const free = h.allowed(user, parent, "w") && h.allowed(user, parent, "x");
      if (dir) {
        if (!there) {
          if (!free) return cannot("Permission denied");
          fs.mkdirp(at, like(n, true));
          extras(n, fs.lnode(at));
          if (f.v) ctx.out(`${q(shown)} -> ${q(name)}\n`);
        }
        if (!h.allowed(user, n, "r") || !h.allowed(user, n, "x"))
          return no(`cannot access ${q(shown)}: Permission denied`);
        if (first) inside = [at, shown, name];
        for (const c of fs.children(source)) {
          if (c.path === inside[0]) no(`cannot copy a directory, ${q(inside[1])}, into itself, ${q(inside[2])}`);
          else yield* one({ from: c.path, shown: under(shown, c.name), to: under(at, c.name), name: under(name, c.name) }, false); // prettier-ignore
        }
        if (there && kept("mode")) there.mode = n.mode;
        if (kept("timestamps")) fs.nodes.get(at).mtime = n.mtime;
        return undefined;
      }
      if (n.type !== "l" && !f.s && !f.l && !h.allowed(user, n, "r"))
        return no(`cannot open ${q(shown)} for reading: Permission denied`);
      const back = there ? backup(ctx, f, at, name) : "";
      let old = back ? null : there;
      let late = false; // -f had to remove the old file
      if (old && (f["remove-destination"] || n.type === "l" || f.s || f.l || (f.f && !h.allowed(user, old, "w")))) {
        if (
          (n.type === "l" || f.s || f.l) &&
          !f.f &&
          !f["remove-destination"] &&
          how !== "i" &&
          !(n.type === "l" && all)
        )
          return cannot("File exists");
        if (!ctx.shell.canDelete(at)) return cannot("Permission denied");
        fs.remove(at, true);
        if (f.v && f["remove-destination"]) ctx.out(`removed ${q(name)}\n`);
        late = !!(f.v && !(f.s || f.l || f["remove-destination"] || n.type === "l"));
        old = null;
      }
      if (old ? !h.allowed(user, old, "w") : !free) return cannot("Permission denied");
      if (f.l) fs.hardlink(n, at);
      else if (f.s) {
        if (!shown.startsWith("/") && VFS.parent(at) !== ctx.cwd) return no(`${name}: can make relative symbolic links only in current directory`); // prettier-ignore
        fs.symlink(shown, at, { owner: user, group: ctx.group });
      } else if (n.type === "l") fs.symlink(n.target, at, { owner: user, group: ctx.group });
      else if ((old && old.dev) || n.block) {
        const why = devices(n, from, old, at, () => like(n, false));
        if (why) return no(`error writing ${q(name)}: ${why}`);
      } else if (old) {
        old.content = f["attributes-only"] ? old.content : n.content;
        old.size = f["attributes-only"] ? old.size : n.size;
        old.mtime = kept("timestamps") ? n.mtime : ctx.world.now();
        if (kept("mode")) old.mode = n.mode;
        if (kept("ownership") && user === "root") [old.owner, old.group] = [n.owner, n.group];
      } else {
        const empty = f["attributes-only"];
        const copy = fs.write(at, empty ? "" : n.content, { ...like(n, false), size: empty ? undefined : n.size });
        extras(n, copy);
      }
      made.add(at);
      if (f.v) ctx.out(`${q(shown)} -> ${saying(name, back)}\n${late ? `removed ${q(name)}\n` : ""}`);
      return undefined;
    }
    for (const x of list) {
      if (f.parents) {
        const into = f.t ?? pos[pos.length - 1];
        if (!fs.isDir(ctx.resolve(into))) {
          no("with --parents, the destination must be a directory\nTry 'cp --help' for more information.");
          return done(1);
        }
        const steps = x.shown.split("/").filter((s) => s && s !== ".");
        let [from, to, name] = [x.shown.startsWith("/") ? "" : ".", ctx.resolve(into), into.replace(/\/$/, "")];
        for (const s of steps.slice(0, -1)) {
          [from, to, name] = [from === "." ? s : `${from}/${s}`, under(to, s), `${name}/${s}`];
          const n = fs.node(ctx.resolve(from));
          if (!n || fs.exists(to)) continue;
          fs.mkdirp(to, like(n, true));
          if (f.v) ctx.out(`${from} -> ${name}\n`);
        }
        Object.assign(x, { to: under(to, VFS.base(x.shown)), name: `${name}/${VFS.base(x.shown)}` });
      }
      yield* one(x, true);
    }
    return done(code);
  };

  C.mv = function* (argv, ctx) {
    const { f, pos, said, bad } = read(ctx, argv, "bfinS:t:TuvZ", MV);
    if (bad) return done(1);
    const list = targets(ctx, f, pos);
    if (!list) return done(1);
    const { vfs: fs, host: h, user } = ctx;
    const how = manner(said, "fin");
    const made = new Set();
    let code = 0;
    const no = (text) => {
      ctx.err(`mv: ${text}\n`);
      code = 1;
    };
    for (const { from, shown, to, name } of list) {
      const src = own(fs, from);
      const n = h.traversable(user, from) ? fs.lnode(src) : null;
      const cannot = (why) => no(`cannot move ${q(shown)} to ${q(name)}: ${why}`);
      if (!n) {
        no(`cannot stat ${q(shown)}: ${h.traversable(user, from) ? "No such file or directory" : "Permission denied"}`);
        continue;
      }
      const at = own(fs, to);
      const there = fs.nodes.get(at);
      const dir = n.type === "d";
      const parent = fs.node(VFS.parent(at));
      let back = "";
      if (there === n) {
        no(`${q(shown)} and ${q(name)} are the same file`);
        continue;
      }
      if (there) {
        if (f.u && !dir && there.mtime >= n.mtime) continue;
        if (how === "n") continue;
        const locked = !how && typed(ctx) && there.type !== "l" && !h.allowed(user, there, "w"); // it asks by itself
        if ((how === "i" || locked) && !(yield* replaces(ctx, there, name, true))) continue;
        const saves = f.b || f.backup !== undefined;
        if (dir && there.type !== "d" && !saves) {
          no(`cannot overwrite non-directory ${q(name)} with directory ${q(shown)}`);
          continue;
        }
        if (!dir && there.type === "d" && !saves) {
          no(`cannot overwrite directory ${q(name)} with non-directory`);
          continue;
        }
        if (made.has(at)) {
          no(`will not overwrite just-created ${q(name)} with ${q(shown)}`);
          continue;
        }
        if (dir && !saves && fs.children(at).length) {
          cannot("Directory not empty");
          continue;
        }
      }
      if (dir && at.startsWith(`${src}/`)) {
        no(`cannot move ${q(shown)} to a subdirectory of itself, ${q(name)}`);
        continue;
      }
      if (!there && /\/$/.test(name) && !dir) {
        cannot("Not a directory");
        continue;
      }
      if (!parent || parent.type !== "d") {
        cannot(parent ? "Not a directory" : "No such file or directory");
        continue;
      }
      const into = h.traversable(user, at) && h.allowed(user, parent, "w") && h.allowed(user, parent, "x");
      if (!ctx.shell.canDelete(src) || !into || (there && !ctx.shell.canDelete(at))) {
        cannot("Permission denied");
        continue;
      }
      if (there) back = backup(ctx, f, at, name);
      if (there && !back) fs.remove(at, true);
      fs.rename(src, at);
      made.add(at);
      if (f.v) ctx.out(`renamed ${q(shown)} -> ${saying(name, back)}\n`);
    }
    ctx.world.reconcile();
    return done(code);
  };

  /* ================================================================ ln */
  /** The way from a folder to a file, as `ln -r` writes it. */
  function wayTo(dir, path) {
    const [a, b] = [dir, path].map((p) => p.split("/").filter(Boolean));
    let same = 0;
    while (same < a.length && same < b.length && a[same] === b[same]) same++;
    return [...a.slice(same).map(() => ".."), ...b.slice(same)].join("/") || ".";
  }
  C.ln = function* (argv, ctx) {
    const { f, pos, said, bad } = read(ctx, argv, "bdfFiLnPrsS:t:Tv", LN);
    if (bad) return done(1);
    if (f.r && !f.s) {
      ctx.err("ln: cannot do --relative without --symbolic\n");
      return done(1);
    }
    const list = targets(ctx, f, pos);
    if (!list) return done(1);
    const { vfs: fs, host: h, user } = ctx;
    const how = manner(said, "fi");
    let code = 0;
    const no = (text) => {
      ctx.err(`ln: ${text}\n`);
      code = 1;
    };
    for (const { from, shown, to, name } of list) {
      const at = own(fs, to);
      const n = f.L ? fs.node(from) : fs.lnode(from);
      const failed = (why) => no(`failed to create ${f.s ? "symbolic" : "hard"} link ${q(name)}${!f.s && /Perm|No such/.test(why) ? ` => ${q(shown)}` : ""}: ${why}`); // prettier-ignore
      if (!f.s && !n) {
        no(`failed to access ${q(shown)}: No such file or directory`);
        continue;
      }
      if (!f.s && n.type === "d") {
        no(`${shown}: hard link not allowed for directory`);
        continue;
      }
      let there = fs.nodes.get(at);
      let back = "";
      if (there && (how || f.b || f.backup !== undefined)) {
        if (there.type === "d") {
          no(`${name}: cannot overwrite directory`);
          continue;
        }
        if (!f.s && there === n && at === own(fs, from)) {
          no(`${q(shown)} and ${q(name)} are the same file`);
          continue;
        }
        if (how === "i" && !(yield* yes(ctx, `ln: replace ${q(name)}? `))) continue;
        back = backup(ctx, f, at, name);
        if (!back && ctx.shell.canDelete(at)) fs.remove(at, true);
        there = fs.nodes.get(at);
      }
      const parent = fs.node(VFS.parent(at));
      if (there) failed("File exists");
      else if (!parent) failed("No such file or directory");
      else if (!h.traversable(user, at) || !h.allowed(user, parent, "w") || !h.allowed(user, parent, "x"))
        failed("Permission denied");
      else {
        const target = f.r ? wayTo(fs.real(VFS.parent(at)), fs.real(from) || from) : shown;
        if (f.s) fs.symlink(target, at, { owner: user, group: ctx.group });
        else fs.hardlink(n, at);
        if (f.v) ctx.out(`${back ? `${q(back)} ~ ` : ""}${q(name)} ${f.s ? "->" : "=>"} ${q(target)}\n`);
      }
    }
    return done(code);
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
