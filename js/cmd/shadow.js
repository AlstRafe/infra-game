/* Accounts as the shadow tools make and change them: useradd usermod userdel groupadd groupmod groupdel (4.8.1 on Ubuntu,
 * 4.9 on Red Hat). adduser and its kind, which talk about what they do: accounts.js; passwords: passwd.js. */
(function (IG) {
  "use strict";
  const C = IG.commands;
  const VFS = IG.VFS;
  const has = (o, k) => Object.hasOwn(o, k);
  const red = (ctx) => ctx.host.os === "rhel";

  /* ================================================================ usage */
  const ROOT = "-R, --root CHROOT_DIR|directory to chroot into";
  const PREFIX = "-P, --prefix PREFIX_DIR|prefix directory where are located the /etc/* files";
  const HELP = "-h, --help|display this help message and exit";
  const EXTRA = "    --extrausers|Use the extra users database";
  /** Per command: its options as getopt takes them, the words behind its name, and the rows of the usage. */
  const TOOLS = {
    useradd: {
      short: "b:c:d:De:f:g:G:hk:K:lmMNop:rR:P:s:u:UZ:",
      long: `base-dir=b comment=c home-dir=d defaults=D expiredate=e inactive=f gid=g groups=G help=h skel=k key=K no-log-init=l
        create-home=m no-create-home=M no-user-group=N non-unique=o password=p system=r root=R prefix=P shell=s uid=u
        user-group=U selinux-user=Z btrfs-subvolume-home`,
      use: "[options] LOGIN\n       useradd -D\n       useradd -D [options]",
      rows: (r) => [
        `    --badname${r ? "" : "s"}|do not check for bad names`,
        "-b, --base-dir BASE_DIR|base directory for the home directory of the|new account",
        "    --btrfs-subvolume-home|use BTRFS subvolume for home directory",
        "-c, --comment COMMENT|GECOS field of the new account",
        "-d, --home-dir HOME_DIR|home directory of the new account",
        "-D, --defaults|print or change default useradd configuration",
        "-e, --expiredate EXPIRE_DATE|expiration date of the new account",
        "-f, --inactive INACTIVE|password inactivity period of the new account",
        "-g, --gid GROUP|name or ID of the primary group of the new|account",
        "-G, --groups GROUPS|list of supplementary groups of the new|account",
        HELP,
        "-k, --skel SKEL_DIR|use this alternative skeleton directory",
        "-K, --key KEY=VALUE|override /etc/login.defs defaults",
        "-l, --no-log-init|do not add the user to the lastlog and|faillog databases",
        "-m, --create-home|create the user's home directory",
        "-M, --no-create-home|do not create the user's home directory",
        "-N, --no-user-group|do not create a group with the same name as|the user",
        "-o, --non-unique|allow to create users with duplicate|(non-unique) UID",
        "-p, --password PASSWORD|encrypted password of the new account",
        "-r, --system|create a system account",
        ROOT,
        PREFIX,
        "-s, --shell SHELL|login shell of the new account",
        "-u, --uid UID|user ID of the new account",
        "-U, --user-group|create a group with the same name as the user",
        "-Z, --selinux-user SEUSER|use a specific SEUSER for the SELinux user mapping",
        ...(r ? [] : [EXTRA]),
      ],
    },
    usermod: {
      short: "abc:d:e:f:g:G:hl:Lmop:R:P:s:u:Uv:V:w:W:Z:",
      long: `append=a comment=c home=d expiredate=e inactive=f gid=g groups=G help=h login=l lock=L move-home=m non-unique=o
        password=p root=R prefix=P shell=s uid=u unlock=U add-subuids=v del-subuids=V add-subgids=w del-subgids=W
        selinux-user=Z`,
      use: "[options] LOGIN",
      rows: (r) => [
        `-b, --badname${r ? "" : "s"}|allow bad names`,
        "-c, --comment COMMENT|new value of the GECOS field",
        "-d, --home HOME_DIR|new home directory for the user account",
        "-e, --expiredate EXPIRE_DATE|set account expiration date to EXPIRE_DATE",
        "-f, --inactive INACTIVE|set password inactive after expiration|to INACTIVE",
        "-g, --gid GROUP|force use GROUP as new primary group",
        "-G, --groups GROUPS|new list of supplementary GROUPS",
        "-a, --append|append the user to the supplemental GROUPS|mentioned by the -G option without removing|the user from other groups",
        HELP,
        "-l, --login NEW_LOGIN|new value of the login name",
        "-L, --lock|lock the user account",
        "-m, --move-home|move contents of the home directory to the|new location (use only with -d)",
        "-o, --non-unique|allow using duplicate (non-unique) UID",
        "-p, --password PASSWORD|use encrypted password for the new password",
        ROOT,
        PREFIX,
        "-s, --shell SHELL|new login shell for the user account",
        "-u, --uid UID|new UID for the user account",
        "-U, --unlock|unlock the user account",
        "-v, --add-subuids FIRST-LAST|add range of subordinate uids",
        "-V, --del-subuids FIRST-LAST|remove range of subordinate uids",
        "-w, --add-subgids FIRST-LAST|add range of subordinate gids",
        "-W, --del-subgids FIRST-LAST|remove range of subordinate gids",
        "-Z, --selinux-user SEUSER|new SELinux user mapping for the user account",
      ],
    },
    userdel: {
      short: "fhrR:P:Z",
      long: "force=f help=h remove=r root=R prefix=P selinux-user=Z",
      use: "[options] LOGIN",
      rows: (r) => [
        r
          ? "-f, --force|force some actions that would fail otherwise|e.g. removal of user still logged in|or files, even if not owned by the user"
          : "-f, --force|force removal of files,|even if not owned by user",
        HELP,
        "-r, --remove|remove home directory and mail spool",
        ROOT,
        PREFIX,
        ...(r ? [] : [EXTRA]),
        "-Z, --selinux-user|remove any SELinux user mapping for the user",
      ],
    },
    groupadd: {
      short: "fg:hK:op:rR:P:",
      long: "force=f gid=g help=h key=K non-unique=o password=p system=r root=R prefix=P",
      members: true,
      use: "[options] GROUP",
      rows: (r) => [
        "-f, --force|exit successfully if the group already exists,|and cancel -g if the GID is already used",
        "-g, --gid GID|use GID for the new group",
        HELP,
        "-K, --key KEY=VALUE|override /etc/login.defs defaults",
        "-o, --non-unique|allow to create groups with duplicate|(non-unique) GID",
        "-p, --password PASSWORD|use this encrypted password for the new group",
        "-r, --system|create a system account",
        ROOT,
        `-P, --prefix PREFIX_DI${r ? "" : "R"}|directory prefix`,
        r ? "-U, --users USERS|list of user members of this group" : EXTRA,
      ],
    },
    groupmod: {
      short: "g:hn:op:R:P:",
      long: "gid=g help=h new-name=n non-unique=o password=p root=R prefix=P",
      members: true,
      use: "[options] GROUP",
      rows: (r) => [
        ...(r
          ? [
              "-a, --append|append the users mentioned by -U option to the group |without removing existing user members",
            ]
          : []),
        "-g, --gid GID|change the group ID to GID",
        HELP,
        "-n, --new-name NEW_GROUP|change the name to NEW_GROUP",
        "-o, --non-unique|allow to use a duplicate (non-unique) GID",
        "-p, --password PASSWORD|change the password to this (encrypted)|PASSWORD",
        ROOT,
        PREFIX,
        ...(r ? ["-U, --users USERS|comma-separated list of users to add as|members of this group"] : []),
      ],
    },
    groupdel: {
      short: "fhR:P:",
      long: "force=f help=h root=R prefix=P",
      use: "[options] GROUP",
      rows: (r) => [
        HELP,
        ROOT,
        PREFIX,
        "-f, --force|delete group even if it is the primary group of a user",
        ...(r ? [] : [EXTRA]),
      ],
    },
  };
  const row = (text) => {
    const [option, ...words] = text.split("|");
    return words.map((w, i) => (i ? "" : `  ${option}`).padEnd(32) + w).join("\n");
  };
  const usageOf = (name, r) =>
    `Usage: ${name} ${TOOLS[name].use}\n\nOptions:\n${TOOLS[name].rows(r).map(row).join("\n")}\n\n`;

  /** What ends a command: the lines behind its name, its exit code, and the usage after them. */
  class Stop {
    constructor(text, code, usage = false) {
      this.text = text;
      this.code = code;
      this.usage = usage;
    }
  }
  const no = (text, code) => {
    throw new Stop(text, code);
  };
  const misuse = (text = "") => {
    throw new Stop(text, 2, true);
  };
  const locked = (file, code) => no(["Permission denied.", `cannot lock ${file}; try again later.`], code);
  /** Makes a command of `work`: that throws a Stop, or returns its exit code. */
  function tool(name, work) {
    const { short, long, members } = TOOLS[name];
    C[name] = (argv, ctx) => {
      const r = red(ctx);
      const letters = short + (members && r ? (name === "groupmod" ? "aU:" : "U:") : "");
      const words = `${long} ${members && r ? "users=U append=a" : ""} ${r ? "badname" : "badnames extrausers"}`;
      const names = Object.fromEntries(
        words
          .trim()
          .split(/\s+/)
          .map((w) => w.split("="))
          .map(([w, letter = ""]) => [w, letter]),
      );
      const tell = (text) => ctx.err(`${name}: ${text}\n`);
      try {
        const { f, pos, said, bad } = IG.getopt(argv, letters, names);
        if (bad) misuse(bad);
        if (f.h) {
          ctx.out(usageOf(name, r));
          return { stdout: "", stderr: "", code: 0 };
        }
        const code = work({ ctx, h: ctx.host, f, said, pos, tell });
        ctx.host.syncAccounts();
        return { stdout: "", stderr: "", code: code || 0 };
      } catch (e) {
        if (!(e instanceof Stop)) throw e;
        for (const line of [e.text].flat()) if (line) tell(line);
        if (e.usage) ctx.err(usageOf(name, r));
        return { stdout: "", stderr: "", code: e.code };
      }
    };
  }

  /* ================================================================ what they share */
  const LIMITS = { UID_MIN: 1000, UID_MAX: 60000, GID_MIN: 1000, GID_MAX: 60000, SYS_UID_MAX: 999, SYS_GID_MAX: 999 };
  const id = (text) => (/^\d{1,10}$/.test(text) && Number(text) < 2 ** 32 - 1 ? Number(text) : null);
  const uids = (h) => Object.values(h.users).map((u) => u.uid);
  const gids = (h) => Object.values(h.groups).map((g) => g.gid);
  /** The next number for a person or a group of people: behind the highest one; for the system: the highest free one. */
  const next = (used, system, min, max, top) => {
    if (!system) return Math.max(min - 1, ...used.filter((n) => n >= min && n < max)) + 1;
    let n = top;
    while (used.includes(n)) n--;
    return n;
  };
  const keys = (text) => {
    const [, key, value] = /^([^=]+)=(.*)$/.exec(text) || no("-K requires KEY=VALUE", 3);
    return { [key]: /^\d+$/.test(value) ? Number(value) : value };
  };
  /** The names that stand for new accounts: Debian takes nearly all, Red Hat no numbers. */
  const goodName = (ctx, name) =>
    name.length <= 32 &&
    (red(ctx) ? /^(?!\d+$)[\w.][\w.-]*\$?$/.test(name) && !/^\.\.?$/.test(name) : /^[^-~+:,\s][^:,\s]*$/.test(name));
  const field = (text) => !/[:\n]/.test(text);
  /** A group by its name or number, or undefined. */
  const groupOf = (h, word) => (has(h.groups, word) ? word : id(word) === null ? undefined : h.groupName(Number(word)));
  function groupList(h, text, tell) {
    const words = text.split(",").filter(Boolean);
    const lost = words.filter((w) => groupOf(h, w) === undefined);
    for (const w of lost.slice(0, -1)) tell(`group '${w}' does not exist`);
    if (lost.length) no(`group '${lost.at(-1)}' does not exist`, 6);
    return [...new Set(words.map((w) => groupOf(h, w)))];
  }
  const members = (h, text) => {
    const names = text.split(",").filter(Boolean);
    const lost = names.find((n) => !has(h.users, n));
    if (lost) no(`Invalid member username ${lost}`, 10);
    return names;
  };
  function shell(ctx, text, tell, checked) {
    if (!field(text) || (checked && text && !/^[/*]/.test(text))) no(`invalid shell '${text}'`, 3);
    const n = ctx.vfs.node(text);
    if (checked && text && text !== "/sbin/nologin" && !(n && n.type !== "d" && n.mode & 0o111))
      tell(`Warning: missing or non-executable shell '${text}'`);
    return text;
  }
  const day = (text) => {
    const at = IG.passwords.day(text);
    return Number.isNaN(at) ? no(`invalid date '${text}'`, 3) : at;
  };
  const count = (text) => (/^(-1|\d+)$/.test(text) ? Number(text) : no(`invalid numeric argument '${text}'`, 3));
  /** The process that a user still has: nobody but root sees those of others. */
  const busy = ({ ctx }, name) => {
    const p = ctx.user === "root" || ctx.user === name ? IG.allProcs(ctx).find((x) => x.user === name) : null;
    return p ? `user ${name} is currently used by process ${p.pid}` : "";
  };
  const log = ({ ctx, h }, text) => {
    if (!h.inside) h.authLog(`${ctx.name}[${ctx.pid}]: ${text}`);
  };
  /* The numbers that a user may give to the users of its own containers (/etc/subuid, /etc/subgid): 65536 per account.
   * from: null takes them away. */
  function subIds({ h }, name, from = name) {
    const { vfs } = h;
    for (const file of ["/etc/subuid", "/etc/subgid"]) {
      if (!vfs.exists(file)) continue;
      const rows = (vfs.read(file) || "").split("\n").filter(Boolean).map((l) => l.split(":")); // prettier-ignore
      const mine = rows.filter((r) => r[0] === from);
      const others = rows.filter((r) => r[0] !== name && r[0] !== from);
      const free = Math.max(100000, ...rows.map((r) => Number(r[1]) + Number(r[2])));
      const now = from === null ? [] : mine.length ? mine.map((r) => [name, r[1], r[2]]) : [[name, free, 65536]];
      vfs.write(file, [...others, ...now].map((r) => `${r.join(":")}\n`).join(""));
    }
  }
  const spool = (h, name) => `${h.os === "rhel" ? "/var/spool/mail" : "/var/mail"}/${name}`;
  const inside = (path, dir) => path === dir || path.startsWith(dir === "/" ? "/" : `${dir}/`);

  /* ================================================================ useradd */
  const DEFAULTS = "/etc/default/useradd";
  /** What useradd takes where nothing is said: its own file, as far as the user may read it. */
  function defaults(ctx) {
    const usual = { GROUP: red(ctx) ? "1000" : "100", HOME: "/home", INACTIVE: "-1", EXPIRE: "", SHELL: "", SKEL: "/etc/skel", CREATE_MAIL_SPOOL: "no" }; // prettier-ignore
    const text = ctx.shell.canRead(DEFAULTS) ? ctx.vfs.read(DEFAULTS) || "" : "";
    for (const line of text.split("\n")) {
      const [, key, value] = /^([A-Z_]+)=(.*)$/.exec(line) || [];
      if (key && has(usual, key)) usual[key] = value;
    }
    return usual;
  }
  function changeDefaults(ctx, now) {
    if (ctx.user !== "root") no(`cannot create new defaults file`, 1);
    let text = ctx.vfs.read(DEFAULTS) || "# useradd defaults file\n";
    for (const [key, value] of Object.entries(now)) {
      const line = new RegExp(`^${key}=.*$`, "m");
      text = line.test(text) ? text.replace(line, () => `${key}=${value}`) : `${text}${key}=${value}\n`;
    }
    ctx.vfs.write(DEFAULTS, text, { mkdirs: true });
  }
  tool("useradd", (x) => {
    const { ctx, h, f, said, pos, tell } = x;
    const limit = { ...LIMITS };
    const o = { groups: [] };
    for (const [k, v] of said) {
      if (k === "b" && !(v.startsWith("/") && field(v))) no(`invalid base directory '${v}'`, 3);
      if (k === "c" && !field(v)) no(`invalid comment '${v}'`, 3);
      if (k === "d" && !(v.startsWith("/") && field(v))) no(`invalid home directory '${v}'`, 3);
      if (k === "e") o.expire = day(v);
      if (k === "f") o.inactive = count(v);
      if (k === "g") o.group = groupOf(h, v) ?? no(`group '${v}' does not exist`, 6);
      if (k === "G" && red(ctx) && ctx.user !== "root") locked("/etc/group", 10);
      if (k === "G") o.groups = groupList(h, v, tell);
      if (k === "K") Object.assign(limit, keys(v));
      if (k === "p" && !field(v)) no(`invalid field '${v}'`, 3);
      if (k === "s") o.shell = shell(ctx, v, tell, true);
      if (k === "u") o.uid = id(v) ?? no(`invalid user ID '${v}'`, 3);
    }
    const needs = (a, b) => misuse(`-${a} flag is only allowed with the -${b} flag`);
    const against = (a, b) => misuse(`options -${a} and -${b} conflict`);
    if (f.o && !f.u) needs("o", "u");
    if (f.k && !f.m) needs("k", "m");
    if (f.U && f.g) against("U", "g");
    if (f.U && f.N) against("U", "N");
    if (f.m && f.M) against("m", "M");
    const usual = defaults(ctx);
    if (f.D) {
      if (pos.length || f.u || f.G || f.d || f.c || f.m) misuse();
      const now = {};
      for (const [k, key] of Object.entries({ b: "HOME", e: "EXPIRE", f: "INACTIVE", s: "SHELL" }))
        if (f[k] !== undefined) now[key] = f[k];
      if (f.g) now.GROUP = String(h.groups[o.group].gid);
      if (Object.keys(now).length) changeDefaults(ctx, now);
      else ctx.out(Object.entries(usual).map(([key, value]) => `${key}=${value}\n`).join("")); // prettier-ignore
      return 0;
    }
    if (pos.length !== 1) misuse();
    const [name] = pos;
    if (!f.badnames && !f.badname && !goodName(ctx, name))
      no(`invalid user name '${name}'${red(ctx) ? ": use --badname to ignore" : ""}`, 3);
    if (has(h.users, name)) no(`user '${name}' already exists`, 9);
    const own = !f.g && !f.N;
    if (own && has(h.groups, name)) no(`group ${name} exists - if you want to add this user to that group, use -g.`, 9);
    if (ctx.user !== "root") locked("/etc/passwd", 1);
    if (f.u && !f.o && uids(h).includes(o.uid)) no(`UID ${o.uid} is not unique`, 4);
    const system = !!f.r;
    const uid = o.uid ?? next(uids(h), system, limit.UID_MIN, limit.UID_MAX, limit.SYS_UID_MAX);
    let gid = o.group ? h.groups[o.group].gid : Number(usual.GROUP);
    if (own) {
      gid = gids(h).includes(uid) ? next(gids(h), system, limit.GID_MIN, limit.GID_MAX, limit.SYS_GID_MAX) : uid;
      h.groups[name] = { gid, members: new Set() };
      log(x, `new group: name=${name}, GID=${gid}`);
    }
    const home = f.d || `${(f.b || usual.HOME).replace(/\/$/, "")}/${name}`;
    h.addUser(name, {
      shell: o.shell ?? usual.SHELL,
      home,
      groups: o.groups,
      uid,
      gid,
      gecos: f.c || "",
      password: f.p,
      createHome: false,
    });
    Object.assign(h.users[name], { shell: o.shell ?? usual.SHELL });
    if (o.expire !== undefined || o.inactive !== undefined) {
      const dates = h.aging(name);
      if (o.expire !== undefined) dates.expire = o.expire;
      if (o.inactive !== undefined) dates.inactive = o.inactive < 0 ? "" : o.inactive;
    }
    h.syncAccounts();
    log(
      x,
      `new user: name=${name}, UID=${uid}, GID=${gid}, home=${home}, shell=${h.users[name].shell}, from=/dev/pts/0`,
    );
    for (const g of o.groups) log(x, `add '${name}' to group '${g}'`);
    for (const g of o.groups) log(x, `add '${name}' to shadow group '${g}'`);
    if (!system) subIds(x, name);
    if (f.m || (red(ctx) && !f.M && !system)) {
      if (ctx.vfs.exists(home)) {
        tell(`warning: the home directory ${home} already exists.`);
        tell("Not copying any file from skel directory into it.");
      } else h.makeHome(name, { skel: f.k || usual.SKEL });
    }
    if (red(ctx) && !system && usual.CREATE_MAIL_SPOOL === "yes") h.makeSpool(name);
    return 0;
  });

  /* ================================================================ usermod */
  tool("usermod", (x) => {
    const { ctx, h, f, said, pos, tell } = x;
    const { vfs } = ctx;
    if (pos.length !== 1) misuse();
    const [name] = pos;
    if (!has(h.users, name)) no(`user '${name}' does not exist`, 6);
    const u = h.users[name];
    const o = {};
    for (const [k, v] of said) {
      if ((k === "c" || k === "d" || k === "p") && !field(v)) no(`invalid field '${v}'`, 3);
      if (k === "e") o.expire = day(v);
      if (k === "f") o.inactive = count(v);
      if (k === "g") o.group = groupOf(h, v) ?? no(`group '${v}' does not exist`, 6);
      if (k === "G") o.groups = groupList(h, v, tell);
      if (k === "l" && !f.b && !goodName(ctx, v)) no(`invalid user name '${v}'`, 3);
      if (k === "s") o.shell = shell(ctx, v, tell, red(ctx));
      if (k === "u") o.uid = id(v) ?? no(`invalid user ID '${v}'`, 3);
    }
    if (!said.length) misuse("no options");
    const needs = (a, b) => misuse(`-${a} flag is only allowed with the -${b} flag`);
    if (f.a && f.G === undefined) needs("a", "G");
    if ((f.L && (f.p !== undefined || f.U)) || (f.p !== undefined && f.U))
      misuse("the -L, -p, and -U flags are exclusive");
    if (f.o && !f.u) needs("o", "u");
    if (f.m && !f.d) needs("m", "d");
    // what is so already is no change
    if (o.uid === u.uid) o.uid = undefined;
    if (o.group && h.groups[o.group].gid === u.gid) o.group = undefined;
    if (o.shell === u.shell) o.shell = undefined;
    if (f.l === name) f.l = undefined;
    if (f.c === u.gecos) f.c = undefined;
    if (f.d === u.home) f.d = f.m = undefined;
    const dates = h.aging(name);
    if (o.expire === dates.expire) o.expire = undefined;
    if (o.inactive === dates.inactive) o.inactive = undefined;
    const now = [...Object.values(o), f.l, f.c, f.d, f.p, f.L, f.U, f.v, f.V, f.w, f.W, f.Z];
    if (now.every((v) => v === undefined)) {
      ctx.out("usermod: no changes\n");
      return 0;
    }
    if (f.l && has(h.users, f.l)) no(`user '${f.l}' already exists`, 9);
    if (o.uid !== undefined && !f.o && uids(h).includes(o.uid)) no(`UID '${o.uid}' already exists`, 4);
    const used = f.m || f.l || o.uid !== undefined ? busy(x, name) : "";
    if (used) no(used, 8);
    if (ctx.user !== "root") locked("/etc/passwd", 1);
    let code = 0;
    const change = (what, from, to) => log(x, `change user '${name}' ${what} from '${from}' to '${to}'`);
    if (o.expire !== undefined) dates.expire = o.expire;
    if (o.inactive !== undefined) dates.inactive = o.inactive < 0 ? "" : o.inactive;
    if (f.c !== undefined) {
      change("comment", u.gecos, f.c);
      u.gecos = f.c;
    }
    if (o.shell !== undefined) {
      change("shell", u.shell, o.shell);
      u.shell = o.shell;
    }
    const old = { home: u.home, uid: u.uid, gid: u.gid, group: h.primaryGroup(name) };
    if (f.d !== undefined) {
      change("home", u.home, f.d);
      u.home = f.d;
    }
    if (o.group) {
      change("GID", u.gid, h.groups[o.group].gid);
      u.gid = h.groups[o.group].gid;
    }
    if (o.uid !== undefined) {
      change("UID", u.uid, o.uid);
      u.uid = o.uid;
    }
    if (o.groups) {
      for (const [g, { members: list }] of Object.entries(h.groups)) {
        if (o.groups.includes(g) === list.has(name) || (f.a && list.has(name))) continue;
        if (list.has(name)) list.delete(name);
        else list.add(name);
        log(x, list.has(name) ? `add '${name}' to group '${g}'` : `delete '${name}' from group '${g}'`);
      }
    }
    if (f.p !== undefined) {
      Object.assign(u, { password: f.p, locked: false });
      log(x, `change user '${name}' password`);
    }
    if (f.L && !IG.passwords.field(h, name).startsWith("!")) {
      u.locked = true;
      log(x, `lock user '${name}' password`);
    }
    if (f.U) {
      if (u.locked) {
        u.locked = false;
        log(x, `unlock user '${name}' password`);
      } else if (/^!+$/.test(u.password)) {
        tell("unlocking the user's password would result in a passwordless account.");
        ctx.err("You should set a password with usermod -p to unlock this user's password.\n");
        code = red(ctx) ? 1 : 0;
      } else u.password = u.password.replace(/^!/, "");
    }
    let login = name;
    if (f.l) {
      login = f.l;
      h.users[login] = u;
      delete h.users[name];
      for (const g of Object.values(h.groups)) if (g.members.delete(name)) g.members.add(login);
      log(x, `change user name '${name}' to '${login}'`);
      subIds(x, login, name);
    }
    h.syncAccounts();
    if (f.m && vfs.isDir(old.home)) {
      if (vfs.exists(u.home)) no(`directory ${u.home} exists`, 12);
      vfs.mkdirp(VFS.parent(u.home));
      vfs.rename(old.home, vfs.real(VFS.parent(u.home)).replace(/\/$/, "") + "/" + VFS.base(u.home));
    }
    // the files in the home folder go with the numbers, those elsewhere stay with the old ones
    const top = vfs.node(u.home);
    const { owner, group } = { owner: h.userName(old.uid), group: h.groupName(old.gid) ?? String(old.gid) };
    if ((o.uid !== undefined || o.group) && top && [login, owner].includes(top.owner))
      for (const [path, n] of vfs.nodes) {
        if (!inside(path, vfs.real(u.home))) continue;
        if (o.uid !== undefined && n.owner === owner) n.owner = login;
        if (o.group && n.group === group) n.group = o.group;
      }
    const mail = spool(h, name);
    if (vfs.exists(mail) && login !== name) vfs.rename(mail, spool(h, login));
    if (vfs.exists(spool(h, login))) vfs.chown(spool(h, login), login);
    return code;
  });

  /* ================================================================ userdel */
  tool("userdel", (x) => {
    const { ctx, h, f, pos, tell } = x;
    const { vfs } = ctx;
    if (pos.length !== 1) misuse();
    const [name] = pos;
    if (!has(h.users, name)) no(`user '${name}' does not exist`, 6);
    const used = busy(x, name);
    if (used && !f.f) no(used, 8);
    if (used) tell(used);
    if (ctx.user !== "root") locked("/etc/passwd", 1);
    const { home, gid } = h.users[name];
    delete h.users[name];
    log(x, `delete user '${name}'`);
    subIds(x, name, null);
    for (const [g, { members: list }] of Object.entries(h.groups))
      if (list.delete(name)) log(x, `delete '${name}' from group '${g}'`);
    const mine = h.groups[name];
    if (mine && mine.gid === gid && !mine.members.size) {
      if (Object.values(h.users).some((u) => u.gid === mine.gid) && !f.f)
        tell(`group ${name} is the primary group of another user and is not removed.`);
      else {
        delete h.groups[name];
        log(x, `removed group '${name}' owned by '${name}'`);
        log(x, `removed shadow group '${name}' owned by '${name}'`);
      }
    }
    let code = 0;
    if (f.r) {
      const mail = spool(h, name);
      if (vfs.exists(mail)) vfs.remove(mail);
      else tell(`${name} mail spool (${red(ctx) ? "/var/spool/mail" : "/var/mail"}/${name}) not found`);
      const n = vfs.node(home);
      if (!n) tell(`${name} home directory (${home}) not found`);
      else if (n.owner !== name && !f.f) {
        tell(`${home} not owned by ${name}, not removing`);
        code = 12;
      } else vfs.remove(home, true);
    }
    return code;
  });

  /* ================================================================ groups */
  const groupLock = (ctx) => ctx.user === "root" || locked("/etc/group", 10);
  tool("groupadd", (x) => {
    const { ctx, h, f, said, pos } = x;
    const limit = { ...LIMITS };
    let gid = null;
    for (const [k, v] of said) {
      if (k === "g") gid = id(v) ?? no(`invalid group ID '${v}'`, 3);
      if (k === "K") Object.assign(limit, keys(v));
    }
    if (f.o && gid === null) misuse("-o flag is only allowed with the -g flag");
    if (pos.length !== 1) misuse();
    const [name] = pos;
    if (!f.badnames && !f.badname && !goodName(ctx, name)) no(`'${name}' is not a valid group name`, 3);
    if (has(h.groups, name)) return f.f ? 0 : no(`group '${name}' already exists`, 9);
    if (gid !== null && !f.o && gids(h).includes(gid)) {
      if (!f.f) no(`GID '${gid}' already exists`, 4);
      gid = null;
    }
    groupLock(ctx);
    const list = f.U === undefined ? [] : members(h, f.U);
    gid ??= next(gids(h), !!f.r, limit.GID_MIN, limit.GID_MAX, limit.SYS_GID_MAX);
    h.groups[name] = { gid, members: new Set(list) };
    if (f.p !== undefined) h.groups[name].password = f.p;
    log(x, `group added to /etc/group: name=${name}, GID=${gid}`);
    log(x, `group added to /etc/gshadow: name=${name}`);
    log(x, `new group: name=${name}, GID=${gid}`);
    return 0;
  });
  tool("groupmod", (x) => {
    const { ctx, h, f, said, pos } = x;
    let gid = null;
    for (const [k, v] of said) if (k === "g") gid = id(v) ?? no(`invalid group ID '${v}'`, 3);
    if ((f.o && gid === null) || pos.length !== 1) misuse();
    const [name] = pos;
    if (!has(h.groups, name)) no(`group '${name}' does not exist`, 6);
    const g = h.groups[name];
    if (gid === g.gid) gid = null;
    if (gid !== null && !f.o && gids(h).includes(gid)) no(`GID '${gid}' already exists`, 4);
    const to = f.n === name ? undefined : f.n;
    if (to !== undefined) {
      if (!goodName(ctx, to)) no(`invalid group name '${to}'`, 3);
      if (has(h.groups, to)) no(`group '${to}' already exists`, 9);
    }
    groupLock(ctx);
    const was = `(group ${name}/${g.gid}${to ? `, new name: ${to}` : ""}${gid === null ? "" : `, new gid: ${gid}`})`;
    if (f.U !== undefined) g.members = new Set([...(f.a ? g.members : []), ...members(h, f.U)]);
    if (f.p !== undefined) g.password = f.p;
    if (gid !== null) {
      for (const u of Object.values(h.users)) if (u.gid === g.gid) u.gid = gid;
      g.gid = gid;
    }
    if (to) {
      h.groups[to] = g;
      delete h.groups[name];
      for (const frame of ctx.shell.stack) if (frame.group === name && frame.host === h.name) frame.group = to;
    }
    if (to || gid !== null || f.p !== undefined) log(x, `group changed in /etc/group ${was}`);
    return 0;
  });
  tool("groupdel", (x) => {
    const { ctx, h, f, pos } = x;
    if (pos.length !== 1) misuse();
    const [name] = pos;
    if (!has(h.groups, name)) no(`group '${name}' does not exist`, 6);
    const owner = Object.keys(h.users).find((u) => h.users[u].gid === h.groups[name].gid);
    if (owner && !f.f) no(`cannot remove the primary group of user '${owner}'`, 8);
    groupLock(ctx);
    delete h.groups[name];
    log(x, `group '${name}' removed from /etc/group`);
    log(x, `group '${name}' removed from /etc/gshadow`);
    log(x, `group '${name}' removed`);
    return 0;
  });
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
