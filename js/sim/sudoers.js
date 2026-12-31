/* Who may run what with sudo: /etc/sudoers and /etc/sudoers.d are read as sudo 1.9 reads them, with its errors and their
 * places, and the last rule that fits decides. The commands themselves: cmd/sudo.js. */
(function (IG) {
  "use strict";
  // the files as Ubuntu 22.04 and RHEL 9 install them
  const TEXT = {
    ubuntu:
      '#\n# This file MUST be edited with the \'visudo\' command as root.\n#\n# Please consider adding local content in /etc/sudoers.d/ instead of\n# directly modifying this file.\n#\n# See the man page for details on how to write a sudoers file.\n#\nDefaults\tenv_reset\nDefaults\tmail_badpass\nDefaults\tsecure_path="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin"\nDefaults\tuse_pty\n\n# This preserves proxy settings from user environments of root\n# equivalent users (group sudo)\n#Defaults:%sudo env_keep += "http_proxy https_proxy ftp_proxy all_proxy no_proxy"\n\n# This allows running arbitrary commands, but so does ALL, and it means\n# different sudoers have their choice of editor respected.\n#Defaults:%sudo env_keep += "EDITOR"\n\n# Completely harmless preservation of a user preference.\n#Defaults:%sudo env_keep += "GREP_COLOR"\n\n# While you shouldn\'t normally run git as root, you need to with etckeeper\n#Defaults:%sudo env_keep += "GIT_AUTHOR_* GIT_COMMITTER_*"\n\n# Per-user preferences; root won\'t have sensible values for them.\n#Defaults:%sudo env_keep += "EMAIL DEBEMAIL DEBFULLNAME"\n\n# "sudo scp" or "sudo rsync" should be able to use your SSH agent.\n#Defaults:%sudo env_keep += "SSH_AGENT_PID SSH_AUTH_SOCK"\n\n# Ditto for GPG agent\n#Defaults:%sudo env_keep += "GPG_AGENT_INFO"\n\n# Host alias specification\n\n# User alias specification\n\n# Cmnd alias specification\n\n# User privilege specification\nroot\tALL=(ALL:ALL) ALL\n\n# Members of the admin group may gain root privileges\n%admin ALL=(ALL) ALL\n\n# Allow members of group sudo to execute any command\n%sudo\tALL=(ALL:ALL) ALL\n\n# See sudoers(5) for more information on "@include" directives:\n\n@includedir /etc/sudoers.d\n',
    rhel: '## Sudoers allows particular users to run various commands as\n## the root user, without needing the root password.\n##\n## Examples are provided at the bottom of the file for collections\n## of related commands, which can then be delegated out to particular\n## users or groups.\n## \n## This file must be edited with the \'visudo\' command.\n\n## Host Aliases\n## Groups of machines. You may prefer to use hostnames (perhaps using \n## wildcards for entire domains) or IP addresses instead.\n# Host_Alias     FILESERVERS = fs1, fs2\n# Host_Alias     MAILSERVERS = smtp, smtp2\n\n## User Aliases\n## These aren\'t often necessary, as you can use regular groups\n## (ie, from files, LDAP, NIS, etc) in this file - just use %groupname \n## rather than USERALIAS\n# User_Alias ADMINS = jsmith, mikem\n\n\n## Command Aliases\n## These are groups of related commands...\n\n## Networking\n# Cmnd_Alias NETWORKING = /sbin/route, /sbin/ifconfig, /bin/ping, /sbin/dhclient, /usr/bin/net, /sbin/iptables, /usr/bin/rfcomm, /usr/bin/wvdial, /sbin/iwconfig, /sbin/mii-tool\n\n## Installation and management of software\n# Cmnd_Alias SOFTWARE = /bin/rpm, /usr/bin/up2date, /usr/bin/yum\n\n## Services\n# Cmnd_Alias SERVICES = /sbin/service, /sbin/chkconfig, /usr/bin/systemctl start, /usr/bin/systemctl stop, /usr/bin/systemctl reload, /usr/bin/systemctl restart, /usr/bin/systemctl status, /usr/bin/systemctl enable, /usr/bin/systemctl disable\n\n## Updating the locate database\n# Cmnd_Alias LOCATE = /usr/bin/updatedb\n\n## Storage\n# Cmnd_Alias STORAGE = /sbin/fdisk, /sbin/sfdisk, /sbin/parted, /sbin/partprobe, /bin/mount, /bin/umount\n\n## Delegating permissions\n# Cmnd_Alias DELEGATING = /usr/sbin/visudo, /bin/chown, /bin/chmod, /bin/chgrp \n\n## Processes\n# Cmnd_Alias PROCESSES = /bin/nice, /bin/kill, /usr/bin/kill, /usr/bin/killall\n\n## Drivers\n# Cmnd_Alias DRIVERS = /sbin/modprobe\n\n# Defaults specification\n\n#\n# Refuse to run if unable to disable echo on the tty.\n#\nDefaults   !visiblepw\n\n#\n# Preserving HOME has security implications since many programs\n# use it when searching for configuration files. Note that HOME\n# is already set when the the env_reset option is enabled, so\n# this option is only effective for configurations where either\n# env_reset is disabled or HOME is present in the env_keep list.\n#\nDefaults    always_set_home\nDefaults    match_group_by_gid\n\n# Prior to version 1.8.15, groups listed in sudoers that were not\n# found in the system group database were passed to the group\n# plugin, if any. Starting with 1.8.15, only groups of the form\n# %:group are resolved via the group plugin by default.\n# We enable always_query_group_plugin to restore old behavior.\n# Disable this option for new behavior.\nDefaults    always_query_group_plugin\n\nDefaults    env_reset\nDefaults    env_keep =  "COLORS DISPLAY HOSTNAME HISTSIZE KDEDIR LS_COLORS"\nDefaults    env_keep += "MAIL PS1 PS2 QTDIR USERNAME LANG LC_ADDRESS LC_CTYPE"\nDefaults    env_keep += "LC_COLLATE LC_IDENTIFICATION LC_MEASUREMENT LC_MESSAGES"\nDefaults    env_keep += "LC_MONETARY LC_NAME LC_NUMERIC LC_PAPER LC_TELEPHONE"\nDefaults    env_keep += "LC_TIME LC_ALL LANGUAGE LINGUAS _XKB_CHARSET XAUTHORITY"\n\n#\n# Adding HOME to env_keep may enable a user to run unrestricted\n# commands via sudo.\n#\n# Defaults   env_keep += "HOME"\n\nDefaults    secure_path = /sbin:/bin:/usr/sbin:/usr/bin\n\n## Next comes the main part: which users can run what software on \n## which machines (the sudoers file can be shared between multiple\n## systems).\n## Syntax:\n##\n## \tuser\tMACHINE=COMMANDS\n##\n## The COMMANDS section may have other options added to it.\n##\n## Allow root to run any commands anywhere \nroot\tALL=(ALL) \tALL\n\n## Allows members of the \'sys\' group to run networking, software, \n## service management apps and more.\n# %sys ALL = NETWORKING, SOFTWARE, SERVICES, STORAGE, DELEGATING, PROCESSES, LOCATE, DRIVERS\n\n## Allows people in group wheel to run all commands\n%wheel\tALL=(ALL)\tALL\n\n## Same thing without a password\n# %wheel\tALL=(ALL)\tNOPASSWD: ALL\n\n## Allows members of the users group to mount and unmount the \n## cdrom as root\n# %users  ALL=/sbin/mount /mnt/cdrom, /sbin/umount /mnt/cdrom\n\n## Allows members of the users group to shutdown this system\n# %users  localhost=/sbin/shutdown -h now\n\n## Read drop-in files from /etc/sudoers.d (the # here does not mean a comment)\n#includedir /etc/sudoers.d\n',
    readme:
      "#\n# The default /etc/sudoers file created on installation of the\n# sudo  package now includes the directive:\n# \n# \t@includedir /etc/sudoers.d\n# \n# This will cause sudo to read and parse any files in the /etc/sudoers.d \n# directory that do not end in '~' or contain a '.' character.\n# \n# Note that there must be at least one file in the sudoers.d directory (this\n# one will do).\n# \n# Note also, that because sudoers contents can vary widely, no attempt is \n# made to add this directive to existing sudoers files on upgrade.  Feel free\n# to add the above directive to the end of your /etc/sudoers file to enable \n# this functionality for existing installations if you wish! Sudo\n# versions older than the one in Debian 11 (bullseye) require the\n# directive will only support the old syntax #includedir, and the current\n# sudo will happily accept both @includedir and #includedir\n#\n# Finally, please note that using the visudo command is the recommended way\n# to update sudoers content, since it protects against many failure modes.\n# See the man page for visudo and sudoers for more information.\n#\n",
  };
  const words = (s) => s.trim().split(/\s+/);
  // what Defaults knows: a flag, a number, a text, a list
  const FLAGS = new Set(
    words(`always_query_group_plugin always_set_home authenticate case_insensitive_group case_insensitive_user
      closefrom_override compress_io exec_background env_editor env_reset fast_glob fqdn ignore_audit_errors ignore_dot
      ignore_iolog_errors ignore_logfile_errors ignore_local_sudoers ignore_unknown_defaults insults log_allowed
      log_denied log_exit_status log_host log_input log_output log_stderr log_stdin log_stdout log_subcmds log_ttyin
      log_ttyout log_year long_otp_prompt mail_all_cmnds mail_always mail_badpass mail_no_host mail_no_perms
      mail_no_user match_group_by_gid intercept intercept_allow_setid netgroup_tuple noexec pam_acct_mgmt pam_rhost
      pam_ruser pam_session pam_setcred passprompt_override path_info preserve_groups pwfeedback requiretty root_sudo
      rootpw runaspw selinux set_home set_logname set_utmp setenv shell_noargs stay_setuid sudoedit_checkdir
      sudoedit_follow syslog_pid targetpw tty_tickets umask_override use_loginclass use_netgroups use_pty
      user_command_timeouts utmp_runas visiblepw log_server_keepalive log_server_verify iolog_flush`),
  );
  const NUMBERS = new Set(
    words(`closefrom command_timeout log_server_timeout maxseq passwd_tries syslog_maxlen loglinelen passwd_timeout
      timestamp_timeout umask`),
  );
  const TEXTS = new Set(
    words(`authfail_message badpass_message editor intercept_type iolog_dir iolog_file iolog_group iolog_mode
      iolog_user lecture lecture_file lecture_status_dir listpw log_format logfile mailerflags mailerpath mailfrom
      mailsub mailto noexec_file pam_askpass_service pam_login_service pam_service passprompt restricted_env_file role
      runas_default secure_path sudoers_locale syslog syslog_badpri syslog_goodpri timestamp_type timestampdir
      timestampowner type env_file exempt_group fdexec group_plugin verifypw log_server_cabundle log_server_peer_cert
      log_server_peer_key rlimit_as rlimit_core rlimit_cpu rlimit_data rlimit_fsize rlimit_nofile rlimit_nproc
      rlimit_stack apparmor_profile runchroot runcwd log_servers env_check env_delete env_keep`),
  );
  // the variables that stay without any rule about them; those of CHECK only without a % or a / in them
  const KEEP = words("COLORS DISPLAY HOSTNAME KRB5CCNAME LS_COLORS PATH TZ XAUTHORITY XAUTHORIZATION");
  const CHECK = words("COLORTERM LANG LANGUAGE LC_* LINGUAS TERM TZ");
  const TAG =
    /(NO)?(PASSWD|EXEC|SETENV|LOG_INPUT|LOG_OUTPUT|MAIL|FOLLOW|INTERCEPT)[ \t]*:|(?:CWD|CHROOT|TIMEOUT|NOTBEFORE|NOTAFTER|ROLE|TYPE)=\S+/y;
  const WORD = /(?:[^#>!=:,() \t\r\n\\"]|\\[^\t\n])+/y;
  const PATH = /\/(?:\\[,:= \t#]|[^,:=\\ \t\r\n#])+/y;
  const KIND = { User_Alias: "user", Runas_Alias: "runas", Host_Alias: "host", Cmnd_Alias: "cmnd", Cmd_Alias: "cmnd" };
  const TITLE = { user: "User_Alias", runas: "Runas_Alias", host: "Host_Alias", cmnd: "Cmnd_Alias" };

  /** fnmatch(3); path: * and ? do not go over a / */
  function glob(pattern, text, path) {
    const any = path ? "[^/]" : "[^]";
    const source = pattern.replace(/\\(.)|\[([!^]?)(\]?[^\]]*)\]|[*?]|[^\w\s]/g, (m, plain, no, set) => {
      if (plain) return plain.replace(/\W/, "\\$&");
      if (set !== undefined) return `[${no ? "^" : ""}${set.replace(/[\\\]]/g, "\\$&")}]`;
      return m === "*" ? any + "*" : m === "?" ? any : "\\" + m;
    });
    try {
      return new RegExp(`^${source}$`).test(text);
    } catch {
      return pattern === text; // [z-a]
    }
  }

  /** Reads one file into `all`; files that it includes are read by `include(path, folder)` at the same place. */
  function read(all, file, text, include) {
    let at = 0;
    const take = (re) => {
      re.lastIndex = at;
      const m = re.exec(text);
      if (m) at = re.lastIndex;
      return m && m[0];
    };
    const blank = () => take(/(?:[ \t]|\\[ \t]*\r?\n)+/y);
    const end = () =>
      at >= text.length || text[at] === "\n" || text[at] === "\r" || /^#(?!-?\d)/.test(text.slice(at, at + 3));
    const place = (i) => ({
      file,
      line: text.slice(0, i).split("\n").length,
      col: i - (i ? text.lastIndexOf("\n", i - 1) : -1),
    });
    // after its last word an entry ends with the new line: sudo names that place, one line further down
    const after = () => {
      const p = place(at);
      return text[at] === "\n" ? { ...p, line: p.line + 1 } : p;
    };
    /** A mistake at `from`: what sudo says, its place, and how much of the line it marks. */
    const wrong = (from, what = "", shown = place(from)) => {
      at = from;
      const size = what ? 1 : (take(TAG) || take(PATH) || take(WORD) || " ").length;
      at = from;
      const start = from ? text.lastIndexOf("\n", from - 1) + 1 : 0;
      const [source] = text.slice(start).split("\n");
      return { sudoers: true, what: what || "syntax error", size, source, at: from - start, ...shown };
    };
    const need = (letter) => {
      blank();
      if (text[at] !== letter) throw wrong(at);
      at++;
    };
    const next = (letter) => {
      blank();
      if (text[at] !== letter) return false;
      at++;
      return true;
    };
    const not = () => {
      let no = false;
      for (blank(); text[at] === "!"; blank()) {
        at++;
        no = !no;
      }
      return no;
    };
    /** One name of a list of users, groups or hosts. */
    const member = () => {
      const no = not();
      const from = at;
      const m = take(/"[^"\n]*"/y) || take(/%:?#?(?:[^#>!=:,() \t\r\n\\"]|\\[^\t\n])+/y) || take(/#-?\d+/y);
      if (m) return { no, type: "word", name: m.replace(/^"|"$/g, ""), from };
      if (text[at] === "/") throw wrong(from);
      const w = take(WORD);
      if (!w) throw wrong(from);
      TAG.lastIndex = from;
      if (TAG.test(text)) throw wrong(from);
      return { no, type: w === "ALL" ? "all" : /^[A-Z][A-Z0-9_]*$/.test(w) ? "alias" : "word", name: w, from };
    };
    const list = (one) => {
      const l = [one()];
      while (next(",")) l.push(one());
      return l;
    };
    const command = () => {
      const no = not();
      const from = at;
      const digest = take(/sha(?:224|256|384|512)[ \t]*:[ \t]*[\w+/=]+/y);
      if (digest) blank();
      const own = take(/sudoedit(?![\w-])/y);
      const path = own || take(PATH);
      if (path) {
        const plain = path.replace(/\\([,:= \t#])/g, "$1");
        if (plain.endsWith("/")) return { no, type: "folder", path: plain, from };
        const args = [];
        for (blank(); ; blank()) {
          const a = take(/(?:\\[^\n]|[^#\\:, \t\r\n])+/y);
          if (!a || a === "=") break;
          args.push(a.replace(/\\([:\\,= \t#])/g, "$1"));
        }
        return { no, type: "path", path: plain, args: args.length ? args.join(" ") : undefined, from };
      }
      const w = take(WORD);
      TAG.lastIndex = from;
      if (!w || digest || !/^[A-Z][A-Z0-9_]*$/.test(w) || TAG.test(text)) throw wrong(from);
      return { no, type: w === "ALL" ? "all" : "alias", name: w, from };
    };

    const aliases = (kind) => {
      do {
        blank();
        const from = at;
        const name = take(WORD);
        if (!name || !/^[A-Z][A-Z0-9_]*$/.test(name) || name === "ALL") throw wrong(from);
        need("=");
        const members = list(kind === "cmnd" ? command : member);
        blank();
        if (!end() && text[at] !== ":") throw wrong(at);
        if (all.aliases[kind][name]) throw wrong(at, `Alias "${name}" already defined`, place(at));
        all.aliases[kind][name] = { name, members, place: place(from), used: false };
      } while (next(":"));
    };
    const defaults = (binding) => {
      const scope = { ":": "user", "@": "host", ">": "runas", "!": "cmnd" }[binding];
      const only = scope && list(scope === "cmnd" ? command : member);
      do {
        const no = not();
        const from = at;
        const name = take(/[a-z_]+/y);
        if (!name) throw wrong(from);
        const known = FLAGS.has(name) || NUMBERS.has(name) || TEXTS.has(name);
        blank();
        const op = take(/[+-]?=/y);
        blank();
        const start = at;
        const value = op && (take(/"(?:\\.|[^"\\\n])*"/y) || take(/(?:\\[^\n]|[^#, \t\r\n"])*/y) || "");
        const plain = op ? value.replace(/^"([^]*)"$/, "$1").replace(/\\([:\\,= \t#"])/g, "$1") : undefined;
        const bad = !known
          ? `unknown defaults entry "${name}"`
          : op && !no && (FLAGS.has(name) && !TEXTS.has(name) ? true : NUMBERS.has(name) && !/^-?[\d.]+$/.test(plain))
            ? FLAGS.has(name)
              ? `option "${name}" does not take a value`
              : `value "${plain}" is invalid for option "${name}"`
            : !op && !no && !FLAGS.has(name)
              ? `no value specified for "${name}"`
              : null;
        if (bad)
          all.odd.push({ what: bad, ...(op ? place(start) : { ...place(at), col: place(from + name.length).col + (end() ? 1 : 0) }) }); // prettier-ignore
        else all.defaults.push({ scope, only, name, no, op: op && op.replace("=", ""), value: plain });
      } while (next(","));
    };
    const rule = () => {
      const users = list(member);
      const parts = [];
      do {
        const hosts = list(member);
        need("=");
        const commands = [];
        let runas;
        let tags = {};
        do {
          blank();
          if (next("(")) {
            runas = { users: undefined, groups: undefined };
            blank();
            if (text[at] !== ")" && text[at] !== ":") runas.users = list(member);
            if (next(":")) {
              blank();
              if (text[at] !== ")") runas.groups = list(member);
            }
            need(")");
          }
          blank();
          const shown = [];
          for (let t; (t = take(TAG)); blank()) {
            const [, no, tag] = /^(NO)?(\w+)[ \t]*:?/.exec(t);
            if (t.includes("=")) continue;
            tags = { ...tags, [tag]: !no };
            shown.push(`${no || ""}${tag}:`);
          }
          commands.push({ runas, tags, shown, cmnd: command() });
        } while (next(","));
        parts.push({ hosts, commands });
      } while (next(":"));
      blank();
      if (!end()) throw wrong(at);
      all.rules.push({ users, parts, file, place: after() });
    };

    while (at < text.length) {
      blank();
      try {
        const inc = take(/[#@]include(?:dir)?(?=[ \t])/y);
        const alias = !inc && take(/(?:User|Runas|Host|Cmnd|Cmd)_Alias(?=[ \t])/y);
        const head = !inc && !alias && /Defaults(?:(?=[ \t])|([:@>!]))/y;
        if (head) head.lastIndex = at;
        const m = head && head.exec(text);
        if (inc) {
          blank();
          const path = (take(/"[^"\n]*"/y) || take(/(?:\\ |[^ \t\r\n])+/y) || "")
            .replace(/^"|"$/g, "")
            .replace(/\\ /g, " ");
          if (!path) throw wrong(at);
          include(path, inc.endsWith("dir"));
        } else if (alias) aliases(KIND[alias]);
        else if (m) {
          at = head.lastIndex;
          defaults(m[1]);
        } else if (!end()) rule();
        blank();
        if (!end()) throw wrong(at);
      } catch (e) {
        if (!e.sudoers) throw e;
        all.errors.push(e);
      }
      take(/[^\n]*\n?/y); // a comment, or what is left after a mistake
    }
  }

  /** Names of aliases that nobody defined, and aliases that nobody uses: what visudo warns of. */
  function lookThrough(all) {
    const seen = (kind, list, at) => {
      for (const m of list || []) {
        if (m.type !== "alias") continue;
        const a = all.aliases[kind][m.name];
        if (!a)
          all.warnings.push(`${at.file}:${at.line}:${at.col}: ${TITLE[kind]} "${m.name}" referenced but not defined`);
        else if (!a.used) {
          a.used = true;
          seen(kind, a.members, a.place);
        }
      }
    };
    for (const r of all.rules) {
      seen("user", r.users, r.place);
      for (const p of r.parts) {
        seen("host", p.hosts, r.place);
        for (const c of p.commands) {
          if (c.runas) for (const l of [c.runas.users, c.runas.groups]) seen("runas", l, r.place);
          seen("cmnd", [c.cmnd], r.place);
        }
      }
    }
    for (const d of all.defaults) if (d.only) seen(d.scope, d.only, { file: "/etc/sudoers", line: 1, col: 1 });
    for (const [kind, list] of Object.entries(all.aliases))
      for (const a of Object.values(list))
        if (!a.used)
          all.warnings.push(`${a.place.file}:${a.place.line}:${a.place.col}: unused ${TITLE[kind]} "${a.name}"`);
  }

  const uidOf = (h, name) => (h.users[name] || { uid: 65534 }).uid;
  /** Why sudo does not trust a file or a folder, or null. */
  function unsafe(h, path) {
    const n = h.vfs.node(path);
    if (n.owner !== "root") return `${path} is owned by uid ${uidOf(h, n.owner)}, should be 0`;
    if (n.mode & 0o002) return `${path} is world writable`;
    if (n.mode & 0o020 && n.group !== "root")
      return `${path} is owned by gid ${(h.groups[n.group] || { gid: 65534 }).gid}, should be 0`;
    return null;
  }
  /* All rules of a host: {rules, defaults, aliases, errors (mistakes in the text), odd (unknown Defaults), warnings, files,
   * notes (files that are left out), none (why there are no rules at all)}. check: as visudo reads them, whoever owns
   * them; file: only this one. */
  function load(h, /** @type {any} */ { file = "/etc/sudoers", check = false, text } = {}) {
    const all = {
      rules: [],
      defaults: [],
      aliases: { user: {}, runas: {}, host: {}, cmnd: {} },
      errors: [],
      odd: [],
      warnings: [],
      files: [],
      notes: [],
      none: "",
    };
    const v = h.vfs;
    const open = (path) => {
      all.files.push(path);
      const own = path === file && text !== undefined;
      read(all, path, String(own ? text : v.node(path).content), (to, folder) => {
        to = IG.VFS.norm(to.replace(/%h/g, h.hostname), IG.VFS.parent(path));
        const n = v.node(to);
        const bad = !check && n && unsafe(h, to);
        if (bad) all.notes.push(bad);
        else if (folder && n && n.type === "d")
          for (const { name, path: p, dir } of v.children(to)) {
            if (dir || /\.|~$/.test(name)) continue; // editors leave such files behind
            const no = !check && unsafe(h, p);
            if (no) all.notes.push(no);
            else open(p);
          }
        else if (!folder && n) open(to);
        else if (!folder) all.notes.push(`unable to open ${to}: No such file or directory`);
      });
    };
    const n = v.node(file);
    if (!n && h.inside && text === undefined) read(all, file, TEXT.ubuntu, () => {});
    else if (!n && text === undefined) all.none = `unable to open ${file}: No such file or directory`;
    else if (!check && unsafe(h, file)) all.none = unsafe(h, file);
    else open(file);
    lookThrough(all);
    return all;
  }

  /* ---------------------------------------------------------------- what follows from the rules */
  /** The last name that fits decides, a ! in front turns it round: true, false, or undefined when none fits. */
  function listed(all, kind, list, fits) {
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i];
      const a = m.type === "alias" && all.aliases[kind][m.name];
      const r =
        m.type === "all" ? true : m.type === "alias" ? a && listed(all, kind, a.members, fits) : fits(m) || undefined;
      if (r === true || r === false) return m.no ? !r : r;
    }
    return undefined;
  }
  function isUser(h, m, user) {
    const name = m.name.replace(/\\(.)/g, "$1");
    if (/^%:?#/.test(name)) return h.groupsOf(user).some((g) => String(h.groups[g].gid) === name.replace(/^%:?#/, ""));
    if (name.startsWith("%")) return h.inGroup(user, name.replace(/^%:?/, ""));
    if (name.startsWith("#")) return String(uidOf(h, user)) === name.slice(1);
    return name === user;
  }
  const isHost = (h, m) =>
    glob(m.name, h.hostname) || glob(m.name, h.name) || m.name === h.ip || m.name.replace(/\/\d+$/, "") === h.ip;
  /** May it run as this user, and as this group? want: {target, group, byGroup (only -g was given)} */
  function runsAs(all, h, runas, want) {
    const { target, group, byGroup } = want;
    let user;
    if (!byGroup) {
      if (!runas || (!runas.users && !runas.groups)) user = target === "root" || undefined;
      else if (runas.users) user = listed(all, "runas", runas.users, (m) => isUser(h, m, target));
      else user = target === want.me || undefined;
    }
    if (!group) return user;
    let into = runas && runas.groups && listed(all, "runas", runas.groups, (m) => m.name === group);
    if (into === undefined) into = h.groupsOf(target).includes(group) || undefined;
    if (user === false || into === false) return false;
    return byGroup ? into : user && into;
  }
  const whole = (p) => p.replace(/^\/(s?bin)\//, "/usr/$1/"); // /bin is a link to /usr/bin
  function isCommand(m, { path, args }) {
    const given = args.join(" ");
    if (m.type === "folder") return whole(m.path) === whole(path).replace(/[^/]*$/, "");
    if (!glob(whole(m.path), whole(path), true)) return false;
    return m.args === undefined || (m.args === '""' ? !args.length : args.length > 0 && glob(m.args, given));
  }
  /* What the rules say about {me, target, group, byGroup, path, args}: {known (named for this host), allowed, path (as
   * the rule names it), free (no password), setenv}. */
  function decide(all, h, want) {
    const said = { known: false, here: false, allowed: false, free: false, setenv: false };
    for (const r of all.rules) {
      if (listed(all, "user", r.users, (m) => isUser(h, m, want.me)) !== true) continue;
      said.known = true;
      for (const p of r.parts) {
        if (listed(all, "host", p.hosts, (m) => isHost(h, m)) !== true) continue;
        said.here = true;
        for (const c of p.commands) {
          if (runsAs(all, h, c.runas, want) !== true) continue;
          let path;
          const yes = listed(all, "cmnd", [c.cmnd], (m) => {
            const fits = isCommand(m, want);
            if (fits && m.type === "path" && !/[*?[]/.test(m.path)) path = m.path;
            return fits;
          });
          if (yes === undefined) continue;
          Object.assign(said, { allowed: yes, path }); // it is run as the rule names it
          said.free = c.tags.PASSWD === false;
          said.setenv = c.tags.SETENV ?? c.cmnd.type === "all";
        }
      }
    }
    return said;
  }
  /** The rules of a user on this host: [{commands}], for `sudo -l` and `sudo -v`. */
  const rulesOf = (all, h, me) =>
    all.rules
      .filter((r) => listed(all, "user", r.users, (m) => isUser(h, m, me)) === true)
      .flatMap((r) => r.parts.filter((p) => listed(all, "host", p.hosts, (m) => isHost(h, m)) === true));
  /** The settings that hold for a user (the last one counts): {passwd_tries: "3", env_keep: [...], authenticate: false} */
  function settings(all, h, want) {
    const s = {};
    for (const d of all.defaults) {
      const fits = {
        user: (m) => isUser(h, m, want.me),
        host: (m) => isHost(h, m),
        runas: (m) => isUser(h, m, want.target),
        cmnd: (m) => !!want.path && isCommand(m, want),
      }[d.scope];
      if (d.scope && listed(all, d.scope, d.only, fits) !== true) continue;
      if (/^env_(keep|check|delete)$/.test(d.name)) {
        const now = d.value ? words(d.value) : [];
        const old = s[d.name] || { env_keep: KEEP, env_check: CHECK }[d.name] || [];
        s[d.name] = d.op === "+" ? old.concat(now) : d.op === "-" ? old.filter((x) => !now.includes(x)) : now;
      } else s[d.name] = d.value === undefined ? !d.no : d.value;
    }
    return s;
  }

  /* ---------------------------------------------------------------- what visudo says */
  /** A mistake: its place, the line, and a mark under what does not fit. */
  const mistake = (e) =>
    `${e.file}:${e.line}:${e.col}: ${e.what}\n${e.source}\n${" ".repeat(e.at)}^${"~".repeat(e.size - 1)}\n`;
  /* visudo -c: {lines: [[1 or 2, text] …], code}. own: the file of the system, whose owner and mode count too; shown: its
   * name as it was given. */
  function check(h, file, /** @type {any} */ { own = true, quiet = false, shown = file } = {}) {
    const all = load(h, { file, check: true });
    const name = (p) => (p === file ? shown : p);
    const odd = all.odd.map((o) => `visudo: ${o.file}:${o.line}:${o.col}: ${o.what}\n`);
    if (all.errors.length || odd.length)
      return { lines: quiet ? [] : [[2, all.errors.map(mistake).concat(odd).join("")]], code: 1 };
    const lines = all.warnings.map((w) => [2, `Warning: ${w}\n`]);
    let code = 0;
    for (const p of all.files) {
      const n = h.vfs.node(p);
      const stranger = n.owner !== "root" || n.group !== "root";
      if (!own || (!stranger && (n.mode & 0o777) === 0o440)) lines.push([1, `${name(p)}: parsed OK\n`]);
      else {
        const what = stranger ? "wrong owner (uid, gid) should be (0, 0)" : "bad permissions, should be mode 0440";
        lines.push([2, `${name(p)}: ${what}\n`]);
        code = 1;
      }
    }
    return { lines: quiet ? [] : lines, code };
  }

  /* ---------------------------------------------------------------- shown by sudo -l */
  /** Lines of sudo: broken at a blank where the terminal ends, what follows is moved in. */
  function folded(text, indent, columns) {
    return text
      .split("\n")
      .map((line) => {
        const out = [];
        let have = columns;
        for (let rest = line; ;) {
          let cut = rest.length;
          if (rest.length > have) {
            cut = rest.lastIndexOf(" ", have - 1);
            if (cut <= 0) cut = rest.indexOf(" ", have);
            if (cut < 0) cut = rest.length;
          }
          out.push((out.length ? " ".repeat(indent) : "") + rest.slice(0, cut));
          rest = rest.slice(cut).replace(/^[ \t]+/, "");
          have = columns - indent;
          if (!rest) return out.join("\n");
        }
      })
      .join("\n");
  }
  const quoted = (s) => s.replace(/[:\\,=#"]/g, "\\$&");
  const shownMember = (all, kind, m) => {
    const a = m.type === "alias" && all.aliases[kind][m.name];
    if (a && !m.no) return a.members.map((x) => shownMember(all, kind, x)).join(", ");
    const text = m.path ? quoted(m.path) + (m.args === undefined ? "" : ` ${quoted(m.args)}`) : m.name;
    return `${m.no ? "!" : ""}${text}`;
  };
  const shownDefault = (d) =>
    d.value === undefined
      ? `${d.no ? "!" : ""}${d.name}`
      : `${d.name}${d.op}=${/[ \t]/.test(d.value) ? `"${d.value.replace(/"/g, '\\"')}"` : quoted(d.value)}`;
  /** `sudo -l` (long: -ll) for a user, without the last new line. */
  function shown(all, h, me, { long = false, columns = 80 } = {}) {
    const want = { me };
    const mine = all.defaults.filter(
      (d) =>
        !d.scope ||
        (d.scope === "user" && listed(all, "user", d.only, (m) => isUser(h, m, me)) === true) ||
        (d.scope === "host" && listed(all, "host", d.only, (m) => isHost(h, m)) === true),
    );
    const other = all.defaults.filter((d) => d.scope === "runas" || d.scope === "cmnd");
    const out = [];
    if (mine.length)
      out.push(`Matching Defaults entries for ${me} on ${h.hostname}:`, folded(`    ${mine.map(shownDefault).join(", ")}`, 4, columns), ""); // prettier-ignore
    if (other.length)
      out.push(
        `Runas and Command-specific defaults for ${me}:`,
        ...other.map((d) =>
          folded(
            `    Defaults${d.scope === "runas" ? ">" : "!"}${d.only.map((m) => shownMember(all, d.scope, m)).join(", ")} ${shownDefault(d)}`,
            4,
            columns,
          ),
        ),
        "",
      );
    const parts = rulesOf(all, h, want.me);
    out.push(`User ${me} may run the following commands on ${h.hostname}:`);
    const people = (kind, l) => l.map((m) => shownMember(all, kind, m)).join(", ");
    if (!long)
      for (const p of parts) {
        const lines = [];
        let last;
        for (const c of p.commands) {
          const text = [...c.shown, shownMember(all, "cmnd", c.cmnd)].join(" ");
          if (lines.length && c.runas === last) lines[lines.length - 1] += `, ${text}`;
          else {
            const { users, groups } = c.runas || {};
            const who = users ? people("runas", users) : groups ? me : "root";
            lines.push(`    (${who}${groups ? ` : ${people("runas", groups)}` : ""}) ${text}`);
          }
          last = c.runas;
        }
        out.push(...lines.map((l) => folded(l, 8, columns)));
      }
    else
      for (const p of parts) {
        let last;
        for (const c of p.commands) {
          if (!last || last.runas !== c.runas || JSON.stringify(last.tags) !== JSON.stringify(c.tags)) {
            const { users, groups } = c.runas || {};
            const options = [
              c.tags.PASSWD === undefined ? "" : c.tags.PASSWD ? "authenticate" : "!authenticate",
              c.tags.SETENV === undefined ? "" : c.tags.SETENV ? "setenv" : "!setenv",
              c.tags.EXEC === undefined ? "" : c.tags.EXEC ? "!noexec" : "noexec",
            ].filter(Boolean);
            out.push(
              "",
              "Sudoers entry:",
              `    RunAsUsers: ${users ? people("runas", users) : groups ? me : "root"}`,
              ...(groups ? [`    RunAsGroups: ${people("runas", groups)}`] : []),
              ...(options.length ? [`    Options: ${options.join(", ")}`] : []),
              "    Commands:",
            );
          }
          out.push(`\t${shownMember(all, "cmnd", c.cmnd)}`);
          last = c;
        }
      }
    return out.join("\n");
  }

  IG.sudoers = { TEXT, KEEP, CHECK, load, decide, rulesOf, settings, check, mistake, shown };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
