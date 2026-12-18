/* SELinux and audit commands on the RHEL hosts: getenforce/setenforce/sestatus, chcon/restorecon/matchpathcon,
 * semanage fcontext/port/boolean, getsebool/setsebool, semodule, ausearch/aureport, audit2why/audit2allow and
 * sealert. The policy itself (labels, port types, booleans, AVC records) is sim/selinux.js. */
(function (IG) {
  "use strict";
  const C = IG.commands;
  const S = () => IG.selinux;
  const VFS = IG.VFS;
  const ok = (stdout) => ({ stdout, stderr: "", code: 0 });
  const fail = (stderr, code = 1) => ({ stdout: "", stderr: stderr.endsWith("\n") ? stderr : stderr + "\n", code });
  const root = (ctx) => ctx.user === "root";
  const opts = (argv, v, l) => IG.cliOpts(argv, v, l);
  const MODE = { enforcing: "Enforcing", permissive: "Permissive", disabled: "Disabled" };
  // file types a label may name (the policy's types; anything else is "Invalid argument")
  const fileTypes = () =>
    new Set(
      S()
        .FC.map((x) => x[1])
        .concat([
          "httpd_sys_rw_content_t",
          "httpd_sys_ra_content_t",
          "public_content_t",
          "public_content_rw_t",
          "httpd_cache_t",
          "samba_share_t",
          "nfs_t",
          "container_file_t",
          "cert_t",
          "lib_t",
          "user_tmp_t",
        ]),
    );
  const portTypes = () =>
    Object.keys(S().PORTS).concat(["dns_port_t", "smtp_port_t", "ftp_port_t", "unreserved_port_t"]);
  // SELinux commands only mean something on a host with a policy: Ubuntu (and pods/containers) has none
  function noPolicy(ctx, name) {
    if (ctx.pod || ctx.container) return fail(`bash: ${name}: command not found`, 127);
    if (!S().on(ctx.host)) return fail(`${name}: SELinux is disabled`);
    return null;
  }
  function paths(ctx, list, recursive) {
    const out = [];
    for (const a of list) {
      const p = ctx.resolve(a);
      if (!ctx.vfs.lnode(p)) {
        out.push({ arg: a, missing: true });
        continue;
      }
      out.push({ arg: a, path: p });
      if (recursive && ctx.vfs.isDir(p)) for (const k of ctx.vfs.walk(p)) out.push({ arg: k, path: k });
    }
    return out;
  }

  /* ---------------------------------------------------------------- mode */
  C.getenforce = (argv, ctx) => {
    if (ctx.pod || ctx.container) return fail("bash: getenforce: command not found", 127);
    if (!S().on(ctx.host)) return ok("Disabled\n");
    return ok(MODE[S().state(ctx.host).mode] + "\n");
  };
  C.selinuxenabled = (argv, ctx) => ({
    stdout: "",
    stderr: "",
    code: S().active(ctx.host) && !ctx.pod && !ctx.container ? 0 : 1,
  });
  C.setenforce = (argv, ctx) => {
    const e = noPolicy(ctx, "setenforce");
    if (e) return e;
    const se = S().state(ctx.host);
    if (se.mode === "disabled") return fail("setenforce: SELinux is disabled");
    const v = String(argv[0] || "").toLowerCase();
    const to = { 1: "enforcing", enforcing: "enforcing", 0: "permissive", permissive: "permissive" }[v];
    if (argv.length !== 1 || !to) return fail("usage:  setenforce [ Enforcing | Permissive | 1 | 0 ]");
    if (!root(ctx)) return fail("setenforce:  security_setenforce() failed:  Permission denied");
    if (se.mode !== to) se.modeAt = ctx.world.now();
    se.mode = to;
    return ok("");
  };
  C.sestatus = (argv, ctx) => {
    if (ctx.pod || ctx.container) return fail("bash: sestatus: command not found", 127);
    if (!S().on(ctx.host)) return ok("SELinux status:                 disabled\n");
    const se = S().state(ctx.host);
    if (se.mode === "disabled") return ok("SELinux status:                 disabled\n");
    const row = (k, v) => (k + ":").padEnd(32) + v;
    const lines = [
      row("SELinux status", "enabled"),
      row("SELinuxfs mount", "/sys/fs/selinux"),
      row("SELinux root directory", "/etc/selinux"),
      row("Loaded policy name", "targeted"),
      row("Current mode", se.mode),
      row("Mode from config file", se.config),
      row("Policy MLS status", "enabled"),
      row("Policy deny_unknown status", "allowed"),
      row("Memory protection checking", "actual (secure)"),
      row("Max kernel policy version", "33"),
    ];
    if (argv.includes("-b")) {
      lines.push("", "Policy booleans:");
      for (const b of Object.keys(S().BOOLS).sort()) lines.push(b.padEnd(40) + (S().bool(ctx.host, b) ? "on" : "off"));
    }
    return ok(lines.join("\n") + "\n");
  };

  /* ---------------------------------------------------------------- labels */
  C.chcon = (argv, ctx) => {
    if (ctx.pod || ctx.container) return fail("chcon: can't apply partial context to unlabeled file");
    const { f, pos } = opts(argv, "tuo", ["reference", "type", "user"]);
    const h = ctx.host;
    const ref = f.reference;
    const type = f.t || f.type;
    const full = !ref && !type && !f.u && !f.user ? pos.shift() : null;
    if (!pos.length) return fail("chcon: missing operand\nTry 'chcon --help' for more information.");
    if (!ref && !type && !full && !f.u && !f.user)
      return fail("chcon: missing operand\nTry 'chcon --help' for more information.");
    let to = type;
    if (ref) {
      const rp = ctx.resolve(ref);
      if (!ctx.vfs.lnode(rp))
        return fail(`chcon: failed to get security context of '${ref}': No such file or directory`);
      to = S().on(h) ? S().typeOf(h, rp) : null;
    }
    if (full) {
      const m = /^[^:]+:[^:]+:([^:]+)(:.*)?$/.exec(full);
      if (!m) return fail(`chcon: invalid context: ‘${full}’`);
      to = m[1];
    }
    const out = [],
      err = [];
    for (const x of paths(ctx, pos, f.R || f.recursive)) {
      if (x.missing) {
        err.push(`chcon: cannot access '${x.arg}': No such file or directory`);
        continue;
      }
      if (!S().on(h)) {
        err.push(`chcon: failed to get security context of '${x.arg}': Operation not supported`);
        continue;
      }
      const n = ctx.vfs.lnode(x.path);
      const label = S()
        .label(h, x.path)
        .replace(/:[^:]+:s0$/, `:${to || S().typeOf(h, x.path)}:s0`);
      if (to && !fileTypes().has(to)) {
        err.push(`chcon: failed to change context of '${x.arg}' to ‘${label}’: Invalid argument`);
        continue;
      }
      if (!root(ctx) && n.owner !== ctx.user) {
        err.push(`chcon: failed to change context of '${x.arg}' to ‘${label}’: Operation not permitted`);
        continue;
      }
      if (to) n.secon = to;
      if (f.u || f.user) n.seuser = f.u || f.user;
      if (f.v || f.verbose) out.push(`changing security context of '${x.arg}'`);
    }
    return {
      stdout: out.length ? out.join("\n") + "\n" : "",
      stderr: err.length ? err.join("\n") + "\n" : "",
      code: err.length ? 1 : 0,
    };
  };
  C.restorecon = (argv, ctx) => {
    const e = noPolicy(ctx, "restorecon");
    if (e) return e;
    const { f, pos } = opts(argv, "f");
    const h = ctx.host;
    if (!pos.length) return fail("usage:  restorecon [-iIDFmnprRv0x] [-e excludedir] pathname...");
    const out = [],
      err = [];
    for (const x of paths(ctx, pos, f.R || f.r)) {
      if (x.missing) {
        err.push(`restorecon: lstat(${x.arg}) failed: No such file or directory`);
        continue;
      }
      const n = ctx.vfs.lnode(x.path);
      const want = S().defaultType(h, x.path);
      const before = S().label(h, x.path);
      const userChange = f.F && n.seuser;
      if (S().typeOf(h, x.path) === want && !userChange) continue;
      if (!root(ctx)) {
        err.push(`restorecon: Could not set context for ${x.path}:  Operation not permitted`);
        continue;
      }
      if (!f.n) {
        delete n.secon;
        if (f.F) delete n.seuser;
      }
      let after = before.replace(/:[^:]+:s0$/, `:${want}:s0`);
      if (f.F)
        after = after.replace(/^unconfined_u:/, /^\/(home|root|tmp)\b/.test(x.path) ? "unconfined_u:" : "system_u:");
      if (f.v || f.n) out.push(`Relabeled ${x.path} from ${before} to ${after}`);
    }
    return {
      stdout: out.length ? out.join("\n") + "\n" : "",
      stderr: err.length ? err.join("\n") + "\n" : "",
      code: err.length ? 255 : 0,
    };
  };
  C.matchpathcon = (argv, ctx) => {
    const e = noPolicy(ctx, "matchpathcon");
    if (e) return e;
    const { f, pos } = opts(argv);
    if (!pos.length)
      return fail(
        "usage:  matchpathcon [-V] [-N] [-h] [-P policy_root_path] [-n] [-m type] [-f file_contexts_file] [-p prefix] path...",
      );
    const out = [];
    for (const a of pos) {
      const p = VFS.norm(a, ctx.shell.cwd || "/");
      const lab = `system_u:object_r:${S().defaultType(ctx.host, p)}:s0`;
      if (f.V) {
        const now = ctx.vfs.lnode(p) ? S().label(ctx.host, p) : null;
        out.push(
          !now || now.split(":")[2] === lab.split(":")[2]
            ? `${p} verified.`
            : `${p} has context ${now}, should be ${lab}`,
        );
      } else out.push(f.n ? lab : `${p}\t${lab}`);
    }
    return ok(out.join("\n") + "\n");
  };

  /* ---------------------------------------------------------------- semanage */
  const SEMANAGE_USAGE = `usage: semanage [-h]
                {import,export,login,user,port,ibpkey,ibendport,interface,module,node,fcontext,boolean,permissive,dontaudit}
                ...
semanage: error: the following arguments are required: subcommand
`;
  // a new rule changes what restorecon would set, not the labels files already carry: pin those first
  function pinLabels(h, change) {
    const before = new Map();
    for (const [p, n] of h.vfs.nodes) if (!n.secon) before.set(p, S().defaultType(h, p));
    change();
    for (const [p, t] of before) if (S().defaultType(h, p) !== t) h.vfs.lnode(p).secon = t;
  }
  function semanageFcontext(ctx, f, pos) {
    const h = ctx.host;
    const se = S().state(h);
    if (f.l || f.list) {
      const rows = [];
      const head = "SELinux fcontext".padEnd(51) + "type".padEnd(19) + "Context\n";
      if (!f.C)
        for (const [re, t] of S().FC_TEXT)
          rows.push(re.padEnd(51) + "all files".padEnd(19) + `system_u:object_r:${t}:s0`);
      const local = se.fc.map((x) => x.text.padEnd(51) + "all files".padEnd(19) + `system_u:object_r:${x.type}:s0`);
      if (f.C)
        return ok(
          local.length
            ? "SELinux fcontext".padEnd(51) + "type".padEnd(19) + "Context\n\n" + local.join("\n") + "\n"
            : "",
        );
      return ok(
        head +
          "\n" +
          rows.join("\n") +
          "\n" +
          (local.length ? "\nSELinux Local fcontext customizations\n\n" + local.join("\n") + "\n" : ""),
      );
    }
    if (!root(ctx)) return fail("ValueError: SELinux policy is not managed or store cannot be accessed.");
    const spec = pos[0];
    if (!spec)
      return fail(
        "usage: semanage fcontext [-h] [-n] [-N] [-S {targeted,minimum,mls}] [ -a | -d | -m | -l | -D | -E ] [-e EQUAL | -f {a,f,d,c,b,s,l,p} | -s SEUSER | -t TYPE | -r RANGE] [file_spec]\nsemanage fcontext: error: the following arguments are required: file_spec",
      );
    const i = se.fc.findIndex((x) => x.text === spec);
    if (f.d || f.delete) {
      if (i < 0) {
        if (S().FC_TEXT.some((x) => x[0] === spec))
          return fail(`ValueError: File context for ${spec} is defined in policy, cannot be deleted`);
        return fail(`ValueError: File context for ${spec} is not defined`);
      }
      pinLabels(h, () => se.fc.splice(i, 1));
      return ok("");
    }
    const type = f.t || f.type;
    if (!(f.a || f.add || f.m || f.modify))
      return fail(
        "semanage fcontext: error: one of the arguments -a/--add -d/--delete -m/--modify -l/--list is required",
      );
    if (!type) return fail("ValueError: SELinux Type is required");
    if (!fileTypes().has(type)) return fail(`ValueError: Type ${type} is invalid, must be a file or device type`);
    if (!spec.startsWith("/")) return fail(`ValueError: File spec ${spec} must be an absolute path`);
    let re;
    try {
      re = new RegExp("^" + spec + "$");
    } catch {
      return fail(`ValueError: Invalid file specification: ${spec}`);
    }
    if (f.a || f.add) {
      if (i >= 0 || S().FC_TEXT.some((x) => x[0] === spec))
        return fail(`ValueError: File context for ${spec} already defined`);
      pinLabels(h, () => se.fc.push({ re, text: spec, type }));
    } else {
      if (i < 0) return fail(`ValueError: File context for ${spec} is not defined`);
      pinLabels(h, () => (se.fc[i] = { re, text: spec, type }));
    }
    return ok("");
  }
  function semanagePort(ctx, f, pos) {
    const h = ctx.host;
    const se = S().state(h);
    const proto = f.p || f.proto;
    if (f.l || f.list) {
      const types = f.C
        ? Object.keys(se.ports)
        : [...new Set(Object.keys(S().PORTS).concat(Object.keys(se.ports)))].sort();
      const rows = [];
      for (const t of types)
        for (const pr of ["tcp", "udp"]) {
          const list = f.C ? (se.ports[t] && se.ports[t][pr]) || [] : S().portsOf(h, t, pr);
          if (list.length) rows.push(t.padEnd(31) + pr.padEnd(9) + list.join(", "));
        }
      return ok(
        rows.length
          ? "SELinux Port Type".padEnd(31) + "Proto".padEnd(9) + "Port Number\n\n" + rows.join("\n") + "\n"
          : "",
      );
    }
    if (!root(ctx)) return fail("ValueError: SELinux policy is not managed or store cannot be accessed.");
    const port = pos[0];
    if (!port) return fail("semanage port: error: the following arguments are required: port");
    if (!/^\d+(-\d+)?$/.test(port) || port.split("-").some((n) => Number(n) > 65535))
      return fail(`ValueError: Invalid Port`);
    if (!proto) return fail("ValueError: Protocol udp or tcp is required");
    if (!["tcp", "udp", "dccp", "sctp"].includes(proto))
      return fail(`ValueError: Protocol has to be one of udp, tcp, dccp, sctp`);
    const owner = Object.keys(se.ports).find((t) => ((se.ports[t] || {})[proto] || []).map(String).includes(port));
    if (f.d || f.delete) {
      if (!owner) {
        if (Object.values(S().PORTS).some((x) => (x[proto] || []).map(String).includes(port)))
          return fail(`ValueError: Port ${proto}/${port} is defined in policy, cannot be deleted`);
        return fail(`ValueError: Port ${proto}/${port} is not defined`);
      }
      se.ports[owner][proto] = se.ports[owner][proto].filter((x) => String(x) !== port);
      if (!se.ports[owner][proto].length) delete se.ports[owner][proto];
      if (!Object.keys(se.ports[owner]).length) delete se.ports[owner];
      return ok("");
    }
    if (!(f.a || f.add || f.m || f.modify))
      return fail("semanage port: error: one of the arguments -a/--add -d/--delete -m/--modify -l/--list is required");
    const type = f.t || f.type;
    if (!type) return fail("ValueError: Type is required");
    if (!portTypes().includes(type)) return fail(`ValueError: Type ${type} is invalid, must be a port type`);
    const inPolicy = Object.values(S().PORTS).some((x) => (x[proto] || []).map(String).includes(port));
    if ((f.a || f.add) && (owner || inPolicy)) return fail(`ValueError: Port ${proto}/${port} already defined`);
    if ((f.m || f.modify) && !owner && !inPolicy) return fail(`ValueError: Port ${proto}/${port} is not defined`);
    if (owner) se.ports[owner][proto] = se.ports[owner][proto].filter((x) => String(x) !== port);
    se.ports[type] = se.ports[type] || {};
    se.ports[type][proto] = [/^\d+$/.test(port) ? Number(port) : port].concat(se.ports[type][proto] || []);
    return ok("");
  }
  C.semanage = (argv, ctx) => {
    const e = noPolicy(ctx, "semanage");
    if (e) return e;
    const [sub, ...rest] = argv;
    if (!sub || sub === "-h" || sub === "--help")
      return sub ? ok(SEMANAGE_USAGE.split("semanage: error")[0]) : fail(SEMANAGE_USAGE, 2);
    const { f, pos } = opts(rest, "tpfs", ["type", "proto", "ftype"]);
    if (sub === "fcontext") return semanageFcontext(ctx, f, pos);
    if (sub === "port") return semanagePort(ctx, f, pos);
    if (sub === "boolean") {
      if (f.l || f.list) {
        const rows = Object.entries(S().BOOLS)
          .filter(([b]) => !f.C || b in S().state(ctx.host).boolsP)
          .map(([b, [def, desc]]) => {
            const now = S().bool(ctx.host, b) ? "on" : "off";
            const kept =
              b in S().state(ctx.host).boolsP ? (S().state(ctx.host).boolsP[b] ? "on" : "off") : def ? "on" : "off";
            return b.padEnd(40) + `(${now.padEnd(3)},${kept.padStart(4)})`.padEnd(12) + " " + desc;
          });
        return ok("SELinux boolean".padEnd(40) + "State  Default Description\n\n" + rows.join("\n") + "\n");
      }
      if (!root(ctx)) return fail("ValueError: SELinux policy is not managed or store cannot be accessed.");
      const b = pos[0];
      if (!b || !(b in S().BOOLS)) return fail(`ValueError: Boolean ${b || ""} is not defined`);
      if (!(f["1"] || f.on || f["0"] || f.off)) return fail("ValueError: Requires 1 or 0");
      const v = !!(f["1"] || f.on);
      S().state(ctx.host).bools[b] = v;
      S().state(ctx.host).boolsP[b] = v;
      return ok("");
    }
    if (
      [
        "login",
        "user",
        "module",
        "node",
        "interface",
        "permissive",
        "dontaudit",
        "import",
        "export",
        "ibpkey",
        "ibendport",
      ].includes(sub)
    )
      return fail(`semanage ${sub}: this lab does not model this part of the policy`);
    return fail(`usage: semanage [-h]\nsemanage: error: argument subcommand: invalid choice: '${sub}'`, 2);
  };

  /* ---------------------------------------------------------------- booleans */
  C.getsebool = (argv, ctx) => {
    if (ctx.pod || ctx.container) return fail("bash: getsebool: command not found", 127);
    if (!S().active(ctx.host)) return fail("getsebool:  SELinux is disabled");
    const all = argv.includes("-a");
    const names = all ? Object.keys(S().BOOLS).sort() : argv.filter((a) => !a.startsWith("-"));
    if (!names.length) return fail("usage:  getsebool -a or getsebool boolean...");
    const out = [],
      err = [];
    for (const b of names)
      if (b in S().BOOLS) out.push(`${b} --> ${S().bool(ctx.host, b) ? "on" : "off"}`);
      else err.push(`Error getting active value for ${b}`);
    return {
      stdout: out.length ? out.join("\n") + "\n" : "",
      stderr: err.length ? err.join("\n") + "\n" : "",
      code: err.length ? 1 : 0,
    };
  };
  C.setsebool = (argv, ctx) => {
    const e = noPolicy(ctx, "setsebool");
    if (e) return e;
    const P = argv.includes("-P");
    const args = argv.filter((a) => a !== "-P" && a !== "-N" && a !== "-V");
    const pairs = [];
    for (let i = 0; i < args.length; i++) {
      const m = /^([^=]+)=(.*)$/.exec(args[i]);
      if (m) pairs.push([m[1], m[2]]);
      else pairs.push([args[i], args[++i]]);
    }
    if (!pairs.length || pairs.some(([, v]) => v === undefined))
      return fail("usage:  setsebool [ -NPV ] boolean value | bool1=val1 bool2=val2...");
    if (!root(ctx)) return fail("Could not change active booleans.  Please try as root: Permission denied");
    for (const [b, v] of pairs) {
      const val = { 1: true, on: true, true: true, 0: false, off: false, false: false }[String(v).toLowerCase()];
      if (val === undefined) return fail(`Illegal value for boolean ${b}=${v}`);
      if (!(b in S().BOOLS)) return fail("Could not change active booleans: Invalid boolean");
    }
    for (const [b, v] of pairs) {
      const val = ["1", "on", "true"].includes(String(v).toLowerCase());
      S().state(ctx.host).bools[b] = val;
      if (P) S().state(ctx.host).boolsP[b] = val;
    }
    return ok("");
  };

  /* ---------------------------------------------------------------- policy modules */
  C.semodule = (argv, ctx) => {
    const e = noPolicy(ctx, "semodule");
    if (e) return e;
    const se = S().state(ctx.host);
    se.modules = se.modules || {};
    const { f } = opts(argv, "ir", ["install", "remove"]);
    if (f.l || f.list)
      return ok(Object.keys(se.modules).sort().join("\n") + (Object.keys(se.modules).length ? "\n" : ""));
    if (!root(ctx))
      return fail(
        "libsemanage.semanage_create_store: Could not read from module store, active modules subdirectory at /var/lib/selinux/targeted/active/modules. (Permission denied).\nsemodule:  Could not connect to policy handler",
      );
    const inst = f.i || f.install;
    if (inst) {
      const p = ctx.resolve(inst);
      const te = ctx.vfs.read(p.replace(/\.pp$/, ".te"));
      if (!ctx.vfs.isFile(p) || te == null)
        return fail(
          `libsemanage.map_compressed_file: Unable to open ${inst}\n (No such file or directory).\nsemodule:  Failed on ${inst}!`,
        );
      const name = p.split("/").pop().replace(/\.pp$/, "");
      se.modules[name] = [...te.matchAll(/^allow (\w+) (\w+):(\w+) \{?\s*([\w ]+?)\s*\}?;/gm)].map((m) => ({
        domain: m[1],
        type: m[2],
        tclass: m[3],
        perms: m[4].split(/\s+/),
      }));
      return ok("");
    }
    const rm = f.r || f.remove;
    if (rm) {
      if (!se.modules[rm])
        return fail(
          `libsemanage.semanage_direct_remove_key: Unable to remove module ${rm} at priority 400. (No such file or directory).\nsemodule:  Failed!`,
        );
      delete se.modules[rm];
      return ok("");
    }
    return fail(
      "usage:  semodule [option]... MODE...\nChoose one of:\n  -i,--install=MODULE_PKG   install a new module\n  -r,--remove=MODULE_NAME   remove existing module at desired priority\n  -l,--list-modules=[KIND]  display list of installed modules",
    );
  };

  /* ---------------------------------------------------------------- audit log */
  // the records of the audit log grouped by event: [{id, time, lines: [...]}]
  function events(h) {
    const text = h.vfs.read("/var/log/audit/audit.log") || "";
    const byId = new Map();
    for (const l of text.split("\n")) {
      const m = /msg=audit\(([\d.]+):(\d+)\)/.exec(l);
      if (!m) continue;
      const id = `${m[1]}:${m[2]}`;
      if (!byId.has(id)) byId.set(id, { id, serial: m[2], time: Number(m[1]) * 1000, lines: [] });
      byId.get(id).lines.push(l);
    }
    return [...byId.values()];
  }
  const auditDenied = (ctx, name) =>
    ctx.pod || ctx.container
      ? fail(`bash: ${name}: command not found`, 127)
      : !root(ctx)
        ? fail(
            "Error opening config file (Permission denied)\nNOTE - using built-in logs: /var/log/audit/audit.log\nError opening /var/log/audit/audit.log (Permission denied)",
          )
        : !S().on(ctx.host)
          ? fail(`bash: ${name}: command not found`, 127)
          : null;
  const pad2 = (n) => String(n).padStart(2, "0");
  // audit times are local time on the host; the lab's clock is shown as is (UTC)
  const ctime = (t) => {
    const d = new Date(t);
    const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return `${DAY[d.getUTCDay()]} ${MON[d.getUTCMonth()]} ${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())} ${d.getUTCFullYear()}`;
  };
  const slashTime = (t) => {
    const d = new Date(t);
    return `${pad2(d.getUTCMonth() + 1)}/${pad2(d.getUTCDate())}/${d.getUTCFullYear()} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
  };
  function since(ctx, ts) {
    const now = ctx.world.now();
    if (!ts) return -Infinity;
    if (ts === "recent") return now - 10 * 60 * 1000;
    if (ts === "this-hour") return now - (now % 3600000);
    if (ts === "today" || ts === "boot") return ts === "boot" ? ctx.host.bootAt || -Infinity : now - (now % 86400000);
    if (ts === "yesterday") return now - (now % 86400000) - 86400000;
    if (ts === "this-week" || ts === "week-ago") return now - 7 * 86400000;
    return null;
  }
  C.ausearch = (argv, ctx) => {
    const d = auditDenied(ctx, "ausearch");
    if (d) return d;
    // -ts / -te are single options with two letters
    const { f } = opts(
      argv.map((a) => (/^-t[se]$/.test(a) ? "-" + a : a)),
      "mckp",
      ["message", "comm", "start", "ts", "te", "key", "success"],
    );
    const type = (f.m || f.message || "").toUpperCase();
    const ts = f.ts || f.start;
    const from = since(ctx, ts);
    if (from === null)
      return fail(
        `Invalid start time (${ts}). Use: recent, boot, today, yesterday, this-week, week-ago, this-month, this-year, or a date`,
      );
    const comm = f.c || f.comm;
    const types = type ? type.split(",") : null;
    if (
      types &&
      types.some(
        (t) => !/^(AVC|USER_AVC|SELINUX_ERR|SYSCALL|USER_LOGIN|USER_AUTH|SERVICE_START|SERVICE_STOP|ALL)$/.test(t),
      )
    )
      return fail(`Invalid message type - ${type}`);
    const evs = events(ctx.host).filter(
      (e) =>
        e.time >= from &&
        (!types || types.includes("ALL") || e.lines.some((l) => types.some((t) => l.startsWith(`type=${t} `)))) &&
        (!comm || e.lines.some((l) => l.includes(` comm="${comm}"`))) &&
        (!f.success || e.lines.some((l) => l.includes(` success=${f.success}`))),
    );
    if (!evs.length) return fail("<no matches>");
    const interp = (l) =>
      f.i || f.interpret
        ? l
            .replace(
              /msg=audit\(([\d.]+):(\d+)\)/,
              (m, t, n) => `msg=audit(${slashTime(Number(t) * 1000)}.${t.split(".")[1]}:${n})`,
            )
            .replace(/arch=c000003e/, "arch=x86_64")
            .replace(/syscall=257\b/, "syscall=openat")
            .replace(/syscall=49\b/, "syscall=bind")
            .replace(/exit=-13\b/, "exit=EACCES(Permission denied)")
            .replace(
              / uid=48 gid=48 euid=48 suid=48 fsuid=48 egid=48 sgid=48 fsgid=48/,
              " uid=apache gid=apache euid=apache suid=apache fsuid=apache egid=apache sgid=apache fsgid=apache",
            )
            .replace(/auid=4294967295/, "auid=unset")
            .replace(/ses=4294967295/, "ses=unset")
        : l;
    if (f.raw) return ok(evs.flatMap((e) => e.lines).join("\n") + "\n");
    return ok(
      evs
        .map(
          (e) =>
            `----\n${f.i || f.interpret ? "type=PROCTITLE msg=audit(" + slashTime(e.time) + "." + e.id.split(":")[0].split(".")[1] + ":" + e.serial + ") : proctitle=/usr/sbin/" + ((/comm="([^"]+)"/.exec(e.lines[0]) || [])[1] || "") + " -DFOREGROUND\n" : "time->" + ctime(e.time) + "\n"}${e.lines.slice().reverse().map(interp).join("\n")}`,
        )
        .join("\n") + "\n",
    );
  };
  C.aureport = (argv, ctx) => {
    const d = auditDenied(ctx, "aureport");
    if (d) return d;
    const { f } = opts(
      argv.map((a) => (/^-t[se]$/.test(a) ? "-" + a : a)),
      "",
      ["ts", "te", "start"],
    );
    const from = since(ctx, f.ts || f.start);
    const avc = S()
      .avcs(ctx.host)
      .filter((a) => a.time >= (from === null ? -Infinity : from));
    const line = "===============================================================";
    if (f.a || f.avc) {
      const rows = avc.map((a, i) => {
        return `${i + 1}. ${slashTime(a.time)} ${a.comm} ${a.scontext} ${a.perm === "name_bind" ? 49 : 257} ${a.tclass} ${a.perm} ${a.tcontext} denied ${a.id.split(":")[1]}`;
      });
      return ok(
        `\nAVC Report\n${line}\n# date time comm subj syscall class permission obj result event\n${line}\n${rows.length ? rows.join("\n") + "\n" : "<no events of interest were found>\n"}\n`,
      );
    }
    const evs = events(ctx.host).filter((e) => e.time >= (from === null ? -Infinity : from));
    const row = (k, v) => `${k}: ${v}`;
    return ok(
      [
        "",
        "Summary Report",
        "======================",
        row(
          "Range of time in logs",
          evs.length ? `${ctime(evs[0].time)} - ${ctime(evs[evs.length - 1].time)}` : "empty",
        ),
        row("Selected time for report", "beginning of logs - now"),
        row("Number of changes in configuration", 0),
        row("Number of changes to accounts, groups, or roles", 0),
        row("Number of logins", 0),
        row("Number of failed logins", 0),
        row("Number of authentications", 0),
        row("Number of failed authentications", 0),
        row("Number of users", 1),
        row("Number of terminals", 1),
        row("Number of host names", 1),
        row("Number of executables", new Set(avc.map((a) => a.comm)).size),
        row("Number of commands", new Set(avc.map((a) => a.comm)).size),
        row("Number of files", new Set(avc.filter((a) => a.name).map((a) => a.name)).size),
        row("Number of AVC's", avc.length),
        row("Number of MAC events", 0),
        row("Number of failed syscalls", avc.length),
        row("Number of anomaly events", 0),
        row("Number of responses to anomaly events", 0),
        row("Number of crypto events", 0),
        row("Number of integrity events", 0),
        row("Number of virt events", 0),
        row("Number of keys", 0),
        row("Number of process IDs", new Set(avc.map((a) => a.raw.replace(/.* pid=(\d+).*/, "$1"))).size),
        row("Number of events", evs.length),
        "",
      ].join("\n"),
    );
  };

  /* ---------------------------------------------------------------- explaining denials */
  // the AVC lines to explain: stdin (ausearch ... | audit2why) or the whole log with -a
  function avcInput(ctx, f, name) {
    if (f.a || f.all) {
      const d = auditDenied(ctx, name);
      if (d) return { err: d };
      return { list: S().avcs(ctx.host) };
    }
    const text = ctx.stdin || "";
    if (!text.trim())
      return { err: fail(`${name}: no input. Use -a to read the audit log, or pipe ausearch output in.`) };
    const tmp = { vfs: { read: () => text } };
    return { list: S().avcs(tmp) };
  }
  // the boolean that would allow a denial (where the policy has one)
  function boolFor(a) {
    const t = (a.tcontext || "").split(":")[2];
    if (a.scontext && a.scontext.includes("httpd_t")) {
      if (t === "httpd_user_content_t") return "httpd_enable_homedirs";
      if (t === "user_home_t") return "httpd_read_user_content";
      if (a.tclass === "tcp_socket" && a.perm === "name_connect") return "httpd_can_network_connect";
    }
    return null;
  }
  C.audit2why = (argv, ctx) => {
    if (ctx.pod || ctx.container) return fail("bash: audit2why: command not found", 127);
    const { f } = opts(argv);
    const r = avcInput(ctx, f, "audit2why");
    if (r.err) return r.err;
    if (!r.list.length) return ok("");
    return ok(
      r.list
        .map((a) => {
          const b = boolFor(a);
          const why = b
            ? `\tWas caused by:\n\tThe boolean ${b} was set incorrectly. \n\tDescription:\n\t${S().BOOLS[b][1]}\n\n\tAllow access by executing:\n\t# setsebool -P ${b} 1`
            : `\tWas caused by:\n\t\tMissing type enforcement (TE) allow rule.\n\n\t\tYou can use audit2allow to generate a loadable module to allow this access.`;
          return `${a.raw}\n\n${why}\n`;
        })
        .join("\n"),
    );
  };
  C.audit2allow = (argv, ctx) => {
    if (ctx.pod || ctx.container) return fail("bash: audit2allow: command not found", 127);
    const { f } = opts(argv, "M");
    const r = avcInput(ctx, f, "audit2allow");
    if (r.err) return r.err;
    const by = {};
    for (const a of r.list) {
      const dom = (a.scontext || "").split(":")[2];
      const t = (a.tcontext || "").split(":")[2];
      const k = `${t}:${a.tclass}`;
      ((by[dom] = by[dom] || {})[k] = by[dom][k] || new Set()).add(a.perm);
    }
    let te = "";
    for (const dom of Object.keys(by)) {
      te += `\n#============= ${dom} ==============\n`;
      for (const [k, perms] of Object.entries(by[dom])) {
        const b = boolFor({ scontext: `x:x:${dom}`, tcontext: `x:x:${k.split(":")[0]}`, tclass: k.split(":")[1] });
        if (b) te += `\n#!!!! This avc can be allowed using the boolean '${b}'\n`;
        te += `allow ${dom} ${k} ${perms.size > 1 ? `{ ${[...perms].join(" ")} }` : [...perms][0]};\n`;
      }
    }
    if (!f.M) return ok(te ? "\n" + te : "");
    const name = f.M;
    if (!/^[\w-]+$/.test(name)) return fail(`audit2allow: module name ${name} is not valid`);
    const types = new Set(
      Object.keys(by).concat(...Object.values(by).map((x) => Object.keys(x).map((k) => k.split(":")[0]))),
    );
    const classes = {};
    for (const x of Object.values(by))
      for (const [k, p] of Object.entries(x))
        (classes[k.split(":")[1]] = classes[k.split(":")[1]] || new Set()).add(...p);
    const body = `\nmodule ${name} 1.0;\n\nrequire {\n${[...types].map((t) => `\ttype ${t};\n`).join("")}${Object.entries(
      classes,
    )
      .map(([c, p]) => `\tclass ${c} { ${[...p].join(" ")} };\n`)
      .join("")}}\n${te}`;
    for (const ext of [".te", ".pp"]) {
      const p = ctx.resolve(name + ext);
      const why = IG.cannotWrite(ctx, p);
      if (why) return fail(`audit2allow: ${name}${ext}: ${why}`);
    }
    ctx.vfs.write(ctx.resolve(name + ".te"), body, { owner: ctx.user, group: ctx.user, mode: 0o644 });
    ctx.vfs.write(ctx.resolve(name + ".pp"), "\u00f9\u008f\u00ff|" + name + " policy package\n", {
      owner: ctx.user,
      group: ctx.user,
      mode: 0o644,
    });
    return ok(
      `******************** IMPORTANT ***********************\nTo make this policy package active, execute:\n\nsemodule -i ${name}.pp\n\n`,
    );
  };
  C.sealert = (argv, ctx) => {
    if (ctx.pod || ctx.container) return fail("bash: sealert: command not found", 127);
    const { f } = opts(argv, "a", ["analyze"]);
    const file = f.a || f.analyze;
    if (!file)
      return fail(
        "Usage: sealert [-a analyze-file] [-l lookup-id] [-h]\nsealert: error: Not enough arguments; -a is required in this lab",
      );
    if (!root(ctx)) return fail(`could not open file ${file}, [Errno 13] Permission denied: '${file}'`);
    const p = ctx.resolve(file);
    if (!ctx.vfs.isFile(p)) return fail(`could not open file ${file}, [Errno 2] No such file or directory: '${file}'`);
    const list = S().avcs({ vfs: { read: () => ctx.vfs.read(p) } });
    const h = ctx.host;
    const seen = new Set();
    const parts = [];
    for (const a of list) {
      const k = `${a.comm} ${a.perm} ${a.tcontext} ${a.name || a.src}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const exe = a.comm === "postgres" ? "/usr/bin/postgres" : `/usr/sbin/${a.comm}`;
      let s;
      if (a.tclass === "tcp_socket" && a.perm === "name_bind") {
        const types =
          {
            httpd: "http_cache_port_t, http_port_t",
            nginx: "http_cache_port_t, http_port_t",
            sshd: "ssh_port_t",
            postgres: "postgresql_port_t",
          }[a.comm] || "PORT_TYPE";
        s = `SELinux is preventing ${exe} from name_bind access on the tcp_socket port ${a.src}.\n\n*****  Plugin bind_ports (92.2 confidence) suggests   ************************\n\nIf you want to allow ${exe} to bind to network port ${a.src}\nThen you need to modify the port type.\nDo\n# semanage port -a -t PORT_TYPE -p tcp ${a.src}\n    where PORT_TYPE is one of the following: ${types}.\n\n*****  Plugin catchall (7.83 confidence) suggests   **************************\n\nIf you believe that ${a.comm} should be allowed name_bind access on the port ${a.src} tcp_socket by default.\nThen you should report this as a bug.\nYou can generate a local policy module to allow this access.\nDo\nallow this access for now by executing:\n# ausearch -c '${a.comm}' --raw | audit2allow -M my-${a.comm}\n# semodule -X 300 -i my-${a.comm}.pp\n`;
      } else {
        // which file: search the host for the name (the AVC only has the last path part)
        const path =
          ctx.vfs.walk("/").find((x) => x.split("/").pop() === a.name && S().label(h, x) === a.tcontext) || a.name;
        const want = path.startsWith("/") ? S().defaultType(h, path) : null;
        const b = boolFor(a);
        s = `SELinux is preventing ${exe} from ${a.perm} access on the ${a.tclass} ${a.name}.\n\n`;
        if (want && want !== (a.tcontext || "").split(":")[2])
          s += `*****  Plugin restorecon (99.5 confidence) suggests   ************************\n\nIf you want to fix the label.\n${path} default label should be ${want}.\nThen you can run restorecon. The access attempt may have been stopped due to insufficient permissions to access a parent directory in which case try to change the following command accordingly.\nDo\n# /sbin/restorecon -v ${path}\n\n`;
        if (b)
          s += `*****  Plugin catchall_boolean (7.83 confidence) suggests   ******************\n\nIf you want to allow httpd to read user content\nThen you must tell SELinux about this by enabling the '${b}' boolean.\n\nDo\nsetsebool -P ${b} 1\n\n`;
        s += `*****  Plugin catchall (1.41 confidence) suggests   **************************\n\nIf you believe that ${a.comm} should be allowed ${a.perm} access on the ${a.name} ${a.tclass} by default.\nThen you should report this as a bug.\nYou can generate a local policy module to allow this access.\nDo\nallow this access for now by executing:\n# ausearch -c '${a.comm}' --raw | audit2allow -M my-${a.comm}\n# semodule -X 300 -i my-${a.comm}.pp\n`;
      }
      parts.push(
        `--------------------------------------------------------------------------------\n\n${s}\nAdditional Information:\nSource Context                ${a.scontext}\nTarget Context                ${a.tcontext}\nTarget Objects                ${a.name || "port " + a.src} [ ${a.tclass} ]\nSource                        ${a.comm}\nPolicy Type                   targeted\nEnforcing Mode                ${MODE[S().state(h).mode]}\n`,
      );
    }
    return ok(`${"100% done"}\nfound ${parts.length} alerts in ${file}\n${parts.join("\n")}`);
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
