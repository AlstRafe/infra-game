/* GNU coreutils-style file commands: ls cp mv rm mkdir rmdir touch ln readlink realpath stat
 * file chmod chown chgrp du df cat tac head tail wc tee basename dirname mktemp truncate dd
 * fallocate tree find md5sum/sha*sum base64 seq yes sleep env/printenv whoami id groups
 * uname hostname uptime nproc and the editor launchers (vi/vim/nano/less). */
(function (IG) {
  "use strict";
  const U = IG.util;
  const VFS = IG.VFS;
  const C = (IG.commands = IG.commands || {});

  /* ---------------- helpers */
  function out() {
    const o = { so: "", se: "", code: 0 };
    o.o = (t) => {
      o.so += t;
    };
    o.e = (t, code = 1) => {
      o.se += t.endsWith("\n") ? t : t + "\n";
      o.code = code;
    };
    o.r = () => ({ stdout: o.so, stderr: o.se, code: o.code });
    return o;
  }
  const lines = (t) => {
    const l = String(t).split("\n");
    if (l[l.length - 1] === "") l.pop();
    return l;
  };
  const join = (l) => (l.length ? l.join("\n") + "\n" : "");
  // parse flags: returns {f:{}, pos:[]} supporting -abc, --long, --long=val, and value flags
  function opts(argv, valueFlags = "", longValue = []) {
    const f = {},
      pos = [];
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (a === "--") {
        pos.push(...argv.slice(i + 1));
        break;
      }
      if (/^--[\w-]+/.test(a)) {
        const eq = a.indexOf("=");
        const k = eq > 0 ? a.slice(2, eq) : a.slice(2);
        if (eq > 0) f[k] = a.slice(eq + 1);
        else if (longValue.includes(k)) f[k] = argv[++i];
        else f[k] = true;
        continue;
      }
      if (/^-\d[a-zA-Z]*$/.test(a) && !valueFlags.includes("#")) {
        for (const ch of a.slice(1)) f[ch] = true;
        continue;
      } // e.g. ls -1, ls -1tr
      if (/^-[^-\d]/.test(a) || (/^-\d/.test(a) && valueFlags.includes("#"))) {
        for (let j = 1; j < a.length; j++) {
          const ch = a[j];
          if (valueFlags.includes(ch)) {
            f[ch] = a.slice(j + 1) || argv[++i];
            break;
          }
          if (/\d/.test(ch) && valueFlags.includes("#")) {
            f["#"] = a.slice(j);
            break;
          }
          f[ch] = (f[ch] === true ? 1 : f[ch] || 0) + 1 > 1 ? (f[ch] || 0) + 1 : true;
        }
        continue;
      }
      pos.push(a);
    }
    return { f, pos };
  }
  IG.cliOpts = opts;
  const umask = (ctx) => ctx.shell.mask();
  const owner = (ctx, dir) => ({
    owner: ctx.user,
    group: ctx.group,
    mode: (dir ? 0o777 : 0o666) & ~umask(ctx),
  });
  const tty = (ctx) => !!(ctx.io && ctx.io.fd && ctx.io.fd[1] && ctx.io.fd[1].term);
  function modeStr(n) {
    const t = n.type === "d" ? "d" : n.type === "l" ? "l" : n.dev ? (n.block ? "b" : "c") : n.fifo ? "p" : "-";
    const m = n.mode;
    const r = (b, ch) => (m & b ? ch : "-");
    let s =
      t +
      r(0o400, "r") +
      r(0o200, "w") +
      r(0o100, "x") +
      r(0o40, "r") +
      r(0o20, "w") +
      r(0o10, "x") +
      r(0o4, "r") +
      r(0o2, "w") +
      r(0o1, "x");
    if (m & 0o4000) s = s.slice(0, 3) + (m & 0o100 ? "s" : "S") + s.slice(4);
    if (m & 0o2000) s = s.slice(0, 6) + (m & 0o10 ? "s" : "S") + s.slice(7);
    if (m & 0o1000) s = s.slice(0, 9) + (m & 0o1 ? "t" : "T");
    return s;
  }
  IG.modeStr = modeStr;
  function human(n, si) {
    const u = ["", "K", "M", "G", "T"];
    let i = 0;
    let v = n;
    const base = si ? 1000 : 1024;
    while (v >= base && i < u.length - 1) {
      v /= base;
      i++;
    }
    if (i === 0) return String(Math.round(v));
    return (v < 10 ? (Math.ceil(v * 10) / 10).toFixed(1) : String(Math.ceil(v))) + u[i];
  }
  IG.humanSize = human;
  const INODES = new WeakMap(); // the number belongs to the file: it stays when the name changes
  function inode(node, path) {
    if (!INODES.has(node)) INODES.set(node, 100000 + (U.hash(path) % 900000));
    return INODES.get(node);
  }
  IG.inode = inode;
  /** A name in a message: the coreutils put it in quotes when a shell would need them, BusyBox and others do not. */
  const plainly = (ctx, name) => (ctx.inside && ctx.inside.system.applets ? name : IG.quotef(name));
  const BARE = new Set(["sed", "awk", "grep", "diff", "cmp", "jq", "strings", "column", "rev"]);
  const STDIN = /^\/(dev\/stdin|dev\/fd\/0|proc\/self\/fd\/0)$/;
  // read files (or stdin) for text filters. returns {texts:[{name,text}], errs}
  function inputs(ctx, files, cmd, want) {
    const shown = (f) => (BARE.has(cmd) ? f : plainly(ctx, f));
    const res = { texts: [], errs: [] };
    if (!files.length) {
      res.texts.push({ name: "-", text: ctx.stdin });
      return res;
    }
    for (const f of files) {
      if (f === "-" || STDIN.test(f)) {
        res.texts.push({ name: f, text: ctx.stdin });
        continue;
      }
      const p = ctx.resolve(f);
      const fs = ctx.vfs;
      if (!fs.exists(p)) {
        res.errs.push(`${cmd}: ${shown(f)}: ${IG.whyLost(ctx, f)}`);
        continue;
      }
      if (fs.isDir(p)) {
        res.errs.push(`${cmd}: ${shown(f)}: Is a directory`);
        continue;
      }
      if (!ctx.shell.canRead(p)) {
        res.errs.push(`${cmd}: ${shown(f)}: Permission denied`);
        continue;
      }
      const n = fs.node(p);
      if (n.dev) {
        // what /dev/urandom shows on the screen is only noise: a few characters of it are enough
        const h = fs === ctx.host.vfs ? ctx.host : null;
        res.texts.push({ name: f, text: IG.device.read(h, p, want ?? (tty(ctx) ? 256 : undefined)) });
        continue;
      }
      res.texts.push({ name: f, text: decode(n) });
    }
    return res;
  }
  // archives / binaries store a marker; show something plausible when catted
  function decode(n) {
    return n.content;
  }
  IG.readInputs = inputs;
  IG.cliOut = out;
  // Why a command may not write the file p (null when it may): the checks of a > redirection.
  function cannotWrite(ctx, p) {
    if (ctx.vfs.isDir(p)) return "Is a directory";
    if (!ctx.vfs.isDir(VFS.parent(p))) return "No such file or directory";
    if (!ctx.shell.canWrite(p)) return ctx.shell.refusal(p);
    return null;
  }
  IG.cannotWrite = cannotWrite;

  /* ================================================================ file ops */
  const FILE = { "brief": "b", "mime": "i", "mime-type": "", "mime-encoding": "", "dereference": "L", "no-dereference": "h", "special-files": "s", "files-from": "f", "separator": "F", "no-pad": "N", "print0": "0", "keep-going": "k", "raw": "r", "uncompress": "z", "version": "v", "help": "" }; // prettier-ignore
  const MIMES = [
    [/^(setuid|setgid|sticky|, )*directory$/, "inode/directory", 1],
    [/^symbolic link/, "inode/symlink", 1],
    [/^block special/, "inode/blockdevice", 1],
    [/^character special/, "inode/chardevice", 1],
    [/^fifo/, "inode/fifo", 1],
    [/^socket$/, "inode/socket", 1],
    [/^empty$/, "inode/x-empty", 1],
    [/^ELF/, "application/x-pie-executable", 1],
    [/^XZ/, "application/x-xz", 1],
    [/^bzip2/, "application/x-bzip2", 1],
    [/^Zstandard/, "application/zstd", 1],
    [/^gzip/, "application/gzip", 1],
    [/^POSIX tar/, "application/x-tar", 1],
    [/^Zip/, "application/zip", 1],
    [/^data$|filesystem|swap file|LVM2|boot sector/, "application/octet-stream", 1],
    [/shell script/, "text/x-shellscript", 0],
    [/^Python/, "text/x-script.python", 0],
    [/^JSON/, "application/json", 0],
    [/^HTML/, "text/html", 0],
    [/./, "text/plain", 0],
  ];
  C.file = (argv, ctx) => {
    const h = ctx.host;
    const { f, pos, bad } = IG.getopt(argv, "bchiklLm:Nnprsvz0dEe:F:f:P:SZ", FILE);
    if (bad || (!pos.length && !f.v && !f.f)) {
      ctx.err(`${bad ? `file: ${bad}\n` : ""}Usage: file [-bcCdEhikLlNnprsSvzZ0] [--apple] [--extension] [--mime-encoding]\n            [--mime-type] [-e <testname>] [-F <separator>]  [-f <namefile>]\n            [-m <magicfiles>] [-P <parameter=value>] [--exclude-quiet]\n            <file> ...\n       file -C [-m <magicfiles>]\n       file [--help]\n`); // prettier-ignore
      return 1;
    }
    if (f.v) {
      const at = h.os === "rhel" ? "5.39" : /24\.04/.test(h.osPretty) ? "5.45" : "5.41";
      return `file-${at}\nmagic file from ${h.os === "rhel" ? "/etc/magic:/usr/share/misc/magic" : "/etc/magic:/usr/share/misc/magic"}\n`;
    }
    const names = f.f ? lines(ctx.vfs.read(ctx.resolve(f.f)) || "").concat(pos) : pos;
    const wide = Math.max(...names.map((x) => IG.cells(x)));
    const follow = f.L && !f.h;
    for (const t of names) {
      let kind = kindOfFile(ctx, t, { special: f.s, follow });
      if (f.i || f["mime-type"] || f["mime-encoding"]) {
        const [, mime, binary] = MIMES.find(([re]) => /** @type {RegExp} */ (re).test(kind));
        const set = binary ? "binary" : /UTF-8/.test(kind) ? "utf-8" : "us-ascii";
        if (!/^cannot open/.test(kind)) kind = f.i ? `${mime}; charset=${set}` : f["mime-type"] ? String(mime) : set;
      }
      const gap = f.N ? "" : " ".repeat(wide - IG.cells(t));
      ctx.out(f.b ? `${kind}\n` : `${t}${f.F || ":"}${gap} ${kind}\n`);
    }
    return 0;
  };
  /** What `file` says about one path. special: -s, also what is on a device; follow: -L */
  function kindOfFile(ctx, t, { special, follow }) {
    const p = ctx.resolve(t);
    const fs = ctx.vfs;
    const ln = follow ? fs.node(p) : fs.lnode(p);
    if (!ln) return `cannot open \`${t}' (No such file or directory)`;
    const bits = [ln.mode & 0o4000 && "setuid", ln.mode & 0o2000 && "setgid", ln.mode & 0o1000 && "sticky"].filter(Boolean).join(", "); // prettier-ignore
    if (ln.type === "l") return `${fs.exists(p) ? "" : "broken "}symbolic link to ${ln.target}`;
    if (ln.type === "d") return `${bits ? `${bits}, ` : ""}directory`;
    if (ln.fifo) return "fifo (named pipe)";
    if (ln.socket) return "socket";
    if (ln.dev && special) {
      if (!ctx.shell.canRead(p)) return "no read permission";
      return IG.deviceKind(fs === ctx.host.vfs ? ctx.host : null, p);
    }
    if (ln.dev) return `${ln.block ? "block" : "character"} special (${(ln.rdev || "1, 3").replace(", ", "/")})`;
    const c = ln.content;
    if (!ctx.shell.canRead(p)) return `${ln.mode & 0o111 ? "executable, " : ""}regular file, no read permission`;
    if (!c.length && !ln.size) return "empty";
    if (!c.length || /^\0+$/.test(c)) return "data";
    if (c === "\x7fELF")
      return "ELF 64-bit LSB pie executable, x86-64, version 1 (SYSV), dynamically linked, interpreter /lib64/ld-linux-x86-64.so.2, stripped";
    if (c.startsWith("\xfd7zXZSIM")) return "XZ compressed data, checksum CRC64";
    if (c.startsWith("BZhSIM")) return "bzip2 compressed data, block size = 900k";
    if (c.startsWith("\x28\xb5\x2f\xfdSIM")) return "Zstandard compressed data (v0.8+), Dictionary ID: None";
    if (c.startsWith("\x1f\x8bSIMGZ"))
      return "gzip compressed data, from Unix, original size modulo 2^32 " + c.length * 3;
    if (c.startsWith("SIMTAR\n")) return "POSIX tar archive (GNU)";
    if (c.startsWith("PK\x03\x04SIM")) return "Zip archive data, at least v2.0 to extract, compression method=deflate";
    if (/^#!.*\b(ba)?sh\b/.test(c))
      return `${/bash/.test(c.split("\n")[0]) ? "Bourne-Again shell script" : "POSIX shell script"}, ASCII text executable`;
    if (/^#!.*python/.test(c)) return "Python script, ASCII text executable";
    if (/^\s*[{[]/.test(c)) {
      try {
        JSON.parse(c);
        return "JSON text data";
      } catch (e) {
        // no JSON: a text as any other
      }
    }
    if (/^-----BEGIN (OPENSSH|RSA|EC) PRIVATE KEY/.test(c)) return "OpenSSH private key";
    if (/^ssh-(ed25519|rsa) /.test(c)) return "OpenSSH ED25519 public key";
    if (/^<!doctype html|^<html/i.test(c)) return "HTML document, ASCII text";
    if (/[^\x00-\x7f]/.test(c)) return "Unicode text, UTF-8 text";
    if (/\0/.test(c)) return "data";
    const rows = c.split("\n");
    const long = Math.max(...rows.map((l) => l.length));
    const more = [];
    if (/\r\n/.test(c)) more.push("with CRLF line terminators");
    else if (!c.includes("\n")) more.push("with no line terminators");
    if (long > 300) more.unshift(longLines(ctx, long));
    return `ASCII text${more.length ? `, ${more.join(", ")}` : ""}`;
  }
  /** Ubuntu's `file` also tells how long the longest line is. */
  const longLines = (ctx, n) => `with very long lines${ctx.host.os === "rhel" ? "" : ` (${n})`}`;
  C.fallocate = (argv, ctx) => {
    const { f, pos } = opts(argv, "l", ["length"]);
    const o = out();
    const spec = String(f.l || f.length || "");
    const m = spec.match(/^(\d+)([KMGT]?)/i);
    if (!m || !pos[0]) {
      o.e("fallocate: no length argument specified\nTry 'fallocate --help' for more information.");
      return o.r();
    }
    const p = ctx.resolve(pos[0]);
    if (!ctx.shell.canWrite(p)) {
      o.e(`fallocate: cannot open ${pos[0]}: Permission denied`);
      return o.r();
    }
    const size =
      Number(m[1]) * { "": 1, "K": 1024, "M": 1024 ** 2, "G": 1024 ** 3, "T": 1024 ** 4 }[m[2].toUpperCase()];
    if (ctx.host && size > ctx.host.diskGiB * 1024 ** 3 - ctx.host.diskUsedBytes()) {
      o.e(`fallocate: fallocate failed: No space left on device`);
      return o.r();
    }
    ctx.vfs.write(p, "", Object.assign(owner(ctx), { size }));
    ctx.world.reconcile();
    return o.r();
  };
  C.uuidgen = () => U.uuid() + "\n";
  C.tree = (argv, ctx) => {
    const { f, pos } = opts(argv, "LIP");
    const o = out();
    const roots = pos.length ? pos : ["."];
    const fs = ctx.vfs;
    const max = f.L ? Number(f.L) : Infinity;
    let nd = 0,
      nf = 0;
    for (const r of roots) {
      const p = ctx.resolve(r);
      if (!fs.isDir(p)) {
        o.o(`${r}  [error opening dir]\n`);
        continue;
      }
      o.o((tty(ctx) ? `\x1b[01;34m${r}\x1b[0m` : r) + "\n");
      const walk = (dir, pre, depth) => {
        if (depth > max) return;
        let kids = fs.children(dir).filter((k) => f.a || !k.name.startsWith("."));
        if (f.d) kids = kids.filter((k) => k.dir);
        if (f.I) {
          const re = IG.bash.globRe(f.I);
          kids = kids.filter((k) => !re.test(k.name));
        }
        kids.forEach((k, i) => {
          const last = i === kids.length - 1;
          const c = !tty(ctx) ? "" : k.dir ? "01;34" : k.link ? "01;36" : k.node.mode & 0o111 ? "01;32" : "";
          const nm = (c ? `\x1b[${c}m${k.name}\x1b[0m` : k.name) + (k.link ? " -> " + k.node.target : "");
          o.o(pre + (last ? "└── " : "├── ") + (f.h ? `[${human(k.size).padStart(4)}]  ` : "") + nm + "\n");
          if (k.dir) {
            nd++;
            walk(k.path, pre + (last ? "    " : "│   "), depth + 1);
          } else nf++;
        });
      };
      walk(p, "", 1);
    }
    o.o(`\n${nd} director${nd === 1 ? "y" : "ies"}${f.d ? "" : `, ${nf} file${nf === 1 ? "" : "s"}`}\n`);
    return o.r();
  };
  const DU = { "all": "a", "apparent-size": "", "block-size": "B", "bytes": "b", "count-links": "l", "dereference": "L", "dereference-args": "D", "exclude": ":", "exclude-from": "X", "files0-from": ":", "human-readable": "h", "inodes": "", "max-depth": "d", "no-dereference": "P", "null": "0", "one-file-system": "x", "separate-dirs": "S", "si": "", "summarize": "s", "threshold": "t", "time": "?", "time-style": ":", "total": "c" }; // prettier-ignore
  C.du = (argv, ctx) => {
    const { f, pos, said, bad } = IG.getopt(argv, "0abcd:hHklmst:xB:DLPSX:", DU);
    const { vfs: fs } = ctx;
    let code = 0;
    const no = (text) => {
      ctx.err(`du: ${text}\n`);
      code = 1;
      return { stdout: "", stderr: "", code };
    };
    const TRY = "\nTry 'du --help' for more information.";
    if (bad) return no(bad + TRY);
    /** @type {[number, string]} */
    let unit = [1024, ""];
    let base = 0; // -h: 1024, --si: 1000
    let real = f["apparent-size"] !== undefined;
    for (const [k, v] of said) {
      if (k === "h" || k === "si") base = k === "h" ? 1024 : 1000;
      else if (k === "b" || k === "k" || k === "m")
        [unit, base, real] = [[{ b: 1, k: 1024, m: 1048576 }[k], ""], 0, real || k === "b"]; // prettier-ignore
      else if (k === "B") {
        if (v === "human-readable" || v === "si") base = v === "si" ? 1000 : 1024;
        else if (IG.blockSize(v)) [unit, base] = [IG.blockSize(v), 0];
        else return no(`invalid -B argument '${v}'`);
      }
    }
    let least = -Infinity;
    if (f.t !== undefined) {
      const size = IG.blockSize(f.t.replace(/^[-+]/, ""));
      if (!size) return no(`invalid -t argument '${f.t}'`);
      least = (f.t.startsWith("-") ? -1 : 1) * Number(size[0]);
    }
    let deep = Infinity;
    if (f.d !== undefined) {
      if (!/^\d+$/.test(f.d)) return no(`invalid maximum depth ‘${f.d}’${TRY}`);
      deep = Number(f.d);
    }
    if (f.s) {
      if (f.a) return no(`cannot both summarize and show all entries${TRY}`);
      if (f.d !== undefined && deep) return no(`warning: summarizing conflicts with --max-depth=${deep}${TRY}`);
      if (f.d !== undefined) ctx.err("du: warning: summarizing is the same as using --max-depth=0\n");
      deep = 0;
    }
    const skip = said.filter(([k]) => k === "exclude").map(([, v]) => IG.bash.globRe(v));
    const links = (said.filter(([k]) => /^[LPDH]$/.test(k)).pop() || [""])[0];
    const line = (sum, name) => {
      if (!f.inodes && (least < 0 ? sum.bytes > -least : sum.bytes < least)) return;
      const n = f.inodes ? sum.files : sum.bytes;
      const size = f.inodes ? String(n) : base ? IG.ceilSize(n, base) : `${Math.ceil(n / unit[0])}${n ? unit[1] : ""}`; // prettier-ignore
      const when = f.time === undefined ? "" : `\t${IG.strftime({ "full-iso": "%F %T.%N %z", "iso": "%F" }[f["time-style"]] || (/^\+/.test(f["time-style"] || "") ? f["time-style"].slice(1) : "%F %R"), sum.time, IG.zoneFor(ctx, sum.time))}`; // prettier-ignore
      ctx.out(`${size}${when}\t${name}${f[0] ? "\0" : "\n"}`);
    };
    const seen = new Set(); // what has several names, or is asked for twice, counts once
    const add = (a, b) => {
      a.bytes += b.bytes;
      a.files += b.files;
      a.time = Math.max(a.time, b.time);
    };
    /** The size of an entry with all that is in it; null when it does not count. */
    const visit = (path, name, depth) => {
      const n = links === "L" || (depth === 0 && (/^[DH]$/.test(links) || /.\/$/.test(name))) ? fs.node(path) || fs.lnode(path) : fs.lnode(path); // prettier-ignore
      if (skip.some((re) => re.test(name) || re.test(VFS.base(path)))) return null;
      if (n.type === "d" || (n.hard && !f.l) || depth === 0) {
        if (seen.has(n) && !(f.l && n.type !== "d")) return null;
        seen.add(n);
      }
      const own = { bytes: real ? (n.type === "d" ? 4096 : fs.fileSize(n)) : fs.blocks(n) * 1024, files: 1, time: n.mtime }; // prettier-ignore
      if (n.type !== "d") {
        if ((f.a && depth <= deep) || !depth) line(own, name);
        return own;
      }
      const all = Object.assign({}, own); // for the folders above
      if (!ctx.host.allowed(ctx.user, n, "r")) no(`cannot read directory '${name}': Permission denied`);
      else
        for (const k of fs.children(path)) {
          const sum = visit(k.path, `${name.replace(/(.)\/+$/, "$1").replace(/^\/$/, "")}/${k.name}`, depth + 1);
          if (!sum) continue;
          add(all, sum);
          if (!f.S || !k.dir) add(own, sum);
        }
      if (depth <= deep) line(f.S ? own : all, name);
      return all;
    };
    const grand = { bytes: 0, files: 0, time: 0 };
    for (const name of pos.length ? pos : ["."]) {
      const path = ctx.resolve(name);
      const why = !fs.lexists(path) || (/.\/$/.test(name) && !fs.isDir(path)) ? IG.whyLost(ctx, name) : "";
      if (why) no(`cannot access ${IG.quoteaf(name)}: ${why}`);
      else {
        const sum = visit(fs.real(path, /.\/$/.test(name)) || path, name, 0);
        if (sum) add(grand, sum);
      }
    }
    if (f.c) line(grand, "total");
    return { stdout: "", stderr: "", code };
  };

  /* ================================================================ viewing */
  /** The text of a file (or of the input for "-") as {text}, or {why}: the reason why it cannot be read. */
  function textOf(ctx, name, want) {
    if (name === "-" && ctx.io.stdin && ctx.io.stdin.shut) return { why: "Bad file descriptor" };
    if (name === "-" || STDIN.test(name)) return { text: ctx.stdin };
    const { vfs: fs } = ctx;
    const p = ctx.resolve(name);
    if (!fs.exists(p) || (/.\/$/.test(name) && !fs.isDir(p))) return { why: IG.whyLost(ctx, name) };
    if (fs.isDir(p)) return { why: ctx.shell.canRead(p) ? "Is a directory" : "Permission denied", dir: true };
    if (!ctx.shell.canRead(p)) return { why: "Permission denied" };
    return { text: inputs(ctx, [name], ctx.name, want).texts[0].text };
  }
  /** How `cat -v` shows a character: ^M, ^[, and M-C M-) for the bytes of what is not ASCII. */
  const visible = (c) => {
    const byte = (b) => {
      if (b >= 128) return `M-${byte(b - 128)}`;
      return b < 32 ? `^${String.fromCharCode(b + 64)}` : b === 127 ? "^?" : String.fromCharCode(b);
    };
    return [...new TextEncoder().encode(c)].map(byte).join("");
  };
  const CAT = { "number": "n", "number-nonblank": "b", "show-all": "A", "show-ends": "E", "show-nonprinting": "v", "show-tabs": "T", "squeeze-blank": "s" }; // prettier-ignore
  C.cat = function* (argv, ctx) {
    const { f, pos, bad } = IG.getopt(argv, "benstuvAET", CAT);
    if (bad) {
      ctx.err(`cat: ${bad}\nTry 'cat --help' for more information.\n`);
      return { stdout: "", stderr: "", code: 1 };
    }
    const [ends, tabs, plain] = [f.E || f.A || f.e, f.T || f.A || f.t, !(f.v || f.A || f.e || f.t)];
    let code = 0;
    let number = 0;
    let blank = 0; // empty lines so far, one after the other
    let begun = true; // at the start of a line: a file may go on with the last line of the one before
    const sink = ctx.io.fd && ctx.io.fd[1];
    const typed = !!(ctx.io.stdin && ctx.io.stdin.tty);
    let told = false;
    const show = (text) => {
      if (!f.n && !f.b && !f.s && !ends && !tabs && plain) return ctx.out(text);
      let shown = "";
      for (const [line] of text.matchAll(/[^\n]*\n|[^\n]+$/g)) {
        const end = line.endsWith("\n");
        const body = end ? line.slice(0, -1) : line;
        if (begun) {
          blank = end && !body ? blank + 1 : 0;
          if (f.s && blank > 1) continue;
          if (f.b ? body || !end : f.n) shown += `${String(++number).padStart(6)}\t`;
        }
        const seen = plain ? body : body.replace(/[^\t\x20-\x7e]/gu, visible);
        shown += (tabs ? seen.replace(/\t/g, "^I") : seen) + (end ? (ends ? "$\n" : "\n") : "");
        begun = end;
      }
      return ctx.out(shown);
    };
    for (const name of pos.length ? pos : ["-"]) {
      if (name === "-" && typed) {
        // the terminal: a line is shown as soon as it has been typed
        if (!told) ctx.shell.tellWaiting();
        told = true;
        for (let line; typeof (line = yield* ctx.ask("", { name: "cat" })) === "string";) show(`${line}\n`);
        continue;
      }
      const { text, why } = textOf(ctx, name);
      if (text === undefined) {
        ctx.err(`cat: ${plainly(ctx, name)}: ${why}\n`);
        code = 1;
        continue;
      }
      if (sink && sink.file && text && name !== "-" && ctx.vfs.real(ctx.resolve(name)) === sink.file && !ctx.inside) {
        ctx.err(`cat: ${IG.quotef(name)}: input file is output file\n`);
        code = 1;
        continue;
      }
      show(text);
    }
    return { stdout: "", stderr: "", code };
  };
  C.tac = (argv, ctx) => {
    const { f, pos } = opts(argv, "s", ["separator"]);
    const by = f.s || f.separator || "\n";
    let code = 0;
    for (const name of pos.length ? pos : ["-"]) {
      const { text, why, dir } = textOf(ctx, name);
      if (text === undefined) {
        ctx.err(dir ? `tac: ${plainly(ctx, name)}: read error: ${why}\n` : `tac: failed to open ${IG.quoteaf(name)} for reading: ${why}\n`); // prettier-ignore
        code = 1;
        continue;
      }
      // each part keeps the separator that ends it
      const parts = [];
      for (let at = 0; at < text.length;) {
        const end = text.indexOf(by, at);
        parts.push(text.slice(at, end < 0 ? undefined : end + by.length));
        at = end < 0 ? text.length : end + by.length;
      }
      ctx.out(parts.reverse().join(""));
    }
    return { stdout: "", stderr: "", code };
  };
  function headTail(argv, ctx, cmd) {
    const o = out();
    let n = 10,
      c = null,
      plus = false,
      quiet = false,
      verbose = false;
    const files = [];
    const fail = (msg) => {
      o.e(`${cmd}: ${msg}`);
      return o.r();
    };
    // -n 5, -n +2, -c 1K: how many lines or bytes (null: said what is wrong)
    const amount = (kind, text) => {
      const m = /^([+-]?)(\d+)(b|[kKMG](?:i?B)?)?$/.exec(text || "");
      if (!m) {
        fail(
          text === undefined
            ? `option requires an argument -- '${kind === "bytes" ? "c" : "n"}'\nTry '${cmd} --help' for more information.`
            : `invalid number of ${kind}: ‘${text}’`,
        );
        return null;
      }
      const unit = m[3] || "";
      const step = /^.B$/.test(unit) ? 1000 : 1024;
      plus = m[1] === "+";
      return (
        (m[1] === "-" ? -1 : 1) *
        Number(m[2]) *
        (unit === "b" ? 512 : unit ? step ** ("KMG".indexOf(unit[0].toUpperCase()) + 1) : 1)
      );
    };
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (a === "--") {
        files.push(...argv.slice(i + 1));
        break;
      }
      const long = /^--(lines|bytes)(?:=(.*))?$/s.exec(a);
      let kind = long ? long[1] : "";
      let value = long ? (long[2] ?? argv[++i]) : "";
      if (/^--(quiet|silent)$/.test(a)) quiet = true;
      else if (a === "--verbose") verbose = true;
      else if (cmd === "tail" && /^--(follow(=.*)?|retry)$/.test(a)) o.followed = true;
      else if (cmd === "tail" && /^--pid=/.test(a)) continue;
      else if (a.startsWith("-") && a.length > 1 && !kind) {
        // -20, -n5, -fn 100, -20f: letters together, the last one may bring its value
        const digits = /^-(\d+)/.exec(a);
        if (digits) n = Number(digits[1]);
        for (let k = digits ? digits[0].length : 1; k < a.length; k++) {
          const ch = a[k];
          if (ch === "q") quiet = true;
          else if (ch === "v") verbose = true;
          else if (cmd === "tail" && (ch === "f" || ch === "F")) o.followed = true;
          else if (ch === "n" || ch === "c" || (ch === "s" && cmd === "tail")) {
            value = a.slice(k + 1) || argv[++i];
            kind = { n: "lines", c: "bytes" }[ch] || "";
            break;
          } else if (a.startsWith("--"))
            return fail(`unrecognized option '${a}'\nTry '${cmd} --help' for more information.`);
          else return fail(`invalid option -- '${ch}'\nTry '${cmd} --help' for more information.`);
        }
      } else if (!kind) files.push(a);
      if (kind) {
        const many = amount(kind, value);
        if (many === null) return o.r();
        if (kind === "bytes") c = many;
        else n = many;
      }
    }
    const all = files.length ? files : ["-"];
    let begun = false;
    for (const name of all) {
      const { text, why, dir } = textOf(ctx, name, cmd === "head" && c > 0 ? c : undefined);
      const shown = name === "-" ? "standard input" : name;
      if (text === undefined && !dir) {
        ctx.err(`${cmd}: cannot open ${IG.quoteaf(shown)} for reading: ${why}\n`);
        o.code = 1;
        continue;
      }
      if ((all.length > 1 && !quiet) || verbose) ctx.out(`${begun ? "\n" : ""}==> ${shown} <==\n`);
      begun = true;
      if (text === undefined) {
        ctx.err(`${cmd}: error reading ${IG.quoteaf(shown)}: ${why}\n`);
        o.code = 1;
        continue;
      }
      if (c !== null) {
        if (cmd === "head") ctx.out(U.byteSlice(text, 0, c));
        else ctx.out(plus ? U.byteSlice(text, Math.max(0, c - 1)) : c ? U.byteSlice(text, -Math.abs(c)) : "");
        continue;
      }
      // a last line without its end stays without it
      const l = text.match(/[^\n]*\n|[^\n]+$/g) || [];
      let sel;
      if (cmd === "head") sel = n < 0 ? l.slice(0, Math.max(0, l.length + n)) : l.slice(0, n);
      else sel = plus ? l.slice(Math.max(0, n - 1)) : l.slice(Math.max(0, l.length - Math.abs(n)));
      ctx.out(sel.join(""));
    }
    if (o.followed && cmd === "tail")
      o.e(
        IG.t(
          "ℹ -f（追従）はシミュレーションでは実行し続けられないため、現在の内容を表示しました。新しいログはもう一度 tail で確認してください。",
        ),
        o.code,
      );
    return o.r();
  }
  C.head = (a, ctx) => headTail(a, ctx, "head");
  C.tail = (a, ctx) => headTail(a, ctx, "tail");
  C.less = function* (argv, ctx) {
    const files = argv.filter((a) => !a.startsWith("-") && !a.startsWith("+"));
    if (!files.length && ctx.io.stdin.tty)
      return { stdout: "", stderr: ctx.name === "more" ? "more: bad usage\nTry 'more --help' for more information.\n" : 'Missing filename ("less --help" for help)\n', code: 1 }; // prettier-ignore
    const r = yield* ctx.name.startsWith("z") ? C.zcat(["-f", ...files], ctx) : C.cat(files, ctx);
    if (tty(ctx) && !r.code)
      r.stderr = (r.stderr || "") + IG.t("(END) ℹ ページャ操作は再現していないため全文を表示しました\n");
    return r;
  };
  C.more = C.less;
  C.zless = C.less;
  C.zmore = C.less;
  C.view = (a, ctx) => editor(a, ctx, true);
  const WC = { "bytes": "c", "chars": "m", "files0-from": ":", "lines": "l", "max-line-length": "L", "words": "w" };
  C.wc = (argv, ctx) => {
    const { f, pos, bad } = IG.getopt(argv, "clmwL", WC);
    let code = 0;
    const no = (text) => {
      ctx.err(`wc: ${text}\n`);
      code = 1;
      return { stdout: "", stderr: "", code };
    };
    if (bad) return no(`${bad}\nTry 'wc --help' for more information.`);
    let names = pos.length ? pos : ["-"];
    if (f["files0-from"] !== undefined) {
      if (pos.length) return no(`extra operand ${IG.quoteaf(pos[0])}\nfile operands cannot be combined with --files0-from\nTry 'wc --help' for more information.`); // prettier-ignore
      const { text, why } = textOf(ctx, f["files0-from"]);
      if (text === undefined) return no(`cannot open ${IG.quoteaf(f["files0-from"])} for reading: ${why}`);
      names = text.split("\0").filter(Boolean);
    }
    const asked = ["l", "w", "m", "c", "L"].filter((k) => f[k]);
    const show = asked.length ? asked : ["l", "w", "c"];
    const { vfs: fs } = ctx;
    const node = (name) => (name === "-" ? null : fs.node(ctx.resolve(name)));
    /** The size of a disk: wc -c < /dev/nvme1n1 */
    const disk = (name) => {
      const path = name === "-" ? ctx.io.stdin && ctx.io.stdin.file : ctx.resolve(name);
      return path && fs === ctx.host.vfs ? IG.device.size(ctx.host, path) : null;
    };
    // as wide as the sizes of all files together need; what has no size takes seven places
    let width = 1;
    if (names.length > 1 || show.length > 1) {
      const from = pos.length || !ctx.io.stdin ? null : ctx.io.stdin.file;
      const nodes = names.map((x) => (x === "-" ? (from && fs.node(from)) || { type: "p" } : node(x))).filter(Boolean);
      const sizes = nodes.map((n) => (n.type === "f" && !n.dev ? fs.fileSize(n) : 0));
      width = Math.max(String(sizes.reduce((a, b) => a + b, 0)).length, nodes.some((n) => n.type !== "f" || n.dev) ? 7 : 1); // prettier-ignore
    }
    const total = { l: 0, w: 0, m: 0, c: 0, L: 0 };
    /** How many places a line takes on the screen: a tab goes on to the next multiple of eight. */
    const across = (line) => {
      const parts = line.split("\t").map((x) => IG.cells(x.replace(/[\x00-\x1f\x7f]/g, "")));
      return parts.reduce((n, wide, i) => (i ? (Math.floor(n / 8) + 1) * 8 : 0) + wide, 0);
    };
    const row = (v, name) => ctx.out(show.map((k) => String(v[k]).padStart(width)).join(" ") + (name ? ` ${name}` : "") + "\n"); // prettier-ignore
    for (const name of names) {
      const { text, why, dir } = textOf(ctx, name);
      if (text === undefined) {
        no(`${plainly(ctx, name)}: ${why}`);
        if (dir) row({ l: 0, w: 0, m: 0, c: 0, L: 0 }, plainly(ctx, name));
        continue;
      }
      const n = node(name);
      const v = {
        l: (text.match(/\n/g) || []).length,
        w: (text.match(/\S+/g) || []).filter((x) => /[^\x00-\x1f\x7f]/.test(x)).length,
        m: [...text].length,
        c: disk(name) ?? (n && n.size !== undefined ? n.size : U.byteLength(text)),
        L: lines(text).reduce((most, l) => Math.max(most, across(l)), 0),
      };
      row(v, pos.length || f["files0-from"] !== undefined ? (name.includes("\n") ? plainly(ctx, name) : name) : "");
      for (const k of ["l", "w", "m", "c"]) total[k] += v[k];
      total.L = Math.max(total.L, v.L);
    }
    if (names.length > 1) row(total, "total");
    return { stdout: "", stderr: "", code };
  };
  C.tee = (argv, ctx) => {
    const { f, pos } = opts(argv);
    const said = f["output-error"];
    if (typeof said === "string" && !/^(warn|exit)(-nopipe)?$/.test(said)) {
      ctx.err(`tee: invalid argument ‘${said}’ for ‘--output-error’\nValid arguments are:\n  - ‘warn’\n  - ‘warn-nopipe’\n  - ‘exit’\n  - ‘exit-nopipe’\nTry 'tee --help' for more information.\n`); // prettier-ignore
      return { stdout: "", stderr: "", code: 1 };
    }
    let code = 0;
    const files = [];
    const screens = [];
    for (const t of pos) {
      if (t === "/dev/null") continue;
      if (/^\/dev\/(std(out|err)|tty)$/.test(t)) {
        screens.push(t);
        continue;
      }
      const p = ctx.resolve(t);
      const why = cannotWrite(ctx, p);
      if (why) {
        ctx.err(`tee: ${IG.quotef(t)}: ${why}\n`);
        code = 1;
      } else files.push(p);
    }
    const data = ctx.stdin;
    if (!ctx.io.echoed) ctx.out(data);
    for (const t of screens) (t === "/dev/stderr" ? ctx.err : ctx.out)(data);
    for (const p of files) {
      if ((ctx.vfs.node(p) || {}).dev) {
        const no = data && IG.device.write(ctx.vfs === ctx.host.vfs ? ctx.host : null, p, U.byteLength(data));
        if (no) ctx.err(no.hint ? `${no.hint}\n` : `tee: ${p}: ${no.why}\n`);
        if (no) code = 1;
        continue;
      }
      ctx.vfs.write(p, data, Object.assign(ctx.vfs.exists(p) ? {} : owner(ctx), { append: !!(f.a || f.append) }));
    }
    ctx.world.reconcile();
    return { stdout: "", stderr: "", code };
  };

  /* ================================================================ checksums / encoding */
  function sumCmd(algo) {
    return (argv, ctx) => {
      const { f, pos } = opts(argv);
      const o = out();
      const H = IG.hash[algo];
      if (f.c || f.check) {
        const r = inputs(ctx, pos, algo + "sum");
        let bad = 0;
        for (const t of r.texts)
          for (const l of lines(t.text)) {
            const m = l.match(/^([0-9a-f]+)\s+\*?(.+)$/);
            if (!m) continue;
            const p = ctx.resolve(m[2]);
            const c = ctx.vfs.read(p);
            if (c === undefined) {
              o.o(`${m[2]}: FAILED open or read\n`);
              bad++;
              continue;
            }
            const okk = H(c) === m[1];
            if (!okk) bad++;
            if (!f.quiet || !okk) o.o(`${m[2]}: ${okk ? "OK" : "FAILED"}\n`);
          }
        if (bad) o.e(`${algo}sum: WARNING: ${bad} computed checksum did NOT match`);
        return o.r();
      }
      const r = inputs(ctx, pos, algo + "sum");
      for (const t of r.texts) o.o(`${H(t.text)}  ${t.name}\n`);
      r.errs.forEach((e) => o.e(e));
      return o.r();
    };
  }
  IG.sumCmd = sumCmd;
  C.md5sum = sumCmd("md5");
  C.sha1sum = sumCmd("sha1");
  C.sha256sum = sumCmd("sha256");
  C.base64 = (argv, ctx) => {
    const { f, pos } = opts(argv, "w", ["wrap"]);
    const o = out();
    const r = inputs(ctx, pos, "base64");
    const t = r.texts.map((x) => x.text).join("");
    if (f.d || f.decode) {
      const d = U.unb64(t.replace(/\s+/g, ""));
      if (d === null) {
        o.e("base64: invalid input");
        return o.r();
      }
      o.o(d);
      return o.r();
    }
    const enc = U.b64(t);
    const w = f.w !== undefined ? Number(f.w) : f.wrap !== undefined ? Number(f.wrap) : 76;
    o.o((w ? enc.match(new RegExp(`.{1,${w}}`, "g")) || [] : [enc]).join("\n") + "\n");
    r.errs.forEach((e) => o.e(e));
    return o.r();
  };

  /* ================================================================ misc text producers */
  C.seq = (argv) => {
    // A negative number is an operand, not an option: seq 5 -1 1
    const f = {},
      pos = [];
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (/^-(?!\d|\.\d)/.test(a) && a !== "-") {
        const long = a.match(/^--(separator|format)(?:=(.*))?$/);
        if (long) f[long[1][0]] = long[2] ?? argv[++i];
        else if (/^-[sf]/.test(a)) f[a[1]] = a.slice(2) || argv[++i];
        else if (a === "-w" || a === "--equal-width") f.w = true;
        else pos.push(a);
      } else pos.push(a);
    }
    const nums = pos.map(Number);
    if (!pos.length)
      return { stdout: "", stderr: "seq: missing operand\nTry 'seq --help' for more information.\n", code: 1 };
    if (nums.some(isNaN))
      return {
        stdout: "",
        stderr: `seq: invalid floating point argument: ‘${pos.find((x) => isNaN(Number(x)))}’\nTry 'seq --help' for more information.\n`,
        code: 1,
      };
    const [a, step, b] = nums.length === 1 ? [1, 1, nums[0]] : nums.length === 2 ? [nums[0], 1, nums[1]] : nums;
    if (!step)
      return {
        stdout: "",
        stderr: `seq: invalid Zero increment value: ‘${pos[1]}’\nTry 'seq --help' for more information.\n`,
        code: 1,
      };
    const out2 = [];
    const dec = Math.max(...pos.map((x) => (x.split(".")[1] || "").length));
    for (let v = a; step > 0 ? v <= b + 1e-9 : v >= b - 1e-9; v += step) {
      out2.push(v.toFixed(dec));
      if (out2.length > 100000) break;
    }
    const w = f.w ? Math.max(...out2.map((x) => x.length)) : 0;
    return out2.length ? out2.map((x) => x.padStart(w, "0")).join(f.s ?? "\n") + "\n" : "";
  };
  C.yes = (argv) => ({
    stdout:
      Array(1000)
        .fill(argv.length ? argv.join(" ") : "y")
        .join("\n") + "\n",
    stderr: "",
    code: 0,
  });
  // "90", "1.5m", "2h", "infinity" → milliseconds; null for anything else (sleep, timeout)
  IG.duration = (text) => {
    if (/^inf(inity)?$/i.test(text)) return Infinity;
    const m = /^(\d+\.?\d*|\.\d+)([smhd]?)$/.exec(text);
    return m ? Number(m[1]) * { "": 1, "s": 1, "m": 60, "h": 3600, "d": 86400 }[m[2]] * 1000 : null;
  };
  C.sleep = (argv, ctx) => {
    const fail = (what) => ({
      stdout: "",
      stderr: `sleep: ${what}\nTry 'sleep --help' for more information.\n`,
      code: 1,
    });
    if (!argv.length) return fail("missing operand");
    const parts = argv.map(IG.duration);
    const bad = parts.indexOf(null);
    if (bad >= 0) return fail(`invalid time interval ‘${argv[bad]}’`);
    const ms = parts.reduce((a, b) => a + b, 0);
    ctx.shell.pass(ms);
    // in the foreground nothing else could be typed until Ctrl+C
    return ms === Infinity ? { stdout: "^C\n", stderr: "", code: 130 } : "";
  };
  C.true = () => "";
  C.false = () => ({ stdout: "", stderr: "", code: 1 });

  /* ================================================================ identity & system info */
  // docker run -u 1000, OpenShift: a number without an account
  const done = (code = 0) => ({ stdout: "", stderr: "", code });
  const nameless = (h, u) => !!(h.users[u] && h.users[u].nameless);
  /** A command that takes no words behind its name (whoami, logname): what is wrong, or null. */
  const lonely = (argv, ctx) => {
    const { pos, bad } = IG.getopt(argv, "");
    const why = bad || (pos.length ? `extra operand ${IG.quote(pos[0])}` : "");
    return (
      why && ctx.err(`${ctx.name}: ${why}\nTry '${ctx.name} --help' for more information.\n`),
      why ? done(1) : null
    );
  };
  C.whoami = (argv, ctx) => {
    const { host: h, user } = ctx;
    const wrong = lonely(argv, ctx);
    if (wrong) return wrong;
    if (!nameless(h, user)) return h.users[user] ? h.userName(h.users[user].uid) : user;
    ctx.err(h.system.applets ? `whoami: unknown uid ${user}\n` : `whoami: cannot find name for user ID ${user}\n`);
    return done(1);
  };
  C.logname = (argv, ctx) => {
    const wrong = lonely(argv, ctx);
    if (wrong) return wrong;
    const frame = ctx.shell.stack.find((x) => x.host === ctx.host.name);
    return frame ? frame.user : ctx.host.user;
  };
  /** The groups of somebody, the first one first. The system knows numbers: of two names for one it shows the first. */
  const ofUser = (h, u, first = h.primaryGroup(u)) => {
    const number = (g) => (h.groups[g] ? h.groups[g].gid : g);
    const all = [first, h.primaryGroup(u), ...h.groupsOf(u)].filter(Boolean);
    return all.filter((g, i) => all.findIndex((x) => number(x) === number(g)) === i);
  };
  const ID = { "context": "Z", "zero": "z", "user": "u", "group": "g", "groups": "G", "name": "n", "real": "r" }; // prettier-ignore
  C.id = (argv, ctx) => {
    const { host: h } = ctx;
    const { f, pos, bad } = IG.getopt(argv, "agnruzGZ", ID);
    const no = (text) => ctx.err(`id: ${text}\n`) || done(1);
    if (bad) return no(`${bad}\nTry 'id --help' for more information.`);
    const labels = !!IG.selinux && IG.selinux.active(h);
    if (f.Z && !labels) return no("--context (-Z) works only on an SELinux-enabled kernel");
    if (f.Z && pos.length) return no("cannot print security context when user specified");
    if ([f.u, f.g, f.G, f.Z].filter(Boolean).length > 1) return no('cannot print "only" of more than one choice');
    const one = f.u || f.g || f.G || f.Z;
    if (!one && (f.n || f.r)) return no("cannot print only names or real IDs in default format");
    if (!one && f.z) return no("option --zero not permitted in default format");
    if (f.Z) return "unconfined_u:unconfined_r:unconfined_t:s0-s0:c0.c1023";
    let code = 0;
    const end = f.z ? "\0" : "\n";
    // a number has no name to show
    const gid = (g) => (h.groups[g] ? h.groups[g].gid : Number(g));
    const group = (g) => (h.groups[g] && String(gid(g)) !== g ? `${gid(g)}(${g})` : String(gid(g)));
    const named = (kind, known, name, number) => {
      if (f.n && !known) {
        code = 1;
        ctx.err(h.system.applets ? `id: unknown ID ${number}\n` : `id: cannot find name for ${kind} ID ${number}\n`);
      }
      return f.n && known ? name : String(number);
    };
    const show = (u, first) => {
      const { uid } = h.users[u];
      const known = !nameless(h, u);
      const name = known ? h.userName(uid) : u;
      const groups = ofUser(h, u, first);
      const words = (g) => named("group", h.groups[g] && String(gid(g)) !== g, g, gid(g));
      if (f.u) ctx.out(named("user", known, name, uid) + end);
      else if (f.g) ctx.out(words(first) + end);
      else if (f.G) {
        groups.forEach((g, i) => ctx.out((i ? (f.z ? "\0" : " ") : "") + words(g)));
        ctx.out(f.z && pos.length > 1 ? "\0\0" : end);
      } else {
        const who = known ? `${uid}(${name})` : String(uid);
        ctx.out(`uid=${who} gid=${group(first)} groups=${groups.map(group).join(",")}${end}`);
      }
    };
    // newgrp and sudo -g: another group comes first for what runs now
    if (!pos.length) show(ctx.user, h.groups[ctx.group] ? ctx.group : h.primaryGroup(ctx.user));
    for (const word of pos) {
      const number = h.users[word] ? h.users[word].uid : /^\+?\d+$/.test(word) ? Number(word) : -1;
      const u = nameless(h, word) ? word : h.userName(number);
      if (h.users[u]) show(u, h.primaryGroup(u));
      else no(`${IG.quote(word)}: no such user${word ? "" : ": No such file or directory"}`);
      if (!h.users[u]) code = 1;
    }
    return done(code);
  };
  C.groups = (argv, ctx) => {
    const { host: h } = ctx;
    const { pos, bad } = IG.getopt(argv, "");
    if (bad) return ctx.err(`groups: ${bad}\nTry 'groups --help' for more information.\n`) || done(1);
    let code = 0;
    const say = (list) =>
      list
        .map((g) => {
          if (h.groups[g] && String(h.groups[g].gid) !== g) return g;
          code = 1;
          ctx.err(`groups: cannot find name for group ID ${g}\n`);
          return g;
        })
        .join(" ");
    if (!pos.length) ctx.out(`${say(ofUser(h, ctx.user, ctx.group))}\n`);
    for (const u of pos) {
      if (h.users[u]) ctx.out(`${u} : ${say(ofUser(h, u))}\n`);
      else code = ctx.err(`groups: ${IG.quote(u)}: no such user\n`) || 1;
    }
    return done(code);
  };
  C.hostname = (argv, ctx) => {
    const h = ctx.host;
    if (argv.includes("-I") || argv.includes("--all-ip-addresses"))
      return h.ip + " " + (h.name === "bastion" && ctx.world.features.has("docker") ? "172.17.0.1 " : "");
    if (argv.includes("-i")) return h.ip;
    if (argv.includes("-f") || argv.includes("--fqdn")) return h.name + (ctx.inside ? "" : ".lab.local");
    if (argv.includes("-s")) return h.name;
    const pos = argv.filter((a) => !a.startsWith("-"));
    if (pos.length)
      return ctx.user === "root"
        ? {
            stdout: "",
            stderr: IG.t(
              "ℹ ホスト名の変更は hostnamectl set-hostname を使ってください（一時変更は再起動で消えます）。\n",
            ),
            code: 0,
          }
        : { stdout: "", stderr: "hostname: you must be root to change the host name\n", code: 1 };
    return h.name;
  };
  C.uname = (argv, ctx) => {
    const h = ctx.host;
    const { kernel } = h;
    const f = new Set(argv.join("").replace(/-/g, "").split(""));
    if (argv.includes("--all")) f.add("a");
    const { name } = h;
    const ver = h.kernelBuild;
    if (f.has("a")) return `Linux ${name} ${kernel} ${ver} x86_64 x86_64 x86_64 GNU/Linux`;
    const parts = [];
    if (f.has("s") || f.size === 0) parts.push("Linux");
    if (f.has("n")) parts.push(name);
    if (f.has("r")) parts.push(kernel);
    if (f.has("v")) parts.push(ver);
    if (f.has("m") || f.has("p") || f.has("i")) parts.push("x86_64");
    if (f.has("o")) parts.push("GNU/Linux");
    return parts.join(" ");
  };
  C.nproc = (argv, ctx) => String(ctx.host.cpus);
  C.arch = () => "x86_64";
  C.uptime = (argv, ctx) => {
    const h = ctx.host;
    const up = ctx.world.now() - h.bootAt;
    const days = Math.floor(up / 86400e3),
      hrs = Math.floor((up % 86400e3) / 3600e3),
      mins = Math.floor((up % 3600e3) / 60e3);
    if (argv.includes("-p") || argv.includes("--pretty")) {
      const parts = [
        [Math.floor(days / 7), "week"],
        [days % 7, "day"],
        [hrs, "hour"],
        [mins, "minute"],
      ].filter(([n]) => n);
      return `up ${parts.map(([n, unit]) => `${n} ${unit}${n === 1 ? "" : "s"}`).join(", ") || "0 minutes"}`;
    }
    if (argv.includes("-s") || argv.includes("--since")) return IG.strftime("%F %T", h.bootAt);
    const load = h.loadavg();
    return ` ${IG.strftime("%T", ctx.world.now(), IG.zoneFor(ctx, ctx.world.now()))} up ${days ? `${days} days, ` : ""}${String(hrs).padStart(2)}:${String(mins).padStart(2, "0")},  ${ctx.shell.stack.filter((s) => s.host === h.name).length} user,  load average: ${load.map((x) => x.toFixed(2)).join(", ")}`;
  };
  /** What nice, timeout, xargs … say when there is no such program: "nice: ‘x’: No such file or directory" */
  IG.notStarted = (ctx, words) => (why, code) => {
    ctx.err(`${words}: ${why}\n`);
    return code;
  };
  C.env = function* (argv, ctx) {
    const small = IG.isBusybox(ctx);
    const long = { "ignore-environment": "i", "null": "0", "unset": "u", "chdir": "C", "split-string": "S", "debug": "v", "block-signal": "?", "default-signal": "?", "ignore-signal": "?", "list-signal-handling": "" }; // prettier-ignore
    const wrong = (why, more = true) => ({ stdout: "", stderr: `env: ${why}\n${more ? "Try 'env --help' for more information.\n" : ""}`, code: 125 }); // prettier-ignore
    let env = { ...ctx.env };
    let words = argv.map(String);
    let cwd;
    let dir = "";
    let nul = false;
    for (let again = true; again;) {
      again = false;
      const { bad, pos, said } = IG.getopt(words, small ? "iu:0" : "iu:0C:S:v", small ? {} : long, { posix: true });
      if (bad) return wrong(bad);
      words = pos;
      if (words[0] === "-") {
        env = {};
        words = words.slice(1);
      }
      for (const [k, v] of said) {
        if (k === "i") env = {};
        else if (k === "u" && (!v || v.includes("="))) return wrong(`cannot unset ‘${v}’: Invalid argument`);
        else if (k === "u") delete env[v];
        else if (k === "C") [dir, cwd] = [v, ctx.resolve(v)];
        else if (k === "0") nul = true;
        else if (k === "S") {
          const parts = v.match(/'[^']*'?|\\.|\$\{\w+\}|[^]/g) || [];
          const odd = parts.indexOf("$");
          if (odd >= 0) return wrong(`only \${VARNAME} expansion is supported, error at: ${parts.slice(odd).join("")}`, false); // prettier-ignore
          const text = parts.map((x) => (/^\$\{/.test(x) ? (ctx.env[x.slice(2, -1)] ?? "") : x)).join("");
          [words, again] = [IG.shellWords(text).concat(words), true];
        }
      }
    }
    if (cwd !== undefined && !ctx.vfs.isDir(cwd)) return { stdout: "", stderr: `env: cannot change directory to ${IG.quoteaf(dir)}: No such file or directory\n`, code: 125 }; // prettier-ignore
    for (; words.length && words[0].includes("="); words.shift()) {
      const at = words[0].indexOf("=");
      env[words[0].slice(0, at)] = words[0].slice(at + 1);
    }
    if (!words.length) {
      if (cwd !== undefined) return wrong("must specify command with --chdir (-C)");
      const end = nul ? "\0" : "\n";
      return { stdout: Object.entries(env).map(([k, v]) => `${k}=${v}${end}`).join(""), stderr: "", code: 0 }; // prettier-ignore
    }
    if (nul) return wrong("cannot specify --null (-0) with command");
    const [name] = words;
    const no = IG.notStarted(ctx, small ? `env: can't execute '${name}'` : `env: ‘${name}’`);
    const code = yield* ctx.shell.launch(words, ctx.io, no, { env, cwd });
    if (!small && code === 127 && /^\S+\s/.test(name) && argv.length === 1)
      ctx.err("env: use -[v]S to pass options in shebang lines\n");
    return { stdout: "", stderr: "", code };
  };
  C.printenv = (argv, ctx) => {
    if (argv.length) {
      const vals = argv.map((k) => ctx.env[k]);
      return {
        stdout: join(vals.filter((v) => v !== undefined)),
        stderr: "",
        code: vals.every((v) => v !== undefined) ? 0 : 1,
      };
    }
    return join(Object.entries(ctx.env).map(([k, v]) => `${k}=${v}`));
  };

  /* ================================================================ editors */
  function* editor(argv, ctx, readonly) {
    const fname = argv.find((x) => !x.startsWith("-") && !x.startsWith("+"));
    if (!fname)
      return {
        stdout: "",
        stderr: IG.t("ℹ 編集するファイル名を指定してください（例: vi deployment.yaml）\n"),
        code: 1,
      };
    const p = ctx.resolve(fname);
    const fs = ctx.vfs;
    if (fs.isDir(p)) return { stdout: "", stderr: `"${fname}" is a directory\n`, code: 1 };
    if (!fs.isDir(VFS.parent(fs.real(p) || p)))
      return {
        stdout: "",
        stderr: IG.t(`"{0}" E212: Can't open file for writing (親ディレクトリが存在しません)\n`, { 0: fname }),
        code: 1,
      };
    if (fs.exists(p) && !ctx.shell.canRead(p))
      return {
        stdout: "",
        stderr: IG.t(`"{0}" [Permission Denied]\nℹ 読み取り権限がありません。sudo vi {1} を試してください。\n`, {
          0: fname,
          1: fname,
        }),
        code: 1,
      };
    const ro = readonly || argv.includes("-R") || !ctx.shell.canWrite(fs.real(p) || p);
    yield* ctx.edit({ path: fs.real(p) || p, readonly: ro, kind: ctx.name === "nano" ? "nano" : "vi" });
    return "";
  }
  C.vi = (a, ctx) => editor(a, ctx, false);
  C.vim = C.vi;
  C.nano = C.vi;
  C.vimdiff = C.vi;
  C.clear = (a, ctx) => {
    ctx.clear();
    return "";
  };
  C.reset = C.clear;
  /* ================================================================ POSIX ACL (setfacl / getfacl) */
  // node.acl = { u: {user: bits}, g: {group: bits}, g0: owning-group bits }; the mask lives in the
  // mode's group bits (as on Linux). node.dacl = full default ACL of a directory (inherited by the VFS).
  const permBits = (s) =>
    /^[0-7]$/.test(s)
      ? Number(s)
      : /^[rwxX-]*$/.test(s)
        ? (s.includes("r") ? 4 : 0) | (s.includes("w") ? 2 : 0) | (/[xX]/.test(s) ? 1 : 0)
        : null;
  const permStr = (b) => (b & 4 ? "r" : "-") + (b & 2 ? "w" : "-") + (b & 1 ? "x" : "-");
  const aclView = (n) => ({
    u0: (n.mode >> 6) & 7,
    u: Object.assign({}, n.acl ? n.acl.u : {}),
    g0: n.acl ? n.acl.g0 : (n.mode >> 3) & 7,
    g: Object.assign({}, n.acl ? n.acl.g : {}),
    mask: n.acl ? (n.mode >> 3) & 7 : null,
    o: n.mode & 7,
  });
  const unionMask = (a) => [a.g0, ...Object.values(a.u), ...Object.values(a.g)].reduce((x, y) => x | y, 0);
  function aclParse(spec, ctx, withPerms) {
    const res = [];
    let pos = 0;
    for (const raw of String(spec || "").split(",")) {
      const e = { def: false };
      let parts = raw.split(":");
      if (/^d(efault)?$/.test(parts[0])) {
        e.def = true;
        parts = parts.slice(1);
      }
      const t = { user: "u", group: "g", mask: "m", other: "o" }[parts[0]] || parts[0];
      if (!/^[ugmo]$/.test(t || "")) return { err: pos + 1 };
      e.type = t;
      if ((t === "m" || t === "o") && parts.length === 2) parts = [t, "", parts[1]];
      e.q = parts[1] || "";
      if (
        e.q &&
        ((t === "u" && !ctx.host.users[e.q]) || (t === "g" && !ctx.host.groups[e.q]) || t === "m" || t === "o")
      )
        return { err: pos + raw.indexOf(e.q) + 1 };
      if (withPerms) {
        e.permRaw = parts[2] === undefined ? "" : parts[2];
        e.perms = permBits(e.permRaw);
        if (e.perms === null || parts.length < 3) return { err: pos + raw.length + 1 };
      }
      res.push(e);
      pos += raw.length + 1;
    }
    return { list: res };
  }
  C.setfacl = (argv, ctx) => {
    const fs = ctx.vfs;
    const o = out();
    const ops = [],
      files = [];
    let rec = false,
      noMask = false,
      defOnly = false;
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (a === "-m" || a === "--modify" || a === "-x" || a === "--remove") {
        ops.push({ op: a === "-m" || a === "--modify" ? "m" : "x", spec: argv[++i], flag: a });
        continue;
      }
      if (/^--(modify|remove)=/.test(a)) {
        ops.push({
          op: a.startsWith("--modify") ? "m" : "x",
          spec: a.slice(a.indexOf("=") + 1),
          flag: a.split("=")[0],
        });
        continue;
      }
      if (a === "--remove-all") {
        ops.push({ op: "b" });
        continue;
      }
      if (a === "--remove-default") {
        ops.push({ op: "k" });
        continue;
      }
      if (a === "--recursive") {
        rec = true;
        continue;
      }
      if (a === "--no-mask") {
        noMask = true;
        continue;
      }
      if (a === "--default") {
        defOnly = true;
        continue;
      }
      if (/^-[bkRnd]+$/.test(a)) {
        for (const c of a.slice(1)) {
          if (c === "b") ops.push({ op: "b" });
          if (c === "k") ops.push({ op: "k" });
          if (c === "R") rec = true;
          if (c === "n") noMask = true;
          if (c === "d") defOnly = true;
        }
        continue;
      }
      files.push(a);
    }
    if (!ops.length || !files.length) {
      o.e("Usage: setfacl [-bkndRLP] { -m|-M|-x|-X ... } file ...\nTry `setfacl --help' for more information.", 2);
      return o.r();
    }
    const parsed = [];
    for (const op of ops) {
      if (op.op === "b" || op.op === "k") {
        parsed.push(op);
        continue;
      }
      const r = aclParse(op.spec, ctx, op.op === "m");
      if (r.err) {
        o.e(`setfacl: Option ${op.flag}: Invalid argument near character ${r.err}`, 2);
        return o.r();
      }
      parsed.push({ op: op.op, list: r.list.map((e) => Object.assign(e, { def: e.def || defOnly })) });
    }
    for (const t of files) {
      const p = ctx.resolve(t);
      if (!fs.exists(p)) {
        o.e(`setfacl: ${t}: No such file or directory`);
        continue;
      }
      for (const q of [p].concat(rec && fs.isDir(p) ? fs.walk(p) : [])) {
        const n = fs.node(q);
        const shown = q === p ? t : q;
        if (ctx.user !== "root" && n.owner !== ctx.user) {
          o.e(`setfacl: ${shown}: Operation not permitted`);
          continue;
        }
        const a = aclView(n);
        let d = n.dacl ? JSON.parse(JSON.stringify(n.dacl)) : null;
        let explicit = null,
          dExplicit = null,
          bad = false;
        for (const op of parsed) {
          if (op.op === "b") {
            a.u = {};
            a.g = {};
            a.mask = null;
            d = null;
            continue;
          }
          if (op.op === "k") {
            d = null;
            continue;
          }
          for (const e of op.list) {
            if (e.def && n.type !== "d") {
              if (q === p) o.e(`setfacl: ${shown}: Only directories can have default ACLs`);
              bad = true;
              break;
            }
            const tgt = e.def ? (d = d || { u0: a.u0, u: {}, g0: a.g0, g: {}, mask: null, o: a.o }) : a;
            const bits =
              e.permRaw && e.permRaw.includes("X") && !(n.type === "d" || n.mode & 0o111) ? e.perms & 6 : e.perms;
            if (op.op === "m") {
              if (e.type === "u") {
                if (e.q) tgt.u[e.q] = bits;
                else tgt.u0 = bits;
              } else if (e.type === "g") {
                if (e.q) tgt.g[e.q] = bits;
                else tgt.g0 = bits;
              } else if (e.type === "o") tgt.o = bits;
              else if (e.def) dExplicit = bits;
              else explicit = bits;
            } else if (e.q) delete (e.type === "u" ? tgt.u : tgt.g)[e.q];
          }
          if (bad) break;
        }
        if (bad) continue;
        const ext = Object.keys(a.u).length || Object.keys(a.g).length || explicit !== null;
        const mask = explicit !== null ? explicit : noMask && a.mask !== null ? a.mask : unionMask(a);
        if (ext) {
          n.acl = { u: a.u, g: a.g, g0: a.g0 };
          n.mode = (n.mode & ~0o777) | (a.u0 << 6) | (mask << 3) | a.o;
        } else {
          delete n.acl;
          n.mode = (n.mode & ~0o777) | (a.u0 << 6) | (a.g0 << 3) | a.o;
        }
        if (d) {
          d.mask = dExplicit !== null ? dExplicit : unionMask(d);
          n.dacl = d;
        } else delete n.dacl;
      }
    }
    return o.r();
  };
  C.getfacl = (argv, ctx) => {
    const fs = ctx.vfs;
    const { f, pos } = opts(argv, "");
    const o = out();
    if (!pos.length) {
      o.e("Usage: getfacl [-aceEsRLPtpndvh] file ...\nTry `getfacl --help' for more information.", 1);
      return o.r();
    }
    let warned = false;
    const tabs = (s) => s + "\t".repeat(Math.max(1, Math.ceil((32 - s.length) / 8)));
    const entries = (a, pre) => {
      const r = [];
      const eff = (s, b) => (a.mask !== null && (b & a.mask) !== b ? tabs(s) + "#effective:" + permStr(b & a.mask) : s);
      r.push(`${pre}user::${permStr(a.u0)}`);
      for (const [u, b] of Object.entries(a.u))
        r.push(eff(`${pre}user:${f.n ? (ctx.host.users[u] || { uid: u }).uid : u}:${permStr(b)}`, b));
      r.push(eff(`${pre}group::${permStr(a.g0)}`, a.g0));
      for (const [g, b] of Object.entries(a.g))
        r.push(eff(`${pre}group:${f.n ? (ctx.host.groups[g] || { gid: g }).gid : g}:${permStr(b)}`, b));
      if (a.mask !== null) r.push(`${pre}mask::${permStr(a.mask)}`);
      r.push(`${pre}other::${permStr(a.o)}`);
      return r;
    };
    for (const t of pos) {
      const p = ctx.resolve(t);
      if (!fs.exists(p)) {
        o.e(`getfacl: ${t}: No such file or directory`);
        continue;
      }
      for (const q of [p].concat(f.R && fs.isDir(p) ? fs.walk(p) : [])) {
        const n = fs.node(q);
        let name = q === p ? t : q;
        if (name.startsWith("/") && !f.p && !f["absolute-names"]) {
          if (!warned) o.e("getfacl: Removing leading '/' from absolute path names", 0);
          warned = true;
          name = name.replace(/^\/+/, "") || "/";
        }
        const res = [];
        if (!(f.c || f["omit-header"])) {
          res.push(`# file: ${name}`, `# owner: ${n.owner}`, `# group: ${n.group}`);
          const fl = (n.mode & 0o4000 ? "s" : "-") + (n.mode & 0o2000 ? "s" : "-") + (n.mode & 0o1000 ? "t" : "-");
          if (fl !== "---") res.push(`# flags: ${fl}`);
        }
        if (!f.d) res.push(...entries(aclView(n), ""));
        if (n.dacl && !f.a) res.push(...entries(n.dacl, f.d ? "" : "default:"));
        o.o(res.join("\n") + "\n\n");
      }
    }
    return o.r();
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
