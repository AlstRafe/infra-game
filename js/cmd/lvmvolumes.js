/* Logical volumes: lvcreate, lvremove, lvrename, lvchange, lvconvert, lvextend, lvreduce and lvresize.
 * What a VG and an LV are, and what these commands share with the others, is in lvm.js.
 * Linear volumes and their snapshots are simulated; stripes, RAID, thin pools and caches are not (they say so). */
(function (IG) {
  "use strict";
  const K = IG.storageKit;
  const L = IG.lvmKit;
  const { vols, PROTECTED, SIGN } = K;
  const {
    MiB,
    long,
    sum,
    define,
    extents,
    vgInfo,
    group,
    bare,
    split,
    keep,
    commit,
    busy,
    opened,
    snapshotsOf,
    originOf,
  } = L;

  const full = (vg, lv) => `${vg}/${lv.name}`;
  const volume = (h, lv) => vols(h).find((v) => v.o === lv);
  const NOT_HERE = () =>
    IG.t(
      "ℹ この種類の論理ボリューム（ストライプ、ミラー、RAID、シン、キャッシュ、VDO）は再現していません。通常（linear）のボリュームとスナップショットで練習してください。",
    );

  /* ---------------------------------------------------------------- names */
  const PARTS = "_cdata _cmeta _corig _mimage _mlog _rimage _rmeta _tdata _tmeta _vdata _vorigin _wcorig _iorig _imeta _pmspare _cvol".split(" "); // prettier-ignore
  /** Is it a name for a new volume? It says why not. */
  function allowed(run, name) {
    const first = ["pvmove", "snapshot"].find((x) => name.startsWith(x));
    const part = PARTS.find((x) => name.includes(x));
    if (first) run.usage(`Names starting "${first}" are reserved. Please choose a different LV name.`);
    else if (part) run.usage(`Names including "${part}" are reserved. Please choose a different LV name.`);
    return !first && !part;
  }
  /** data/web → [VG, LV]. vg: the one that was named elsewhere. null: it was said what is wrong. */
  function pathOf(run, text, vg = null) {
    let name = text;
    if (/\//.test(text)) {
      const [group1, rest] = [split(text)[0], split(text).slice(1).join("/")];
      if (vg && vg !== group1) return run.usage(`Please use a single volume group name ("${group1}" or "${vg}")`);
      vg = group1;
      name = rest;
    }
    if (L.nameFault(name)) return run.usage(`Logical volume name "${name}" is invalid.`);
    return [vg, name];
  }

  /** Calls work(vg, g, lv, whole) for each volume that was named: data, data/web, /dev/data/web, @tag; nothing: all.
   *  The volumes of a VG come in the order in which they lie in it, and unknown ones are told after them.
   *  how: lost (also in a VG that misses disks), reads (the command only looks), hidden (-a: also what is being merged),
   *  rows (-S is for the rows that come out of it) */
  function* each(run, args, work, how = {}) {
    const { h, s } = run;
    /** @type {Map<string, Set<string> | null>} VG → names, or null for all */
    const want = new Map();
    const tags = args.filter((a) => a[0] === "@").map((a) => a.slice(1));
    for (const text of args) {
      if (text[0] === "@") continue;
      const [vg, lv, ...more] = split(text);
      if (more.length || (lv !== undefined && !lv) || !vg) run.no(`"${text}": Invalid path for Logical Volume.`);
      else if (!lv) want.set(vg, null);
      else if (!want.has(vg)) want.set(vg, new Set([lv]));
      else if (want.get(vg)) want.get(vg).add(lv);
    }
    if (tags.length || !args.length)
      for (const vg of L.scanned(h)) if (!want.has(vg)) want.set(vg, args.length ? new Set() : null);
    for (const [vg, names] of want) {
      const g = group(run, vg, { lost: how.lost || how.reads, exported: how.reads });
      if (!g || (how.reads && g.exported)) continue;
      const tagged = (x) => tags.some((t) => (x.tags || []).includes(t));
      for (const lv of [...g.lvs]) {
        const named = names && names.has(lv.name);
        if (!g.lvs.includes(lv) || (lv.merging && !(how.reads ? how.hidden : named))) continue;
        if (!(names === null || named || tagged(g) || tagged(lv))) continue;
        if (run.v.S && !how.rows && !L.fits(run, "lv", { vg, lv })) continue;
        const step = work(vg, g, lv, names === null);
        if (step && typeof step === "object") yield* step;
        if (run.stopped) return;
      }
      for (const n of names || [])
        if (!s.vgs[vg] || !g.lvs.some((lv) => lv.name === n || lv.was === n))
          if (!run.gone || !run.gone.has(`${vg}/${n}`)) run.no(`Failed to find logical volume "${vg}/${n}"`);
    }
  }

  /* ---------------------------------------------------------------- lvcreate */
  /** The most that a snapshot can ever need, in extents */
  function mostOf(g, origin) {
    const chunks = origin.mib * 256;
    const tables = Math.floor((chunks + 256) / 256);
    return Math.ceil(((1 + chunks + tables) * 4096) / (g.pe * MiB));
  }
  const part = (p, of, up) => Math.floor((p * of + (up ? 99 : 0)) / 100);
  /** Free extents on the PVs that were named */
  const freeOn = (info, on) =>
    sum(info.pvs, (x) =>
      on.has(x.p.uuid)
        ? sum(x.gaps, (gap) =>
            sum(on.get(x.p.uuid), ([a, b]) => Math.max(0, Math.min(b + 1, gap.pe + gap.n) - Math.max(a, gap.pe))),
          )
        : 0,
    );
  /** What the PVs that were named or all of them can give */
  const roomOf = (info, on) => (on ? freeOn(info, on) : sum(info.pvs, (x) => (x.p.fixed || !x.dev ? 0 : x.free)));

  const NO_SIZE = "Please specify either size or extents with snapshots.";
  define(
    "lvcreate",
    function* (run) {
      const { h, f, v } = run;
      const pos = [...run.pos];
      const kind = f.type || (f.s ? "snapshot" : "linear");
      const plain = ["linear", "striped", "snapshot"].includes(kind) && !["T", "H", "V", "m", "thinpool", "cachepool", "cachevol", "vdo", "vdopool", "poolmetadatasize", "raidintegrity"].some((k) => f[k] !== undefined); // prettier-ignore
      if (!plain || Number(f.i || 1) > 1) return void run.hint(NOT_HERE());
      const snapshot = kind === "snapshot";
      // names: -n name, -n VG/name, VG or the origin
      let vg = null;
      let name = null;
      let origin = null;
      if (f.n !== undefined) {
        const got = pathOf(run, f.n);
        if (!got || !allowed(run, got[1])) return;
        [vg, name] = got;
      }
      if (snapshot) {
        const got = pathOf(run, pos.shift(), vg);
        if (!got) return;
        [vg, origin] = got;
        if (!vg) return void run.usage("The origin name should include the volume group.");
      } else if (pos.length) {
        const given = bare(pos.shift());
        if (/\//.test(given)) return void run.usage("Volume group name expected (no slash)");
        if (vg && vg !== given) return void run.usage(`Inconsistent volume group names given: "${vg}" and "${given}"`);
        vg = given;
      }
      if (!vg) return void run.usage("Please provide a volume group name");
      if (L.nameFault(vg)) return void run.usage(`Volume group name ${vg} has invalid characters`);
      const sizeless = snapshot && !v.L && !v.l;
      if (sizeless && !run.rhel) return void run.no(NO_SIZE, 3);
      if (v.L && !v.L.mib) return void run.usage("--size may not be zero.");
      if (v.l && !v.l.n) return void run.usage("--extents may not be zero.");
      if (v.L && v.l) return void run.usage("Please specify either size or extents (not both).");
      const g = group(run, vg);
      if (!g) return;
      const info = vgInfo(h, vg);
      const top = snapshot ? g.lvs.find((x) => x.name === origin) : null;
      if (sizeless && !top) run.no(`Snapshot origin LV ${origin} not found in Volume group ${vg}.`);
      if (sizeless) return void run.no(NO_SIZE, 3);

      // how large it becomes, in extents
      let n = 0;
      let loose = false; // "at most": a percentage of what is free
      if (v.L) {
        n = v.L.mib / g.pe;
        if (n % 1) {
          n = Math.ceil(n);
          run.say(`Rounding up size to full physical extent ${long(n * g.pe)}`);
        }
      }
      const on = pos.length ? L.chosen(run, info, pos) : null;
      if (pos.length && !on) return;
      if (snapshot && !top)
        return void run.no(run.rhel ? `Snapshot origin LV ${origin} not found in Volume group ${vg}.` : `Couldn't find origin volume '${origin}'.`); // prettier-ignore
      if (v.l) {
        const { n: p, of } = v.l;
        if (of === "LV" || (of === "ORIGIN" && !snapshot))
          return void run.no(`Please express size as %FREE${snapshot ? ", %ORIGIN" : ""}, %PVS or %VG.`);
        loose = !!of;
        if (!of) n = p;
        else if (of === "FREE") n = part(p, info.free);
        else if (of === "PVS") n = part(p, on ? freeOn(info, on) : info.total);
        else if (of === "ORIGIN") n = mostOf(g, top) - extents(top) + part(p, extents(top), true);
        else {
          n = part(p, info.total);
          if (n > info.free) {
            n = info.free;
            run.say(`Reducing ${p}%VG to remaining free space ${long(n * g.pe)} in VG.`);
          }
        }
        if (!n) return void run.no("Calculated size of logical volume is 0 extents. Needs to be larger.");
        if (of) run.detail(`Converted ${p}% of ${of} into ${n}.`);
      }
      if (snapshot && n > mostOf(g, top)) {
        run.say(`Reducing COW size ${long(n * g.pe)} down to maximum usable size ${long(mostOf(g, top) * g.pe)}.`);
        n = mostOf(g, top);
      }
      if (name && g.lvs.some((x) => x.name === name))
        return void run.no(`Logical Volume "${name}" already exists in volume group "${vg}"`);
      if (g.maxLv && g.lvs.filter((x) => !x.merging).length >= g.maxLv)
        return void run.no(`Maximum number of logical volumes (${g.maxLv}) reached in volume group ${vg}`);
      if (top && top.of) return void run.no("Snapshots of snapshots are not supported.");
      if (top && snapshotsOf(g, top).some((x) => x.merging))
        return void run.no("Snapshots of an origin that has a merging snapshot are not supported.");
      if (top && top.sys) return void run.hint(PROTECTED(full(vg, top)));
      if (!loose && n > info.free)
        return void run.no(`Volume group "${vg}" has insufficient free space (${info.free} extents): ${n} required.`);
      const room = roomOf(info, on);
      if (loose) n = Math.min(n, room);
      const seg =
        n && room >= n ? L.allocate(info, n, { on, alloc: f.C === "y" ? "contiguous" : allocOf(f, g) }) : null;
      if (!seg)
        return void run.no(run.rhel && !room ? "Couldn't allocate areas array." : `Insufficient free space: ${n} extents needed, but only ${room} available`); // prettier-ignore

      if (!name) {
        let i = 0;
        while (g.lvs.some((x) => x.name === `lvol${i}`)) i++;
        name = `lvol${i}`;
      }
      keep(run, vg);
      run.detail(`Creating logical volume ${name}`);
      const t = L.now(h);
      const off = top ? !!top.off : /n$/.test(f.a || "y") || !!f.k;
      const lv = { name, mib: 0, seg: [], off: true, dm: null, ro: v.p === "r", skip: v.k === true, tags: [...new Set(v.addtag || [])].sort(), created: t, lvid: L.newLvmId(h, name), host: h.name, alloc: f.C === "y" ? "contiguous" : f.alloc || "inherit", fs: null }; // prettier-ignore
      g.lvs.push(lv);
      L.lay(g, lv, seg);
      if (top) {
        g.seq++; // first it is a volume, then a snapshot
        snap(run, g, top, lv);
      } else if (!off) L.start(h, g, lv);
      else if (!run.test) Object.assign(lv, L.found(h, g, lv) || {}); // what lies there is seen when it is started
      commit(run, vg);
      if (off && !top) run.warn(`WARNING: Logical volume ${vg}/${name} not zeroed.`);
      if (!off && !top) {
        const device = K.mapName(vg, name);
        run.detail(`Activating logical volume ${vg}/${name}.`);
        run.detail(`activation/volume_list configuration setting not defined: Checking only host tags for ${vg}/${name}.`); // prettier-ignore
        run.detail(`Creating ${device}`);
        run.detail(`Loading table for ${device} (253:${lv.dm}).`);
        run.detail(`Resuming ${device} (253:${lv.dm}).`);
        if (!(yield* wiped(run, vg, g, lv))) return void commit(run, vg);
      }
      run.say(`Logical volume "${name}" created.`);
    },
    {
      user: (run) => {
        run.no("/dev/mapper/control: open failed: Permission denied");
        run.no("Failure to communicate with kernel device-mapper driver.");
        run.no(`Incompatible libdevmapper ${L.VERSION(run.h)[1]} and kernel driver (unknown version).`);
        run.no("striped: Required device-mapper target(s) not detected in your kernel.");
        run.no("Run `lvcreate --help' for more information.", 3);
      },
    },
  );
  const allocOf = (f, g) => (f.alloc && f.alloc !== "inherit" ? f.alloc : g.alloc);

  /** A new volume begins with zeros. Old signatures are asked for; false: one stays, and the volume is taken back. */
  function* wiped(run, vg, g, lv) {
    const { h, f } = run;
    if (run.test) return true;
    if (f.W !== "n") run.detail(`Wiping known signatures on logical volume ${full(vg, lv)}.`);
    if (f.Z !== "n") run.detail(`Initializing 4.00 KiB of logical volume ${full(vg, lv)} with value 0.`);
    const old = L.found(h, g, lv);
    if (f.Z === "n") {
      run.warn(`WARNING: Logical volume ${full(vg, lv)} not zeroed.`);
      Object.assign(lv, old || {});
      return true;
    }
    if (!old) return true;
    if (f.W === "n") return true; // the first 4 KiB hold every signature that is known here
    Object.assign(lv, old);
    const v = volume(h, lv);
    if (yield* L.cleared(run, v.dev, IG.signatures(h, v), () => SIGN.forEach((k) => (lv[k] = null)))) return true;
    run.no(`Failed to wipe signatures on logical volume ${full(vg, lv)}.`);
    run.no("Aborting. Failed to wipe start of new LV.");
    L.leave(h, g, lv);
    L.drop(g, lv);
    return false;
  }

  /** A snapshot holds the files and the signature of its origin as they are now. */
  function snap(run, g, top, lv) {
    const { h } = run;
    const v = volume(h, top);
    const node = top.mount ? h.vfs.node(top.mount) : null;
    const tree = top.fs && top.fs !== "swap" ? [["", node ? { ...node } : ((top.tree || []).find(([p]) => !p) || [])[1] || { type: "d", mode: 0o755, owner: "root", group: "root", mtime: L.now(h) }], ...K.under(h, v)] : null; // prettier-ignore
    for (const k of SIGN) lv[k] = top[k] ?? null;
    const copy = () => (tree ? tree.map(([p, n]) => [p, { ...n }]) : null);
    lv.dirty = !!top.mount; // its journal has to be played back before it can be mounted read-only
    Object.assign(lv, { of: top.name, tree: copy(), base: copy(), baseUuid: top.uuid || null, baseFs: top.fs || null, pair: L.newLvmId(h, `${lv.name}s`) }); // prettier-ignore
    if (top.off || run.test) return;
    lv.off = false;
    if (top.real === undefined || top.real === null) top.real = L.nextNumber(h);
    lv.cow = L.nextNumber(h);
    lv.dm = L.nextNumber(h);
  }

  /** each() does not miss a volume that the command itself has taken away. */
  const gone = (run, name) => (run.gone = run.gone || new Set()).add(name);

  /* ---------------------------------------------------------------- lvremove */
  /** Removes a volume, for lvremove and vgremove; false: it stays. */
  function* remove(run, vg, g, lv, sure = false) {
    const { h, f } = run;
    const name = full(vg, lv);
    const quiet = sure || f.f || f.y;
    const snaps = snapshotsOf(g, lv);
    const no = () => run.no(`Logical volume ${name} not removed.`) || false;
    if (lv.sys && !busy(lv)) return run.hint(PROTECTED(name)) || false;
    if (snaps.length) {
      if (run.rhel && !lv.off && opened(g, lv)) return run.no(`Logical volume ${name} ${opened(g, lv)}`) || false;
      const q = `Do you really want to remove${lv.off ? "" : " active"} origin logical volume ${name} with ${snaps.length} snapshot${run.rhel ? "s" : ""}(s)? [y/n]: `;
      if (!quiet && !(yield* run.ask(q))) return no();
      if (!lv.off && opened(g, lv)) {
        run.no(`Logical volume ${name} ${opened(g, lv)}`);
        return no();
      }
      L.stop(g, lv);
      for (const x of snaps) if (!(yield* remove(run, vg, g, x, sure || run.rhel))) return false;
      if (!(yield* remove(run, vg, g, lv, sure || run.rhel))) return false;
      return true;
    }
    if (busy(lv)) return run.no(`Logical volume ${name} ${busy(lv)}`) || false;
    const word = Number(L.setting(h, "devices/issue_discards")) ? " and DISCARD" : "";
    if (
      !quiet &&
      !(lv.off && run.rhel) &&
      !(yield* run.ask(`Do you really want to remove${word}${lv.off ? "" : " active"} logical volume ${name}? [y/n]: `))
    )
      // prettier-ignore
      return no();
    keep(run, vg);
    const top = originOf(g, lv);
    if (top && !top.off) g.seq++; // first the origin runs without it
    if (!run.test) L.leave(h, g, lv);
    L.drop(g, lv);
    commit(run, vg);
    gone(run, name);
    run.say(`Logical volume "${lv.name}" successfully removed${run.rhel ? "." : ""}`);
    return true;
  }
  L.remove = remove;
  define("lvremove", function* (run) {
    yield* each(run, run.pos, (vg, g, lv) => remove(run, vg, g, lv));
  });

  /* ---------------------------------------------------------------- lvrename */
  define("lvrename", function (run) {
    const { s, pos } = run;
    let vg = pos.length > 2 ? bare(pos[0]) : null;
    let [old, next] = pos.slice(-2);
    if (/\//.test(old)) {
      const [of, name] = split(old);
      if (vg && vg !== of) return void run.usage(`Please use a single volume group name ("${of}" or "${vg}")`);
      [vg, old] = [of, name];
    } else if (!vg) {
      run.no(`Path required for Logical Volume "${old}".`);
      return void run.usage("Please provide a valid volume group name");
    }
    if (/\//.test(next)) {
      const [of, name] = split(next);
      if (of !== vg) return void run.usage(`Logical volume names must have the same volume group ("${vg}" or "${of}")`);
      next = name;
    }
    if (!next) return void run.usage("New logical volume name may not be blank");
    if (!allowed(run, next)) return;
    if (L.nameFault(next)) return void run.usage(`New logical volume name "${next}" is invalid`);
    if (old === next) return void run.usage("Old and new logical volume names must differ");
    const g = group(run, vg);
    if (!g) return;
    const lv = g.lvs.find((x) => x.name === old);
    if (!lv) return void run.no(`Existing logical volume "${old}" not found in volume group "${vg}"`);
    if (s.vgs[vg].lvs.some((x) => x.name === next))
      return void run.no(`Logical Volume "${next}" already exists in volume group "${vg}"`);
    if (lv.sys) return void run.hint(PROTECTED(full(vg, lv)));
    keep(run, vg);
    for (const x of snapshotsOf(g, lv)) x.of = next;
    lv.name = next;
    commit(run, vg);
    run.say(`Renamed "${old}" to "${next}" in volume group "${vg}"`);
  });

  /* ---------------------------------------------------------------- lvchange */
  /** Starts or stops a volume. whole: all of its VG was named */
  function* activate(run, vg, g, lv, whole) {
    const { h, f } = run;
    const name = full(vg, lv);
    const off = /n$/.test(f.a);
    const top = originOf(g, lv);
    if (top) {
      if (whole) return; // it follows its origin
      const more = snapshotsOf(g, top).length - 1;
      const q = `Change of snapshot ${name} will also change its origin ${full(vg, top)}${more ? ` and ${more} other snapshot(s)` : ""}. Proceed? [y/n]: `;
      if (!(yield* run.ask(q))) return void run.no(`Logical volume ${name} not changed.`);
    }
    const it = top || lv;
    if (off) {
      if (it.off) return;
      if (it.sys && !busy(it)) return void run.hint(PROTECTED(name));
      const why = opened(g, it);
      if (why) return void run.no(`Logical volume ${full(vg, it)} ${why}`);
      run.detail(`Deactivating logical volume ${full(vg, it)}.`);
      run.detail(`Removing ${K.mapName(vg, it.name)} (253:${it.dm})`);
      if (!run.test) L.stop(g, it);
      return;
    }
    if (!it.off || (lv.skip && !f.K)) return;
    if (L.partial(h, g, it) && !f.P && f.activationmode !== "partial")
      return void run.no(
        `Refusing activation of partial LV ${full(vg, it)}.  Use '--activationmode partial' to override.`,
      );
    if (run.test) return;
    L.start(h, g, it);
    run.detail(`Activating logical volume ${full(vg, it)}.`);
  }
  define("lvchange", function* (run) {
    const { f, v, pos } = run;
    const WORK = ["p", "alloc", "C", "r", "M", "addtag", "deltag", "k"].filter((k) => f[k] !== undefined);
    if (
      [
        "discards",
        "zero",
        "Z",
        "errorwhenfull",
        "cachemode",
        "cachepolicy",
        "cachesettings",
        "syncaction",
        "resync",
        "rebuild",
        "writemostly",
        "writebehind",
        "compression",
        "deduplication",
        "minrecoveryrate",
        "maxrecoveryrate",
      ].some((k) => f[k] !== undefined)
    )
      // prettier-ignore
      return void run.hint(NOT_HERE());
    if (WORK.length)
      yield* each(
        run,
        pos,
        function (vg, g, lv) {
          const name = full(vg, lv);
          if (v.p !== undefined && snapshotsOf(g, lv).length && !run.rhel) {
            run.no(`Command on LV ${name} uses options that are invalid with LV properties: lv_is_thick_origin .`);
            return void run.no(`Command not permitted on LV ${name}.`);
          }
          if (lv.sys && v.p === "r") return void run.hint(PROTECTED(name));
          const alloc = f.alloc || (f.C === "y" ? "contiguous" : "inherit");
          const ahead = v.r === undefined ? null : /\d/.test(v.r) ? String(Math.max(8, Math.floor(v.r / 8) * 8)) : v.r;
          const steps = {
            p: () => {
              if (v.p === "r" && lv.ro) return run.no(`Logical volume "${name}" is already read only.`);
              if (v.p === "rw" && !lv.ro) return run.no(`Logical volume ${name} is already writable.`);
              lv.ro = v.p === "r";
              return true;
            },
            alloc: () => {
              if ((lv.alloc || "inherit") === alloc)
                return run.no(`Allocation policy of logical volume ${name} is already ${alloc}.`);
              lv.alloc = alloc;
              return true;
            },
            r: () => {
              if ((lv.ahead || "auto") === ahead) return run.no(`Read ahead is already ${ahead} for ${name}.`);
              lv.ahead = ahead;
              return true;
            },
            M: () => {
              if (f.M === "n" && !lv.minor) return run.no(`Minor number is already not persistent for ${name}.`);
              lv.minor = f.M === "y" ? Number(f.minor || lv.dm || 0) : null;
              return true;
            },
            addtag: () => ((lv.tags = [...new Set([...(lv.tags || []), ...v.addtag])].sort()), true),
            deltag: () => ((lv.tags = (lv.tags || []).filter((t) => !v.deltag.includes(t))), true),
            k: () => ((lv.skip = v.k), true),
          };
          keep(run, vg);
          const list = WORK.filter((k) => k !== "C" || !f.alloc).map((k) => (k === "C" ? "alloc" : k));
          const done = list.filter((k) => steps[k]()).length;
          if (!done) return;
          run.say(`Logical volume ${name} changed.`);
          commit(run, vg);
        },
        { lost: true },
      );
    if (WORK.length && run.code) return;
    if (WORK.length && f.a) run.warn("WARNING: Combining activation change with other commands is not advised.");
    if (f.a) yield* each(run, pos, (vg, g, lv, whole) => activate(run, vg, g, lv, whole), { lost: true });
    else if (f.refresh || f.monitor || f.poll) yield* each(run, pos, function* () {}, { lost: true });
  });

  /* ---------------------------------------------------------------- lvconvert */
  define("lvconvert", function* (run) {
    const { h, f, pos } = run;
    if (
      [
        "type",
        "m",
        "T",
        "H",
        "thinpool",
        "cachepool",
        "cachevol",
        "vdopool",
        "splitmirrors",
        "trackchanges",
        "splitcache",
        "uncache",
        "repair",
        "replace",
        "swapmetadata",
        "poolmetadata",
        "startpoll",
        "mergethin",
        "mergemirrors",
        "raidintegrity",
      ].some((k) => f[k] !== undefined && (k !== "type" || f.type !== "snapshot"))
    )
      // prettier-ignore
      return void run.hint(NOT_HERE());
    if (f.merge || f.mergesnapshot)
      return void (yield* each(run, pos, function (vg, g, lv) {
        const name = full(vg, lv);
        const top = originOf(g, lv);
        if (!top) return void run.no(`${name} cannot be merged because --trackchanges was not used.`);
        L.usedBy(h, vg, g, lv);
        if (lv.invalid) return void run.no(`Unable to merge invalidated snapshot LV ${name}.`);
        const other = snapshotsOf(g, top).find((x) => x.merging);
        if (other) return void run.no(`Cannot merge snapshot ${name} into the origin ${full(vg, top)} with merging snapshot ${full(vg, other)}.`); // prettier-ignore
        keep(run, vg);
        if (top.off || opened(g, top)) {
          lv.merging = true;
          if (!top.off) run.say("Delaying merge since origin is open.");
          commit(run, vg);
          return void run.say(`Merging of snapshot ${name} will occur on next activation of ${full(vg, top)}.`);
        }
        run.say(`Merging of volume ${name} started.`);
        if (!run.test) L.merge(h, g, lv);
        gone(run, name);
        commit(run, vg);
        if (!f.b) run.print(`${full(vg, top)}: Merged: 100.00%`);
      }));
    if (f.splitsnapshot)
      return void (yield* each(run, pos, function* (vg, g, lv) {
        const name = full(vg, lv);
        if (!lv.of) {
          run.no(`${run.rhel ? "WARNING: " : ""}Command on LV ${name} does not accept LV type linear.`);
          return void run.no(`Command not permitted on LV ${name}.`);
        }
        if (busy(lv)) return void run.no(`Logical volume ${name} ${busy(lv)}`);
        if (!lv.off && !(yield* run.ask(`Do you really want to split off active logical volume ${name}? [y/n]: `)))
          return void run.no(`Logical volume ${name} not split.`);
        keep(run, vg);
        const top = originOf(g, lv);
        // what is left is only the store of the differences: nothing that a program knows
        for (const k of [...SIGN, "of", "base", "baseUuid", "baseFs", "pair", "most", "invalid", "merging"])
          lv[k] = null;
        Object.assign(lv, { cow: null });
        if (!snapshotsOf(g, top).length) top.real = null;
        commit(run, vg);
        run.say(`Logical Volume ${name} split from its origin.`);
      }));
    if (f.s || f.type === "snapshot") {
      const a = pathOf(run, pos[0]);
      const b = a && pathOf(run, pos[1], a[0]);
      if (!b) return;
      const [vg, store] = b;
      const g = group(run, vg);
      if (!g) return;
      const [top, lv] = [a[1], store].map((n) => g.lvs.find((x) => x.name === n));
      if (!top || !lv) return void run.no(`Failed to find logical volume "${vg}/${top ? store : a[1]}"`);
      const name = full(vg, lv);
      if (top === lv) return void run.no(`Origin and snapshot cannot be the same LV.`);
      if (top.of) return void run.no("Snapshots of snapshots are not supported.");
      if (lv.of || snapshotsOf(g, lv).length)
        return void run.no(`Unable to use snapshot ${name} as a snapshot exception store.`);
      if (lv.sys || top.sys) return void run.hint(PROTECTED(name));
      if (busy(lv)) return void run.no(`Logical volume ${name} ${busy(lv)}`);
      run.warn(`WARNING: Converting logical volume ${name} to snapshot exception store.`);
      run.warn("THIS WILL DESTROY CONTENT OF LOGICAL VOLUME (filesystem etc.)");
      if (!(yield* run.ask(`Do you really want to convert ${name}? [y/n]: `)))
        return void run.no("Conversion aborted.");
      keep(run, vg);
      Object.assign(lv, { off: true, dm: null });
      snap(run, g, top, lv);
      commit(run, vg);
      return void run.say(`Logical volume ${name} converted to snapshot.`);
    }
    yield* each(run, pos, function (vg, g, lv) {
      run.no(`${run.rhel ? "WARNING: " : ""}Command on LV ${full(vg, lv)} does not accept LV type ${lv.of ? "snapshot" : "linear"}.`); // prettier-ignore
      run.no(`Command not permitted on LV ${full(vg, lv)}.`);
    });
  });

  /* ---------------------------------------------------------------- lvextend, lvreduce, lvresize */
  /** The new number of extents, as LVM counts it from -L, -l and the PVs; null: it was said what is wrong. */
  function wanted(run, vg, g, lv, on) {
    const { h, v } = run;
    const info = vgInfo(h, vg);
    const old = extents(lv);
    const way = { lvextend: 1, lvreduce: -1, lvresize: 0 }[run.name];
    let n;
    let sign;
    let loose = false;
    if (v.L) {
      ({ sign } = v.L);
      n = v.L.mib / g.pe;
      if (n % 1) {
        n = Math.ceil(n);
        run.say(`Rounding size to boundary between physical extents: ${long(n * g.pe)}.`);
      }
    } else {
      const { n: p, of, sign: s } = v.l || { n: 100, of: "PVS", sign: "+" };
      sign = s;
      const up = sign !== "-";
      if (of === "ORIGIN" && !lv.of) return run.no("Specified LV does not have an origin LV.");
      if (!of) n = p;
      else if (of === "FREE") n = part(p, info.free, up);
      else if (of === "LV") n = part(p, old, up);
      else if (of === "ORIGIN") n = part(p, extents(originOf(g, lv)), up);
      else if (of === "PVS") n = part(p, on ? freeOn(info, on) : info.total, up);
      else {
        n = part(p, info.total, up);
        if (!sign && n > old + info.free) {
          n = old + info.free;
          run.say(`Reducing ${p}%VG to remaining free space ${long(n * g.pe)} in VG.`);
        }
      }
      loose = (!sign && /^(VG|FREE|PVS)$/.test(of)) || (sign === "+" && of === "FREE");
    }
    if (sign === "-" && n >= old) return run.no(`Unable to reduce ${full(vg, lv)} below 1 extent.`);
    if (sign === "+") n = old + n;
    if (sign === "-") n = old - n;
    if (lv.of && n > old) {
      const most = mostOf(g, originOf(g, lv));
      if (most < n) {
        run.say(`Reached maximum COW size ${long(most * g.pe)} (${most} extents).`);
        n = most;
      }
    }
    if (!n || (run.rhel && v.L && !v.L.mib)) return run.no("New size of 0 not permitted.");
    if (n === old && (!run.fsopt || run.rhel)) {
      run.no(`New size (${n} extents) matches existing size (${old} extents).`);
      if (!run.fsopt) return run.rhel ? run.no("No size change.") : null;
      run.code = 0;
    }
    if (n < old && way > 0)
      return run.no(`New size given (${n} extents) not larger than existing size (${old} extents)`);
    if (n > old && way < 0) return run.no(`New size given (${n} extents) not less than existing size (${old} extents)`);
    if (loose && n > old) n = old + Math.min(n - old, roomOf(info, on));
    return n;
  }
  /** What a volume holds, as LVM's question for the file system sees it: { type, bytes, at } */
  function fileSystem(h, lv) {
    if (!lv.fs) return null;
    const known1 = /^(ext[234]|xfs)$/.test(lv.fs);
    return { type: lv.fs, bytes: known1 ? lv.fsMiB * MiB : 0, at: lv.mount || null, ext: /^ext/.test(lv.fs) };
  }

  function* resize(run) {
    const { f, v, pos } = run;
    if (f.poolmetadatasize !== undefined || f.usepolicies || Number(f.i || 1) > 1 || f.m || f.type)
      return void run.hint(NOT_HERE());
    if (!run.rhel || (v.L && v.l)) {
      if (v.L && v.l && v.L.mib && v.l.n) return void run.usage("Please specify either size or extents but not both.");
      if (v.L && !v.L.mib) return void run.usage("--size may not be zero.");
      if (v.l && !v.l.n) return void run.usage("--extents may not be zero.");
    }
    // what is done with the file system: "resize", "checksize", "resize_fsadm" or nothing
    if (f.fs && f.r) {
      run.no("Options --fs and --resizefs cannot be used together.", 3);
      return void run.usage("--resizefs is equivalent to --fs resize.");
    }
    if (f.fs && !/^(checksize|resize|resize_fsadm|ignore)$/.test(f.fs)) return void run.usage("Unknown --fs value.");
    if (f.fsmode && !/^(nochange|offline|manage)$/.test(f.fsmode)) return void run.usage("Unknown --fsmode value.");
    const own = f.fs === "ignore" ? "" : f.fs || (f.r ? "resize" : "");
    run.fsopt = own;
    if (/\//.test(pos[0]) || run.rhel) {
      let found = false;
      yield* each(run, [pos[0]], function* (vg, g, lv) {
        found = true;
        yield* one(run, vg, g, lv, pos.slice(1), own);
      });
      return found;
    }
    const got = pathOf(run, pos[0]);
    if (got) run.usage("Please specify a logical volume path.");
  }
  function* one(run, vg, g, lv, pvs, own) {
    const { h, f } = run;
    const name = full(vg, lv);
    const info = vgInfo(h, vg);
    const on = pvs.length ? L.chosen(run, info, pvs) : null;
    if (pvs.length && !on) return;
    const old = extents(lv);
    const n = wanted(run, vg, g, lv, on);
    if (n === null) return;
    const less = n < old;
    if (snapshotsOf(g, lv).length && (less || !lv.off))
      return void run.no(less ? "Snapshot origin volumes cannot be reduced in size yet." : "Snapshot origin volumes can be resized only while inactive: try lvchange -an."); // prettier-ignore
    if (less && pvs.length) run.say("Ignoring PVs on command line when reducing.");
    if (less && lv.sys) return void run.hint(PROTECTED(name));
    // the file system: before the volume shrinks, after it has grown
    let after = null;
    if (run.rhel) {
      const step = yield* fileSystemRhel(run, name, lv, n * g.pe, less, own || (less && f.fs !== "ignore" ? "checksize" : "")); // prettier-ignore
      if (!step) return;
      if (less && !own && f.fs === "ignore" && lv.fs && !lv.off && !(yield* sure(run, name, lv, n * g.pe))) return;
      ({ after } = step);
    } else {
      if (own && lv.off) return void run.no(`Logical volume ${name} must be activated before resizing filesystem.`);
      if (less && !own && !(yield* sure(run, name, lv, n * g.pe))) return;
      if (own) {
        const v = volume(h, lv);
        if (!f.n && !(yield* fsadmCheck(run, v))) return void run.no("Filesystem check failed.");
        if (less && !(yield* fsadmResize(run, v, n * g.pe))) return void run.no("Filesystem resize failed.");
        if (!less) after = () => fsadmResize(run, volume(h, lv), n * g.pe);
      }
    }
    const room = roomOf(info, on);
    if (n - old > room) return void run.no(`Insufficient free space: ${n - old} extents needed, but only ${room} available`); // prettier-ignore
    keep(run, vg);
    if (less) L.shorten(g, lv, n);
    else if (n > old) {
      const seg = L.allocate(info, n - old, { on, seg: lv.seg, alloc: lv.alloc && lv.alloc !== "inherit" ? lv.alloc : g.alloc }); // prettier-ignore
      if (!seg) return void run.no(`Insufficient suitable allocatable extents for logical volume ${lv.name}: ${n - old} more required`); // prettier-ignore
      L.lay(g, lv, lv.seg.concat(seg));
    }
    if (n === old) run.say(`Size of logical volume ${name} unchanged from ${long(old * g.pe)} (${old} extents).`);
    else {
      run.say(`Size of logical volume ${name} changed from ${long(old * g.pe)} (${old} extents) to ${long(n * g.pe)} (${n} extents).`); // prettier-ignore
      commit(run, vg);
    }
    if (!run.rhel) run.say(`Logical volume ${name} successfully resized.`);
    if (after && !run.test && !(yield* after())) return void (run.rhel && run.no("File system extend error."));
    if (run.rhel) run.say(`Logical volume ${name} successfully resized.`);
  }
  /** The warning before a volume with data shrinks */
  function* sure(run, name, lv, mib) {
    if (lv.off) return true;
    run.warn(`WARNING: Reducing active${lv.mount || lv.swapOn ? " and open" : ""} logical volume to ${long(mib)}.`);
    run.warn("THIS MAY DESTROY YOUR DATA (filesystem etc.)");
    // LVM 2.03.11 of Ubuntu 22.04 asks in spite of -y
    const quiet = run.f.f || (run.f.y && (run.rhel || run.h.osPretty.includes("24.04")));
    if (quiet || (yield* run.ask(`Do you really want to reduce ${name}? [y/n]: `, { always: true }))) return true;
    return run.no(`Logical volume ${name} NOT reduced.`) || false;
  }

  /* Ubuntu: lvresize -r runs /sbin/fsadm, a script around fsck, resize2fs and xfs_growfs. */
  function* fsadmCheck(run, v) {
    const { ctx } = run;
    const { fs, mount } = v.o;
    if (!fs) return false;
    if (!/^(ext[234]|xfs)$/.test(fs)) {
      ctx.err(`fsadm: Filesystem "${fs}" on device "${v.mapper}" is not supported by this tool.\n`);
      return false;
    }
    if (mount) return true;
    if (fs === "xfs") return (yield* run.call("xfs_repair", "-n", "-o", "force_geometry", v.mapper)) === 0;
    const never = !v.o.last || !v.o.last.at;
    const code = yield* run.call("fsck", never ? "-p" : "-f", ...(never ? [] : ["-p"]), v.mapper);
    if (code > 1) ctx.err("fsadm: Fsck ext4 failed.\n".replace("ext4", fs));
    return code <= 1;
  }
  function* fsadmResize(run, v, mib) {
    const { ctx, f } = run;
    const { fs, mount } = v.o;
    const less = mib < v.o.fsMiB;
    const fail = () => {
      if (less) run.no("/sbin/fsadm failed: 1");
      return false;
    };
    if (fs === "xfs") {
      if (less) {
        ctx.err("fsadm: Xfs filesystem shrinking is unsupported.\n");
        return fail();
      }
      let at = mount;
      if (!at) {
        at = `/tmp/fsadm_${1000 + (Math.floor(L.now(run.h) / 1000) % 30000)}`;
        run.h.vfs.mkdirp(at);
        if (yield* run.call("mount", v.mapper, at)) return fail();
      }
      const code = yield* run.call("xfs_growfs", at);
      if (!mount) {
        yield* run.call("umount", at);
        run.h.vfs.remove(at, true);
      }
      return code ? fail() : true;
    }
    if (mount && less) {
      let typed = "y";
      if (!f.y && !f.f) {
        const got = yield* ctx.ask(`Do you want to unmount "${mount}" ? [Y|n] `, { to: 1, again: true });
        typed = got === null || got === undefined ? "n" : got;
      }
      if (/^\s*n/i.test(typed)) {
        ctx.err(`fsadm: Cannot proceed with mounted filesystem "${mount}".\n`);
        return fail();
      }
      if (yield* run.call("umount", mount)) return fail();
      if (yield* run.call("fsck", "-f", "-p", v.mapper)) return fail();
    }
    const code = yield* run.call("resize2fs", v.mapper, `${mib * 1024}K`);
    if (mount && less && (yield* run.call("mount", v.mapper, mount))) return fail();
    return code ? fail() : true;
  }

  /* RHEL: LVM looks at the file system by itself (--fs, --fsmode) and runs a helper that shows what it does. */
  /** null: it does not go on; { after }: what follows when the volume has grown */
  function* fileSystemRhel(run, name, lv, mib, less, how) {
    const { h, ctx, f } = run;
    const dev = `/dev/${name}`;
    if (!how) return { after: null };
    if (lv.off && how === "checksize") {
      if (!f.fs) return run.no("The LV must be active to safely reduce (see --fs options.)");
    } else if (lv.off) return run.no(`Logical volume ${name} must be active for file system ${how}.`);
    const fs = fileSystem(h, lv);
    if (!fs) {
      if (how !== "checksize") return run.no("File system not found for --resizefs or --fs options.");
      run.say(`No file system found on ${dev}.`);
      return { after: null };
    }
    if (how === "resize_fsadm") return run.no(`${dev}: fsadm is not used here.`);
    const found = () => run.say(`File system ${fs.type} found on ${name}${fs.at ? ` mounted at ${fs.at}` : ""}.`);
    const helper = function* (cmd, ...args) {
      ctx.out(`${cmd} ${args.join(" ")}\n`);
      const real = { e2fsck: ["e2fsck", "-f", "-p", dev], resize2fs: ["resize2fs", ...args], xfs_growfs: ["xfs_growfs", dev] }[cmd]; // prettier-ignore
      const code = yield* run.call(...(real || [cmd, ...args]));
      ctx.out(code ? `${cmd} failed\n` : `${cmd} done\n`);
      return code <= (cmd === "e2fsck" ? 1 : 0);
    };
    const mode = f.fsmode || "manage";
    if (less) {
      found();
      if (!fs.bytes) return run.no("File system device usage is not available from libblkid.");
      const wish = mib * MiB;
      const words = fs.bytes === wish ? "equal to" : fs.bytes < wish ? "smaller than" : "larger than";
      run.say(`File system size (${L.sized(fs.bytes, {}, true)}) is ${words} the requested size (${long(mib)}).`);
      if (fs.bytes <= wish) {
        run.say("File system reduce is not needed, skipping.");
        return { after: null };
      }
      if (!fs.ext) return run.no(`File system reduce is required and not supported (${fs.type}).`);
      if (how === "checksize") return run.no("File system reduce is required (see resize2fs or --resizefs.)");
      run.say("File system reduce is required using resize2fs.");
      if (fs.at && mode === "nochange") return run.no("File system needs to be unmounted to reduce fs (see --fsmode).");
      if (fs.at) run.say("File system unmount is needed for reduce.");
      if (!f.n) run.say("File system fsck will be run before reduce.");
      const steps = `${fs.at ? " unmount," : ""}${f.n ? "" : " fsck,"} resize2fs`;
      if (fs.at && !f.fsmode && !(yield* run.ask(`Continue with ${fs.type} file system reduce steps:${steps}? [y/n]:`)))
        return run.no("File system not reduced.");
      if (run.test) return { after: null };
      run.say(`Reducing file system ${fs.type} to ${long(mib)} (${wish} bytes) on ${name}...`);
      const bad = () => {
        ctx.out("File system reduce failed.\n");
        return run.no("Failed to reduce file system with lvresize_fs_helper.");
      };
      if (fs.at) {
        ctx.out(`unmount ${fs.at}\n`);
        if (yield* run.call("umount", fs.at)) {
          ctx.out("unmount failed\n");
          return bad();
        }
        ctx.out("unmount done\n");
      }
      if (!f.n && !(yield* helper("e2fsck", dev))) return bad();
      if (!(yield* helper("resize2fs", dev, `${mib * 1024}k`))) return bad();
      if (fs.at && mode === "manage") {
        ctx.out(`remount ${dev} ${fs.at}\n`);
        yield* run.call("mount", dev, fs.at);
        ctx.out("remount done\n");
      }
      run.say(`Reduced file system ${fs.type} on ${name}.`);
      return { after: null };
    }
    if (!fs.bytes) return run.no(`File system extend is not supported (${fs.type}).`);
    found();
    const check = fs.ext && !fs.at && !f.n;
    const attach = fs.type === "xfs" && !fs.at;
    if (attach && mode !== "manage") return run.no("File system must be mounted to extend (see --fsmode).");
    if (check) run.say("File system fsck will be run before extend.");
    if (attach) run.say("File system mount is needed for extend.");
    if (
      attach &&
      !f.fsmode &&
      !(yield* run.ask("Continue with xfs file system extend steps: mount, xfs_growfs? [y/n]:"))
    )
      return run.no("File system not extended.");
    return {
      after: function* () {
        run.say(`Extending file system ${fs.type} to ${long(mib)} (${mib * MiB} bytes) on ${name}...`);
        const bad = () => {
          ctx.out("File system extend failed.\n");
          run.no("Failed to extend file system with lvresize_fs_helper.");
          return false;
        };
        if (check && !(yield* helper("e2fsck", dev))) return bad();
        const at = `/tmp/tmp.${IG.util.hex(name + L.now(h), 10)}_lvresize_${1000 + (Math.floor(L.now(h) / 1000) % 30000)}`;
        if (attach) {
          h.vfs.mkdirp(at);
          ctx.out(`mount ${dev} ${at}\n`);
          if (yield* run.call("mount", dev, at)) return bad();
          ctx.out("mount done\n");
        }
        if (!(yield* helper(fs.ext ? "resize2fs" : "xfs_growfs", dev))) return bad();
        if (attach) {
          ctx.out(`cleanup unmount ${at}\n`);
          yield* run.call("umount", at);
          ctx.out("cleanup unmount done\n");
          h.vfs.remove(at, true);
        }
        run.say(`Extended file system ${fs.type} on ${name}.`);
        return true;
      },
    };
  }
  for (const name of ["lvextend", "lvreduce", "lvresize"]) define(name, resize);
  L.each = each;
  L.full = full;
  L.volume = volume;
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
