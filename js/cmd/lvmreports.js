/* What LVM shows: pvs, vgs and lvs with all their fields (-o, -O, -S, --units, --reportformat json), pvdisplay, vgdisplay,
 * lvdisplay, the scans, lvmdiskscan, the lvm shell, lvmconfig and RHEL's list of devices. dmsetup is in dmsetup.js.
 * The names of the fields and what they mean are recorded in lvmhelp.js. */
(function (IG) {
  "use strict";
  const C = IG.commands;
  const K = IG.storageKit;
  const L = IG.lvmKit;
  const { vols, mapName } = K;
  const { MiB, sized, long, define, extents, vgInfo, seat, snapshotsOf, originOf, partial } = L;

  /* ---------------------------------------------------------------- fields */
  const lists = {};
  /** The fields that this version of LVM knows: [{ id, head, width, kind, say, sect, title, prefix }] */
  function fieldsOf(h) {
    const own = h.os === "rhel" ? ">" : "<";
    lists[own] =
      lists[own] ||
      Object.entries(IG.lvmHelp.fields).flatMap(([sect, text]) => {
        const [first, ...lines] = text.split("\n");
        const [title, prefix] = first.split("|");
        return lines
          .filter((l) => l[0] === " " || l[0] === own)
          .map((l) => {
            const [id, head, width, kind, ...say] = l.slice(1).split("|");
            return { id, head, width: Number(width), kind: id === "lv_active" ? "s" : id === "pe_start" ? "z" : kind, say: say.join("|"), sect, title, prefix }; // prettier-ignore
          });
      });
    return lists[own];
  }
  const KIND = { s: "string", n: "number", b: "number", z: "size", p: "percent", l: "string list", t: "time" };
  const line = (s) => `  ${s}\n`;
  /** The list that -o help and a wrong name show; kinds: the one of -S */
  function fieldList(h, kinds) {
    const all = fieldsOf(h);
    const row = (id, say, kind) => line(`  ${id.padEnd(27)} - ${say}${kinds ? ` [${(id === "pe_start" && h.os !== "rhel") || (id === "lv_active" && h.os === "rhel") ? "number" : kind}]` : ""}`); // prettier-ignore
    let out = "";
    let last = null;
    for (const f of all) {
      if (f.title !== last) {
        out += last ? line(" ") : "";
        out += line(`${f.title} Fields`) + line("-".repeat(f.title.length + 7));
        if (!kinds) out += row(`${f.prefix}all`, "All fields in this section.");
        last = f.title;
      }
      out += row(f.id, f.say, KIND[f.kind]);
    }
    out += line(" ") + line("Special Fields") + line("--------------");
    out += row("selected", "Set if item passes selection criteria.", "number");
    for (const id of ["help", "?"]) out += row(id, "Show help.", "unselectable number");
    return out + line(" ");
  }
  const plainName = (x) => x.toLowerCase().replace(/_/g, "");
  const SELECTED = { id: "selected", head: "Selected", width: 8, kind: "n", say: "", sect: "", title: "", prefix: "" };
  const PREFIX = { pv: "pv", vg: "vg", lv: "lv", seg: "seg", pvseg: "pvseg" };
  /** A field by its name: lv_name, lvname, or name in a report about volumes (kind) */
  function fieldBy(h, text, kind) {
    const want = plainName(text);
    if (want === "selected") return SELECTED;
    const long = (PREFIX[kind] || "") + want;
    return fieldsOf(h).find((f) => {
      const id = plainName(f.id);
      return id === want || id === long;
    });
  }

  /* ---------------------------------------------------------------- values: x = a row { h, vg, g, info, lv, seg, pv, ps } */
  const KiB = 1024;
  const live = (x) => x.lv && !x.lv.off;
  const seen = (g) => g.lvs.filter((lv) => !lv.merging);
  const byLv = (f) => (x) => (x.lv ? f(x.lv, x) : null);
  const byVg =
    (f, none = null) =>
    (x) =>
      x.g ? f(x.g, x) : none;
  const byPv =
    (f, none = null) =>
    (x) =>
      x.pv && x.pv.uuid ? f(x.pv, x) : none;
  const bySeg = (f) => (x) => (x.seg ? f(x.seg, x) : null);
  const never = () => false;
  const zero = () => 0;
  /** Free room for the texts about a VG on its disks: half of 1020 KiB, less what it takes now */
  const spare = (x) => {
    // what lies on the disk is the same text without comments and tabs
    const [head = "", body = ""] = x.g ? L.metadata(x.h, x.vg, x.g, "Write from lvcreate -n web.").split(/^(?=\S+ \{$)/m) : []; // prettier-ignore
    const text = head.length + body.replace(/^\t+|\t*#.*$/gm, "").replace(/\n{2,}/g, "\n").length;
    return Math.floor((521984 - Math.ceil(text / 512) * 512) / 512) * 512;
  };
  const percent = (x) => (x.lv && x.lv.of && !x.lv.off ? L.usedBy(x.h, x.vg, x.g, x.lv) : null);
  const pieces = (x) => (x.seg && x.seg.pv ? x.g.pvs.find((p) => p.uuid === x.seg.pv) : null);
  const pieceDev = (x) => seat(x.h, pieces(x)) || "[unknown]";
  const ranges = (x) => (pieces(x) ? [`${pieceDev(x)}:${x.seg.pe}-${x.seg.pe + x.seg.n - 1}`] : []);
  const numbersOf = (x) => {
    const v = vols(x.h).find((y) => y.dev === x.pv.dev);
    return v && v.mm ? v.mm.split(":").map(Number) : x.pv.sys ? [259, 3] : [-1, -1];
  };

  /** Ten letters: kind, permission, allocation, fixed number, state, open, target, zero, health, skip */
  function lvAttr(h, vg, g, lv) {
    const snaps = snapshotsOf(g, lv);
    const waits = lv.merging || snaps.some((x) => x.merging);
    const kind = lv.of ? "s" : snaps.length ? "o" : "-";
    if (lv.of && !lv.off) L.usedBy(h, vg, g, lv);
    const state = lv.off ? "-" : lv.suspended ? "s" : lv.invalid ? "I" : "a";
    return [
      waits ? kind.toUpperCase() : kind,
      lv.ro ? "r" : "w",
      { inherit: "i", contiguous: "c", cling: "l", cling_by_tags: "l", anywhere: "a", normal: "n" }[
        lv.alloc || "inherit"
      ],
      lv.minor ? "m" : "-",
      state,
      !lv.off && (lv.mount || lv.swapOn) ? "o" : "-",
      kind === "-" ? "-" : "s",
      "-",
      partial(h, g, lv) ? "p" : "-",
      lv.skip ? "k" : "-",
    ].join("");
  }
  const vgAttr = (h, g) =>
    ["w", g.fixed ? "-" : "z", g.exported ? "x" : "-", g.pvs.some((p) => !seat(h, p)) ? "p" : "-", { contiguous: "c", cling: "l", anywhere: "a", normal: "n" }[g.alloc] || "n", "-"].join(""); // prettier-ignore

  /** A value per field; null: nothing to show. Numbers for n, p; bytes for z; true/false for b; a list for l; ms for t */
  const VALUE = {
    selected: () => 1,
    lv_uuid: byLv((lv) => lv.lvid),
    lv_name: byLv((lv) => (lv.merging ? `[${lv.name}]` : lv.name)),
    lv_full_name: byLv((lv, x) => `${x.vg}/${lv.name}`),
    lv_path: byLv((lv, x) => (lv.merging ? "" : `/dev/${x.vg}/${lv.name}`)),
    lv_dm_path: byLv((lv, x) => `/dev/mapper/${mapName(x.vg, lv.name)}`),
    lv_layout: byLv(() => ["linear"]),
    lv_role: byLv((lv, x) => (lv.of ? ["public", "snapshot", "thicksnapshot"] : snapshotsOf(x.g, lv).length ? ["public", "origin", "thickorigin"] : ["public"])), // prettier-ignore
    lv_merging: byLv((lv, x) => !!lv.merging || snapshotsOf(x.g, lv).some((y) => y.merging)),
    lv_allocation_policy: byLv((lv) => lv.alloc || "inherit"),
    lv_fixed_minor: byLv((lv) => !!lv.minor),
    lv_skip_activation: byLv((lv) => !!lv.skip),
    lv_autoactivation: byLv(() => true),
    lv_active: byLv((lv) => (lv.off ? "" : "active")),
    lv_active_locally: byLv((lv) => !lv.off),
    lv_active_exclusively: byLv((lv) => !lv.off),
    lv_major: byLv((lv) => (lv.minor ? 253 : -1)),
    lv_minor: byLv((lv) => lv.minor || -1),
    lv_read_ahead: byLv((lv) => (/\d/.test(lv.ahead || "") ? lv.ahead * 512 : lv.ahead === "none" ? 0 : "auto")),
    lv_size: byLv((lv) => lv.mib * MiB),
    seg_count: byLv((lv) => lv.seg.length),
    origin: byLv((lv) => lv.of || ""),
    origin_uuid: byLv((lv, x) => (lv.of ? originOf(x.g, lv).lvid : "")),
    origin_size: byLv((lv, x) => (lv.of ? originOf(x.g, lv).mib * MiB : snapshotsOf(x.g, lv).length ? lv.mib * MiB : null)), // prettier-ignore
    lv_ancestors: byLv((lv) => (lv.of ? [lv.of] : [])),
    lv_full_ancestors: byLv((lv) => (lv.of ? [lv.of] : [])),
    lv_descendants: byLv((lv, x) => snapshotsOf(x.g, lv).map((y) => y.name)),
    lv_full_descendants: byLv((lv, x) => snapshotsOf(x.g, lv).map((y) => y.name)),
    raidintegrityblocksize: byLv(() => -1),
    writecache_block_size: byLv(() => -1),
    lv_tags: byLv((lv) => lv.tags || []),
    lv_time: byLv((lv) => lv.created),
    lv_host: byLv((lv) => lv.host),
    lv_modules: byLv((lv, x) => (lv.of || snapshotsOf(x.g, lv).length ? ["snapshot"] : [])),
    lv_kernel_major: byLv((lv) => (lv.off ? -1 : 253)),
    lv_kernel_minor: byLv((lv) => (lv.off ? -1 : lv.dm)),
    lv_kernel_read_ahead: byLv((lv) => (lv.off ? -1 : /\d/.test(lv.ahead || "") ? lv.ahead * 512 : 128 * KiB)),
    lv_permissions: byLv((lv) => (lv.ro ? "read-only" : lv.off ? "unknown" : "writeable")),
    lv_suspended: (x) => (live(x) ? !!x.lv.suspended : null),
    lv_live_table: (x) => (live(x) ? true : null),
    lv_inactive_table: (x) => (live(x) ? false : null),
    lv_device_open: (x) => (live(x) ? !!(x.lv.mount || x.lv.swapOn) : null),
    data_percent: percent,
    snap_percent: percent,
    lv_health_status: byLv((lv, x) => (partial(x.h, x.g, lv) ? "partial" : "")),
    lv_check_needed: () => null,
    lv_merge_failed: (x) => (live(x) && x.lv.of ? false : null),
    lv_snapshot_invalid: (x) => (live(x) && x.lv.of ? percent(x) >= 100 : null),
    lv_attr: byLv((lv, x) => lvAttr(x.h, x.vg, x.g, lv)),
    pv_fmt: byPv(() => "lvm2", ""),
    pv_uuid: byPv((p) => p.uuid),
    dev_size: (x) => (x.pv ? (x.pv.dev ? x.pv.devMib : 0) * MiB : null),
    pv_name: (x) => (x.pv ? x.pv.dev || "[unknown]" : null),
    pv_major: (x) => (x.pv ? numbersOf(x)[0] : null),
    pv_minor: (x) => (x.pv ? numbersOf(x)[1] : null),
    pv_mda_free: byPv((p, x) => (p.dev ? spare(x) : 0), 0),
    pv_mda_size: byPv((p) => (p.dev ? 1020 * KiB : 0), 0),
    pv_ext_vsn: byPv(() => 2),
    pe_start: byPv(() => MiB, 0),
    pv_size: byPv((p, x) => (x.g ? p.total * x.g.pe : p.mib) * MiB, 0),
    pv_free: byPv((p, x) => (x.g ? p.free * x.g.pe : p.mib) * MiB, 0),
    pv_used: byPv((p, x) => (x.g ? p.used * x.g.pe : 0) * MiB, 0),
    pv_attr: byPv((p, x) => (x.g ? [p.fixed ? "u" : "a", x.g.exported ? "x" : "-", p.dev ? "-" : "m"].join("") : "---"), "---"), // prettier-ignore
    pv_allocatable: byPv((p, x) => !!x.g && !p.fixed, false),
    pv_exported: byPv((p, x) => !!x.g && x.g.exported, false),
    pv_missing: byPv((p) => !p.dev, false),
    pv_pe_count: byPv((p, x) => (x.g ? p.total : 0), 0),
    pv_pe_alloc_count: byPv((p, x) => (x.g ? p.used : 0), 0),
    pv_tags: byPv((p) => p.tags || []),
    pv_mda_count: byPv(() => 1, 0),
    pv_mda_used_count: byPv(() => 1, 0),
    pv_ba_start: byPv(zero, 0),
    pv_ba_size: byPv(zero, 0),
    pv_in_use: byPv((p, x) => !!x.g, false),
    vg_fmt: () => "lvm2",
    vg_uuid: byVg((g) => g.uuid),
    vg_name: (x) => x.vg || "",
    vg_attr: byVg((g, x) => vgAttr(x.h, g), "r-----"),
    vg_permissions: byVg(() => "writeable", ""),
    vg_extendable: byVg((g) => !g.fixed, false),
    vg_exported: byVg((g) => !!g.exported, false),
    vg_autoactivation: byVg(() => true, false),
    vg_partial: byVg((g, x) => g.pvs.some((p) => !seat(x.h, p)), false),
    vg_allocation_policy: byVg((g) => g.alloc, "normal"),
    vg_size: byVg((g, x) => x.info.total * g.pe * MiB, 0),
    vg_free: byVg((g, x) => x.info.free * g.pe * MiB, 0),
    vg_extent_size: byVg((g) => g.pe * MiB, 0),
    vg_extent_count: byVg((g, x) => x.info.total, 0),
    vg_free_count: byVg((g, x) => x.info.free, 0),
    max_lv: byVg((g) => g.maxLv, 0),
    max_pv: byVg((g) => g.maxPv, 0),
    pv_count: byVg((g) => g.pvs.length, 0),
    vg_missing_pv_count: byVg((g, x) => g.pvs.filter((p) => !seat(x.h, p)).length, 0),
    lv_count: byVg((g) => seen(g).length, 0),
    snap_count: byVg((g) => g.lvs.filter((lv) => lv.of).length, 0),
    vg_seqno: byVg((g) => g.seq, 0),
    vg_tags: byVg((g) => g.tags, []),
    vg_mda_count: byVg((g, x) => g.pvs.filter((p) => seat(x.h, p)).length, 0),
    vg_mda_used_count: byVg((g, x) => g.pvs.filter((p) => seat(x.h, p)).length, 0),
    vg_mda_free: byVg((g, x) => spare(x), 0),
    vg_mda_size: byVg(() => 1020 * KiB, 0),
    vg_mda_copies: () => "unmanaged",
    segtype: bySeg((s) => (s.pv ? "linear" : "free")),
    stripes: bySeg((s) => (s.pv ? 1 : 0)),
    data_stripes: bySeg((s) => (s.pv ? 1 : 0)),
    data_copies: bySeg((s) => (s.pv ? 1 : 0)),
    stripe_size: bySeg(zero),
    region_size: bySeg(zero),
    chunk_size: bySeg((s, x) => (x.lv && x.lv.of ? 4 * KiB : 0)),
    zero: () => null,
    seg_start: bySeg((s, x) => s.le * x.g.pe * MiB),
    seg_start_pe: bySeg((s) => s.le),
    seg_size: bySeg((s, x) => s.n * x.g.pe * MiB),
    seg_size_pe: bySeg((s) => s.n),
    seg_pe_ranges: (x) => ranges(x),
    seg_le_ranges: (x) => ranges(x),
    devices: (x) => (pieces(x) ? [`${pieceDev(x)}(${x.seg.pe})`] : []),
    pvseg_start: (x) => (x.ps ? x.ps.pe : null),
    pvseg_size: (x) => (x.ps ? x.ps.n : null),
  };
  /** The words of the yes/no fields; the others have none here and are always "no" */
  const WORD = { lv_merging: "merging", lv_fixed_minor: "fixed minor", lv_skip_activation: "skip activation", lv_autoactivation: "enabled", lv_active_locally: "active locally", lv_active_exclusively: "active exclusively", lv_suspended: "suspended", lv_live_table: "live table present", lv_inactive_table: "inactive table present", lv_device_open: "open", lv_merge_failed: "merge failed", lv_snapshot_invalid: "snapshot invalid", pv_allocatable: "allocatable", pv_exported: "exported", pv_missing: "missing", pv_in_use: "used", vg_extendable: "extendable", vg_exported: "exported", vg_autoactivation: "enabled", vg_partial: "partial" }; // prettier-ignore
  /** no word at all where the device has to answer and does not run */
  const UNKNOWN =
    /^(zero|lv_(suspended|live_table|inactive_table|device_open|check_needed|merge_failed|snapshot_invalid))$/;
  const valueOf = (f, x) => (VALUE[f.id] ? VALUE[f.id](x) : f.kind === "b" && !UNKNOWN.test(f.id) ? never() : null);

  const stamp = (t, form = "%Y-%m-%d %H:%M:%S %z") => IG.strftime(form, t, { off: 0, name: "UTC", abbr: "UTC" });
  /** The text of a value: { unit, factor, suffix, binary } are the options of the command */
  function textOf(f, value, how) {
    if (f.kind === "b") {
      if (value === null) return UNKNOWN.test(f.id) ? (how.binary ? "-1" : "unknown") : how.binary ? "0" : "";
      return how.binary ? (value ? "1" : "0") : value ? WORD[f.id] || "" : "";
    }
    if (value === null || value === undefined) return "";
    if (Array.isArray(value)) return value.join(",");
    if (f.kind === "z") return typeof value === "string" ? value : value < 0 ? "-1" : sized(value, how);
    if (f.kind === "p") return value.toFixed(2);
    if (f.kind === "t") return stamp(value);
    return String(value);
  }

  /* ---------------------------------------------------------------- -S: which rows are shown */
  const COMPARE = ["=~", "!~", "=", "!=", ">=", ">", "<=", "<", "since", "after", "until", "before"];
  const LOGIC = { "&&": "and", ",": "and", "||": "or", "#": "or", "(": "(", ")": ")" };
  const ENDS = /^(&&|,|\|\||#|\))/;
  /** The text of -S → (row) => boolean; null: it said what is wrong */
  function selection(run, text, kind) {
    const { h } = run;
    let at = 0;
    const rest = () => text.slice(at).replace(/^\s+/, "");
    const skip = () => (at = text.length - rest().length);
    const wrong = (why, from, help = "") => {
      run.ctx.err(help);
      if (why) run.no(why);
      run.no(`Selection syntax error at '${from}'.`);
      run.no("Use 'help' for selection to get more help.");
      throw wrong;
    };
    const op = (list) => {
      skip();
      const hit = list.find((x) => text.startsWith(x, at));
      if (hit) at += hit.length;
      return hit;
    };
    /** A value: in quotes, or up to the next logical operator */
    const word = () => {
      skip();
      const q = text[at];
      if (q === "'" || q === '"') {
        const end = text.indexOf(q, at + 1);
        if (end < 0) {
          run.no("Missing end quote.");
          return null;
        }
        const got = text.slice(at + 1, end);
        at = end + 1;
        return got;
      }
      const from = at;
      while (at < text.length && !ENDS.test(text.slice(at))) at++;
      return text.slice(from, at).trimEnd();
    };
    const single = () => {
      skip();
      const from = rest();
      const m = /^\w+/.exec(from);
      if (!m) return wrong("Expecting field name", from);
      const f = fieldBy(h, m[0], kind);
      if (!f) return wrong(`Unrecognised selection field: ${m[0]}`, from, fieldList(h, true));
      at += m[0].length;
      const cmp = op(COMPARE);
      if (!cmp) return wrong(`Unrecognised comparison operator: ${text.slice(at)}`, from, IG.lvmHelp.selection);
      const what = `selection field ${f.id}`;
      const than = /[<>]|since|after|until|before/.test(cmp);
      const more = /^(>|>=|since|after)$/.test(cmp);
      const or = /^(>=|<=|since|until)$/.test(cmp);
      const value = (x) => valueOf(f, x);
      if (/~/.test(cmp)) {
        if (!/^[sl]$/.test(f.kind))
          return wrong(`Operator can be used only with string fields: ${from}`, from, IG.lvmHelp.selection);
        const typed = word();
        let re = null;
        try {
          re = typed === null ? null : new RegExp(typed);
        } catch {
          /* told below */
        }
        if (!re) return wrong(`Failed to parse regex value for ${what}.`, from);
        const hit = (x) => [].concat(value(x) ?? "").some((v) => re.test(v));
        return cmp === "=~" ? hit : (x) => !hit(x);
      }
      if (than && /^[slb]$/.test(f.kind))
        return wrong(`Operator can be used only with number, size, time or percent fields: ${from}`, from, IG.lvmHelp.selection); // prettier-ignore
      const test = (get, want) =>
        !than
          ? (x) => (get(x) === want) === (cmp === "=")
          : (x) => {
              const v = get(x);
              return typeof v === "number" && ((more ? v > want : v < want) || (or && v === want));
            };
      if (f.kind === "t") {
        const typed = word();
        const t = /^\d{4}(-\d\d)?$/.test(typed || "") ? `${typed}-01-01`.slice(0, 10) : typed;
        const when = t ? IG.parseDate(t, L.now(h)) : null;
        if (when === null || when === undefined || Number.isNaN(when)) {
          run.no(`Unrecognized string in date/time specification at "${typed}".`);
          return wrong(`Failed to parse time value for ${what}.`, from);
        }
        return test((x) => Math.floor((value(x) || 0) / 1000) * 1000, when);
      }
      if (/^[nzpb]$/.test(f.kind)) {
        skip();
        const typed = text.slice(at);
        const quoted = /^(['"])(.*?)\1/.exec(typed);
        const m2 = quoted || /^([a-z][\w -]*?)(?=\s*(?:&&|,|\|\||#|\)|$))/i.exec(typed);
        if (m2) {
          // names of values: open, used, unknown, auto …
          at += m2[0].length;
          const name = (quoted ? m2[2] : m2[1]).trim();
          const mine = [WORD[f.id], ...(WORD[f.id] || "").split(" ")];
          if (f.kind === "b" && (name === "" || mine.includes(name))) return test((x) => !!value(x), name !== "");
          if (/^(unknown|undefined|undef)$/.test(name)) return test((x) => value(x) === null || value(x) === -1, true);
          if (name === "auto") return test((x) => value(x) === "auto", true);
          if (!quoted || !/^\d/.test(name)) return wrong(`Failed to parse numeric value for ${what}.`, from);
        }
        const digits = quoted ? quoted[2] : typed;
        const m3 = f.kind === "z" ? /^(\d+\.?\d*|\.\d+)([a-zA-Z]?)/.exec(digits) : f.kind === "p" ? /^(\d+\.?\d*)%?/.exec(digits) : /^-?\d+/.exec(digits); // prettier-ignore
        if (!m3) return wrong(`Failed to parse numeric value for ${what}.`, from);
        if (!quoted) at += m3[0].length;
        if (f.kind === "z") {
          const letter = (m3[2] || "m").toLowerCase();
          const i = "bkmgtpe".indexOf(letter);
          if (i < 0 && letter !== "s") at -= m3[2].length;
          return test(value, Math.round(Number(m3[1]) * (letter === "s" ? 512 : i < 0 ? MiB : 1024 ** i)));
        }
        if (f.kind === "p")
          return test((x) => (value(x) === null ? null : Math.round(value(x) * 100)), Number(m3[1]) * 100);
        return test((x) => (f.kind === "b" ? Number(!!value(x)) : value(x)), Number(m3[0]));
      }
      // strings and lists of strings: [a,b] all of them, {a,b} at least these, and with || one of them
      skip();
      const open = f.kind === "l" && /^[[{]/.test(text.slice(at)) ? text[at] : "";
      if (open) {
        const end = text.indexOf(open === "[" ? "]" : "}", at);
        if (end < 0) return wrong(`Failed to parse string list value for ${what}.`, from);
        const inner = text.slice(at + 1, end);
        at = end + 1;
        const any = /\|\||#/.test(inner);
        const words = inner.split(/&&|,|\|\||#/).map((w) => w.trim().replace(/^(['"])(.*)\1$/, "$2")).filter(Boolean); // prettier-ignore
        const hit = (x) => {
          const own = value(x) || [];
          if (any) return words.some((w) => own.includes(w));
          return words.every((w) => own.includes(w)) && (open === "{" || own.length === words.length);
        };
        return (x) => hit(x) === (cmp === "=");
      }
      const typed = word();
      if (typed === null) return wrong(`Failed to parse string value for ${what}.`, from);
      const want = f.kind === "s" && typed === "undefined" ? "" : typed;
      return (x) => [].concat(value(x) ?? "").some((v) => v === want) === (cmp === "=");
    };
    const unit = () => {
      skip();
      const not = text[at] === "!" && /^!\s*\(/.test(text.slice(at));
      if (not) at++;
      skip();
      if (text[at] !== "(") return single();
      at++;
      const inner = either();
      skip();
      if (text[at] !== ")") {
        run.no(`Syntax error: right parenthesis expected at '${text.slice(at)}'`);
        throw wrong;
      }
      at++;
      return not ? (x) => !inner(x) : inner;
    };
    const chain = (part, kind, join) => () => {
      let left = part();
      for (;;) {
        const hit = Object.keys(LOGIC).find((o) => LOGIC[o] === kind && rest().startsWith(o));
        if (!hit) return left;
        skip();
        at += hit.length;
        const [a, b] = [left, part()];
        left = join(a, b);
      }
    };
    const both = chain(unit, "and", (a, b) => (x) => a(x) && b(x));
    const either = chain(both, "or", (a, b) => (x) => a(x) || b(x));
    if (!text.trim()) return () => true;
    try {
      const test = either();
      if (rest()) wrong("Expecting logical operator", rest());
      return test;
    } catch (e) {
      if (e !== wrong) throw e;
      return null;
    }
  }
  /** Does a VG, an LV or a PV fit the -S of a command that changes something? A wrong -S fits nothing. */
  L.fits = function (run, kind, { vg = "", lv = null, p = null }) {
    if (run.select === undefined) {
      const texts = run.v.S || [];
      const tests = texts.map((t) => selection(run, t));
      run.select = tests.includes(null) ? null : (x) => tests.every((t) => t(x));
    }
    if (!run.select) return false;
    const { h, s } = run;
    const g = s.vgs[vg] || null;
    return run.select(row(h, { vg, g, lv, pv: p ? pvRow(h, vg, p) : null }));
  };

  /* ---------------------------------------------------------------- rows */
  /** A PV with its numbers: { dev, uuid, mib, devMib, total, used, free, taken, gaps } */
  function pvRow(h, vg, p) {
    const info = vg ? vgInfo(h, vg) : null;
    const x = info && info.pvs.find((y) => y.p.uuid === p.uuid);
    const dev = x ? x.dev : p.dev;
    const v = vols(h).find((y) => y.dev === dev);
    return { ...p, ...(x || {}), dev, devMib: v ? v.mib : p.mib };
  }
  function row(h, { vg = "", g = null, lv = null, seg = null, pv = null, ps = null }) {
    return { h, vg, g, info: g ? vgInfo(h, vg) : null, lv, seg, pv, ps };
  }
  const segments = (lv) => {
    let le = 0;
    return lv.seg.map((x) => {
      const y = { ...x, le };
      le += x.n;
      return y;
    });
  };
  const lvRows = (h, vg, g, lv, kind) =>
    kind === "seg" ? segments(lv).map((seg) => row(h, { vg, g, lv, seg })) : [row(h, { vg, g, lv })];
  function pvRows(h, vg, p, kind) {
    const g = vg ? K.st(h).vgs[vg] : null;
    const pv = pvRow(h, vg, p);
    if (kind !== "pvseg") return [row(h, { vg, g, pv })];
    const all = g
      ? [...pv.taken.map((t) => ({ pe: t.pe, n: t.n, lv: t.lv, le: t.le })), ...pv.gaps].sort((a, b) => a.pe - b.pe)
      : [{ pe: 0, n: 0 }];
    return all.map((x) =>
      row(h, {
        vg,
        g,
        pv,
        ps: x,
        lv: x.lv || null,
        seg: { pv: x.lv ? p.uuid : null, pe: x.pe, n: x.n, le: x.le || 0 },
      }),
    );
  }
  /** Every PV that can be seen, [VG, record] */
  const allPvs = (h) => {
    const s = K.st(h);
    const names = L.groups(h);
    const orphans = Object.keys(s.pvs).filter((d) => !names.includes(s.pvs[d].vg) && !L.hidden(h, d));
    return [
      ...L.scanned(h).flatMap((vg) => s.vgs[vg].pvs.map((p) => [vg, p])),
      ...L.devices(h)
        .filter((d) => orphans.includes(d))
        .map((d) => ["", { ...s.pvs[d], dev: d }]),
    ];
  };

  /* ---------------------------------------------------------------- pvs, vgs, lvs */
  const COLUMNS = {
    lv: ["lv_name,vg_name,lv_attr,lv_size,pool_lv,origin,data_percent,metadata_percent,move_pv,mirror_log,copy_percent,convert_lv", "lv_name,vg_name,seg_count,lv_attr,lv_size,lv_major,lv_minor,lv_kernel_major,lv_kernel_minor,pool_lv,origin,data_percent,metadata_percent,move_pv,copy_percent,mirror_log,convert_lv,lv_uuid,lv_profile", "vg_name,lv_name"], // prettier-ignore
    vg: ["vg_name,pv_count,lv_count,snap_count,vg_attr,vg_size,vg_free", "vg_name,vg_attr,vg_extent_size,pv_count,lv_count,snap_count,vg_size,vg_free,vg_uuid,vg_profile", "vg_name"], // prettier-ignore
    pv: ["pv_name,vg_name,pv_fmt,pv_attr,pv_size,pv_free", "pv_name,vg_name,pv_fmt,pv_attr,pv_size,pv_free,dev_size,pv_uuid", "pv_name"], // prettier-ignore
    seg: ["lv_name,vg_name,lv_attr,stripes,segtype,seg_size", "lv_name,vg_name,lv_attr,seg_start,seg_size,stripes,segtype,stripesize,chunksize", "vg_name,lv_name,seg_start"], // prettier-ignore
    pvseg: ["pv_name,vg_name,pv_fmt,pv_attr,pv_size,pv_free,pvseg_start,pvseg_size", "pv_name,vg_name,pv_fmt,pv_attr,pv_size,pv_free,pvseg_start,pvseg_size,lv_name,seg_start_pe,segtype,seg_pe_ranges", "pv_name,pvseg_start"], // prettier-ignore
  };
  const items = (text) => text.split(",").map((x) => x.trim()).filter(Boolean); // prettier-ignore
  const LV = /^(lv|info|status|both)$/;
  const PV = /^(pv|label)$/;

  /** Reads -o: the fields to show, or null when one is not known (or help was asked: run.code stays 0) */
  function columns(run, kind) {
    const { h, f, v } = run;
    let ids = items(COLUMNS[kind][f.v ? 1 : 0]);
    for (const text of v.o || []) {
      const sign = /^[+-]/.test(text) ? text[0] : "";
      const list = items(sign ? text.slice(1) : text);
      if (sign === "+") ids.push(...list);
      else if (sign === "-") {
        const gone = list.map((x) => fieldBy(h, x, kind)).filter(Boolean);
        ids = ids.filter((x) => !gone.includes(fieldBy(h, x, kind)));
      } else ids = list;
    }
    if (ids.some((x) => x === "help" || x === "?")) {
      run.ctx.err(fieldList(h, false));
      return null;
    }
    const all = fieldsOf(h);
    const out = [];
    for (const id of ids) {
      const group = /^(\w+_)all$/.exec(id);
      const got = id === "all" ? all : group && all.some((x) => x.prefix === group[1]) ? all.filter((x) => x.prefix === group[1]) : [fieldBy(h, id, kind)]; // prettier-ignore
      if (!got[0]) {
        run.ctx.err(fieldList(h, false));
        return run.no(`Unrecognised field: ${id}`);
      }
      out.push(...got.filter((x) => id !== "all" || !/^(seg|pvseg|label|pv)$/.test(x.sect) || kind !== "lv"));
    }
    return out;
  }
  /** Which rows the fields ask for: one per VG, LV, PV, or piece of them */
  function rowsFor(run, kind, fields) {
    const has = (re) => fields.some((f) => re.test(f.sect));
    const lv = has(LV) || kind === "lv" || kind === "seg" || has(/^seg$/);
    const pv = has(PV) || kind === "pv" || kind === "pvseg" || has(/^pvseg$/);
    if (lv && pv && !/^pvs(can|display)?$/.test(run.name))
      return run.no(`Can't report LV and PV fields at the same time in report type "${kind}".`);
    if (kind === "pvseg" || has(/^pvseg$/) || (pv && lv)) return "pvseg";
    if (pv) return "pv";
    if (kind === "seg" || has(/^seg$/)) return "seg";
    return lv ? "lv" : "vg";
  }
  /** --units: h, r, g, 4m … → { unit, factor }, or null */
  function unitOf(text = "r") {
    const m = /^(\d*)([rRhHbBsSkKmMgGtTpPeE])$/.exec(text);
    if (!m) return null;
    return m[1] ? { unit: "U", factor: Number(m[1]) * (/[bB]/.test(m[2]) ? 1 : /[sS]/.test(m[2]) ? 512 : (/[A-Z]/.test(m[2]) ? 1000 : 1024) ** ("KMGTPE".indexOf(m[2].toUpperCase()) + 1)) } : { unit: m[2] }; // prettier-ignore
  }

  /** Prints the rows as the options say. */
  function show(run, kind, rows, fields) {
    const { h, f, v, ctx } = run;
    const how = { ...unitOf(f.units), suffix: !f.nosuffix, binary: !!f.binary };
    // -S leaves rows out, -O orders them
    for (const text of v.S || []) {
      if (text.trim() === "help") return void ctx.err(fieldList(h, true) + IG.lvmHelp.selection);
      const test = selection(run, text, kind);
      if (!test) return;
      rows = rows.filter(test);
    }
    const keys = [];
    for (const text of f.O === undefined ? [COLUMNS[kind][2]] : v.O)
      for (const id of items(text)) {
        const field = fieldBy(h, id.replace(/^[+-]/, ""), kind);
        if (!field) {
          ctx.err(fieldList(h, false));
          return void run.no(`dm_report: Unrecognised field: ${id.replace(/^[+-]/, "")}`);
        }
        keys.push([field, id[0] === "-" ? -1 : 1]);
      }
    const rank = (a, b) => {
      for (const [field, way] of keys) {
        const [x, y] = [a, b].map((r) => (field.id === "lv_name" && r.lv ? r.lv.name : valueOf(field, r)));
        const [p, q] = [x, y].map((z) => (Array.isArray(z) ? z.join() : z === null ? (typeof (x ?? y) === "number" ? -1 : "") : z)); // prettier-ignore
        if (p !== q) return (p < q ? -1 : 1) * way;
      }
      return 0;
    };
    rows = rows.map((r, i) => [r, i]).sort((a, b) => rank(a[0], b[0]) || a[1] - b[1]).map(([r]) => r); // prettier-ignore
    const table = rows.map((r) => fields.map((field) => textOf(field, valueOf(field, r), how)));
    const json = f.reportformat && f.reportformat !== "basic";
    if (json) return void ctx.out(asJson(run, kind, rows, fields, table));
    if (!table.length) return;
    const full = /^(full|2)$/.test(f.headings || "");
    const heads = fields.map((x) => (full ? x.id : x.head));
    const right = fields.map((x) => /^[nzb]$/.test(x.kind));
    const marked = !!f.nameprefixes;
    const aligned = !f.rows && (f.aligned || (f.separator === undefined && !marked));
    const mark = (cell, i) => (marked ? `LVM2_${fields[i].id.toUpperCase()}=${f.unquoted ? cell : `'${cell}'`}` : cell);
    const width = fields.map((x, i) => Math.max(x.width || heads[i].length, ...table.map((r) => r[i].length)));
    const pad = (cell, i, r) => (!aligned ? cell : r ? cell.padStart(width[i]) : cell.padEnd(width[i]));
    const sep = f.separator === undefined ? " " : f.separator;
    const top = !f.noheadings && !/^(none|0)$/.test(f.headings || "");
    if (f.rows) {
      ctx.out(fields.map((x, i) => `  ${[...(top ? [heads[i]] : []), ...table.map((r) => mark(r[i], i))].join(sep)}\n`).join("")); // prettier-ignore
      return;
    }
    let out = top ? `  ${heads.map((x, i) => pad(aligned ? x.slice(0, width[i]) : x, i, false)).join(sep)}\n` : ""; // a long heading is cut

    for (const r of table) out += `  ${r.map((cell, i) => mark(pad(cell, i, right[i]), i)).join(sep)}\n`;
    ctx.out(out);
  }
  function asJson(run, kind, rows, fields, table) {
    const std = run.f.reportformat === "json_std";
    const quote = (s) => `"${s.replace(/"/g, '\\"')}"`;
    const cell = (field, text, r) => {
      if (!std) return quote(text);
      if (field.kind === "l") return `[${(valueOf(field, r) || []).map(quote).join(",")}]`;
      return field.kind === "n" ? (text === "" ? "null" : text) : quote(text);
    };
    const lines = table.map((r, i) => `{${fields.map((x, j) => `"${x.id}":${cell(x, r[j], rows[i])}`).join(", ")}}`);
    const pad = " ".repeat(18);
    const body = lines.length ? `${lines.map((l) => pad + l).join(",\n")}\n` : "";
    const log = run.rhel ? `      ,\n      "log": [\n      ]\n` : "";
    const name = { pvseg: "pvseg", seg: "seg" }[kind] || kind;
    return `  {\n      "report": [\n          {\n              "${name}": [\n${body}              ]\n          }\n      ]\n${log}  }\n`;
  }

  /** pvs, vgs, lvs, and pvdisplay -C … */
  function* report(run, base) {
    const { h, f, pos, s } = run;
    let kind = f.segments ? { lv: "seg", pv: "pvseg" }[base] || base : base;
    if (f.units !== undefined && !unitOf(f.units)) return void run.usage("Invalid units specification");
    const fields = columns(run, kind);
    if (!fields) return;
    const want = rowsFor(run, kind, fields);
    if (!want) return;
    if (!pos.length) L.tellMissing(run, L.scanned(h));
    const rows = [];
    if (base === "pv") {
      // errors about VGs come first, then the PVs in their order
      const tags = pos.filter((a) => a[0] === "@").map((a) => a.slice(1));
      const args = pos.filter((a) => a[0] !== "@");
      const late = [];
      const named = args.length ? L.known(run, args, late) : [];
      const all = allPvs(h);
      const mine = (vg, p) => tags.some((t) => (p.tags || []).includes(t) || (vg && s.vgs[vg].tags.includes(t)));
      for (const [vg, p] of all)
        if (!pos.length || named.some((x) => x.label.uuid === p.uuid) || mine(vg, p))
          rows.push(...pvRows(h, vg, p, want));
      for (const dev of late) run.no(`Failed to find physical volume "${dev}".`);
      if (f.a && !pos.length)
        for (const dev of plainDevices(h))
          rows.push(
            row(h, { pv: { dev, devMib: 0, mib: 0, uuid: "" }, ps: want === "pvseg" ? { pe: 0, n: 0 } : null }),
          );
    } else if (base === "vg") {
      for (const vg of L.picked(run, pos)) {
        const g = L.group(run, vg, { lost: true, exported: true });
        if (!g) continue;
        if (want === "vg") rows.push(row(h, { vg, g }));
        else if (/^pv/.test(want)) rows.push(...g.pvs.flatMap((p) => pvRows(h, vg, p, want)));
        else rows.push(...seen(g).flatMap((lv) => lvRows(h, vg, g, lv, want)));
      }
    } else {
      yield* L.each(
        run,
        pos,
        function (vg, g, lv) {
          rows.push(...lvRows(h, vg, g, lv, want));
        },
        { lost: true, reads: true, hidden: !!f.a, rows: true },
      );
    }
    if (run.v.S) kind = f.segments ? kind : base;
    show(run, kind, rows, fields);
  }
  /** Block devices that carry no PV, for pvs -a: RHEL's list of devices hides them */
  const plainDevices = (h) =>
    h.os === "rhel" ? [] : [...K.rootParts(h).map((x) => x.dev), ...vols(h).filter((v) => v.kind !== "lvm" && v.o.fs && !K.st(h).pvs[v.dev]).map((v) => v.dev)]; // prettier-ignore
  for (const [name, base] of [
    ["pvs", "pv"],
    ["vgs", "vg"],
    ["lvs", "lv"],
  ])
    // prettier-ignore
    define(name, (run) => report(run, base), { changes: false });

  /* ---------------------------------------------------------------- pvdisplay, vgdisplay, lvdisplay */
  const blank = (run) => run.print(" ");
  function pvFull(run, vg, p, x) {
    const { h } = run;
    const g = vg ? run.s.vgs[vg] : null;
    const v = pvRow(h, vg, p);
    if (!g) run.say(`"${v.dev}" is a new physical volume of "${long(v.mib)}"`);
    if (run.f.c)
      return run.print([v.dev || "[unknown]", vg, v.mib * 2048, -1, g ? 8 : 0, g ? 8 : 0, -1, g ? g.pe * KiB : 0, x.total, x.free, x.used, p.uuid].join(":")); // prettier-ignore
    const data = g ? x.total * g.pe : 0;
    const size = g ? Math.max(v.mib, data + 1) : v.mib;
    run.print(`--- ${g ? "" : "NEW "}Physical volume ---`);
    run.print(`PV Name               ${v.dev || "[unknown]"}`);
    run.print(`VG Name               ${vg}${g && g.exported ? " (exported)" : ""}`);
    run.print(`PV Size               ${long(size)}${data ? ` / not usable ${long(v.mib > data + 1 ? v.mib - data : size - v.mib)}` : ""}`); // prettier-ignore
    run.print(`Allocatable           ${g && x.total && !p.fixed ? `yes ${x.free ? "" : "(but full)"}` : "NO"}`);
    run.print(`PE Size               ${long(g ? g.pe : 0)}`);
    run.print(`Total PE              ${x.total}`);
    run.print(`Free PE               ${x.free}`);
    run.print(`Allocated PE          ${x.used}`);
    run.print(`PV UUID               ${p.uuid}`);
    blank(run);
    if (!run.f.m) return;
    if (g) run.print("--- Physical Segments ---");
    for (const t of g ? [...x.taken, ...x.gaps].sort((a, b) => a.pe - b.pe) : []) {
      run.print(`Physical extent ${t.pe} to ${t.pe + t.n - 1}:`);
      if (!t.lv) run.print("  FREE");
      else {
        run.print(`  Logical volume\t/dev/${vg}/${t.lv.name}`);
        run.print(`  Logical extents\t${t.le} to ${t.le + t.n - 1}`);
      }
    }
    blank(run);
  }
  define(
    "pvdisplay",
    function* (run) {
      const { h, f, pos, s } = run;
      if (f.C) return void (yield* report(run, "pv"));
      if (!pos.length) L.tellMissing(run, L.scanned(h));
      const tags = pos.filter((a) => a[0] === "@").map((a) => a.slice(1));
      const late = [];
      const named = L.known(run, pos.filter((a) => a[0] !== "@"), late); // prettier-ignore
      for (const [vg, p] of allPvs(h)) {
        if (pos.length && !named.some((x) => x.label.uuid === p.uuid) && !tags.some((t) => (p.tags || []).includes(t) || (vg && s.vgs[vg].tags.includes(t)))) continue; // prettier-ignore
        if (run.v.S && !L.fits(run, "pv", { vg, p })) continue;
        const x = pvRow(h, vg, p);
        const g = vg ? s.vgs[vg] : null;
        if (f.s) run.print(`Device "${x.dev || "[unknown]"}" has a capacity of ${long(g ? x.free * g.pe : x.mib)}`);
        else pvFull(run, vg, p, g ? x : { total: 0, free: 0, used: 0, taken: [], gaps: [] });
      }
      for (const dev of late) run.no(`Failed to find physical volume "${dev}".`);
    },
    { changes: false },
  );

  function lvFull(run, vg, g, lv) {
    const { h, f } = run;
    const top = originOf(g, lv);
    const snaps = snapshotsOf(g, lv);
    const ahead = lv.ahead && /\d/.test(lv.ahead) ? Number(lv.ahead) : null;
    if (f.c) {
      const at = lv.off ? [-1, -1] : [253, lv.dm];
      return run.print([`/dev/${vg}/${lv.name}`, vg, lv.ro ? 1 : 3, lv.off ? 0 : 1, -1, lv.mount || lv.swapOn ? 1 : 0, lv.mib * 2048, extents(lv), -1, lv.alloc === "contiguous" ? 2 : 0, ahead ?? -1, ...at].join(":")); // prettier-ignore
    }
    const used = top && !lv.off ? L.usedBy(h, vg, g, lv) : null;
    const works = used !== null && used < 100;
    run.print("--- Logical volume ---");
    if (lv.merging) run.print(`Internal LV Name       ${lv.name}`);
    else {
      run.print(`LV Path                /dev/${vg}/${lv.name}`);
      run.print(`LV Name                ${lv.name}`);
    }
    run.print(`VG Name                ${vg}`);
    run.print(`LV UUID                ${lv.lvid}`);
    run.print(`LV Write Access        ${lv.ro ? "read only" : "read/write"}`);
    run.print(`LV Creation host, time ${lv.host}, ${stamp(lv.created)}`);
    if (snaps.length) {
      run.print("LV snapshot status     source of");
      for (const x of snaps)
        run.print(
          `                       ${x.name} [${!x.off && L.usedBy(h, vg, g, x) < 100 ? "active" : "INACTIVE"}]`,
        );
    } else if (top) run.print(`LV snapshot status     ${works ? "active" : "INACTIVE"} destination for ${top.name}`);
    const lost = run.rhel && partial(h, g, lv) ? " (partial)" : "";
    run.print(`LV Status              ${lv.suspended ? "suspended" : `${lv.off ? "NOT " : ""}available${lost}`}`);
    if (!lv.off) run.print(`# open                 ${lv.mount || lv.swapOn ? 1 : 0}`);
    run.print(`LV Size                ${long((top || lv).mib)}`);
    run.print(`Current LE             ${extents(top || lv)}`);
    if (top) {
      run.print(`COW-table size         ${long(lv.mib)}`);
      run.print(`COW-table LE           ${extents(lv)}`);
      if (works) run.print(`Allocated to snapshot  ${used.toFixed(2)}%`);
      run.print("Snapshot chunk size    4.00 KiB");
    }
    run.print(`Segments               ${lv.seg.length}`);
    run.print(`Allocation             ${lv.alloc || "inherit"}`);
    run.print(`Read ahead sectors     ${ahead ?? (lv.ahead === "none" ? 0 : "auto")}`);
    if (!lv.off && ahead === null) run.print(`- currently set to     ${lv.ahead === "none" ? 0 : 256}`);
    if (lv.minor) {
      run.print("Persistent major       253");
      run.print(`Persistent minor       ${lv.minor}`);
    }
    if (!lv.off) run.print(`Block device           253:${lv.dm}`);
    blank(run);
    if (!f.m) return;
    run.print("--- Segments ---");
    for (const x of segments(lv)) {
      const dev = seat(
        h,
        g.pvs.find((p) => p.uuid === x.pv),
      );
      run.print(
        `${x.n > 1 ? "Logical extents" : "Logical extent"} ${x.n > 1 ? `${x.le} to ${x.le + x.n - 1}` : x.le}:`,
      );
      run.print("  Type\t\tlinear");
      run.print(`  Physical volume\t${dev || "[unknown]"}`);
      run.print(`  Physical extents\t${x.pe} to ${x.pe + x.n - 1}`);
      blank(run);
    }
    blank(run);
  }
  define(
    "lvdisplay",
    function* (run) {
      if (run.f.C) return void (yield* report(run, "lv"));
      if (!run.pos.length) L.tellMissing(run, L.scanned(run.h));
      yield* L.each(
        run,
        run.pos,
        function (vg, g, lv) {
          lvFull(run, vg, g, lv);
        },
        { lost: true, reads: true, hidden: !!run.f.a },
      );
    },
    { changes: false },
  );

  define(
    "vgdisplay",
    function* (run) {
      const { h, f, pos } = run;
      if (f.C) return void (yield* report(run, "vg"));
      if (f.c && f.s) return void run.usage("Option -c is not allowed with option -s");
      for (const vg of L.picked(run, pos)) {
        const g = L.group(run, vg, { lost: true, exported: true });
        if (!g) continue;
        const info = vgInfo(h, vg);
        const size = (n) => long(n * g.pe);
        const here = g.pvs.filter((p) => seat(h, p)).length;
        const open = g.lvs.filter((lv) => lv.mount || lv.swapOn).length;
        if (g.exported) run.warn(`WARNING: volume group "${vg}" is exported`);
        if (f.c) {
          const state = 772 + (g.fixed ? -4 : 0) + (g.exported ? 2 : 0);
          run.print([vg, "r/w", state, -1, g.maxLv, seen(g).length, open, -1, g.maxPv, g.pvs.length, here, info.total * g.pe * KiB, g.pe * KiB, info.total, info.used, info.free, g.uuid].join(":")); // prettier-ignore
          continue;
        }
        if (f.s) {
          run.print(
            `"${vg}" ${size(info.total).padEnd(9)} [${size(info.used).padEnd(9)} used / ${size(info.free)} free]`,
          );
          continue;
        }
        run.print("--- Volume group ---");
        run.print(`VG Name               ${vg}`);
        run.print("System ID             ");
        run.print("Format                lvm2");
        run.print(`Metadata Areas        ${here}`);
        run.print(`Metadata Sequence No  ${g.seq}`);
        run.print("VG Access             read/write");
        run.print(`VG Status             ${g.exported ? "exported/" : ""}${g.fixed ? "NOT " : ""}resizable`);
        run.print(`MAX LV                ${g.maxLv}`);
        run.print(`Cur LV                ${seen(g).length}`);
        run.print(`Open LV               ${open}`);
        run.print(`Max PV                ${g.maxPv}`);
        run.print(`Cur PV                ${g.pvs.length}`);
        run.print(`Act PV                ${here}`);
        run.print(`VG Size               ${size(info.total)}`);
        run.print(`PE Size               ${long(g.pe)}`);
        run.print(`Total PE              ${info.total}`);
        run.print(`Alloc PE / Size       ${info.used} / ${size(info.used)}`);
        run.print(`Free  PE / Size       ${info.free} / ${size(info.free)}`);
        run.print(`VG UUID               ${g.uuid}`);
        blank(run);
        if (!f.v) continue;
        for (const lv of seen(g)) lvFull(run, vg, g, lv);
        run.print("--- Physical volumes ---");
        for (const x of info.pvs) {
          run.print(`PV Name               ${x.dev || "[unknown]"}     `);
          run.print(`PV UUID               ${x.p.uuid}`);
          run.print(`PV Status             ${x.p.fixed ? "NOT " : ""}allocatable`);
          run.print(`Total PE / Free PE    ${x.total} / ${x.free}`);
          blank(run);
        }
      }
    },
    { changes: false },
  );

  /* ---------------------------------------------------------------- pvscan, vgscan, lvscan, lvmdiskscan */
  define(
    "pvscan",
    function (run) {
      const { h, f, s, pos } = run;
      if (f.cache !== undefined || pos.length) return void cached(run);
      if (f.n) run.warn("WARNING: only considering physical volumes in no volume group");
      if (f.e) run.warn("WARNING: only considering physical volumes of exported volume group(s)");
      L.tellMissing(run, L.scanned(h));
      const list = allPvs(h).filter(([vg]) => (!f.e || (vg && s.vgs[vg].exported)) && (!f.n || !vg));
      if (!list.length) return void run.say("No matching physical volumes found");
      const all = allPvs(h);
      // Ubuntu's version counts the name of the group for free PVs, "#orphans_lvm2"
      const names = [...new Set(all.map(([vg]) => vg)), ...(run.rhel ? [] : ["#orphans_lvm2"])];
      const wide = 2 + Math.max(8, ...all.map(([, p]) => (seat2(h, p) || "").length));
      const wideVg = 2 + Math.max(...names.map((n) => n.length));
      const pad = wide + (f.u ? 50 : 0);
      const totals = { all: 0, fresh: 0, n: 0 };
      for (const [vg, p] of list) {
        const x = pvRow(h, vg, p);
        const g = vg ? s.vgs[vg] : null;
        const dev = x.dev || "[unknown]";
        const mib = g ? x.total * g.pe : x.mib;
        totals.all += mib;
        if (!g) ((totals.fresh += mib), totals.n++);
        const name = (f.u ? `${dev.padEnd(wide - 2)} with UUID ${p.uuid}` : dev).padEnd(pad);
        if (f.s) run.say(dev);
        else if (!g) run.say(`PV ${name}    ${" ".padEnd(wideVg)} lvm2 [${long(mib)}]`);
        else if (g.exported)
          run.say(`PV ${name}  is in exported VG ${vg} [${long(mib)} / ${long(x.free * g.pe)} free]`);
        else run.say(`PV ${name} VG ${vg.padEnd(wideVg)} lvm2 [${long(mib)} / ${long(x.free * g.pe)} free]`);
      }
      run.say(`Total: ${list.length} [${long(totals.all)}] / in use: ${list.length - totals.n} [${long(totals.all - totals.fresh)}] / in no VG: ${totals.n} [${long(totals.fresh)}]`); // prettier-ignore
    },
    { changes: false },
  );
  const seat2 = (h, p) => (K.st(h).pvs[p.dev] && K.st(h).pvs[p.dev].uuid === p.uuid ? p.dev : seat(h, p));
  /** pvscan --cache [-aay] [devices]: what udev runs when a disk appears */
  function cached(run) {
    const { h, f, s, pos } = run;
    for (const text of pos) {
      const label = s.pvs[text];
      if (!label && !vols(h).some((v) => v.dev === text)) run.no(`Device ${text} not found.`);
      else if (label) run.say(`pvscan[${1000 + (Math.floor(L.now(h) / 1000) % 30000)}] PV ${text} ${label.vg ? `online, VG ${label.vg} is complete.` : "ignore no VG."}`); // prettier-ignore
    }
    if (!f.a) return;
    for (const vg of L.scanned(h)) {
      const g = s.vgs[vg];
      if (g.exported) continue;
      for (const lv of g.lvs) if (lv.off && !lv.skip && !partial(h, g, lv)) L.start(h, g, lv);
    }
  }
  define(
    "vgscan",
    function (run) {
      const { h, s, f } = run;
      if (f.mknodes) K.nodes(h);
      const names = L.scanned(h);
      L.tellMissing(run, names);
      for (const vg of names)
        run.say(`Found ${s.vgs[vg].exported ? "exported " : ""}volume group "${vg}" using metadata type lvm2`);
    },
    { changes: false },
  );
  define(
    "lvscan",
    function* (run) {
      const { h } = run;
      L.tellMissing(run, L.scanned(h));
      yield* L.each(
        run,
        [],
        function (vg, g, lv) {
          const kind = lv.of ? "Snapshot" : snapshotsOf(g, lv).length ? "Original" : "        ";
          const works = !lv.off && !(lv.of && L.usedBy(h, vg, g, lv) >= 100);
          run.say(`${works ? "ACTIVE   " : "inactive "}${kind} '/dev/${vg}/${lv.name}' [${long((originOf(g, lv) || lv).mib)}] ${lv.alloc || "inherit"}`); // prettier-ignore
        },
        { lost: true, reads: true, hidden: !!run.f.a },
      );
    },
    { changes: false },
  );
  define(
    "lvmdiskscan",
    function (run) {
      const { h, f, s } = run;
      const list = L.listedDevices(h);
      if (f.l) run.warn("WARNING: only considering LVM devices");
      const own = K.rootParts(h).map((x) => ({ ...x, part: true }));
      const rest = vols(h)
        .filter((v) => v.kind !== "lvm" && !(v.kind === "disk" && v.o.parts.length))
        .map((v) => ({ dev: v.dev, mib: v.mib, part: v.kind !== "disk" }));
      const running = run.rhel ? [] : vols(h).filter((v) => v.kind === "lvm").map((v) => ({ dev: v.dev, mib: v.mib, part: false, lv: true })); // prettier-ignore
      const all = [...running, ...own, ...rest].filter((x) => !list || list.some((y) => y.dev === x.dev));
      const is = (x) => !!s.pvs[x.dev];
      const wide = Math.max(...all.map((x) => x.dev.length), 0);
      for (const x of all)
        if (!f.l || is(x)) run.print(`${x.dev.padEnd(wide)} [${long(x.mib).padStart(15)}] ${is(x) ? "LVM physical volume" : ""}`); // prettier-ignore
      const count = (n, text) => run.print(`${n} ${text}${n === 1 ? "" : "s"}`);
      const [disks, parts] = [all.filter((x) => !x.part), all.filter((x) => x.part)];
      const pvs = (l) => l.filter(is).length;
      if (!f.l) {
        count(disks.length - pvs(disks), "disk");
        count(parts.length - pvs(parts), "partition");
      }
      run.print(`${pvs(disks)} LVM physical volume whole disk${pvs(disks) === 1 ? "" : "s"}`);
      count(pvs(parts), "LVM physical volume");
    },
    { changes: false },
  );

  /* ---------------------------------------------------------------- /etc/lvm/lvm.conf */
  /** The settings of Ubuntu's lvm.conf: section → name → value, as lvmconfig prints them */
  const CONFIG = {
    config: { checks: 1, abort_on_errors: 0, profile_dir: '"/etc/lvm/profile"' },
    local: {},
    dmeventd: {},
    activation: { checks: 0, udev_sync: 1, udev_rules: 1, retry_deactivation: 1, missing_stripe_filler: '"error"', raid_region_size: 2048, raid_fault_policy: '"warn"', mirror_image_fault_policy: '"remove"', mirror_log_fault_policy: '"allocate"', snapshot_autoextend_threshold: 100, snapshot_autoextend_percent: 20, thin_pool_autoextend_threshold: 100, thin_pool_autoextend_percent: 20, monitoring: 1, activation_mode: '"degraded"' }, // prettier-ignore
    global: { umask: 63, test: 0, units: '"r"', si_unit_consistency: 1, suffix: 1, activation: 1, proc: '"/proc"', etc: '"/etc"', wait_for_locks: 1, locking_dir: '"/run/lock/lvm"', prioritise_write_locks: 1, abort_on_internal_errors: 0, metadata_read_only: 0, mirror_segtype_default: '"raid1"', raid10_segtype_default: '"raid10"', sparse_segtype_default: '"thin"', event_activation: 1, use_aio: 1, use_lvmlockd: 0, system_id_source: '"none"', use_lvmpolld: 1, notify_dbus: 1 }, // prettier-ignore
    shell: { history_size: 100 },
    backup: { backup: 1, backup_dir: '"/etc/lvm/backup"', archive: 1, archive_dir: '"/etc/lvm/archive"', retain_min: 10, retain_days: 30 }, // prettier-ignore
    log: { verbose: 0, silent: 0, syslog: 1, overwrite: 0, level: 0, command_names: 0, prefix: '"  "', activation: 0, debug_classes: '["memory","devices","io","activation","allocation","metadata","cache","locking","lvmpolld","dbus"]' }, // prettier-ignore
    allocation: { maximise_cling: 1, use_blkid_wiping: 1, wipe_signatures_when_zeroing_new_lvs: 1, mirror_logs_require_separate_pvs: 0 }, // prettier-ignore
    devices: { dir: '"/dev"', scan: '"/dev"', obtain_device_list_from_udev: 1, external_device_info_source: '"none"', sysfs_scan: 1, scan_lvs: 0, multipath_component_detection: 1, md_component_detection: 1, fw_raid_component_detection: 0, md_chunk_alignment: 1, data_alignment_detection: 1, data_alignment: 0, data_alignment_offset_detection: 1, ignore_suspended_devices: 0, ignore_lvm_mirrors: 1, require_restorefile_with_uuid: 1, pv_min_size: 2048, issue_discards: 1, allow_changes_with_duplicate_pvs: 0, allow_mixed_block_sizes: 0 }, // prettier-ignore
  };
  /** What lvm.conf sets on a host (Ubuntu's names everything, RHEL's nothing): section → name → value, as lvmconfig prints it */
  function settings(h) {
    const found = {};
    for (const file of ["lvm.conf", "lvmlocal.conf"]) {
      const path = `/etc/lvm/${file}`;
      let section = "";
      for (const l of (h.vfs.isFile(path) ? h.vfs.read(path) : "").split("\n")) {
        const text = l.replace(/#.*/, "").trim();
        const open = /^(\w+)\s*\{$/.exec(text);
        const set = /^(\w+)\s*=\s*(.+)$/.exec(text);
        if (open) found[(section = open[1])] = found[section] || {};
        else if (text === "}") section = "";
        else if (set && section) {
          const list = /^\[\s*(.*?)\s*\]$/.exec(set[2]);
          const parts = list ? list[1].split(/\s*,\s*/) : [];
          found[section][set[1]] = !list ? (/^0\d+$/.test(set[2]) ? parseInt(set[2], 8) : set[2]) : parts.length === 1 ? parts[0] : `[${parts.join(",")}]`; // prettier-ignore
        }
      }
    }
    const { config = {}, local = {}, ...rest } = found;
    return Object.assign({ config, local }, Object.fromEntries(Object.entries(rest).reverse()));
  }
  /** One of them: "devices/issue_discards" */
  L.setting = (h, path) => {
    const [section, name] = path.split("/");
    return (
      (settings(h)[section] || {})[name] ?? (CONFIG[section][name] === 1 && h.os === "rhel" ? 0 : CONFIG[section][name])
    );
  };
  const ABOUT = {
    config: "How LVM configuration settings are handled.",
    devices: "How LVM uses block devices.",
    allocation: "How LVM selects space and applies properties to LVs.",
    log: "How LVM log information is reported.",
    backup: "How LVM metadata is backed up and archived.",
    shell: "Settings for running LVM in shell (readline) mode.",
    global: "Miscellaneous global LVM settings.",
    activation: "How volumes are activated.",
    report: "LVM report command output formatting.",
    dmeventd: "Settings for the LVM event daemon.",
  };
  /** The files that the package brings; RHEL's list of devices names the disk of the system. */
  IG.seedLvm = (h) => {
    const rhel = h.os === "rhel";
    const lines = ["# This is the configuration file for the LVM2 system.", "# Refer to 'man lvm.conf' for information about the settings and the file layout.", ""]; // prettier-ignore
    for (const [section, about] of Object.entries(ABOUT)) {
      if (section === "report" && !rhel) continue;
      lines.push(`# Configuration section ${section}.`, `# ${about}`, `${section} {`);
      for (const [name, value] of Object.entries(CONFIG[section] || {})) {
        const text = name === "umask" ? "077" : name === "scan" ? '[ "/dev" ]' : String(value).replace(/^\[(.*)\]$/, (_, x) => `[ ${x.replace(/,/g, ", ")} ]`); // prettier-ignore
        lines.push(`\t${rhel ? "# " : ""}${name} = ${rhel && name === "issue_discards" ? 0 : text}`);
      }
      if (rhel && section === "devices") lines.push("\t# use_devicesfile = 1");
      lines.push("}", "");
    }
    const put = (name, text, mode = 0o644) => h.vfs.write(`/etc/lvm/${name}`, text, { mkdirs: true, mode });
    put("lvm.conf", lines.join("\n"));
    put("lvmlocal.conf", "# This is a local configuration file template for the LVM2 system.\n\n# Configuration section local.\n# LVM settings that are specific to the local host.\nlocal {\n\t# system_id = \"\"\n\t# extra_system_ids = []\n\t# host_id = 0\n}\n"); // prettier-ignore
    h.vfs.mkdirp("/etc/lvm/profile", {});
    if (!rhel) return;
    for (const dir of ["archive", "backup", "cache", "devices"]) h.vfs.mkdirp(`/etc/lvm/${dir}`, { mode: 0o700 });
    const { pvs } = K.st(h);
    L.writeDevices(h, Object.keys(pvs).map((dev) => L.deviceEntry(h, dev, pvs[dev].uuid)), "vgimportdevices", 1734); // prettier-ignore
  };
  define(
    "lvmconfig",
    function (run) {
      const { h, f, pos } = run;
      const type = f.type || f.typeconfig;
      if (type === "default" && pos.length && pos.every((x) => /^\w+\/\w+$/.test(x))) {
        // the values that are built in; RHEL shows them as comments
        for (const path of pos) {
          const [section, name] = path.split("/");
          const value = (CONFIG[section] || {})[name];
          if (value === undefined) run.no(`Configuration node ${path} not found`);
          else run.ctx.out(`${run.rhel ? "# " : ""}${name}=${name === "umask" ? "077" : value}\n`);
        }
        return;
      }
      if (type && type !== "current") return void run.hint(IG.t("ℹ この操作は再現していません。"));
      const all = settings(h);
      const tell = (name, value, tab) => run.ctx.out(`${tab}${name}=${value}\n`);
      const part = (name) => {
        run.ctx.out(`${name} {\n`);
        for (const [k, x] of Object.entries(all[name])) tell(k, x, "\t");
        run.ctx.out("}\n");
      };
      if (!pos.length) return void Object.keys(all).forEach(part);
      for (const path of pos) {
        const [section, name] = path.split("/");
        if (!name && all[section]) part(section);
        else if (all[section] && all[section][name] !== undefined) tell(name, all[section][name], "");
        else run.no(`Configuration node ${path} not found`);
      }
    },
    { changes: false },
  );

  /* ---------------------------------------------------------------- RHEL's list of devices */
  define("lvmdevices", function (run) {
    const { h, f, s } = run;
    const list = L.listedDevices(h);
    const pvid = (dev) => (s.pvs[dev] ? s.pvs[dev].uuid.replace(/-/g, "") : "none");
    const add = [f.adddev].flat().filter(Boolean);
    const del = [f.deldev, f.delnotfound].flat().filter((x) => typeof x === "string");
    if (!list && !add.length) return void run.no("Devices file does not exist.");
    let next = (list || []).slice();
    for (const dev of add) {
      if (!vols(h).some((v) => v.dev === dev) && !K.rootUse(h, dev)) return void run.no(`No device found for ${dev}.`);
      if (!next.some((x) => x.dev === dev)) next.push(L.deviceEntry(h, dev, pvid(dev)));
    }
    for (const dev of del) {
      if (!next.some((x) => x.dev === dev)) return void run.no(`No devices file entry for ${dev}.`);
      next = next.filter((x) => x.dev !== dev);
    }
    if (add.length || del.length || f.update) return void L.writeDevices(h, next, "lvmdevices");
    if (f.check) return;
    for (const x of next)
      run.print(`Device ${x.dev} IDTYPE=${x.type} IDNAME=${x.id} DEVNAME=${x.dev} PVID=${x.pvid}${x.part ? ` PART=${x.part}` : ""}`); // prettier-ignore
  });
  define("vgimportdevices", function (run) {
    const { h, f, s, pos } = run;
    const next = (L.listedDevices(h) || []).slice();
    let n = 0;
    for (const vg of f.a ? L.groups(h) : pos) {
      const g = s.vgs[vg];
      if (!g || g.gone) {
        L.group(run, vg);
        continue;
      }
      for (const p of g.pvs) {
        const dev = seat(h, p);
        if (!dev) continue;
        n++;
        if (!next.some((x) => x.dev === dev)) next.push(L.deviceEntry(h, dev, p.uuid));
      }
    }
    if (!n) return void run.no(f.a ? "No volume groups found." : "No devices to add.");
    L.writeDevices(h, next, "vgimportdevices");
    run.say(`Added ${n} devices to devices file.`);
  });

  /* ---------------------------------------------------------------- lvm: all of it under one name, and a shell */
  const { SEGTYPES } = L;
  const OTHERS = {
    config: "Display and manipulate configuration information",
    devtypes: "Display recognised built-in block device types",
    dumpconfig: "Display and manipulate configuration information",
    formats: "List available metadata formats",
    help: "Display help for commands",
    fullreport: "Display full report",
    lastlog: "Display last command's log report",
    lvmchange: "With the device mapper, this is obsolete and does nothing.",
    lvmsadc: "Collect activity data",
    lvmsar: "Create activity report",
    pvdata: "Display the on-disk metadata for physical volume(s)",
    lvpoll: "Continue already initiated poll operation on a logical volume",
    segtypes: "List available segment types",
    systemid: "Display the system ID, if any, currently set on this host",
    tags: "List tags defined on this host",
    version: "Display software and driver version information",
  };
  const ORDER = "config devtypes dumpconfig formats help fullreport lastlog lvchange lvconvert lvcreate lvdisplay lvextend lvmchange lvmconfig lvmdevices lvmdiskscan lvmsadc lvmsar lvreduce lvremove lvrename lvresize lvs lvscan pvchange pvresize pvck pvcreate pvdata pvdisplay pvmove lvpoll pvremove pvs pvscan segtypes systemid tags vgcfgbackup vgcfgrestore vgchange vgck vgconvert vgcreate vgdisplay vgexport vgextend vgimport vgimportclone vgimportdevices vgmerge vgmknodes vgreduce vgremove vgrename vgs vgscan vgsplit version".split(" "); // prettier-ignore
  const about = (h, name) => OTHERS[name] || L.tableOf(h, name).title.replace(/^\s*\S+ - /, "");
  const known = (h) => {
    if (h.os === "rhel") return [...ORDER].sort();
    return ORDER.filter((n) => OTHERS[n] || (IG.lvmHelp.commands[n] && !/^(lvmdevices|vgimportdevices)$/.test(n)));
  };
  const commandList = (h) =>
    ["Available lvm commands:", "Use 'lvm help <command>' for more information", " ", ...known(h).map((n) => `${n.padEnd(15)} ${about(h, n)}`)] // prettier-ignore
      .map(line)
      .join("");
  const DEVTYPES = "VxDMP|16|Veritas Dynamic Multipathing;aoe|16|ATA over Ethernet;ataraid|16|ATA Raid;bcache|1|bcache block device cache;blkext|1|Extended device partitions;cciss|16|Compaq CCISS array;dac960|8|DAC960;dasd|4|DASD disk (IBM S/390, zSeries);device-mapper|1|Mapped device;drbd|16|Distributed Replicated Block Device (DRBD);emcpower|16|EMC Powerpath;fio|16|Fusion IO;gnbd|1|Network block device;i2o_block|16|i2o Block Disk;ida|16|Compaq SMART2;ide|64|IDE disk;iseries/vd|8|iSeries disks;loop|1|Loop device;md|1|Multiple Disk (MD/SoftRAID);mdp|1|Partitionable MD;mmc|16|MMC block device;mtip32xx|16|Micron PCIe SSD;nbd|16|Network Block Device;nvme|64|NVM Express;power2|16|EMC Powerpath;ps3disk|16|PlayStation 3 internal disk;ramdisk|1|RAM disk;rbd|16|Ceph rados object as a Linux block device;scm|8|Storage Class Memory (IBM S/390);sd|16|SCSI disk;skd|16|STEC;ubd|16|User-mode virtual block device;vdisk|8|SUN's LDOM virtual block device;virtblk|8|VirtIO disk;vtms|16|Violin Memory;xvd|16|Xen virtual block device;zvol|16|ZFS Zvols".split(";").map((x) => x.split("|")); // prettier-ignore
  const SAY = {
    formats: () => line("lvm2"),
    segtypes: (h) =>
      [...(h.os === "rhel" ? ["striped", "linear"] : ["linear", "striped"]), ...SEGTYPES].map(line).join(""),
    devtypes: (h) =>
      line("DevType       MaxParts Description") +
      DEVTYPES.filter(([type]) => type !== "rbd" || h.os === "rhel")
        .map(([type, parts, about]) => line(`${type.padEnd(13)} ${parts.padStart(8)} ${about}`))
        .join(""),
    tags: () => "",
    systemid: () => line("system ID: "),
    version: (h) => L.versionText(h),
  };
  const GONE = {
    lvmsadc: ["There's no 'sadc' command in LVM2."],
    lvmsar: ["There's no 'sar' command in LVM2."],
    lvmchange: ["With LVM2 and the device mapper, this program is obsolete."],
    pvdata: ["There's no 'pvdata' command in LVM2.", "Use lvs, pvs, vgs instead; or use vgcfgbackup and read the text file backup.", "Metadata in LVM1 format can still be displayed using LVM1's pvdata command."], // prettier-ignore
  };
  /** One command of lvm, as `lvm vgs` or typed in its shell */
  function* one(ctx, argv, inside = false) {
    const h = ctx.host;
    const [name, ...args] = argv;
    if (name === "help" || (!inside && /^(-h|--help)$/.test(name))) {
      if (!args.length) return (ctx.err(commandList(h)), 0);
      let code = 0;
      for (const x of args)
        if (known(h).includes(x) && IG.lvmHelp.commands[x]) ctx.out(L.helpText(h, x, false));
        else if (OTHERS[x]) ctx.out(line(`${x} - ${OTHERS[x]}`));
        else code = (ctx.err(line(`${x}: no such command.`) + line("Run `help --help' for more information.")), 3);
      return code;
    }
    if (/^(--version|-V)$/.test(name)) return (ctx.out(L.versionText(h)), 0);
    if (/^(config|dumpconfig)$/.test(name)) return yield* C.lvmconfig(args, ctx);
    if (GONE[name]) return (ctx.err(GONE[name].map(line).join("")), 5);
    if (SAY[name]) return (ctx.out(SAY[name](h)), 0);
    if (/^(fullreport|lastlog|lvpoll)$/.test(name)) return ctx.err(`${IG.t("ℹ lvm {name} は再現していません。pvs、vgs、lvs で確認してください。", { name })}\n`), 5; // prettier-ignore
    if (!known(h).includes(name)) return ctx.err(line(`No such command${inside ? ` '${name}'` : ""}.  Try '${inside ? "" : "lvm "}help'.`)), 2; // prettier-ignore
    return yield* C[name](args, ctx);
  }
  C.lvm = function* (argv, ctx) {
    if (argv.length) return yield* one(ctx, argv);
    const tty = ctx.io.stdin && ctx.io.stdin.tty;
    let code = 0;
    for (;;) {
      const typed = yield* ctx.ask(tty ? "lvm> " : "", { to: 1, again: true });
      if (typed === null || typed === undefined) {
        ctx.out("\n");
        return code;
      }
      const words = typed.trim().split(/\s+/).filter(Boolean);
      if (words[0] === "lvm") words.shift();
      if (!words.length) continue;
      if (/^(quit|exit)$/.test(words[0])) {
        ctx.out(line("Exiting."));
        return code;
      }
      code = yield* one(ctx, words, true);
    }
  };
  Object.assign(L, { fieldsOf, fieldBy, row, pvRow, allPvs, segments });
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
