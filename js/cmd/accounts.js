/* Accounts the friendly way: adduser, addgroup, deluser and delgroup as Debian's and as BusyBox's (Alpine) have them.
 * Their options and words differ, and a Dockerfile fails with the wrong ones. useradd and groupadd: sysutils.js. */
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
    if (o.makeHome) h.makeHome(name, o.empty);
    h.syncAccounts();
    if (h.authLog && !h.inside)
      h.authLog(`useradd[4123]: new user: name=${name}, UID=${o.uid}, GID=${o.gid}, home=${o.home}, shell=${o.shell}`);
  }

  /* ---------------------------------------------------------------- Debian and Ubuntu */
  const VALUES = "home shell uid firstuid lastuid firstgid lastgid gecos comment ingroup gid conf".split(" ");
  const FLAGS =
    "system group disabled-password disabled-login no-create-home quiet debug force-badname allow-bad-names add_extra_groups add-extra-groups".split(
      " ",
    );
  /** A user into a group that exists. */
  function join(ctx, name, into, cmd) {
    const h = ctx.host;
    if (!has(h.users, name)) return fail(`${cmd}: The user \`${name}' does not exist.`);
    if (!has(h.groups, into)) return fail(`${cmd}: The group \`${into}' does not exist.`);
    if (h.inGroup(name, into)) return `The user \`${name}' is already a member of \`${into}'.`;
    h.groups[into].members.add(name);
    h.syncAccounts();
    return `Adding user \`${name}' to group \`${into}' ...\nAdding user ${name} to group ${into}\nDone.`;
  }
  function addGroup(ctx, cmd, f, name) {
    const h = ctx.host;
    if (has(h.groups, name))
      return f.system
        ? `The group \`${name}' already exists as a system group. Exiting.`
        : fail(`${cmd}: The group \`${name}' already exists.`);
    const gid = f.gid === undefined ? free(h, ...(f.system ? [100, 999] : [1000, 59999])) : Number(f.gid);
    if (Object.values(h.groups).some((g) => g.gid === gid)) return fail(`${cmd}: The GID ${gid} is already in use.`);
    group(h, name, gid);
    return `Adding group \`${name}' (GID ${gid}) ...\nDone.`;
  }
  function debianUser(argv, ctx) {
    const h = ctx.host;
    if (ctx.user !== "root") return fail("adduser: Only root may add a user or group to the system.");
    const { f, pos, bad } = read(argv, VALUES, FLAGS);
    if (bad)
      return fail(
        `Unknown option: ${bad.replace(/^-+/, "")}\nadduser [--home DIR] [--shell SHELL] [--no-create-home] [--uid ID]\n[--firstuid ID] [--lastuid ID] [--gecos GECOS] [--ingroup GROUP | --gid ID]\n[--disabled-password] [--disabled-login] [--add_extra_groups] USER\n   Add a normal user`,
      );
    const [name, into] = pos;
    if (!name || pos.length > 2) return fail("adduser: Only one or two names allowed.");
    if (into) return join(ctx, name, into, "adduser");
    if (f.group && !f.system) return addGroup(ctx, "adduser", f, name);
    const newer = !!h.inside; // Debian 12: other words than Ubuntu 22.04
    if (!/^[a-z][-a-z0-9_]*\$?$/.test(name))
      return fail(
        `adduser: Please enter a username matching the regular expression configured\nvia the NAME_REGEX${f.system ? "_SYSTEM" : ""} configuration variable.  Use the \`--force-badname'\noption to relax this check or reconfigure NAME_REGEX.`,
      );
    if (has(h.users, name))
      return f.system
        ? `The system user \`${name}' already exists. Exiting.`
        : fail(`adduser: The user \`${name}' already exists.`);
    const uid =
      f.uid === undefined
        ? free(h, Number(f.firstuid) || (f.system ? 100 : 1000), f.system ? 999 : 59999)
        : Number(f.uid);
    if (byId(h, uid)) return fail(`adduser: The UID ${uid} is already in use.`);
    const say = [];
    const own = !f.ingroup && !f.gid && (!f.system || f.group);
    let into1 = f.ingroup || (f.gid && h.groupName(Number(f.gid))) || (own ? name : "nogroup");
    say.push(f.system ? `Adding system user \`${name}' (UID ${uid}) ...` : `Adding user \`${name}' ...`);
    if (own) {
      if (!f.system && has(h.groups, name))
        return fail(`${say.join("\n")}\nadduser: The group \`${name}' already exists.`);
      const taken = Object.values(h.groups).some((g) => g.gid === uid);
      const gid = taken ? free(h, f.system ? 100 : 1000, 59999) : uid;
      if (!has(h.groups, name)) group(h, name, gid);
      say.push(`Adding new group \`${name}' (${f.system ? "GID " : ""}${gid}) ...`);
    } else if (!has(h.groups, into1)) {
      if (into1 !== "nogroup") return fail(`adduser: The group \`${f.ingroup || f.gid}' does not exist.`);
      into1 = "nogroup";
      group(h, into1, 65534);
    }
    const { gid } = h.groups[into1];
    const home = f.home || (f.system && newer ? "/nonexistent" : `/home/${name}`);
    const skip = !!f["no-create-home"] || home === "/nonexistent" || ctx.vfs.exists(home);
    say.push(
      `Adding new user \`${name}' (${f.system ? "UID " : ""}${uid}) with group \`${into1}${newer && !f.system ? ` (${gid})` : ""}' ...`,
    );
    user(h, name, {
      uid,
      gid,
      home,
      shell: f.shell || (f.system ? "/usr/sbin/nologin" : "/bin/bash"),
      gecos: f.gecos ? `${f.gecos}${f.gecos.includes(",") ? "" : ",,,"}` : f.system ? "" : ",,,",
      makeHome: !skip,
    });
    if (!skip) {
      say.push(`Creating home directory \`${home}' ...`);
      if (!f.system) say.push("Copying files from `/etc/skel' ...");
    } else if (f["no-create-home"] || home === "/nonexistent") say.push(`Not creating home directory \`${home}'.`);
    if (newer && !f.system && has(h.groups, "users")) {
      h.groups.users.members.add(name);
      h.syncAccounts();
      say.push(
        `Adding new user \`${name}' to supplemental / extra groups \`users' ...`,
        `Adding user \`${name}' to group \`users' ...`,
      );
    }
    if (f.quiet) return "";
    if (!f.system && !f["disabled-password"] && !f["disabled-login"])
      say.push(
        IG.t(
          "ℹ パスワード入力は再現できないため未設定のままです（echo '{0}:password' | sudo chpasswd で設定できます）。",
          {
            0: name,
          },
        ),
      );
    return say.join("\n");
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
  function busyUser(argv, ctx) {
    const h = ctx.host;
    const { f, pos, no } = short(argv, "h:g:s:G:DSHu:k:", "adduser");
    if (no) return no;
    if (!pos.length || pos.length > 2) return fail(USAGE.adduser);
    if (ctx.user !== "root") return fail("adduser: must be suid to work properly");
    const [name, into] = pos;
    if (into) return busyGroup([name, into], ctx, "adduser");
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
    return fail(`Changing password for ${name}\nNew password: \npasswd: password for ${name} is unchanged`);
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

  /* ---------------------------------------------------------------- away with them */
  function remove(argv, ctx, name) {
    const h = ctx.host;
    const busy = IG.isBusybox(ctx);
    const whole = argv.includes("--remove-home") || argv.includes("--remove-all-files");
    const pos = argv.filter((a) => !a.startsWith("-"));
    const no = (what, who, code) =>
      busy
        ? fail(`${name}: unknown ${what} ${who}`)
        : fail(`/usr/sbin/${name}: The ${what} \`${who}' does not exist.`, code);
    if (ctx.user !== "root")
      return fail(
        busy
          ? `${name}: must be suid to work properly`
          : `/usr/sbin/${name}: Only root may remove a user or group from the system.`,
      );
    if (!pos.length) return fail(busy ? USAGE[name] : `/usr/sbin/${name}: Only one or two names allowed.`);
    if (pos.length === 2) {
      if (!has(h.users, pos[0])) return no("user", pos[0], 2);
      if (!has(h.groups, pos[1])) return no("group", pos[1], 3);
      if (!h.groups[pos[1]].members.delete(pos[0]))
        return busy ? "" : fail(`/usr/sbin/${name}: The user \`${pos[0]}' is not a member of group \`${pos[1]}'.`, 6);
      h.syncAccounts();
      return busy ? "" : `Removing user \`${pos[0]}' from group \`${pos[1]}' ...\nDone.`;
    }
    const [who] = pos;
    if (name === "delgroup" || argv.includes("--group")) {
      if (!has(h.groups, who)) return no("group", who, 3);
      const owner = Object.keys(h.users).find((u) => h.users[u].gid === h.groups[who].gid);
      if (owner)
        return fail(
          busy
            ? `delgroup: '${owner}' still has '${who}' as their primary group!`
            : `/usr/sbin/${name}: \`${owner}' still has \`${who}' as their primary group!`,
          busy ? 1 : 7,
        );
      delete h.groups[who];
      h.syncAccounts();
      return busy ? "" : `Removing group \`${who}' ...\nDone.`;
    }
    if (!has(h.users, who)) return no("user", who, 2);
    const { gid, home } = h.users[who];
    delete h.users[who];
    for (const g of Object.values(h.groups)) g.members.delete(who);
    const alone = has(h.groups, who) && h.groups[who].gid === gid && !Object.values(h.users).some((u) => u.gid === gid);
    if (alone) delete h.groups[who];
    h.syncAccounts();
    if (whole && ctx.vfs.exists(home)) ctx.vfs.remove(home, true);
    if (busy) return "";
    return [
      ...(whole ? ["Looking for files to backup/remove ...", "Removing files ..."] : []),
      `Removing user \`${who}' ...`,
      ...(alone ? [`Warning: group \`${who}' has no more members.`] : []),
      "Done.",
    ].join("\n");
  }

  C.adduser = (argv, ctx) =>
    IG.isBusybox(ctx)
      ? busyUser(argv, ctx)
      : ctx.host.os === "rhel" // there it is another name of useradd
        ? C.useradd(argv, ctx)
        : debianUser(argv, ctx);
  C.addgroup = (argv, ctx) => {
    if (IG.isBusybox(ctx)) return busyGroup(argv, ctx);
    if (ctx.user !== "root") return fail("addgroup: Only root may add a user or group to the system.");
    const { f, pos, bad } = read(argv, VALUES, FLAGS);
    if (bad) return fail(`Unknown option: ${bad.replace(/^-+/, "")}`);
    if (!pos.length) return fail("addgroup: Only one or two names allowed.");
    return pos.length === 2 ? join(ctx, pos[0], pos[1], "addgroup") : addGroup(ctx, "addgroup", f, pos[0]);
  };
  C.deluser = (argv, ctx) => remove(argv, ctx, "deluser");
  C.delgroup = (argv, ctx) => remove(argv, ctx, "delgroup");
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
