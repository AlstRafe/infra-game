/* File systems and swap areas: making them (mkfs.*, mkswap), looking after them (e2fsck, xfs_repair, resize2fs, tune2fs,
 * xfs_growfs, xfs_admin, e2label, swaplabel) and taking them away (wipefs). The words, the numbers and the questions are those
 * of e2fsprogs 1.46.5, xfsprogs 5.13 (Ubuntu) and 6.4 (RHEL) and util-linux 2.37.
 * What a file system keeps: fs, uuid, label, fsMiB (its size), made (when), geo (its numbers), last (the last mount), tree (its
 * files while it is not mounted), fsckOk, broken. */
(function (IG) {
  "use strict";
  const C = (IG.commands = IG.commands || {});
  const K = IG.storageKit;
  const { st, vols, findVol, inUse, newId, humIEC, protectedDev, PROTECTED, fail, root, sigOf, pvOf, sizeOf } = K;
  const MiB = 1048576;
  const E2FS = "1.46.5 (30-Dec-2021)";
  const rhel = (h) => h.os === "rhel";
  const release = (h) => (rhel(h) ? "2.37.4" : "2.37.2");
  /** Somebody sits at the terminal: a program that is given its input by another one does not ask. */
  const hands = (ctx) => !!(ctx.io.stdin && ctx.io.stdin.tty && ctx.io.fd && ctx.io.fd[1] && ctx.io.fd[1].term);
  const when = (ctx, t) => IG.strftime("%a %b %e %T %Y", t, IG.zoneFor(ctx, t));
  const shown = (sig) => (sig === "msdos" ? "dos" : sig);
  const known = (type) => /^(gpt|dos|msdos)$/.test(type);
  const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;

  /** Writes the beginning of a device: nothing of what was there is found any more. discard: neither is the rest. */
  function begin(h, v, sign, discard) {
    const s = st(h);
    if (discard && s.left) s.left = s.left.filter((x) => x.dev !== v.dev && !x.dev.startsWith(`${v.dev}p`));
    if (v.kind === "disk") IG.undivide(h, v.o, discard);
    else if (v.kind === "part" && discard) IG.discard(v.disk, v.o);
    delete s.pvs[v.dev];
    for (const k of K.SIGN) v.o[k] = null;
    Object.assign(v.o, sign);
    K.nodes(h);
  }

  /* ---------------------------------------------------------------- ext2, ext3, ext4: the numbers */
  const isPower = (n, base) => {
    let x = 1;
    while (x < n) x *= base;
    return x === n;
  };
  const hasSuper = (group) => group < 2 || [3, 5, 7].some((b) => isPower(group, b));
  const RATIO = { news: 4096, largefile: 1048576, largefile4: 4194304, floppy: 8192, small: 4096 };
  /** How mke2fs divides `mib` for a type. o: bsize, ratio, inodes, journal (MiB, 0: none), usage. perGroup (inodes) and
   *  tables (blocks for descriptors and their growth): what a file system keeps when its size changes */
  function extNumbers(h, type, mib, o = {}) {
    const small = o.usage || (mib < 3 ? "floppy" : mib < 512 ? "small" : "");
    const ratio = o.ratio || RATIO[small] || 16384;
    const bsize = o.bsize || (rhel(h) && /^(floppy|small)$/.test(small) ? 1024 : 4096);
    const first = bsize === 1024 ? 1 : 0;
    const per = bsize * 8;
    const descs = bsize / (type === "ext4" ? 64 : 32);
    let blocks = Math.floor((mib * MiB) / bsize + 1e-6);
    for (;;) {
      const groups = Math.max(1, Math.ceil((blocks - first) / per));
      const gdt = Math.ceil(groups / descs);
      const most = Math.min(blocks * 1024, 0xffffffff);
      const spare = o.tables
        ? Math.max(0, Math.min(bsize / 4, o.tables - gdt))
        : Math.min(Math.ceil(Math.ceil((most - first) / per) / descs) - gdt, bsize / 4);
      const wanted = o.perGroup ? o.perGroup * groups : Math.max(12, o.inodes || Math.floor((blocks * bsize) / ratio));
      const table = Math.ceil((Math.ceil(wanted / groups) * 256) / bsize);
      const inodes = Math.max(8, Math.floor((table * bsize) / 256)) & ~7;
      const rest = (blocks - first) % per;
      // a last group that has no room for its own tables is left out
      if (groups > 1 && rest && rest < 2 + table + (hasSuper(groups - 1) ? 1 + gdt + spare : 0) + 50) {
        blocks -= rest;
        continue;
      }
      const usual = [
        [2048, 0],
        [32768, 1024],
        [262144, 4096],
        [524288, 8192],
        [4194304, 16384],
        [8388608, 32768],
        [16777216, 65536],
        [33554432, 131072],
        [Infinity, 262144],
      ].find(([n]) => blocks < n)[1];
      const journal = type === "ext2" || o.journal === 0 ? 0 : o.journal ? (o.journal * MiB) / bsize : usual;
      const backups = [];
      for (let g = 1; g < groups; g++) if (hasSuper(g)) backups.push(first + g * per);
      const overhead = (backups.length + 1) * (1 + gdt + spare) + groups * (2 + table) + journal + first;
      const found = bsize === 1024 ? 12 : Math.max(2, Math.ceil(16384 / bsize)); // lost+found
      return {
        type,
        bsize,
        first,
        per,
        blocks,
        groups,
        gdt,
        spare,
        table,
        inodes: inodes * groups,
        journal,
        backups,
        overhead,
        used: overhead + 2 + found, // the root folder, lost+found and the list of blocks for a later growth
        reserved: Math.floor((blocks * (o.percent ?? 5)) / 100),
        noJournal: type !== "ext2" && o.journal === undefined && !usual,
      };
    }
  }
  /** The numbers of the file system on a volume, also of one that a mission has put there. */
  const extGeo = (h, v) => {
    if (!v.o.geo || v.o.geo.type !== v.o.fs || Math.abs((v.o.geo.blocks * v.o.geo.bsize) / MiB - v.o.fsMiB) > 128)
      v.o.geo = extNumbers(h, v.o.fs, v.o.fsMiB);
    return v.o.geo;
  };
  /** [files, blocks] that are in use */
  const inUseOf = (h, v) => {
    const geo = extGeo(h, v);
    let files = 11;
    let blocks = geo.used;
    for (const [path, n] of K.under(h, v)) {
      if (path === "/lost+found") continue;
      files++;
      if (n.type !== "l") blocks += n.type === "d" ? 1 : Math.ceil(h.vfs.fileSize(n) / geo.bsize);
    }
    return [files, blocks];
  };
  const listed = (numbers) => {
    let left = 0;
    let text = "";
    for (const [i, n] of numbers.entries()) {
      if (i) text += ", ";
      const need = String(n).length + 2;
      if (need > left) {
        text += "\n\t";
        left = 72;
      }
      left -= need;
      text += n;
    }
    return text;
  };

  /* ---------------------------------------------------------------- mke2fs */
  const EXT_USAGE = (me) =>
    `Usage: ${me} [-c|-l filename] [-b block-size] [-C cluster-size]\n\t[-i bytes-per-inode] [-I inode-size] [-J journal-options]\n\t[-G flex-group-size] [-N number-of-inodes] [-d root-directory]\n\t[-m reserved-blocks-percentage] [-o creator-os]\n\t[-g blocks-per-group] [-L volume-label] [-M last-mounted-directory]\n\t[-O feature[,...]] [-r fs-revision] [-E extended-option[,...]]\n\t[-t fs-type] [-T usage-type ] [-U UUID] [-e errors_behavior][-z undo_file]\n\t[-jnqvDFSV] device [blocks-count]\n`;
  /** 100000 (of `unit` bytes), 500M, 2G → bytes, or null */
  const bytesOf = (text, unit) => {
    const m = /^(\d+)([skmgt]?)$/i.exec(text);
    return m && Number(m[1]) * ({ s: 512, k: 1024, m: MiB, g: 1024 ** 3, t: 1024 ** 4 }[m[2].toLowerCase()] || unit);
  };
  /** What the programs find at the beginning of a device, in the words of mke2fs and tune2fs. */
  const contains = (ctx, dev, v) => {
    const sig = sigOf(ctx.host, v);
    if (known(sig)) return `Found a ${shown(sig)} partition table in ${dev}\n`;
    const { label, last, made } = v.o;
    let text = `${dev} contains a ${sig} file system${label ? ` labelled '${label}'` : ""}\n`;
    const on = last && lastPlace(ctx.host, v);
    if (/^ext/.test(sig) && last) text += `\tlast mounted on ${on ? `${on} on ` : ""}${when(ctx, last.at)}\n`;
    else if (/^ext/.test(sig) && made) text += `\tcreated on ${when(ctx, made)}\n`;
    return text;
  };
  /** The folder where an ext file system was mounted: it learns this only when a file is opened there. */
  const lastPlace = (h, v) => (v.o.last && K.under(h, v).some(([, n]) => n.type === "f") ? v.o.last.on : null);
  /** Why mke2fs leaves a device alone, or null. */
  const taken = (h, dev, v) => {
    const why = v ? inUse(h, v) : null;
    if (why === "mounted" || why === "swap") return `${dev} is mounted; will not make a filesystem here!`;
    return why ? `${dev} is apparently in use by the system; will not make a filesystem here!` : null;
  };
  function* mke2fs(argv, ctx, me, usualType) {
    const h = ctx.host;
    const no = (text, code = 1) => (ctx.err(text + "\n"), code);
    const got = IG.getopt(argv, "b:cd:e:g:i:jl:m:no:qr:s:t:vC:DE:FG:I:J:KL:M:N:O:R:ST:U:Vz:");
    if (got.bad) return (ctx.err(`${me}: ${got.bad}\n${EXT_USAGE(me)}`), 1);
    const { f, pos } = got;
    const bsize = f.b === undefined ? 0 : 2 ** Math.floor(Math.log2(Math.abs(bytesOf(f.b.replace(/^-/, ""), 1) || 1)));
    if (f.b !== undefined && !(bsize >= 1024 && bsize <= 65536)) return no(`${me}: invalid block size - ${f.b}`);
    const ratio = f.i === undefined ? 0 : bytesOf(f.i, 1) || 0;
    if (f.i !== undefined && !(ratio >= 1024 && ratio <= 67108864))
      return no(`${me}: invalid inode ratio ${f.i} (min 1024/max 67108864)`);
    if (f.m !== undefined && !(/^[\d.]+$/.test(f.m) && Number(f.m) <= 50))
      return no(`${me}: invalid reserved blocks percent - ${f.m}`);
    if (f.N !== undefined && !/^\d+$/.test(f.N)) return no(`${me}: bad num inodes - ${f.N}`);
    const label = f.L === undefined ? null : f.L.slice(0, 16);
    if (label !== null && label !== f.L) ctx.err(`Warning: label too long; will be truncated to '${label}'\n\n`);
    if (f.V) return no(`mke2fs ${E2FS}\n\tUsing EXT2FS Library version 1.46.5`, 0);
    const [dev, count] = pos;
    if (!dev || pos.length > 2) return (ctx.err(EXT_USAGE(me)), 1);
    if (!f.q) ctx.err(`mke2fs ${E2FS}\n`);
    const type = f.t || (usualType === "ext2" && (f.j || f.J) ? "ext3" : usualType);
    const v = findVol(h, dev);
    const busy = taken(h, dev, v) || (protectedDev(dev) && K.rootUse(h, dev) && taken(h, dev, K.rootUse(h, dev)));
    if (busy && v && f.F > 1) {
      const mounted = /is mounted/.test(busy);
      ctx.err(busy.replace("will not make a filesystem here!", `mke2fs forced anyway.${mounted ? "  Hope /etc/mtab is incorrect." : ""}`) + "\n"); // prettier-ignore
      if (sigOf(h, v)) ctx.out(contains(ctx, dev, v));
      return no(`${dev}: Device or resource busy while setting up superblock`);
    }
    if (busy) return no(busy);
    if (protectedDev(dev)) return no(PROTECTED(dev));
    if (!v && !dev.startsWith("/dev/") && ctx.vfs.isFile(ctx.resolve(dev)))
      return no(
        IG.t("ℹ ファイルの中のファイルシステムは再現していません。追加のディスク（lsblk で確認）を使ってください。"),
      );
    if (!v) return no(`The file ${dev} does not exist and no size was specified.`);
    if (!root(ctx)) return no(`${me}: Permission denied while trying to determine filesystem size`);
    const bytes = count === undefined ? v.mib * MiB : bytesOf(count, f.b ? bsize : 1024);
    if (!bytes) return no(`${me}: invalid blocks '${count}' on device '${dev}'`);
    const ask = function* () {
      const said = yield* ctx.ask("Proceed anyway? (y,N) ");
      if (said !== null && /^y/i.test(said)) return true;
      ctx.out("\n");
      return false;
    };
    if (bytes > v.mib * MiB) {
      ctx.err(`${me}: Filesystem larger than apparent device size.\n`);
      if (!f.F && !(yield* ask())) return 1;
      return no(`${me}: Device size reported to be zero.  Invalid partition specified, or\n\tpartition table wasn't reread after running fdisk, due to\n\ta modified partition being busy and in use.  You may need to reboot\n\tto re-read your partition table.\n`); // prettier-ignore
    }
    if (!/^ext[234]$/.test(type))
      return (ctx.out(`\nYour mke2fs.conf file does not define the ${type} filesystem type.\nAborting...\n`), 1);
    const wantsUuid = f.U && !/^(random|time|clear)$/.test(f.U);
    if (wantsUuid && !UUID.test(f.U)) return no(`${me}: could not parse UUID: ${f.U}\n`);
    if (hands(ctx) && sigOf(h, v)) {
      ctx.out(contains(ctx, dev, v));
      if (!f.F && !(yield* ask())) return 1;
    }
    if (v.o.ro) return no(`${dev}: Operation not permitted while setting up superblock`);
    const journal = /\^has_journal/.test(f.O || "") ? 0 : Number((/size=(\d+)/.exec(f.J || "") || [])[1]) || undefined;
    const geo = extNumbers(h, type, bytes / MiB, {
      bsize,
      ratio,
      inodes: Number(f.N) || 0,
      journal,
      usage: f.T,
      percent: f.m === undefined ? 5 : Number(f.m),
    });
    const id = wantsUuid ? f.U.toLowerCase() : newId(h, "fs");
    if (geo.noJournal) ctx.err("\nFilesystem too small for a journal\n");
    const discard = !f.K && !/nodiscard/.test(f.E || "");
    const say = (text) => f.q || ctx.out(text);
    const done = "done                            \n";
    if (f.v) say(`fs_types for mke2fs.conf resolution: '${type}'\n`);
    if (discard && !f.n) say(`Discarding device blocks: ${done}`);
    if (f.v) {
      const log = Math.log2(geo.bsize / 1024);
      const { inodes, blocks, reserved, groups, per } = geo;
      if (discard && !f.n) say("Discard succeeded and will return 0s - skipping inode table wipe\n");
      say(
        `Filesystem label=${label || ""}\nOS type: Linux\nBlock size=${geo.bsize} (log=${log})\nFragment size=${geo.bsize} (log=${log})\nStride=0 blocks, Stripe width=0 blocks\n${inodes} inodes, ${blocks} blocks\n${reserved} blocks (${((reserved / blocks) * 100).toFixed(2)}%) reserved for the super user\nFirst data block=${geo.first}\nMaximum filesystem blocks=${(geo.spare + geo.gdt) * (geo.bsize / (type === "ext4" ? 64 : 32)) * per}\n${groups} block group${groups > 1 ? "s" : ""}\n${per} blocks per group, ${per} fragments per group\n${inodes / groups} inodes per group\n`,
      );
    } else say(`Creating filesystem with ${geo.blocks} ${geo.bsize / 1024}k blocks and ${geo.inodes} inodes\n`);
    if (geo.groups > 1) say(`Filesystem UUID: ${id}\nSuperblock backups stored on blocks: ${listed(geo.backups)}\n\n`);
    else say("\n");
    if (f.n) return 0;
    begin(h, v, { fs: type, uuid: id, label, fsMiB: bytes / MiB, made: ctx.world.now(), geo, fsckOk: true }, discard);
    say(`Allocating group tables: ${done}Writing inode tables: ${done}`);
    if (geo.journal) say(`Creating journal (${geo.journal} blocks): done\n`);
    say("Writing superblocks and filesystem accounting information: done\n\n");
    return 0;
  }
  for (const type of ["ext2", "ext3", "ext4"])
    C[`mkfs.${type}`] = (argv, ctx) => mke2fs(argv, ctx, `mkfs.${type}`, type);
  C.mke2fs = (argv, ctx) => mke2fs(argv, ctx, "mke2fs", "ext2");
  /** mkfs -t ext4 -L data /dev/…: what follows the type belongs to mkfs.ext4 */
  C.mkfs = function* (argv, ctx) {
    const rest = argv.slice();
    let type = "ext2";
    if (argv.length === 1 && /^(-V|--version)$/.test(argv[0])) return `mkfs from util-linux ${release(ctx.host)}\n`;
    for (;;) {
      const m = /^(?:-t|--type=?)(.*)$/.exec(rest[0] || "");
      if (m) {
        rest.shift();
        type = m[1] || rest.shift();
      } else if (/^(-V|--verbose)$/.test(rest[0])) rest.shift();
      else break;
    }
    if (!rest.length) return fail("mkfs: no device specified\nTry 'mkfs --help' for more information.");
    if (!C["mkfs." + type] || !ctx.host.hasCommand("mkfs." + type))
      return fail(`mkfs: failed to execute mkfs.${type}: No such file or directory`);
    return yield* ctx.shell.invoking(["mkfs." + type, ...rest], ctx.io);
  };

  /* ---------------------------------------------------------------- XFS */
  const XFS_USAGE = (h) =>
    `Usage: mkfs.xfs\n/* blocksize */\t\t[-b size=num]\n/* config file */\t[-c options=xxx]\n/* metadata */\t\t[-m crc=0|1,finobt=0|1,uuid=xxx,rmapbt=0|1,reflink=0|1,\n\t\t\t    inobtcount=0|1,bigtime=0|1]\n/* data subvol */\t[-d agcount=n,agsize=n,file,name=xxx,size=num,\n\t\t\t    (sunit=value,swidth=value|su=num,sw=num|noalign),\n\t\t\t    sectsize=num\n/* force overwrite */\t[-f]\n/* inode size */\t[-i perblock=n|size=num,maxpct=n,attr=0|1|2,\n\t\t\t    projid32bit=0|1,sparse=0|1${rhel(h) ? ",nrext64=0|1" : ""}]\n/* no discard */\t[-K]\n/* log subvol */\t[-l agnum=n,internal,size=num,logdev=xxx,version=n\n\t\t\t    sunit=value|su=num,sectsize=num,lazy-count=0|1]\n/* label */\t\t[-L label (maximum 12 characters)]\n/* naming */\t\t[-n size=num,version=2|ci,ftype=0|1]\n/* no-op info only */\t[-N]\n/* prototype file */\t[-p fname]\n/* quiet */\t\t[-q]\n/* realtime subvol */\t[-r extsize=num,size=num,rtdev=xxx]\n/* sectorsize */\t[-s size=num]\n/* version */\t\t[-V]\n\t\t\tdevicename\n<devicename> is required unless -d name=xxx is given.\n<num> is xxx (bytes), xxxs (sectors), xxxb (fs blocks), xxxk (xxx KiB),\n      xxxm (xxx MiB), xxxg (xxx GiB), xxxt (xxx TiB) or xxxp (xxx PiB).\n<value> is xxx (512 byte blocks).\n`;
  /** The parts and the log that mkfs.xfs chooses. A file system that has grown keeps them and gets more parts. */
  function xfsNumbers(h, mib, bsize = 4096) {
    const blocks = Math.floor((mib * MiB) / bsize + 1e-6);
    const parts = mib >= 64 ? 4 : mib >= 32 ? 2 : 1;
    const least = (1368 * 4096) / bsize;
    const part = mib >= 4 * MiB ? (MiB * MiB) / bsize : Math.ceil(blocks / parts);
    const share = Math.floor((mib * MiB) / 2048 / bsize);
    const log = rhel(h)
      ? mib < 300
        ? least
        : Math.max((64 * MiB) / bsize, share)
      : mib < 1024
        ? least
        : Math.max((10 * MiB) / bsize, mib < 16384 ? 0 : share);
    return { type: "xfs", bsize, part, log: Math.min(log, 521728) };
  }
  function xfsMeta(h, dev, mib, geo = xfsNumbers(h, mib)) {
    const blocks = Math.floor((mib * MiB) / geo.bsize + 1e-6);
    const newer = rhel(h) ? "bigtime=1 inobtcount=1 nrext64=0" : "bigtime=0 inobtcount=0";
    return `meta-data=${dev.padEnd(22)} isize=512    agcount=${Math.ceil(blocks / geo.part)}, agsize=${geo.part} blks\n         =                       sectsz=512   attr=2, projid32bit=1\n         =                       crc=1        finobt=1, sparse=1, rmapbt=0\n         =                       reflink=1    ${newer}\ndata     =                       bsize=${String(geo.bsize).padEnd(6)} blocks=${blocks}, imaxpct=25\n         =                       sunit=0      swidth=0 blks\nnaming   =version 2              bsize=4096   ascii-ci=0, ftype=1\nlog      =internal log           bsize=${String(geo.bsize).padEnd(6)} blocks=${geo.log}, version=2\n         =                       sectsz=512   sunit=0 blks, lazy-count=1\nrealtime =none                   extsz=4096   blocks=0, rtextents=0\n`;
  }
  /** What the XFS programs say when the kernel does not let them write */
  const unwritten = (me, what) =>
    `${me}: pwrite failed: Operation not permitted\nlibxfs_bwrite: write failed on ${what}, err=1\n`;
  C["mkfs.xfs"] = (argv, ctx) => {
    const h = ctx.host;
    const no = (text) => (ctx.err(text + "\n"), 1);
    const usage = (text) => no(text + "\n" + XFS_USAGE(h).trimEnd());
    const got = IG.getopt(argv, "b:c:d:i:l:L:m:n:KNp:qr:s:CfV");
    if (got.bad) return usage(`mkfs.xfs: ${got.bad}\nunknown option ${(/'(.)'/.exec(got.bad) || [])[1]} `);
    const { f, pos } = got;
    if (f.V) return `mkfs.xfs version ${rhel(h) ? "6.4.0" : "5.13.0"}\n`;
    if (f.L && f.L.length > 12) return usage(`Invalid value ${f.L} for -L option`);
    if (pos.length > 1) return usage("extra arguments");
    const [dev] = pos;
    if (!dev) return usage("No device name specified");
    const size = (/size=(\d+[a-z]?)/.exec(f.b || "") || [])[1];
    const bsize = size ? bytesOf(size, 1) : 4096;
    if (!isPower(bsize, 2)) return usage(`Invalid value ${size} for -b size option. Value must be a power of 2.`);
    const own = protectedDev(dev) && K.rootUse(h, dev);
    const v = own || findVol(h, dev);
    if (!v && !protectedDev(dev) && !dev.startsWith("/dev/") && ctx.vfs.isFile(ctx.resolve(dev)))
      return no(
        IG.t("ℹ ファイルの中のファイルシステムは再現していません。追加のディスク（lsblk で確認）を使ってください。"),
      );
    if (!v && !protectedDev(dev)) return usage(`Error accessing specified device ${dev}: No such file or directory`);
    if (!root(ctx)) return no(`mkfs.xfs: cannot open ${dev}: Permission denied`);
    const busy = v && inUse(h, v);
    if (busy === "mounted") return usage(`mkfs.xfs: ${dev} contains a mounted filesystem`);
    if (busy) return no(`mkfs.xfs: cannot open ${dev}: Device or resource busy`);
    if (protectedDev(dev)) return no(PROTECTED(dev));
    const sig = sigOf(h, v);
    if (sig && !f.f && !f.C)
      return no(
        `mkfs.xfs: ${dev} appears to contain ${known(sig) ? `a partition table (${shown(sig)})` : `an existing filesystem (${sig})`}.\nmkfs.xfs: Use the -f option to force overwrite.`,
      );
    if (rhel(h) && v.mib < 300)
      ctx.err(
        "Filesystem should be larger than 300MB.\nLog size should be at least 64MB.\nSupport for filesystems like this one is deprecated and they will not be supported in future releases.\n",
      );
    if (v.mib < 16) return no(`size ${Math.round((v.mib * MiB) / bsize)} of data subvolume is too small, minimum 4096 blocks`); // prettier-ignore
    const geo = xfsNumbers(h, v.mib, bsize);
    if (!f.q || f.N) ctx.out(xfsMeta(h, dev, v.mib, geo));
    if (f.N) return 0;
    if (v.o.ro) {
      const last = (Math.floor((v.mib * MiB) / 131072) * 256 - 256).toString(16);
      ctx.err([`(unknown) bno 0x${last}/0x100`, "(unknown) bno 0x0/0x100", "xfs_sb bno 0x0/0x1"].map((what, i) => `${unwritten("mkfs.xfs", what)}mkfs.xfs: Releasing dirty buffer to free list!\n${i < 2 ? "found dirty buffer (bulk) on free list!\n" : ""}`).join("")); // prettier-ignore
      return no("mkfs.xfs: libxfs_device_zero write failed: Operation not permitted");
    }
    const id = (/uuid=([\da-f-]{36})/i.exec(f.m || "") || [])[1] || newId(h, "fs");
    const sign = { fs: "xfs", uuid: id, label: f.L || null, fsMiB: v.mib, made: ctx.world.now(), geo, fsckOk: true };
    begin(h, v, sign, !f.K);
    if (!f.K && !f.q) ctx.out("Discarding blocks...Done.\n");
    return 0;
  };

  const xfsGeo = (h, v) => (v.o.geo && v.o.geo.type === "xfs" ? v.o.geo : (v.o.geo = xfsNumbers(h, v.o.fsMiB)));
  /** [name, size, numbers] of the XFS that is mounted at a folder or lies on a device; `any`: also of one that is not mounted */
  function xfsAt(ctx, t, any) {
    const h = ctx.host;
    if (rhel(h)) {
      const lv = K.rootLv(h, "root");
      const volume = { o: lv, mib: lv.mib };
      if (["/", "/dev/mapper/rhel-root", "/dev/rhel/root"].includes(t))
        return ["/dev/mapper/rhel-root", lv.fsMiB, xfsGeo(h, volume), volume];
      if (["/boot", "/dev/nvme0n1p2"].includes(t)) return ["/dev/nvme0n1p2", 1024, null];
    }
    const at = t.startsWith("/dev/") ? null : h.vfs.real(ctx.resolve(t));
    const v = at ? vols(h).find((x) => x.o.mount === at) : findVol(h, t);
    if (!v || v.o.fs !== "xfs" || (!any && !v.o.mount)) return null;
    return [v.mapper || v.dev, v.o.fsMiB, xfsGeo(h, v), v];
  }
  C.xfs_growfs = (argv, ctx) => {
    const h = ctx.host;
    const got = IG.getopt(argv, "dD:e:ilL:m:np:rR:t:xV");
    if (got.bad || got.pos.length !== 1)
      if (!got.f || !got.f.V)
        return fail(
          `${got.bad ? `xfs_growfs: ${got.bad}\n` : ""}Usage: xfs_growfs [options] mountpoint\n\nOptions:\n\t-d          grow data/metadata section\n\t-l          grow log section\n\t-r          grow realtime section\n\t-n          don't change anything, just show geometry\n\t-i          convert log from external to internal format\n\t-t          alternate location for mount table (/etc/mtab)\n\t-x          convert log from internal to external format\n\t-D size     grow data/metadata section to size blks\n\t-L size     grow/shrink log section to size blks\n\t-R size     grow realtime section to size blks\n\t-e size     set realtime extent size to size blks\n\t-m imaxpct  set inode max percent to imaxpct\n\t-V          print version information`,
          2,
        );
    const { f, pos } = got;
    if (f.V) return `xfs_growfs version ${rhel(h) ? "6.4.0" : "5.13.0"}\n`;
    const [t] = pos;
    if (!t.startsWith("/dev/") && !ctx.vfs.exists(ctx.resolve(t)))
      return fail(`xfs_growfs: path resolution failed for ${t}: No such file or directory`);
    const at = xfsAt(ctx, t);
    if (!at) return fail(`xfs_growfs: ${t} is not a mounted XFS filesystem`);
    const [name, mib, geo, v] = at;
    if (!root(ctx)) return fail(`xfs_growfs: cannot open ${name}: Permission denied`);
    ctx.out(xfsMeta(h, name, mib, geo || undefined));
    if (!v) return 0;
    const now = blocksOf(mib, geo);
    const most = blocksOf(v.mib, geo);
    const to = f.D ? Number(f.D) : most;
    if (to > most) return (ctx.err(`data size ${to} too large, maximum is ${most}\n`), 1);
    if (to === now) {
      if (f.d || f.D) ctx.err("data size unchanged, skipping\n");
      return 0;
    }
    if (to < now) {
      ctx.err(
        `[EXPERIMENTAL] try to shrink unused space ${to}, old size is ${now}\nxfs_growfs: XFS_IOC_FSGROWFSDATA xfsctl failed: Invalid argument\n${IG.t("ℹ XFS は縮小できません（拡張のみ）。")}\n`,
      );
      return 1;
    }
    if (f.n) return 0;
    v.o.fsMiB = (to * geo.bsize) / MiB;
    ctx.out(`data blocks changed from ${now} to ${to}\n`);
    return 0;
  };
  const blocksOf = (mib, geo) => Math.floor((mib * MiB) / geo.bsize + 1e-6);
  const noXfs = (me, dev) =>
    `${me}: ${dev} is not a valid XFS filesystem (unexpected SB magic number 0x00000000)\nUse -F to force a read attempt.`;
  C.xfs_info = (argv, ctx) => {
    const h = ctx.host;
    const got = IG.getopt(argv, "t:V");
    if (got.f && got.f.V) return `xfs_info version ${rhel(h) ? "6.4.0" : "5.13.0"}\n`;
    if (got.bad || got.pos.length !== 1) return fail("Usage: xfs_info [-V] [-t mtab] [mountpoint|device|file]", 2);
    const [t] = got.pos;
    const at = xfsAt(ctx, t, true);
    const v = findVol(h, t);
    if (at && (!at[3] || at[3].o.mount)) return xfsMeta(h, at[0], at[1], at[2] || undefined);
    if (!v && !ctx.vfs.exists(ctx.resolve(t)))
      return fail(`${t}: No such file or directory\n\nfatal error -- couldn't initialize XFS library`);
    if (!v && ctx.vfs.isDir(ctx.resolve(t))) return fail(`xfs_info: cannot open ${t}: Is a directory`);
    if (!root(ctx)) return fail(`xfs_info: cannot open ${t}: Permission denied`);
    return at ? xfsMeta(h, t, at[1], at[2] || undefined) : fail(noXfs("xfs_info", t));
  };
  C.xfs_admin = (argv, ctx) => {
    const h = ctx.host;
    const got = IG.getopt(argv, "c:efjlL:O:pr:uU:V");
    const { f, pos } = got;
    if (f && f.V) return `xfs_admin version ${rhel(h) ? "6.4.0" : "5.13.0"}\n`;
    if (got.bad || !pos.length)
      return fail(
        `${got.bad ? `xfs_admin: ${got.bad}\n` : ""}Usage: xfs_admin [-efjlpuV] [-c 0|1] [-L label] [-O v5_feature] [-r rtdev] [-U uuid] device [logdev]`,
        2,
      );
    const [dev] = pos;
    const v = findVol(h, dev);
    if (!v && !protectedDev(dev))
      return fail(`${dev}: No such file or directory\n\nfatal error -- couldn't initialize XFS library`);
    if (!root(ctx)) return fail(`xfs_admin: cannot open ${dev}: Permission denied`);
    const writes = f.L !== undefined || f.U !== undefined || f.c !== undefined || f.O !== undefined;
    if (writes && (protectedDev(dev) || v.o.mount))
      return fail(`xfs_admin: ${dev} contains a mounted filesystem\n\nfatal error -- couldn't initialize XFS library`);
    if (!v) return fail(PROTECTED(dev));
    if (v.o.fs !== "xfs") return fail(noXfs("xfs_admin", dev));
    for (const [key, value] of got.said) {
      if (key === "l") ctx.out(`label = "${v.o.label || ""}"\n`);
      if (key === "u") ctx.out(`UUID = ${v.o.uuid}\n`);
      if (key === "L") {
        ctx.out("writing all SBs\n");
        const label = value === "--" ? "" : value.slice(0, 12);
        if (value.length > 12) ctx.err(`xfs_admin: truncating label length from ${value.length} to 12\n`);
        const { part } = xfsGeo(h, v);
        const groups = Math.ceil(blocksOf(v.o.fsMiB, xfsGeo(h, v)) / part);
        for (let i = 0; v.o.ro && i < groups; i++)
          ctx.err(`${unwritten("xfs_admin", `xfs_sb bno 0x${(i * part * 8).toString(16)}/0x1`)}write error: Operation not permitted\n`); // prettier-ignore
        if (!v.o.ro) v.o.label = label || null;
        ctx.out(`new label = "${label}"\n`);
      }
      if (key === "U") {
        if (!/^(generate|nil|rewrite|restore)$/.test(value) && !UUID.test(value))
          return (ctx.err("xfs_admin: invalid UUID\n"), 1);
        v.o.uuid = value === "generate" ? newId(h, "fs") : UUID.test(value) ? value.toLowerCase() : v.o.uuid;
        ctx.out(`Clearing log and setting UUID\nwriting all SBs\nnew UUID = ${v.o.uuid}\n`);
      }
    }
    K.nodes(h);
    return 0;
  };
  C.xfs_repair = (argv, ctx) => {
    const h = ctx.host;
    const got = IG.getopt(argv, "c:o:fl:m:r:LnDvVdPet:");
    if (got.f && got.f.V) return `xfs_repair version ${rhel(h) ? "6.4.0" : "5.13.0"}\n`;
    if (got.bad || got.pos.length !== 1)
      return fail(
        `${got.bad ? `xfs_repair: ${got.bad}\n` : ""}Usage: xfs_repair [options] device\n\nOptions:\n  -f           The device is a file\n  -L           Force log zeroing. Do this as a last resort.\n  -l logdev    Specifies the device where the external log resides.\n  -m maxmem    Maximum amount of memory to be used in megabytes.\n  -n           No modify mode, just checks the filesystem for damage.\n               (Cannot be used together with -e.)\n  -P           Disables prefetching.\n  -r rtdev     Specifies the device where the realtime section resides.\n  -v           Verbose output.\n  -c subopts   Change filesystem parameters - use xfs_admin.\n  -o subopts   Override default behaviour, refer to man page.\n  -t interval  Reporting interval in seconds.\n  -d           Repair dangerously.\n  -e           Exit with a non-zero code if any errors were repaired.\n               (Cannot be used together with -n.)\n  -V           Reports version and exits.`,
      );
    const [dev] = got.pos;
    const look = got.f.n;
    const v = findVol(h, dev);
    if (!v && !protectedDev(dev))
      return fail(
        `${dev}: No such file or directory\n${dev}: No such file or directory\n\nfatal error -- couldn't initialize XFS library`,
      );
    if (!root(ctx)) return fail(`xfs_repair: cannot open ${dev}: Permission denied`);
    if (protectedDev(dev) || v.o.mount)
      return fail(
        `xfs_repair: ${dev} contains a mounted filesystem\nxfs_repair: ${dev} contains a mounted and writable filesystem\n\nfatal error -- couldn't initialize XFS library`,
      );
    if (v.o.fs !== "xfs")
      return fail(
        `Phase 1 - find and verify superblock...\nbad primary superblock - bad magic number !!!\n\nattempting to find secondary superblock...\n.........................................................Sorry, could not find valid secondary superblock\nExiting now.`,
      );
    const parts = Math.ceil(blocksOf(v.o.fsMiB, xfsGeo(h, v)) / xfsGeo(h, v).part);
    const each = Array.from({ length: parts }, (_, i) => `        - agno = ${i}\n`).join("");
    if (v.o.broken) return fail(IG.t("ℹ この操作は再現していません。"));
    const log = (text) => ctx.err(text);
    log(
      `Phase 1 - find and verify superblock...\nPhase 2 - using internal log\n        - zero log...\n        - scan filesystem freespace and inode maps...\n        - found root inode chunk\nPhase 3 - for each AG...\n        - scan ${look ? "(but don't clear)" : "and clear"} agi unlinked lists...\n        - process known inodes and perform inode discovery...\n${each}        - process newly discovered inodes...\nPhase 4 - check for duplicate blocks...\n        - setting up duplicate extent list...\n        - check for inodes claiming duplicate blocks...\n${each}`,
    );
    if (look) ctx.out("No modify flag set, skipping phase 5\n");
    else log("Phase 5 - rebuild AG headers and trees...\n");
    if (!look && v.o.ro) {
      log(`${unwritten("xfs_repair", "xfs_sb bno 0x0/0x1")}couldn't force needsrepair, err=1\n`);
      log(`${unwritten("xfs_repair", "xfs_bnobt bno 0x20/0x8")}\nfatal error -- Error 1 while creating bnobt btree for AG 0.\n`); // prettier-ignore
      return 1;
    }
    log(
      `${look ? "" : "        - reset superblock...\n"}Phase 6 - check inode connectivity...\n${look ? "" : "        - resetting contents of realtime bitmap and summary inodes\n"}        - traversing filesystem ...\n        - traversal finished ...\n        - moving disconnected inodes to lost+found ...\n${look ? "Phase 7 - verify link counts...\nNo modify flag set, skipping filesystem flush and exiting.\n" : "Phase 7 - verify and correct link counts...\ndone\n"}`,
    );
    return 0;
  };

  /* ---------------------------------------------------------------- swap areas */
  C.mkswap = (argv, ctx) => {
    const h = ctx.host;
    const got = IG.getopt(argv, "cfp:L:v:U:Vh", { "check": "c", "force": "f", "pagesize": "p", "label": "L", "swapversion": "v", "uuid": "U", "version": "V", "help": "h", "lock": "?", "verbose": "" }); // prettier-ignore
    const again = "\nTry 'mkswap --help' for more information.";
    if (got.bad) return fail(`mkswap: ${got.bad}${again}`);
    const { f, pos } = got;
    if (f.h)
      return "\nUsage:\n mkswap [options] device [size]\n\nSet up a Linux swap area.\n\nOptions:\n -c, --check               check bad blocks before creating the swap area\n -f, --force               allow swap size area be larger than device\n -p, --pagesize SIZE       specify page size in bytes\n -L, --label LABEL         specify label\n -v, --swapversion NUM     specify swap-space version number\n -U, --uuid UUID           specify the uuid to use\n     --verbose             verbose output\n     --lock[=<mode>]       use exclusive device lock (yes, no or nonblock)\n -h, --help                display this help\n -V, --version             display version\n\nFor more details see mkswap(8).\n";
    if (f.V) return `mkswap from util-linux ${release(h)}\n`;
    const [t, count] = pos;
    if (!t) return fail(`mkswap: error: Nowhere to set up swap on?${again}`);
    if (pos.length > 2) return fail(`mkswap: only one device argument is currently supported${again}`);
    if (f.U && !/^(clear|random|time)$/.test(f.U) && !UUID.test(f.U)) return fail("mkswap: error: parsing UUID failed");
    const s = st(h);
    const own = protectedDev(t) && K.rootUse(h, t);
    const v = own || (t.startsWith("/dev/") ? findVol(h, t) : null);
    const path = v ? null : ctx.resolve(t);
    const n = path && ctx.vfs.isFile(path) ? ctx.vfs.node(path) : null;
    if (protectedDev(t) && !own) return fail(PROTECTED(t));
    if (!v && !n) return fail(`mkswap: cannot open ${t}: No such file or directory`);
    if (v ? !root(ctx) : !ctx.shell.canWrite(path)) return fail(`mkswap: cannot open ${t}: Permission denied`);
    const whole = v ? v.mib * MiB : ctx.vfs.fileSize(n);
    const bytes = Math.floor((/^\d+$/.test(count || "") ? Number(count) * 1024 : whole) / 4096) * 4096;
    if (count !== undefined && !/^\d+$/.test(count)) return fail(`mkswap: invalid block count argument: '${count}'`);
    if (bytes > whole && !f.f)
      return fail(
        `mkswap: error: size ${bytes / 1024} KiB is larger than device size ${Math.floor(whole / 4096) * 4} KiB`,
      );
    if (bytes < 40960) return fail("mkswap: error: swap area needs to be at least 40 KiB");
    const busy = v ? inUse(h, v) : s.swapFiles[path] && s.swapFiles[path].on;
    if (busy && busy !== "lvm" && busy !== "parts")
      return fail(`mkswap: error: ${t} is mounted; will not make swapspace`);
    if (busy) return fail(`mkswap: cannot open ${t}: Device or resource busy`);
    if (n && n.mode & 0o077)
      ctx.err(
        `mkswap: ${t}: insecure permissions ${(n.mode & 0o777).toString(8).padStart(4, "0")}, fix with: chmod 0600 ${t}\n`,
      );
    if (n && n.owner !== "root" && root(ctx))
      ctx.err(`mkswap: ${t}: insecure file owner ${IG.idOf ? IG.idOf(h, n.owner) : 1000}, fix with: chown 0:0 ${t}\n`);
    const sig = v ? sigOf(h, v) : s.swapFiles[path] ? "swap" : null;
    if (v && v.o.ro) return fail("mkswap: unable to erase bootbits sectors");
    if (known(sig) && !f.f)
      ctx.err(
        `mkswap: ${t}: warning: don't erase bootbits sectors\n        (${shown(sig)} partition table detected). Use -f to force.\n`,
      );
    else if (sig && !f.f) ctx.err(`mkswap: ${t}: warning: wiping old ${shown(sig)} signature.\n`);
    const uuid = f.U && UUID.test(f.U) ? f.U.toLowerCase() : newId(h, "sw");
    const label = f.L ? f.L.slice(0, 16) : null;
    if (v) begin(h, v, { fs: "swap", uuid, label, fsMiB: bytes / MiB, made: ctx.world.now() }, false);
    else s.swapFiles[path] = { uuid, label, kib: bytes / 1024 - 4, on: false };
    if (f.L && f.L.length > 15) ctx.err("mkswap: Label was truncated.\n");
    ctx.out(
      `Setting up swapspace version 1, size = ${humIEC(bytes - 4096)} (${bytes - 4096} bytes)\n${label ? "LABEL=" + label : "no label"}, UUID=${uuid}\n`,
    );
    return 0;
  };
  C.swaplabel = (argv, ctx) => {
    const h = ctx.host;
    const got = IG.getopt(argv, "hL:U:V", { label: "L", uuid: "U", version: "V", help: "h" });
    const again = "\nTry 'swaplabel --help' for more information.";
    if (got.bad) return fail(`swaplabel: ${got.bad}${again}`);
    const { f, pos } = got;
    if (f.h)
      return "\nUsage:\n swaplabel [options] <device>\n\nDisplay or change the label or UUID of a swap area.\n\nOptions:\n -L, --label <label> specify a new label\n -U, --uuid <uuid>   specify a new uuid\n\n -h, --help          display this help\n -V, --version       display version\n\nFor more details see swaplabel(8).\n";
    if (f.V) return `swaplabel from util-linux ${release(h)}\n`;
    const [t] = pos;
    if (!t) return fail(`swaplabel: no device specified${again}`);
    const v = t.startsWith("/dev/") ? findVol(h, t) : null;
    const path = ctx.resolve(t);
    const file = st(h).swapFiles[path];
    if (!v && !protectedDev(t) && !ctx.vfs.exists(path))
      return fail(`swaplabel: ${t}: unable to probe device: No such file or directory`);
    if (v || protectedDev(t) ? !root(ctx) : !ctx.shell.canRead(path))
      return fail(`swaplabel: ${t}: unable to probe device: Permission denied`);
    const o = v ? v.o : file;
    if (!o || (v && v.o.fs !== "swap")) return fail(`swaplabel: ${t}: not a valid swap partition`);
    if (f.U && !UUID.test(f.U)) return fail("swaplabel: failed to parse UUID: " + f.U);
    if (v && v.o.ro && (f.L !== undefined || f.U)) return fail(`swaplabel: ${t}: failed to write label: Operation not permitted`); // prettier-ignore
    if (f.L !== undefined) o.label = f.L.slice(0, 16) || null;
    if (f.L && f.L.length > 16) ctx.err(`swaplabel: label is too long. Truncating it to '${o.label}'\n`);
    if (f.U) o.uuid = f.U.toLowerCase();
    K.nodes(h);
    return f.L !== undefined || f.U ? 0 : `${o.label ? `LABEL: ${o.label}\n` : ""}UUID:  ${o.uuid}\n`;
  };

  /* ---------------------------------------------------------------- wipefs */
  const MAGIC = {
    ext2: [0x438, "53 ef"],
    ext3: [0x438, "53 ef"],
    ext4: [0x438, "53 ef"],
    xfs: [0, "58 46 53 42"],
    swap: [0xff6, "53 57 41 50 53 50 41 43 45 32"],
    LVM2_member: [0x218, "4c 56 4d 32 20 30 30 31"],
    gpt: [0x200, "45 46 49 20 50 41 52 54"],
    PMBR: [0x1fe, "55 aa"],
    dos: [0x1fe, "55 aa"],
  };
  /** Every signature of a volume: { type, off, bytes, uuid, label, at (what it belongs to) } */
  function signatures(h, v) {
    const all = [];
    const add = (type, x = {}) =>
      all.push({ type, off: MAGIC[type][0], bytes: MAGIC[type][1], uuid: "", label: "", ...x });
    if (v.o.fs && !v.o.spoilt) add(v.o.fs, { uuid: v.o.uuid, label: v.o.label || "" });
    const pv = pvOf(h, v);
    if (pv) add("LVM2_member", { uuid: pv.uuid });
    const table = v.kind === "disk" ? (v.o.next || v.o).pt : null; // with a partition in use the kernel keeps the old one
    if (table === "gpt") {
      add("gpt");
      add("gpt", { off: Math.round(v.mib * MiB) - 512 });
      add("PMBR");
    }
    if (table === "msdos") add("dos");
    return all.filter((s) => !(v.o.wiped || []).includes(s.off)); // pvcreate asks for each one
  }
  IG.signatures = signatures;
  const WIPE_COLS = { DEVICE: "device", OFFSET: "offset", TYPE: "type", UUID: "uuid", LABEL: "label", LENGTH: "length", USAGE: "usage" }; // prettier-ignore
  C.wipefs = (argv, ctx) => {
    const h = ctx.host;
    const got = IG.getopt(argv, "abfhiJnO:o:pqt:V", { "all": "a", "backup": "b", "force": "f", "help": "h", "lock": "?", "no-act": "n", "offset": "o", "parsable": "p", "quiet": "q", "types": "t", "version": "V", "json": "J", "noheadings": "i", "output": "O" }); // prettier-ignore
    const again = "\nTry 'wipefs --help' for more information.";
    if (got.bad) return fail(`wipefs: ${got.bad}${again}`);
    const { f, pos } = got;
    if (f.h)
      return '\nUsage:\n wipefs [options] <device>\n\nWipe signatures from a device.\n\nOptions:\n -a, --all           wipe all magic strings (BE CAREFUL!)\n -b, --backup        create a signature backup in $HOME\n -f, --force         force erasure\n -i, --noheadings    don\'t print headings\n -J, --json          use JSON output format\n -n, --no-act        do everything except the actual write() call\n -o, --offset <num>  offset to erase, in bytes\n -O, --output <list> COLUMNS to display (see below)\n -p, --parsable      print out in parsable instead of printable format\n -q, --quiet         suppress output messages\n -t, --types <list>  limit the set of filesystem, RAIDs or partition tables\n     --lock[=<mode>] use exclusive device lock (yes, no or nonblock)\n -h, --help          display this help\n -V, --version       display version\n\nArguments:\n <num> arguments may be followed by the suffixes for\n   GiB, TiB, PiB, EiB, ZiB, and YiB (the "iB" is optional)\n\nAvailable output columns:\n     UUID  partition/filesystem UUID\n    LABEL  filesystem LABEL\n   LENGTH  magic string length\n     TYPE  superblok type\n   OFFSET  magic string offset\n    USAGE  type description\n   DEVICE  block device name\n\nFor more details see wipefs(8).\n';
    if (f.V) return `wipefs from util-linux ${release(h)}\n`;
    if (!pos.length) return fail(`wipefs: no device specified${again}`);
    const wipe = f.a || f.o !== undefined;
    if (f.b && !wipe) ctx.err("wipefs: The --backup option is meaningless in this context\n");
    // -t ext4,noxfs: with "no" in front of the first word all but these
    const types = f.t ? String(f.t).replace(/^no/, "").split(",").map((x) => x.replace(/^no/, "")) : null; // prettier-ignore
    const meant = (s) => !types || types.includes(s.type) !== /^no/.test(String(f.t));
    const offsets = got.said.filter(([k]) => k === "o").map(([, x]) => (sizeOf(x) === null ? NaN : sizeOf(x)));
    if (offsets.some(Number.isNaN)) return fail(`wipefs: invalid offset argument: '${f.o}'`);
    const cols = f.O
      ? String(f.O).toUpperCase().split(",")
      : f.p
        ? ["OFFSET", "UUID", "LABEL", "TYPE"]
        : ["DEVICE", "OFFSET", "TYPE", "UUID", "LABEL"];
    const wrong = cols.find((c) => !WIPE_COLS[c]);
    if (wrong) return fail(`wipefs: unknown column: ${wrong}`);
    const rows = [];
    const reread = [];
    for (const dev of pos) {
      const own = protectedDev(dev) && K.rootUse(h, dev);
      const v = own || findVol(h, dev);
      const why = (text) => (ctx.err(`wipefs: error: ${dev}: probing initialization failed: ${text}\n`), 1);
      if (!v && !protectedDev(dev)) return why("No such file or directory");
      if (!root(ctx)) return why("Permission denied");
      if (wipe && !f.f && v && inUse(h, v)) return why("Device or resource busy");
      if (protectedDev(dev)) return fail(PROTECTED(dev));
      const all = signatures(h, v).filter(meant);
      if (!wipe) {
        for (const s of all)
          rows.push({
            device: dev.replace(/^.*\//, ""),
            offset: "0x" + s.off.toString(16),
            type: s.type,
            uuid: s.uuid,
            label: s.label,
            length: String(s.bytes.split(" ").length),
            usage: known(s.type) || s.type === "PMBR" ? "partition-table" : s.type === "LVM2_member" ? "raid" : s.type === "swap" ? "other" : "filesystem", // prettier-ignore
          });
        continue;
      }
      const hit = f.a ? all : all.filter((s) => offsets.includes(s.off));
      if (!f.a)
        for (const o of offsets)
          if (!all.some((s) => s.off === o)) ctx.err(`wipefs: ${dev}: offset 0x${o.toString(16)} not found\n`);
      for (const s of hit) {
        const at = s.off.toString(16).padStart(8, "0");
        if (v.o.ro && !f.n) return fail(`wipefs: ${dev}: failed to erase ${s.type} magic string at offset 0x${at}: Operation not permitted`); // prettier-ignore
        if (f.b) {
          const file = `${ctx.env.HOME || "/root"}/wipefs-${v.name}-0x${at}.bak`;
          const text = s.bytes.split(" ").map((x) => String.fromCharCode(parseInt(x, 16))).join(""); // prettier-ignore
          if (!f.n) ctx.vfs.write(file, text, { mode: 0o600, owner: "root", group: "root" });
        }
        if (!f.q) ctx.out(`${dev}: ${s.bytes.split(" ").length} bytes were erased at offset 0x${at} (${s.type}): ${s.bytes}\n`); // prettier-ignore
      }
      if (f.n || !hit.length) continue;
      if (hit.some((s) => known(s.type) || s.type === "PMBR")) {
        IG.undivide(h, v.o);
        reread.push(dev);
      }
      if (hit.some((s) => s.type === "LVM2_member")) delete st(h).pvs[v.dev];
      if (hit.some((s) => s.type === v.o.fs)) for (const k of K.SIGN) v.o[k] = null;
    }
    if (wipe) {
      for (const dev of reread) if (!f.q) ctx.out(`${dev}: calling ioctl to re-read partition table: Success\n`);
      K.nodes(h);
      return 0;
    }
    if (!rows.length) return 0;
    if (f.J)
      return (
        "{\n" +
        '   "signatures": [\n' +
        rows
          .map(
            (r) =>
              "      {\n" +
              cols
                .map(
                  (c) => `         "${c.toLowerCase()}": ${r[WIPE_COLS[c]] ? JSON.stringify(r[WIPE_COLS[c]]) : "null"}`,
                )
                .join(",\n") + // prettier-ignore
              "\n      }",
          )
          .join(",") +
        "\n   ]\n}\n"
      );
    const cells = rows.map((r) => cols.map((c) => r[WIPE_COLS[c]]));
    if (f.p) return cells.map((r) => r.join(",") + "\n").join("");
    const table = (f.i ? [] : [cols]).concat(cells);
    const w = cols.map((_, k) => Math.max(...table.map((r) => r[k].length)));
    return table.map((r) => r.map((c, k) => (k < cols.length - 1 ? c.padEnd(w[k]) : c)).join(" ") + "\n").join("");
  };

  /* ---------------------------------------------------------------- e2fsck */
  function* e2fsck(argv, ctx) {
    const h = ctx.host;
    const me = "e2fsck";
    const no = (text, code = 8) => (ctx.err(text + "\n"), code);
    const got = IG.getopt(argv, "panyrcC:B:dE:fvtFVM:b:I:j:P:l:L:N:SsDkz:");
    if (got.bad || !got.pos.length)
      if (!got.f || !got.f.V)
        return no(
          `${got.bad ? `${me}: ${got.bad}\n` : ""}Usage: e2fsck [-panyrcdfktvDFV] [-b superblock] [-B blocksize]\n\t\t[-l|-L bad_blocks_file] [-C fd] [-j external_journal]\n\t\t[-E extended-options] [-z undo_file] device\n\nEmergency help:\n -p                   Automatic repair (no questions)\n -n                   Make no changes to the filesystem\n -y                   Assume "yes" to all questions\n -c                   Check for bad blocks and add them to the badblock list\n -f                   Force checking even if filesystem is marked clean\n -v                   Be verbose\n -b superblock        Use alternative superblock\n -B blocksize         Force blocksize when looking for superblock\n -j external_journal  Set location of the external journal\n -l bad_blocks_file   Add to badblocks list\n -L bad_blocks_file   Set badblocks list\n -z undo_file         Create an undo file`,
          16,
        );
    const { f, pos } = got;
    if (f.V) return no(`e2fsck ${E2FS}\n\tUsing EXT2FS Library version 1.46.5, 30-Dec-2021`, 0);
    const [dev] = pos;
    const alone = f.p || f.a || f.n || f.y;
    if ((f.p || f.a) && (f.n || f.y)) return no(`${me}: Only one of the options -p/-a, -n or -y may be specified.`, 16);
    if (!f.p && !f.a) ctx.err(`e2fsck ${E2FS}\n`);
    if (!alone && !hands(ctx)) return no(`${me}: need terminal for interactive repairs`);
    const own = protectedDev(dev) && K.rootUse(h, dev);
    const v = own || findVol(h, dev);
    if (v && v.o.mount) {
      if (!f.n) return (ctx.err(`${dev} is mounted.\n${me}: Cannot continue, aborting.\n\n\n`), 8);
      ctx.err("Warning!  " + dev + " is mounted.\n");
    }
    if (!v && !protectedDev(dev))
      return no(`${me}: No such file or directory while trying to open ${dev}\nPossibly non-existent device?`);
    if (!root(ctx))
      return no(
        `${me}: Permission denied while trying to open ${dev}\nYou must have r/w access to the filesystem or be root`,
      );
    if (!f.n && v && v.o.ro)
      return no(
        `${me}: Operation not permitted while trying to open ${dev}\nYou must have r/w access to the filesystem or be root`,
      );
    if (!f.n && v && inUse(h, v)) return no(`${dev} is in use.\n${me}: Cannot continue, aborting.\n\n`);
    if (protectedDev(dev) && !f.n) return no(PROTECTED(dev));
    if (!v || !/^ext/.test(v.o.fs || ""))
      return no(
        `ext2fs_open2: Bad magic number in super-block\n${me}: Superblock invalid, trying backup blocks...\n${me}: Bad magic number in super-block while trying to open ${dev}\n\nThe superblock could not be read or does not describe a valid ext2/ext3/ext4\nfilesystem.  If the device is valid and it really contains an ext2/ext3/ext4\nfilesystem (and not swap or ufs or something else), then the superblock\nis corrupt, and you might try running e2fsck with an alternate superblock:\n    e2fsck -b 8193 <device>\n or\n    e2fsck -b 32768 <device>\n${v && sigOf(h, v) ? "\n" + contains(ctx, dev, v).trimEnd() : ""}`,
      );
    const name = v.o.label || dev;
    const geo = extGeo(h, v);
    if (v.o.broken || v.o.fsMiB > v.mib + 1e-6) {
      const text = `The filesystem size (according to the superblock) is ${geo.blocks} blocks\nThe physical size of the device is ${Math.floor((v.mib * MiB) / geo.bsize)} blocks\nEither the superblock or the partition table is likely to be corrupt!\n`;
      if (f.p || f.a) return no(`${name}: ${text}\n\n${name}: UNEXPECTED INCONSISTENCY; RUN fsck MANUALLY.\n\t(i.e., without -a or -p options)`, 4); // prettier-ignore
      if (alone) return (ctx.out(`${text}Abort? ${f.y ? "yes" : "no"}\n\n`), 8);
      const said = yield* ctx.ask(`${text}Abort<y>? `);
      if (said === null) return ctx.out(`cancelled!\n\n${name}: ********** WARNING: Filesystem still has errors **********\n\n`), 12; // prettier-ignore
      if (!/^n/i.test(said)) return 8;
      ctx.out(
        `Error reading block ${Math.floor((v.mib * MiB) / geo.bsize)} (Invalid argument) while reading inode and block bitmaps.\n\n${name}: ********** WARNING: Filesystem still has errors **********\n\n`,
      );
      return 12;
    }
    const [files, blocks] = inUseOf(h, v);
    if (!f.f) {
      ctx.out(`${name}: clean, ${files}/${geo.inodes} files, ${blocks}/${geo.blocks} blocks\n`);
      return 0;
    }
    if (!f.n) v.o.fsckOk = true;
    if (!f.p && !f.a)
      ctx.out(
        "Pass 1: Checking inodes, blocks, and sizes\nPass 2: Checking directory structure\nPass 3: Checking directory connectivity\nPass 4: Checking reference counts\nPass 5: Checking group summary information\n",
      );
    if (!f.v) {
      ctx.out(`${name}: ${files}/${geo.inodes} files (0.0% non-contiguous), ${blocks}/${geo.blocks} blocks\n`);
      return 0;
    }
    const inside = K.under(h, v).map(([, n]) => n.type);
    const count = (type) => inside.filter((x) => x === type).length;
    const dirs = 2 + count("d") - 1;
    const share = (a, b) => ((a / b) * 100).toFixed(2);
    const line = (n, text) => `${String(n).padStart(12)} ${text}\n`;
    ctx.out(
      `\n${line(files, `inodes used (${share(files, geo.inodes)}%, out of ${geo.inodes})`)}${line(0, "non-contiguous files (0.0%)")}${line(0, "non-contiguous directories (0.0%)")}${line("", "# of inodes with ind/dind/tind blocks: 0/0/0")}${line("", `Extent depth histogram: ${files - 8}`)}${line(blocks, `blocks used (${share(blocks, geo.blocks)}%, out of ${geo.blocks})`)}${line(0, "bad blocks")}${line(1, "large file")}\n${line(count("f"), "regular files")}${line(dirs, "directories")}${line(0, "character device files")}${line(0, "block device files")}${line(0, "fifos")}${line(0, "links")}${line(count("l"), `symbolic links (${count("l")} fast symbolic links)`)}${line(0, "sockets")}------------\n${line(count("f") + dirs + count("l"), "files")}`,
    );
    return 0;
  }
  C.e2fsck = e2fsck;
  for (const type of ["ext2", "ext3", "ext4"]) C[`fsck.${type}`] = e2fsck;
  C["fsck.xfs"] = (argv, ctx) => {
    const dev = argv[argv.length - 1] || "";
    if (!findVol(ctx.host, dev) && !protectedDev(dev))
      return { stdout: `/usr/sbin/fsck.xfs: ${dev} does not exist\n`, stderr: "", code: 8 };
    if (argv.some((a) => /^-[^-]*[aApy]/.test(a))) return "/usr/sbin/fsck.xfs: XFS file system.\n";
    return "If you wish to check the consistency of an XFS filesystem or\nrepair a damaged filesystem, see xfs_repair(8).\n";
  };
  /** fsck: calls the program of each file system. Without a device it goes through /etc/fstab. */
  C.fsck = function* (argv, ctx) {
    const h = ctx.host;
    ctx.out(`fsck from util-linux ${release(h)}\n`);
    const words = argv.filter((a) => !/^-(t.+|V|N|A|R|T|C\d*|l|M|P|s)$/.test(a) && a !== "--");
    const dry = argv.includes("-N");
    const t = argv.indexOf("-t");
    const type = t >= 0 ? argv[t + 1] : (argv.find((a) => /^-t./.test(a)) || "").slice(2) || null;
    if (t >= 0) words.splice(words.indexOf("-t"), 2);
    const flags = words.filter((a) => a.startsWith("-"));
    let devices = words.filter((a) => !a.startsWith("-"));
    if (!devices.length || argv.includes("-A"))
      devices = K.fstab(h)
        .filter((e) => e.pass > 0 && !["swap", "none"].includes(e.type) && findVol(h, e.src))
        .filter((e) => !(argv.includes("-R") && e.target === "/"))
        .map((e) => e.src);
    let code = 0;
    for (const given of devices) {
      const v = findVol(h, given);
      const dev = v && (/^(UUID|LABEL)=/.test(given) || v.kind === "lvm") ? v.mapper || v.dev : given;
      const kind = type || (v && v.o.fs) || (protectedDev(dev) && rhel(h) ? "xfs" : v ? "ext2" : "ext2");
      const name = `fsck.${kind}`;
      if (!C[name] || !h.hasCommand(name)) {
        ctx.err(`fsck: error 2 (No such file or directory) while executing ${name} for ${dev}\n`);
        code |= 8;
        continue;
      }
      if (dry) ctx.out(`[/usr/sbin/${name} (1) -- ${(v && v.o.mount) || dev}] ${name} ${[...flags, dev].join(" ")} \n`);
      else code |= yield* ctx.shell.invoking([name, ...flags, dev], ctx.io);
    }
    return code;
  };

  /* ---------------------------------------------------------------- resize2fs, tune2fs, e2label */
  /** The smallest number of blocks that resize2fs allows (calculate_minimum_resize_size) */
  function leastOf(h, v) {
    const geo = extGeo(h, v);
    const [files, used] = inUseOf(h, v);
    const flex = v.o.fs === "ext4" ? 16 : 0; // groups that keep their tables together
    const tables = geo.gdt + geo.spare;
    const own = (g) => geo.table + 2 + (hasSuper(g) ? 1 + tables : 0);
    const upTo = (n) => (flex ? Math.min(geo.groups, n + flex - (n % flex)) : n);
    let data = used;
    for (let g = 0; g < geo.groups; g++) data -= own(g);
    let groups = Math.ceil(files / (geo.inodes / geo.groups));
    let last = 0; // room for data in front of the last group
    let room = groups * geo.per;
    let end = upTo(groups);
    for (let g = 0; g < end; g++) {
      if (g < groups - 1) last += geo.per - own(g);
      room = Math.max(0, room - own(g));
    }
    while (data > room) {
      const more = Math.ceil((data - room) / geo.per);
      room += more * geo.per;
      last += geo.per - own(groups - 1);
      let g = end;
      groups += more;
      if (!flex) end = groups;
      else if (groups > end) end = upTo(groups);
      for (; g < end; g++) {
        if (g < groups - 1) last += geo.per - own(g);
        room -= own(g);
      }
    }
    let need = geo.first;
    for (let g = flex && groups <= flex ? 0 : groups - 1; g < end; g++) need += own(g);
    need += Math.max(50, data - last) + (groups - 1) * geo.per;
    if (need >= geo.blocks) return geo.blocks;
    if (v.o.fs !== "ext4") return need;
    const worst = Math.max(files, Math.ceil(data / (geo.bsize / 12 - 1)));
    return need + Math.min(worst, Math.floor((geo.blocks - need) / 500));
  }
  /** Makes an ext file system larger or smaller. Returns { text } or { err }. */
  function ext4Resize(h, v, dev, mib) {
    const geo = extGeo(h, v);
    const unit = `(${geo.bsize / 1024}k) blocks`;
    const blocks = Math.floor((mib * MiB) / geo.bsize + 1e-6);
    const now = Math.floor((v.o.fsMiB * MiB) / geo.bsize + 1e-6);
    const most = Math.floor((v.mib * MiB) / geo.bsize + 1e-6);
    if (blocks === now) return { text: `The filesystem is already ${now} ${unit} long.  Nothing to do!\n\n` };
    if (blocks > most)
      return {
        err: `The containing partition (or device) is only ${most} ${unit}.\nYou requested a new size of ${blocks} blocks.\n\n`,
      };
    const next = () => {
      v.o.fsMiB = mib;
      v.o.geo = extNumbers(h, v.o.fs, mib, { bsize: geo.bsize, perGroup: geo.inodes / geo.groups, journal: (geo.journal * geo.bsize) / MiB, tables: geo.gdt + geo.spare }); // prettier-ignore
    };
    if (v.o.mount) {
      const head = `Filesystem at ${dev} is mounted on ${v.o.mount}; on-line resizing required\n`;
      if (blocks < now) return { text: head, err: "resize2fs: On-line shrinking not supported\n" };
      const descs = (b) => Math.ceil(Math.ceil(b / geo.per) / (geo.bsize / 64));
      next();
      return {
        text: `${head}old_desc_blocks = ${descs(now)}, new_desc_blocks = ${descs(blocks)}\nThe filesystem on ${dev} is now ${blocks} ${unit} long.\n\n`,
      };
    }
    if (!v.o.fsckOk) return { err: `Please run 'e2fsck -f ${dev}' first.\n\n` };
    const least = leastOf(h, v);
    if (blocks < least) return { text: `resize2fs: New size smaller than minimum (${least})\n\n`, err: " " };
    next();
    return {
      text: `Resizing the filesystem on ${dev} to ${blocks} ${unit}.\nThe filesystem on ${dev} is now ${blocks} ${unit} long.\n\n`,
    };
  }
  C.resize2fs = (argv, ctx) => {
    const h = ctx.host;
    const got = IG.getopt(argv, "d:fFhMPpS:bsz:");
    ctx.err(`resize2fs ${E2FS}\n`);
    const usage =
      "Usage: resize2fs [-d debug_flags] [-f] [-F] [-M] [-P] [-p] device [-b|-s|new_size] [-S RAID-stride] [-z undo_file]\n\n";
    if (got.bad || !got.pos.length) return (ctx.err((got.bad ? `resize2fs: ${got.bad}\n` : "") + usage), 1);
    const { f, pos } = got;
    const [dev, size] = pos;
    const no = (text) => (ctx.err(text + "\n"), 1);
    const own = protectedDev(dev) && K.rootUse(h, dev);
    const v = own || findVol(h, dev);
    if (!v && !protectedDev(dev)) return no(`open: No such file or directory while opening ${dev}`);
    if (!root(ctx)) return no(`open: Permission denied while opening ${dev}`);
    if (protectedDev(dev)) {
      if (!v || !/^ext/.test(v.o.fs || "")) return no(`resize2fs: Bad magic number in super-block while trying to open ${dev}\nCouldn't find valid filesystem superblock.`); // prettier-ignore
      return (ctx.out(`The filesystem is already ${Math.round(v.mib * 256)} (4k) blocks long.  Nothing to do!\n\n`), 0);
    }
    if (!/^ext/.test(v.o.fs || ""))
      return no(
        `resize2fs: Bad magic number in super-block while trying to open ${dev}\nCouldn't find valid filesystem superblock.${v.o.fs === "xfs" ? IG.t("\nℹ XFS の拡張は xfs_growfs <マウントポイント> を使います。") : ""}`,
      );
    if (v.o.ro && !f.P)
      return no(
        `resize2fs: Operation not permitted while trying to open ${dev}\nCouldn't find valid filesystem superblock.`,
      );
    const geo = extGeo(h, v);
    const least = leastOf(h, v);
    if (f.P) return (ctx.out(`Estimated minimum size of the filesystem: ${least}\n`), 0);
    let mib = f.M ? (least * geo.bsize) / MiB : v.mib;
    if (size !== undefined) {
      const bytes = bytesOf(size, geo.bsize);
      if (!bytes) return no(`resize2fs: Invalid new size: ${size}\n`);
      mib = bytes / MiB;
    }
    const r = ext4Resize(h, v, dev, mib);
    if (r.text) ctx.out(r.text);
    if (r.err && r.err.trim()) ctx.err(r.err);
    return r.err ? 1 : 0;
  };
  const FEATURES = {
    ext2: "ext_attr resize_inode dir_index filetype sparse_super large_file",
    ext3: "has_journal ext_attr resize_inode dir_index filetype sparse_super large_file",
    ext4: "has_journal ext_attr resize_inode dir_index filetype extent 64bit flex_bg sparse_super large_file huge_file dir_nlink extra_isize metadata_csum",
  };
  /** What tune2fs -l and dumpe2fs -h tell. */
  function extFacts(ctx, v) {
    const h = ctx.host;
    const geo = extGeo(h, v);
    const [files, blocks] = inUseOf(h, v);
    const { o } = v;
    const made = o.made || h.bootAt;
    const four = v.o.fs === "ext4";
    const [every, days] = o.checks || [-1, 0];
    const words = FEATURES[o.fs].split(" ").filter((x) => geo.journal || x !== "has_journal");
    if (o.mount && geo.journal) words.splice(words.indexOf("filetype") + 1, 0, "needs_recovery");
    const span = (d) => {
      const [n, word] = d % 30 === 0 ? [d / 30, "month"] : d % 7 === 0 ? [d / 7, "week"] : [d, "day"];
      return `${n} ${word}${n > 1 ? "s" : ""}`;
    };
    const rows = [
      ["Filesystem volume name:", o.label || "<none>"],
      ["Last mounted on:", lastPlace(h, v) || "<not available>"],
      ["Filesystem UUID:", o.uuid],
      ["Filesystem magic number:", "0xEF53"],
      ["Filesystem revision #:", "1 (dynamic)"],
      ["Filesystem features:", words.join(" ")],
      ["Filesystem flags:", "signed_directory_hash "],
      ["Default mount options:", "user_xattr acl"],
      ["Filesystem state:", "clean"],
      ["Errors behavior:", o.errors || "Continue"],
      ["Filesystem OS type:", "Linux"],
      ["Inode count:", geo.inodes],
      ["Block count:", geo.blocks],
      ["Reserved block count:", geo.reserved],
      ["Overhead clusters:", geo.overhead],
      ["Free blocks:", geo.blocks - blocks],
      ["Free inodes:", geo.inodes - files],
      ["First block:", geo.first],
      ["Block size:", geo.bsize],
      ["Fragment size:", geo.bsize],
      ...(four ? [["Group descriptor size:", 64]] : []),
      ["Reserved GDT blocks:", geo.spare],
      ["Blocks per group:", geo.per],
      ["Fragments per group:", geo.per],
      ["Inodes per group:", geo.inodes / geo.groups],
      ["Inode blocks per group:", geo.table],
      ...(four ? [["Flex block group size:", 16]] : []),
      ["Filesystem created:", when(ctx, made)],
      ["Last mount time:", o.last ? when(ctx, o.last.at) : "n/a"],
      ["Last write time:", when(ctx, o.last ? o.last.at : made)],
      ["Mount count:", o.last ? o.last.count : 0],
      ["Maximum mount count:", every],
      ["Last checked:", when(ctx, made)],
      ["Check interval:", days ? `${days * 86400} (${span(days)})` : "0 (<none>)"],
      ...(days ? [["Next check after:", when(ctx, made + days * 86400e3)]] : []),
      ...(four ? [["Lifetime writes:", `${Math.max(533, Math.round(geo.table * 8))} kB`]] : []),
      ["Reserved blocks uid:", "0 (user root)"],
      ["Reserved blocks gid:", "0 (group root)"],
      ["First inode:", 11],
      ["Inode size:\t", "         256"],
      ["Required extra isize:", 32],
      ["Desired extra isize:", 32],
      ...(geo.journal ? [["Journal inode:", 8]] : []),
      ["Default directory hash:", "half_md4"],
      ["Directory Hash Seed:", IG.util.hex(o.uuid, 32).replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-")],
      ...(geo.journal ? [["Journal backup:", "inode blocks"]] : []),
      ...(four ? [["Checksum type:", "crc32c"], ["Checksum:", `0x${IG.util.hex(o.uuid + blocks, 8)}`]] : []), // prettier-ignore
    ];
    return rows.map(([k, x]) => `${k.endsWith("\t") ? k + String(x).slice(-13) : k.padEnd(26) + x}\n`).join("");
  }
  /** Opens a device for tune2fs, e2label and dumpe2fs, or says why not. */
  function extOpen(ctx, me, dev, change) {
    const h = ctx.host;
    const own = protectedDev(dev) && K.rootUse(h, dev);
    const v = own || findVol(h, dev);
    const no = (why, more) => (ctx.err(`${me}: ${why} while trying to open ${dev}\n${more}`), null);
    const usual = "Couldn't find valid filesystem superblock.\n";
    if (!v && !protectedDev(dev)) return no("No such file or directory", usual);
    if (!root(ctx)) return no("Permission denied", usual);
    if (v && v.o.ro && change) return no("Operation not permitted", usual);
    if (v && /^ext/.test(v.o.fs || "") && !v.o.spoilt) return v;
    return no(
      "Bad magic number in super-block",
      v && sigOf(h, v) && !known(sigOf(h, v)) ? contains(ctx, dev, v) : usual,
    );
  }
  C.e2label = (argv, ctx) => {
    const got = IG.getopt(argv, "");
    if (got.bad || !argv.length || argv.length > 2)
      return fail(`${got.bad ? `e2label: ${got.bad}\n` : ""}Usage: e2label device [newlabel]`);
    const [dev, label] = argv;
    const v = extOpen(ctx, "e2label", dev, label !== undefined);
    if (!v) return 1;
    if (label === undefined) return (v.o.label || "") + "\n";
    if (protectedDev(dev)) return fail(PROTECTED(dev));
    if (label.length > 16) ctx.err("Warning: label too long, truncating.\n");
    v.o.label = label.slice(0, 16) || null;
    K.nodes(ctx.host);
    return 0;
  };
  const TUNE_USAGE =
    "Usage: tune2fs [-c max_mounts_count] [-e errors_behavior] [-f] [-g group]\n\t[-i interval[d|m|w]] [-j] [-J journal_options] [-l]\n\t[-m reserved_blocks_percent] [-o [^]mount_options[,...]]\n\t[-r reserved_blocks_count] [-u user] [-C mount_count]\n\t[-L volume_label] [-M last_mounted_dir]\n\t[-O [^]feature[,...]] [-Q quota_options]\n\t[-E extended-option[,...]] [-T last_check_time] [-U UUID]\n\t[-I new_inode_size] [-z undo_file] device\n";
  C.tune2fs = (argv, ctx) => {
    const h = ctx.host;
    ctx.out(`tune2fs ${E2FS}\n`);
    const got = IG.getopt(argv, "c:e:fg:i:jlm:o:r:s:u:C:E:I:J:L:M:O:Q:T:U:z:");
    const { f, pos } = got;
    if (got.bad || pos.length !== 1 || Object.keys(f).length === 0)
      return (ctx.err((got.bad ? `tune2fs: ${got.bad}\n` : "") + TUNE_USAGE), 1);
    const no = (text) => (ctx.err(`tune2fs: ${text}\n`), 1);
    const every = f.c === undefined ? null : Number(f.c);
    if (every !== null && !(Number.isInteger(every) && every >= -1 && every <= 16000)) return no(`bad mounts count - ${f.c}`); // prettier-ignore
    const span = f.i === undefined ? null : /^(\d+)([dmw]?)$/.exec(f.i);
    if (f.i !== undefined && !span) return no(`bad interval - ${f.i}`);
    if (f.m !== undefined && !(Number(f.m) >= 0 && Number(f.m) <= 50)) return no(`bad reserved block ratio - ${f.m}`);
    if (f.r !== undefined && !/^\d+$/.test(f.r)) return no(`bad reserved blocks count - ${f.r}`);
    const errors = { "continue": "Continue", "remount-ro": "Remount read-only", "panic": "Panic" }[f.e];
    if (f.e !== undefined && !errors) return no(`bad error behavior - ${f.e}`);
    const [dev] = pos;
    const changes = Object.keys(f).some((k) => !["l", "f"].includes(k));
    const v = extOpen(ctx, "tune2fs", dev, changes);
    if (!v) return 1;
    if (changes && protectedDev(dev)) return (ctx.err(PROTECTED(dev) + "\n"), 1);
    const geo = extGeo(h, v);
    if (f.c !== undefined) {
      v.o.checks = [every || -1, (v.o.checks || [0, 0])[1]];
      ctx.out(`Setting maximal mount count to ${every || -1}\n`);
    }
    if (f.e !== undefined) {
      v.o.errors = errors;
      ctx.out(`Setting error behavior to ${["Continue", "Remount read-only", "Panic"].indexOf(errors) + 1}\n`);
    }
    if (span) {
      const days = Number(span[1]) * { "": 1, "d": 1, "w": 7, "m": 30 }[span[2]];
      v.o.checks = [(v.o.checks || [-1])[0], days];
      ctx.out(`Setting interval between checks to ${days * 86400} seconds\n`);
    }
    if (f.m !== undefined) {
      geo.reserved = Math.floor((geo.blocks * Number(f.m)) / 100);
      ctx.out(`Setting reserved blocks percentage to ${Number(f.m)}% (${geo.reserved} blocks)\n`);
    }
    if (f.r !== undefined) {
      geo.reserved = Number(f.r);
      ctx.out(`Setting reserved blocks count to ${geo.reserved}\n`);
    }
    if (f.j && v.o.fs === "ext2") {
      v.o.fs = "ext3";
      v.o.geo = extNumbers(h, "ext3", v.o.fsMiB, { bsize: geo.bsize });
      ctx.out("Creating journal inode: done\n");
    } else if (f.j) return (ctx.err("The filesystem already has a journal.\n"), 1);
    if (f.L !== undefined) {
      if (f.L.length > 16) ctx.err("Warning: label too long, truncating.\n");
      v.o.label = f.L.slice(0, 16) || null;
    }
    if (f.U !== undefined) {
      if (!/^(random|time|clear)$/.test(f.U) && !UUID.test(f.U))
        return (ctx.err("tune2fs: Invalid UUID format\n\n"), 1);
      if (v.o.mount && geo.type === "ext4")
        ctx.err("tune2fs: The UUID may only be changed when the filesystem is unmounted.\nIf you only use kernels newer than v4.4, run 'tune2fs -O metadata_csum_seed' and re-run this command.\n"); // prettier-ignore
      else v.o.uuid = UUID.test(f.U) ? f.U.toLowerCase() : newId(h, "fs");
    }
    if (changes) K.nodes(h);
    if (f.l) ctx.out(extFacts(ctx, v));
    return 0;
  };
  C.dumpe2fs = (argv, ctx) => {
    const got = IG.getopt(argv, "bfghixo:V");
    ctx.err(`dumpe2fs ${E2FS}\n`);
    if (got.bad || !got.pos.length)
      return ctx.err((got.bad ? `dumpe2fs: ${got.bad}\n` : "") + "Usage: dumpe2fs [-bfghixV] [-o superblock=<num>] [-o blocksize=<num>] device\n"), 1; // prettier-ignore
    const v = extOpen(ctx, "dumpe2fs", got.pos[0]);
    if (!v) return 1;
    const geo = extGeo(ctx.host, v);
    ctx.out(extFacts(ctx, v));
    if (geo.journal)
      ctx.out(
        `Journal features:         ${v.o.last ? "journal_64bit journal_checksum_v3" : "(none)"}\nTotal journal size:       ${(geo.journal * geo.bsize) / MiB}M\nTotal journal blocks:     ${geo.journal}\nMax transaction length:   ${geo.journal}\nFast commit length:       0\nJournal sequence:         0x00000001\nJournal start:            0\n`,
      );
    if (got.f.h) return 0;
    ctx.out("\n");
    const { per, first, gdt, spare, blocks } = geo;
    for (let g = 0; g < geo.groups; g++) {
      const from = first + g * per;
      const to = Math.min(from + per, blocks + first) - 1;
      const own = hasSuper(g);
      ctx.out(
        `\nGroup ${g}: (Blocks ${from}-${to})\n${own ? `  ${g ? "Backup" : "Primary"} superblock at ${from}, Group descriptors at ${from + 1}-${from + gdt}\n  Reserved GDT blocks at ${from + gdt + 1}-${from + gdt + spare}\n` : ""}`,
      );
    }
    return 0;
  };

  Object.assign(K, { begin, ext4Resize, extGeo, inUseOf, xfsMeta, xfsGeo });
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
