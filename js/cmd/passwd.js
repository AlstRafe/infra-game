/* Passwords and what else belongs to an account: passwd chpasswd chage gpasswd newgrp sg chsh chfn. Ubuntu's come from
 * shadow and ask through PAM, Red Hat has a passwd of its own and checks how good a password is, Alpine has BusyBox's.
 * What is typed is compared with /etc/shadow (sim/crypt.js). */
(function (IG) {
  "use strict";
  const U = IG.util;
  const C = IG.commands;
  const ok = (text = "") => ({ stdout: text && text + "\n", stderr: "", code: 0 });
  const fail = (text, code = 1) => ({ stdout: "", stderr: text && text + "\n", code });
  const has = (o, k) => Object.hasOwn(o, k);
  const red = (ctx) => ctx.host.os === "rhel";
  /** Rows of a help text: "  -a, --all" padded to where the words begin. */
  const rows = (at, list) =>
    list.map(([o, ...text]) => [`  ${o}`.padEnd(at) + text[0], ...text.slice(1).map((t) => " ".repeat(at) + t)].join("\n")).join("\n"); // prettier-ignore

  /* ================================================================ /etc/shadow */
  /** The words that a password of Red Hat must not be built on (some of the dictionary of cracklib). */
  const WORDS = new Set(
    `password passwd passphrase secret admin administrator welcome changeme default qwerty qwertyuiop asdfgh asdfghjkl
    zxcvbn letmein access account monkey dragon master shadow sunshine princess football baseball superman batman
    michael jordan charlie thomas robert daniel jessica jennifer computer internet server system network database
    security private public manager operator support service training student teacher company business office redhat
    linux ubuntu debian centos fedora oracle windows docker kubernetes openshift container cluster production staging
    developer develop engineer infrastructure infra cloud amazon google microsoft apple orange banana cherry flower
    summer winter spring autumn january february march april august september october november december monday tuesday
    wednesday thursday friday saturday sunday hello world freedom whatever trustno iloveyou starwars pokemon nintendo
    samsung soccer hockey tennis killer hunter ranger matrix phoenix tiger eagle falcon silver golden diamond crystal
    london paris berlin tokyo osaka kyoto japan china america europe canada mexico school university library house
    family friend mother father brother sister animal garden kitchen window mirror picture music guitar piano camera`
      .split(/\s+/)
      .filter(Boolean),
  );
  /** What pwquality says about a password on Red Hat, or "". old: null for root, who does not have to say it. */
  function weak(word, old, name) {
    const low = word.toLowerCase();
    if (!word) return "No password supplied";
    if (word === old) return "The password is the same as the old one";
    if (low === [...low].reverse().join("")) return "The password is a palindrome";
    if (old && low === old.toLowerCase()) return "The password differs with case changes only";
    if (old && (old + old).toLowerCase().includes(low)) return "The password is just rotated old one";
    if (word.length < 8) return "The password is shorter than 8 characters";
    if (name.length > 3 && [name, [...name].reverse().join("")].some((n) => low.includes(n.toLowerCase())))
      return "The password contains the user name in some form";
    const no = (why) => `The password fails the dictionary check - ${why}`;
    if (new Set(low).size < 5) return no("it does not contain enough DIFFERENT characters");
    const steps = [...low].filter((c, i) => i && Math.abs(c.charCodeAt(0) - low.charCodeAt(i - 1)) === 1).length;
    if (steps > Math.floor(3 + 0.09 * low.length)) return no("it is too simplistic/systematic");
    const plain = low.replace(/[@4$0531!7]/g, (c) => ({ "@": "a", 4: "a", $: "s", 0: "o", 5: "s", 3: "e", 1: "l", "!": "i", 7: "t" })[c]); // prettier-ignore
    for (const text of [low, plain, low.replace(/[^a-z0-9]/g, "")]) {
      const core = text.replace(/^[^a-z]{1,3}/, "").replace(/[^a-z]{1,3}$/, "");
      if ([text, core].some((t) => WORDS.has(t))) return no("it is based on a dictionary word");
      if (WORDS.has([...core].reverse().join(""))) return no("it is based on a (reversed) dictionary word");
    }
    return "";
  }

  const HIDDEN = { hidden: true, to: 2 };
  const TOKEN = "Authentication token manipulation error";
  const P = (IG.passwords = {
    /** A day as chage -E, chage -d and usermod -e take it: a date, or days since 1970; -1 and nothing are no day. */
    day(text) {
      const t = String(text).trim();
      if (t === "" || t === "-1") return "";
      if (/^\d+$/.test(t)) return Number(t);
      const [, y, m, d] = /^(\d{4})-(\d\d?)-(\d\d?)$/.exec(t) || [];
      const now = IG.clock.now();
      if (y) return U.day(Date.UTC(Number(y), Number(m) - 1, Number(d))); // the 13th month is January
      const at = /^[a-z]$/i.test(t) ? now : IG.parseDate(t, now);
      return Number.isNaN(at) ? NaN : U.day(at);
    },
    today: (ctx) => U.day(ctx.world.now()),
    /** What stands in /etc/shadow. */
    field(h, name) {
      const u = h.users[name];
      return (u.locked ? "!" : "") + u.password;
    },
    /** open: nobody is asked for one; none: no password opens it; set */
    state(h, name) {
      const f = P.field(h, name);
      return f === "" ? "open" : /^[!*]/.test(f) ? "none" : "set";
    },
    right(h, name, typed) {
      const f = P.field(h, name);
      return typeof typed === "string" && (f === "" || (!/^[!*]/.test(f) && IG.crypt(typed, f) === f));
    },
    /** A new password (or, with `raw`, its crypted form); the account is open again after it. */
    set(ctx, name, word, raw) {
      const h = ctx.host;
      const method = h.os === "rhel" || IG.isBusybox(ctx) ? "6" : "y";
      h.users[name].password = raw ? word : IG.crypt(word, IG.cryptSalt(method));
      h.users[name].locked = false;
      h.aging(name).last = P.today(ctx);
      h.syncAccounts();
    },
    /** Must it be changed before anything else (chage -d 0, passwd -e; or it is too old)? */
    stale(ctx, name) {
      const a = ctx.host.aging(name);
      if (a.last === 0) return "administrator enforced";
      return a.last !== "" && a.max < 10000 && P.today(ctx) > a.last + a.max ? "password expired" : "";
    },
    /* Asks for a new password, the way PAM does it. own: somebody changes the own one, and has to know the old one.
     * Returns "" or what went wrong. */
    *renew(ctx, name, own) {
      const h = ctx.host;
      const say = (t) => ctx.err(t + "\n");
      let old = null;
      if (own && P.state(h, name) !== "open") {
        if (!red(ctx)) ctx.out(`Changing password for ${name}.\n`);
        old = yield* ctx.ask("Current password: ", HIDDEN);
        if (!P.right(h, name, old)) return TOKEN;
        const { last, min } = h.aging(name);
        if (last && P.today(ctx) < last + min) {
          say("You must wait longer to change your password.");
          return TOKEN;
        }
      }
      const gone = () => {
        say("Password change has been aborted.");
        return TOKEN;
      };
      for (let left = 3; left; left--) {
        const word = yield* ctx.ask("New password: ", HIDDEN);
        if (typeof word !== "string") return gone();
        const bad = red(ctx) && weak(word, old, name);
        if (bad) {
          say(`BAD PASSWORD: ${bad}`);
          if (own) continue; // root may
        }
        const again = yield* ctx.ask("Retype new password: ", HIDDEN);
        if (typeof again !== "string") return gone();
        if (word !== again) {
          say("Sorry, passwords do not match.");
          if (red(ctx)) continue;
          return TOKEN;
        }
        const no = !word
          ? "No password has been supplied."
          : own && word === old
            ? "The password has not been changed."
            : own && !red(ctx) && word.length < 6
              ? "You must choose a longer password."
              : "";
        if (!no) {
          P.set(ctx, name, word);
          return "";
        }
        say(no);
        if (red(ctx)) return TOKEN;
      }
      return red(ctx) ? "Have exhausted maximum number of retries for service" : TOKEN;
    },
    /** BusyBox: true when there is a new one. */
    *renewBusy(ctx, name) {
      const u = ctx.host.users[name];
      const ask = function* (text) {
        const typed = yield* ctx.ask(text, { hidden: true });
        if (!ctx.io.stdin.tty) ctx.out("\n");
        return typed;
      };
      ctx.out(`Changing password for ${name}\n`);
      const word = yield* ask("New password: ");
      const bad = typeof word === "string" && poor(word, [name, u.gecos, ctx.host.name]);
      if (bad) ctx.out(`Bad password: ${bad}\n`);
      const again = typeof word === "string" ? yield* ask("Retype password: ") : null;
      const done = typeof again === "string" && again === word;
      if (typeof again === "string" && !done) ctx.out("Passwords don't match\n");
      if (done) P.set(ctx, name, word);
      ctx.err(`passwd: password for ${name} ${done ? `changed by ${ctx.user}` : "is unchanged"}\n`);
      return done;
    },
  });
  /** What BusyBox does not like in a password. */
  function poor(word, [name, gecos, host]) {
    const low = word.toLowerCase();
    const near = (text) => {
      const t = String(text).toLowerCase();
      return !!t && [t, [...t].reverse().join(""), t + t].some((x) => low.includes(x) || x.includes(low));
    };
    if (word.length < 6) return "too short";
    if (near(name)) return "similar to username";
    if (near(gecos)) return "similar to gecos";
    if (near(host)) return "similar to hostname";
    const count = {};
    for (const c of word) count[c] = (count[c] || 0) + 1;
    if (Object.values(count).some((n) => n * 2 >= word.length)) return "too many similar characters";
    const kinds = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^a-zA-Z0-9]/].filter((k) => k.test(word)).length;
    return word.length < 14 - 2 * kinds ? "too weak" : "";
  }

  /* ================================================================ passwd */
  const PASSWD = `Usage: passwd [options] [LOGIN]\n\nOptions:\n${rows(32, [
    ["-a, --all", "report password status on all accounts"],
    ["-d, --delete", "delete the password for the named account"],
    ["-e, --expire", "force expire the password for the named account"],
    ["-h, --help", "display this help message and exit"],
    ["-k, --keep-tokens", "change password only if expired"],
    ["-i, --inactive INACTIVE", "set password inactive after expiration", "to INACTIVE"],
    ["-l, --lock", "lock the password of the named account"],
    ["-n, --mindays MIN_DAYS", "set minimum number of days before password", "change to MIN_DAYS"],
    ["-q, --quiet", "quiet mode"],
    ["-r, --repository REPOSITORY", "change password in REPOSITORY repository"],
    ["-R, --root CHROOT_DIR", "directory to chroot into"],
    ["-S, --status", "report password status on the named account"],
    ["-u, --unlock", "unlock the password of the named account"],
    ["-w, --warndays WARN_DAYS", "set expiration warning days to WARN_DAYS"],
    ["-x, --maxdays MAX_DAYS", "set maximum number of days before password", "change to MAX_DAYS"],
  ])}\n`;
  const PASSWD_LONG = { all: "a", delete: "d", expire: "e", help: "h", "keep-tokens": "k", inactive: "i", lock: "l", mindays: "n", quiet: "q", repository: "r", root: "R", status: "S", unlock: "u", warndays: "w", maxdays: "x" }; // prettier-ignore
  const LIMITS = { n: "min", x: "max", w: "warn", i: "inactive" };
  const NUMBER = /^[-+]?\d+$/;
  const limit = (k, text) =>
    Number(text) < 0 ? (k === "x" ? 99999 : k === "n" ? 0 : k === "w" ? 7 : "") : Number(text);
  /** After a wrong answer: an account that has no password at all (the first user of a cloud server signs in by key). */
  const noneYet = (ctx, name) =>
    P.state(ctx.host, name) === "none" && !ctx.host.users[name].locked
      ? IG.t(
          "ℹ {0} にはまだパスワードがありません（クラウドのサーバーの最初のユーザーは SSH 鍵でログインします）。sudo passwd {0} で決められます。\n",
          { 0: name },
        )
      : "";

  function status(ctx, name) {
    const h = ctx.host;
    const a = h.aging(name);
    const f = P.field(h, name);
    const days = `${a.min} ${a.max} ${a.warn} ${a.inactive === "" ? -1 : a.inactive}`;
    if (!red(ctx)) {
      const day = IG.strftime(/22\.04/.test(h.osPretty) ? "%m/%d/%Y" : "%F", (a.last || 0) * 86400e3);
      return `${name} ${f === "" ? "NP" : /^[!*]/.test(f) ? "L" : "P"} ${day} ${days}`;
    }
    const [, method] = /^\$(\w+)\$/.exec(f) || [];
    const [mark, told] =
      f === ""
        ? ["NP", "Empty password."]
        : f.startsWith("!")
          ? ["LK", "Password locked."]
          : method
            ? ["PS", `Password set, ${{ 1: "MD5 crypt", 5: "SHA256 crypt", 6: "SHA512 crypt", "2b": "blowfish crypt" }[method] || "unknown crypt variant"}.`] // prettier-ignore
            : f.length < 11
              ? ["LK", "Alternate authentication scheme in use."]
              : ["PS", "Password set, DES crypt."];
    return `${name} ${mark} ${IG.strftime("%F", (a.last || 0) * 86400e3)} ${days} (${told})`;
  }
  /** -l and -u write into the field, as the real ones do: "!" in front of what is there. */
  function lock(ctx, name, on) {
    const u = ctx.host.users[name];
    if (on && !/^!/.test(P.field(ctx.host, name))) u.locked = true;
    if (!on) {
      if (u.locked) u.locked = false;
      else u.password = u.password.replace(/^!+/, "");
    }
    ctx.host.syncAccounts();
  }

  function* debian(argv, ctx) {
    const h = ctx.host;
    const root = ctx.user === "root";
    const usage = (code, why) => (code ? fail((why ? `passwd: ${why}\n` : "") + PASSWD, code) : ok(PASSWD));
    const { f, pos, bad } = IG.getopt(argv, "adehi:kln:qr:R:Suw:x:", PASSWD_LONG);
    if (bad) {
      const r = usage(6, bad);
      if (argv.includes("--stdin"))
        r.stderr += IG.t(
          "ℹ --stdin は Red Hat 系だけの指定です。Ubuntu では echo 'ユーザー:パスワード' | sudo chpasswd を使います。\n",
        );
      return r;
    }
    if (f.h) return usage(0);
    const wrong = Object.keys(LIMITS).find((k) => f[k] !== undefined && (!NUMBER.test(f[k]) || Number(f[k]) < -1));
    if (wrong) return usage(6, `invalid numeric argument '${f[wrong]}'`);
    if (f.r !== undefined && f.r !== "files") return fail(`passwd: repository ${f.r} not supported`, 6);
    const change = [..."deluinwx"].some((k) => f[k] !== undefined);
    if (pos.length > 1 || (f.a && (change || !f.S || pos.length))) return usage(2);
    if (f.a) return root ? ok(accounts(h).map((n) => status(ctx, n)).join("\n")) : fail("passwd: Permission denied."); // prettier-ignore
    if ((change && !pos.length) || (f.S && f.k) || (change && (f.S || f.k))) return usage(2);
    if (change && !root) return fail("passwd: Permission denied.");
    const name = pos[0] ?? ctx.user;
    if (!has(h.users, name)) return fail(`passwd: user '${name}' does not exist`);
    if (!root && name !== ctx.user) return fail(`passwd: You may not view or modify password information for ${name}.`);
    if (f.S) return ok(status(ctx, name));
    if (!change) {
      if (f.k && !P.stale(ctx, name)) return ok(f.q ? "" : "passwd: password unchanged");
      const why = yield* P.renew(ctx, name, !root);
      if (!why) ctx.err("passwd: password updated successfully\n");
      return why ? fail(`passwd: ${why}\npasswd: password unchanged\n${noneYet(ctx, name)}`.trimEnd(), 10) : ok();
    }
    const u = h.users[name];
    const a = h.aging(name);
    if (f.d) Object.assign(u, { password: "", locked: false });
    if (f.u && /^!+$/.test(P.field(h, name)))
      return fail(
        "passwd: unlocking the password would result in a passwordless account.\nYou should set a password with usermod -p to unlock the password of this account.",
        3,
      );
    if (f.u) lock(ctx, name, false);
    if (f.l) lock(ctx, name, true);
    for (const [k, field] of Object.entries(LIMITS)) if (f[k] !== undefined) a[field] = limit(k, f[k]);
    if (f.e) a.last = 0;
    h.syncAccounts();
    return ok(f.q ? "" : "passwd: password expiry information changed.");
  }
  /** The accounts in the order of /etc/passwd. */
  const accounts = (h) =>
    (h.vfs.read("/etc/passwd") || "")
      .split("\n")
      .map((l) => l.split(":")[0])
      .filter((n) => has(h.users, n));

  /* Red Hat's own: options as popt reads them, and other words and exit codes */
  const RED = {
    "k": "keep-tokens",
    "d": "delete",
    "l": "lock",
    "u": "unlock",
    "e": "expire",
    "f": "force",
    "x": "maximum=",
    "n": "minimum=",
    "w": "warning=",
    "i": "inactive=",
    "S": "status",
    "?": "help",
  };
  const RED_HELP = `Usage: passwd [OPTION...] <accountName>\n${rows(26, [
    ["-k, --keep-tokens", "keep non-expired authentication tokens"],
    ["-d, --delete", "delete the password for the named account (root", "only); also removes password lock if any"],
    ["-l, --lock", "lock the password for the named account (root only)"],
    ["-u, --unlock", "unlock the password for the named account (root only)"],
    ["-e, --expire", "expire the password for the named account (root only)"],
    ["-f, --force", "force operation"],
    ["-x, --maximum=DAYS", "maximum password lifetime (root only)"],
    ["-n, --minimum=DAYS", "minimum password lifetime (root only)"],
    ["-w, --warning=DAYS", "number of days warning users receives before", "password expiration (root only)"],
    ["-i, --inactive=DAYS", "number of days after password expiration when an", "account becomes disabled (root only)"],
    ["-S, --status", "report password status on the named account (root", "only)"],
    ["    --stdin", "read new tokens from stdin (root only)"],
  ])}\n\nHelp options:\n${rows(26, [
    ["-?, --help", "Show this help message"],
    ["    --usage", "Display brief usage message"],
  ])}`;
  const RED_USAGE = `Usage: passwd [-kdluefS?] [-k|--keep-tokens] [-d|--delete] [-l|--lock]
        [-u|--unlock] [-e|--expire] [-f|--force] [-x|--maximum=DAYS]
        [-n|--minimum=DAYS] [-w|--warning=DAYS] [-i|--inactive=DAYS]
        [-S|--status] [--stdin] [-?|--help] [--usage]
        [OPTION...] <accountName>`;
  function popt(argv) {
    /** @type {any} */
    const f = {};
    const pos = [];
    const longs = Object.fromEntries(Object.entries(RED).map(([k, v]) => [v.replace("=", ""), k]));
    const no = (arg, why) => ({ bad: `passwd: bad argument ${arg}: ${why}` });
    for (let i = 0; i < argv.length; i++) {
      const a = String(argv[i]);
      if (!/^-./.test(a)) {
        pos.push(a);
        continue;
      }
      const [, word, value] = /^--([^=]*)(?:=([^]*))?$/.exec(a) || [];
      if (word === "stdin" || word === "usage") {
        f[word] = true;
        continue;
      }
      const letters = word === undefined ? [...a.slice(1)] : [longs[word]];
      for (let j = 0; j < letters.length; j++) {
        const k = letters[j];
        if (!has(RED, k)) return no(a, "unknown option");
        f[k] = true;
        if (!RED[k].endsWith("=")) continue;
        const rest = word === undefined ? a.slice(j + 2).replace(/^=/, "") : value;
        const v = rest || argv[++i];
        if (v === undefined) return no(a, "missing argument");
        if (!NUMBER.test(v)) return no(v, "invalid numeric value");
        f[k] = v;
        break;
      }
    }
    return { f, pos };
  }
  function* redHat(argv, ctx) {
    const h = ctx.host;
    const root = ctx.user === "root";
    const { f, pos, bad } = popt(argv);
    if (bad) return fail(bad, 253);
    if (f["?"]) return ok(RED_HELP);
    if (f.usage) return ok(RED_USAGE);
    if (pos.length > 1) return fail("passwd: Only one user name may be specified.", 253);
    const [act] = [..."luedxnwiS"].filter((k) => f[k] !== undefined);
    if (!root && (act || f.stdin)) return fail("Only root can do that.", 254);
    if (!root && pos.length) return fail("passwd: Only root can specify a user name.", 253);
    if (act && !pos.length) return fail("passwd: This option requires a user name.", 254);
    const name = pos[0] ?? ctx.user;
    if (!has(h.users, name)) return fail(`passwd: Unknown user name '${name}'.`, 252);
    if (act === "S") return ok(status(ctx, name));
    const u = h.users[name];
    const a = h.aging(name);
    if (act) {
      const doing = { l: "Locking", u: "Unlocking", e: "Expiring", d: "Removing" }[act];
      ctx.out(doing ? `${doing} password for user ${name}.\n` : `Adjusting aging data for user ${name}.\n`);
      if (act === "u" && /^!*$/.test(P.field(h, name)) && !f.f)
        return fail("passwd: Warning: unlocked password would be empty.\npasswd: Unsafe operation (use -f to force)", 254); // prettier-ignore
      if (act === "l" || act === "u") lock(ctx, name, act === "l");
      if (act === "e") a.last = 0;
      if (act === "d") Object.assign(u, { password: "", locked: false });
      for (const [k, field] of Object.entries(LIMITS)) if (f[k] !== undefined) a[field] = limit(k, f[k]);
      h.syncAccounts();
      return ok("passwd: Success");
    }
    ctx.out(`Changing password for user ${name}.\n`);
    let why = "";
    if (f.stdin) {
      const word = yield* ctx.ask("");
      if (typeof word === "string" && word) P.set(ctx, name, word);
      else why = TOKEN;
    } else if (!f.k || P.stale(ctx, name)) why = yield* P.renew(ctx, name, !root);
    return why ? fail(`passwd: ${why}\n${noneYet(ctx, name)}`.trimEnd()) : ok("passwd: all authentication tokens updated successfully."); // prettier-ignore
  }

  /* BusyBox */
  const banner = "BusyBox v1.36.1 (2024-06-10 07:11:47 UTC) multi-call binary.\n\n";
  const BUSY = {
    passwd: `${banner}Usage: passwd [-a ALG] [-dlu] [USER]\n\nChange USER's password (default: current user)\n\n\t-a ALG\tdes,md5,sha256/512 (default sha512)\n\t-d\tSet password to ''\n\t-l\tLock (disable) account\n\t-u\tUnlock (enable) account`,
    chpasswd: `${banner}Usage: chpasswd [-me] [-c ALG] [-R DIR]\n\nRead user:password from stdin and update /etc/passwd\n\n\t-e\tSupplied passwords are in encrypted form\n\t-m\tEncrypt using md5, not des\n\t-c ALG\tdes,md5,sha256/512 (default sha512)\n\t-R DIR\tDirectory to chroot into`,
  };
  /** BusyBox's words for an option that a program does not have. */
  const oddBusy = (name, bad) =>
    fail(`${name}: ${bad.replace(/^invalid option -- '(.)'$/, "unrecognized option: $1").replace(/^unrecognized option '--(.*)'$/, "unrecognized option: $1").replace(/^option requires an argument -- '(.)'$/, "option requires an argument: $1")}\n${BUSY[name]}`); // prettier-ignore
  function* busy(argv, ctx) {
    const h = ctx.host;
    if (argv.includes("--help")) return ok(BUSY.passwd);
    if (ctx.user !== "root") return fail("passwd: must be suid to work properly");
    const { f, pos, bad } = IG.getopt(argv, "a:dlu");
    if (bad) return oddBusy("passwd", bad);
    const act = f.l || f.u || f.d;
    if (act && !pos.length) return fail(BUSY.passwd);
    const name = pos[0] ?? ctx.user;
    if (!has(h.users, name)) return fail(`passwd: unknown user ${name}`);
    if (!act) return { stdout: "", stderr: "", code: (yield* P.renewBusy(ctx, name)) ? 0 : 1 };
    const locked = P.field(h, name).startsWith("!");
    if (f.d) Object.assign(h.users[name], { password: "", locked: false });
    else if (f.l ? locked : !locked) return fail(`passwd: password for ${name} is already ${f.l ? "" : "un"}locked`);
    else lock(ctx, name, !!f.l);
    h.syncAccounts();
    ctx.err(`passwd: password for ${name} changed by ${ctx.user}\n`);
    return ok();
  }
  C.passwd = (argv, ctx) => (IG.isBusybox(ctx) ? busy : red(ctx) ? redHat : debian)(argv, ctx);

  /* ================================================================ chpasswd */
  const CHPASSWD = (rh) =>
    `Usage: chpasswd [options]\n\nOptions:\n${rows(32, [
      ["-c, --crypt-method METHOD", "the crypt method (one of NONE DES MD5 SHA256 SHA512)"],
      ["-e, --encrypted", "supplied passwords are encrypted"],
      ["-h, --help", "display this help message and exit"],
      ["-m, --md5", "encrypt the clear text password using", "the MD5 algorithm"],
      ["-R, --root CHROOT_DIR", "directory to chroot into"],
      rh
        ? ["-s, --sha-rounds", "number of rounds for the SHA, BCRYPT", "or YESCRYPT crypt algorithms"]
        : ["-s, --sha-rounds", "number of rounds for the SHA or BCRYPT", "crypt algorithms"],
    ])}\n`;
  const METHODS = { MD5: "1", SHA256: "5", SHA512: "6" };
  C.chpasswd = (argv, ctx) => {
    const h = ctx.host;
    const small = IG.isBusybox(ctx);
    if (small && argv.includes("--help")) return ok(BUSY.chpasswd);
    const { f, bad } = small
      ? IG.getopt(argv, "emc:R:")
      : IG.getopt(argv, "c:ehmR:s:", { "crypt-method": "c", encrypted: "e", help: "h", md5: "m", root: "R", "sha-rounds": "s" }); // prettier-ignore
    if (bad) return small ? oddBusy("chpasswd", bad) : fail(`chpasswd: ${bad}\n${CHPASSWD(red(ctx))}`, 2);
    if (f.h) return ok(CHPASSWD(red(ctx)));
    const root = ctx.user === "root";
    if (small && !root) return fail("chpasswd: must be suid to work properly");
    if (red(ctx) && !root) return fail("chpasswd: Permission denied.\nchpasswd: cannot lock /etc/passwd; try again later."); // prettier-ignore
    const { stdin: typed } = ctx; // it can be read only once
    if (!typed) return ok();
    const lines = typed.replace(/\n$/, "").split("\n");
    const how = f.m ? "1" : METHODS[String(f.c || "").toUpperCase()];
    let wrong = 0;
    const set = [];
    const put = ([name, word]) => {
      if (f.e || !how) P.set(ctx, name, word, !!f.e);
      else P.set(ctx, name, IG.crypt(word, IG.cryptSalt(how)), true);
    };
    for (const [i, line] of lines.entries()) {
      const at = line.indexOf(":");
      const name = line.slice(0, Math.max(at, 0));
      const word = line.slice(at + 1);
      if (at < 0) {
        wrong++;
        ctx.err(small ? "chpasswd: missing new password\n" : `chpasswd: line ${i + 1}: missing new password\n`);
      } else if (small) {
        if (!has(h.users, name)) return fail(`chpasswd: unknown user ${name}`);
        put([name, word]);
        ctx.err(`chpasswd: password for '${name}' changed\n`);
      } else if (red(ctx)) {
        if (has(h.users, name)) set.push([name, word]);
        else {
          wrong++;
          ctx.err(`chpasswd: line ${i + 1}: user '${name}' does not exist\n`);
        }
      } else if (!has(h.users, name) || !root || !word) {
        wrong++;
        if (!root && name === ctx.user) ctx.out(`Changing password for ${name}.\n`);
        else if (root && has(h.users, name)) ctx.err("No password has been supplied.\n".repeat(3));
        ctx.err(`chpasswd: (user ${name}) pam_chauthtok() failed, error:\n${TOKEN}\nchpasswd: (line ${i + 1}, user ${name}) password not changed\n`); // prettier-ignore
      } else put([name, word]);
      if (wrong && small) return fail("");
    }
    if (red(ctx) && wrong) return fail("chpasswd: error detected, changes ignored");
    set.forEach(put);
    return fail("", wrong ? 1 : 0);
  };

  /* ================================================================ chage */
  const CHAGE = `Usage: chage [options] LOGIN\n\nOptions:\n${rows(32, [
    ["-d, --lastday LAST_DAY", "set date of last password change to LAST_DAY"],
    ["-E, --expiredate EXPIRE_DATE", "set account expiration date to EXPIRE_DATE"],
    ["-h, --help", "display this help message and exit"],
    ["-i, --iso8601", "use YYYY-MM-DD when printing dates"],
    ["-I, --inactive INACTIVE", "set password inactive after expiration", "to INACTIVE"],
    ["-l, --list", "show account aging information"],
    ["-m, --mindays MIN_DAYS", "set minimum number of days before password", "change to MIN_DAYS"],
    ["-M, --maxdays MAX_DAYS", "set maximum number of days before password", "change to MAX_DAYS"],
    ["-R, --root CHROOT_DIR", "directory to chroot into"],
    ["-W, --warndays WARN_DAYS", "set expiration warning days to WARN_DAYS"],
  ])}\n`;
  const CHAGE_LONG = { lastday: "d", expiredate: "E", help: "h", iso8601: "i", inactive: "I", list: "l", mindays: "m", maxdays: "M", root: "R", warndays: "W" }; // prettier-ignore
  /** letter → [field, what is meant by -1] */
  const NUMBERS = { m: ["min", 0], M: ["max", 99999], W: ["warn", 7], I: ["inactive", ""] };
  C.chage = function* (argv, ctx) {
    const h = ctx.host;
    const usage = (why) => fail((why ? `chage: ${why}\n` : "") + CHAGE, 2);
    const { f, pos, bad } = IG.getopt(argv, "d:E:hiI:lm:M:R:W:", CHAGE_LONG);
    if (bad) return usage(bad);
    if (f.h) return ok(CHAGE);
    const next = {};
    for (const [k, field] of [
      ["d", "last"],
      ["E", "expire"],
    ])
      // prettier-ignore
      if (f[k] !== undefined) {
        next[field] = P.day(f[k]);
        if (Number.isNaN(next[field])) return usage(`invalid date '${f[k]}'`);
      }
    for (const [k, [field, none]] of Object.entries(NUMBERS))
      if (f[k] !== undefined) {
        if (!NUMBER.test(f[k]) || Number(f[k]) < -1) return usage(`invalid numeric argument '${f[k]}'`);
        next[field] = Number(f[k]) < 0 ? none : Number(f[k]);
      }
    if (pos.length !== 1) return usage();
    if (f.l && Object.keys(next).length) return usage('do not include "l" with other flags');
    const [name] = pos;
    if (ctx.user !== "root" && !f.l) return fail("chage: Permission denied.");
    if (!has(h.users, name)) return fail(`chage: user '${name}' does not exist in /etc/passwd`);
    if (ctx.user !== "root" && name !== ctx.user) return fail("chage: Permission denied.");
    const a = h.aging(name);
    if (f.l) return ok(ages(a, f.i ? "%F" : "%b %d, %Y"));
    if (Object.keys(next).length) {
      Object.assign(a, next);
      h.syncAccounts();
      return ok();
    }
    ctx.out(`Changing the aging information for ${name}\nEnter the new value, or press ENTER for the default\n\n`);
    const number = (field, none) => [a[field] === "" ? "-1" : String(a[field]), (t) => (NUMBER.test(t) && Number(t) >= -1 ? (Number(t) < 0 ? none : Number(t)) : NaN)]; // prettier-ignore
    const day = (field) => [a[field] === "" ? "-1" : IG.strftime("%F", a[field] * 86400e3), P.day];
    const asked = [
      ["min", "Minimum Password Age", number("min", 0)],
      ["max", "Maximum Password Age", number("max", 99999)],
      ["last", "Last Password Change (YYYY-MM-DD)", day("last")],
      ["warn", "Password Expiration Warning", number("warn", 7)],
      ["inactive", "Password Inactive", number("inactive", "")],
      ["expire", "Account Expiration Date (YYYY-MM-DD)", day("expire")],
    ];
    const typed = {};
    for (const [field, words, [now, read]] of asked) {
      const text = yield* ctx.ask(`\t${words} [${now}]: `);
      typed[field] = read(text ? text.trim() || now : now);
      if (Number.isNaN(typed[field])) return fail("chage: error changing fields");
    }
    Object.assign(a, typed);
    h.syncAccounts();
    return ok();
  };
  function ages(a, form) {
    const day = (n) => IG.strftime(form, n * 86400e3);
    const must = a.last === 0 ? "password must be changed" : "";
    const ends = a.max < 10000 && a.last !== "" ? a.last + a.max : null;
    return [
      `Last password change\t\t\t\t\t: ${must || (a.last === "" ? "never" : day(a.last))}`,
      `Password expires\t\t\t\t\t: ${must || (ends === null ? "never" : day(ends))}`,
      `Password inactive\t\t\t\t\t: ${must || (ends === null || a.inactive === "" ? "never" : day(ends + a.inactive))}`,
      `Account expires\t\t\t\t\t\t: ${a.expire === "" ? "never" : day(a.expire)}`,
      `Minimum number of days between password change\t\t: ${a.min}`,
      `Maximum number of days between password change\t\t: ${a.max}`,
      `Number of days of warning before password expires\t: ${a.warn}`,
    ].join("\n");
  }

  /* ================================================================ groups */
  const GPASSWD = (rh) =>
    `Usage: gpasswd [option] GROUP\n\nOptions:\n${rows(32, [
      ["-a, --add USER", "add USER to GROUP"],
      ["-d, --delete USER", "remove USER from GROUP"],
      ["-h, --help", "display this help message and exit"],
      ["-Q, --root CHROOT_DIR", "directory to chroot into"],
      [rh ? "-r, --delete-password" : "-r, --remove-password", "remove the GROUP's password"],
      ["-R, --restrict", "restrict access to GROUP to its members"],
      ["-M, --members USER,...", "set the list of members of GROUP"],
      ...(rh ? [] : [["    --extrausers", "use the extra users database"]]),
    ])}\n  -A, --administrators ADMIN,...\n${" ".repeat(32)}set the list of administrators for GROUP\nExcept for the -A and -M options, the options cannot be combined.`;
  C.gpasswd = function* (argv, ctx) {
    const h = ctx.host;
    const text = GPASSWD(red(ctx));
    const { f, pos, bad } = IG.getopt(argv, "a:A:d:hM:Q:rR", { add: "a", administrators: "A", delete: "d", help: "h", members: "M", root: "Q", "delete-password": "r", "remove-password": "r", restrict: "R", extrausers: "" }); // prettier-ignore
    if (bad) return fail(`gpasswd: ${bad}\n${text}`, 2);
    if (f.h) return ok(text);
    for (const name of [f.a, ...String(f.A || "").split(","), ...String(f.M || "").split(",")].filter(Boolean))
      if (!has(h.users, name)) return fail(`gpasswd: user '${name}' does not exist`, 3);
    if (
      ["a", "d", "r", "R"].filter((k) => f[k] !== undefined).length + (f.A !== undefined || f.M !== undefined ? 1 : 0) >
        1 ||
      pos.length !== 1
    )
      // prettier-ignore
      return fail(text, 2);
    const [name] = pos;
    if (!has(h.groups, name)) return fail(`gpasswd: group '${name}' does not exist in /etc/group`, 3);
    const g = h.groups[name];
    const root = ctx.user === "root";
    if (!root && (f.A !== undefined || f.M !== undefined || !(g.admins || []).includes(ctx.user)))
      return fail("gpasswd: Permission denied.");
    let said = "";
    if (f.a !== undefined) {
      g.members.add(f.a);
      said = `Adding user ${f.a} to group ${name}`;
    } else if (f.d !== undefined) {
      ctx.out(`Removing user ${f.d} from group ${name}\n`);
      if (!g.members.delete(f.d)) return fail(`gpasswd: user '${f.d}' is not a member of '${name}'`, 3);
    } else if (f.r) g.password = "";
    else if (f.R) g.password = "!";
    else if (f.A !== undefined || f.M !== undefined) {
      if (f.A !== undefined) g.admins = f.A.split(",").filter(Boolean);
      if (f.M !== undefined) g.members = new Set(f.M.split(",").filter(Boolean));
    } else {
      if (!ctx.io.stdin.tty || !ctx.io.fd[1].term) return fail("gpasswd: Not a tty");
      ctx.out(`Changing the password for group ${name}\n`);
      let word;
      for (let left = 3; ; left--) {
        if (!left) return fail("gpasswd: Try again later");
        word = (yield* ctx.ask("New Password: ", HIDDEN)) || "";
        const again = (yield* ctx.ask("Re-enter new password: ", HIDDEN)) || "";
        if (word === again) break;
        if (left > 1) ctx.out("They don't match; try again\n");
      }
      g.password = IG.crypt(word, IG.cryptSalt(red(ctx) ? "6" : "y"));
    }
    h.syncAccounts();
    return ok(said);
  };
  /* newgrp: a shell in which another group comes first; sg: one command in it */
  function* group(argv, ctx) {
    const { host: h, shell: sh, name } = ctx;
    const usage = name === "sg" ? "Usage: sg group [[-c] command]" : "Usage: newgrp [-] [group]";
    const words = argv.slice();
    const login = /^(-|-l)$/.test(words[0]) && !!words.shift();
    if (/^-/.test(words[0] || "") || (name === "sg" ? !words.length : words.length > 1)) return fail(usage);
    const into = words.shift() ?? h.primaryGroup(ctx.user);
    if (!has(h.groups, into)) return fail(`${name}: group '${into}' does not exist`);
    if (ctx.user !== "root" && !h.inGroup(ctx.user, into)) {
      const typed = yield* ctx.ask("Password: ", { hidden: true, tty: true });
      const set = h.groups[into].password || "";
      if (typeof typed !== "string" || !/^\$/.test(set) || IG.crypt(typed, set) !== set)
        return fail(red(ctx) && !set ? `${name}: failed to crypt password with previous salt: Invalid argument` : "Invalid password."); // prettier-ignore
    }
    if (name === "sg" && words.length) {
      const cmd = words[0] === "-c" ? words[1] : words[0];
      if (cmd === undefined) return fail(usage);
      return { stdout: "", stderr: "", code: yield* sh.as({ group: into }, null, ["sh", "-c", cmd], ctx.io) };
    }
    sh.open(ctx.user, { login, group: into, via: "newgrp" });
    return ok();
  }
  C.newgrp = group;
  C.sg = group;

  /* ================================================================ chsh and chfn */
  /** Somebody else than root has to know the own password. */
  function* known(ctx) {
    if (ctx.user === "root") return true;
    const typed = yield* ctx.ask("Password: ", HIDDEN);
    return P.right(ctx.host, ctx.user, typed);
  }
  const denied = (ctx) => fail(`${ctx.name}: PAM: Authentication failure\n${noneYet(ctx, ctx.user)}`.trimEnd());
  const CHSH = `Usage: chsh [options] [LOGIN]\n\nOptions:\n${rows(32, [
    ["-h, --help", "display this help message and exit"],
    ["-R, --root CHROOT_DIR", "directory to chroot into"],
    ["-s, --shell SHELL", "new login shell for the user account"],
  ])}\n`;
  const shells = (ctx) => (ctx.vfs.read("/etc/shells") || "").split("\n").filter((l) => l.startsWith("/"));
  const runs = (ctx, p) => ((ctx.vfs.node(p) || {}).mode & 0o111) > 0;
  C.chsh = (argv, ctx) => (red(ctx) ? redShell : shell)(argv, ctx);
  function* shell(argv, ctx) {
    const h = ctx.host;
    const { f, pos, bad } = IG.getopt(argv, "hR:s:", { help: "h", root: "R", shell: "s" });
    if (bad) return fail(`chsh: ${bad}\n${CHSH}`, 2);
    if (f.h) return ok(CHSH);
    if (pos.length > 1) return fail(CHSH, 2);
    const name = pos[0] ?? ctx.user;
    if (!has(h.users, name)) return fail(`chsh: user '${name}' does not exist`);
    const root = ctx.user === "root";
    if (!root && name !== ctx.user) return fail(`You may not change the shell for '${name}'.`);
    // pam_shells: whoever has a shell of their own making is asked, and refused whatever they type
    const odd = !shells(ctx).includes(h.users[ctx.user].shell);
    if (odd) yield* ctx.ask("Password: ", HIDDEN);
    if (odd || !(yield* known(ctx))) return denied(ctx);
    let to = f.s;
    if (to === undefined) {
      ctx.out(`Changing the login shell for ${name}\nEnter the new value, or press ENTER for the default\n`);
      to = (yield* ctx.ask(`\tLogin Shell [${h.users[name].shell}]: `)) || h.users[name].shell;
    }
    if (!root && (!shells(ctx).includes(to) || !runs(ctx, to))) return fail(`chsh: ${to} is an invalid shell`);
    if (!ctx.vfs.exists(to)) ctx.err(`chsh: Warning: ${to} does not exist\n`);
    else if (!runs(ctx, to)) ctx.err(`chsh: Warning: ${to} is not executable\n`);
    h.users[name].shell = to;
    h.syncAccounts();
    return ok();
  }
  const about = (name, what, list) =>
    `\nUsage:\n ${name} [options] [<username>]\n\n${what}\n\nOptions:\n${list}\n -v, --version`;
  const RED_CHSH = `${about("chsh", "Change your login shell.", " -s, --shell <shell>  specify login shell\n -l, --list-shells    print list of shells and exit\n\n -u, --help           display this help")}        display version\n\nFor more details see chsh(1).`;
  const RED_CHFN = `${about("chfn", "Change your finger information.", " -f, --full-name <full-name>  real name\n -o, --office <office>        office number\n -p, --office-phone <phone>   office phone number\n -h, --home-phone <phone>     home phone number\n\n -u, --help                   display this help")}                display version\n\nFor more details see chfn(1).`;
  function* redShell(argv, ctx) {
    const h = ctx.host;
    const { f, pos, bad } = IG.getopt(argv, "s:luv", { "shell": "s", "list-shells": "l", "help": "u", "version": "v" });
    if (bad) return fail(`chsh: ${bad}\nTry 'chsh --help' for more information.`);
    if (f.u) return ok(RED_CHSH);
    if (f.v) return ok("chsh from util-linux 2.37.4");
    if (f.l) return ok(shells(ctx).join("\n"));
    const name = pos[0] ?? ctx.user;
    if (!has(h.users, name)) return fail(`chsh: user "${name}" does not exist.`);
    if (ctx.user !== "root" && name !== ctx.user)
      return fail("chsh: running UID doesn't match UID of user we're altering, shell change denied: Permission denied");
    ctx.out(`Changing shell for ${name}.\n`);
    const old = h.users[name].shell;
    const to = f.s ?? ((yield* ctx.ask(`New shell [${old}]: `)) || undefined);
    if (to === undefined) return ok();
    if (!to.startsWith("/")) return fail("chsh: shell must be a full path name");
    if (!ctx.vfs.exists(to)) return fail(`chsh: "${to}" does not exist`);
    if (!runs(ctx, to)) return fail(`chsh: "${to}" is not executable`);
    if (!shells(ctx).includes(to)) {
      if (ctx.user !== "root") return fail(`chsh: "${to}" is not listed in /etc/shells.\nUse chsh -l to see list.`);
      ctx.err(`chsh: Warning: "${to}" is not listed in /etc/shells.\n`);
    }
    if (to === old) return ok("chsh: Shell not changed.");
    if (!(yield* known(ctx))) return denied(ctx);
    h.users[name].shell = to;
    h.syncAccounts();
    return ok("Shell changed.");
  }

  const CHFN = `Usage: chfn [options] [LOGIN]\n\nOptions:\n${rows(32, [
    ["-f, --full-name FULL_NAME", "change user's full name"],
    ["-h, --home-phone HOME_PHONE", "change user's home phone number"],
    ["-o, --other OTHER_INFO", "change user's other GECOS information"],
    ["-r, --room ROOM_NUMBER", "change user's room number"],
    ["-R, --root CHROOT_DIR", "directory to chroot into"],
    ["-u, --help", "display this help message and exit"],
    ["-w, --work-phone WORK_PHONE", "change user's office phone number"],
    ["    --extrausers", "Use the extra users database"],
  ])}\n`;
  /* The fields of the comment in /etc/passwd: name, room, phone at work, phone at home, and (Ubuntu) others. */
  const fieldsOf = (u) => {
    const all = String(u.gecos || "").split(",");
    return [0, 1, 2, 3].map((i) => all[i] || "").concat(all.slice(4).join(","));
  };
  function keep(ctx, name, fields) {
    const last = fields.map((x) => !!x).lastIndexOf(true);
    ctx.host.users[name].gecos = fields.slice(0, Math.max(4, last + 1)).join(",");
    ctx.host.syncAccounts();
  }
  C.chfn = (argv, ctx) => (red(ctx) ? redFinger : finger)(argv, ctx);
  function* finger(argv, ctx) {
    const h = ctx.host;
    const root = ctx.user === "root";
    const { f, pos, bad } = IG.getopt(argv, "f:h:o:r:R:uw:", { "full-name": "f", "home-phone": "h", other: "o", room: "r", root: "R", help: "u", "work-phone": "w", extrausers: "" }); // prettier-ignore
    if (bad) return fail(`chfn: ${bad}\n${CHFN}`, 2);
    if (f.u) return ok(CHFN);
    if (pos.length > 1) return fail(CHFN, 2);
    if (!root && (f.f !== undefined || f.o !== undefined)) return fail("chfn: Permission denied.");
    const name = pos[0] ?? ctx.user;
    if (!has(h.users, name)) return fail(`chfn: user '${name}' does not exist`);
    if (!root && name !== ctx.user) return fail("chfn: Permission denied.");
    if (!(yield* known(ctx))) return denied(ctx);
    const all = fieldsOf(h.users[name]);
    const given = [f.f, f.r, f.w, f.h, f.o];
    if (given.every((x) => x === undefined)) {
      ctx.out(`Changing the user information for ${name}\nEnter the new value, or press ENTER for the default\n`);
      for (const [i, words] of ["Full Name", "Room Number", "Work Phone", "Home Phone", "Other"].entries()) {
        if (!root && i === 0) ctx.out(`\t${words}: ${all[0]}\n`);
        if (!root && (i === 0 || i === 4)) continue;
        given[i] = (yield* ctx.ask(`\t${words} [${all[i]}]: `)) || undefined;
      }
    }
    for (const [i, what] of ["name", "room number", "work phone", "home phone", "other"].entries()) {
      if (given[i] === undefined) continue;
      if ((i === 4 ? /[:\n]/ : /[:,=\n]/).test(given[i])) return fail(`chfn: invalid ${what}: '${given[i]}'`);
      all[i] = given[i].trim();
    }
    keep(ctx, name, all);
    return ok();
  }
  function* redFinger(argv, ctx) {
    const h = ctx.host;
    const { f, pos, bad } = IG.getopt(argv, "f:o:p:h:uv", { "full-name": "f", office: "o", "office-phone": "p", "home-phone": "h", help: "u", version: "v" }); // prettier-ignore
    if (bad) return fail(`chfn: ${bad}\nTry 'chfn --help' for more information.`);
    if (f.u) return ok(RED_CHFN);
    if (f.v) return ok("chfn from util-linux 2.37.4");
    for (const text of [f.f, f.o, f.p, f.h])
      if (text !== undefined && /[:,=]/.test(text)) return fail(`chfn: ${text}: has illegal characters`);
    if (ctx.user !== "root") return fail("chfn: /etc/login.defs: CHFN_RESTRICT does not allow any changes");
    const name = pos[0] ?? ctx.user;
    if (!has(h.users, name)) return fail(`chfn: user "${name}" does not exist.`);
    ctx.out(`Changing finger information for ${name}.\n`);
    const all = fieldsOf(h.users[name]);
    const given = [f.f, f.o, f.p, f.h];
    if (given.every((x) => x === undefined)) {
      for (const [i, words] of ["Name", "Office", "Office Phone", "Home Phone"].entries()) {
        const typed = yield* ctx.ask(`${words} [${all[i]}]: `);
        if (typeof typed !== "string") return fail("chfn: Aborted.");
        given[i] = typed || undefined;
      }
      ctx.out("\n");
    }
    given.forEach((x, i) => {
      if (x !== undefined) all[i] = x;
    });
    keep(ctx, name, all);
    return ok("\nFinger information changed.");
  }
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
