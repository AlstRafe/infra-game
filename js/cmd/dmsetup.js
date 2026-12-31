/* dmsetup: the device mapper below LVM. It shows the running volumes as the kernel knows them (numbers, tables, what uses
 * what) and can take them away. Devices of its own (create, load, rename) are not simulated. */
(function (IG) {
  "use strict";
  const C = IG.commands;
  const K = IG.storageKit;
  const L = IG.lvmKit;
  const { vols, st, root } = K;

  const COMMANDS = [
    "help [-c|-C|--columns]",
    "create <dev_name>\n\t    [-j|--major <major> -m|--minor <minor>]\n\t    [-U|--uid <uid>] [-G|--gid <gid>] [-M|--mode <octal_mode>]\n\t    [-u|--uuid <uuid>] [--addnodeonresume|--addnodeoncreate]\n\t    [--readahead {[+]<sectors>|auto|none}]\n\t    [-n|--notable|--table {<table>|<table_file>}]\n\tcreate --concise [<concise_device_spec_list>]",
    "remove [--deferred] [-f|--force] [--retry] <device>...",
    "remove_all [-f|--force]",
    "suspend [--noflush] [--nolockfs] <device>...",
    "resume [--noflush] [--nolockfs] <device>...\n\t       [--addnodeonresume|--addnodeoncreate]\n\t       [--readahead {[+]<sectors>|auto|none}]",
    "load <device> [<table>|<table_file>]",
    "clear <device>",
    "reload <device> [<table>|<table_file>]",
    "wipe_table [-f|--force] [--noflush] [--nolockfs] <device>...",
    "rename <device> [--setuuid] <new_name_or_uuid>",
    "message <device> <sector> <message>",
    "ls [--target <target_type>] [--exec <command>] [-o <options>] [--tree]",
    "info [<device>...]",
    "deps [-o <options>] [<device>...]",
    "stats <command> [<options>] [<device>...]",
    "status [<device>...] [--noflush] [--target <target_type>]",
    "table [<device>...] [--concise] [--target <target_type>] [--showkeys]",
    "wait <device> [<event_nr>] [--noflush]",
    "mknodes [<device>...]",
    "mangle [<device>...]",
    "udevcreatecookie ",
    "udevreleasecookie [<cookie>]",
    "udevflags <cookie>",
    "udevcomplete <cookie>",
    "udevcomplete_all [<age_in_minutes>]",
    "udevcookies ",
    "target-version [<target>...]",
    "targets ",
    "version ",
    "setgeometry <device> <cyl> <head> <sect> <start>",
    "splitname <device> [<subsystem>]",
  ];
  /** [fewest, most] arguments; the others take any number */
  const ARGS = { create: [0, 2], remove_all: [0, 0], load: [0, 2], reload: [0, 2], rename: [1, 2], message: [2, 99], ls: [0, 0], stats: [1, 99], wait: [0, 2], targets: [0, 0], version: [0, 0], splitname: [1, 2], setgeometry: [5, 5], "target-version": [1, 99], help: [0, 0] }; // prettier-ignore
  function usage(h) {
    const rhel = h.os === "rhel";
    const tab = rhel ? "\t" : "        ";
    const list = COMMANDS.flatMap((c) => (rhel && c.startsWith("message") ? ["measure [<device>...]", c] : [c]));
    const options = [
      "[--version] [-h|--help [-c|-C|--columns]]",
      "[-v|--verbose [-v|--verbose ...]] [-f|--force]",
      "[--checks] [--manglename {none|hex|auto}]",
      "[-r|--readonly] [--noopencount] [--noflush] [--nolockfs] [--inactive]",
      "[--udevcookie <cookie>] [--noudevrules] [--noudevsync] [--verifyudev]",
      "[-y|--yes] [--readahead {[+]<sectors>|auto|none}] [--retry]",
      "[-c|-C|--columns] [-o <fields>] [-O|--sort <sort_fields>]",
      ...(rhel
        ? ["[-S|--select <selection>] [--nameprefixes]", "[--noheadings|--headings none|abbrev|full|0|1|2]"]
        : ["[-S|--select <selection>] [--nameprefixes] [--noheadings]"]),
      "[--separator <separator>]",
    ];
    return `Usage:\n\ndmsetup\n${options.map((o) => `${tab}${o}\n`).join("")}\n${list.map((c) => `\t${c}\n`).join("")}
<device> may be device name or (if only one) -u <uuid> or -j <major> -m <minor>
<mangling_mode> is one of 'none', 'auto' and 'hex'.
<fields> are comma-separated.  Use 'help -c' for list.
<concise_device_specification> has single-device entries separated by semi-colons:
    <name>,<uuid>,<minor>,<flags>,<table>
        where <flags> is 'ro' or 'rw' (the default) and any of <uuid>, <minor>
        and <flags> may be empty. Separate extra table lines with commas.
    E.g.: dev1,,,,0 100 linear 253:1 0,100 100 error;dev2,,,ro,0 1 error
Table_file contents may be supplied on stdin.
Options are: devno, devname, blkdevname.
Tree specific options are: ascii, utf, vt100; compact, inverted, notrunc;
                           blkdevname, [no]device, active, open, rw and uuid.

`;
  }

  /** What runs now: [{ name, min, uuid, lv, end, open, table: [{ from, n, type, text, live }], deps: ["259:4"] }], by name */
  function devices(h) {
    const all = vols(h);
    const disks = Object.fromEntries(all.filter((v) => v.kind !== "lvm").map((v) => [v.dev, v.mm]));
    for (const x of K.rootParts(h)) disks[x.dev] = x.mm;
    const list = [];
    for (const [vg, g] of Object.entries(st(h).vgs))
      for (const lv of g.lvs) {
        if (lv.off) continue;
        const top = L.originOf(g, lv);
        const snaps = L.snapshotsOf(g, lv);
        const uuid = `LVM-${g.uuid}${lv.lvid}`.replace(/(?!^LVM)-/g, "").replace(/^LVM/, "LVM-");
        const add = (min, end, open, table) => {
          const deps = [...new Set(table.flatMap((t) => t.on))];
          list.push({ name: K.mapName(vg, lv.name) + end, min, end, uuid: uuid + end, vg, g, lv, open, table, deps });
        };
        let from = 0;
        const lines = lv.seg.map((x) => {
          const p = g.pvs.find((y) => y.uuid === x.pv);
          const on = disks[L.seat(h, p)] || "259:0";
          const n = x.n * g.pe * 2048;
          from += n;
          return { from: from - n, n, type: "linear", text: `${on} ${2048 + x.pe * g.pe * 2048}`, live: "", on: [on] };
        });
        const open = lv.mount || lv.swapOn || (lv.sys && !lv.of) ? 1 : 0;
        if (top) {
          const part = L.usedBy(h, vg, g, lv);
          const whole = lv.mib * 2048;
          const live = lv.invalid ? "Invalid" : `${Math.max(16, Math.round((part * whole) / 1600) * 16)}/${whole} 16`;
          const kind = lv.merging ? "snapshot-merge" : "snapshot";
          add(lv.cow, "-cow", 1, lines);
          add(lv.dm, "", open, [{ from: 0, n: top.mib * 2048, type: kind, text: `253:${top.real} 253:${lv.cow} P 8`, live, on: [`253:${top.real}`, `253:${lv.cow}`] }]); // prettier-ignore
        } else if (snaps.length) {
          add(lv.real, "-real", snaps.length + 1, lines);
          add(lv.dm, "", open, [{ from: 0, n: lv.mib * 2048, type: "snapshot-origin", text: `253:${lv.real}`, live: "", on: [`253:${lv.real}`] }]); // prettier-ignore
        } else add(lv.dm, "", open, lines);
      }
    return list.sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  /** The columns of info -c: heading, width, value; n: a number
   *  @type {Record<string, any[]>} */
  const FIELDS = {
    name: ["Name", 16, (d) => d.name],
    mangled_name: ["MangledName", 16, (d) => d.name],
    unmangled_name: ["UnmangledName", 16, (d) => d.name],
    uuid: ["UUID", 32, (d) => d.uuid],
    mangled_uuid: ["MangledUUID", 32, (d) => d.uuid],
    unmangled_uuid: ["UnmangledUUID", 32, (d) => d.uuid],
    read_ahead: ["RAhead", 6, () => 256, "n"],
    blkdevname: ["BlkDevName", 16, (d) => `dm-${d.min}`],
    attr: ["Stat", 4, (d) => `L-${d.lv.suspended && !d.end ? "s" : "-"}${d.lv.ro && !d.end ? "r" : "w"}`],
    tables_loaded: ["Tables", 6, () => "Live"],
    suspended: ["Suspended", 9, (d) => (d.lv.suspended && !d.end ? "Suspended" : "Active")],
    readonly: ["Read-only", 9, (d) => (d.lv.ro && !d.end ? "Read-only" : "Writeable")],
    devno: ["DevNo", 5, (d) => `253:${d.min}`],
    major: ["Maj", 3, () => 253, "n"],
    minor: ["Min", 3, (d) => d.min, "n"],
    open: ["Open", 4, (d) => d.open, "n"],
    segments: ["Targ", 4, (d) => d.table.length, "n"],
    events: ["Event", 6, (d) => (d.table[0].type === "snapshot-origin" ? 1 : 0), "n"],
    device_count: ["#Devs", 5, (d) => d.deps.length, "n"],
    devs_used: ["DevNamesUsed", 16, (d, all) => d.deps.map((x) => (all.find((y) => `253:${y.min}` === x) || {}).name).filter(Boolean).join(",")], // prettier-ignore
    devnos_used: ["DevNosUsed", 16, (d) => d.deps.join(",")],
    device_ref_count: ["#Refs", 5, (d, all) => all.filter((x) => x.deps.includes(`253:${d.min}`)).length, "n"],
    names_using_dev: ["RefNames", 8, (d, all) => all.filter((x) => x.deps.includes(`253:${d.min}`)).map((x) => x.name).join(",")], // prettier-ignore
    subsystem: ["Subsys", 6, () => "LVM"],
    vg_name: ["VG", 4, (d) => d.vg],
    lv_name: ["LV", 4, (d) => d.lv.name],
    lv_layer: ["LVLayer", 7, (d) => d.end.slice(1)],
  };
  const DEFAULT = "name,major,minor,attr,open,segments,events,uuid";
  /** What lvm.js, too, prints for fields: headings to the left, numbers to the right */
  function grid(rows, fields, f) {
    const cells = rows.map((r) => fields.map((x) => String(x[2](r, rows.all))));
    if (f.noheadings || f.separator !== undefined) {
      const by = f.separator ?? ":";
      const head = f.noheadings ? [] : [fields.map((x) => x[0])];
      return [...head, ...cells].map((r) => `${r.join(by)}\n`).join("");
    }
    const wide = fields.map((x, i) => Math.max(x[0].length, x[1] && !rows.tight ? x[1] : 0, ...cells.map((r) => r[i].length))); // prettier-ignore
    const line = (r, left) => `${r.map((t, i) => (fields[i][3] && !left ? t.padStart(wide[i]) : t.padEnd(wide[i]))).join(" ")}\n`; // prettier-ignore
    return line(fields.map((x) => x[0]), true) + cells.map((r) => line(r)).join(""); // prettier-ignore
  }

  const SHORT = "cCfGhj:m:M:no:O:rS:u:U:vy";
  const LONG = Object.fromEntries(
    "readonly=r,columns=c,force=f,help=h,major:=j,minor:=m,mode:=M,notable=n,options:=o,sort:=O,select:=S,uuid:=u,verbose=v,yes=y,addnodeoncreate,addnodeonresume,checks,concise,deferred,exec:,gid:,headings:,inactive,manglename:,nameprefixes,noflush,noheadings,nolockfs,noopencount,noudevrules,noudevsync,readahead:,retry,separator:,setuuid,showkeys,table:,target:,tree,udevcookie:,uid:,unbuffered,unquoted,verifyudev,version" // prettier-ignore
      .split(",")
      .map((x) => {
        const [, name, value, key] = /^([\w-]+)(:?)(?:=(\w))?$/.exec(x);
        return [name, key || value];
      }),
  );

  C.dmsetup = (argv, ctx) => {
    const h = ctx.host;
    const got = IG.getopt(argv, SHORT, LONG);
    if (got.bad) return (ctx.err(`dmsetup: ${got.bad}\nCouldn't process command line.\n`), 1);
    const { f, pos } = got;
    const [name, ...args] = pos;
    const no = (...lines) => (ctx.err(lines.concat("Command failed.").join("\n") + "\n"), 1);
    const version = () => {
      const [, lib, driver] = L.VERSION(h);
      return `Library version:   ${lib}\nDriver version:    ${driver}\n`;
    };
    if (f.h || name === "help") return (ctx.err(usage(h)), 0);
    if (!name && !f.version) return (ctx.err(usage(h)), 1);
    const known = COMMANDS.some((c) => c.split(" ")[0] === name) || (h.os === "rhel" && name === "measure");
    if (!known && !f.version) return (ctx.err(`Unknown command.\n${usage(h)}`), 1);
    const [least, most] = ARGS[name] || [0, 99];
    if (!f.version && (args.length < least || args.length > most))
      return (ctx.err(`Incorrect number of arguments.\n${usage(h)}`), 1);
    if (name === "splitname") {
      const [vg, lv = "", layer = ""] = args[0].split(/(?<!-)-(?!-)/).map((x) => x.replace(/--/g, "-"));
      return grid([{ vg, lv: { name: lv }, end: `-${layer}` }], [FIELDS.vg_name, FIELDS.lv_name, FIELDS.lv_layer], f);
    }
    if (!root(ctx))
      return no(
        "/dev/mapper/control: open failed: Permission denied",
        "Failure to communicate with kernel device-mapper driver.",
        `Incompatible libdevmapper ${L.VERSION(h)[1]} and kernel driver (unknown version).`,
      );
    if (f.version || name === "version") return version();
    const TARGETS = h.os === "rhel" ? { striped: "1.7.0", linear: "1.5.0", error: "1.7.0" } : { striped: "1.6.0", linear: "1.4.0", error: "1.5.0" }; // prettier-ignore
    const all = devices(h);
    if (all.some((d) => /^snapshot/.test(d.table[0].type)))
      for (const x of ["snapshot-merge", "snapshot-origin", "snapshot"]) TARGETS[x] = x === "snapshot" ? "1.16.0" : x === "snapshot-origin" ? "1.9.0" : "1.5.0"; // prettier-ignore
    if (name === "targets") return Object.entries(TARGETS).sort(([a], [b]) => (/^snap/.test(b) ? 1 : 0) - (/^snap/.test(a) ? 1 : 0)).map(([k, v]) => `${k.padEnd(16)} v${v}\n`).join(""); // prettier-ignore
    if (name === "target-version")
      return args.map((x) => (TARGETS[x] ? `${x.padEnd(16)} v${TARGETS[x]}\n` : "")).join("");
    if (name === "mknodes") return (K.nodes(h), 0);
    if (
      /^(create|load|reload|rename|clear|wipe_table|message|wait|stats|mangle|measure|setgeometry|udev)/.test(name) ||
      f.S
    )
      return (ctx.err(`${IG.t("ℹ この操作は再現していません。")}\n`), 1);

    // the devices that were named: data-web, /dev/mapper/data-web, /dev/dm-0, -j 253 -m 0, -u LVM-…
    const wanted = [...args];
    if (f.u) wanted.push((all.find((d) => d.uuid === f.u) || {}).name || f.u);
    if (f.m) wanted.push((all.find((d) => String(d.min) === f.m) || {}).name || `253:${f.m}`);
    const find = (text) => {
      const v = text.startsWith("/dev/")
        ? vols(h).find((x) => [x.dev, x.mapper, `/dev/${x.kname}`].includes(text))
        : null;
      const at = v && v.kind === "lvm" ? v.o.dm : -1;
      return all.find((d) => d.name === text || d.name === text.replace(/^\/dev\/mapper\//, "") || d.min === at);
    };
    if (/^(remove|suspend|resume)$/.test(name) && !wanted.length) return no("No device specified.");
    if (!wanted.length && !all.length) return "No devices found\n";
    if (name === "remove_all") {
      for (const d of all) if (!d.end && !d.lv.of && !L.opened(d.g, d.lv) && !d.lv.sys) L.stop(d.g, d.lv);
      K.nodes(h);
      return 0;
    }
    const list = wanted.length ? wanted.map((w) => [w, find(w)]) : all.map((d) => [d.name, d]);
    if (/^(remove|suspend|resume)$/.test(name)) {
      for (const [w, d] of list) {
        const why = (text) => no(`device-mapper: ${name} ioctl on ${w}  failed: ${text}`);
        if (!d) return why("No such device or address");
        if (name !== "remove") d.lv.suspended = name === "suspend";
        else if (d.open || d.end || d.lv.of || d.lv.sys) return why("Device or resource busy");
        else {
          L.stop(d.g, d.lv);
          if (L.snapshotsOf(d.g, d.lv).length === 0) d.lv.suspended = false;
        }
      }
      K.nodes(h);
      return 0;
    }
    const fits = (d) => !f.target || d.table.some((t) => t.type === f.target);
    if (name === "ls") {
      const by = f.target ? ", " : ":";
      if (f.tree) return tree(all);
      if (!all.some(fits)) return "No devices found\n";
      return all.filter(fits).map((d) => `${d.name}\t(253${by}${d.min})\n`).join(""); // prettier-ignore
    }
    const lost = list.find(([, d]) => !d);
    if (name === "info" && (f.c || f.C)) {
      const text = f.o === undefined ? DEFAULT : f.o[0] === "+" ? `${DEFAULT},${f.o.slice(1)}` : f.o;
      const names = text.split(",").filter(Boolean);
      const odd = names.find(
        (n) => !FIELDS[n] && !Object.keys(FIELDS).some((k) => k === n.replace(/^(dm_|info_)/, "")),
      );
      if (odd) return (ctx.err(`Unrecognised field: ${odd}\n`), 1);
      const rows = list.flatMap(([, d]) => (d ? [d] : []));
      if (lost) return no("Device does not exist.");
      return grid(Object.assign(rows, { all }), names.map((n) => FIELDS[n] || FIELDS[n.replace(/^(dm_|info_)/, "")]), f); // prettier-ignore
    }
    const many = list.length > 1 || !wanted.length;
    for (const [w, d] of list) {
      if (!d && name === "info") return no("Device does not exist.");
      if (!d) return no(`device-mapper: ${name} ioctl on ${w}  failed: No such device or address`);
      if (name === "info") {
        ctx.out(`Name:              ${d.name}
State:             ${d.lv.suspended && !d.end ? "SUSPENDED" : "ACTIVE"}${d.lv.ro && !d.end ? " (READ-ONLY)" : ""}
Read Ahead:        256
Tables present:    LIVE
Open count:        ${d.open}
Event number:      ${FIELDS.events[2](d, all)}
Major, minor:      253, ${d.min}
Number of targets: ${d.table.length}
UUID: ${d.uuid}

`);
      } else if (name === "deps") {
        const deps = d.deps.map((x) => `(${x.replace(":", ", ")})`);
        ctx.out(`${many ? `${d.name}: ` : ""}${deps.length} dependencies\t: ${deps.join(" ")}\n`);
      } else if (fits(d))
        for (const t of d.table)
          ctx.out(`${many ? `${d.name}: ` : ""}${t.from} ${t.n} ${t.type} ${name === "table" ? t.text : t.live}\n`);
    }
    return 0;
  };
  /** dmsetup ls --tree: from the volumes that nothing uses down to the disks */
  function tree(all) {
    let text = "";
    const below = (d, pad) => {
      const kids = d ? [...d.deps].reverse() : [];
      for (const [i, on] of kids.entries()) {
        const last = i === kids.length - 1;
        const next = all.find((x) => `253:${x.min}` === on);
        text += `${pad} ${last ? "└─" : "├─"}${next ? next.name : ""} (${on})\n`;
        below(next, `${pad} ${last ? "  " : "│ "}`);
      }
    };
    for (const d of all) {
      if (all.some((x) => x.deps.includes(`253:${d.min}`))) continue;
      text += `${d.name} (253:${d.min})\n`;
      below(d, "");
    }
    return text;
  }
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
