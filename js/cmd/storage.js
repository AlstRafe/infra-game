/* Storage: block devices, partitions, LVM, filesystems, swap and mounts.
 * The root disk layout is fixed per OS (Ubuntu: plain ext4 partition, RHEL: LVM rhel-root/rhel-swap).
 * Extra disks from the host spec (`disks: [{ name, sizeGiB }]`) can be divided (fdisk, sfdisk, parted, growpart:
 * partitions.js), given to LVM (lvm.js), formatted and grown (mkfs.*, mkswap, resize2fs, xfs_growfs: filesystems.js) and
 * mounted (mount / fstab / mount -a / reboot: here). A file system keeps its own size (fsMiB), so `df` only grows after it
 * has been resized, and its own files (tree), which are seen only while it is mounted. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const C = (IG.commands = IG.commands || {});
  const opts = (...a) => IG.cliOpts(...a);
  const out = () => IG.cliOut();
  const lines = (t) => {
    const l = String(t).split("\n");
    if (l[l.length - 1] === "") l.pop();
    return l;
  };
  const join = (l) => (l.length ? l.join("\n") + "\n" : "");
  const root = (ctx) => ctx.user === "root";
  const fail = (msg, code = 1, stdout = "") => ({ stdout, stderr: msg.endsWith("\n") ? msg : msg + "\n", code });
  const MiB = 1048576,
    PE = 4; // LVM extent size (MiB)

  /* ---------------------------------------------------------------- state */
  const uuid = (seed) =>
    `${U.hex(seed, 8)}-${U.hex(seed + 1, 4)}-4${U.hex(seed + 2, 3)}-a${U.hex(seed + 3, 3)}-${U.hex(seed + 4, 12)}`;
  /** The ID of a PV, VG or LV: 32 letters and digits */
  const lvmId = (seed) => {
    const abc = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const s = (U.hex(seed, 64).match(/../g) || []).map((x) => abc[parseInt(x, 16) % 62]).join("");
    let i = 0;
    return [6, 4, 4, 4, 4, 4, 6].map((n) => s.slice(i, (i += n))).join("-");
  };
  const pname = (d, n) => d.name + (/\d$/.test(d.name) ? "p" : "") + n;
  const mapName = (vg, lv) => `${vg.replace(/-/g, "--")}-${lv.replace(/-/g, "--")}`;
  function st(h) {
    if (h._storage) return h._storage;
    h.disks = h.disks || [];
    for (const d of h.disks) Object.assign(d, { mib: d.sizeGiB * 1024, parts: d.parts || [], pt: d.pt || null });
    const s = (h._storage = {
      minor: 4 + h.disks.length,
      dm: 0,
      seq: 0,
      prio: -2,
      vgs: {},
      pvs: {},
      swapFiles: {},
      tmpfs: [],
    });
    if (h.os === "rhel") {
      const mib = h.diskGiB * 1024 - 1626;
      const ext = Math.floor((mib - 1) / PE);
      const [dev, pv] = ["/dev/nvme0n1p3", lvmId(h.name + "pv")];
      const born = (h.vfs.node("/etc/fstab") || {}).mtime || (h.world ? h.world.now() : 0);
      const lv = (name, dm, pe, n, more) =>
        Object.assign({ name, mib: n * PE, fsMiB: n * PE, seg: [{ pv, pe, n }], dm, sys: true, off: false, tags: [], alloc: "inherit", created: born, host: "localhost", lvid: lvmId(h.name + name) }, more); // prettier-ignore
      s.pvs[dev] = { vg: "rhel", mib, uuid: pv, sys: true };
      s.vgs.rhel = {
        uuid: lvmId(h.name + "vg"),
        sys: true,
        pe: PE,
        seq: 3,
        maxLv: 0,
        maxPv: 0,
        exported: false,
        fixed: false,
        alloc: "normal",
        tags: [],
        pvs: [{ uuid: pv, dev, mib, fixed: false, tags: [], sys: true }],
        lvs: [
          lv("swap", 1, 0, 512, { fs: "swap", swapOn: true, prio: s.prio--, uuid: uuid(h.name + "swap") }),
          lv("root", 0, 512, ext - 512, { fs: "xfs", mount: "/", uuid: "7b1a3a2e-6d2e-4a8f-9a1e-2b6c1e0f4a11" }),
        ],
      };
    }
    return s;
  }
  /** RHEL's root disk: the volumes "root" and "swap" */
  const rootLv = (h, name) => st(h).vgs.rhel.lvs.find((x) => x.name === name);
  const newId = (h, tag) => uuid(h.name + tag + st(h).seq++ + ":" + (h.world ? h.world.now() : 0));
  // every block device that can carry a signature: extra disks, their partitions, logical volumes
  function vols(h) {
    const s = st(h),
      v = [];
    h.disks.forEach((d, i) => {
      v.push({
        dev: "/dev/" + d.name,
        kname: d.name,
        name: d.name,
        o: d,
        kind: "disk",
        mib: d.mib,
        mm: `259:${4 + i}`,
      });
      for (const p of d.parts)
        v.push({
          dev: "/dev/" + p.name,
          kname: p.name,
          name: p.name,
          o: p,
          kind: "part",
          mib: /^[5f]$/.test(p.type) ? 1 / 1024 : p.end - p.start, // an extended one is only a table
          mm: `259:${p.minor}`,
          disk: d,
        });
    });
    for (const [vg, g] of Object.entries(s.vgs).sort(([a], [b]) => a.localeCompare(b)))
      for (const lv of [...g.lvs].filter((x) => !x.off).sort((a, b) => a.name.localeCompare(b.name)))
        v.push({
          dev: `/dev/${vg}/${lv.name}`,
          mapper: "/dev/mapper/" + mapName(vg, lv.name),
          kname: "dm-" + lv.dm,
          name: mapName(vg, lv.name),
          o: lv,
          kind: "lvm",
          mib: lv.of ? (g.lvs.find((x) => x.name === lv.of) || lv).mib : lv.mib, // a snapshot looks as large as its origin
          mm: `253:${lv.dm}`,
          vg,
          sys: lv.sys,
        });
    return v;
  }
  function findVol(h, dev) {
    if (!dev) return null;
    const u = String(dev).match(/^(?:UUID=|\/dev\/disk\/by-uuid\/)"?([^"]+)"?$/),
      l = String(dev).match(/^(?:LABEL=|\/dev\/disk\/by-label\/)"?([^"]+)"?$/);
    return (
      vols(h).find(
        (v) =>
          v.dev === dev ||
          v.mapper === dev ||
          "/dev/" + v.kname === dev ||
          (u && v.o.uuid && v.o.uuid.toLowerCase() === u[1].toLowerCase()) ||
          (l && v.o.label === l[1]),
      ) || null
    );
  }
  /** The devices of the root disk, on RHEL also its two volumes */
  const protectedDev = (d) =>
    /^\/dev\/(nvme0n1|xvda|sda)/.test(d) ||
    /^\/dev\/(mapper\/rhel-|rhel\/)(root|swap)$/.test(d) ||
    /^(UUID=7b1a3a2e|LABEL=(cloudimg-rootfs|UEFI))/i.test(d);
  const PROTECTED = (d) =>
    IG.t(
      `ℹ ルートディスク（{0}）の変更は訓練環境では禁止しています。練習には追加ディスク（lsblk で確認）を使ってください。`,
      { 0: d },
    );
  const pvOf = (h, v) => st(h).pvs[v.dev];
  // why a device can't be formatted / wiped right now
  function inUse(h, v) {
    if (v.o.mount) return "mounted";
    if (v.o.swapOn) return "swap";
    if (v.o.held) return "parts";
    const pv = pvOf(h, v);
    if (pv && pv.vg && lvsOnPv(h, v.dev).length) return "lvm"; // only volumes that run hold their disk
    if (v.kind === "disk")
      for (const p of v.o.parts) {
        const pv2 = vols(h).find((x) => x.o === p);
        if (inUse(h, pv2)) return "parts";
      }
    return null;
  }
  /** A device of the root disk as a volume where a program refuses it by itself, because it is in use; null for the others. */
  function rootUse(h, dev) {
    const own = findVol(h, dev);
    if (own && own.sys) return own;
    const all = rootTree(h).flatMap((n) => [n, ...n.kids]);
    const n = all.find((x) => "/dev/" + x.name === dev);
    if (!n || (!n.mnt && !n.kids.length)) return null;
    const o = {
      fs: n.fstype || null,
      uuid: n.uuid,
      label: n.label || null,
      fsMiB: n.bytes / MiB,
      mount: n.mnt || null,
    };
    return {
      dev,
      name: n.name,
      kname: n.name,
      kind: n.type,
      mib: n.bytes / MiB,
      o: Object.assign(o, { held: !!n.kids.length, parts: [], pt: n.type === "disk" ? "gpt" : null }),
    };
  }
  // signature found on the device (filesystem, LVM label or partition table)
  const sigOf = (h, v) => v.o.fs || (pvOf(h, v) ? "LVM2_member" : v.kind === "disk" && v.o.pt ? v.o.pt : null);

  /* ---------------------------------------------------------------- sizes */
  const hum1 = (b) => {
    const u = ["B", "K", "M", "G", "T"];
    let i = 0;
    while (b >= 1024 && i < 4) {
      b /= 1024;
      i++;
    }
    const s = i === 0 ? String(Math.round(b)) : b.toFixed(1).replace(/\.0$/, "");
    return s + u[i];
  };
  const humIEC = (b) => {
    const u = ["B", "KiB", "MiB", "GiB", "TiB"];
    let i = 0;
    while (b >= 1024 && i < 4) {
      b /= 1024;
      i++;
    }
    return (Number.isInteger(Math.round(b * 10) / 10) ? String(Math.round(b * 10) / 10) : b.toFixed(1)) + " " + u[i];
  };
  const lsz = (mib, long) => {
    if (!mib) return long ? "0   " : "0 ";
    const [u, f] = mib >= 1048576 ? ["t", 1048576] : mib >= 1024 ? ["g", 1024] : ["m", 1];
    const v = mib / f;
    const s = v.toFixed(2);
    return (Number(s) > v + 1e-9 ? "<" : "") + s + (long ? " " + u.toUpperCase() + "iB" : u);
  };
  const compact = (b) => {
    for (const [u, f] of /** @type {[string, number][]} */ ([
      ["TB", 1e12],
      ["GB", 1e9],
      ["MB", 1e6],
      ["kB", 1e3],
    ]))
      if (b >= 10 * f) {
        const v = b / f;
        return v.toFixed(Math.max(0, 2 - Math.floor(Math.log10(v)))) + u;
      }
    return Math.round(b) + "B";
  };
  // LVM / resize2fs style size: 10G 500M 1.5g 2T 100s (default unit MiB)
  function lsize(spec, def = "m") {
    const m = String(spec).match(/^([+-])?(\d+(?:\.\d+)?)([bskmgtpe])?(?:i?b)?$/i);
    if (!m) return null;
    const mul = { b: 1 / MiB, s: 512 / MiB, k: 1 / 1024, m: 1, g: 1024, t: 1048576, p: 1073741824, e: 1099511627776 }[
      (m[3] || def).toLowerCase()
    ];
    return { sign: m[1] || "", mib: Number(m[2]) * mul };
  }

  /* ---------------------------------------------------------------- the files of a file system */
  /** What a file system or a volume of LVM writes at the beginning of a device, and what it keeps. */
  const SIGN = "fs uuid label fsMiB made geo last tree checks errors fsckOk broken wiped spoilt".split(" ");
  /** Takes what lies at a folder out of the tree: [[path below it, node] …], "" is the folder itself. */
  function lift(h, at) {
    const { nodes } = h.vfs;
    const all = [...nodes].filter(([p]) => p === at || p.startsWith(at + "/"));
    for (const [p] of all) nodes.delete(p);
    return all.map(([p, n]) => [p.slice(at.length), n]);
  }
  const lay = (h, at, tree) => {
    for (const [p, n] of tree) h.vfs.nodes.set(at + p, n);
  };
  /** What a new file system holds. */
  const fresh = (fs, made) => {
    const dir = (mode) => ({ type: "d", mode, owner: "root", group: "root", mtime: made });
    const top = dir(fs === "tmpfs" ? 0o1777 : 0o755);
    return /^ext/.test(fs) ? [["", top], ["/lost+found", dir(0o700)]] : [["", top]]; // prettier-ignore
  };
  /** What is in the file system of a volume: [path below its top, node], also while it is not mounted. */
  function under(h, v) {
    const at = v.o.mount;
    if (!at) return (v.o.tree || fresh(v.o.fs, 0)).filter(([p]) => p);
    return [...h.vfs.nodes].filter(([p]) => p.startsWith(at + "/")).map(([p, n]) => [p.slice(at.length), n]);
  }
  /** From now on the folder `at` shows the files of `o` (a volume, or { tree } of a tmpfs). */
  function show(h, o, at, fs) {
    const hides = lift(h, at);
    lay(h, at, o.tree || fresh(fs, h.world ? h.world.now() : 0));
    Object.assign(o, { tree: null, hides, turn: (st(h).turn = (st(h).turn || 0) + 1) });
  }
  /** The other way round: the files stay on the volume, and what the folder held before is seen again. */
  function hide(h, o, at) {
    o.tree = lift(h, at);
    lay(h, at, o.hides || [["", { type: "d", mode: 0o755, owner: "root", group: "root", mtime: h.vfs.clock() }]]);
    o.hides = null;
  }
  /** Everything that is mounted by hand or by /etc/fstab, the newest first: { target, o, vol } */
  const mounted = (h) =>
    vols(h)
      .filter((v) => v.o.mount && !v.sys)
      .map((v) => ({ target: v.o.mount, o: v.o, vol: v }))
      .concat(st(h).tmpfs.map((t) => ({ target: t.target, o: t, vol: null })))
      .sort((a, b) => (b.o.turn || 0) - (a.o.turn || 0));
  /** Something has been written over the beginning of a device while it was in use: XFS writes its own once more. */
  function spoil(o) {
    if (!o.spoilt) return;
    if (o.fs === "xfs") Object.assign(o, { spoilt: false, broken: "unclean" });
    else for (const k of SIGN) o[k] = null;
  }
  function unmount(h, m) {
    hide(h, m.o, m.target);
    if (m.vol) Object.assign(m.o, { mount: null, opts: null, src: null });
    else st(h).tmpfs = st(h).tmpfs.filter((t) => t !== m.o);
    spoil(m.o);
    freeze(h);
  }
  /** Notes which folders belong to a file system that is mounted read-only. */
  function freeze(h) {
    st(h).frozen = mounted(h).filter((m) => /^ro\b/.test(m.o.opts || "")).map((m) => m.target); // prettier-ignore
  }
  IG.mountPoints = (h) => mounted(h).map((m) => m.target);
  /** Is a path in a file system that is mounted read-only? (js/sim/linux.js asks before each change) */
  IG.frozen = (h, p) => {
    const list = (h._storage && h._storage.frozen) || [];
    if (!list.length) return false;
    const at = IG.storageFor(h, p);
    return !!at && list.includes(at.target);
  };
  /** A line of the kernel, for dmesg */
  const kernel = (h, text) =>
    (h.kmsg = h.kmsg || []).push([((h.world ? h.world.now() : 0) - (h.bootAt || 0)) / 1000, text]);

  /* ---------------------------------------------------------------- /dev */
  /** The device files of the host as they are now: disks, partitions, /dev/mapper, /dev/<VG>/<LV>, /dev/disk/by-… */
  function nodes(h) {
    if (h.inside || !h.vfs) return;
    const s = st(h);
    const want = new Map();
    const link = (path, target) => want.set(path, { type: "l", target, mode: 0o777, owner: "root", group: "root" });
    const block = (name, mm, group = "disk") =>
      want.set(`/dev/${name}`, { type: "f", content: "", dev: true, block: true, mode: 0o660, owner: "root", group, rdev: mm.replace(":", ", ") }); // prettier-ignore
    const known = (name, o) => {
      if (o.uuid && o.fs !== "LVM2_member") link(`/dev/disk/by-uuid/${o.uuid}`, `../../${name}`);
      if (o.label)
        link(
          `/dev/disk/by-label/${o.label.replace(/[ /]/g, (c) => `\\x${c.charCodeAt(0).toString(16)}`)}`,
          `../../${name}`,
        );
      if (o.partuuid) link(`/dev/disk/by-partuuid/${o.partuuid}`, `../../${name}`);
    };
    for (const d of rootTree(h, true))
      for (const n of [d, ...d.kids]) {
        block(n.name, n.mm);
        known(n.name, { uuid: n.uuid, label: n.label, fs: n.fstype });
      }
    for (const d of [...rootTree(h, true), ...h.disks]) {
      const [, n] = /^nvme(\d+)n\d+$/.exec(d.name) || [];
      if (n) want.set(`/dev/nvme${n}`, { type: "f", content: "", dev: true, mode: 0o600, owner: "root", group: "root", rdev: `240, ${n}` }); // prettier-ignore
    }
    want.set("/dev/mapper/control", { type: "f", content: "", dev: true, mode: 0o600, owner: "root", group: "root", rdev: "10, 236" }); // prettier-ignore
    for (const v of vols(h)) {
      block(v.kname, v.mm);
      if (v.kind !== "lvm") {
        known(v.kname, v.o);
        continue;
      }
      link(v.mapper, `../${v.kname}`);
      if (!v.o.merging) link(v.dev, `../${v.kname}`);
      if (v.o.fs && !v.o.of) known(v.kname, v.o);
      for (const [end, dm] of [
        ["real", v.o.real],
        ["cow", v.o.cow],
      ])
        // prettier-ignore
        if (dm !== null && dm !== undefined) {
          block(`dm-${dm}`, `253:${dm}`);
          link(`${v.mapper}-${end}`, `../dm-${dm}`);
        }
    }
    const old = s.nodes || {};
    const now = Object.fromEntries([...want].map(([p, n]) => [p, n.target || n.rdev]));
    for (const p of Object.keys(old))
      if (now[p] !== old[p] && h.vfs.lexists(p)) {
        h.vfs.remove(p);
        const dir = p.slice(0, p.lastIndexOf("/"));
        if (dir !== "/dev" && dir !== "/dev/mapper" && !h.vfs.children(dir).length) h.vfs.remove(dir, true);
      }
    const t = Math.max(h.vfs.clock(), h.bootAt || 0);
    for (const [p, n] of want) {
      if (old[p] === now[p] && h.vfs.lexists(p)) continue;
      h.vfs.mkdirp(p.slice(0, p.lastIndexOf("/")));
      h.vfs.nodes.set(p, { ...n, mtime: t });
    }
    s.nodes = now;
  }
  IG.storageNodes = nodes;

  /* ---------------------------------------------------------------- mounts */
  const filesIn = (h, list, block = 4096) =>
    list.reduce((a, [, n]) => a + (n.type === "f" && !n.hole ? Math.ceil(h.vfs.fileSize(n) / block) * block : 0), 0);
  /** What df tells about a mounted volume: { size, used, avail } */
  function spaceOf(h, v) {
    const { o } = v;
    const files = filesIn(h, under(h, v));
    if (o.fs === "xfs") {
      const geo = IG.storageKit.xfsGeo(h, v);
      const size = o.fsMiB * MiB - geo.log * geo.bsize;
      const used = Math.round((32.5 + (o.fsMiB / 1024) * 7.143) * MiB) + files; // what the trees of XFS keep for themselves
      return { size, used, avail: Math.max(0, size - used) };
    }
    const geo = IG.storageKit.extGeo(h, v);
    const size = (geo.blocks - geo.overhead) * geo.bsize;
    const used = (geo.used - geo.overhead) * geo.bsize + files;
    const kept = (geo.reserved + Math.min(4096, Math.floor(geo.blocks / 50))) * geo.bsize;
    return { size, used, avail: Math.max(0, size - used - kept) };
  }
  /** What a container has mounted: its layers, small tmpfs for devices, the files and volumes of the host. */
  function insideMounts(h) {
    const disk = { size: h.diskGiB * 1024 ** 3, used: h.baseUsedGiB * 1024 ** 3 };
    const ram = h.memMiB * MiB;
    const tmp = (src, target, size, opts) => ({ src, target, type: "tmpfs", size, used: 0, opts });
    const own = h.vfs.nodes.mounts.map((m) =>
      m.type === "tmpfs"
        ? tmp("tmpfs", m.at, ram / 2, "rw,nosuid,nodev,noexec,relatime")
        : Object.assign({ src: "/dev/root", target: m.at, type: "ext4", opts: `${m.ro ? "ro" : "rw"},relatime` }, disk),
    );
    return [
      Object.assign({ src: "overlay", target: "/", type: "overlay", opts: "rw,relatime" }, disk),
      tmp("tmpfs", "/dev", 64 * MiB, "rw,nosuid,size=65536k,mode=755"),
      tmp("shm", "/dev/shm", 64 * MiB, "rw,nosuid,nodev,noexec,relatime,size=65536k"),
    ].concat(
      own.filter((m) => m.target !== "/etc/hosts"),
      Object.assign({ src: "/dev/root", target: "/etc/hosts", type: "ext4", opts: "rw,relatime" }, disk),
      tmp("tmpfs", "/proc/acpi", ram / 2, "ro,relatime"),
      tmp("tmpfs", "/sys/firmware", ram / 2, "ro,relatime"),
    );
  }
  /** The options of a mounted volume as the kernel shows them. said: what stood behind -o or in /etc/fstab */
  function kernelOptions(h, o, said) {
    const words = String(said || "").split(",").filter(Boolean); // prettier-ignore
    const has = (...x) => x.some((w) => words.includes(w));
    const value = (key) => words.filter((w) => w.startsWith(`${key}=`)).pop();
    const some = (list) => list.filter((w) => has(w));
    const all = [o.ro || has("ro") ? "ro" : "rw"];
    for (const x of ["suid", "dev", "exec"]) if (has(`no${x}`) || (has("user", "users") && !has(x))) all.push(`no${x}`);
    if (has("noatime", "nodiratime")) all.push(...some(["noatime", "nodiratime"]));
    if (!has("noatime", "strictatime")) all.push("relatime");
    if (IG.selinux && IG.selinux.on(h)) all.push("seclabel");
    if (o.fs === "xfs") {
      all.push(...some(["wsync", "noalign", "swalloc", "nouuid", "norecovery"]), "attr2");
      all.push(...some(["discard", "largeio"]), value("allocsize") || "", "inode64");
      all.push(value("logbufs") || "logbufs=8", value("logbsize") || "logbsize=32k");
      const quota = [has("usrquota", "uquota", "quota") && "usrquota", has("prjquota", "pquota") && "prjquota", has("grpquota", "gquota") && "grpquota"]; // prettier-ignore
      all.push(...(quota.some(Boolean) ? quota : ["noquota"]).map((x) => x || ""));
    } else {
      all.push(value("errors") === "errors=continue" ? "" : value("errors") || "", value("commit") || "");
      all.push(...some(["discard", "nodelalloc", "noauto_da_alloc", "journal_checksum", "nobarrier"]));
      if (has("noload", "norecovery")) all.push("norecovery");
      if (value("data") && value("data") !== "data=ordered") all.push(value("data"));
      if (has("usrquota", "grpquota", "quota")) all.push("quota", ...some(["usrquota", "grpquota"]));
    }
    return all.filter(Boolean).join(",");
  }
  function mounts(h) {
    if (h.inside) return insideMounts(h);
    const rhel = h.os === "rhel";
    const m = [
      {
        src: rhel ? "/dev/mapper/rhel-root" : "/dev/root",
        target: "/",
        type: rhel ? "xfs" : "ext4",
        size: rhel ? rootLv(h, "root").fsMiB * MiB * 0.998 : h.diskGiB * 1024 ** 3,
        used: h.diskUsedBytes(),
        opts: rhel
          ? "rw,relatime,seclabel,attr2,inode64,logbufs=8,logbsize=32k,noquota"
          : "rw,relatime,discard,errors=remount-ro",
      },
      { src: "tmpfs", target: "/dev/shm", type: "tmpfs", size: 3.9 * 1024 ** 3, used: 0, opts: "rw,nosuid,nodev" },
      {
        src: "tmpfs",
        target: "/run",
        type: "tmpfs",
        size: 1.6 * 1024 ** 3,
        used: 900 * 1024,
        opts: "rw,nosuid,nodev,size=1603620k,mode=755",
      },
    ];
    if (rhel)
      m.push({
        src: "/dev/nvme0n1p2",
        target: "/boot",
        type: "xfs",
        size: 960 * MiB,
        used: 283 * MiB,
        opts: "rw,relatime,seclabel,attr2,inode64,logbufs=8,logbsize=32k,noquota",
      });
    m.push({
      src: rhel ? "/dev/nvme0n1p1" : "/dev/nvme0n1p15",
      target: "/boot/efi",
      type: "vfat",
      size: (rhel ? 599 : 105) * MiB,
      used: (rhel ? 7.1 : 6.1) * MiB,
      opts: "rw,relatime,fmask=0077,dmask=0077",
    });
    for (const v of vols(h))
      if (v.o.mount && !v.sys) {
        m.push({
          src: v.o.src || v.mapper || v.dev, // the name that it had when it was mounted
          target: v.o.mount,
          type: v.o.fs,
          ...spaceOf(h, v),
          opts: v.o.opts || kernelOptions(h, v.o, ""),
          vol: v,
        });
      }
    for (const t of st(h).tmpfs)
      m.push({
        src: "tmpfs",
        target: t.target,
        type: "tmpfs",
        size: t.size,
        used: filesIn(
          h,
          [...h.vfs.nodes].filter(([p]) => p.startsWith(t.target + "/")),
        ),
        opts: "rw,relatime" + (t.opts ? "," + t.opts : ""),
      });
    return m;
  }
  IG.mounts = mounts;
  /** The file system that holds a path. */
  IG.storageFor = (h, path) =>
    mounts(h)
      .filter((m) => m.target === "/" || path === m.target || path.startsWith(`${m.target}/`))
      .sort((a, b) => b.target.length - a.target.length)[0];
  /** The number of the device that a path lies on, as stat shows it */
  IG.deviceOf = (h, path) => {
    const number = (mm) => {
      const [major, minor] = mm.split(":").map(Number);
      return major * 256 + minor;
    };
    if (path === "/dev" || /^\/dev\/(?!shm\b)/.test(path)) return h.os === "rhel" ? 6 : 5;
    const m = IG.storageFor(h, path);
    if (m.vol) return number(m.vol.mm);
    const minor = { "/dev/shm": 24, "/run": 25 }[m.target];
    if (m.type === "tmpfs") return minor || 45;
    if (h.os !== "rhel" || h.inside) return number(m.target === "/boot/efi" ? "259:3" : "259:1");
    return number({ "/": "253:0", "/boot": "259:2" }[m.target] || "259:1");
  };
  IG.storageState = st; // disks, PVs and VGs of a host (mission checks)
  C.df = (argv, ctx) => {
    const h = ctx.host;
    const { f, pos } = opts(argv, "tx", ["type", "output", "exclude-type"]);
    const hum = f.h || f["human-readable"],
      si = f.H;
    let ms = mounts(h);
    if (pos.length) {
      const o = out();
      const pick = [];
      for (const p of pos) {
        const v = p.startsWith("/dev/") ? findVol(h, p) : null;
        const m = v
          ? ms.find((x) => x.vol && x.vol.dev === v.dev)
          : ms
              .filter((x) => {
                const abs = ctx.resolve(p);
                return abs === x.target || abs.startsWith(x.target === "/" ? "/" : x.target + "/");
              })
              .sort((a, b) => b.target.length - a.target.length)[0];
        if (!v && p.startsWith("/dev/") && !ms.some((x) => x.src === p)) {
          o.e(`df: ${p}: No such file or directory`);
          continue;
        }
        if (!p.startsWith("/dev/") && !ctx.vfs.exists(ctx.resolve(p))) {
          o.e(`df: ${p}: No such file or directory`);
          continue;
        }
        if (m) pick.push(m);
        else if (v) pick.push({ src: p, target: "/dev", type: "devtmpfs", size: 4 * 1024 ** 3, used: 0 });
      }
      if (!pick.length) return o.r();
      ms = pick;
      if (o.se) {
        const r = C.df(argv.filter((a) => !pos.includes(a)).concat(pick.map((m) => m.target)), ctx);
        return { stdout: r.stdout, stderr: o.se, code: 1 };
      }
    }
    if (f.t || f.type)
      ms = ms.filter((m) =>
        String(f.t || f.type)
          .split(",")
          .includes(m.type),
      );
    if (f.x || f["exclude-type"])
      ms = ms.filter(
        (m) =>
          !String(f.x || f["exclude-type"])
            .split(",")
            .includes(m.type),
      );
    const fmt = (n) =>
      hum || si
        ? n === 0
          ? "0"
          : IG.humanSize(n, si)
        : f.m
          ? String(Math.ceil(n / MiB))
          : String(Math.ceil(n / 1024));
    // GNU df: human-readable size columns are at least 5 wide, Use% at least 4
    const tab = (all, left) => {
      const n = all[0].length;
      const w = all[0].map((_, k) =>
        Math.max(
          ...all.map((r) => r[k].length),
          (hum || si) && !left.includes(k) && k < n - 1 ? (k === n - 2 ? 4 : 5) : 0,
        ),
      );
      return join(
        all.map((r) =>
          r.map((c, k) => (left.includes(k) ? c.padEnd(w[k]) : k === r.length - 1 ? c : c.padStart(w[k]))).join(" "),
        ),
      );
    };
    const avail = (m) => (m.avail !== undefined ? m.avail : Math.max(0, m.size - m.used));
    if (IG.isBusybox(ctx)) {
      const say = (n) => (hum ? (n ? `${IG.humanSize(n).replace(/^(\d+)([A-Z])$/, "$1.0$2")}` : "0") : fmt(n));
      const share = (m) => `${m.used ? Math.round((m.used / (m.used + avail(m))) * 100) : 0}%`;
      return join(
        [
          `Filesystem           ${hum ? "     Size" : f.m ? "1M-blocks" : "1K-blocks"}      Used Available Use% Mounted on`,
        ].concat(
          ms.map(
            (m) =>
              `${m.src.padEnd(20)}${say(m.size).padStart(10)}${say(m.used).padStart(10)}${say(avail(m)).padStart(10)}${share(m).padStart(5)} ${m.target}`,
          ),
        ),
      );
    }
    const pct = (m) => (m.used ? Math.min(100, Math.ceil((m.used / (m.used + avail(m))) * 100)) : 0) + "%";
    if (f.i || f.inodes)
      return tab(
        [["Filesystem", "Inodes", "IUsed", "IFree", "IUse%", "Mounted on"]].concat(
          ms.map((m) => {
            const total = Math.round(m.size / 16384);
            const used = m.target === "/" ? 112000 + h.vfs.nodes.size : m.type === "tmpfs" ? 1 : 11;
            return [
              m.src,
              String(total),
              String(used),
              String(total - used),
              Math.ceil((used / total) * 100) + "%",
              m.target,
            ];
          }),
        ),
        [0],
      );
    const hdr = ["Filesystem"].concat(f.T ? ["Type"] : [], [
      hum || si ? "Size" : f.m ? "1M-blocks" : "1K-blocks",
      "Used",
      hum || si ? "Avail" : "Available",
      "Use%",
      "Mounted on",
    ]);
    const rows = ms.map((m) =>
      [m.src].concat(f.T ? [m.type] : [], [fmt(m.size), fmt(m.used), fmt(avail(m)), pct(m), m.target]),
    );
    if (f.total) {
      const t = ms.reduce((a, m) => [a[0] + m.size, a[1] + m.used, a[2] + avail(m)], [0, 0, 0]);
      rows.push(
        ["total"].concat(f.T ? ["-"] : [], [
          fmt(t[0]),
          fmt(t[1]),
          fmt(t[2]),
          Math.ceil((t[1] / (t[1] + t[2])) * 100) + "%",
          "-",
        ]),
      );
    }
    return tab([hdr].concat(rows), f.T ? [0, 1] : [0]);
  };
  const fstab = (h) =>
    lines(h.vfs.read("/etc/fstab") || "")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"))
      .map((l) => {
        const [src, target, type, o = "defaults", , pass = "0"] = l.split(/\s+/);
        return { src, target, type, opts: o, pass: Number(pass) || 0 };
      });
  const fstabStale = (h) => {
    const n = h.vfs.node("/etc/fstab");
    return !!n && n.mtime > (h.systemdFstab || 0);
  };
  const FSTAB_HINT =
    "mount: (hint) your fstab has been modified, but systemd still uses the old version;\n       use 'systemctl daemon-reload' to reload.";

  /* ---------------------------------------------------------------- swap */
  function swaps(h) {
    const r = [];
    for (const v of vols(h))
      if (v.o.swapOn)
        r.push({
          name: v.kind === "lvm" ? "/dev/" + v.kname : v.dev,
          type: "partition",
          kib: v.mib * 1024 - 4,
          prio: v.o.prio,
        });
    for (const [p, f] of Object.entries(st(h).swapFiles))
      if (f.on) r.push({ name: p, type: "file", kib: f.kib, prio: f.prio });
    return r;
  }
  IG.swapKiB = (h) => swaps(h).reduce((a, s) => a + s.kib, 0);

  /* ---------------------------------------------------------------- lsblk */
  /** The root disk as lsblk shows it; bare: without the volumes on it */
  function rootTree(h, bare) {
    const g = h.diskGiB;
    const n = (name, mm, bytes, type, mnt = "", fstype = "", extra = {}) =>
      Object.assign({ name, mm, bytes, type, mnt, fstype, ro: "0", kids: [] }, extra);
    if (h.os === "rhel") {
      const s = st(h);
      const p3 = n("nvme0n1p3", "259:3", s.pvs["/dev/nvme0n1p3"].mib * MiB, "part", "", "LVM2_member", {
        fsver: "LVM2 001",
        uuid: s.pvs["/dev/nvme0n1p3"].uuid,
      });
      p3.kids = (bare ? [] : lvsOnPv(h, "/dev/nvme0n1p3")).map((lv) =>
        lv.sys
          ? n(`rhel-${lv.name}`, `253:${lv.dm}`, lv.mib * MiB, "lvm", lv.mount || "[SWAP]", lv.fs, {
              fsver: lv.fs === "swap" ? "1" : "",
              uuid: lv.uuid,
              path: `/dev/mapper/rhel-${lv.name}`,
            })
          : volNode(
              h,
              vols(h).find((x) => x.o === lv),
              mounts(h),
            ),
      );
      return [
        Object.assign(n("nvme0n1", "259:0", g * 1024 ** 3, "disk"), {
          kids: [
            n("nvme0n1p1", "259:1", 600 * MiB, "part", "/boot/efi", "vfat", { fsver: "FAT32", uuid: "5C1D-9A2F" }),
            n("nvme0n1p2", "259:2", 1024 * MiB, "part", "/boot", "xfs", { uuid: uuid(h.name + "boot") }),
            p3,
          ],
        }),
      ];
    }
    return [
      n("loop0", "7:0", 25.2 * MiB, "loop", "/snap/amazon-ssm-agent/7993", "squashfs", { ro: "1", fsver: "4.0" }),
      n("loop1", "7:1", 55.7 * MiB, "loop", "/snap/core18/2846", "squashfs", { ro: "1", fsver: "4.0" }),
      Object.assign(n("nvme0n1", "259:0", g * 1024 ** 3, "disk"), {
        kids: [
          n("nvme0n1p1", "259:1", (g - 0.1) * 1024 ** 3, "part", "/", "ext4", {
            fsver: "1.0",
            label: "cloudimg-rootfs",
            uuid: uuid("root"),
          }),
          n("nvme0n1p14", "259:2", 4 * MiB, "part"),
          n("nvme0n1p15", "259:3", 106 * MiB, "part", "/boot/efi", "vfat", {
            fsver: "FAT32",
            label: "UEFI",
            uuid: "5C1D-9A2F",
          }),
        ],
      }),
    ];
  }
  function volNode(h, v, ms) {
    const pv = pvOf(h, v),
      mt = ms.find((x) => x.vol && x.vol.dev === v.dev);
    const fstype = v.o.fs || (pv ? "LVM2_member" : "");
    return {
      name: v.name,
      path: v.mapper || v.dev,
      mm: v.mm,
      bytes: v.mib * MiB,
      type: v.kind,
      ro: v.o.ro ? "1" : "0",
      mnt: v.o.swapOn ? "[SWAP]" : v.o.mount || "",
      fstype,
      fsver: { ext4: "1.0", swap: "1", LVM2_member: "LVM2 001" }[fstype] || "",
      label: v.o.label || "",
      uuid: v.o.uuid || (pv ? pv.uuid : ""),
      avail: mt ? mt.size - mt.used : null,
      fssize: mt ? mt.size : null,
      fsused: mt ? mt.used : null,
      pct: mt ? Math.ceil((mt.used / mt.size) * 100) + "%" : "",
      kids: [],
    };
  }
  /** The running volumes that have a piece on a device, in the order of their numbers */
  function lvsOnPv(h, dev) {
    const pv = st(h).pvs[dev];
    if (!pv || !st(h).vgs[pv.vg]) return [];
    const list = IG.storageKit.vgInfo(h, pv.vg).onPv(dev).filter((lv) => !lv.off); // prettier-ignore
    return list.sort((a, b) => (a.real ?? a.dm) - (b.real ?? b.dm));
  }
  /** The nodes of a running volume in lsblk: an origin and its snapshots lie on devices of their own. */
  function lvNodes(h, dev, all, ms) {
    const { vgs, pvs } = st(h);
    const g = vgs[(pvs[dev] || {}).vg];
    const node = (lv) => volNode(h, all.find((x) => x.o === lv), ms); // prettier-ignore
    const part = (lv, end, dm, mib, kids) => ({ name: `${node(lv).name}-${end}`, path: `/dev/mapper/${node(lv).name}-${end}`, mm: `253:${dm}`, bytes: mib * MiB, type: "lvm", ro: h.os === "rhel" && end === "real" && lv.ro ? "1" : "0", mnt: "", fstype: end === "real" ? lv.fs || "" : "DM_snapshot_cow", uuid: end === "real" ? lv.uuid : "", kids }); // prettier-ignore
    return lvsOnPv(h, dev).map((lv) => {
      const snaps = g.lvs.filter((x) => x.of === lv.name && !x.off);
      const top = lv.of ? g.lvs.find((x) => x.name === lv.of) : null;
      if (top) return part(lv, "cow", lv.cow, lv.mib, [node(lv)]);
      if (snaps.length) return part(lv, "real", lv.real, lv.mib, [lv, ...snaps].sort((a, b) => a.dm - b.dm).map(node)); // prettier-ignore
      return node(lv);
    });
  }
  function devTree(h) {
    const ms = mounts(h),
      all = vols(h);
    const lvKids = (dev) => lvNodes(h, dev, all, ms).sort((a, b) => a.mm.split(":")[1] - b.mm.split(":")[1]);
    const t = rootTree(h);
    for (const v of all.filter((x) => x.kind === "disk")) {
      const n = volNode(h, v, ms);
      n.kids = v.o.parts.length
        ? v.o.parts.map((p) => {
            const pvv = all.find((x) => x.o === p);
            const pn = volNode(h, pvv, ms);
            pn.kids = lvKids(pvv.dev);
            return pn;
          })
        : lvKids(v.dev);
      t.push(n);
    }
    return t;
  }
  const LSBLK_COLS = {
    "NAME": [(r) => r.pre + r.name],
    "KNAME": [(r) => r.name],
    "PATH": [(r) => r.path || "/dev/" + r.name],
    "MAJ:MIN": [
      (r) => {
        const [a, b] = r.mm.split(":");
        return a.padStart(3) + ":" + b;
      },
    ],
    "RM": [() => "0", 1],
    "SIZE": [(r) => (r.bytesMode ? String(Math.round(r.bytes)) : hum1(r.bytes)), 1],
    "RO": [(r) => r.ro, 1],
    "TYPE": [(r) => r.type],
    "MOUNTPOINT": [(r) => r.mnt],
    "MOUNTPOINTS": [(r) => r.mnt],
    "FSTYPE": [(r) => r.fstype || ""],
    "FSVER": [(r) => r.fsver || ""],
    "LABEL": [(r) => r.label || ""],
    "UUID": [(r) => r.uuid || ""],
    "FSAVAIL": [(r) => (r.avail == null ? "" : hum1(r.avail)), 1],
    "FSUSE%": [(r) => r.pct || "", 1],
    "FSSIZE": [(r) => (r.fssize == null ? "" : hum1(r.fssize)), 1],
    "FSUSED": [(r) => (r.fsused == null ? "" : hum1(r.fsused)), 1],
    "MODEL": [(r) => (r.type === "disk" ? "Amazon Elastic Block Store" : "")],
    "SERIAL": [(r) => (r.type === "disk" ? "vol0" + U.hex(r.name, 15) : "")],
  };
  C.lsblk = (argv, ctx) => {
    const h = ctx.host;
    const { f, pos } = opts(argv, "o", ["output"]);
    let cols =
      f.f || f.fs
        ? ["NAME", "FSTYPE", "FSVER", "LABEL", "UUID", "FSAVAIL", "FSUSE%", "MOUNTPOINTS"]
        : ["NAME", "MAJ:MIN", "RM", "SIZE", "RO", "TYPE", "MOUNTPOINTS"];
    const oc = f.o || f.output;
    if (oc) {
      cols = (String(oc).startsWith("+") ? cols.concat(String(oc).slice(1).split(",")) : String(oc).split(",")).map(
        (c) => c.toUpperCase(),
      );
      const bad = cols.find((c) => !LSBLK_COLS[c]);
      if (bad) return fail(`lsblk: unknown column: ${bad}`);
    }
    let t = devTree(h);
    if (pos.length) {
      const flat = [];
      const walk = (ns) =>
        ns.forEach((n) => {
          flat.push(n);
          walk(n.kids);
        });
      walk(t);
      t = pos.map((p) =>
        flat.find((n) => "/dev/" + n.name === p || n.path === p || (findVol(h, p) && findVol(h, p).name === n.name)),
      );
      const miss = t.findIndex((n) => !n);
      if (miss >= 0) return fail(`lsblk: ${pos[miss]}: not a block device`, 32);
    }
    const rows = [];
    const walk = (ns, pre) =>
      ns.forEach((n, i) => {
        const last = i === ns.length - 1;
        rows.push(
          Object.assign({}, n, {
            pre: f.l || f.list ? "" : pre === null ? "" : pre + (last ? "└─" : "├─"),
            name: f.p || f.paths ? /** @type {any} */ (n).path || "/dev/" + n.name : n.name,
            bytesMode: f.b || f.bytes,
          }),
        );
        if (!(f.d || f.nodeps)) walk(n.kids, pre === null ? "" : pre + (last ? "  " : "│ "));
      });
    t.forEach((n) => {
      rows.push(
        Object.assign({}, n, {
          pre: "",
          name: f.p || f.paths ? /** @type {any} */ (n).path || "/dev/" + n.name : n.name,
          bytesMode: f.b || f.bytes,
        }),
      );
      if (!(f.d || f.nodeps)) walk(n.kids, "");
    });
    const cells = rows.map((r) => cols.map((c) => LSBLK_COLS[c][0](r)));
    const all = (f.n || f.noheadings ? [] : [cols]).concat(cells);
    const w = cols.map((c, k) => Math.max(...all.map((r) => [...r[k]].length)));
    return join(
      all.map((r) =>
        r
          .map((c, k) =>
            LSBLK_COLS[cols[k]][1]
              ? c.padStart(w[k])
              : k === cols.length - 1
                ? c
                : c + " ".repeat(w[k] - [...c].length),
          )
          .join(" ")
          .trimEnd(),
      ),
    );
  };

  /* ---------------------------------------------------------------- blkid */
  function blkRows(h) {
    const s = st(h),
      rows = [];
    if (h.os === "rhel")
      rows.push(
        [
          "/dev/nvme0n1p1",
          {
            UUID: "5C1D-9A2F",
            BLOCK_SIZE: "512",
            TYPE: "vfat",
            PARTLABEL: "EFI System Partition",
            PARTUUID: "1d5e3c1a-01",
          },
        ],
        ["/dev/nvme0n1p2", { UUID: uuid(h.name + "boot"), BLOCK_SIZE: "512", TYPE: "xfs", PARTUUID: "1d5e3c1a-02" }],
        ["/dev/nvme0n1p3", { UUID: s.pvs["/dev/nvme0n1p3"].uuid, TYPE: "LVM2_member", PARTUUID: "1d5e3c1a-03" }],
        ["/dev/mapper/rhel-root", { UUID: rootLv(h, "root").uuid, BLOCK_SIZE: "512", TYPE: "xfs" }],
        ["/dev/mapper/rhel-swap", { UUID: rootLv(h, "swap").uuid, TYPE: "swap" }],
      );
    else
      rows.push(
        [
          "/dev/nvme0n1p1",
          { LABEL: "cloudimg-rootfs", UUID: uuid("root"), BLOCK_SIZE: "4096", TYPE: "ext4", PARTUUID: "8d6b5a4e-01" },
        ],
        [
          "/dev/nvme0n1p15",
          {
            LABEL_FATBOOT: "UEFI",
            LABEL: "UEFI",
            UUID: "5C1D-9A2F",
            BLOCK_SIZE: "512",
            TYPE: "vfat",
            PARTUUID: "8d6b5a4e-0f",
          },
        ],
        ["/dev/nvme0n1p14", { PARTUUID: "8d6b5a4e-0e" }],
      );
    for (const v of vols(h)) {
      if (v.sys) continue;
      const a = {};
      const pv = pvOf(h, v);
      if (v.o.label && v.o.fs) a.LABEL = v.o.label;
      if (v.o.fs) {
        a.UUID = v.o.uuid;
        if (v.o.fs !== "swap") a.BLOCK_SIZE = v.o.fs === "xfs" ? "512" : String((v.o.geo && v.o.geo.bsize) || 4096);
        a.TYPE = v.o.fs;
      } else if (pv) {
        a.UUID = pv.uuid;
        a.TYPE = "LVM2_member";
      } else if (v.kind === "disk" && v.o.pt) {
        a.PTUUID = String(v.o.ptuuid).toLowerCase().replace(/^0x/, "");
        a.PTTYPE = v.o.pt === "msdos" ? "dos" : v.o.pt;
      }
      if (v.kind === "part") {
        if (v.disk.pt === "gpt" && v.o.pname) a.PARTLABEL = v.o.pname;
        a.PARTUUID = v.o.partuuid;
      }
      if (Object.keys(a).length) rows.push([v.mapper || v.dev, a]);
    }
    return rows;
  }
  C.blkid = (argv, ctx) => {
    const h = ctx.host;
    const { f, pos } = opts(argv, "soUL", ["match-tag", "output"]);
    if (!root(ctx)) return { stdout: "", stderr: "", code: 2 };
    let rows = blkRows(h);
    if (h.os === "rhel") for (const [, a] of rows) delete a.BLOCK_SIZE; // util-linux of RHEL 9 leaves it out
    if (f.U || f.L) {
      const r = rows.find(([, a]) =>
        f.U ? (a.UUID || "").toLowerCase() === String(f.U).toLowerCase() : a.LABEL === f.L,
      );
      return r ? r[0] + "\n" : { stdout: "", stderr: "", code: 2 };
    }
    if (pos.length)
      rows = pos
        .map((p) => {
          const v = findVol(h, p);
          const row = rows.find(([d]) => d === p || (v && (d === v.dev || d === v.mapper)));
          return row && /** @type {[string, any]} */ ([p, row[1]]); // under the name that was typed
        })
        .filter(Boolean);
    const tags = [].concat(f.s || f["match-tag"] || []).flatMap((x) => String(x).split(","));
    const fmt = f.o || f.output || "full";
    const pick = (a) => Object.entries(a).filter(([k]) => !tags.length || tags.includes(k));
    if (!rows.length) return { stdout: "", stderr: "", code: 2 };
    if (fmt === "value") return join(rows.flatMap(([, a]) => pick(a).map(([, v]) => v)));
    if (fmt === "export")
      return rows
        .map(
          ([d, a]) =>
            `DEVNAME=${d}\n` +
            pick(a)
              .map(([k, v]) => `${k}=${v}\n`)
              .join(""),
        )
        .join("\n");
    return join(
      rows
        .map(
          ([d, a]) =>
            `${d}: ` +
            pick(a)
              .map(([k, v]) => `${k}="${v}"`)
              .join(" "),
        )
        .filter((l) => !/: $/.test(l)),
    );
  };

  // for partitions.js, filesystems.js and lvm.js
  IG.storageKit = {
    st,
    vols,
    findVol,
    inUse,
    sigOf,
    pvOf,
    newId,
    lvmId,
    pname,
    mapName,
    hum1,
    humIEC,
    lsz,
    lsize,
    /** 0x438, 1080, 1K → bytes, or null */
    sizeOf: (text) => {
      if (/^0x[\da-f]+$/i.test(text)) return parseInt(text, 16);
      const m = /^(\d+)(?:([KMGT])(?:iB)?)?$/i.exec(text);
      return m && Number(m[1]) * 1024 ** (m[2] ? "KMGT".indexOf(m[2].toUpperCase()) + 1 : 0);
    },
    compact,
    protectedDev,
    PROTECTED,
    rootUse,
    fail,
    root,
    fstab,
    SIGN,
    under,
    PE,
    nodes,
    rootTree,
    /** Unmounts a volume, whatever it is. */
    detach: (h, lv) => lv.mount && unmount(h, { o: lv, target: lv.mount, vol: true }),
    /** The parts of the root disk that carry something, for lvmdiskscan and pvs -a: [{ dev, mib, mm }] */
    rootParts: (h) =>
      rootTree(h, true)
        .flatMap((n) => n.kids)
        .filter((n) => n.bytes >= 2 * MiB)
        .map((n) => ({ dev: `/dev/${n.name}`, mib: n.bytes / MiB, mm: n.mm })),
    rootLv,
  };

  /* ---------------------------------------------------------------- mount / umount */
  function doMount(ctx, src, target, type, mopts, o) {
    const h = ctx.host;
    const t = ctx.resolve(target);
    if (type === "tmpfs" || src === "tmpfs") {
      if (!ctx.vfs.isDir(t)) return o.e(`mount: ${target}: mount point does not exist.`, 32);
      const m = String(mopts || "").match(/size=(\d+)([kmg%]?)/i);
      const ram = {
        target: h.vfs.real(t),
        size: m
          ? m[2] === "%"
            ? (h.memMiB * MiB * Number(m[1])) / 100
            : Number(m[1]) * ({ k: 1024, m: MiB, g: 1024 ** 3 }[m[2].toLowerCase()] || 1)
          : (h.memMiB * MiB) / 2,
        opts: mopts || "",
      };
      st(h).tmpfs.push(ram);
      show(h, ram, ram.target, "tmpfs");
      const mode = /\bmode=(\d+)/.exec(ram.opts);
      if (mode) h.vfs.node(ram.target).mode = parseInt(mode[1], 8);
      return;
    }
    if (protectedDev(src)) return o.e(`mount: ${target}: ${src} already mounted or mount point busy.`, 32);
    const v = findVol(h, src);
    if (!v)
      return o.e(
        /^(UUID|LABEL)=/.test(src)
          ? `mount: ${target}: can't find ${src}.`
          : `mount: ${target}: special device ${src} does not exist.`,
        32,
      );
    const dev = v.mapper || v.dev;
    const sig = v.o.fs || (pvOf(h, v) ? "LVM2_member" : null);
    if (sig === "swap" || sig === "LVM2_member") return o.e(`mount: ${target}: unknown filesystem type '${sig}'.`, 32);
    // util-linux 2.39 says where to look, older ones do not
    const more = /24\.04/.test(h.osPretty) ? "\n       dmesg(1) may have more information after failed mount system call." : ""; // prettier-ignore
    const unread = () => o.e(`mount: ${target}: can't read superblock on ${dev}.${more}`, 32);
    const xfs = sig === "xfs";
    if (v.o.of) IG.lvmKit.usedBy(h, v.vg, st(h).vgs[v.vg], v.o);
    const large = !!sig && v.o.fsMiB > v.mib + 1e-6; // the volume has been made smaller than its file system
    if (large && !xfs) {
      const { bsize } = IG.storageKit.extGeo(h, v);
      const n = (mib) => Math.floor((mib * MiB) / bsize);
      kernel(h, `EXT4-fs (${v.kname}): bad geometry: block count ${n(v.o.fsMiB)} exceeds size of device (${n(v.mib)} blocks)`); // prettier-ignore
    } else if (large) kernel(h, `XFS (${v.kname}): last sector read failed`);
    if (v.o.broken === "unclean") {
      kernel(h, `XFS (${v.kname}): Mounting V5 Filesystem${h.os === "rhel" ? ` ${v.o.uuid}` : ""}`);
      kernel(h, `XFS (${v.kname}): xfs_imap_lookup: xfs_ialloc_read_agi() returned error -117, agno 0`);
      kernel(h, `XFS (${v.kname}): Failed to read root inode 0x80, error 117`);
      if (h.os === "rhel") kernel(h, `XFS (${v.kname}): Uncorrected metadata errors detected; please run xfs_repair.`);
      return o.e(`mount: ${target}: mount(2) system call failed: Structure needs cleaning.${more}`, 32);
    }
    if (v.o.invalid || (xfs && (v.o.broken || large))) return unread();
    const free = /(^|,)nouuid(,|$)/.test(mopts || "");
    const twin = xfs && !free && vols(h).some((x) => x.o !== v.o && x.o.mount && x.o.uuid === v.o.uuid);
    if (twin) kernel(h, `XFS (${v.kname}): Filesystem has duplicate UUID ${v.o.uuid} - can't mount`);
    if (!sig || v.o.broken || large || twin || (type && type !== "auto" && type !== sig))
      return o.e(
        `mount: ${target}: wrong fs type, bad option, bad superblock on ${dev}, missing codepage or helper program, or other error.${more}`,
        32,
      );
    if (!ctx.vfs.isDir(t)) return o.e(`mount: ${target}: mount point does not exist.`, 32);
    if (v.o.mount) return o.e(`mount: ${target}: ${dev} already mounted on ${v.o.mount}.`, 32);
    if (v.o.ro && v.o.dirty && !/(^|,)(noload|norecovery)(,|$)/.test(mopts || "")) {
      if (xfs) kernel(h, `XFS (${v.kname}): recovery required on read-only device.`);
      if (xfs) kernel(h, `XFS (${v.kname}): write access unavailable, cannot proceed.`);
      else kernel(h, `EXT4-fs (${v.kname}): write access unavailable, cannot proceed (try mounting with noload)`);
      return o.e(`mount: ${target}: cannot mount ${dev} read-only.`, 32);
    }
    v.o.mount = h.vfs.real(t);
    v.o.src = dev;
    if (!v.o.ro) v.o.dirty = false;
    show(h, v.o, v.o.mount, v.o.fs);
    const asked = /(^|,)ro(,|$)/.test(mopts || "");
    if (v.o.ro && !asked) o.e(`mount: ${target}: WARNING: source write-protected, mounted read-only.`, o.code);
    if (xfs) {
      kernel(h, `XFS (${v.kname}): Mounting V5 Filesystem${h.os === "rhel" ? ` ${v.o.uuid}` : ""}`);
      kernel(h, `XFS (${v.kname}): Ending clean mount`);
      if (h.os !== "rhel") kernel(h, `xfs filesystem being mounted at ${v.o.mount} supports timestamps until 2038-01-19 (0x7fffffff)`); // prettier-ignore
    } else
      kernel(
        h,
        h.os === "rhel"
          ? `EXT4-fs (${v.kname}): mounted filesystem ${v.o.uuid} ${asked || v.o.ro ? "ro" : "r/w"} with ordered data mode. Quota mode: none.`
          : `EXT4-fs (${v.kname}): mounted filesystem with ordered data mode. Opts: (null). Quota mode: none.`,
      );
    v.o.last = { at: h.world ? h.world.now() : 0, on: v.o.mount, count: ((v.o.last || {}).count || 0) + 1 };
    v.o.fsckOk = false;
    v.o.opts = kernelOptions(h, v.o, mopts);
    freeze(h);
  }
  C.mount = (argv, ctx) => {
    const h = ctx.host;
    const { f, pos } = opts(argv, "toL", ["types", "options", "source", "target"]);
    const type = f.t || f.types;
    const mo = f.o || f.options;
    if (!pos.length && !f.a && !f.all) {
      const own = [
        ["sysfs", "/sys", "sysfs", "rw,nosuid,nodev,noexec,relatime"],
        ["proc", "/proc", "proc", "rw,nosuid,nodev,noexec,relatime"],
      ].map(([src, target, kind, how]) => ({ src, target, type: kind, opts: how }));
      return join(
        [...own, ...mounts(h)]
          .filter((m) => !type || m.type === type)
          .map((m) => `${m.src} on ${m.target} type ${m.type} (${m.opts})`),
      );
    }
    if (!root(ctx)) return fail("mount: only root can do that");
    const o = out();
    if (f.bind || f.B || f.rbind) {
      o.e(IG.t("ℹ bind マウントはこのシミュレータでは未対応です。"));
      return o.r();
    }
    if (f.a || f.all) {
      for (const e of fstab(h)) {
        if (e.type === "swap" || ["/", "/boot", "/boot/efi", "none"].includes(e.target) || /\bnoauto\b/.test(e.opts))
          continue;
        const v = findVol(h, e.src);
        if (v && v.o.mount === e.target) continue;
        if (e.type === "tmpfs" && st(h).tmpfs.some((x) => x.target === e.target)) continue;
        const before = o.code;
        doMount(ctx, e.src, e.target, e.type, e.opts, o);
        if (/\bnofail\b/.test(e.opts) && o.code) o.code = before;
      }
      if (fstabStale(h)) o.e(FSTAB_HINT, o.code);
      return o.r();
    }
    if (mo && /\bremount\b/.test(mo)) {
      const v = vols(h).find((x) => x.o.mount === ctx.resolve(pos[0]));
      if (!v) {
        o.e(`mount: ${pos[0]}: mount point not mounted or bad option.`, 32);
        return o.r();
      }
      if (v.o.ro && !/\bro\b/.test(mo)) {
        o.e(`mount: ${v.o.mount}: cannot remount ${v.o.src || v.dev} read-write, is write-protected.`, 32);
        return o.r();
      }
      const kept = (v.o.opts || kernelOptions(h, v.o, "")).split(",").filter((x) => !/^(ro|rw|relatime|seclabel)$/.test(x)); // prettier-ignore
      v.o.opts = kernelOptions(h, v.o, [...kept, mo.replace(/\b(remount|rw)\b/g, "")].join(","));
      freeze(h);
      return o.r();
    }
    if (pos.length === 1) {
      const e = fstab(h).find((x) => x.target === ctx.resolve(pos[0]) || x.src === pos[0]);
      if (!e) {
        o.e(`mount: ${pos[0]}: can't find in /etc/fstab.`, 1);
        return o.r();
      }
      doMount(ctx, e.src, e.target, type || e.type, mo || e.opts, o);
    } else doMount(ctx, pos[0], pos[1], type, mo, o);
    if (fstabStale(h)) o.e(FSTAB_HINT, o.code);
    return o.r();
  };
  C.umount = (argv, ctx) => {
    const h = ctx.host;
    const { f, pos } = opts(argv, "t");
    if (!pos.length && !f.a)
      return fail("Usage:\n umount [-hV]\n umount -a [options]\n umount [options] <source> | <directory>", 1);
    if (!root(ctx)) return fail("umount: only root can do that");
    const o = out();
    const targets = f.a ? mounted(h).map((m) => m.target) : pos;
    for (const t of targets) {
      const abs = t.startsWith("/dev/") ? t : ctx.resolve(t);
      if (abs === "/" || abs === "/boot" || abs === "/boot/efi" || abs === "/run" || abs === "/dev/shm") {
        o.e(`umount: ${abs}: target is busy.`, 32);
        continue;
      }
      const real = h.vfs.real(abs);
      const m = mounted(h).find(
        (x) => x.target === real || (x.vol && [x.vol.dev, x.vol.mapper, x.o.src, `/dev/${x.vol.kname}`].includes(t)),
      );
      if (!m) {
        o.e(
          `umount: ${t}: ${findVol(h, t) || !t.startsWith("/dev/") ? "not mounted" : "no mount point specified"}.`,
          32,
        );
        continue;
      }
      const at = m.target;
      const inside = (p) => p === at || p.startsWith(at + "/");
      const busy =
        ctx.shell.stack.some((s) => s.host === h.name && inside(s.cwd)) ||
        mounted(h).some((x) => x !== m && x.target !== at && inside(x.target));
      if (!(f.l || f.lazy) && busy) {
        o.e(`umount: ${at}: target is busy.`, 32);
        continue;
      }
      unmount(h, m);
    }
    return o.r();
  };
  C.findmnt = (argv, ctx) => {
    const h = ctx.host;
    const { f, pos } = opts(argv, "tSTo", ["types", "source", "target", "output"]);
    if (f.verify || f.x) {
      const o = out();
      let errs = 0,
        warns = 0;
      for (const e of fstab(h)) {
        const msgs = [];
        if (["/", "/boot", "/boot/efi"].includes(e.target)) continue;
        if (e.target !== "none" && e.type !== "swap" && !h.vfs.exists(e.target)) {
          if (/\bnoauto\b/.test(e.opts)) {
            msgs.push("   [W] unreachable target: No such file or directory");
            warns++;
          } else {
            msgs.push("   [E] unreachable on boot required target: No such file or directory");
            errs++;
          }
        }
        const v = protectedDev(e.src)
          ? "sys"
          : e.type === "swap" && !e.src.startsWith("/dev/") && !/=/.test(e.src)
            ? st(h).swapFiles[e.src]
              ? "file"
              : null
            : findVol(h, e.src);
        if (!v && /^(UUID|LABEL|PARTUUID|PARTLABEL)=/.test(e.src)) {
          msgs.push(`   [E] unreachable source: ${e.src}`);
          errs++;
        } else if (!v && !/^(tmpfs|proc|sysfs)$/.test(e.src)) {
          msgs.push(`   [W] ${e.src}: No such file or directory`);
          warns++;
        } else if (v && typeof v === "object") {
          const disk = v.o.fs || (pvOf(h, v) ? "LVM2_member" : "");
          if (e.type && e.type !== "auto" && disk !== e.type) {
            msgs.push(
              disk
                ? `   [E] ${e.type} does not match with on-disk ${disk}`
                : `   [W] cannot detect on-disk filesystem type`,
            );
            disk ? errs++ : warns++;
          }
        }
        if (msgs.length) o.o(`${e.target}\n${msgs.join("\n")}\n`);
      }
      if (fstabStale(h)) {
        o.o(
          `   [W] your fstab has been modified, but systemd still uses the old version;\n       use 'systemctl daemon-reload' to reload\n`,
        );
        warns++;
      }
      o.o(
        errs || warns
          ? `\n0 parse errors, ${errs} error${errs === 1 ? "" : "s"}, ${warns} warning${warns === 1 ? "" : "s"}\n`
          : "Success, no errors or warnings detected\n",
      );
      o.code = errs ? 1 : 0;
      return o.r();
    }
    let ms = mounts(h);
    const tgt = f.T || f.target || (pos[0] && !pos[0].startsWith("/dev/") ? ctx.resolve(pos[0]) : null);
    const src = f.S || f.source || (pos[0] && pos[0].startsWith("/dev/") ? pos[0] : null);
    if (tgt) ms = ms.filter((m) => m.target === tgt);
    if (src) {
      const v = findVol(h, src);
      ms = ms.filter((m) => m.src === src || (v && m.vol && m.vol.dev === v.dev));
    }
    if (f.t || f.types)
      ms = ms.filter((m) =>
        String(f.t || f.types)
          .split(",")
          .includes(m.type),
      );
    if ((tgt || src || f.t) && !ms.length) return { stdout: "", stderr: "", code: 1 };
    const rows = [["TARGET", "SOURCE", "FSTYPE", "OPTIONS"]].concat(ms.map((m) => [m.target, m.src, m.type, m.opts]));
    const w = [0, 1, 2].map((k) => Math.max(...rows.map((r) => r[k].length)));
    return join(
      (f.n || f.noheadings ? rows.slice(1) : rows).map((r) => r.map((c, k) => (k < 3 ? c.padEnd(w[k]) : c)).join(" ")),
    );
  };

  /* ---------------------------------------------------------------- swapon / swapoff */
  function swapCheckFile(ctx, p, shown, o) {
    const n = ctx.vfs.node(p);
    if (n.mode & 0o077)
      o.e(
        `swapon: ${shown}: insecure permissions ${(n.mode & 0o777).toString(8).padStart(4, "0")}, 0600 suggested.`,
        o.code,
      );
    if (n.owner !== "root")
      o.e(
        `swapon: ${shown}: insecure file owner ${(ctx.host.users[n.owner] || {}).uid ?? 1000}, 0 (root) suggested.`,
        o.code,
      );
  }
  function swapOn(ctx, t, o, prio) {
    const h = ctx.host,
      s = st(h);
    if (protectedDev(t) || (findVol(h, t) || {}).sys) {
      o.e(`swapon: ${t}: swapon failed: Device or resource busy`, 255);
      return;
    }
    if (!t.startsWith("/dev/") && !/^(UUID|LABEL)=/.test(t)) {
      const p = ctx.resolve(t);
      if (!ctx.vfs.exists(p)) {
        o.e(`swapon: cannot open ${t}: No such file or directory`, 255);
        return;
      }
      const sf = s.swapFiles[p];
      if (!sf) {
        o.e(`swapon: ${t}: read swap header failed`, 255);
        return;
      }
      if (sf.on) {
        o.e(`swapon: ${t}: swapon failed: Device or resource busy`, 255);
        return;
      }
      swapCheckFile(ctx, p, t, o);
      Object.assign(sf, { on: true, prio: prio ?? s.prio-- });
      return;
    }
    const v = findVol(h, t);
    if (!v) {
      o.e(`swapon: cannot open ${t}: No such file or directory`, 255);
      return;
    }
    if (v.o.fs !== "swap" || v.o.spoilt) {
      o.e(`swapon: ${t}: read swap header failed`, 255);
      return;
    }
    if (v.o.swapOn) {
      o.e(`swapon: ${t}: swapon failed: Device or resource busy`, 255);
      return;
    }
    Object.assign(v.o, { swapOn: true, prio: prio ?? s.prio-- });
  }
  C.swapon = (argv, ctx) => {
    const h = ctx.host;
    const { f, pos } = opts(argv, "p", ["priority"]);
    const show = () => {
      const sw = swaps(h);
      if (f.s || f.summary)
        return join(
          ["Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority"].concat(
            sw.map((x) => `${x.name.padEnd(40)}${x.type}\t${x.type === "file" ? "\t" : ""}${x.kib}\t\t0\t\t${x.prio}`),
          ),
        );
      if (!sw.length) return "";
      const rows = (f.noheadings ? [] : [["NAME", "TYPE", "SIZE", "USED", "PRIO"]]).concat(
        sw.map((x) => [
          x.name,
          x.type,
          f.bytes ? String(x.kib * 1024) : hum1(x.kib * 1024 + 4096),
          f.bytes ? "0" : "0B",
          String(x.prio),
        ]),
      );
      const w = [0, 1, 2, 3].map((k) => Math.max(...rows.map((r) => r[k].length)));
      return join(
        rows.map((r) =>
          r.map((c, k) => (k === 0 || k === 1 ? c.padEnd(w[k]) : k < 4 ? c.padStart(w[k]) : c.padStart(4))).join(" "),
        ),
      );
    };
    if (f.show || f.s || f.summary || (!pos.length && !f.a && !f.all)) return show();
    if (!root(ctx)) return fail(`swapon: ${pos[0] || "/swapfile"}: swapon failed: Operation not permitted`, 255);
    const o = out();
    const prio = f.p !== undefined ? Number(f.p) : f.priority !== undefined ? Number(f.priority) : undefined;
    if (f.a || f.all) {
      for (const e of fstab(h).filter((x) => x.type === "swap")) {
        if (protectedDev(e.src)) continue;
        const v = findVol(h, e.src);
        const sf = st(h).swapFiles[e.src];
        if ((v && v.o.swapOn) || (sf && sf.on)) continue;
        swapOn(ctx, e.src, o);
      }
      return o.r();
    }
    for (const t of pos) swapOn(ctx, t, o, prio);
    return o.r();
  };
  C.swapoff = (argv, ctx) => {
    const h = ctx.host;
    if (!root(ctx)) return fail("swapoff: Not superuser.");
    const { f, pos } = opts(argv, "");
    const o = out();
    if (f.a || f.all) {
      for (const v of vols(h)) if (v.o.swapOn && !v.sys) v.o.swapOn = false;
      for (const sf of Object.values(st(h).swapFiles)) sf.on = false;
      return o.r();
    }
    for (const t of pos) {
      if (protectedDev(t) || (findVol(h, t) || {}).sys) {
        o.e(IG.t("ℹ システムのスワップ（rhel-swap）は訓練環境では無効化しません。"), 1);
        continue;
      }
      const p = t.startsWith("/dev/") ? null : ctx.resolve(t);
      const sf = p && st(h).swapFiles[p];
      const v = !p && findVol(h, t);
      if (sf && sf.on) {
        sf.on = false;
        continue;
      }
      if (v && v.o.swapOn) {
        v.o.swapOn = false;
        spoil(v.o);
        continue;
      }
      const there = v || (p && ctx.vfs.exists(p));
      o.e(`swapoff: ${t}: swapoff failed: ${there ? "Invalid argument" : "No such file or directory"}`, 4);
    }
    return o.r();
  };

  /* ---------------------------------------------------------------- boot */
  // called by reboot: mounts come only from /etc/fstab; broken entries without nofail are reported
  IG.storageBoot = (h) => {
    const s = st(h);
    for (const m of mounted(h)) unmount(h, m);
    for (const v of vols(h)) if (!v.sys) v.o.swapOn = false;
    h.kmsg = [];
    IG.partitionsBoot(h);
    volumesBoot(h);
    nodes(h);
    for (const sf of Object.values(s.swapFiles)) sf.on = false;
    const problems = [];
    const ctx = { host: h, vfs: h.vfs, world: h.world, resolve: (p) => p, user: "root" };
    for (const e of fstab(h)) {
      if (["/", "/boot", "/boot/efi"].includes(e.target) || protectedDev(e.src) || /\bnoauto\b/.test(e.opts)) continue;
      const o = out();
      if (e.type === "swap") {
        if (e.src.startsWith("/dev/") || /^(UUID|LABEL)=/.test(e.src)) {
          const v = findVol(h, e.src);
          if (v && v.o.fs === "swap") v.o.swapOn = true;
          else o.e("x");
        } else if (s.swapFiles[e.src]) s.swapFiles[e.src].on = true;
        else o.e("x");
      } else doMount(ctx, e.src, e.target, e.type, e.opts, o);
      if (o.code && !/\bnofail\b/.test(e.opts)) problems.push(e);
      if (o.code) {
        h.log(
          "systemd",
          `systemd[1]: ${e.type === "swap" ? "dev-" + VFSbase(e.src) + ".swap" : unitName(e.target)}: Job ${e.type === "swap" ? e.src : e.target} failed with result 'dependency'.`,
        );
        h.log("systemd", `systemd[1]: Dependency failed for ${e.target === "none" ? e.src : e.target}.`);
      }
    }
    for (const v of vols(h)) if (v.o.mount) v.o.fsckOk = false;
    h.systemdFstab = h.world ? h.world.now() : Date.now();
    return problems.map((e) => `${e.src} ${e.target}`);
  };
  /** The boot starts the volume groups again: merges that waited are done, and what was asked not to start stays off. */
  function volumesBoot(h) {
    const { vgs } = st(h);
    const kit = IG.lvmKit;
    for (const g of Object.values(vgs)) for (const lv of g.lvs) if (!lv.sys) lv.swapOn = false;
    for (const [name, g] of Object.entries(vgs)) {
      if (!g.sys) for (const lv of g.lvs) if (!lv.of) kit.stop(g, lv);
      if (g.gone) delete vgs[name];
    }
    kit.settle(h);
    for (const name of kit.scanned(h).reverse()) {
      const g = vgs[name];
      for (const lv of [...g.lvs])
        if (g.lvs.includes(lv) && lv.off && !lv.skip && !g.exported && !kit.partial(h, g, lv)) kit.start(h, g, lv);
    }
  }
  const VFSbase = (p) => String(p).replace(/^\//, "").replace(/\//g, "-");
  const unitName = (t) => (t === "/" ? "-" : t.replace(/^\//, "").replace(/\//g, "-")) + ".mount";
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
