/* CoreLab: disks as files. What dd, cat and wc read from /dev/nvme1n1, what is lost when something is written there
 * (dd of=…, echo x > …), dd itself, blockdev, and what file -s says about a device. */
(function (IG) {
  "use strict";
  const C = (IG.commands = IG.commands || {});
  const U = IG.util;
  const K = IG.storageKit;
  const { st, vols, findVol, protectedDev, PROTECTED, SIGN } = K;
  const MiB = 1024 * 1024;
  const NOT_PERMITTED = "Operation not permitted";
  const FULL = "No space left on device";
  const lengthOf = (sig) => sig.bytes.split(" ").length;

  /* ---------------------------------------------------------------- a disk as a file */
  /** The volume behind a path (also one of the root disk), or null when it is no disk. */
  function volumeAt(h, path) {
    if (!h || h.inside) return null;
    const node = h.vfs.node(path);
    if (!node || !node.block) return null;
    const real = h.vfs.real(path) || path;
    const v = findVol(h, real);
    if (v) return v;
    const rows = K.rootTree(h).flatMap((n) => [n, ...n.kids]);
    const row = rows.find((n) => "/dev/" + n.name === real || "/dev/mapper/" + n.name === real);
    return row && { dev: real, kind: row.type, mib: row.bytes / MiB, o: { fs: row.fstype || null, parts: [] }, sys: true }; // prettier-ignore
  }
  /** Is it read-only: blockdev --setro, lvchange -pr */
  const readOnly = (v) => !!v.o.ro || /^r/.test(v.o.perm || "");
  /** What was written at the beginning of a device is gone. What is mounted there goes on until it is unmounted. */
  function lose(o) {
    if (o.mount || o.swapOn) o.spoilt = true;
    else for (const k of SIGN) o[k] = null;
  }
  /** `n` bytes from `at` are written over: signatures, partition tables, and what lies in partitions and volumes. */
  function erase(h, v, at, n) {
    const end = at + n;
    const hits = (off, len) => off < end && off + len > at;
    const s = st(h);
    const inner = (part, first, size) => {
      if (hits(first, size)) erase(h, part, Math.max(0, at - first), Math.min(end, first + size) - Math.max(at, first));
    };
    if (v.kind === "disk") {
      for (const p of v.o.parts || []) {
        const part = vols(h).find((x) => x.o === p);
        if (part && !/^[5f]$/.test(p.type || "")) inner(part, p.start * MiB, part.mib * MiB);
      }
      v.o.traces = (v.o.traces || []).filter((x) => !hits(x.first * 512, 4096));
    }
    // the volumes whose first extent lies there
    const pv = s.pvs[v.dev];
    const g = pv && pv.vg && s.vgs[pv.vg];
    if (g)
      for (const lv of g.lvs) {
        const [seg] = lv.seg || [];
        if (!seg || seg.pv !== pv.uuid || lv.of) continue;
        const own = { dev: `/dev/${pv.vg}/${lv.name}`, kind: "lvm", mib: lv.mib, o: lv };
        inner(own, (1 + seg.pe * g.pe) * MiB, seg.n * g.pe * MiB);
      }
    if (s.left) s.left = s.left.filter((x) => x.dev !== v.dev || !hits(x.at * MiB, 4096));
    const gone = IG.signatures(h, v).filter((x) => hits(x.off, lengthOf(x)));
    if (gone.some((x) => x.type === v.o.fs)) lose(v.o);
    if (gone.some((x) => x.type === "LVM2_member")) delete s.pvs[v.dev];
    if (gone.some((x) => /^(PMBR|dos)$/.test(x.type) || (x.type === "gpt" && x.off === 0x200))) IG.undivide(h, v.o);
  }

  /** Texts at the places where a program would look for them */
  function marks(h, v) {
    const all = [];
    for (const { type, off, label } of IG.signatures(h, v)) {
      if (type === "xfs") all.push([0, "XFSB"], [108, label.slice(0, 12)]);
      else if (type === "swap") all.push([0xff6, "SWAPSPACE2"], [0x41c, label.slice(0, 16)]);
      else if (/^ext/.test(type)) all.push([0x478, label.slice(0, 16)]);
      else if (type === "LVM2_member") all.push([0x200, "LABELONE"], [0x218, "LVM2 001"]);
      else if (type === "gpt") all.push([off, "EFI PART"]);
    }
    return all;
  }
  IG.device = {
    volumeAt,
    /** The size of a disk in bytes; null: the path is none. */
    size(h, path) {
      const v = volumeAt(h, path);
      return v && Math.round(v.mib * MiB);
    },
    /** What comes out of a device: at most `n` bytes from `at`. Zeros and noise for /dev/zero and /dev/urandom. */
    read(h, path, n = 1 << 16, at = 0) {
      const v = volumeAt(h, path);
      if (!v) return U.device(path, n);
      const length = Math.max(0, Math.min(n, Math.round(v.mib * MiB) - at, 1 << 20));
      let text = "\0".repeat(length);
      for (const [off, mark] of marks(h, v)) {
        const from = off - at;
        if (mark && from >= 0 && from + mark.length <= length)
          text = text.slice(0, from) + mark + text.slice(from + mark.length);
      }
      return text;
    },
    /** Writes `n` bytes at `at`: null, or { why } when the kernel refuses it, { hint } for the root disk. fits: bytes that
     *  have found room */
    write(h, path, n, at = 0) {
      if (h && h.vfs.real(path) === "/dev/full") return { why: FULL, fits: 0 };
      const v = volumeAt(h, path);
      if (!v) return null;
      if (v.sys || protectedDev(v.dev)) return { hint: PROTECTED(path), fits: 0 };
      if (readOnly(v)) return { why: NOT_PERMITTED, fits: 0 };
      if (v.o.swapOn) return { why: "Text file busy", fits: 0 };
      const room = Math.max(0, Math.round(v.mib * MiB) - at);
      const fits = Math.min(n, room);
      if (fits) {
        erase(h, v, at, fits);
        K.nodes(h);
      }
      return fits < n ? { why: FULL, fits } : null;
    },
    /** The whole of one device onto another one (dd if=/dev/a of=/dev/b): file system, label and files are copied. */
    copy(h, from, to) {
      const [a, b] = [volumeAt(h, from), volumeAt(h, to)];
      if (!a || !b || a === b || !a.o.fs || a.sys || b.sys || a.mib > b.mib + 1e-6) return;
      const files = K.under(h, a).map(([p, n]) => [p, { ...n }]);
      const top = a.o.mount ? h.vfs.lnode(a.o.mount) : ((a.o.tree || []).find(([p]) => !p) || [])[1];
      for (const k of SIGN) b.o[k] = a.o[k] === undefined ? null : structured(a.o[k]);
      b.o.tree = a.o.fs === "swap" ? null : [["", { type: "d", mode: 0o755, owner: "root", group: "root", ...top }], ...files]; // prettier-ignore
      K.nodes(h);
    },
  };
  const structured = (x) => (x && typeof x === "object" ? JSON.parse(JSON.stringify(x)) : x);

  /* ---------------------------------------------------------------- dd */
  const CONV = "ascii ebcdic ibm block unblock lcase ucase sparse swab sync excl nocreat notrunc noerror fdatasync fsync".split(" "); // prettier-ignore
  const FLAGS = "append binary cio direct directory dsync noatime nocache noctty nofollow nolinks nonblock sync text fullblock count_bytes skip_bytes seek_bytes".split(" "); // prettier-ignore
  const UNIT = { "": 1, "c": 1, "w": 2, "b": 512 };
  /** 1M, 4k, 1MB, 2x512 → a number, or null */
  function amount(text) {
    let all = 1;
    for (const part of text.split("x")) {
      const m = /^(\d+)(?:(c|w|b)|([kKMGTPEZY])(B|iB)?)?$/.exec(part);
      if (!m) return null;
      const step = m[4] === "B" ? 1000 : 1024;
      all *= Number(m[1]) * (m[3] ? step ** ("KMGTPEZY".indexOf(m[3].toUpperCase()) + 1) : UNIT[m[2] || ""]);
    }
    return all;
  }
  /** 5.2 MB: one decimal below 10, as dd rounds it */
  const rounded = (n, base, units) => {
    let i = 0;
    for (; n >= base && i < units.length - 1; i++) n /= base;
    const whole = n % 1 === 0.5 ? 2 * Math.round(n / 2) : Math.round(n); // 16.5 → 16
    return `${n < 10 ? n.toFixed(1) : whole} ${units[i]}`;
  };
  const SI = ["B", "kB", "MB", "GB", "TB"];
  const IEC = ["B", "KiB", "MiB", "GiB", "TiB"];
  const speed = (bytes, secs) => {
    const rate = bytes / secs;
    return rate < 1000 ? `${(rate / 1000).toFixed(1)} kB/s` : `${rounded(rate, 1000, SI)}/s`;
  };
  const copied = (bytes, secs, whole) => {
    const sizes = [];
    if (bytes >= 1000) sizes.push(rounded(bytes, 1000, SI));
    if (bytes >= 1024) sizes.push(rounded(bytes, 1024, IEC));
    const time = whole ? secs.toFixed(0) : String(Number(secs.toPrecision(6)));
    return `${bytes} byte${bytes === 1 ? "" : "s"}${sizes.length ? ` (${sizes.join(", ")})` : ""} copied, ${time} s, ${speed(bytes, secs)}`;
  };

  /** The words of dd: { kv, num, lists } or { bad }, in the words of busybox or GNU */
  function operands(argv, applets) {
    const AGAIN = "\nTry 'dd --help' for more information.";
    const kv = {};
    const num = { bs: null, ibs: null, obs: null, cbs: null, count: null, skip: null, seek: null };
    const lists = { conv: [], iflag: [], oflag: [] };
    const bad = (gnu, busy) => ({ bad: applets ? busy : gnu, kv, num, lists });
    for (const a of argv) {
      const [, key = "", value = ""] = /^([a-z]+)=(.*)$/s.exec(a) || [];
      if (key in lists) {
        const what = { conv: "conversion", iflag: "input flag", oflag: "output flag" }[key];
        for (const x of value.split(",")) {
          const no = { conv: /^$/, iflag: /^seek_bytes$/, oflag: /^(fullblock|count_bytes|skip_bytes)$/ }[key].test(x);
          if (no || !(key === "conv" ? CONV : FLAGS).includes(x))
            return bad(`invalid ${what}: ‘${x}’${AGAIN}`, `invalid argument '${x}' to '${key}'`);
          lists[key].push(x);
        }
      } else if (key === "status") {
        if (!/^(none|noxfer|progress)$/.test(value))
          return bad(`invalid status level: ‘${value}’${AGAIN}`, `invalid argument '${value}' to 'status'`);
        kv.status = value;
      } else if (key in num) {
        num[key] = amount(value);
        if (num[key] === null || (!num[key] && /bs$/.test(key)))
          return bad(`invalid number: ‘${value}’`, `invalid number '${value}'`);
      } else if (key === "if" || key === "of") kv[key] = value;
      else return bad(`unrecognized operand ‘${a}’${AGAIN}`, `unrecognized operand '${a}'`);
    }
    for (const [x, y] of [
      ["ascii", "ebcdic"],
      ["block", "unblock"],
      ["lcase", "ucase"],
      ["excl", "nocreat"],
    ])
      // prettier-ignore
      if (lists.conv.includes(x) && lists.conv.includes(y))
        return bad(`cannot combine ${x === "ascii" ? "any two of {ascii,ebcdic,ibm}" : `${x} and ${y}`}`, "");
    return { bad: "", kv, num, lists };
  }
  /** Does it read what is typed? */
  IG.ddReads = (argv) => {
    const { bad, kv, num } = operands(argv, false);
    return !bad && kv.if === undefined && num.count !== 0;
  };

  C.dd = (argv, ctx) => {
    const applets = !!(ctx.inside && ctx.inside.system.applets); // busybox
    const no = (text) => (ctx.err(`dd: ${text}\n`), 1);
    const { bad, kv, num, lists } = operands(argv, applets);
    if (bad) return no(bad);
    const { conv, iflag, oflag } = lists;
    const ibs = num.bs || num.ibs || 512;
    const obs = num.bs || num.obs || 512;
    const straight = !!num.bs; // each block that was read is written as it is
    const h = ctx.host;
    const { vfs } = ctx;
    const cannotOpen = (name, why) => no(applets ? `can't open '${name}': ${why}` : `failed to open '${name}': ${why}`);

    /* the input: how much there is */
    const endless = /^\/dev\/(zero|u?random)$/.exec(kv.if || "");
    const from = kv.if ? ctx.resolve(kv.if) : null;
    let src = ""; // the text, where it is one
    let there = 0; // bytes, Infinity for /dev/zero
    let disk = null; // a block device
    if (from) {
      if (!vfs.exists(from)) return cannotOpen(kv.if, "No such file or directory");
      if (!ctx.shell.canRead(from)) return cannotOpen(kv.if, "Permission denied");
      const node = vfs.node(from);
      if (endless) there = Infinity;
      else if (node.dev) {
        disk = vfs === (h && h.vfs) ? IG.device.volumeAt(h, from) : null;
        there = disk ? IG.device.size(h, from) : 0;
      } else if (node.type !== "d") {
        src = vfs.read(from) || "";
        there = vfs.fileSize(node);
      }
    } else {
      src = ctx.stdin;
      there = U.byteLength(src);
    }

    /* the output */
    const to = kv.of ? ctx.resolve(kv.of) : null;
    const old = to ? vfs.node(to) : null;
    const out = old && old.dev ? "device" : to ? "file" : "stdout";
    if (to) {
      if (!old && conv.includes("nocreat")) return cannotOpen(kv.of, "No such file or directory");
      if (old && conv.includes("excl")) return cannotOpen(kv.of, "File exists");
      const why = IG.cannotWrite(ctx, to);
      if (why) return cannotOpen(kv.of, why);
      if (old && /i/.test(old.attrs || "")) return cannotOpen(kv.of, NOT_PERMITTED);
    }

    let code = 0;
    let [full, part, wrote, partly] = [0, 0, 0, 0]; // blocks that were read, that were written
    let bytes = 0; // written
    const began = () => 0.0002 + U.random() * 0.0004;
    const report = (secs) => {
      const lines = `${full}+${part} records in\n${wrote}+${partly} records out\n`;
      if (kv.status === "none") return;
      if (applets) {
        const size = (n) => {
          let i = 0;
          for (; n >= 1024 && i < 5; i++) n /= 1024;
          return `${i ? n.toFixed(1) : n}${["", "K", "M", "G", "T", "P"][i]}B`;
        };
        ctx.err(`${lines}${kv.status === "noxfer" ? "" : `${bytes} bytes (${size(bytes)}) copied, ${secs.toFixed(6)} seconds, ${size(Math.floor(bytes / secs))}/s\n`}`); // prettier-ignore
        return;
      }
      if (kv.status === "progress" && secs >= 1) ctx.err(`${copied(bytes, Math.floor(secs), true)}\n`);
      ctx.err(`${lines}${kv.status === "noxfer" ? "" : `${copied(bytes, secs)}\n`}`);
    };

    /* skip= */
    const skip = (num.skip || 0) * (iflag.includes("skip_bytes") ? 1 : ibs);
    if (skip > there) {
      const name = kv.if || "'standard input'";
      no(disk ? `${name}: cannot skip: Invalid argument` : `${name}: cannot skip to specified offset`);
      if (disk) return (report(began()), 1);
      code = 1;
    }
    const most = num.count === null ? Infinity : num.count * (iflag.includes("count_bytes") ? 1 : ibs);
    let read = Math.min(Math.max(0, there - skip), most);
    if (from && !endless && vfs.isDir(from) && most) {
      no(`error reading '${kv.if}': Is a directory`);
      return (report(began()), 1);
    }

    /* what the conversions make of it */
    let text = null; // null: only zeros or noise, too much to hold
    const wanted = Math.min(read, ctx.io.fd && ctx.io.fd[1] && ctx.io.fd[1].term && !to ? 256 : 1 << 16);
    if (endless) text = read <= 1 << 16 || !to ? U.device(from, wanted) : null;
    else if (disk) text = read <= 1 << 16 || !to ? IG.device.read(h, from, wanted, skip) : null;
    else if (src || !there) text = U.byteSlice(src, skip, skip + (read === Infinity ? there : read));
    const plain = !conv.some((x) => /^(lcase|ucase|swab|sync|block|unblock)$/.test(x));
    if (text !== null && !plain) {
      if (conv.includes("lcase")) text = text.replace(/[A-Z]/g, (c) => c.toLowerCase());
      if (conv.includes("ucase")) text = text.replace(/[a-z]/g, (c) => c.toUpperCase());
      if (conv.includes("swab")) text = text.replace(/([\s\S])([\s\S])/g, "$2$1");
      const cbs = num.cbs || 0;
      if (cbs && conv.includes("block"))
        text = text.replace(/([^\n]*)(\n|$)/g, (all, line) => (all ? line.slice(0, cbs).padEnd(cbs) : ""));
      if (cbs && conv.includes("unblock"))
        text = text.replace(new RegExp(`[\\s\\S]{1,${cbs}}`, "g"), (x) => x.replace(/ +$/, "") + "\n");
    }

    /* how much finds room */
    const seek = (num.seek || 0) * (oflag.includes("seek_bytes") ? 1 : obs);
    let room = Infinity;
    let why = FULL;
    let hint = null;
    if (out === "device") {
      const real = vfs.real(to) || to;
      const v = vfs === (h && h.vfs) ? IG.device.volumeAt(h, to) : null;
      if (v) {
        room = Math.round(v.mib * MiB) - seek;
        const step = IG.device.write(h, to, 0, seek);
        if (step) [room, why, hint] = [0, step.why, step.hint];
        else if (room < 0) {
          no(`${kv.of}: cannot seek: Invalid argument`);
          return (report(began()), 1);
        }
      } else if (real === "/dev/full") room = 0;
    } else if (out === "file" && h && !ctx.inside) {
      const place = IG.storageFor(h, vfs.real(to) || to);
      const own = old ? vfs.fileSize(old) : 0;
      if (place) room = Math.max(0, (place.avail ?? place.size - place.used) + own - seek);
    }
    if (hint) return (ctx.err(hint + "\n"), 1);

    /* the blocks */
    const stopped = read === Infinity && room > 2.1e9 && out !== "device" ? "file" : read === Infinity && room === Infinity ? "ever" : ""; // prettier-ignore
    if (stopped) read = Math.round(2.1e9 / ibs) * ibs; // it would go on for ever: Ctrl+C after about two seconds
    const padded = conv.includes("sync") ? Math.ceil(read / ibs) * ibs : read;
    if (text !== null && conv.includes("sync")) text = text.padEnd(Math.min(padded, 1 << 20), conv.includes("block") ? " " : "\0"); // prettier-ignore
    const give = text !== null && !plain && !conv.includes("sync") ? U.byteLength(text) : padded;
    bytes = Math.min(give, room);
    full = Math.floor(read / ibs);
    part = read % ibs ? 1 : 0;
    if (read === Infinity || give > room) {
      // the block that finds no room any more has been read, but not written
      full = Math.floor(room / ibs) + 1;
      part = 0;
      wrote = Math.floor(room / obs);
      partly = room % obs ? 1 : 0;
      no(`${straight ? "error writing" : "writing to"} '${kv.of || "standard output"}': ${why}`);
      code = 1;
    } else {
      wrote = Math.floor(bytes / obs);
      partly = bytes % obs ? 1 : 0;
    }

    /* it is written */
    if (out === "stdout") ctx.out(text === null ? "" : text);
    else if (out === "device") {
      if (bytes) IG.device.write(h, to, bytes, seek);
      if (bytes && disk && !seek && !skip && bytes === there) IG.device.copy(h, from, to);
    } else if (out === "file") {
      const had = old ? vfs.fileSize(old) : 0;
      const at = oflag.includes("append") ? had : seek;
      const keep = conv.includes("notrunc");
      const size = keep ? Math.max(had, at + bytes) : at + bytes;
      const before = old && (at || keep) ? vfs.read(to) || "" : "";
      const whole = !old || old.size === undefined || had <= U.byteLength(before);
      const mine = { owner: ctx.shell.user, group: ctx.shell.group, mode: 0o666 & ~ctx.shell.mask() };
      if (text !== null && whole && size <= 1 << 20 && bytes === give) {
        const head = U.byteSlice(before, 0, at).padEnd(at, "\0");
        vfs.write(to, head + text + (keep ? U.byteSlice(before, at + bytes) : ""), old ? {} : mine);
      } else vfs.write(to, before, { ...(old ? {} : mine), size });
    }
    if (stopped) {
      ctx.err("^C");
      code = 130;
    }
    report(began() + bytes / (1.1e9 * (0.95 + U.random() * 0.1)));
    ctx.world.reconcile();
    return code;
  };

  /* ---------------------------------------------------------------- blockdev */
  const ra = (v) => v.o.ra ?? 256;
  /** name → [what -v says, the answer, the ioctl]; with a value: what is set */
  const ASK = {
    getsz: ["get size in 512-byte sectors", (v) => (v.mib * MiB) / 512, "BLKGETSIZE64"],
    getro: ["get read-only", (v) => (readOnly(v) ? 1 : 0), "BLKROGET"],
    getdiscardzeroes: ["get discard zeroes support status", () => 0, "BLKDISCARDZEROES"],
    getss: ["get logical block (sector) size", () => 512, "BLKSSZGET"],
    getpbsz: ["get physical block (sector) size", () => 512, "BLKPBSZGET"],
    getiomin: ["get minimum I/O size", () => 512, "BLKIOMIN"],
    getioopt: ["get optimal I/O size", () => 0, "BLKIOOPT"],
    getalignoff: ["get alignment offset in bytes", () => 0, "BLKALIGNOFF"],
    getmaxsect: ["get max sectors per request", () => 2560, "BLKSECTGET"],
    getbsz: ["get blocksize", () => 4096, "BLKBSZGET"],
    getsize: ["get 32-bit sector count (deprecated, use --getsz)", (v) => (v.mib * MiB) / 512, "BLKGETSIZE"],
    getsize64: ["get size in bytes", (v) => v.mib * MiB, "BLKGETSIZE64"],
    getra: ["get readahead", ra, "BLKRAGET"],
    getfra: ["get filesystem readahead", ra, "BLKFRAGET"],
  };
  const SET = {
    setro: ["set read-only", "BLKROSET"],
    setrw: ["set read-write", "BLKROSET"],
    setbsz: ["set blocksize on file descriptor opening the block device", "BLKBSZSET"],
    setra: ["set readahead", "BLKRASET"],
    setfra: ["set filesystem readahead", "BLKFRASET"],
    flushbufs: ["flush buffers", "BLKFLSBUF"],
    rereadpt: ["reread partition table", "BLKRRPART"],
  };
  const BLOCKDEV_HELP = "\nUsage:\n blockdev [-v|-q] commands devices\n blockdev --report [devices]\n blockdev -h|-V\n\nCall block device ioctls from the command line.\n\nOptions:\n -q             quiet mode\n -v             verbose mode\n     --report   print report for specified (or all) devices\n\n -h, --help     display this help\n -V, --version  display version\n\nAvailable commands:\n --getsz                   get size in 512-byte sectors\n --setro                   set read-only\n --setrw                   set read-write\n --getro                   get read-only\n --getdiscardzeroes        get discard zeroes support status\n --getss                   get logical block (sector) size\n --getpbsz                 get physical block (sector) size\n --getiomin                get minimum I/O size\n --getioopt                get optimal I/O size\n --getalignoff             get alignment offset in bytes\n --getmaxsect              get max sectors per request\n --getbsz                  get blocksize\n --setbsz <bytes>          set blocksize on file descriptor opening the block device\n --getsize                 get 32-bit sector count (deprecated, use --getsz)\n --getsize64               get size in bytes\n --setra <sectors>         set readahead\n --getra                   get readahead\n --setfra <sectors>        set filesystem readahead\n --getfra                  get filesystem readahead\n --flushbufs               flush buffers\n --rereadpt                reread partition table\n\nFor more details see blockdev(8).\n"; // prettier-ignore
  C.blockdev = (argv, ctx) => {
    const h = ctx.host;
    const no = (text) => (ctx.err(`blockdev: ${text}\n`), 1);
    const AGAIN = "\nTry 'blockdev --help' for more information.";
    if (!argv.length) return no(`not enough arguments${AGAIN}`);
    if (argv[0] === "-h" || argv[0] === "--help") return BLOCKDEV_HELP;
    if (argv.some((a) => /^(-V|--version)$/.test(a)))
      return `blockdev from util-linux ${h.os === "rhel" ? "2.37.4" : "2.37.2"}\n`;
    const list = (path) => {
      const v = volumeAt(h, path);
      if (!v) return;
      const at = v.kind === "part" && v.o.start ? v.o.start * 2048 : 0;
      ctx.out(`${readOnly(v) ? "ro" : "rw"} ${String(ra(v)).padStart(5)} ${String(512).padStart(5)} ${String(4096).padStart(5)} ${String(at).padStart(15)} ${String(Math.round(v.mib * MiB)).padStart(15)}   ${path}\n`); // prettier-ignore
    };
    const cannot = (path) => {
      const node = h.vfs.node(path);
      if (!node) return no(`cannot open ${path}: No such file or directory`);
      return ctx.shell.canRead(ctx.resolve(path)) ? 0 : no(`cannot open ${path}: Permission denied`);
    };
    if (argv[0] === "--report") {
      const all = argv.slice(1);
      for (const path of all) if (cannot(path)) return 1;
      ctx.out("RO    RA   SSZ   BSZ        StartSec            Size   Device\n");
      const disks = [...h.vfs.nodes.keys()].filter((p) => /^\/dev\/[^/]+$/.test(p) && (h.vfs.lnode(p) || {}).block);
      for (const path of all.length ? all : ctx.user === "root" ? disks : []) list(path);
      return 0;
    }
    // the commands, then the devices: each command is given to each device
    let i = 0;
    let verbose = false;
    const todo = [];
    for (; i < argv.length && /^-/.test(argv[i]); i++) {
      if (argv[i] === "-v") verbose = true;
      else if (argv[i] === "-q") verbose = false;
      else {
        const name = argv[i].slice(2);
        const step = { name, value: undefined };
        if (/^set(bsz|ra|fra)$/.test(name)) step.value = argv[++i];
        todo.push(step);
      }
    }
    const devices = argv.slice(i);
    if (!devices.length) return no(`no device specified${AGAIN}`);
    for (const path of devices) {
      if (cannot(path)) return 1;
      const v = volumeAt(h, path);
      for (const { name, value } of todo) {
        const [about, answer, call] = ASK[name] || [];
        const [does, order] = SET[name] || [];
        if (!about && !does) return no(`Unknown command: --${name}${AGAIN}`);
        const failed = (what) => no(`ioctl error on ${call || order}: ${what}`);
        if (value !== undefined && !/^\d+$/.test(value)) return no(`failed to parse command argument: '${value}'`);
        if (!v) return failed("Inappropriate ioctl for device");
        if (about) {
          ctx.out(`${verbose && name !== "getsz" ? `${about}: ` : ""}${Math.round(answer(v))}\n`);
          continue;
        }
        if (ctx.user !== "root") return failed("Permission denied");
        if (name === "setbsz" && !/^(512|1024|2048|4096)$/.test(value)) return failed("Invalid argument");
        if (name === "rereadpt") {
          if (v.kind !== "disk") return failed("Invalid argument");
          if (
            v.sys ||
            protectedDev(v.dev) ||
            v.o.parts.some((p) =>
              K.inUse(
                h,
                vols(h).find((x) => x.o === p),
              ),
            )
          )
            return failed("Device or resource busy");
          IG.partitionsBoot(h);
        }
        if (/^set(ro|rw)$/.test(name)) {
          if (v.sys || protectedDev(v.dev)) return (ctx.err(PROTECTED(path) + "\n"), 1);
          v.o.ro = name === "setro";
        }
        if (/^setf?ra$/.test(name)) v.o.ra = Number(value);
        if (verbose) ctx.out(`${does} succeeded.\n`);
      }
    }
    return 0;
  };

  /* ---------------------------------------------------------------- file -s */
  /** What `file -s` says about the beginning of a device */
  IG.deviceKind = (h, path) => {
    const v = volumeAt(h, path);
    if (!v) return /zero|random/.test(path) ? "data" : "empty";
    const all = IG.signatures(h, v);
    const is = (type) => all.find((x) => x.type === type);
    const { fs, uuid, label } = v.o;
    if (is("LVM2_member"))
      return `LVM2 PV (Linux Logical Volume Manager), UUID: ${is("LVM2_member").uuid}, size: ${Math.round(v.mib * MiB)}`;
    if (fs === "swap" && is("swap"))
      return `Linux swap file, 4k page size, little endian, version 1, size ${Math.round((v.o.fsMiB * MiB) / 4096) - 1} pages, 0 bad pages, ${label ? `LABEL=${label}` : "no label"}, UUID=${uuid}`;
    if (fs === "xfs" && is("xfs")) return "SGI XFS filesystem data (blksz 4096, inosz 512, v2 dirs)";
    if (/^ext/.test(fs || "") && is(fs))
      return `Linux rev 1.0 ${fs} filesystem data${v.o.mount && fs !== "ext2" ? " (needs journal recovery)" : ""}, UUID=${uuid}${label ? `, volume name "${label}"` : ""}${fs === "ext4" ? " (extents) (64bit)" : ""} (large files)${fs === "ext4" ? " (huge files)" : ""}`;
    const table = (n, id, from, to, first, many, last) =>
      `partition ${n} : ID=0x${id}, start-CHS (${from}), end-CHS (${to}), startsector ${first}, ${many} sectors${last ? ", extended partition table (last)" : ""}`;
    const sectors = Math.round((v.mib * MiB) / 512);
    if (is("gpt") || is("PMBR"))
      return `DOS/MBR boot sector; ${table(1, "ee", "0x0,0,2", "0x3ff,255,63", 1, Math.min(sectors - 1, 0xffffffff), true)}`;
    if (is("dos")) {
      const rows = v.o.parts
        .filter((p) => p.num < 5)
        .map((p) => {
          const [first, last] = [Math.round(p.start * 2048), Math.round(p.end * 2048) - 1];
          return table(p.num, p.type, K.chsHex(first), K.chsHex(last), first, last - first + 1, false);
        });
      return `DOS/MBR boot sector${rows.length ? `; ${rows.join("; ")}` : ""}${rows.length ? ", extended partition table (last)" : ""}`;
    }
    return "data";
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
