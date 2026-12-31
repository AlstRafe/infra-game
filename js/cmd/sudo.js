/* Becoming somebody else: sudo, sudoedit, visudo, su and runuser. Who may do what stands in /etc/sudoers (sim/sudoers.js),
 * and a password that is asked for has to be the right one (cmd/passwd.js). */
(function (IG) {
  "use strict";
  const VFS = IG.VFS;
  const B = IG.bash;
  const C = IG.commands;
  const P = IG.passwords;
  const ok = (text = "") => ({ stdout: text && text + "\n", stderr: "", code: 0 });
  const fail = (text, code = 1) => ({ stdout: "", stderr: text && text + "\n", code });
  const has = (o, k) => Object.hasOwn(o, k);
  const red = (ctx) => ctx.host.os === "rhel";
  const uid = (h, name) => (h.users[name] || { uid: 65534 }).uid;

  /* ================================================================ what sudo says about itself */
  const WHO = "[-h host] [-p prompt] [-R directory] [-T timeout] [-u user]";
  const MORE = "[-r role] [-t type] [-C num] [-D directory] [-g group]";
  /** The bell (-B) is only in the newer sudo of Ubuntu. */
  const flags = (ctx, text) => (red(ctx) ? text.replace("-AB", "-A") : text);
  const usage = (ctx) => (flags(ctx, "-AB") === "-AB" ? USAGE : USAGE.replace(/-AB/g, "-A"));
  const USAGE = `usage: sudo -h | -K | -k | -V
usage: sudo -v [-ABknS] [-g group] [-h host] [-p prompt] [-u user]
usage: sudo -l [-ABknS] [-g group] [-h host] [-p prompt] [-U user] [-u user]
            [command]
usage: sudo [-ABbEHknPS] ${MORE}
            ${WHO}
            [VAR=value] [-i|-s] [<command>]
usage: sudo -e [-ABknS] ${MORE}
            ${WHO} file ...`;
  const EDIT_USAGE = `usage: sudoedit -h | -V
usage: sudoedit [-ABknS] ${MORE}
                ${WHO}
                file ...`;
  const HELP = `
  -A, --askpass                 use a helper program for password prompting
  -b, --background              run command in the background
  -B, --bell                    ring bell when prompting
  -C, --close-from=num          close all file descriptors >= num
  -D, --chdir=directory         change the working directory before running
                                command
  -E, --preserve-env            preserve user environment when running command
      --preserve-env=list       preserve specific environment variables
  -e, --edit                    edit files instead of running a command
  -g, --group=group             run command as the specified group name or ID
  -H, --set-home                set HOME variable to target user's home dir
  -h, --help                    display help message and exit
  -h, --host=host               run command on host (if supported by plugin)
  -i, --login                   run login shell as the target user; a command
                                may also be specified
  -K, --remove-timestamp        remove timestamp file completely
  -k, --reset-timestamp         invalidate timestamp file
  -l, --list                    list user's privileges or check a specific
                                command; use twice for longer format
  -n, --non-interactive         non-interactive mode, no prompts are used
  -P, --preserve-groups         preserve group vector instead of setting to
                                target's
  -p, --prompt=prompt           use the specified password prompt
  -R, --chroot=directory        change the root directory before running command
  -r, --role=role               create SELinux security context with specified
                                role
  -S, --stdin                   read password from standard input
  -s, --shell                   run shell as the target user; a command may
                                also be specified
  -t, --type=type               create SELinux security context with specified
                                type
  -T, --command-timeout=timeout terminate command after the specified time limit
  -U, --other-user=user         in list mode, display privileges for user
  -u, --user=user               run command (or edit file) as specified user
                                name or ID
  -V, --version                 display version information and exit
  -v, --validate                update user's timestamp without running a
                                command
  --                            stop processing command line arguments`;
  const version = (ctx, name) => {
    const v = red(ctx) ? "1.9.5p2" : ctx.inside && /bookworm/.test(ctx.host.osPretty) ? "1.9.13p3" : "1.9.9";
    if (name) return ok(`${name} version ${v}\n${name} grammar version 48`);
    return ok(
      `Sudo version ${v}\nSudoers policy plugin version ${v}\nSudoers file grammar version 48\nSudoers I/O plugin version ${v}\nSudoers audit plugin version ${v}`,
    );
  };
  const LECTURE = `
We trust you have received the usual lecture from the local System
Administrator. It usually boils down to these three things:

    #1) Respect the privacy of others.
    #2) Think before you type.
    #3) With great power comes great responsibility.

`;
  const SHORT = "ABbC:D:Eeg:HhiKklnPp:R:r:SsT:t:U:u:Vv";
  const LONG = { "askpass": "A", "background": "b", "bell": "B", "close-from": "C", "chdir": "D", "preserve-env": "?", "edit": "e", "group": "g", "set-home": "H", "help": "h", "host": ":", "login": "i", "remove-timestamp": "K", "reset-timestamp": "k", "list": "l", "non-interactive": "n", "preserve-groups": "P", "prompt": "p", "chroot": "R", "role": "r", "stdin": "S", "shell": "s", "type": "t", "command-timeout": "T", "other-user": "U", "user": "u", "version": "V", "validate": "v" }; // prettier-ignore

  /** {f, vars (VAR=value before the command), words (the command)} or {bad} */
  function parse(argv) {
    const f = {};
    const vars = {};
    let words = argv.map(String);
    for (;;) {
      const r = IG.getopt(words, SHORT, LONG, { posix: true });
      if (r.bad) return { bad: r.bad };
      for (const [k, v] of Object.entries(r.f)) f[k] = typeof v === "number" ? (f[k] || 0) + v : v;
      const [, name, value] = /^([^/=][^=]*)=([^]*)$/.exec(r.pos[0] || "") || [];
      const took = words.length - r.pos.length;
      if (f.h && !f.host && r.pos.length && /^-\w*h$/.test(words[took - 1])) {
        f.host = r.pos[0]; // -h alone is a question for help
        delete f.h;
        words = r.pos.slice(1);
      } else if (name !== undefined && words[took - 1] !== "--") {
        vars[name] = value;
        words = r.pos.slice(1);
      } else return { f, vars, words: r.pos };
    }
  }

  /* ================================================================ sudo */
  /** Where a program is, in the folders of `path`: as sudo looks for it. */
  function find(ctx, name, path) {
    const runs = (p) => {
      const n = ctx.vfs.node(p);
      return !!n && n.type === "f" && (n.mode & 0o111) > 0;
    };
    if (name.includes("/")) return runs(ctx.resolve(name)) ? (name.startsWith("/") ? name : ctx.resolve(name)) : null;
    if (!name) return null;
    for (const dir of path.split(":")) if (dir && runs(`${dir}/${name}`)) return `${dir}/${name}`;
    if (has(C, name) && !has(IG.shellBuiltins, name) && !(name in IG.linux.CMD_PKG) && ctx.host.hasCommand(name)) return `/usr/bin/${name}`; // prettier-ignore
    // Red Hat has the builtins of a shell as programs too: they work in a shell of their own, and change nothing here
    return red(ctx) && POSIX.has(name) ? `${path.split(":").find((d) => /^(\/usr)?\/bin$/.test(d)) || "/usr/bin"}/${name}` : null; // prettier-ignore
  }
  const POSIX = new Set("alias bg cd command fc fg getopts hash jobs read type ulimit umask unalias wait".split(" "));

  /** What a program of sudo gets: the variables that may stay, and those of the target. */
  function envOf(ctx, set, { target, f, vars, path, command }) {
    const h = ctx.host;
    const mine = ctx.env;
    const env = {};
    const all = f.E || set.env_reset === false;
    const listed = typeof f["preserve-env"] === "string" ? f["preserve-env"].split(",") : [];
    const keep = (set.env_keep || IG.sudoers.KEEP).concat(set.env_check || IG.sudoers.CHECK, listed);
    const stays = (k) => keep.some((p) => (p.endsWith("*") ? k.startsWith(p.slice(0, -1)) : k === p));
    for (const [k, v] of Object.entries(mine)) if (k !== "PATH" && (all || stays(k))) env[k] = v;
    env.PATH = path;
    const u = h.users[target];
    if (all && mine.MAIL !== undefined) env.MAIL = mine.MAIL;
    else if (env.MAIL === undefined) env.MAIL = `/var/${red(ctx) ? "spool/" : ""}mail/${target}`;
    env.LOGNAME = target;
    env.USER = target;
    if (!all || f.H || set.always_set_home || env.HOME === undefined) env.HOME = u.home;
    if (!all || env.SHELL === undefined) env.SHELL = u.shell;
    Object.assign(env, { SUDO_COMMAND: command, SUDO_USER: ctx.user, SUDO_UID: String(uid(h, ctx.user)) });
    env.SUDO_GID = String((h.groups[ctx.group] || { gid: 0 }).gid);
    return Object.assign(env, vars);
  }

  /** Until when somebody is not asked again on this terminal. */
  const ticket = (ctx) => {
    const all = (ctx.host.tickets = ctx.host.tickets || {});
    const key = `${ctx.user} ${ctx.inside ? "" : ctx.shell.pts}`;
    return { valid: () => (all[key] || 0) > ctx.world.now(), give: (ms) => (all[key] = ctx.world.now() + ms), drop: () => delete all[key] }; // prettier-ignore
  };

  /* Asks for the password of `name`. Returns "" when it was right, or what went wrong (told already). */
  function* prove(ctx, set, { f, target, name }) {
    const h = ctx.host;
    const say = (t) => ctx.err(`sudo: ${t}\n`);
    if (f.n) return say("a password is required") || "none";
    const lecture = set.lecture === undefined ? (red(ctx) ? "once" : "never") : set.lecture === true ? "once" : set.lecture || "never"; // prettier-ignore
    const told = (h.lectured = h.lectured || {});
    if (lecture === "always" || (lecture === "once" && !told[ctx.user])) ctx.err(LECTURE);
    const text = String(f.p ?? set.passprompt ?? "[sudo] password for %p: ").replace(
      /%([uUhHp%])/g,
      (m, c) =>
        ({ "u": ctx.user, "U": target, "h": h.hostname.split(".")[0], "H": h.hostname, "p": name, "%": "%" })[c],
    );
    const tries = Number(set.passwd_tries ?? 3);
    for (let wrong = 0; ;) {
      let typed;
      try {
        typed = yield* ctx.ask(text, f.S ? { hidden: true, to: 2 } : { hidden: true, tty: true });
      } catch (e) {
        if (!(e instanceof B.Flow) || !e.typed) throw e;
        return say("a password is required") || "stopped"; // Ctrl+C: the line goes on
      }
      if (typed === undefined && !f.S) {
        say("a terminal is required to read the password; either use the -S option to read from standard input or configure an askpass helper"); // prettier-ignore
        say("a password is required");
        if (ctx.shell.depth && !ctx.shell.job)
          ctx.err(
            IG.t("ℹ $( ) の中ではパスワードを打てません。先に sudo -v で確認を済ませておくと、聞かれずに動きます。\n"),
          );
        return "none";
      }
      if (typeof typed !== "string") {
        say("no password was provided");
        say(wrong ? `${wrong} incorrect password attempt${wrong > 1 ? "s" : ""}` : "a password is required");
        return "none";
      }
      if (P.right(h, name, typed)) {
        told[ctx.user] = true;
        return "";
      }
      h.authLog(`sudo: pam_unix(sudo:auth): authentication failure; logname=${ctx.user} uid=${uid(h, ctx.user)} euid=0 tty=/dev/${ctx.shell.pts} ruser=${ctx.user} rhost=  user=${name}`); // prettier-ignore
      if (++wrong >= tries) {
        say(`${wrong} incorrect password attempt${wrong > 1 ? "s" : ""}`);
        if (P.state(h, name) === "none") ctx.err(noPassword(name));
        return "wrong";
      }
      ctx.err(`${set.badpass_message ?? "Sorry, try again."}\n`);
    }
  }
  const noPassword = (name) =>
    IG.t("ℹ {0} にはパスワードがないので、何を打っても通りません。sudo passwd {0} で決められます。\n", { 0: name });

  C.sudo = function* (argv, ctx) {
    const { host: h, shell: sh, user: me } = ctx;
    const editing = ctx.name === "sudoedit";
    const { f, vars, words, bad } = parse(argv);
    const editUsage = red(ctx) ? EDIT_USAGE.split("\n").slice(1).join("\n").replace(/-AB/g, "-A") : EDIT_USAGE;
    const wrong = (why) => fail(`${why ? `sudo: ${why}\n` : ""}${editing ? editUsage : usage(ctx)}`);
    if (bad) return wrong(bad);
    if (editing) f.e = 1;
    const modes = ["e", "h", "K", "l", "v", "V"].filter((k) => f[k]);
    if (f.i && f.s) return wrong("you may not specify both the -i and -s options");
    if (modes.length > 1 || (modes.length && (f.i || f.s) && !f.l))
      return wrong("Only one of the -e, -h, -i, -K, -l, -s, -v or -V options may be specified");
    if (f.h)
      return ok(`${editing ? "sudoedit - edit files as another user" : "sudo - execute a command as another user"}\n\n${editing ? editUsage : usage(ctx)}\n\nOptions:${HELP}`); // prettier-ignore
    if (f.U !== undefined && !f.l) return wrong("the -U option may only be used with the -l option");
    if ((f.K || f.v || f.V) && words.length) return wrong();
    if (f.V) return version(ctx);
    if ((f.e && !words.length) || f.u === "" || f.g === "") return wrong();
    const shell = !!(f.i || f.s);
    const seen = ticket(ctx);
    if (f.K || (f.k && !words.length && !shell && !f.l && !f.v)) {
      seen.drop();
      return ok();
    }
    if (!words.length && !shell && !f.l && !f.v) return wrong();

    /* ---- the rules */
    const say = (t) => ctx.err(`sudo: ${t}\n`);
    const audit = "sudo: error initializing audit plugin sudoers_audit";
    const all = IG.sudoers.load(h);
    for (const e of all.errors) ctx.err(IG.sudoers.mistake(e));
    if (all.none) return fail(`sudo: ${all.none}\nsudo: no valid sudoers sources found, quitting\n${audit}`);
    all.notes.forEach(say);
    const named = (list, text, kind) => {
      const id = /^#(\d+)$/.exec(text);
      const name = id ? Object.keys(list).find((n) => list[n][kind] === Number(id[1])) : text;
      return name !== undefined && has(list, name) ? name : null;
    };
    const unknown = (what, text) => `sudo: unknown ${what}${red(ctx) ? ":" : ""} ${text}`;
    const first = IG.sudoers.settings(all, h, { me, target: "root" });
    const target = f.u === undefined ? (f.g === undefined ? first.runas_default || "root" : me) : named(h.users, f.u, "uid"); // prettier-ignore
    if (!target) return fail(unknown("user", f.u) + (/^#/.test(f.u) ? "" : `\n${audit}`));
    const group = f.g === undefined ? null : named(h.groups, f.g, "gid");
    if (f.g !== undefined && !group) return fail(unknown("group", f.g) + (/^#/.test(f.g) ? "" : `\n${audit}`));
    const other = f.U === undefined ? null : named(h.users, f.U, "uid");
    if (f.U !== undefined && !other) return fail(unknown("user", f.U));

    /* ---- the command */
    const own = (h.users[f.i ? target : me] || { shell: "/bin/bash" }).shell || "/bin/sh";
    const program = f.i ? own : ctx.env.SHELL || own;
    const secure = first.secure_path ? String(first.secure_path) : ctx.env.PATH || "";
    const escaped = words.map((w) => w.replace(/[^\w$-]/g, "\\$&")).join(" ");
    let path;
    let args;
    if (f.e) [path, args] = ["sudoedit", words];
    else if (shell) [path, args] = [program, words.length ? ["-c", escaped] : []];
    else if (words.length) [path, args] = [find(ctx, words[0], secure), words.slice(1)];
    else [path, args] = [f.l ? "list" : "validate", []];
    const found = path;
    path = path || words[0];
    const want = { me, target, group, byGroup: f.u === undefined && !!group, path, args };
    const set = IG.sudoers.settings(all, h, want);
    const rules = IG.sudoers.rulesOf(all, h, me);
    const said = IG.sudoers.decide(all, h, want);
    const command = [shell ? program : path, ...(shell && words.length ? ["-c", escaped] : args)].join(" ");
    const log = (why) =>
      h.authLog(`sudo: ${me.padStart(8)} : ${why ? `${why} ; ` : ""}TTY=${ctx.inside ? "pts/0" : sh.pts} ; PWD=${ctx.cwd} ; USER=${target} ;${group ? ` GROUP=${group} ;` : ""}${Object.keys(vars).length ? ` ENV=${Object.entries(vars).map((x) => x.join("=")).join(" ")} ;` : ""} COMMAND=${command}`); // prettier-ignore

    /* ---- the password */
    const lists = f.l || f.v;
    const tags = rules.flatMap((r) => r.commands.map((c) => c.tags.PASSWD === false));
    const free = !lists ? said.free : f.v ? tags.every(Boolean) : tags.some(Boolean); // -v: without any rule too
    const same = target === me && !lists && (!group || h.inGroup(me, group));
    if (me !== "root" && !same && !free && set.authenticate !== false && (f.k || !seen.valid())) {
      const name = set.rootpw ? "root" : set.targetpw ? target : set.runaspw ? first.runas_default || "root" : me;
      const no = yield* prove(ctx, set, { f, target, name });
      if (no === "wrong") log(`${set.passwd_tries ?? 3} incorrect password attempts`);
      if (no) return fail("");
    }
    const minutes = Number(set.timestamp_timeout ?? (red(ctx) ? 5 : 15));
    const remember = () => me !== "root" && !free && !f.k && seen.give(minutes < 0 ? Infinity : minutes * 60e3);

    /* ---- may it? */
    const none = `Sorry, user ${me} may not run sudo on ${h.hostname}.`;
    if (f.v) {
      if (me !== "root" && !rules.length) return fail(none);
      remember();
      return ok();
    }
    if (f.l) return list();
    if (me !== "root" && !said.known) {
      log("user NOT in sudoers");
      return fail(`${me} is not in the sudoers file.  This incident will be reported.\n${IG.t("ℹ このユーザーは sudo グループ（RHEL では wheel）に入っていません。\n")}`.trimEnd()); // prettier-ignore
    }
    if (me !== "root" && !said.here) {
      log("user NOT authorized on host");
      return fail(`${me} is not allowed to run sudo on ${h.hostname}.  This incident will be reported.`);
    }
    const as = `${target}${group ? `:${group}` : ""}`;
    if (!said.allowed) {
      log("command not allowed");
      const shown = shell ? path : [path, ...args].join(" ");
      return fail(`Sorry, user ${me} is not allowed to execute '${shown}' as ${as} on ${h.hostname}.`);
    }
    remember();
    const names = Object.keys(vars).filter((k) => !(set.env_keep || IG.sudoers.KEEP).includes(k));
    if (!said.setenv && !set.setenv && f.E) return fail("sudo: sorry, you are not allowed to preserve the environment");
    if (!said.setenv && !set.setenv && names.length)
      return fail(`sudo: sorry, you are not allowed to set the following environment variables: ${names.join(", ")}`);
    if (!found) return missing();
    if (f.host !== undefined && !red(ctx)) return fail("sudo: a remote host may only be specified when listing privileges."); // prettier-ignore
    if (f.D !== undefined && set.runcwd !== "*") return fail(`sudo: you are not permitted to use the -D option with ${path}`); // prettier-ignore

    /* ---- off it goes */
    log("");
    if (me !== "root" && !ctx.inside && !red(ctx)) hush(ctx);
    const env = envOf(ctx, set, { target, f, vars, path: secure, command });
    if (f.e) return yield* edits(ctx, words, target);
    const frame = { user: target, group: group || undefined, via: "sudo", by: ["sudo", ...argv] };
    const cwd = f.i ? h.users[target].home : f.D === undefined ? ctx.cwd : ctx.resolve(f.D);
    if (shell && /\/(nologin|false)$/.test(program))
      return fail(/false$/.test(program) ? "" : "This account is currently not available.");
    if (shell && !words.length) {
      sh.open(target, { ...frame, cwd, login: !!f.i, env: f.i ? sh.loginEnv(target, env) : env, shell: program, called: f.i ? undefined : program }); // prettier-ignore
      return ok();
    }
    let line = [words[0], ...args];
    if (shell)
      line = [/\/(da|a)?sh$/.test(program) ? "sh" : "bash", "-c", escaped, f.i ? `-${VFS.base(program)}` : program]; // prettier-ignore
    else if (red(ctx) && POSIX.has(words[0])) line = ["bash", "-c", 'builtin "$0" "$@"', ...line];
    const code = yield* sh.as({ ...frame, cwd }, f.i ? sh.loginEnv(target, env) : env, line, ctx.io);
    if (red(ctx) && words[0] === "cd" && !shell) ctx.err(IG.t("ℹ sudo cd は別のプロセスの中だけで移動するので、いまの場所は変わりません。sudo -i で root のシェルに入ってから cd します。\n")); // prettier-ignore
    return { stdout: "", stderr: "", code };

    function missing() {
      const [name] = words;
      ctx.err(`sudo: ${name}: command not found\n`);
      if (name === "cd") {
        say('"cd" is a shell built-in command, it cannot be run directly.');
        say("the -s option may be used to run a privileged shell.");
        say("the -D option may be used to run a command in a specific directory.");
      }
      if (has(IG.shellBuiltins, name) || has(sh.funcs, name) || has(sh.aliases, name))
        ctx.err(IG.t("ℹ {0} はシェルの中だけのもの（組み込みコマンド・関数・エイリアス）なので sudo では実行できません（sudo -i で root のシェルに入るか、sudo bash -c '...' を使います）。\n", { 0: name })); // prettier-ignore
      const tool = h.os === "rhel" ? "dnf" : "apt";
      const pkg = !ctx.inside && !h.hasCommand(name) && IG.linux.packageOf(name, h.os);
      if (!ctx.inside && (h.os === "rhel" ? /^apt(-get|-cache)?$/ : /^(dnf|yum)$/).test(name))
        ctx.err(IG.t("ℹ このサーバーは {0} です。{1} ではなく {2} を使います。\n", { 0: h.os === "rhel" ? "RHEL" : "Ubuntu", 1: name, 2: `sudo ${tool} install <package>` })); // prettier-ignore
      else if (pkg) ctx.err(IG.t("ℹ {0} は {1} パッケージのコマンドです。{2} で入ります。\n", { 0: name, 1: pkg, 2: `sudo ${tool} install ${pkg}` })); // prettier-ignore
      return fail("");
    }
    function list() {
      const who = other || me;
      if (other && other !== me && me !== "root") {
        const may = IG.sudoers.decide(all, h, {
          me,
          target: other === "root" ? "root" : other,
          path: "list",
          args: [],
        });
        const every = rules.some((r) => r.commands.some((c) => c.cmnd.type === "all"));
        if (!may.allowed && !every) return fail(rules.length ? `Sorry, user ${me} is not allowed to execute 'list' as ${other} on ${h.hostname}.` : none); // prettier-ignore
      }
      const theirs = who === me ? rules : IG.sudoers.rulesOf(all, h, who);
      if (me !== "root" && !rules.length) return fail(none);
      remember();
      if (words.length) {
        if (!found) return fail(`sudo: ${words[0]}: command not found`);
        const r = IG.sudoers.decide(all, h, { ...want, me: who });
        return who === "root" || r.allowed ? ok([r.path || path, ...args].join(" ")) : fail("");
      }
      if (!theirs.length) return ok(`User ${who} is not allowed to run sudo on ${h.hostname}.`);
      return ok(IG.sudoers.shown(all, h, who, { long: f.l > 1, columns: sh.interactive ? sh.columns : 80 }));
    }
  };
  C.sudoedit = C.sudo;
  /** sudoedit: the own editor gets a copy, and what was changed in it is written back. */
  function* edits(ctx, files, target) {
    const { host: h, vfs: v, user: me } = ctx;
    const no = (given, why) => {
      ctx.err(`${ctx.name}: ${given}${why}\n`);
      return 1;
    };
    let code = 0;
    for (const given of files) {
      const file = v.real(ctx.resolve(given)) || ctx.resolve(given);
      const folder = VFS.parent(file);
      const n = v.node(file);
      if (n && n.type !== "f") code = no(given, ": not a regular file");
      else if (!v.isDir(folder)) code = no(given, ": No such file or directory");
      else if (me !== "root" && h.canWriteFile(me, `${folder}/.new`))
        code = no(given, ": editing files in a writable directory is not permitted");
      else {
        const [, base, ending = ""] = /^(.+?)(\.[^.]*)?$/.exec(VFS.base(file)) || [null, "", ""];
        const tmp = `/var/tmp/${base}${IG.util.hex(file + ctx.world.now(), 8)}${ending}`;
        const before = n ? n.content : "";
        v.write(tmp, before, { mkdirs: true, owner: me, group: ctx.group, mode: 0o600 });
        yield* ctx.editor(tmp, ["SUDO_EDITOR", "VISUAL", "EDITOR"]);
        const now = v.read(tmp) || "";
        if (now === before) no(given, " unchanged");
        else v.write(file, now, n ? {} : { owner: target, group: h.primaryGroup(target), mode: 0o644 });
        v.remove(tmp);
      }
    }
    return { stdout: "", stderr: "", code };
  }
  /** Ubuntu's file that says: this one knows sudo, the hint of the first login is not needed any more. */
  function hush(ctx) {
    const { host: h, user } = ctx;
    const p = `${h.users[user].home}/.sudo_as_admin_successful`;
    if (h.inGroup(user, "sudo") && ctx.vfs.isDir(h.users[user].home) && !ctx.vfs.exists(p))
      ctx.vfs.write(p, "", { owner: user, group: h.primaryGroup(user), mode: 0o644 });
  }

  C.nologin = () => fail("This account is currently not available.");

  /* ================================================================ visudo */
  const VISUDO = `usage: visudo [-chqsV] [[-f] sudoers ]`;
  C.visudo = function* (argv, ctx) {
    const h = ctx.host;
    const { f, pos, bad } = IG.getopt(argv, "cf:hqsVx:", { check: "c", file: "f", help: "h", quiet: "q", strict: "s", version: "V" }); // prettier-ignore
    if (bad) return fail(`visudo: ${bad}\n${VISUDO}`);
    if (f.h)
      return ok(`visudo - safely edit the sudoers file\n\n${VISUDO}\n\nOptions:\n  -c, --check              check-only mode\n  -f, --file=sudoers       specify sudoers file location\n  -h, --help               display help message and exit\n  -q, --quiet              less verbose (quiet) syntax error messages\n  -s, --strict             strict syntax checking\n  -V, --version            display version information and exit\n`); // prettier-ignore
    if (f.V) return version(ctx, "visudo");
    if (pos.length > (f.f === undefined ? 1 : 0)) return fail(VISUDO);
    const given = f.f ?? pos[0];
    const file = given === undefined ? "/etc/sudoers" : ctx.resolve(given);
    const shown = given ?? file;
    if (f.c) {
      if (!ctx.vfs.exists(file)) return fail(`visudo: unable to open ${shown}: No such file or directory`);
      if (!h.canRead(ctx.user, file)) return fail(`visudo: unable to open ${shown}: Permission denied`);
      const r = IG.sudoers.check(h, file, { own: given === undefined, quiet: !!f.q, shown });
      for (const [to, text] of r.lines) (to === 2 ? ctx.err : ctx.out)(text);
      return fail("", r.code);
    }
    const v = ctx.vfs;
    const there = v.exists(file);
    if (ctx.user !== "root" && !h.canWriteFile(ctx.user, file)) return fail(`visudo: ${shown}: Permission denied`);
    const before = there ? v.read(file) : "";
    // the text goes into the file only when it can be read; until then it stands beside it, and visudo asks what to do
    const tmp = `${file}.tmp`;
    v.write(tmp, before, { owner: ctx.user, group: ctx.group, mode: 0o700 });
    const done = (save) => {
      if (save && there) v.node(file).content = v.read(tmp);
      else if (save) v.write(file, v.read(tmp), { owner: "root", group: "root", mode: 0o440 });
      v.remove(tmp);
      return ok();
    };
    for (;;) {
      yield* ctx.editor(tmp);
      const now = v.read(tmp) || "";
      if (now === before) {
        ctx.err(`visudo: ${tmp} unchanged\n`);
        return done(false);
      }
      const { errors, odd } = IG.sudoers.load(h, { file, check: true, text: now });
      if (!errors.length && !odd.length) return done(true);
      for (const e of errors) ctx.err(IG.sudoers.mistake(e));
      for (const o of odd) ctx.err(`visudo: ${o.file}:${o.line}:${o.col}: ${o.what}\n`);
      for (let c = ""; c !== "e";) {
        const typed = yield* ctx.ask("What now? ");
        c = typeof typed === "string" ? typed[0] : "x";
        if (c === "x" || c === "Q") return done(c === "Q");
        if (c !== "e")
          ctx.out("Options are:\n  (e)dit sudoers file again\n  e(x)it without saving changes to sudoers file\n  (Q)uit and save changes to sudoers file (DANGER!)\n\n"); // prettier-ignore
      }
    }
  };

  /* ================================================================ su and runuser */
  const SU = (name) => {
    const u = name === "runuser";
    return `
Usage:
 ${name} [options] [-] [<user> [<argument>...]]${u ? "\n runuser [options] -u <user> [[--] <command>]" : ""}

${u ? "Run <command> with the effective user ID and group ID of <user>.  If -u is\nnot given, fall back to su(1)-compatible semantics and execute standard shell.\nThe options -c, -f, -l, and -s are mutually exclusive with -u." : "Change the effective user ID and group ID to that of <user>.\nA mere - implies -l.  If <user> is not given, root is assumed."}

Options:${u ? "\n -u, --user <user>               username" : ""}
 -m, -p, --preserve-environment      do not reset environment variables
 -w, --whitelist-environment <list>  don't reset specified variables

 -g, --group <group>             specify the primary group
 -G, --supp-group <group>        specify a supplemental group

 -, -l, --login                  make the shell a login shell
 -c, --command <command>         pass a single command to the shell with -c
 --session-command <command>     pass a single command to the shell with -c
                                   and do not create a new session
 -f, --fast                      pass -f to the shell (for csh or tcsh)
 -s, --shell <shell>             run <shell> if /etc/shells allows it
 -P, --pty                       create a new pseudo-terminal

 -h, --help                      display this help
 -V, --version                   display version

For more details see ${name}(1).`;
  };
  C.su = (argv, ctx) => (IG.isBusybox(ctx) ? busy : su)(argv, ctx);
  C.runuser = (argv, ctx) => su(argv, ctx);
  function* su(argv, ctx) {
    const { host: h, shell: sh, user: me, name } = ctx;
    const say = (t) => fail(`${name}: ${t}`);
    const { f, pos, bad } = IG.getopt(argv, "c:fg:G:lmpPs:w:hVu:", { "preserve-environment": "m", "whitelist-environment": "w", group: "g", "supp-group": "G", login: "l", command: "c", "session-command": "c", fast: "f", shell: "s", pty: "P", help: "h", version: "V", ...(name === "runuser" ? { user: "u" } : {}) }); // prettier-ignore
    if (bad || (f.u !== undefined && name === "su"))
      return say(`${bad || "invalid option -- 'u'"}\nTry '${name} --help' for more information.`);
    if (f.h) return ok(SU(name));
    if (f.V) return ok(`${name} from util-linux ${red(ctx) ? "2.37.4" : "2.37.2"}`);
    if (name === "runuser" && me !== "root") return say("may not be used by non-root users");
    const login = !!f.l || pos[0] === "-";
    if (pos[0] === "-") pos.shift();
    const target = f.u ?? pos[0] ?? "root";
    if (!has(h.users, target))
      return say(`user ${target} does not exist or the user entry does not contain all the required fields`);
    for (const g of [f.g, f.G]) if (g !== undefined && !has(h.groups, g)) return say(`group ${g} does not exist`);
    if ((f.g !== undefined || f.G !== undefined) && me !== "root")
      return say("only root can specify alternative groups");
    const u = h.users[target];
    const by = [name, ...argv];
    if (f.u !== undefined) {
      if (!pos.length) return say("no command was specified");
      return { stdout: "", stderr: "", code: yield* sh.as({ user: target, group: f.g, via: name, by }, null, pos, ctx.io) }; // prettier-ignore
    }
    if (name === "su") {
      const no = yield* enter(ctx, target);
      if (no !== null) return no;
    }
    // a shell of one's own choice: only one of /etc/shells, and not for an account whose shell keeps people out
    let shell = f.s && (f.m || f.p || true) ? f.s : u.shell || "/bin/sh";
    const listed = (ctx.vfs.read("/etc/shells") || "").split("\n");
    if (f.s && me !== "root" && !listed.includes(u.shell)) {
      ctx.err(`${name}: using restricted shell ${u.shell}\n`);
      shell = u.shell;
    }
    if (!ctx.vfs.exists(shell)) return fail(`${name}: failed to execute ${shell}: No such file or directory`, 127);
    if (/\/(nologin|false)$/.test(shell)) return fail(/false$/.test(shell) ? "" : "This account is currently not available."); // prettier-ignore
    const keep = f.m || f.p;
    const env = login
      ? sh.loginEnv(target, { TERM: ctx.env.TERM })
      : { ...ctx.env, ...(keep ? {} : { HOME: u.home, SHELL: shell, ...(target === "root" ? {} : { USER: target, LOGNAME: target }) }) }; // prettier-ignore
    if (!login && !keep && me === "root" && target === "root") Object.assign(env, { USER: "root", LOGNAME: "root" });
    if (login) env.SHELL = shell;
    delete env.PWD;
    delete env.OLDPWD;
    delete env.SHLVL;
    if (!login && !red(ctx) && !ctx.inside) env.PATH = sh.loginEnv(target, {}).PATH;
    if (!red(ctx) && !ctx.inside) env.MAIL = `/var/mail/${target}`; // pam_mail
    const frame = { user: target, group: f.g, via: name, by };
    if (login && h.vfs.isDir(u.home)) frame.cwd = u.home;
    if (f.c !== undefined) {
      const line = [/\/(da|a)?sh$/.test(shell) ? "sh" : "bash", "-c", f.c, ...(pos.length > 1 ? pos.slice(1) : [VFS.base(shell)])]; // prettier-ignore
      return { stdout: "", stderr: "", code: yield* sh.as(frame, env, line, ctx.io) };
    }
    if (ctx.io.stdin && !ctx.io.stdin.tty) {
      const line = [/\/(da|a)?sh$/.test(shell) ? "sh" : "bash"]; // echo whoami | su bob
      return { stdout: "", stderr: "", code: yield* sh.as(frame, env, line, ctx.io) };
    }
    const last = red(ctx) && login && name === "su" ? h.lastSu && h.lastSu[target] : null; // pam_lastlog
    if (last) ctx.out(`Last login: ${IG.strftime("%a %b %e %T %Z %Y", last.at)} on ${last.on}\n`);
    if (login) h.lastSu = { ...h.lastSu, [target]: { at: ctx.world.now(), on: sh.pts } };
    sh.open(target, { ...frame, login, env, shell });
    return ok();
  }
  /** The questions of su: null when somebody may go on, or the answer of the command. */
  function* enter(ctx, target) {
    const { host: h, user: me } = ctx;
    const pts = ctx.inside ? "pts/0" : ctx.shell.pts;
    if (me !== "root" && P.state(h, target) !== "open") {
      const typed = yield* ctx.ask("Password: ", { hidden: true, to: 2 });
      if (!P.right(h, target, typed)) {
        h.authLog(`su: pam_unix(su:auth): authentication failure; logname=${me} uid=${uid(h, me)} euid=0 tty=/dev/${pts} ruser=${me} rhost=  user=${target}`); // prettier-ignore
        h.authLog(`su: FAILED SU (to ${target}) ${me} on ${pts}`);
        const hint = P.state(h, target) === "none" && typeof typed === "string" ? IG.t("ℹ {0} にはパスワードが設定されていないため、su では切り替えられません。sudo -iu {0} を使うか、sudo passwd {0} で決めておきます。\n", { 0: target }) : ""; // prettier-ignore
        return fail(`su: Authentication failure\n${hint}`.trimEnd());
      }
    }
    const skips = me === "root" && red(ctx); // pam_succeed_if uid = 0
    if (h.expired(target) && !skips)
      return fail("Your account has expired; please contact your system administrator.\nsu: Authentication failure");
    const stale = !skips && P.stale(ctx, target);
    if (stale) {
      ctx.err(`You are required to change your password immediately (${stale}).\n`);
      const why = yield* P.renew(ctx, target, true);
      if (why) return fail(`su: ${why}`);
    }
    const a = h.aging(target);
    const left = a.last === "" || a.max >= 10000 ? Infinity : a.last + a.max - P.today(ctx);
    if (!stale && !skips && left <= a.warn) ctx.err(`Warning: your password will expire in ${left} day${left === 1 ? "" : "s"}\n`); // prettier-ignore
    h.authLog(`su: (to ${target}) ${me} on ${pts}`);
    h.authLog(`su: pam_unix(su:session): session opened for user ${target}(uid=${uid(h, target)}) by ${me}(uid=${uid(h, me)})`); // prettier-ignore
    return null;
  }

  const BUSY = `BusyBox v1.36.1 (2024-06-10 07:11:47 UTC) multi-call binary.

Usage: su [-lmp] [-s SH] [-] [USER [FILE ARGS | -c 'CMD' [ARG0 ARGS]]]

Run shell under USER (by default, root)

	-,-l	Clear environment, go to home dir, run shell as login shell
	-p,-m	Do not set new $HOME, $SHELL, $USER, $LOGNAME
	-c CMD	Command to pass to 'sh -c'
	-s SH	Shell to use instead of user's default`;
  function* busy(argv, ctx) {
    const { host: h, shell: sh, user: me } = ctx;
    if (argv.includes("--help")) return ok(BUSY);
    if (me !== "root") return fail("su: must be suid to work properly");
    const { f, pos, bad } = IG.getopt(argv, "lmpc:s:");
    if (bad) return fail(`su: ${bad.replace(/^invalid option -- '(.)'$/, "unrecognized option: $1")}\n${BUSY}`);
    const login = !!f.l || pos[0] === "-";
    if (pos[0] === "-") pos.shift();
    const target = pos[0] ?? "root";
    if (!has(h.users, target)) return fail(`su: unknown user ${target}`);
    const u = h.users[target];
    const shell = f.s || u.shell || "/bin/sh";
    if (/\/(nologin|false)$/.test(shell)) return fail("This account is not available");
    const own = { HOME: u.home, SHELL: shell, USER: target, LOGNAME: target };
    const env = login ? sh.loginEnv(target, { TERM: ctx.env.TERM }) : { ...ctx.env, ...(f.m || f.p ? {} : own) };
    for (const k of ["PWD", "OLDPWD", "SHLVL"]) delete env[k];
    const frame = { user: target, via: "su", by: ["su", ...argv], ...(login ? { cwd: u.home } : {}) };
    if (f.c !== undefined)
      return { stdout: "", stderr: "", code: yield* sh.as(frame, env, ["sh", "-c", f.c, ...pos.slice(1)], ctx.io) };
    if (ctx.io.stdin && !ctx.io.stdin.tty)
      return { stdout: "", stderr: "", code: yield* sh.as(frame, env, ["sh"], ctx.io) };
    sh.open(target, { ...frame, login, env, shell });
    return ok();
  }
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
