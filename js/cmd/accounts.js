/* Accounts the friendly way: adduser, addgroup, deluser and delgroup as Debian's and as BusyBox's (Alpine) have them.
 * Their options and words differ, and a Dockerfile fails with the wrong ones. useradd and groupadd: shadow.js. */
(function (IG) {
  "use strict";
  const C = IG.commands;
  const fail = (text, code = 1) => ({ stdout: "", stderr: text + "\n", code });
  const has = (o, k) => Object.hasOwn(o, k);

  /** {f, pos}: `valued` are the options with a value; they may stand anywhere. */
  function read(argv, valued, flags) {
    const f = {};
    const pos = [];
    for (let i = 0; i < argv.length; i++) {
      const a = String(argv[i]);
      const [, long, value] = /^--?([a-z][\w-]*)(=[\s\S]*)?$/.exec(a) || [];
      if (!a.startsWith("-") || a === "-") pos.push(a);
      else if (long !== undefined && valued.includes(long)) f[long] = value === undefined ? argv[++i] : value.slice(1);
      else if (long !== undefined && flags.includes(long)) f[long] = true;
      else return { bad: a };
    }
    return { f, pos };
  }
  /** The first number that nobody has, as a user and as a group. */
  function free(h, from, to) {
    const used = new Set(
      Object.values(h.users)
        .map((u) => u.uid)
        .concat(Object.values(h.groups).map((g) => g.gid)),
    );
    for (let n = from; n <= to; n++) if (!used.has(n)) return n;
    return to;
  }
  const byId = (h, id) => Object.keys(h.users).find((n) => h.users[n].uid === id);
  function group(h, name, gid) {
    h.groups[name] = { gid, members: new Set() };
    h.syncAccounts();
  }
  function user(h, name, o) {
    h.addUser(name, Object.assign({ createHome: false }, o));
    if (o.makeHome) h.makeHome(name, { empty: o.empty });
    h.syncAccounts();
    if (h.authLog && !h.inside)
      h.authLog(`useradd[4123]: new user: name=${name}, UID=${o.uid}, GID=${o.gid}, home=${o.home}, shell=${o.shell}`);
  }

  /* ---------------------------------------------------------------- Debian and Ubuntu */
  const VALUES = "home shell uid firstuid lastuid firstgid lastgid gecos comment ingroup gid conf".split(" ");
  const FLAGS = `system group disabled-password disabled-login no-create-home quiet debug force-badname allow-bad-names
    add_extra_groups add-extra-groups encrypt-home extrausers help version`.split(/\s+/);
  const DEL_VALUES = ["conf", "backup-to"];
  const DEL_FLAGS =
    "quiet debug version help group system only-if-empty remove-home remove-all-files backup force".split(" ");
  const ADD_HELP = `adduser [--home DIR] [--shell SHELL] [--no-create-home] [--uid ID]
[--firstuid ID] [--lastuid ID] [--gecos GECOS] [--ingroup GROUP | --gid ID]
[--disabled-password] [--disabled-login] [--add_extra_groups]
[--encrypt-home] USER
   Add a normal user

adduser --system [--home DIR] [--shell SHELL] [--no-create-home] [--uid ID]
[--gecos GECOS] [--group | --ingroup GROUP | --gid ID] [--disabled-password]
[--disabled-login] [--add_extra_groups] USER
   Add a system user

adduser --group [--gid ID] GROUP
addgroup [--gid ID] GROUP
   Add a user group

addgroup --system [--gid ID] GROUP
   Add a system group

adduser USER GROUP
   Add an existing user to an existing group

general options:
  --quiet | -q      don't give process information to stdout
  --force-badname   allow usernames which do not match the
                    NAME_REGEX[_SYSTEM] configuration variable
  --extrausers      uses extra users as the database
  --help | -h       usage message
  --version | -v    version number and copyright
  --conf | -c FILE  use FILE as configuration file

`;
  const DEL_HELP = `deluser USER
  remove a normal user from the system
  example: deluser mike

  --remove-home             remove the users home directory and mail spool
  --remove-all-files        remove all files owned by user
  --backup                  backup files before removing.
  --backup-to <DIR>         target directory for the backups.
                            Default is the current directory.
  --system                  only remove if system user

delgroup GROUP
deluser --group GROUP
  remove a group from the system
  example: deluser --group students

  --system                  only remove if system group
  --only-if-empty           only remove if no members left

deluser USER GROUP
  remove the user from a group
  example: deluser mike students

general options:
  --quiet | -q      don't give process information to stdout
  --help | -h       usage message
  --version | -v    version number and copyright
  --conf | -c FILE  use FILE as configuration file

`;
  const free1 = (all, id, from, to) => {
    const used = new Set(Object.values(all).map((x) => x[id]));
    for (let n = from; n <= to; n++) if (!used.has(n)) return n;
    return -1;
  };
  const systemId = (n) => n >= 100 && n <= 999;

  /** The last words of adduser and deluser. */
  class Stop {
    constructor(code) {
      this.code = code;
    }
  }
  /* adduser and deluser are scripts around useradd, passwd and so on. `me` is the name in their messages; work(o) prints as
   * it goes: o.say what --quiet leaves out, o.die an error that ends it, o.run another program. */
  const script = (me, help, values, flags, work) =>
    function* (argv, ctx) {
      const short = { "-q": "--quiet", "-h": "--help", "-v": "--version", "-c": "--conf" };
      const { f, pos, bad } = read(
        argv.map((a) => (Object.hasOwn(short, a) ? short[a] : a)),
        values,
        flags,
      );
      const number = !bad && ["uid", "gid", "firstuid", "lastuid"].find((k) => f[k] !== undefined && !/^[-+]?\d+$/.test(f[k])); // prettier-ignore
      if (bad || number) {
        ctx.err(number ? `Value "${f[number]}" invalid for option ${number} (number expected)\n` : `Unknown option: ${bad.replace(/^-+|=.*/g, "")}\n`); // prettier-ignore
        ctx.out(help);
        return { stdout: "", stderr: "", code: 1 };
      }
      if (f.help) return help;
      if (f.version) return `${me} version 3.118ubuntu5\n`;
      const o = {
        ctx,
        h: ctx.host,
        f,
        pos,
        say: (text) => f.quiet || ctx.out(`${text}\n`),
        die(text, code = 1) {
          ctx.err(`${me}: ${text}\n`);
          throw new Stop(code);
        },
        *run(...words) {
          const line = `\`${/^(passwd|chfn|gpasswd|crontab|tar)$/.test(words[0]) ? "/bin/" : "/sbin/"}${words.join(" ")}'`;
          let code;
          try {
            code = yield* ctx.shell.invoking(words, ctx.io);
          } catch (e) {
            if (!(e instanceof IG.bash.Flow) || !e.typed) throw e;
            this.die(`${line} exited from signal 2. Exiting.`);
          }
          if (code) this.die(`${line} returned error code ${code}. Exiting.`);
        },
      };
      try {
        yield* work(o);
        return "";
      } catch (e) {
        if (!(e instanceof Stop)) throw e;
        return { stdout: "", stderr: "", code: e.code };
      }
    };

  const adding = (me) =>
    script(me, ADD_HELP, VALUES, FLAGS, function* (o) {
      const { ctx, h, f, pos, say, die } = o;
      if (ctx.user !== "root") die("Only root may add a user or group to the system.");
      if (!pos[0] || pos.length > 2) die("Only one or two names allowed.");
      const groups = me === "addgroup" || !!f.group;
      if (pos.length === 2) {
        if ((f.system && me === "adduser") || f.group) die("Specify only one name in this mode.");
        const [name, into] = pos;
        if (!has(h.users, name)) die(`The user \`${name}' does not exist.`);
        if (!has(h.groups, into)) die(`The group \`${into}' does not exist.`);
        if (h.inGroup(name, into)) return say(`The user \`${name}' is already a member of \`${into}'.`);
        say(`Adding user \`${name}' to group \`${into}' ...`);
        yield* o.run("gpasswd", "-a", name, into);
        return say("Done.");
      }
      const [name] = pos;
      if (me === "adduser" && [f.group, f.ingroup, f.gid].filter((x) => x !== undefined).length > 1)
        die("The --group, --ingroup, and --gid options are mutually exclusive.");
      if (f.home !== undefined && !f.home.startsWith("/")) die("The home dir must be an absolute path.");
      if (f.home !== undefined && !f["no-create-home"] && ctx.vfs.isDir(f.home))
        say(`Warning: The home dir ${f.home} you specified already exists.`);
      if (f.home !== undefined && f["no-create-home"] && !ctx.vfs.isDir(f.home))
        say(`Warning: The home dir ${f.home} you specified can't be accessed: No such file or directory`);
      if (!/^[\w.][-@.\w]*\$?$/.test(name))
        die(`To avoid problems, the username should consist only of\nletters, digits, underscores, periods, at signs and dashes, and not start with\na dash (as defined by IEEE Std 1003.1-2001). For compatibility with Samba\nmachine accounts $ is also supported at the end of the username`); // prettier-ignore
      if (!(f.system ? /^[A-Za-z][-\w]*$/ : /^[a-z][-a-z0-9_]*$/).test(name)) {
        if (f["force-badname"] || f["allow-bad-names"]) say("Allowing use of questionable username.");
        else
          die("Please enter a username matching the regular expression configured\nvia the NAME_REGEX[_SYSTEM] configuration variable.  Use the `--force-badname'\noption to relax this check or reconfigure NAME_REGEX."); // prettier-ignore
      }
      if (groups && !(f.system && me === "adduser")) return yield* newGroup(o, name);
      return yield* newUser(o, name);
    });
  function* newGroup({ h, f, say, die, run }, name) {
    const there = has(h.groups, name);
    if (there && f.system) {
      const { gid } = h.groups[name];
      if (systemId(gid)) die(`The group \`${name}' already exists as a system group. Exiting.`, 0);
      die(`The group \`${name}' already exists${f.gid !== undefined && Number(f.gid) !== gid ? ", but has a different GID" : " and is not a system group"}. Exiting.`); // prettier-ignore
    }
    if (there) die(`The group \`${name}' already exists.`);
    if (f.gid !== undefined && h.groupName(Number(f.gid))) die(`The GID \`${f.gid}' is already in use.`);
    const gid = f.gid ?? free1(h.groups, "gid", ...(f.system ? [100, 999] : [1000, 59999]));
    say(`Adding group \`${name}' (GID ${gid}) ...`);
    yield* run("groupadd", "-g", String(gid), name);
    say("Done.");
  }
  function* newUser(o, name) {
    const { ctx, h, f, say, die } = o;
    const newer = !!h.inside; // Debian 12 and Ubuntu 24.04: other words than Ubuntu 22.04
    const { system } = f;
    const uids = system ? [100, 999] : [Number(f.firstuid) || 1000, Number(f.lastuid) || 59999];
    if (has(h.users, name)) {
      const { uid } = h.users[name];
      if (!system) die(`The user \`${name}' already exists.`);
      if (f.uid !== undefined && Number(f.uid) !== uid)
        die(`The user \`${name}' already exists with a different UID. Exiting.`);
      if (!systemId(uid)) die(`The user \`${name}' already exists, but is not a system user. Exiting.`);
      return say(`The system user \`${name}' already exists. Exiting.`);
    }
    if (f.uid !== undefined && byId(h, Number(f.uid))) die(`The UID ${f.uid} is already in use.`);
    // a group of its own, as normal users have it
    const own = f.group || (!system && f.ingroup === undefined && f.gid === undefined);
    if (own && has(h.groups, name) && !system) die(`The group \`${name}' already exists.`);
    if (own && f.uid !== undefined && h.groupName(Number(f.uid))) die(`The GID ${f.uid} is already in use.`);
    if (f.ingroup !== undefined && !has(h.groups, f.ingroup)) die(`The group \`${f.ingroup}' does not exist.`);
    if (f.gid !== undefined && !h.groupName(Number(f.gid))) die(`The GID ${f.gid} does not exist.`);
    if (!own && !f.ingroup && f.gid === undefined && !has(h.groups, "nogroup")) group(h, "nogroup", 65534);
    const into = own ? name : f.ingroup || (f.gid === undefined ? "nogroup" : h.groupName(Number(f.gid)));
    if (!system) say(`Adding user \`${name}' ...`);
    const uid = f.uid === undefined ? free1(h.users, "uid", ...uids) : Number(f.uid);
    if (uid < 0) {
      ctx.err(`adduser: No UID${own ? "/GID pair" : ""} is available in the range ${uids[0]}-${uids[1]} (FIRST_${system ? "SYS_" : ""}UID - LAST_${system ? "SYS_" : ""}UID).\n`); // prettier-ignore
      die(`The user \`${name}' was not created.`);
    }
    if (system) say(`Adding system user \`${name}' (UID ${uid}) ...`);
    if (own && !has(h.groups, name)) {
      const gid = f.uid === undefined ? free1(h.groups, "gid", ...(system ? [100, 999] : [1000, 59999])) : uid;
      say(`Adding new group \`${name}' (${system ? "GID " : ""}${gid}) ...`);
      yield* o.run("groupadd", "-g", String(gid), name);
    }
    const { gid } = h.groups[into];
    say(`Adding new user \`${name}' (${system ? "UID " : ""}${uid}) with group \`${into}${newer && !system ? ` (${gid})` : ""}' ...`); // prettier-ignore
    const home = f.home || (system && newer ? "/nonexistent" : `/home/${name}`);
    const shell = f.shell || (system ? "/usr/sbin/nologin" : "/bin/bash");
    yield* o.run("useradd", "-d", home, "-g", into, "-s", shell, "-u", String(uid), name);
    if (system) {
      if (!f["disabled-login"]) h.users[name].password = "*";
      if (f.gecos !== undefined) named(h, name, f.gecos);
      homeOf(o, name, home, true);
      return h.syncAccounts();
    }
    homeOf(o, name, home, false);
    if (f["disabled-password"] && !f["disabled-login"]) h.users[name].password = "*";
    h.syncAccounts();
    if (!f["disabled-password"] && !f["disabled-login"]) yield* newPassword(o, name);
    if (f.gecos !== undefined) named(h, name, f.gecos);
    else
      do yield* o.run("chfn", name);
      while (/^[nN]/.test(yield* again(o, "Is the information correct? [Y/n] ", 625, true)));
    if (newer && has(h.groups, "users")) {
      say(`Adding new user \`${name}' to supplemental / extra groups \`users' ...`);
      say(`Adding user \`${name}' to group \`users' ...`);
      h.groups.users.members.add(name);
      h.syncAccounts();
    }
    return undefined;
  }
  function named(h, name, gecos) {
    h.users[name].gecos = `${gecos}${gecos.includes(",") ? "" : ",,,"}`;
    h.syncAccounts();
  }
  function homeOf({ ctx, h, f, say }, name, home, empty) {
    const { vfs } = ctx;
    if (f["no-create-home"] || home === "/nonexistent") return say(`Not creating home directory \`${home}'.`);
    if (vfs.exists(home)) {
      say(`The home directory \`${home}' already exists.  Not copying from \`/etc/skel'.`);
      const n = vfs.node(home);
      if (n.owner !== name || n.group !== h.primaryGroup(name))
        ctx.err(`adduser: Warning: The home directory \`${home}' does not belong to the user you are currently creating.\n`); // prettier-ignore
      return undefined;
    }
    say(`Creating home directory \`${home}' ...`);
    h.makeHome(name, { empty });
    return empty || say("Copying files from `/etc/skel' ...");
  }
  /* One of its own questions. chfn, before it, has read all that a file or a pipe had (`emptied`); then Perl complains. */
  function* again({ ctx }, text, line, emptied = false) {
    const { stdin } = ctx.io;
    if (!stdin.tty && (emptied || stdin.pos >= stdin.data.length)) {
      stdin.pos = stdin.data.length;
      const what = ["chop", "pattern match (m//)"];
      ctx.err(what.map((w, k) => `Use of uninitialized value $answer in ${w} at /usr/sbin/adduser line ${line + k}.\n`).join("")); // prettier-ignore
      ctx.out(text);
      return "";
    }
    return (yield* ctx.ask(text)) || "";
  }
  function* newPassword(o, name) {
    for (;;) {
      const code = yield* o.ctx.shell.invoking(["passwd", name], o.ctx.io);
      if (!code) return;
      if (code === 1) o.ctx.out("Permission denied\n");
      if (!/^[yY]/.test(yield* again(o, "Try again? [y/N] ", 595))) return;
    }
  }

  /* ---- away with them: deluser, delgroup */
  const removing = (me) =>
    script(`/usr/sbin/${me}`, DEL_HELP, DEL_VALUES, DEL_FLAGS, function* (o) {
      const { ctx, h, f, pos, say, die } = o;
      const groups = me === "delgroup" || !!f.group;
      if (ctx.user !== "root") die("Only root may remove a user or group from the system.");
      if (!pos.length) pos.push((yield* ctx.ask(`Enter a ${groups ? "group" : "user"} name to remove: `)) || "");
      if (!pos[0] || pos.length > 2) die("Only one or two names allowed.");
      const [name, from] = pos;
      if (pos.length === 2) {
        if (!has(h.users, name)) die(`The user \`${name}' does not exist.`, 2);
        if (!has(h.groups, from)) die(`The group \`${from}' does not exist.`, 3);
        if (h.primaryGroup(name) === from) die("You may not remove the user from their primary group.", 7);
        if (!h.groups[from].members.has(name)) die(`The user \`${name}' is not a member of group \`${from}'.`, 6);
        say(`Removing user \`${name}' from group \`${from}' ...`);
        h.groups[from].members.delete(name);
        h.syncAccounts();
        return say("Done.");
      }
      if (groups) {
        const told = (text) => {
          say(text);
          throw new Stop(3);
        };
        if (!has(h.groups, name)) told(`The group \`${name}' does not exist.`);
        const { gid, members } = h.groups[name];
        if (f.system && !systemId(gid)) told(`The group \`${name}' is not a system group. Exiting.`);
        if (f["only-if-empty"] && members.size) die(`The group \`${name}' is not empty!`, 5);
        const owner = Object.keys(h.users).find((u) => h.users[u].gid === gid);
        if (owner) die(`\`${owner}' still has \`${name}' as their primary group!`, 7);
        say(`Removing group \`${name}' ...`);
        yield* o.run("groupdel", name);
        return say("Done.");
      }
      const u = has(h.users, name) ? h.users[name] : null;
      if (!u && f.system) return say(`The user \`${name}' does not exist, but --system was given. Exiting.`);
      if (!u) return die(`The user \`${name}' does not exist.`, 2);
      if (f.system && !systemId(u.uid)) {
        say(`The user \`${name}' is not a system user. Exiting.`);
        throw new Stop(1);
      }
      if (!u.uid && !f.force) {
        ctx.out("WARNING: You are just about to delete the root account (uid 0)\nUsually this is never required as it may render the whole system unusable\nIf you really want this, call deluser with parameter --force\nStopping now without having performed any action\n"); // prettier-ignore
        throw new Stop(9);
      }
      if (f["remove-home"] || f["remove-all-files"]) yield* filesOf(o, name, u);
      const table = `/var/spool/cron/crontabs/${name}`;
      if (ctx.vfs.exists(table)) {
        ctx.vfs.remove(table);
        say("Removing crontab ...");
      }
      say(`Removing user \`${name}' ...`);
      const main = h.primaryGroup(name);
      const others = Object.keys(h.users).filter((n) => n !== name && h.users[n].gid === u.gid);
      if (!others.length && !(has(h.groups, main) && h.groups[main].members.size))
        say(`Warning: group \`${main}' has no more members.`);
      yield* o.run("userdel", name);
      return say("Done.");
    });
  /** deluser --remove-home, --remove-all-files, --backup. */
  function* filesOf({ ctx, h, f, say, run }, name, { home }) {
    const { vfs } = ctx;
    say("Looking for files to backup/remove ...");
    const all = !!f["remove-all-files"];
    const mounts = IG.mounts(h)
      .map((m) => m.target)
      .filter((at) => at !== "/");
    const kept = (path) => /^\/(bin|boot|dev|etc|initrd|lib\d*|proc|root|run|sbin|sys|usr|var)?$/.test(path) || mounts.includes(path); // prettier-ignore
    const paths = all
      ? vfs.walk("/").filter((p) => !/^\/(proc|sys)\//.test(p) && vfs.lnode(p) && vfs.lnode(p).owner === name)
      : vfs.isDir(home) && !kept(home)
        ? [home, ...vfs.walk(home)]
        : [];
    if (!all && vfs.isDir(home) && kept(home)) say(`Not backing up/removing \`${home}', ${mounts.includes(home) ? "it is a mount point" : `it matches ^${home}$`}.`); // prettier-ignore
    const spool = `/var/mail/${name}`;
    if (vfs.exists(spool) && !paths.includes(spool)) paths.push(spool);
    const files = [...new Set(paths)].filter((p) => vfs.lnode(p));
    if (f.backup || f["backup-to"] !== undefined) {
      const dir = f["backup-to"] ?? ".";
      say(`Backing up files to be removed to ${dir} ...`);
      ctx.out(`backup_name = ${dir}/${name}.tar\n`);
      const list = files.filter((p) => vfs.lnode(p).type !== "d");
      const to = `${dir}/${name}.tar${h.hasCommand("bzip2") ? ".bz2" : ".gz"}`;
      yield* run("tar", to.endsWith("2") ? "--bzip2" : "--gzip", "-cf", to, ...list);
      const n = vfs.node(ctx.resolve(to));
      if (n) n.mode = 0o600;
    }
    if (!files.length) return;
    say("Removing files ...");
    for (const p of files.filter((x) => vfs.lnode(x).type !== "d")) vfs.remove(p);
    const dirs = files.filter((x) => vfs.lnode(x)).sort((a, b) => (a < b ? 1 : -1)); // the inner ones first
    for (const p of dirs) if (!vfs.children(p).length) vfs.remove(p, true);
  }

  /* ---------------------------------------------------------------- BusyBox */
  const banner = "BusyBox v1.36.1 (2024-06-10 07:11:47 UTC) multi-call binary.\n\n";
  const USAGE = {
    adduser: `${banner}Usage: adduser [OPTIONS] USER [GROUP]\n\nCreate new user, or add USER to GROUP\n\n\t-h DIR\t\tHome directory\n\t-g GECOS\tGECOS field\n\t-s SHELL\tLogin shell\n\t-G GRP\t\tGroup\n\t-S\t\tCreate a system user\n\t-D\t\tDon't assign a password\n\t-H\t\tDon't create home directory\n\t-u UID\t\tUser id\n\t-k SKEL\t\tSkeleton directory (/etc/skel)`,
    addgroup: `${banner}Usage: addgroup [-g GID] [-S] [USER] GROUP\n\nAdd a group or add a user to a group\n\n\t-g GID\tGroup id\n\t-S\tCreate a system group`,
    deluser: `${banner}Usage: deluser [--remove-home] USER\n\nDelete USER from the system\n\n\t--remove-home\tRemove user's home directory`,
    delgroup: `${banner}Usage: delgroup [USER] GROUP\n\nDelete group GROUP from the system or user USER from group GROUP`,
  };
  /** Short options as getopt reads them: -Su 101 is -S -u 101. */
  function short(argv, known, name) {
    const f = {};
    const pos = [];
    for (let i = 0; i < argv.length; i++) {
      const a = String(argv[i]);
      if (!/^-./.test(a)) pos.push(a);
      else if (a.startsWith("--")) return { no: fail(`${name}: unrecognized option: ${a.slice(2)}\n${USAGE[name]}`) };
      else
        for (let j = 1; j < a.length; j++) {
          const at = known.indexOf(a[j]);
          if (at < 0 || a[j] === ":") return { no: fail(`${name}: unrecognized option: ${a[j]}\n${USAGE[name]}`) };
          if (known[at + 1] !== ":") f[a[j]] = true;
          else {
            f[a[j]] = a.slice(j + 1) || argv[++i];
            break;
          }
        }
    }
    return { f, pos };
  }
  function* busyUser(argv, ctx) {
    const h = ctx.host;
    const { f, pos, no } = short(argv, "h:g:s:G:DSHu:k:", "adduser");
    if (no) return no;
    if (!pos.length || pos.length > 2) return fail(USAGE.adduser);
    if (ctx.user !== "root") return fail("adduser: must be suid to work properly");
    const [name, into] = pos;
    if (into) return busyGroup([name, into], ctx, "adduser");
    const odd = /[^\w.-]/.exec(name);
    if (odd) return fail(`adduser: illegal character with code ${odd[0].charCodeAt(0)} at position ${odd.index}`);
    if (has(h.users, name)) return fail(`adduser: user '${name}' in use`);
    if (f.G !== undefined && !has(h.groups, f.G)) return fail(`adduser: unknown group ${f.G}`);
    const uid = f.u === undefined ? free(h, ...(f.S ? [100, 999] : [1000, 59999])) : Number(f.u);
    if (byId(h, uid)) return fail(`adduser: uid '${uid}' in use`);
    let into1 = f.G;
    if (!into1 && f.S) {
      into1 = "nogroup";
      if (!has(h.groups, into1)) group(h, into1, 65533);
    }
    if (!into1) {
      into1 = name;
      if (!has(h.groups, name))
        group(h, name, Object.values(h.groups).some((g) => g.gid === uid) ? free(h, 1000, 59999) : uid);
    }
    const home = f.h || `/home/${name}`;
    user(h, name, {
      uid,
      gid: h.groups[into1].gid,
      home,
      shell: f.s || (f.S ? "/sbin/nologin" : "/bin/sh"),
      gecos: f.g || "Linux User,,,",
      makeHome: !f.H,
      empty: true,
    });
    if (f.D || f.S) return "";
    return (yield* IG.passwords.renewBusy(ctx, name)) ? "" : { stdout: "", stderr: "", code: 1 };
  }
  function busyGroup(argv, ctx, name = "addgroup") {
    const h = ctx.host;
    const { f, pos, no } = short(argv, "g:S", "addgroup");
    if (no) return no;
    if (!pos.length || pos.length > 2) return fail(USAGE.addgroup);
    if (ctx.user !== "root") return fail(`${name}: must be suid to work properly`);
    if (pos.length === 2) {
      if (!has(h.users, pos[0])) return fail(`${name}: unknown user ${pos[0]}`);
      if (!has(h.groups, pos[1])) return fail(`${name}: unknown group ${pos[1]}`);
      h.groups[pos[1]].members.add(pos[0]);
      h.syncAccounts();
      return "";
    }
    if (has(h.groups, pos[0])) return fail(`${name}: group '${pos[0]}' in use`);
    const gid = f.g === undefined ? free(h, ...(f.S ? [100, 999] : [1000, 59999])) : Number(f.g);
    if (Object.values(h.groups).some((g) => g.gid === gid)) return fail(`${name}: gid '${gid}' in use`);
    group(h, pos[0], gid);
    return "";
  }

  function busyRemove(argv, ctx, name) {
    const h = ctx.host;
    const whole = argv.includes("--remove-home");
    const pos = argv.filter((a) => !a.startsWith("-"));
    if (!pos.length || pos.length > 2) return fail(USAGE[name]);
    if (ctx.user !== "root") return fail(`${name}: must be suid to work properly`);
    const [who, from] = pos;
    if (from !== undefined) {
      if (!has(h.users, who)) return fail(`${name}: unknown user ${who}`);
      if (!has(h.groups, from)) return fail(`${name}: unknown group ${from}`);
      h.groups[from].members.delete(who);
      h.syncAccounts();
      return "";
    }
    if (name === "delgroup") {
      if (!has(h.groups, who)) return fail(`${name}: unknown group ${who}`);
      const owner = Object.keys(h.users).find((u) => h.users[u].gid === h.groups[who].gid);
      if (owner) return fail(`delgroup: '${owner}' still has '${who}' as their primary group!`);
      delete h.groups[who];
      h.syncAccounts();
      return "";
    }
    if (!has(h.users, who)) return fail(`${name}: unknown user ${who}`);
    const { gid, home } = h.users[who];
    delete h.users[who];
    for (const g of Object.values(h.groups)) g.members.delete(who);
    if (has(h.groups, who) && h.groups[who].gid === gid && !Object.values(h.users).some((u) => u.gid === gid))
      delete h.groups[who];
    h.syncAccounts();
    if (whole && ctx.vfs.exists(home)) ctx.vfs.remove(home, true);
    return "";
  }

  // on Red Hat adduser is another name of useradd
  const [adduser, addgroup] = ["adduser", "addgroup"].map(adding);
  const [deluser, delgroup] = ["deluser", "delgroup"].map(removing);
  C.adduser = (argv, ctx) => (IG.isBusybox(ctx) ? busyUser(argv, ctx) : (ctx.host.os === "rhel" ? C.useradd : adduser)(argv, ctx)); // prettier-ignore
  C.addgroup = (argv, ctx) => (IG.isBusybox(ctx) ? busyGroup : addgroup)(argv, ctx);
  C.deluser = (argv, ctx) => (IG.isBusybox(ctx) ? busyRemove(argv, ctx, "deluser") : deluser(argv, ctx));
  C.delgroup = (argv, ctx) => (IG.isBusybox(ctx) ? busyRemove(argv, ctx, "delgroup") : delgroup(argv, ctx));
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
