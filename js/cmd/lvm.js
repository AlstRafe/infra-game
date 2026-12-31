/* LVM: what a physical volume (PV), a volume group (VG) and a logical volume (LV) are, what all its commands share
 * (options, questions, names, backups), and the commands that change PVs and VGs.
 * LVs: lvmvolumes.js, lists: lvmreports.js, --help: lvmhelp.js.
 * Texts, numbers and their order were compared with lvm2 2.03.11 on Ubuntu 22.04 and 2.03.33 on RHEL 9. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const C = (IG.commands = IG.commands || {});
  const K = IG.storageKit;
  const { st, vols, findVol, lvmId, PROTECTED, rootUse, root, SIGN } = K;
  const MiB = 1048576;
  const rhel = (h) => h.os === "rhel";
  const now = (h) => (h.world ? h.world.now() : 0);
  const sum = (list, f) => list.reduce((a, x) => a + f(x), 0);
  const newLvmId = (h, tag) => lvmId(`${h.name}${tag}${st(h).seq++}:${now(h)}`);

  /* ---------------------------------------------------------------- sizes */
  const LONG = { E: " EB", P: " PB", T: " TB", G: " GB", M: " MB", K: " kB", e: " EiB", p: " PiB", t: " TiB", g: " GiB", m: " MiB", k: " KiB", b: " B", B: " B ", U: " Un", S: " Se" }; // prettier-ignore
  const even = (x) => (Math.abs(x % 1) === 0.5 ? 2 * Math.round(x / 2) : Math.round(x)); // 0.125 is printed as 0.12
  const FACTOR = (unit) =>
    ({ b: 1, B: 1, s: 512, S: 512 })[unit] ||
    (/[A-Z]/.test(unit) ? 1000 ** ("KMGTPE".indexOf(unit) + 1) : 1024 ** ("kmgtpe".indexOf(unit) + 1));
  /** A size in the words of LVM. unit: r (<1.00g), h (1.00g), H, k, m, g, M, G … or U with a factor; long: " GiB" */
  function sized(bytes, { unit = "r", factor = 0, suffix = true } = {}, long = false) {
    const human = /^[hr]$/i.test(unit);
    const own = /^[bs]$/.test(unit) ? unit.toUpperCase() : unit;
    if (!bytes) return "0" + (!suffix ? "" : human ? (long ? "   " : " ") : long ? LONG[own] : own);
    if (!human) {
      const x = bytes / (factor || FACTOR(unit));
      const text = /[BS]/.test(own) ? String(even(x)) : (even(x * 100) / 100).toFixed(2);
      return text + (suffix ? (long ? LONG[own] : own) : "");
    }
    const thousands = /[HR]/.test(unit);
    const letters = thousands ? "EPTGMKB" : "eptgmkb";
    const step = thousands ? 1000 : 1024;
    let i = 0;
    let size = step ** 6;
    for (; i < 6 && bytes < size; i++) size /= step;
    if (i === 6) return bytes + (long ? LONG[letters[6]] : letters[6]);
    const d = (100 * bytes) / size;
    const less = /r/i.test(unit) && Math.floor(d) !== even(d);
    return (less ? "<" : "") + (even(d) / 100).toFixed(2) + (long ? LONG[letters[i]] : letters[i]);
  }
  /** 1G, +500M, 1.5g, 2048s → { sign, mib }, or { bad: why } */
  function sizeArg(text, unit = "m") {
    const [, sign, rest] = /^([+-]?)([^]*)$/.exec(text);
    if (/^[+-]/.test(rest)) return { bad: "Multiple sign symbols detected." };
    if (!/^[\d.]/.test(rest)) return { bad: "Size requires number argument." };
    const [, number, end] = /^(\d*\.?\d*)([^]*)$/.exec(rest);
    const letter = (end[0] || unit).toLowerCase();
    if (!"kmgtpebs".includes(letter)) return { bad: "Can't parse size argument." };
    let sectors = Number(number);
    if (letter === "b") {
      const over = Math.floor(sectors) % 512;
      if (over) {
        const low = Math.floor(sectors) - over;
        return { bad: `Size is not a multiple of 512. Try using ${low} or ${low + 512}.` };
      }
      sectors /= 512;
    } else if (letter !== "s") sectors *= 2 * 1024 ** "kmgtpe".indexOf(letter);
    return { sign, mib: Math.floor(sectors) / 2048 };
  }
  /** 100, +50%FREE → { sign, n, of: "VG" | "FREE" | "LV" | "PVS" | "ORIGIN" | "" }, or { bad } */
  function extentsArg(text) {
    const m = /^([+-]?)(\d+)(?:%([^]*))?$/.exec(text);
    if (!m) return { bad: "" };
    const of = { v: "VG", vg: "VG", l: "LV", lv: "LV", p: "PVS", pv: "PVS", pvs: "PVS", f: "FREE", fr: "FREE", free: "FREE", o: "ORIGIN", or: "ORIGIN", origin: "ORIGIN" }; // prettier-ignore
    if (m[3] !== undefined && !of[m[3].toLowerCase()]) return { bad: `Specified %${m[3]} is unknown.` };
    return { sign: m[1], n: Number(m[2]), of: m[3] === undefined ? "" : of[m[3].toLowerCase()] };
  }

  /* ---------------------------------------------------------------- what the recorded help says about a command */
  const tables = {};
  const OPTION = /^(?:(-\w)\|)?--([\w-]+)(?: (.+))?$/;
  /** [ PV ... ]: arguments that may be left out */
  const MORE = (l) => (/^\t\[ (?!COMMON_OPTIONS)([A-Z][^\]]*) \]$/.exec(l) || [])[1];
  /** Those that stand alone in the first line of a form */
  const FLAG = /--(all|columns|colon|refresh|resync|removemissing|snapshot|thin|merge|mergesnapshot|mergethin|mergemirrors|splitsnapshot|splitcache|uncache|repair|swapmetadata|startpoll|lockstart|lockstop|usepolicies|abort|list|updatemetadata|vdo|cache|check|update|trackchanges|listlvs|listvg)$/; // prettier-ignore
  /** { title, body (paragraphs), forms: [{ about, usage, must, any, may, args, more, hidden }], short, long, takes } */
  function tableOf(h, name) {
    const id = `${h.os}/${name}`;
    if (tables[id]) return tables[id];
    const [here, there] = rhel(h) ? [">", "<"] : ["<", ">"];
    const mine = (text) =>
      text
        .split("\n")
        .filter((l) => l[0] !== there)
        .map((l) => (l[0] === here ? l.slice(1) : l));
    const [title, ...rest] = mine(IG.lvmHelp.commands[name]).join("\n").split(/\n\n/);
    /** @type {any} */
    const t = { title, body: rest, forms: [], short: "", long: {}, takes: {} };
    const option = (text) => {
      const m = OPTION.exec(text);
      if (!m) return null;
      const key = m[1] ? m[1][1] : m[2];
      if (!t.takes[key]) {
        if (m[1]) t.short += key + (m[3] ? ":" : "");
        t.long[m[2]] = m[1] ? key : m[3] ? ":" : "";
        t.takes[key] = { name: m[2], short: m[1] ? key : "", value: m[3] || "" };
      }
      return { key, value: m[3] || "" };
    };
    const own = new RegExp(`^  ${name}( |$)`);
    let common = [];
    for (const p of rest) {
      const lines = p.replace(/^\+/, "").split("\n");
      const at = lines.findIndex((l) => own.test(l));
      const options = lines.map(option).filter(Boolean);
      if (/^ {2}Common options/.test(lines[0])) common = options;
      else if (at < 0) {
        const form = t.forms[t.forms.length - 1];
        form.may.push(...options);
        form.more.push(...lines.map(MORE).filter(Boolean));
      } else {
        const form = { about: lines.slice(0, at), usage: lines[at], must: [], any: [], may: options, args: [], more: [], hidden: p[0] === "+" }; // prettier-ignore
        t.forms.push(form);
        const words = lines[at].trim().split(/\s+/).slice(1);
        while (words.length) {
          const word = words.shift();
          if (word[0] !== "-") form.args.push(word);
          else form.must.push(option(FLAG.test(word) ? word : `${word} ${words.shift()}`));
        }
        for (const l of lines.slice(at + 1)) {
          const words2 = /^\t ([A-Z].*)$/.exec(l); // after a list in parentheses
          if (words2) form.args.push(...words2[1].split(/\s+/));
          if (MORE(l)) form.more.push(MORE(l));
          const kind = /^\t\[ --type (\S+) \] \(implied\)$/.exec(l);
          if (kind) form.may.push({ key: "type", value: kind[1] });
          const one = /^\t(?:\( | {2})\s*(.+?)(?:,| \))$/.exec(l);
          if (one && OPTION.test(one[1])) form.any.push(option(one[1]));
        }
      }
    }
    for (const l of mine(`${IG.lvmHelp.common}${rhel(h) ? `\n${IG.lvmHelp.commonRhel}` : ""}`)) {
      const o = option(l);
      if (o) common.push(o);
    }
    for (const form of t.forms) form.may.push(...common);
    if (t.takes.a && t.takes.a.name === "activate") t.long.available = "a";
    if (t.takes.x && t.takes.x.name === "resizeable") t.long.resizable = "x";
    return (tables[id] = t);
  }
  /** The text of --help and --longhelp */
  function helpText(h, name, all) {
    const t = tableOf(h, name);
    const shown = (l) => (OPTION.test(l) ? `\t[ ${l.startsWith("--") ? "   " : ""}${l} ]` : l);
    const say = (text) => text.split("\n").map(shown).join("\n");
    const { common, commonRhel, special, variables, variablesUbuntu } = IG.lvmHelp;
    const parts = [`  ${name} - ${t.title}`]
      .concat(
        t.body.filter((p) => all || p[0] !== "+").map((p) => say(p.replace(/^\+/, ""))),
        say(common) + (rhel(h) ? `\n${say(commonRhel)}` : ""),
      )
      .concat(
        all && /^lv(extend|reduce|resize)$/.test(name) ? special.replace(/\t/g, rhel(h) ? "\t" : "        ") : [],
      );
    if (!all) return `${parts.join("\n\n")}\n\n  Use --longhelp to show all options and advanced commands.\n`;
    return `${parts.concat(rhel(h) ? variables : variablesUbuntu).join("\n\n")}\n\n`;
  }

  /* ---------------------------------------------------------------- a command and what is given to it */
  const SIZED = /^\[?([+|-]*)\]?Size(?:\[(\w)\|UNIT\])?$/;
  /** The kinds of volumes that LVM knows, without linear and striped */
  const SEGTYPES = "zero error snapshot mirror raid0 raid0_meta raid1 raid10 raid10_near raid4 raid5 raid5_n raid5_la raid5_ls raid5_ra raid5_rs raid6 raid6_n_6 raid6_nc raid6_nr raid6_zr raid6_ls_6 raid6_rs_6 raid6_la_6 raid6_ra_6 thin-pool thin cache-pool cache vdo vdo-pool writecache integrity".split(" "); // prettier-ignore
  const ALLOC = ["contiguous", "cling", "cling_by_tags", "normal", "anywhere", "inherit"];
  /** The value of an option, or { bad: why } */
  function valueOf(type, text) {
    const wrong = { bad: "" };
    const size = SIZED.exec(type);
    if (size || /Number\[PERCENT\]$/.test(type)) {
      const v = size ? sizeArg(text, size[2]) : extentsArg(text);
      const word = size ? "Size" : "Extents";
      const signs = /^\[(.*?)\]/.exec(type);
      if (v.bad === undefined && v.sign === "-" && !(signs && /-/.test(signs[1])))
        return { bad: `${word} may not be negative.` };
      if (v.bad === undefined && v.sign === "+" && signs && signs[1] === "-")
        return { bad: `${word} may not be positive.` };
      return v;
    }
    if (type === "y|n") return /^[yn]$/.test(text) ? text === "y" : wrong;
    if (type === "y|n|ay") return /^(y|n|ay|aay|ey|en|ly|ln)$/.test(text) ? text : wrong;
    if (type === "rw|r") return /^(r|rw)$/.test(text) ? text : wrong;
    if (type === "Number") return /^\+?\d+$/.test(text) ? Number(text) : wrong;
    if (type === "Tag") return /^@?[\w+.\-/=!:#&]{1,1024}$/.test(text) ? text.replace(/^@/, "") : wrong;
    if (type === "auto|none|Number") return /^(auto|none|\d+)$/.test(text) ? text : wrong;
    if (/^contiguous\|/.test(type)) return ALLOC.includes(text) ? text : wrong;
    if (/^basic\|json/.test(type)) return type.split("|").includes(text) ? text : wrong;
    return text;
  }

  class Run {
    constructor(ctx, name, got, line) {
      this.ctx = ctx;
      this.h = ctx.host;
      this.s = st(ctx.host);
      this.name = name;
      this.line = line;
      this.rhel = rhel(ctx.host);
      this.f = got.f || {}; // the options as they were typed
      this.v = {}; // and what their values mean
      this.pos = got.pos || [];
      this.said = got.said || [];
      this.code = 0;
      this.mute = this.f.q > 1;
      this.test = !!this.f.t;
      this.stopped = false;
      this.before = {}; // the VGs that it changes: their archives are written
      this.held = {}; // … or wait for the change to succeed (RHEL)
      /** @type {Map<string, () => void>} */
      this.later = new Map(); // the backups that RHEL writes when all is done
    }
    /** What it has done */
    say(text) {
      if (!this.mute) this.ctx.out(`  ${text}\n`);
    }
    print(text) {
      this.ctx.out(`  ${text}\n`);
    }
    /** What is wrong */
    no(text, code = 5) {
      this.ctx.err(`  ${text}\n`);
      this.code = Math.max(this.code, code);
      return null;
    }
    warn(text) {
      this.ctx.err(`  ${text}\n`);
    }
    /** With -v */
    detail(text) {
      if (this.f.v && !this.f.q) this.ctx.err(`  ${text}\n`);
    }
    usage(text) {
      this.no(text, 3);
      return this.no(`Run \`${this.name} --help' for more information.`, 3);
    }
    hint(text) {
      this.ctx.err(`${text}\n`);
      this.code = Math.max(this.code, 5);
      return null;
    }
    /** A question: true for yes. Ctrl+C and Ctrl+D mean no. */
    *ask(text, { always = false } = {}) {
      const { ctx } = this;
      if (this.f.y && !always) return true;
      if (this.mute || this.stopped) return false;
      for (;;) {
        const typed = yield* ctx.ask(text, { to: 2, again: true });
        if (typed === null || typed === undefined) {
          this.stopped = typed === null && ctx.shell.tty.stopped;
          ctx.err(this.stopped ? "  Interrupted...\n" : "[n]\n");
          return false;
        }
        const m = /^\s*(y|ye|yes|n|no)\s*$/i.exec(typed);
        if (m) return /^y/i.test(m[1]);
        this.warn(`WARNING: Invalid input '${typed.length >= 8 ? `${typed.slice(0, 8)}...` : typed}'.`);
      }
    }
    /** The backups that RHEL writes when it is through with a VG */
    finish() {
      for (const write of this.later.values()) write();
      this.later.clear();
    }
    /** Runs another command (fsck, resize2fs): its exit code */
    *call(...argv) {
      return yield* this.ctx.shell.invoking(argv, this.ctx.io);
    }
  }
  /** Finds the form of a command that fits what was typed, as LVM does; says what is wrong otherwise. */
  function formOf(run) {
    const { h, name, f, pos } = run;
    const { forms, takes } = tableOf(h, name);
    const has = (o) =>
      o.key === "L" && f.l !== undefined && /^lv(create|extend|reduce|resize)$/.test(name)
        ? true
        : f[o.key] !== undefined && (o.key !== "type" || !o.value || o.value.split("|").includes(f.type) || (o.value === "raid" && /^raid/.test(f.type))); // prettier-ignore
    const given = Object.keys(f).filter((k) => takes[k] && k !== "l" && k !== "q" && k !== "v");
    let best = null;
    let close = null;
    for (const form of forms) {
      if (f.type !== undefined && !form.must.concat(form.may).some((o) => o.key === "type" && has(o))) continue;
      if (name === "lvconvert" && form.usage === "  lvconvert LV" && given.length) continue;
      const must = form.must.filter(has).length;
      const kind = form.must.some((o) => o.key === "type" && has(o)) ? 1 : 0;
      const args = form.args.filter((a) => a !== "...");
      const there = args.filter((a, i) => pos[i] !== undefined || (/Select/.test(a) && f.S !== undefined) || (name === "lvcreate" && !i && a === "VG" && /\//.test(f.n || ""))); // prettier-ignore
      const missing = form.must.length - must + args.length - there.length + (form.any.length && !form.any.some(has) ? 1 : 0); // prettier-ignore
      if (missing) {
        if ((kind && !(close && close.kind)) || (kind === (close ? close.kind : 0) && must > (close ? close.must : 0)))
          close = { form, must, kind };
        continue;
      }
      const all = form.must.concat(form.any, form.may);
      const extra = given.filter((k) => !all.some((o) => o.key === k && (k !== "type" || has(o))));
      const need = must + there.length + (form.must.length || args.length ? 1 : 0) || 1;
      const better =
        !best || (need > best.need && !extra.length) || extra.length < best.extra.length || kind > best.kind;
      if (better) best = { form, need, kind, extra };
    }
    if (!best) {
      run.no(`No command with matching syntax recognised.  Run '${name} --help' for more information.`, 3);
      const near = forms.length === 1 ? { form: forms[0] } : close && close.must ? close : null;
      if (!near) return null;
      run.warn(forms.length === 1 ? "Correct command syntax is:" : "Nearest similar command has syntax:");
      const { form } = near;
      run.ctx.err([form.usage, ...form.about, "", ""].join("\n"));
      return null;
    }
    for (const k of best.extra)
      run.no(`Command does not accept option: --${takes[k].name}${f[k] === true || typeof f[k] === "number" ? "" : ` ${f[k]}`}.`, 3); // prettier-ignore
    if (best.extra.length) return null;
    const { args, more } = best.form;
    if (!args.includes("...") && !more.some((m) => /\.\.\.$/.test(m))) {
      const n = args.length + more.length;
      if (pos.length > n) return run.no(`Command does not accept argument: ${pos[n]}.`, 3);
    }
    return best.form;
  }
  const VERSION = (h) =>
    rhel(h)
      ? ["2.03.33(2)-RHEL9 (2026-06-04)", "1.02.207-RHEL9 (2026-06-04)", "4.50.0"]
      : ["2.03.11(2) (2021-01-08)", "1.02.175 (2021-01-08)", "4.45.0"];
  const MANY = /^(addtag|deltag|S|o|O|d|v|q|f|t|configreport)$/; // may stand twice

  /** Makes a command. body(run, form) does the work, a generator where it asks; changes: it writes metadata, which -t
   *  only tries. */
  function define(name, body, { user = null, changes = true } = {}) {
    C[name] = function* (argv, ctx) {
      const h = ctx.host;
      const t = tableOf(h, name);
      if (!root(ctx)) ctx.err("  WARNING: Running as a non-root user. Functionality may be unavailable.\n");
      const wrong = (...lines) => {
        ctx.err(`${lines.concat("  Error during parsing of command line.").join("\n")}\n`);
        return 3;
      };
      const got = IG.getopt(argv, t.short, t.long);
      if (got.bad) return wrong(`${name}: ${got.bad}`);
      const run = new Run(ctx, name, got, [name, ...argv].join(" "));
      const seen = new Set();
      for (const [key, value] of got.said) {
        const { name: long, short, value: type } = t.takes[key];
        if (seen.has(key) && !MANY.test(key))
          return wrong(`  Option ${short ? `-${short}/` : ""}--${long} may not be repeated.`);
        seen.add(key);
        if (!type) continue;
        const v = valueOf(type, String(value));
        if (key === "type" && /^lv(create|convert|extend|resize)$/.test(name))
          if (![...SEGTYPES, "linear", "striped", "raid"].includes(value))
            return wrong(`  WARNING: Unrecognised segment type ${value}`, `  Invalid argument for --type: ${value}`);
        if (v && typeof v === "object" && v.bad !== undefined)
          return wrong(...(v.bad ? [`  ${v.bad}`] : []), `  Invalid argument for --${long}: ${value}`);
        if (/^(addtag|deltag|S|o|O)$/.test(key)) (run.v[key] = run.v[key] || []).push(v);
        else run.v[key] = v;
      }
      const { f } = run;
      if (f.h || f.longhelp) return (ctx.out(helpText(h, name, !!f.longhelp)), 0);
      if (f.version) return (ctx.out(versionText(h)), 0);
      const form = formOf(run);
      if (!form) return run.code;
      if (!root(ctx))
        return (user ? user(run) : run.no("/run/lock/lvm/P_global:aux: open failed: Permission denied"), 5);
      settle(h);
      const { s } = run;
      const real = { vgs: s.vgs, pvs: s.pvs, left: s.left };
      if (run.test && changes) {
        run.warn("TEST MODE: Metadata will NOT be updated and volumes will not be (de)activated.");
        const like = (x) => (Array.isArray(x) ? x.map(like) : x && typeof x === "object" ? Object.assign({}, x) : x);
        s.pvs = Object.fromEntries(Object.entries(s.pvs).map(([k, p]) => [k, like(p)]));
        s.vgs = Object.fromEntries(
          Object.entries(s.vgs).map(([k, g]) => [
            k,
            { ...g, tags: like(g.tags), pvs: like(g.pvs), lvs: g.lvs.map((lv) => ({ ...lv, seg: like(lv.seg) })) },
          ]),
        );
        s.left = like(s.left || []);
      }
      try {
        const work = body(run, form);
        const code = work && typeof work === "object" ? yield* work : work;
        if (typeof code === "number") run.code = Math.max(run.code, code);
        run.finish();
      } finally {
        if (run.test && changes) Object.assign(s, real);
        else if (changes) K.nodes(h);
      }
      if (run.stopped) ctx.err("  Interrupted...\n");
      return run.code;
    };
  }
  const versionText = (h) => {
    const [lvm, lib, driver] = VERSION(h);
    const built = rhel(h)
      ? "./configure --build=x86_64-redhat-linux-gnu --host=x86_64-redhat-linux-gnu --program-prefix= --disable-dependency-tracking --prefix=/usr --exec-prefix=/usr --bindir=/usr/bin --sbindir=/usr/sbin --sysconfdir=/etc --datadir=/usr/share --includedir=/usr/include --libdir=/usr/lib64 --libexecdir=/usr/libexec --localstatedir=/var --sharedstatedir=/var/lib --mandir=/usr/share/man --infodir=/usr/share/info --with-default-dm-run-dir=/run --with-default-run-dir=/run/lvm --with-default-pid-dir=/run --with-default-locking-dir=/run/lock/lvm --with-usrlibdir=/usr/lib64 --enable-fsadm --enable-write_install --with-user= --with-group= --with-device-uid=0 --with-device-gid=6 --with-device-mode=0660 --enable-pkgconfig --enable-cmdlib --enable-dmeventd --enable-blkid_wiping --with-udevdir=/usr/lib/udev/rules.d --enable-udev_sync --with-thin=internal --with-cache=internal --enable-lvmpolld --enable-lvmlockd-dlm --enable-lvmlockd-dlmcontrol --enable-lvmlockd-sanlock --enable-dbus-service --enable-notify-dbus --enable-dmfilemapd --with-writecache=internal --with-vdo=internal --with-vdo-format=/usr/bin/vdoformat --with-integrity=internal --with-default-use-devices-file=1 --disable-silent-rules --enable-app-machineid --enable-editline --disable-readline"
      : "./configure --build=x86_64-linux-gnu --prefix=/usr --includedir=${prefix}/include --mandir=${prefix}/share/man --infodir=${prefix}/share/info --sysconfdir=/etc --localstatedir=/var --disable-option-checking --disable-silent-rules --libdir=${prefix}/lib/x86_64-linux-gnu --runstatedir=/run --disable-maintainer-mode --disable-dependency-tracking --libdir=/lib/x86_64-linux-gnu --sbindir=/sbin --with-usrlibdir=/usr/lib/x86_64-linux-gnu --with-optimisation=-O2 --with-cache=internal --with-device-uid=0 --with-device-gid=6 --with-device-mode=0660 --with-default-pid-dir=/run --with-default-run-dir=/run/lvm --with-default-locking-dir=/run/lock/lvm --with-thin=internal --with-thin-check=/usr/sbin/thin_check --with-thin-dump=/usr/sbin/thin_dump --with-thin-repair=/usr/sbin/thin_repair --with-udev-prefix=/ --enable-applib --enable-blkid_wiping --enable-cmdlib --enable-dmeventd --enable-editline --enable-lvmlockd-dlm --enable-lvmlockd-sanlock --enable-lvmpolld --enable-notify-dbus --enable-pkgconfig --enable-udev_rules --enable-udev_sync --disable-readline";
    return `  LVM version:     ${lvm}\n  Library version: ${lib}\n  Driver version:  ${driver}\n  Configuration:   ${built}\n`;
  };

  /* ---------------------------------------------------------------- volume groups and what is in them */
  /* st(h).pvs[device] = { uuid, vg, mib }: the label on a device. st(h).vgs[name] = { uuid, pe (MiB), seq, pvs, lvs, … }:
   * pvs = [{ uuid, dev, mib, fixed, tags }] as the metadata knows them, lvs = [{ name, seg: [{ pv, pe, n }], … }].
   * Names and IDs instead of pointers: the lab copies its hosts (rewind, -t). */
  /** The device that carries a PV of a VG now; null when it is gone or its label was wiped. */
  function seat(h, p) {
    const { pvs } = st(h);
    if (pvs[p.dev] && pvs[p.dev].uuid === p.uuid) return p.dev;
    const dev = Object.keys(pvs).find((d) => pvs[d].uuid === p.uuid);
    if (dev) p.dev = dev;
    return dev || null;
  }
  const extents = (lv) => sum(lv.seg, (x) => x.n);
  /** Everything that can carry a PV, in the order in which LVM meets it */
  const devices = (h) => [
    ...Object.keys(st(h).pvs).filter((d) => st(h).pvs[d].sys),
    ...vols(h).filter((v) => v.kind !== "lvm").map((v) => v.dev), // prettier-ignore
  ];
  /** The numbers of a VG: extents of its PVs, which are free, and what lies where */
  function vgInfo(h, name) {
    const g = st(h).vgs[name];
    const pvs = g.pvs.map((p) => {
      const taken = [];
      for (const lv of g.lvs) {
        let le = 0;
        for (const x of lv.seg) {
          if (x.pv === p.uuid) taken.push({ lv, pe: x.pe, n: x.n, le });
          le += x.n;
        }
      }
      taken.sort((a, b) => a.pe - b.pe);
      const total = p.count ?? Math.max(0, Math.floor((p.mib - 1) / g.pe + 1e-9)); // count: vgchange -s has set it
      const gaps = [];
      let at = 0;
      for (const t of taken) {
        if (t.pe > at) gaps.push({ pe: at, n: t.pe - at });
        at = t.pe + t.n;
      }
      if (at < total) gaps.push({ pe: at, n: total - at });
      const used = sum(taken, (t) => t.n);
      return { p, dev: seat(h, p), total, used, free: total - used, taken, gaps };
    });
    const total = sum(pvs, (x) => x.total);
    const used = sum(pvs, (x) => x.used);
    return {
      name,
      g,
      pvs,
      total,
      used,
      free: total - used,
      /** The volumes that have a piece on a device */
      onPv: (dev) => [...new Set(pvs.filter((x) => x.dev === dev).flatMap((x) => x.taken.map((t) => t.lv)))],
    };
  }
  /** The VGs that LVM finds */
  const groups = (h) => Object.keys(st(h).vgs).filter((n) => !st(h).vgs[n].gone);
  /** … in the order in which the scans report them: the one that is met last comes first */
  function scanned(h) {
    const order = devices(h);
    const first = (n) =>
      Math.min(
        ...st(h)
          .vgs[n].pvs.map((p) => order.indexOf(seat(h, p)))
          .filter((i) => i >= 0),
      );
    return groups(h).sort((a, b) => first(b) - first(a));
  }
  /** Where the data of a volume begins: [device, MiB from its beginning] */
  const begins = (g, seg) => [g.pvs.find((p) => p.uuid === seg.pv).dev, 1 + seg.pe * g.pe];
  /** What a volume held stays on the disk: the next one that begins at the same place finds it. */
  function leave(h, g, lv) {
    const s = st(h);
    if (!lv.seg.length) return;
    const [dev, at] = begins(g, lv.seg[0]);
    s.left = (s.left || []).filter((x) => x.dev !== dev || x.at !== at);
    if (lv.fs && !lv.of) s.left.push({ dev, at, sign: Object.fromEntries(SIGN.map((k) => [k, lv[k] ?? null])) });
  }
  /** What was left at the place where a volume begins; it is no longer listed then. */
  function found(h, g, lv) {
    const s = st(h);
    const [dev, at] = begins(g, lv.seg[0]);
    const hit = (s.left || []).find((x) => x.dev === dev && x.at === at);
    if (hit) s.left = s.left.filter((x) => x !== hit);
    return hit ? hit.sign : null;
  }
  /** A VG is gone with the last label of its disks. Its running volumes stay until they are stopped or the host boots. */
  function settle(h) {
    const { vgs } = st(h);
    for (const [name, g] of Object.entries(vgs)) {
      if (g.sys || g.pvs.some((p) => seat(h, p))) continue;
      if (g.lvs.some((lv) => !lv.off)) g.gone = true;
      else {
        for (const lv of g.lvs) leave(h, g, lv);
        delete vgs[name];
      }
    }
  }
  const joined = (seg) =>
    seg.reduce((a, x) => {
      const last = a[a.length - 1];
      if (last && last.pv === x.pv && last.pe + last.n === x.pe) last.n += x.n;
      else a.push({ ...x });
      return a;
    }, []);
  /** Room for n more extents of a volume: [{ pv, pe, n }], or null. on: only there (PV → [[first, last] …]) */
  function allocate(info, n, { on = null, seg = [], alloc = "normal", but = null } = {}) {
    const clip = (gap, ranges) =>
      ranges
        .map(([a, b]) => ({ pe: Math.max(a, gap.pe), end: Math.min(b + 1, gap.pe + gap.n) }))
        .filter((x) => x.end > x.pe)
        .map((x) => ({ pe: x.pe, n: x.end - x.pe }));
    const open = info.pvs
      .filter((x) => x.dev && !x.p.fixed && (!on || on.has(x.p.uuid)) && x.p.uuid !== but)
      .map((x) => ({ pv: x.p.uuid, gaps: x.gaps.flatMap((gap) => (on ? clip(gap, on.get(x.p.uuid)) : [{ ...gap }])) }));
    const got = [];
    const used = new Set(seg.map((x) => x.pv));
    let rest = n;
    const cut = (pv, gap) => {
      const k = Math.min(rest, gap.n);
      got.push({ pv, pe: gap.pe, n: k });
      Object.assign(gap, { pe: gap.pe + k, n: gap.n - k });
      rest -= k;
      used.add(pv);
    };
    const last = seg[seg.length - 1];
    if (last) {
      const own = open.find((x) => x.pv === last.pv);
      const next = own && own.gaps.find((gap) => gap.pe === last.pe + last.n);
      if (next) cut(last.pv, next);
    }
    while (rest) {
      const tops = open
        .map((x) => ({ pv: x.pv, gap: x.gaps.reduce((a, b) => (b.n > a.n ? b : a), { pe: 0, n: 0 }) }))
        .filter((x) => x.gap.n);
      const near = tops.filter((x) => used.has(x.pv));
      const from = near.length ? near : tops;
      if (!from.length || (alloc === "contiguous" && (last || got.length))) return null;
      const top = from.reduce((a, b) => (Math.min(rest, b.gap.n) > Math.min(rest, a.gap.n) ? b : a));
      if (alloc === "contiguous" && top.gap.n < rest) return null;
      cut(top.pv, top.gap);
    }
    return joined(got);
  }
  /** Gives a volume the pieces it has from now on. */
  function lay(g, lv, seg) {
    lv.seg = joined(seg);
    lv.mib = extents(lv) * g.pe;
  }
  /** Takes extents from the end of a volume. */
  function shorten(g, lv, n) {
    const seg = lv.seg.map((x) => ({ ...x }));
    for (let over = extents(lv) - n; over > 0;) {
      const last = seg[seg.length - 1];
      const k = Math.min(over, last.n);
      last.n -= k;
      over -= k;
      if (!last.n) seg.pop();
    }
    lay(g, lv, seg);
  }
  /** /dev/vdb:0-99:200+10 → [device, [[0, 99], [200, 209]] or null], or null when the numbers make no sense */
  function ranged(text) {
    const [dev, ...parts] = text.split(":");
    if (!parts.length) return [dev, null];
    const ranges = parts.map((p) => {
      const m = /^(\d*)(?:([-+])(\d*))?$/.exec(p);
      if (!m) return null;
      const a = Number(m[1] || 0);
      if (!m[2]) return [a, a];
      return [a, m[3] === "" ? Infinity : m[2] === "-" ? Number(m[3]) : a + Number(m[3]) - 1];
    });
    return ranges.includes(null) ? [dev, false] : [dev, ranges];
  }
  /** The PVs that were named for new extents: PV → ranges; null when that cannot be done (it was said why) */
  function chosen(run, info, args) {
    const on = new Map();
    for (const text of args) {
      const [dev, ranges] = ranged(text);
      const x = info.pvs.find((y) => y.dev && y.dev === dev);
      if (!x) return run.no(`Physical Volume "${dev}" not found in Volume Group "${info.name}".`);
      if (ranges === false) return run.no(`Physical extent parsing error at ${text.slice(dev.length + 1)}.`);
      if (x.p.fixed) run.warn(`WARNING: Physical volume ${dev} not allocatable.`);
      else if (!x.free) run.warn(`WARNING: No free extents on physical volume "${dev}".`);
      else on.set(x.p.uuid, (on.get(x.p.uuid) || []).concat(ranges || [[0, Infinity]]));
    }
    return on.size ? on : run.no("No specified PVs have space available.");
  }

  /* ---------------------------------------------------------------- running volumes: numbers of the device mapper */
  const takenNumbers = (h) =>
    new Set(Object.values(st(h).vgs).flatMap((g) => g.lvs.flatMap((lv) => (lv.off ? [] : [lv.dm, lv.real, lv.cow])))); // prettier-ignore
  function nextNumber(h) {
    const taken = takenNumbers(h);
    let n = 0;
    while (taken.has(n)) n++;
    return n;
  }
  const snapshotsOf = (g, lv) => g.lvs.filter((x) => x.of === lv.name);
  const originOf = (g, lv) => (lv.of ? g.lvs.find((x) => x.name === lv.of) : null);
  /** Starts a volume; an origin runs with its snapshots, and a merge that waited for this is done now. */
  function start(h, g, lv) {
    const top = originOf(g, lv) || lv;
    if (!top.off) return;
    const waiting = snapshotsOf(g, top).find((x) => x.merging);
    if (waiting) merge(h, g, waiting);
    if (top.back) Object.assign(top, found(h, g, top) || {}); // vgcfgrestore: what lies there is seen again
    delete top.back;
    const snaps = snapshotsOf(g, top);
    const run = (x, key = "dm") => (x[key] = nextNumber(h));
    top.off = false;
    Object.assign(top, { dm: null, real: null });
    if (snaps.length) run(top, "real");
    run(top);
    for (const x of snaps) {
      Object.assign(x, { off: false, dm: null, cow: null });
      run(x, "cow");
      run(x);
    }
  }
  function stop(g, lv) {
    const top = originOf(g, lv) || lv;
    for (const x of [top, ...snapshotsOf(g, top)]) Object.assign(x, { off: true, dm: null, real: null, cow: null });
  }
  /** mounted, swap, or in use by something else: why a volume cannot be stopped */
  const busy = (lv) => (lv.mount ? "contains a filesystem in use." : lv.swapOn ? "in use." : null);
  const opened = (g, lv) => busy(lv) || snapshotsOf(g, lv).map(busy).find(Boolean) || null;

  /* ---------------------------------------------------------------- snapshots */
  const sizeOn = (h, n) => (n.type === "f" && !n.hole ? h.vfs.fileSize(n) : 0);
  /** How much of a snapshot is used, in bytes: what was written since then on the origin or on the snapshot itself */
  function written(h, vg, g, lv) {
    const top = originOf(g, lv);
    const chunk = 4096;
    const was = new Map(lv.base || []);
    const fresh = (own, tree) => {
      if (own.uuid !== lv.baseUuid || own.fs !== lv.baseFs) {
        const geo = own.geo || {};
        const log = geo.journal ? geo.journal * geo.bsize : geo.log ? geo.log * geo.bsize : 0;
        return own.fs ? log + 0.75 * MiB : own.baseFs ? chunk : 0;
      }
      return sum(tree, ([p, n]) => {
        const b = was.get(p);
        return b && b.content === n.content && b.type === n.type ? 0 : chunk * Math.ceil(sizeOn(h, n) / chunk);
      });
    };
    const all = vols(h);
    const inside = (x) => {
      const v = all.find((y) => y.o === x);
      return x.fs ? (v ? K.under(h, v) : x.tree || []) : [];
    };
    const bytes = fresh(top, inside(top)) + fresh(lv, inside(lv));
    if (!bytes) return 0;
    const chunks = Math.ceil(bytes / chunk);
    return (chunks + Math.ceil(chunks / 256) + 4) * chunk;
  }
  /** The percentage that `lvs` shows; 100 makes the snapshot invalid for good. */
  function usedBy(h, vg, g, lv) {
    if (lv.invalid) return 100;
    lv.most = Math.max(lv.most || 0, (100 * written(h, vg, g, lv)) / (lv.mib * MiB));
    if (lv.most >= 100) {
      lv.invalid = true;
      K.detach(h, lv); // dmeventd watches the snapshots and unmounts one that has overflowed
    }
    return Math.min(100, lv.most);
  }
  /** Puts the origin back to what it was when the snapshot was made; the snapshot is gone afterwards. */
  function merge(h, g, lv) {
    const top = originOf(g, lv);
    for (const k of SIGN) top[k] = lv[k] ?? null;
    g.seq += 2; // the end of the merge and the removal are written, too
    drop(g, lv);
  }
  /** Removes a volume from its VG. */
  function drop(g, lv) {
    const top = originOf(g, lv);
    g.lvs = g.lvs.filter((x) => x !== lv);
    if (top && !snapshotsOf(g, top).length) top.real = null;
  }

  /* ---------------------------------------------------------------- names */
  const nameFault = (name) =>
    !name
      ? "Name has zero length."
      : name[0] === "-"
        ? "Name cannot start with hyphen."
        : /^\.\.?$/.test(name)
          ? "Name starts with . or .. and has no following character(s)."
          : /[^\w.+-]/.test(name)
            ? "Name contains invalid character, valid set includes: [a-zA-Z0-9.-_+]."
            : name.length > 127
              ? "Name length exceeds maximum limit of 128."
              : null;
  /** data/web, /dev/data/web, /dev/mapper/data-web, data → [VG, LV]; three parts are no name of a volume */
  function split(text) {
    const m = /^\/+dev\/+mapper\/+((?:[^-]|--)+)(?:-((?:[^-]|--)+))?$/.exec(text);
    if (m) return m.slice(1).filter((x) => x !== undefined).map((x) => x.replace(/--/g, "-")); // prettier-ignore
    return text.replace(/^\/+dev\/+/, "").split(/\/+/);
  }
  const noGroup = (run, name) => {
    run.no(`Volume group "${name}" not found`);
    return run.no(`Cannot process volume group ${name}`);
  };
  /** A VG that a command changes. It says what is wrong and gives null when that is not possible.
   *  lost: also one that misses disks; exported: also an exported one */
  function group(run, name, { lost = false, exported = false } = {}) {
    const g = run.s.vgs[name];
    if (!g || g.gone) return noGroup(run, name);
    tellMissing(run, [name]);
    if (g.exported && !exported) return run.no(`Volume group ${name} is exported`);
    if (!lost && g.pvs.some((p) => !seat(run.h, p))) {
      run.no(`Cannot change VG ${name} while PVs are missing.`);
      run.no("See vgreduce --removemissing and vgextend --restoremissing.");
      return run.no(`Cannot process volume group ${name}`);
    }
    return g;
  }
  /** Disks that LVM misses are told by every command that looks at their VG, once. */
  function tellMissing(run, names) {
    const { h, s } = run;
    run.told = run.told || new Set();
    const lost = names
      .filter((n) => !run.told.has(n) && s.vgs[n])
      .flatMap((n) => (run.told.add(n), s.vgs[n].pvs.filter((p) => !seat(h, p)).map((p) => [n, p])));
    for (const [, p] of lost) run.warn(`WARNING: Couldn't find device with uuid ${p.uuid}.`);
    for (const [n, p] of lost)
      run.warn(`WARNING: VG ${n} is missing PV ${p.uuid} (last written to ${p.lost ? "[unknown]" : p.dev}).`);
    for (const n of new Set(lost.map(([x]) => x)))
      for (const lv of s.vgs[n].lvs)
        if (!lv.off && partial(h, s.vgs[n], lv))
          run.warn(
            `WARNING: Couldn't find all devices for LV ${n}/${lv.name} while checking used and assumed devices.`,
          );
  }
  /** … and once more by each step that reads it again. */
  function tellAgain(run, g) {
    for (const p of g.pvs) if (!seat(run.h, p)) run.warn(`WARNING: Couldn't find device with uuid ${p.uuid}.`);
  }
  const partial = (h, g, lv) =>
    lv.seg.some(
      (x) =>
        !seat(
          h,
          g.pvs.find((p) => p.uuid === x.pv),
        ),
    );

  /* ---------------------------------------------------------------- /etc/lvm: backups, and RHEL's list of devices */
  const near6 = (x) => String(Number(x.toPrecision(6)));
  const units = (mib) => {
    let x = mib * 1024;
    let i = 0;
    for (; x > 1024 && i < 3; i++) x /= 1024;
    return `# ${near6(x)} ${["Kilobytes", "Megabytes", "Gigabytes", "Terabytes"][i]}`;
  };
  const stamp = (t, form) => IG.strftime(form, t, { off: 0, name: "UTC", abbr: "UTC" });
  /** The size of a PV in the metadata: once it was resized, what lies in front of the first extent is left out. */
  const devMib = (p) => p.mib - (p.resized ? 1 : 0);
  /** The metadata of a VG as vgcfgbackup writes it */
  function metadata(h, name, g, title) {
    const out = [];
    const put = (deep, text, about = "") => {
      const tabs = about ? "\t".repeat(Math.max(1, 6 - (Math.floor((text.length + 8 * deep) / 8) + 1))) : "";
      out.push(`${"\t".repeat(text ? deep : 0)}${text}${tabs}${about}`);
    };
    const list = (words) => `[${words.map((w) => `"${w}"`).join(", ")}]`;
    const [version] = VERSION(h);
    const t = now(h);
    const kernel = `Linux ${h.name} ${h.kernel} ${h.kernelBuild} x86_64`;
    put(0, `# Generated by LVM2 version ${version}: ${stamp(t, "%a %b %e %H:%M:%S %Y")}`);
    put(0, "");
    put(0, 'contents = "Text Format Volume Group"');
    put(0, "version = 1");
    put(0, "");
    put(0, `description = "${title}"`);
    put(0, "");
    put(0, `creation_host = "${h.name}"\t# ${kernel}`);
    put(0, `creation_time = ${Math.floor(t / 1000)}\t# ${stamp(t, "%a %b %e %H:%M:%S %Y")}`);
    put(0, "");
    put(0, `${name} {`);
    put(1, `id = "${g.uuid}"`);
    put(1, `seqno = ${g.seq}`);
    put(1, 'format = "lvm2"', "# informational");
    put(
      1,
      `status = ${list([...(g.exported ? ["EXPORTED"] : []), ...(g.fixed ? [] : ["RESIZEABLE"]), "READ", "WRITE"])}`,
    );
    put(1, "flags = []");
    if (g.tags.length) put(1, `tags = ${list(g.tags)}`);
    put(1, `extent_size = ${g.pe * 2048}`, units(g.pe));
    put(1, `max_lv = ${g.maxLv}`);
    put(1, `max_pv = ${g.maxPv}`);
    if (g.alloc !== "normal") put(1, `allocation_policy = "${g.alloc}"`);
    put(1, "metadata_copies = 0");
    put(0, "");
    put(1, "physical_volumes {");
    for (const [i, x] of vgInfoOf(h, g).entries()) {
      put(0, "");
      put(2, `pv${i} {`);
      put(3, `id = "${x.p.uuid}"`);
      put(3, `device = "${x.p.lost ? "[unknown]" : x.p.dev}"`, "# Hint only");
      put(0, "");
      put(3, `status = ${list(x.p.fixed ? [] : ["ALLOCATABLE"])}`);
      put(3, `flags = ${x.dev ? "[]" : '["MISSING"]'}`);
      if (x.p.tags && x.p.tags.length) put(3, `tags = ${list(x.p.tags)}`);
      put(3, `dev_size = ${devMib(x.p) * 2048}`, units(devMib(x.p)));
      put(3, "pe_start = 2048");
      put(3, `pe_count = ${x.total}`, units(x.total * g.pe));
      put(2, "}");
    }
    put(1, "}");
    if (g.lvs.length) {
      put(0, "");
      put(1, "logical_volumes {");
    }
    const volume = (label, lv, seen, segments) => {
      put(0, "");
      put(2, `${label} {`);
      put(3, `id = "${lv.lvid}"`);
      put(3, `status = ${list(["READ", ...(lv.ro ? [] : ["WRITE"]), ...(seen ? ["VISIBLE"] : [])])}`);
      put(3, `flags = ${lv.skip ? '["ACTIVATION_SKIP"]' : "[]"}`);
      if (lv.tags && lv.tags.length && seen) put(3, `tags = ${list(lv.tags)}`);
      put(3, `creation_time = ${Math.floor(lv.created / 1000)}`, `# ${stamp(lv.created, "%Y-%m-%d %H:%M:%S +0000")}`);
      put(3, `creation_host = "${lv.host}"`);
      if (lv.alloc && lv.alloc !== "inherit" && seen) put(3, `allocation_policy = "${lv.alloc}"`);
      put(3, `segment_count = ${segments.length}`);
      put(0, "");
      let le = 0;
      for (const [i, x] of segments.entries()) {
        put(3, `segment${i + 1} {`);
        put(4, `start_extent = ${le}`);
        put(4, `extent_count = ${x.n}`, units(x.n * g.pe));
        put(0, "");
        if (x.of) {
          put(4, 'type = "snapshot"');
          put(4, "chunk_size = 8");
          put(4, `origin = "${x.of}"`);
          put(4, `${x.merging ? "merging" : "cow"}_store = "${x.cow}"`);
        } else {
          put(4, 'type = "striped"');
          put(4, "stripe_count = 1", "# linear");
          put(0, "");
          put(4, "stripes = [");
          put(5, `"pv${g.pvs.findIndex((p) => p.uuid === x.pv)}", ${x.pe}`);
          put(4, "]");
        }
        put(3, "}");
        le += x.n;
      }
      put(2, "}");
    };
    for (const lv of g.lvs) volume(lv.name, lv, !lv.merging, lv.seg);
    for (const [i, lv] of g.lvs.filter((x) => x.of).entries())
      volume(`snapshot${i}`, { ...lv, skip: false, lvid: lv.pair || lv.lvid }, false, [{ n: extents(originOf(g, lv)), of: lv.of, cow: lv.name, merging: lv.merging }]); // prettier-ignore
    if (g.lvs.length) put(1, "}");
    put(0, "");
    put(0, "}");
    return out.join("\n") + "\n";
  }
  const vgInfoOf = (h, g) => {
    const name = Object.keys(st(h).vgs).find((n) => st(h).vgs[n] === g);
    return name ? vgInfo(h, name).pvs : [];
  };
  const save = (h, path, text) => h.vfs.write(path, text, { mkdirs: true, owner: "root", group: "root", mode: 0o600 });
  /** Called before a VG is changed: what it was is kept in /etc/lvm/archive. */
  function keep(run, name, blankOne) {
    const { h, s } = run;
    const g = blankOne ? null : s.vgs[name];
    if (run.before[name] || run.test) return;
    run.before[name] = true;
    if (!g && run.rhel) return;
    if (g) tellAgain(run, g);
    const told = () => g && run.detail(`Archiving volume group "${name}" metadata (seqno ${seq}).`);
    const seq = g ? g.seq : 0;
    const own = h.vfs.isDir("/etc/lvm/archive") ? h.vfs.children("/etc/lvm/archive") : [];
    const names = own.map((x) => (typeof x === "string" ? x : x.name)).filter((x) => x.replace(/_\d+-\d+\.vg$/, "") === name); // prettier-ignore
    const n = names.length ? Math.max(...names.map((x) => Number(/_(\d+)-\d+\.vg$/.exec(x)[1]))) + 1 : 0;
    const blank = { uuid: newLvmId(h, "none"), seq: 0, pe: 4, maxLv: 0, maxPv: 0, alloc: "normal", tags: [], pvs: [], lvs: [] }; // prettier-ignore
    const file = `/etc/lvm/archive/${name}_${String(n).padStart(5, "0")}-${Math.floor(U.random() * 2 ** 31)}.vg`;
    const text = metadata(h, name, g || blank, `Created *before* executing '${run.line}'`);
    const write = () => (told(), save(h, file, text));
    if (run.rhel) run.held[name] = write;
    else write();
  }
  /** … and after it: the number of the metadata goes up, and /etc/lvm/backup holds what it is now. */
  function commit(run, name) {
    const g = run.s.vgs[name];
    g.seq++;
    for (const p of g.pvs) p.lost = !seat(run.h, p); // the metadata forgets where a missing disk was
    if (run.test) return;
    if (run.held[name]) run.held[name]();
    delete run.held[name];
    const backup = () => {
      if (run.s.vgs[name] !== g) return;
      run.detail(`Creating volume group backup "/etc/lvm/backup/${name}" (seqno ${g.seq}).`);
      save(run.h, `/etc/lvm/backup/${name}`, metadata(run.h, name, g, `Created *after* executing '${run.line}'`));
    };
    if (run.rhel) run.later.set(name, backup);
    else backup();
    tellAgain(run, g);
  }

  const DEVICES = "/etc/lvm/devices/system.devices";
  /** RHEL looks only at the devices of this file: [{ dev, pvid, type, id, part }]; null: there is no such file. */
  function listedDevices(h) {
    if (!rhel(h) || !h.vfs.isFile(DEVICES)) return null;
    return h.vfs
      .read(DEVICES)
      .split("\n")
      .filter((l) => l.startsWith("IDTYPE="))
      .map((l) => {
        const get = (k) => (new RegExp(`(?:^| )${k}=(\\S+)`).exec(l) || [])[1] || "";
        return { type: get("IDTYPE"), id: get("IDNAME"), dev: get("DEVNAME"), pvid: get("PVID"), part: get("PART") };
      });
  }
  const deviceLine = (x) =>
    `IDTYPE=${x.type} IDNAME=${x.id} DEVNAME=${x.dev} PVID=${x.pvid || "none"}${x.part ? ` PART=${x.part}` : ""}`;
  function writeDevices(h, list, by, pid = 1000 + Math.floor(U.random() * 9000)) {
    const old = h.vfs.isFile(DEVICES) ? h.vfs.read(DEVICES) : "";
    const n = Number((/^VERSION=1\.1\.(\d+)/m.exec(old) || [0, 0])[1]) + 1;
    save(
      h,
      DEVICES,
      [
        "# LVM uses devices listed in this file.",
        `# Created by LVM command ${by} pid ${pid} at ${stamp(h.vfs.clock(), "%a %b %e %H:%M:%S %Y")}`,
        `# HASH=${parseInt(U.hex(list.map(deviceLine).join("\n"), 8), 16)}`,
        `PRODUCT_UUID=ec2${U.hex(h.name + "uuid", 5)}-${U.hex(h.name + "a", 4)}-${U.hex(h.name + "b", 4)}-${U.hex(h.name + "c", 4)}-${U.hex(h.name + "d", 12)}`,
        `VERSION=1.1.${n}`,
        ...list.map(deviceLine),
        "",
      ].join("\n"),
    );
  }
  /** What the file calls a device: by the number of its disk */
  function deviceEntry(h, dev, pvid) {
    const [, disk, part] = /^\/dev\/(nvme\d+n\d+|[a-z]+)p?(\d*)$/.exec(dev) || [null, dev.slice(5), ""];
    const id = /^nvme/.test(disk)
      ? `nvme.1d0f-${[...("vol0" + U.hex(disk, 15))].map((c) => c.charCodeAt(0).toString(16)).join("")}-416d617a6f6e20456c617374696320426c6f636b2053746f7265-00000001`
      : dev;
    return { type: /^nvme/.test(disk) ? "sys_wwid" : "devname", id, dev, pvid: pvid.replace(/-/g, ""), part };
  }
  /** pvcreate and vgextend note a new PV in the file. */
  function noteDevice(run, dev, pvid) {
    const { h } = run;
    if (!run.rhel || run.test) return;
    const list = (listedDevices(h) || []).filter((x) => x.dev !== dev);
    writeDevices(h, [...list, deviceEntry(h, dev, pvid)], run.name);
  }
  /** Why LVM does not look at a device, or null */
  function hidden(h, dev) {
    if (!findVol(h, dev) && !rootUse(h, dev)) return "device not found";
    const list = listedDevices(h);
    return list && !list.some((x) => x.dev === dev) ? "device is not in devices file" : null;
  }

  /* ---------------------------------------------------------------- PVs */
  const long = (mib) => sized(mib * MiB, {}, true);
  /** Asks about each old signature. clear() is called when none is left; false: at least one stays. */
  function* cleared(run, name, sigs, clear) {
    const { o } = findVol(run.h, name);
    let left = 0;
    for (const { type, off } of sigs) {
      const yes = run.f.f || (yield* run.ask(`WARNING: ${type} signature detected on ${name} at offset ${off}. Wipe it? [y/n]: `)); // prettier-ignore
      if (yes) {
        run.say(`Wiping ${type} signature on ${name}.`);
        if (!run.test) o.wiped = [...(o.wiped || []), off];
      } else {
        run.no(`Aborted wiping of ${type}.`);
        left++;
        if (run.rhel) break; // Ubuntu's version goes on to the next one
      }
    }
    if (left) run.warn(`${left} existing signature${left > 1 ? "s" : ""} left on the device.`);
    else if (!run.test) clear();
    return !left;
  }
  const shut = (run, dev) => {
    run.no(`Can't open ${dev} exclusively.  Mounted filesystem?`);
    run.no(`Can't open ${dev} exclusively.  Mounted filesystem?`);
    if (!run.rhel) return;
    run.no(`Error opening device ${dev} for reading at 0 length 4096.`);
    run.no(`Cannot use ${dev}: device has a signature`);
  };
  /** A disk with partitions, on Ubuntu also with an empty GPT */
  const partitioned = (run, v) =>
    v.kind === "disk" && !!(v.o.parts.length || (v.o.pt === "gpt" && !run.rhel) || v.o.held);
  /** Makes PVs of devices, for pvcreate or for a VG (its name) that gets them. null: it did not work */
  const NO_LV = (run) => (run.rhel ? "device is an LV" : "device is not in a usable state");
  function* newPvs(run, names, vg = null) {
    const { h, s, f } = run;
    const device = (dev) => (dev.startsWith("/dev/") ? findVol(h, dev) || rootUse(h, dev) : null);
    const ready = [];
    let bad = false;
    for (const dev of names)
      if (!device(dev) && !K.protectedDev(dev)) {
        run.no(`No device found for ${dev}.`);
        bad = true;
      }
    if (bad && vg) return null;
    const off = (...lines) => {
      for (const l of lines) run.no(l);
      bad = true;
    };
    for (const dev of names) {
      const v = device(dev);
      if (!v) {
        if (K.protectedDev(dev)) return run.hint(PROTECTED(dev));
        continue;
      }
      const label = s.pvs[v.dev];
      const g = label && label.vg ? s.vgs[label.vg] : null;
      if (v.kind === "lvm") off(`Cannot use ${dev}: ${NO_LV(run)}`);
      else if (partitioned(run, v)) off(`Cannot use ${dev}: device is partitioned`);
      else if (g && vg)
        off(
          `Physical volume '${dev}' is already in volume group '${label.vg}'`,
          `Unable to add physical volume '${dev}' to volume group '${label.vg}'`,
          `${dev}: physical volume not initialized.`,
        );
      else if (g && !(f.f > 1))
        off(
          `Can't initialize physical volume "${dev}" of volume group "${label.vg}" without -ff`,
          `${dev}: physical volume not initialized.`,
        );
      else if (
        g &&
        !(yield* run.ask(`Really INITIALIZE physical volume "${dev}" of volume group "${label.vg}" [y/n]? `))
      )
        off(`${dev}: physical volume not initialized.`);
      else if (v.o.mount || v.o.swapOn || (g && g.lvs.some((lv) => !lv.off))) {
        shut(run, dev);
        bad = true;
      } else if (v.mib < 2) off(`Cannot use ${dev}: device is too small (pv_min_size)`);
      else if (label && !g && vg) ready.push([dev, v, true]);
      else if (yield* cleared(run, dev, label ? [] : IG.signatures(h, v), () => K.begin(h, v, {})))
        ready.push([dev, v, false, label]); // prettier-ignore
      else bad = true;
    }
    if (bad && vg) return null;
    const done = [];
    for (const [dev, v, old, was] of ready) {
      let { mib } = v;
      if (run.v.setphysicalvolumesize) {
        const want = run.v.setphysicalvolumesize.mib;
        if (
          !(yield* run.ask(
            `WARNING: ${dev}: device size ${long(v.mib)} does not match requested size ${long(want)}. Proceed? [y/n]: `,
          ))
        ) {
          run.no(`${dev}: physical volume not initialized.`);
          continue;
        }
        run.warn(`WARNING: Faking size of PV ${dev}. Don't write outside real device.`);
        mib = want;
      }
      if (v.o.ro) {
        run.no(`Error writing device ${dev} at 4096 length 4096.`);
        run.no(`${run.rhel ? "WARNING: " : ""}bcache_invalidate: block (0, 0) still dirty${run.rhel ? "." : ""}`);
        run.no(`Failed to wipe new metadata area on ${dev} at 4096 len 4096`);
        run.no(`Failed to add metadata area for new physical volume ${dev}`);
        run.no(`Failed to setup physical volume "${dev}".`);
        continue;
      }
      if (!old) {
        const uuid = f.u || newLvmId(h, v.dev);
        s.pvs[v.dev] = { uuid, vg: null, mib };
        for (const n of f.u ? groups(h) : [])
          for (const p of s.vgs[n].pvs) if (p.uuid === uuid) (Object.assign(s.pvs[v.dev], { vg: n }), (p.dev = v.dev));
        const entry = (listedDevices(h) || []).find((x) => x.dev === dev && x.type === "devname");
        const lost = (p) => p.dev === v.dev && p.uuid !== uuid && !seat(h, p) && !(was && was.uuid === p.uuid);
        if (entry && groups(h).some((n) => s.vgs[n].pvs.some(lost)))
          run.warn(`WARNING: adding device ${dev} with idname ${entry.id} which is already used for missing device.`);
        noteDevice(run, dev, uuid);
        run.say(`Physical volume "${dev}" successfully created.`);
      }
      done.push(v.dev);
    }
    return done;
  }
  define("pvcreate", function* (run) {
    const { h, f, pos } = run;
    if (f.u !== undefined) {
      if (!f.restorefile && !run.v.norestorefile) return void run.usage("--restorefile is required with --uuid");
      if (pos.length > 1) return void run.usage("Can only set uuid on one volume at once");
      const plain = f.u.replace(/-/g, "");
      if (plain.length !== 32) return void run.no("Couldn't read uuid: incorrect number of characters.");
      f.u = plain.replace(/^(.{6})(.{4})(.{4})(.{4})(.{4})(.{4})(.{6})$/, "$1-$2-$3-$4-$5-$6-$7");
      if (f.restorefile) {
        const file = run.ctx.resolve(f.restorefile);
        if (!h.vfs.isFile(file)) return void run.no(`Unable to read volume group from ${f.restorefile}`);
        if (!h.vfs.read(file).includes(f.u))
          return void run.no(`Can't find uuid ${f.u} in backup file ${f.restorefile}`);
      }
      tellMissing(run, groups(h));
    }
    yield* newPvs(run, pos);
  });

  /** The PVs that were named, for the commands that change them: [{ dev, label, vg, g, p }]. Those that are none come
   *  into late: they are told when the others are done. */
  function known(run, args, late = []) {
    const { h, s } = run;
    const good = [];
    for (const text of args) {
      const dev = text.split(":")[0];
      const v = findVol(h, dev);
      const label = s.pvs[v ? v.dev : dev];
      if (label) {
        const g = label.vg ? s.vgs[label.vg] : null;
        good.push({ dev, label, vg: label.vg, g, p: g ? g.pvs.find((p) => p.uuid === label.uuid) : label });
      } else if (!v && !rootUse(h, dev)) run.no(`Cannot use ${dev}: device not found`);
      else if (hidden(h, dev)) run.no(`Cannot use ${dev}: ${hidden(h, dev)}`);
      else if (v && v.kind === "disk" && v.o.parts.length) run.no(`Cannot use ${dev}: device is partitioned`);
      else if (v && v.kind === "lvm") run.no(`Cannot use ${dev}: ${NO_LV(run)}`);
      else late.push(dev);
    }
    return good;
  }
  const unknown = (run, late) => late.forEach((dev) => run.no(`Failed to find physical volume "${dev}".`));

  define("pvremove", function* (run) {
    const { h, s, f, pos } = run;
    const go = [];
    for (const dev of pos) {
      const v = findVol(h, dev) || rootUse(h, dev);
      const label = v && s.pvs[v.dev];
      if (!v) run.no(`No device found for ${dev}.`);
      else if (partitioned(run, v)) run.no(`Cannot use ${dev}: device is partitioned`);
      else if (!label) run.no(run.rhel ? `No PV found on device ${dev}.` : `Failed to read lvm info for ${dev} PVID .`);
      else if (!label.vg) go.push(v.dev);
      else if (!(f.f > 1)) {
        run.no(`PV ${dev} is used by VG ${label.vg} so please use vgreduce first.`);
        run.no("(If you are certain you need pvremove, then confirm by using --force twice.)");
        run.no(`${dev}: physical volume label not removed.`);
      } else {
        run.warn(`WARNING: PV ${dev} is used by VG ${label.vg}.`);
        if (label.sys) return void run.hint(PROTECTED(dev));
        if (!(yield* run.ask(`Really WIPE LABELS from physical volume "${dev}" of volume group "${label.vg}" [y/n]? `)))
          run.no(`${dev}: physical volume label not removed.`);
        else {
          run.warn(`WARNING: Wiping physical volume label from ${dev} of volume group "${label.vg}".`);
          go.push(v.dev);
        }
      }
    }
    for (const dev of go) {
      delete s.pvs[dev];
      run.say(`Labels on physical volume "${dev}" successfully wiped.`);
    }
    settle(h);
  });

  const TALLY = (n, m) =>
    `${n} physical volume${n === 1 ? "" : "s"} changed / ${m} physical volume${m === 1 ? "" : "s"} not changed`;
  define("pvchange", function (run) {
    const { h, s, f, v, pos } = run;
    if (!pos.length && !f.a && !f.S) return void run.usage("Please give a list of PVs"); // the forms ask for them before
    const late = [];
    const list = known(run, pos.length ? pos : devices(h).filter((d) => s.pvs[d]), late);
    let done = 0;
    let not = 0;
    for (const { dev, label, vg, g, p } of list) {
      const same = (text) => {
        run.no(text);
        run.no(`Physical volume ${dev} not changed`);
        not++;
      };
      if (v.x !== undefined && !vg) {
        same(`Allocatability not supported by orphan lvm2 format PV ${dev}`);
        continue;
      }
      if (vg && !group(run, vg)) {
        not++;
        continue;
      }
      if (f.u && g && g.lvs.some((lv) => !lv.off)) {
        same(`Volume group containing ${dev} has active logical volumes`);
        continue;
      }
      if (vg) keep(run, vg);
      if (v.x !== undefined) {
        if (!!p.fixed === !v.x) {
          run.warn(`${run.rhel ? "WARNING: " : ""}Physical volume "${dev}" is already ${v.x ? "" : "un"}allocatable.`);
          not++;
          continue;
        }
        p.fixed = !v.x;
      }
      if (f.u) {
        const old = p.uuid;
        const uuid = newLvmId(h, dev + "u");
        if (g) for (const lv of g.lvs) for (const x of lv.seg) if (x.pv === old) x.pv = uuid;
        p.uuid = label.uuid = uuid;
        noteDevice(run, dev, uuid);
      }
      for (const t of v.addtag || []) p.tags = [...new Set([...(p.tags || []), t])].sort();
      for (const t of v.deltag || []) p.tags = (p.tags || []).filter((x) => x !== t);
      if (vg) commit(run, vg);
      run.say(`Physical volume "${dev}" changed`);
      done++;
    }
    unknown(run, late);
    run.finish();
    run.say(TALLY(done, not));
  });

  define("pvresize", function* (run) {
    const { h, v, pos } = run;
    let done = 0;
    let not = 0;
    const late = [];
    for (const { dev, label, vg, p } of known(run, pos, late)) {
      const real = (findVol(h, dev) || rootUse(h, dev)).mib;
      const was = p.mib;
      if (label.sys) {
        run.say(`Physical volume "${dev}" changed`);
        done++;
        continue;
      }
      if (was > real) {
        run.warn(`WARNING: Device ${dev} has size of ${real * 2048} sectors which is smaller than corresponding PV size of ${devMib(p) * 2048} sectors. Was device resized?`); // prettier-ignore
        if (vg) run.warn(`WARNING: One or more devices used as PVs in VG ${vg} have changed sizes.`);
      }
      let to = real;
      if (v.setphysicalvolumesize) {
        to = v.setphysicalvolumesize.mib;
        const [a, b] = [long(to), long(real)];
        if (to > real) run.warn(`WARNING: ${dev}: Overriding real size ${b}. You could lose data.`);
        const question = to > real ? `Requested size ${a} exceeds real size ${b}` : `Requested size ${a} is less than real size ${b}`; // prettier-ignore
        if (to !== real && !(yield* run.ask(`${dev}: ${question}. Proceed?  [y/n]: `))) {
          run.no("Physical Volume not resized.");
          not++;
          continue;
        }
        if (to !== real) run.warn(`WARNING: ${dev}: Pretending size is ${to * 2048} not ${real * 2048} sectors.`);
      }
      if (vg) {
        const g = group(run, vg);
        if (!g) {
          not++;
          continue;
        }
        const x = vgInfo(h, vg).pvs.find((y) => y.p === p);
        const n = Math.max(0, Math.floor((to - 1) / g.pe + 1e-9));
        const last = x.taken.length ? x.taken[x.taken.length - 1] : { pe: 0, n: 0 };
        if (n < last.pe + last.n) {
          if (n < x.used) run.no(`${dev}: cannot resize to ${n} extents as ${x.used} are allocated.`);
          else run.no(`${dev}: cannot resize to ${n} extents as later ones are allocated.`);
          not++;
          continue;
        }
        keep(run, vg);
        run.detail(`Resizing volume "${dev}" to ${to * 2048} sectors.`);
        if (n !== x.total) run.detail(`Resizing physical volume ${dev} from ${x.total} to ${n} extents.`);
        run.detail(`Updating physical volume "${dev}"`);
      }
      p.mib = label.mib = to;
      p.resized = !!vg;
      delete p.count;
      if (vg) commit(run, vg);
      run.say(`Physical volume "${dev}" changed`);
      done++;
    }
    unknown(run, late);
    run.finish();
    run.say(`${done} physical volume(s) resized or updated / ${not} physical volume(s) not resized`);
  });

  define("pvmove", function (run) {
    const { h, f, pos } = run;
    if (!pos.length || f.abort) return;
    const [from, ranges] = ranged(pos[0]);
    const late = [];
    const [x] = known(run, [from], late);
    if (late.length) return void run.usage(`Failed to find physical volume "${from}".`);
    if (!x) return void run.no("Run `pvmove --help' for more information.", 3);
    if (x.vg && !group(run, x.vg)) return;
    const { g, vg, p } = x;
    if (!g) {
      const other = pos.slice(1)[0];
      if (f.n) return void run.no(`Logical volume ${f.n} not found.`);
      return void run.no(other ? `Physical Volume "${ranged(other)[0]}" not found in Volume Group "#orphans_lvm2".` : "No extents available for allocation."); // prettier-ignore
    }
    if (p.sys || g.sys) return void run.hint(PROTECTED(from));
    if (f.n && !g.lvs.some((lv) => lv.name === split(f.n).pop()))
      return void run.no(`Logical volume ${f.n} not found.`);
    const info = vgInfo(h, vg);
    const to = pos.length > 1 ? chosen(run, info, pos.slice(1)) : null;
    if (pos.length > 1 && !to) return;
    if (to) to.delete(p.uuid);
    const targets = info.pvs.filter((y) => y.p !== p && y.dev && !y.p.fixed && y.free && (!to || to.has(y.p.uuid)));
    if (!targets.length) return void run.no("No extents available for allocation.");
    const inside = (pe) => !ranges || ranges.some(([a, b]) => pe >= a && pe <= b);
    // the pieces to move, one after the other
    const pieces = info.pvs
      .find((y) => y.p === p)
      .taken.filter((t) => !f.n || t.lv.name === split(f.n).pop())
      .flatMap((t) => {
        const got = [];
        for (let i = 0; i < t.n; i++) {
          if (!inside(t.pe + i)) continue;
          const last = got[got.length - 1];
          if (last && last.pe + last.n === t.pe + i) last.n++;
          else got.push({ lv: t.lv, pe: t.pe + i, n: 1 });
        }
        return got;
      });
    const all = sum(pieces, (t) => t.n);
    if (!all) {
      if (!run.rhel) run.detail(`Archiving volume group "${vg}" metadata (seqno ${g.seq}).`);
      run.detail("Creating logical volume pvmove0");
      for (const lv of g.lvs)
        run.detail(`activation/volume_list configuration setting not defined: Checking only host tags for ${vg}/${lv.name}.`); // prettier-ignore
      return void run.no(`No data to move for ${vg}.`);
    }
    const room = sum(targets, (y) => (to ? sum(y.gaps, (gap) => sum(to.get(y.p.uuid), ([a, b]) => Math.max(0, Math.min(b + 1, gap.pe + gap.n) - Math.max(a, gap.pe)))) : y.free)); // prettier-ignore
    if (room < all) {
      run.no(`Insufficient free space: ${all} extents needed, but only ${room} available`);
      run.no(`Unable to allocate mirror extents for ${vg}/pvmove0.`);
      return void run.no("Failed to convert pvmove LV to mirrored.");
    }
    keep(run, vg);
    const places = allocate(info, all, { on: to, but: p.uuid });
    for (const t of pieces) {
      const next = [];
      for (let rest = t.n; rest;) {
        const [place] = places;
        const k = Math.min(rest, place.n);
        next.push({ pv: place.pv, pe: place.pe, n: k });
        Object.assign(place, { pe: place.pe + k, n: place.n - k });
        rest -= k;
        if (!place.n) places.shift();
      }
      const at = t.lv.seg.findIndex((y) => y.pv === p.uuid && y.pe <= t.pe && y.pe + y.n >= t.pe + t.n);
      const old = t.lv.seg[at];
      const seg = [
        ...t.lv.seg.slice(0, at),
        { ...old, n: t.pe - old.pe },
        ...next,
        { ...old, pe: t.pe + t.n, n: old.pe + old.n - t.pe - t.n },
        ...t.lv.seg.slice(at + 1),
      ];
      lay(g, t.lv, seg.filter((y) => y.n)); // prettier-ignore
    }
    for (let i = 0; i < pieces.length + 2; i++) commit(run, vg);
    if (f.b) return;
    // about 700 MB in the first look at it, then every 15 seconds (-i)
    const first = Math.min(100, (100 * (5 + (U.random() * 160) / g.pe)) / all);
    if (first < 100) run.print(`${from}: Moved: ${first.toFixed(2)}%`);
    run.print(`${from}: Moved: 100.00%`);
  });

  define(
    "pvck",
    function (run) {
      const { h, f, pos } = run;
      for (const dev of pos) {
        const v = findVol(h, dev) || rootUse(h, dev);
        const label = v && run.s.pvs[v.dev];
        if (!v) run.no(`Cannot use ${dev}: device not found.`);
        else if (hidden(h, dev)) run.no(`Cannot use ${dev}: ${hidden(h, dev)}.`);
        else if (f.dump && f.dump !== "headers") run.warn(IG.t("ℹ この操作は再現していません。"));
        else if (f.dump && label) {
          const at = (n, off, size, about) => [
            `pv_header.disk_locn[${n}] at ${584 + 16 * n} # ${about}`,
            `pv_header.disk_locn[${n}].offset ${off}`,
            `pv_header.disk_locn[${n}].size ${size}`,
          ];
          for (const l of [
            "label_header at 512",
            "label_header.id LABELONE",
            "label_header.sector 1",
            `label_header.crc 0x${U.hex(label.uuid, 8)}`,
            "label_header.offset 32",
            "label_header.type LVM2 001",
            "pv_header at 544",
            `pv_header.pv_uuid ${label.uuid.replace(/-/g, "")}`,
            `pv_header.device_size ${label.mib * MiB}`,
            ...at(0, 1048576, 0, "location of data area"),
            ...at(1, 0, 0, "location list end"),
            ...at(2, 4096, 1044480, "location of metadata area"),
            ...at(3, 0, 0, "location list end"),
          ])
            run.print(l);
        } else if (label) {
          run.print(`Found label on ${dev}, sector 1, type=LVM2 001`);
          run.print("Found text metadata area: offset=4096, size=1044480");
        } else {
          for (const l of [
            "label_header.id expected LABELONE",
            "label_header.sector expected 1",
            "label_header.crc expected 0x2c81f10",
            "label_header.offset expected 32",
            "label_header.type expected LVM2 001",
            "pv_header.pv_uuid invalid format",
          ])
            // prettier-ignore
            run.print(`CHECK: ${l}`);
          run.no(`Could not find LVM label on ${dev}`);
        }
      }
    },
    { changes: false },
  );

  /* ---------------------------------------------------------------- VGs */
  const bare = (text) => text.replace(/^\/+dev\/+/, "").replace(/\/+$/, "");
  /** A name that a VG can have from now on, or null: it was said why not (vgrename does not call it a wrong line). */
  function freshName(run, text, late = false) {
    const name = bare(text);
    const fault = nameFault(name);
    const no = (what) => (late ? run.no(what) : run.usage(what));
    if (fault) run.no(fault, late ? 5 : 3);
    if (fault) return no(`New volume group name "${name}" is invalid.`);
    return run.h.vfs.lexists(`/dev/${name}`) ? no(`/dev/${name}: already exists in filesystem`) : name;
  }
  /** The volumes of a VG that are counted and shown: not a snapshot that is being merged */
  const visible = (g) => g.lvs.filter((lv) => !lv.merging);
  /** What a new VG begins with */
  const newGroup = (h, name, pe) => ({ uuid: newLvmId(h, `vg${name}`), pe, seq: 0, maxLv: 0, maxPv: 0, exported: false, fixed: false, alloc: "normal", tags: [], pvs: [], lvs: [] }); // prettier-ignore
  /** Puts devices with a label into a VG. */
  function join(run, name, devs) {
    const { s } = run;
    const g = s.vgs[name];
    for (const dev of devs) {
      const label = s.pvs[dev];
      if (g.maxPv && g.pvs.length >= g.maxPv) {
        run.no(`No space for '${dev}' - volume group '${name}' holds max ${g.maxPv} physical volume(s).`);
        run.no(`PV ${dev} cannot be added to VG ${name}.`);
        return false;
      }
      label.vg = name;
      g.pvs.push({ uuid: label.uuid, dev, mib: label.mib, fixed: false, tags: label.tags || [] });
    }
    return true;
  }
  /** Copies what -t and a failed step must not change. */
  const like = (g) => ({ ...g, tags: [...g.tags], pvs: g.pvs.map((p) => ({ ...p })), lvs: g.lvs.map((lv) => ({ ...lv, seg: lv.seg.map((x) => ({ ...x })) })) }); // prettier-ignore

  define("vgcreate", function* (run) {
    const { h, s, f, v, pos } = run;
    const name = freshName(run, pos[0]);
    if (!name) return;
    if (f.alloc === "inherit") return void run.usage("Volume Group allocation policy cannot inherit from anything");
    const pe = v.s ? v.s.mib : 4;
    if (!pe) return void run.usage("Physical extent size may not be zero");
    if (s.vgs[name] && !s.vgs[name].gone) return void run.no(`A volume group called ${name} already exists.`);
    const devs = yield* newPvs(run, pos.slice(1), name);
    if (!devs) return;
    if (Math.log2(pe) % 1 && (pe * 8) % 1)
      return void run.no("Physical Extent size must be a multiple of 128.00 KiB when not a power of 2.");
    const g = (s.vgs[name] = newGroup(h, name, pe));
    Object.assign(g, { maxLv: v.l || 0, maxPv: v.p || 0, alloc: f.alloc || "normal", tags: [...new Set(v.addtag || [])].sort() }); // prettier-ignore
    if (!join(run, name, devs)) {
      for (const p of g.pvs) s.pvs[p.dev].vg = null;
      delete s.vgs[name];
      return;
    }
    keep(run, name, true);
    commit(run, name);
    run.say(`Volume group "${name}" successfully created`);
  });

  define("vgextend", function* (run) {
    const { s, f, pos } = run;
    const name = bare(pos[0]);
    if (f.restoremissing) {
      if (!group(run, name, { lost: true })) return;
      for (const dev of pos.slice(1)) {
        const there = s.vgs[name].pvs.some((p) => p.dev === dev);
        run.warn(
          there ? `WARNING: PV ${dev} was not missing in VG ${name}` : `WARNING: PV ${dev} not found in VG ${name}`,
        );
      }
      return void run.no("No PV has been restored.");
    }
    const devs = yield* newPvs(run, pos.slice(1), name);
    if (!devs) return;
    const g = group(run, name, { lost: true });
    if (!g) return;
    if (g.fixed) return void run.no(`Volume group ${name} is not resizeable.`);
    const was = like(g);
    keep(run, name);
    if (!join(run, name, devs)) {
      for (const dev of devs) if (!was.pvs.some((p) => p.dev === dev)) s.pvs[dev].vg = null;
      return void Object.assign(g, was);
    }
    commit(run, name);
    run.say(`Volume group "${name}" successfully extended`);
  });

  /** Takes a PV out of a VG; the device keeps its label. */
  function release(run, g, p) {
    const label = run.s.pvs[seat(run.h, p)];
    g.pvs = g.pvs.filter((x) => x !== p);
    if (label) Object.assign(label, { vg: null, mib: (findVol(run.h, p.dev) || { mib: label.mib }).mib });
  }
  define("vgreduce", function (run) {
    const { h, s, f, pos } = run;
    const name = bare(pos[0]);
    const g = group(run, name, { lost: !!f.removemissing });
    if (!g) return unknown(run, pos.slice(1));
    if (!f.removemissing) {
      const late = [];
      const list = f.a
        ? g.pvs.map((p) => ({ dev: p.dev, p }))
        : known(run, pos.slice(1), late).filter((x) => (x.g === g ? true : (late.push(x.dev), false)));
      for (const { dev, p } of list) {
        const x = vgInfo(h, name).pvs.find((y) => y.p === p);
        if (g.fixed) run.no(`Volume group ${name} is not resizeable.`);
        else if (x.used) run.no(`Physical volume "${dev}" still in use`);
        else if (g.pvs.length === 1) run.no(`Can't remove final physical volume "${dev}" from volume group "${name}"`);
        else {
          keep(run, name);
          run.detail(`Removing "${dev}" from volume group "${name}"`);
          release(run, g, p);
          commit(run, name);
          run.say(`Removed "${dev}" from volume group "${name}"`);
        }
      }
      return unknown(run, late);
    }
    const lost = () => g.pvs.filter((p) => !seat(h, p));
    if (!lost().length) return void run.say(`Volume group "${name}" is already consistent.`);
    keep(run, name);
    const broken = () => g.lvs.filter((lv) => partial(h, g, lv));
    if (f.f)
      for (let lv = broken()[0]; lv; lv = broken()[0]) {
        run.warn(`WARNING: Removing partial LV ${name}/${lv.name}.`);
        if (busy(lv)) return void run.no(`Logical volume ${name}/${lv.name} ${busy(lv)}`);
        for (const x of snapshotsOf(g, lv)) drop(g, x);
        drop(g, lv);
        commit(run, name);
        run.say(`Logical volume "${lv.name}" successfully removed${run.rhel ? "." : ""}`);
      }
    else if (broken().length) {
      for (const lv of broken()) run.warn(`WARNING: Partial LV ${lv.name} needs to be repaired or removed. `);
      run.no(`There are still partial LVs in VG ${name}.`);
      run.no("To remove them unconditionally use: vgreduce --removemissing --force.");
      run.no("To remove them unconditionally from mirror LVs use: vgreduce --removemissing --mirrorsonly --force.");
      run.warn("WARNING: Proceeding to remove empty missing PVs.");
      return void commit(run, name);
    }
    for (const p of lost()) release(run, g, p);
    commit(run, name);
    if (!g.pvs.length) delete s.vgs[name];
    run.say(`Wrote out consistent volume group ${name}.`);
  });

  define("vgremove", function* (run) {
    const { h, s, f } = run;
    for (const name of picked(run)) {
      const g = group(run, name, { lost: true });
      if (!g) continue;
      const lost = g.pvs.filter((p) => !seat(h, p)).length;
      if (g.lvs.length && !f.f && !f.y) {
        if (lost) run.warn(`WARNING: ${lost} physical volumes are currently missing from the system.`);
        const yes = yield* run.ask(`Do you really want to remove volume group "${name}" containing ${visible(g).length} logical volumes? [y/n]: `); // prettier-ignore
        if (!yes) {
          run.no(`Volume group "${name}" not removed`);
          continue;
        }
      }
      let all = true;
      for (const lv of [...g.lvs])
        if (all && g.lvs.includes(lv) && !(yield* IG.lvmKit.remove(run, name, g, lv))) all = false;
      if (!all) continue;
      keep(run, name);
      for (const p of [...g.pvs]) release(run, g, p);
      delete s.vgs[name];
      if (!run.test) h.vfs.remove(`/etc/lvm/backup/${name}`);
      run.say(`Volume group "${name}" successfully removed`);
    }
  });

  define("vgrename", function (run) {
    const { h, s, pos } = run;
    const next = freshName(run, pos[1], true);
    if (!next) return;
    let old = bare(pos[0]);
    if (old === next) return void run.no("Old and new volume group names must differ");
    const said = old;
    const twin = groups(h).find((n) => s.vgs[n].uuid === old);
    if (twin) {
      run.warn(`Processing VG ${twin} because of matching UUID ${old}`);
      old = twin;
      if (twin === next) return void run.no("New VG name must differ from the old VG name.");
    }
    const g = group(run, old);
    if (!g) return;
    if (s.vgs[next] && !s.vgs[next].gone) return void run.no(`New VG name "${next}" already exists`);
    if (g.sys) return void run.hint(PROTECTED(old));
    keep(run, old);
    // the same place in the list: the order in which the VGs are found does not change
    s.vgs = Object.fromEntries(Object.entries(s.vgs).filter(([n]) => n !== next).map(([n, x]) => [n === old ? next : n, x])); // prettier-ignore
    for (const p of g.pvs) if (seat(h, p)) s.pvs[p.dev].vg = next;
    commit(run, next);
    if (!run.test) h.vfs.remove(`/etc/lvm/backup/${old}`);
    run.say(`Volume group "${said}" successfully renamed to "${next}"`);
  });

  /** The VGs that were named, by name or @tag, or all of them; -S leaves only those that fit. */
  function picked(run, args = run.pos) {
    const { h, s } = run;
    const names = args.length
      ? args.flatMap((a) => (a[0] === "@" ? scanned(h).filter((n) => s.vgs[n].tags.includes(a.slice(1))) : [bare(a)]))
      : scanned(h);
    if (run.v.S) return names.filter((n) => s.vgs[n] && IG.lvmKit.fits(run, "vg", { vg: n }));
    for (const n of names)
      if (/\//.test(n)) {
        run.no(`Invalid volume group name ${n}.`, 3);
        run.no(`Run \`${run.name} --help' for more information.`, 3);
        return [];
      }
    return [...new Set(names)];
  }

  /** New extents: every number of the VG must be whole again. */
  function newExtents(run, name, g, pe) {
    if (pe === g.pe) {
      run.warn(`${run.rhel ? "WARNING: " : ""}Physical extent size of VG ${name} is already ${long(pe)}.`);
      return true;
    }
    if (!pe) return run.no("Physical extent size may not be zero") || false;
    if (Math.log2(pe) % 1 && (pe * 8) % 1)
      return run.no("Physical Extent size must be a multiple of 128.00 KiB when not a power of 2.") || false;
    const info = vgInfo(run.h, name);
    const k = g.pe / pe;
    if (pe > g.pe && (info.total * k) % 1) return run.no("New extent size is not a perfect fit") || false;
    const all = [
      [info.total, name, ""],
      [info.free, name, " free space"],
      ...info.pvs.flatMap((x) => [
        [x.total, x.p.dev, ""],
        [x.used, x.p.dev, " allocated space"],
        ...x.gaps.flatMap((gap) => [
          [gap.pe, x.p.dev, " PV segment start"],
          [gap.n, x.p.dev, " PV segment length"],
        ]),
      ]),
      ...g.lvs.flatMap((lv) => [
        [extents(lv), lv.name, ""],
        ...lv.seg.flatMap((x) => [
          [x.n, lv.name, " segment length"],
          [x.pe, lv.name, " pvseg start"],
        ]),
      ]),
    ];
    const odd = all.find(([n]) => (n * k) % 1);
    if (odd) return run.no(`New size ${odd[0] * g.pe * 2048} for ${odd[1]}${odd[2]} not an exact number of new extents.`) || false; // prettier-ignore
    for (const x of info.pvs) x.p.count = x.total * k;
    for (const lv of g.lvs) lv.seg = lv.seg.map((x) => ({ ...x, pe: x.pe * k, n: x.n * k }));
    g.pe = pe;
    return true;
  }
  define("vgchange", function (run) {
    const { h, f, v, pos } = run;
    const dot = run.rhel ? "." : "";
    const change = ["l", "p", "x", "deltag", "addtag", "s", "u", "alloc", "metadataprofile", "detachprofile", "vgmetadatacopies", "systemid", "locktype"].filter((k) => f[k] !== undefined); // prettier-ignore
    if (!change.length && ["a", "monitor", "poll", "refresh", "lockstart", "lockstop"].every((k) => f[k] === undefined))
      return void run.usage("Need one or more command options.");
    for (const name of picked(run, pos)) {
      const g = group(run, name, { lost: change.every((k) => /tag$|profile$/.test(k)) });
      if (!g) continue;
      const was = like(g);
      const steps = {
        l: () => {
          if (g.fixed) return run.no(`Volume group "${name}" must be resizeable to change MaxLogicalVolume`);
          if (v.l && v.l < visible(g).length)
            return run.no(`MaxLogicalVolume is less than the current number ${visible(g).length} of LVs for ${name}`);
          g.maxLv = v.l;
          return true;
        },
        p: () => {
          if (g.fixed) return run.no(`Volume group "${name}" must be resizeable to change MaxPhysicalVolumes`);
          if (v.p && v.p < g.pvs.length)
            return run.no(`MaxPhysicalVolumes is less than the current number ${g.pvs.length} of PVs for "${name}"`);
          g.maxPv = v.p;
          return true;
        },
        x: () => {
          if (g.fixed === !v.x) {
            run.warn(`${run.rhel ? "WARNING: " : ""}Volume group "${name}" is already ${v.x ? "" : "not "}resizeable`);
            return run.rhel ? true : ((run.code = 5), false);
          }
          g.fixed = !v.x;
          return true;
        },
        deltag: () => ((g.tags = g.tags.filter((t) => !v.deltag.includes(t))), true),
        addtag: () => ((g.tags = [...new Set([...g.tags, ...v.addtag])].sort()), true),
        s: () =>
          g.fixed && v.s.mib !== g.pe
            ? run.no(`Volume group "${name}" must be resizeable to change PE size`)
            : newExtents(run, name, g, v.s.mib),
        u: () => {
          if (g.lvs.some((lv) => !lv.off)) return run.no(`Volume group has active logical volumes${dot}`);
          g.uuid = newLvmId(h, name);
          return true;
        },
        alloc: () => {
          if (f.alloc === "inherit") return run.no("Volume Group allocation policy cannot inherit from anything");
          g.alloc = f.alloc;
          return true;
        },
        metadataprofile: () => run.no(`Failed to find profile configuration for ${f.metadataprofile}.`),
        systemid: () => run.no("Unable to set system ID."),
        locktype: () => {
          if (f.locktype === "none") return (run.warn(`New lock type none matches the current lock type none.`), true);
          return run.no("Using a shared lock type requires lvmlockd.");
        },
      };
      if (change.length) {
        if (g.sys && change.some((k) => /^[su]$/.test(k))) return void run.hint(PROTECTED(name));
        keep(run, name);
        if (!change.every((k) => !steps[k] || steps[k]())) {
          Object.assign(g, was);
          continue;
        }
        commit(run, name);
        run.say(`Volume group "${name}" successfully changed${dot}`);
      }
      if (f.a !== undefined) activated(run, name, g);
    }
  });
  const counted = (g) => g.lvs.filter((lv) => !lv.off).length;
  /** vgchange -a */
  function activated(run, name, g) {
    const { h, f } = run;
    if (/n$/.test(f.a)) {
      const first = g.lvs.find(busy);
      if (first) {
        run.no(`Logical volume ${name}/${first.name} ${busy(first)}`);
        return void run.no(
          `Can't deactivate volume group "${name}" with ${g.lvs.filter(busy).length} open logical volume(s)`,
        );
      }
      if (!run.test) for (const lv of g.lvs) if (!lv.of) stop(g, lv);
    } else
      for (const lv of [...g.lvs]) {
        if (lv.of || !lv.off || (lv.skip && !f.K)) continue;
        if (partial(h, g, lv) && !f.P && f.activationmode !== "partial")
          run.no(`Refusing activation of partial LV ${name}/${lv.name}.  Use '--activationmode partial' to override.`);
        else if (!run.test) start(h, g, lv);
      }
    run.say(`${counted(g)} logical volume(s) in volume group "${name}" now active`);
  }

  define("vgexport", function (run) {
    for (const name of picked(run)) {
      const g = group(run, name);
      if (!g) continue;
      if (counted(g)) {
        run.no(`Volume group "${name}" has active logical volumes`);
        continue;
      }
      keep(run, name);
      g.exported = true;
      commit(run, name);
      run.say(`Volume group "${name}" successfully exported`);
    }
  });
  define("vgimport", function (run) {
    for (const name of picked(run)) {
      const g = group(run, name, { exported: true, lost: !!run.f.f });
      if (!g) continue;
      if (!g.exported) {
        run.no(`Volume group "${name}" is not exported`);
        continue;
      }
      keep(run, name);
      g.exported = false;
      commit(run, name);
      run.say(`Volume group "${name}" successfully imported`);
    }
  });

  /** Can the volumes of two VGs live in one? */
  function compatible(run, from, to) {
    const { s } = run;
    const [a, b] = [s.vgs[from], s.vgs[to]];
    if (counted(a)) return run.no(`Logical volumes in "${from}" must be inactive`) || false;
    if (a.pe !== b.pe)
      return run.no(`Extent sizes differ: ${b.pe * 2048} (${to}) and ${a.pe * 2048} (${from})`) || false;
    if (b.maxPv && b.maxPv < a.pvs.length + b.pvs.length)
      return run.no(`Maximum number of physical volumes (${b.maxPv}) exceeded  for "${to}" and "${from}"`) || false;
    if (b.maxLv && b.maxLv < a.lvs.length + b.lvs.length)
      return run.no(`Maximum number of logical volumes (${b.maxLv}) exceeded  for "${to}" and "${from}"`) || false;
    const twin = b.lvs.find((x) => a.lvs.some((y) => y.name === x.name));
    if (twin) return run.no(`Duplicate logical volume name "${twin.name}" in "${to}" and "${from}"`) || false;
    return true;
  }
  define("vgmerge", function (run) {
    const { h, s, pos } = run;
    const to = bare(pos[0]);
    for (const text of pos.slice(1)) {
      const from = bare(text);
      if (from === to) {
        run.no(`Duplicate volume group name "${from}"`);
        continue;
      }
      // the first in the alphabet is locked first
      const [one, two] = [from, to].sort();
      if (!group(run, one) || !group(run, two) || !compatible(run, from, to)) continue;
      if (s.vgs[from].sys) return void run.hint(PROTECTED(from));
      keep(run, from);
      keep(run, to);
      const [a, b] = [s.vgs[from], s.vgs[to]];
      for (const p of a.pvs) {
        b.pvs.push(p);
        if (seat(h, p)) s.pvs[p.dev].vg = to;
      }
      b.lvs.push(...a.lvs);
      delete s.vgs[from];
      for (const p of [...a.pvs].sort((x, y) => (x.dev < y.dev ? -1 : 1)))
        run.warn(`WARNING: updating old metadata to ${b.seq + 1} on ${p.dev} for VG ${to}.`);
      commit(run, to);
      if (!run.test) h.vfs.remove(`/etc/lvm/backup/${from}`);
      run.say(`Volume group "${from}" successfully merged into "${to}"`);
    }
  });
  define("vgsplit", function (run) {
    const { h, s, f, v, pos } = run;
    const [from, to] = pos.map(bare);
    if (from === to) return void run.no(`Duplicate volume group name "${from}"`);
    const old = !!s.vgs[to] && !s.vgs[to].gone;
    if (!old && nameFault(to)) {
      run.no(nameFault(to));
      return void run.no(`Invalid vg name ${to}.`);
    }
    if (old && !group(run, to)) return void run.no(`Failed to read VG ${to}.`);
    if (!group(run, from)) return void run.no(`Failed to read VG ${to}.`);
    const g = s.vgs[from];
    if (old) {
      if (["alloc", "p", "l", "vgmetadatacopies"].some((k) => f[k] !== undefined))
        return void run.no(`Volume group "${to}" exists, but new VG option specified`);
      if (!compatible(run, from, to)) return;
    } else if (!freshName(run, to)) return;
    // which PVs go: those that were named, or all that the named volume lies on
    let go = [];
    if (f.n) {
      const lv = g.lvs.find((x) => x.name === split(f.n).pop());
      if (!lv) return void run.no(`Logical volume ${split(f.n).pop()} not in volume group ${from}`);
      go = g.pvs.filter((p) => lv.seg.some((x) => x.pv === p.uuid));
    } else
      for (const dev of pos.slice(2)) {
        const p = g.pvs.find((x) => x.dev === dev && !go.includes(x));
        if (!p) return void run.no(`Physical volume ${dev} not in volume group ${from}`);
        go.push(p);
      }
    if (g.fixed) return void run.no(`Volume group ${from} is not resizeable.`);
    const on = (lv) => lv.seg.filter((x) => go.some((p) => p.uuid === x.pv)).length;
    const lvs = g.lvs.filter(on);
    for (const lv of lvs) {
      if (!lv.off) return void run.no(`Logical volume ${from}/${lv.name} must be inactive.`);
      if (on(lv) < lv.seg.length) return void run.no(`Can't split LV ${lv.name} between two Volume Groups`);
    }
    const apart = g.lvs.find((lv) => lv.of && lvs.includes(lv) !== lvs.includes(originOf(g, lv)));
    if (apart) return void run.no(`Can't split snapshot ${apart.name} between two Volume Groups`);
    if (go.some((p) => p.sys)) return void run.hint(PROTECTED(from));
    keep(run, from);
    if (!old) {
      s.vgs[to] = newGroup(h, to, g.pe);
      Object.assign(s.vgs[to], { maxLv: v.l ?? g.maxLv, maxPv: v.p ?? g.maxPv, alloc: f.alloc || g.alloc });
    }
    keep(run, to);
    const next = s.vgs[to];
    g.pvs = g.pvs.filter((p) => !go.includes(p));
    g.lvs = g.lvs.filter((lv) => !lvs.includes(lv));
    next.pvs.push(...go);
    next.lvs.push(...lvs);
    for (const p of go) if (seat(h, p)) s.pvs[p.dev].vg = to;
    commit(run, to);
    if (g.pvs.length) commit(run, from);
    else delete s.vgs[from];
    commit(run, to);
    run.say(`${old ? "Existing" : "New"} volume group "${to}" successfully split from "${from}"`);
  });

  define("vgck", function (run) {
    const { h, f } = run;
    for (const name of picked(run)) {
      const g = group(run, name, { lost: true });
      if (!g) continue;
      const lost = g.pvs.filter((p) => !seat(h, p)).length;
      if (lost) run.no(`The volume group is missing ${lost} physical volumes.`);
      else if (f.updatemetadata) commit(run, name);
    }
  });
  define("vgmknodes", function (run) {
    for (const text of run.pos) group(run, split(text)[0], { lost: true, exported: true });
  });
  define("vgconvert", function (run) {
    for (const name of picked(run)) if (group(run, name)) run.say(`Volume group ${name} successfully converted`);
  });
  define("vgimportclone", function (run) {
    for (const dev of run.pos) {
      const label = run.s.pvs[dev];
      if (!findVol(run.h, dev)) return void run.no(`Failed to find device ${dev}.`);
      if (!label || !label.vg)
        return void run.no(`${label ? "No VG found on" : "Failed to find a PV on"} device ${dev}.`);
    }
    run.hint(IG.t("ℹ この操作は再現していません。"));
  });

  /* ---------------------------------------------------------------- backups */
  define("vgcfgbackup", function (run) {
    const { h, f, ctx } = run;
    for (const name of picked(run)) {
      const g = group(run, name, { lost: true, exported: true });
      if (!g) continue;
      const file = f.f ? ctx.resolve(f.f.replace(/%s/g, name)) : `/etc/lvm/backup/${name}`;
      const line = `Created *after* executing '${run.line}'`;
      if (!run.test && !h.vfs.isDir(file.replace(/\/[^/]*$/, "") || "/"))
        return void run.no(`${file.replace(/[^/]*$/, "")}: open failed: No such file or directory`);
      if (!run.test) save(h, file, metadata(h, name, g, line));
      run.say(`Volume group "${name}" successfully backed up.`);
    }
  });
  /** Reads what metadata() wrote: { name, title, time, g }, or null */
  function readBack(text) {
    const root = /^([\w.+-]+) \{$/m.exec(text);
    if (!root || !/^contents = "Text Format Volume Group"/m.test(text)) return null;
    // sections { … }, values: numbers, "words" and [lists]
    const tokens = text.slice(root.index + root[1].length).replace(/#.*$/gm, "").match(/"[^"]*"|[{}[\]=,]|[\w.+-]+/g); // prettier-ignore
    let at = 0;
    const value = () => {
      const t = tokens[at++];
      if (t !== "[") return t[0] === '"' ? t.slice(1, -1) : Number(t);
      const list = [];
      while (tokens[at] !== "]" && at < tokens.length) {
        if (tokens[at] === ",") at++;
        else list.push(value());
      }
      at++;
      return list;
    };
    const section = () => {
      const x = {};
      at++;
      while (at < tokens.length && tokens[at] !== "}") {
        const key = tokens[at++];
        if (tokens[at] === "{") x[key] = section();
        else {
          at++;
          x[key] = value();
        }
      }
      at++;
      return x;
    };
    const x = section();
    if (!x.id || !x.physical_volumes) return null;
    const pick = (form) => (form.exec(text) || [])[1];
    const pe = x.extent_size / 2048;
    const pvs = Object.values(x.physical_volumes).map((p) => ({ uuid: p.id, dev: p.device, mib: p.dev_size / 2048, fixed: !(p.status || []).includes("ALLOCATABLE"), tags: p.tags || [] })); // prettier-ignore
    const names = Object.keys(x.physical_volumes);
    const lvs = [];
    const snaps = [];
    for (const [name, lv] of Object.entries(x.logical_volumes || {})) {
      const segs = Object.keys(lv).filter((k) => /^segment\d+$/.test(k)).map((k) => lv[k]); // prettier-ignore
      if (segs[0] && segs[0].type === "snapshot") {
        snaps.push({ of: segs[0].origin, cow: segs[0].cow_store || segs[0].merging_store, merging: !!segs[0].merging_store, id: lv.id }); // prettier-ignore
        continue;
      }
      const seg = segs.map((y) => ({ pv: pvs[names.indexOf(y.stripes[0])].uuid, pe: y.stripes[1], n: y.extent_count }));
      lvs.push({ name, lvid: lv.id, ro: !lv.status.includes("WRITE"), skip: (lv.flags || []).includes("ACTIVATION_SKIP"), tags: lv.tags || [], alloc: lv.allocation_policy || "inherit", created: lv.creation_time * 1000, host: lv.creation_host, seg: joined(seg), mib: sum(seg, (y) => y.n) * pe }); // prettier-ignore
    }
    for (const y of snaps) Object.assign(lvs.find((lv) => lv.name === y.cow) || {}, { of: y.of, merging: y.merging, pair: y.id }); // prettier-ignore
    return {
      name: root[1],
      title: pick(/^description = "(.*)"$/m) || "",
      time: pick(/^creation_time = \d+\t# (.*)$/m) || "",
      g: { uuid: x.id, pe, seq: x.seqno, maxLv: x.max_lv, maxPv: x.max_pv, exported: x.status.includes("EXPORTED"), fixed: !x.status.includes("RESIZEABLE"), alloc: x.allocation_policy || "normal", tags: x.tags || [], pvs, lvs }, // prettier-ignore
    };
  }
  define("vgcfgrestore", function* (run) {
    const { h, s, f, ctx } = run;
    const name = bare(run.pos[0] || "");
    const file = f.f ? ctx.resolve(f.f) : `/etc/lvm/backup/${name}`;
    if (f.l) {
      const show = (path, about = path) => {
        const x = readBack(h.vfs.read(path) || "");
        if (!x || (name && x.name !== name)) return false;
        run.print(
          ` \n  File:\t\t${about}\n  VG name:    \t${x.name}\n  Description:\t${x.title}\n  Backup Time:\t${x.time}\n`,
        );
        return true;
      };
      if (f.f) return void (h.vfs.isFile(file) ? show(file) : (run.no(`${f.f}: stat failed: No such file or directory`), run.no("Couldn't read volume group metadata from file."))); // prettier-ignore
      const list = h.vfs.isDir("/etc/lvm/archive") ? h.vfs.children("/etc/lvm/archive") : [];
      const own = list.filter((x) => x.name.replace(/_\d+-\d+\.vg$/, "") === name);
      if (!own.length) run.print("No archives found in /etc/lvm/archive.");
      for (const x of own) show(x.path);
      if (h.vfs.isFile(`/etc/lvm/backup/${name}`)) show(`/etc/lvm/backup/${name}`);
      return;
    }
    const now = s.vgs[name] && !s.vgs[name].gone ? s.vgs[name] : null;
    const active = now ? now.lvs.filter((lv) => !lv.off) : [];
    if (now && now.sys) return void run.hint(PROTECTED(name));
    if (active.length) {
      run.warn(`Volume group ${name} has active volume: ${active.map((lv) => lv.name).join(" ")}.`);
      run.warn(`WARNING: Found ${active.length} active volume(s) in volume group "${name}".`);
      run.warn("Restoring VG with active LVs, may cause mismatch with its metadata.");
      const go = yield* run.ask(`Do you really want to proceed with restore of volume group "${name}", while ${active.length} volume(s) are active? [y/n]: `); // prettier-ignore
      if (!go) return void run.no("Restore aborted.");
    }
    const back = h.vfs.isFile(file) ? readBack(h.vfs.read(file)) : null;
    if (!back || back.name !== name) {
      if (!h.vfs.isFile(file)) run.no(`${f.f || file}: stat failed: No such file or directory`);
      run.no(`${run.rhel ? "WARNING: c" : "C"}ouldn't read volume group metadata from file.`);
      run.no(`Failed to read VG ${name} from ${f.f || file}`);
      return void run.no("Restore failed.");
    }
    const lost = back.g.pvs.filter((p) => !Object.values(s.pvs).some((x) => x.uuid === p.uuid));
    if (lost.length) {
      for (const p of lost) run.no(`Couldn't find device with uuid ${p.uuid}.`);
      run.no(`Cannot restore Volume Group ${name} with ${lost.length} PVs marked as missing.`);
      return void run.no("Restore failed.");
    }
    if (run.test) return void run.say(`Restored volume group ${name}.`);
    // volumes that are still there keep what they hold; the others find what lies on the disk when they start
    const next = back.g;
    if (now) for (const lv of now.lvs) if (!next.lvs.some((x) => x.lvid === lv.lvid)) leave(h, now, lv);
    next.lvs = next.lvs.map((lv) => {
      const old = now && now.lvs.find((x) => x.lvid === lv.lvid);
      return old ? Object.assign(old, lv) : { ...lv, off: true, dm: null, back: true };
    });
    for (const p of next.pvs) Object.assign(s.pvs[seat(h, p) || p.dev], { vg: name });
    if (now) {
      for (const p of now.pvs) if (seat(h, p) && !next.pvs.some((x) => x.uuid === p.uuid)) s.pvs[p.dev].vg = null;
      next.seq = Math.max(now.seq, next.seq) + 1;
    } else next.seq++;
    s.vgs[name] = next;
    save(h, `/etc/lvm/backup/${name}`, metadata(h, name, next, `Created *after* executing '${run.line}'`));
    run.say(`Restored volume group ${name}.`);
  });

  /** What the files with the other commands and storage.js use */
  IG.lvmKit = { MiB, sized, long, sizeArg, extentsArg, tableOf, helpText, versionText, VERSION, Run, define, sum, now, newLvmId, seat, extents, devices, vgInfo, groups, scanned, begins, leave, found, settle, joined, allocate, lay, shorten, chosen, nextNumber, start, stop, busy, opened, snapshotsOf, originOf, usedBy, merge, drop, nameFault, split, bare, group, noGroup, picked, known, tellMissing, partial, metadata, keep, commit, save, listedDevices, writeDevices, deviceEntry, deviceLine, hidden, cleared, counted, like, DEVICES, SEGTYPES }; // prettier-ignore
  K.vgInfo = vgInfo;
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
