/* SELinux on the RHEL hosts: file labels (the policy's file contexts, local `semanage fcontext` rules,
 * labels kept by mv and set by chcon), port types, booleans, enforcing/permissive, and the audit log
 * (AVC denials in /var/log/audit/audit.log). Only what the lab's services need is modelled: httpd and
 * nginx reading files and binding ports, sshd's port, and PostgreSQL's port. DOM-free. */
(function (IG) {
  "use strict";
  const U = IG.util;

  // the policy's file contexts that matter here: [path regex, type]; the last match wins (more specific last)
  /** @type {[RegExp, string][]} */
  const FC = [
    [/^\/.*/, "default_t"],
    [/^\/(usr|opt)(\/.*)?$/, "usr_t"],
    [/^\/usr\/(s?bin|libexec)(\/.*)?$/, "bin_t"],
    [/^\/usr\/lib(64)?(\/.*)?$/, "lib_t"],
    [/^\/boot(\/.*)?$/, "boot_t"],
    [/^\/(mnt|media)(\/[^/]*)?$/, "mnt_t"],
    [/^\/srv(\/.*)?$/, "var_t"],
    [/^\/run(\/.*)?$/, "var_run_t"],
    [/^\/proc(\/.*)?$/, "proc_t"],
    [/^\/sys(\/.*)?$/, "sysfs_t"],
    [/^\/dev(\/.*)?$/, "device_t"],
    [/^\/dev\/(nvme\d+n\d+(p\d+)?|dm-\d+|loop\d+)$/, "fixed_disk_device_t"],
    [/^\/dev\/null$/, "null_device_t"],
    [/^\/dev\/zero$/, "zero_device_t"],
    [/^\/dev\/random$/, "random_device_t"],
    [/^\/dev\/urandom$/, "urandom_device_t"],
    [/^\/dev\/tty$/, "devtty_t"],
    [/^\/dev\/tty\d+$/, "tty_device_t"],
    [/^\/dev\/shm(\/.*)?$/, "tmpfs_t"],
    [/^\/(etc)(\/.*)?$/, "etc_t"],
    [/^\/etc\/(passwd|group)$/, "passwd_file_t"],
    [/^\/etc\/shadow$/, "shadow_t"],
    [/^\/etc\/httpd(\/.*)?$/, "httpd_config_t"],
    [/^\/etc\/nginx(\/.*)?$/, "httpd_config_t"],
    [/^\/etc\/ssh(\/.*)?$/, "sshd_key_t"],
    [/^\/etc\/selinux(\/.*)?$/, "selinux_config_t"],
    [/^\/tmp(\/.*)?$/, "tmp_t"],
    [/^\/var(\/.*)?$/, "var_t"],
    [/^\/var\/log(\/.*)?$/, "var_log_t"],
    [/^\/var\/log\/audit(\/.*)?$/, "auditd_log_t"],
    [/^\/var\/log\/(httpd|nginx)(\/.*)?$/, "httpd_log_t"],
    [/^\/var\/lib\/pgsql(\/.*)?$/, "postgresql_db_t"],
    [/^\/var\/www(\/.*)?$/, "httpd_sys_content_t"],
    [/^\/var\/www\/cgi-bin(\/.*)?$/, "httpd_sys_script_exec_t"],
    [/^\/srv\/([^/]*\/)?www(\/.*)?$/, "httpd_sys_content_t"],
    [/^\/usr\/share\/nginx\/html(\/.*)?$/, "httpd_sys_content_t"],
    [/^\/home$/, "home_root_t"],
    [/^\/home\/[^/]+(\/.*)?$/, "user_home_t"],
    [/^\/home\/[^/]+$/, "user_home_dir_t"],
    [/^\/home\/[^/]+\/public_html(\/.*)?$/, "httpd_user_content_t"],
    [/^\/home\/[^/]+\/\.ssh(\/.*)?$/, "ssh_home_t"],
    [/^\/root(\/.*)?$/, "admin_home_t"],
  ];
  // what `semanage fcontext -l` prints for the policy (a few lines of the real thousands)
  const FC_TEXT = [
    ["/var/www(/.*)?", "httpd_sys_content_t"],
    ["/var/www/cgi-bin(/.*)?", "httpd_sys_script_exec_t"],
    ["/srv/([^/]*/)?www(/.*)?", "httpd_sys_content_t"],
    ["/usr/share/nginx/html(/.*)?", "httpd_sys_content_t"],
    ["/var/log/httpd(/.*)?", "httpd_log_t"],
    ["/etc/httpd(/.*)?", "httpd_config_t"],
    ["/var/lib/pgsql(/.*)?", "postgresql_db_t"],
    ["/home/[^/]+(/.*)?", "user_home_t"],
    ["/home/[^/]+/public_html(/.*)?", "httpd_user_content_t"],
    ["/home/[^/]+/\\.ssh(/.*)?", "ssh_home_t"],
    ["/tmp(/.*)?", "tmp_t"],
  ];
  const PORTS = {
    http_port_t: { tcp: [80, 81, 443, 488, 8008, 8009, 8443, 9000] },
    http_cache_port_t: { tcp: [8080, 8118, 8123, "10001-10010"] },
    ssh_port_t: { tcp: [22] },
    postgresql_port_t: { tcp: [5432, 9898] },
    mysqld_port_t: { tcp: [1186, 3306, "63132-63164"] },
    redis_port_t: { tcp: [6379, "16379", "26379"] },
    websm_port_t: { tcp: [9090] },
  };
  const BOOLS = {
    httpd_can_network_connect: [false, "Allow httpd to can network connect"],
    httpd_can_network_connect_db: [false, "Allow httpd to can network connect db"],
    httpd_enable_homedirs: [false, "Allow httpd to enable homedirs"],
    httpd_read_user_content: [false, "Allow httpd to read user content"],
    httpd_use_nfs: [false, "Allow httpd to use nfs"],
    ssh_sysadm_login: [false, "Allow ssh to sysadm login"],
    selinuxuser_execheap: [false, "Allow selinuxuser to execheap"],
  };
  // the types httpd_t may read as web content
  const WEB_READ = [
    "httpd_sys_content_t",
    "httpd_sys_rw_content_t",
    "httpd_sys_ra_content_t",
    "public_content_t",
    "public_content_rw_t",
  ];

  const on = (h) => h && h.os === "rhel" && !h.inside; // the tools in a container do not see the host's policy
  function state(h) {
    if (!h.se)
      h.se = {
        mode: "enforcing", // now (setenforce)
        config: "enforcing", // /etc/selinux/config (after a reboot)
        fc: [], // semanage fcontext -a: [{re, text, type}]
        ports: {}, // semanage port -a: {type: {tcp: [n]}}
        bools: {}, // setsebool (now)
        boolsP: {}, // setsebool -P (kept)
        seq: 1000 + (U.hash(h.name) % 9000),
      };
    return h.se;
  }
  const enforcing = (h) => on(h) && state(h).mode === "enforcing";
  const active = (h) => on(h) && state(h).mode !== "disabled";
  function defaultType(h, path) {
    const s = state(h);
    for (let i = s.fc.length - 1; i >= 0; i--) if (s.fc[i].re.test(path)) return s.fc[i].type;
    let t = "default_t";
    for (const [re, type] of FC) if (re.test(path)) t = type;
    return t;
  }
  // a file's type: the label it carries (mv keeps the old one, chcon sets one) or the policy's default
  function typeOf(h, path) {
    const n = h.vfs.lnode(path);
    return (n && n.secon) || defaultType(h, path);
  }
  function label(h, path) {
    const t = typeOf(h, path);
    const user =
      /^\/(home|root|tmp)\b/.test(path) || (h.vfs.lnode(path) || {}).seuser === "unconfined_u"
        ? "unconfined_u"
        : "system_u";
    return `${user}:object_r:${t}:s0`;
  }
  // mv keeps the label a file had where it was: record it before the move
  function keepOnMove(h, moves) {
    if (!on(h)) return;
    for (const [p, node] of moves) {
      if (!node.secon) node.secon = defaultType(h, p);
      if (/^\/(home|root|tmp)\b/.test(p)) node.seuser = "unconfined_u";
    }
  }
  function portsOf(h, type, proto = "tcp") {
    const base = (PORTS[type] && PORTS[type][proto]) || [];
    const local = (state(h).ports[type] && state(h).ports[type][proto]) || [];
    return local.concat(base);
  }
  const inRange = (spec, port) => {
    const m = /^(\d+)-(\d+)$/.exec(String(spec));
    return m ? port >= Number(m[1]) && port <= Number(m[2]) : Number(spec) === port;
  };
  function portType(h, port, proto = "tcp") {
    for (const t of Object.keys(state(h).ports)) if (portsOf(h, t, proto).some((s) => inRange(s, port))) return t;
    for (const t of Object.keys(PORTS)) if (portsOf(h, t, proto).some((s) => inRange(s, port))) return t;
    return port < 1024 ? "reserved_port_t" : "unreserved_port_t";
  }
  function bool(h, name) {
    const s = state(h);
    return name in s.bools ? s.bools[name] : BOOLS[name] ? BOOLS[name][0] : false;
  }
  // a local policy module (semodule -i of audit2allow's output) that allows this access
  function moduleAllows(h, domain, type, tclass, perm) {
    const mods = state(h).modules || {};
    return Object.values(mods).some((rules) =>
      rules.some((r) => r.domain === domain && r.type === type && r.tclass === tclass && r.perms.includes(perm)),
    );
  }
  // one AVC record (and its SYSCALL line) in the audit log; permissive mode logs but allows
  function avc(h, o) {
    const s = state(h);
    const t = h.world ? h.world.now() : Date.now();
    const id = `${(t / 1000).toFixed(3)}:${s.seq++}`;
    const pid = o.pid || 2400 + (U.hash(o.comm) % 400);
    const permissive = s.mode === "permissive" ? 1 : 0;
    const lines = [
      `type=AVC msg=audit(${id}): avc:  denied  { ${o.perm} } for  pid=${pid} comm="${o.comm}" ${o.what} scontext=system_u:system_r:${o.domain}:s0 tcontext=${o.tcontext} tclass=${o.tclass} permissive=${permissive}`,
      `type=SYSCALL msg=audit(${id}): arch=c000003e syscall=${o.syscall || 257} success=${permissive ? "yes" : "no"} exit=${permissive ? 0 : -13} a0=ffffff9c a1=7f3a2c0 a2=80000 a3=0 items=1 ppid=1 pid=${pid} auid=4294967295 uid=48 gid=48 euid=48 suid=48 fsuid=48 egid=48 sgid=48 fsgid=48 tty=(none) ses=4294967295 comm="${o.comm}" exe="${o.exe}" subj=system_u:system_r:${o.domain}:s0 key=(null)`,
    ];
    const p = "/var/log/audit/audit.log";
    const n = h.vfs.node(p);
    if (n) n.content += lines.join("\n") + "\n";
    else h.vfs.write(p, lines.join("\n") + "\n", { mkdirs: true, owner: "root", group: "root", mode: 0o600 });
    return !permissive;
  }
  // may this web server read this file? false (and an AVC) when the policy says no
  function webCanRead(h, svc, path) {
    if (!active(h)) return true;
    const t = typeOf(h, path);
    if (WEB_READ.includes(t)) return true;
    if (t === "httpd_user_content_t" && bool(h, "httpd_enable_homedirs")) return true;
    if ((t === "user_home_t" || t === "httpd_user_content_t") && bool(h, "httpd_read_user_content")) return true;
    if (moduleAllows(h, "httpd_t", t, "file", "read")) return true;
    const ino = 100000 + (U.hash(path) % 800000);
    return !avc(h, {
      perm: "read",
      comm: svc === "nginx" ? "nginx" : "httpd",
      exe: svc === "nginx" ? "/usr/sbin/nginx" : "/usr/sbin/httpd",
      domain: "httpd_t",
      what: `name="${path.split("/").pop()}" dev="nvme0n1p4" ino=${ino}`,
      tcontext: label(h, path),
      tclass: "file",
    });
  }
  // may this service listen on this port? false (and an AVC) when the port's type is not the service's
  const BIND = {
    httpd: ["httpd_t", ["http_port_t", "http_cache_port_t"]],
    nginx: ["httpd_t", ["http_port_t", "http_cache_port_t"]],
    sshd: ["sshd_t", ["ssh_port_t"]],
    postgresql: ["postgresql_t", ["postgresql_port_t"]],
  };
  function canBind(h, svc, port) {
    if (!active(h) || !BIND[svc]) return true;
    const [domain, types] = BIND[svc];
    const pt = portType(h, port);
    if (types.includes(pt)) return true;
    if (moduleAllows(h, domain, pt, "tcp_socket", "name_bind")) return true;
    return !avc(h, {
      perm: "name_bind",
      comm: svc === "sshd" ? "sshd" : svc === "postgresql" ? "postgres" : svc,
      exe: svc === "postgresql" ? "/usr/bin/postgres" : `/usr/sbin/${svc}`,
      domain,
      what: `src=${port}`,
      tcontext: `system_u:object_r:${pt}:s0`,
      tclass: "tcp_socket",
      syscall: 49,
    });
  }
  // the AVC records of the audit log, newest last: [{raw, time, comm, perm, scontext, tcontext, tclass, name, src}]
  function avcs(h) {
    const text = h.vfs.read("/var/log/audit/audit.log") || "";
    return text
      .split("\n")
      .filter((l) => l.startsWith("type=AVC"))
      .map((raw) => {
        const g = (k) => (new RegExp(`\\b${k}=("?)([^"\\s]+)\\1`).exec(raw) || [])[2];
        return {
          raw,
          time: Number((/audit\(([\d.]+):/.exec(raw) || [])[1]) * 1000,
          id: (/audit\(([\d.:]+)\)/.exec(raw) || [])[1],
          perm: (/\{ ([^}]+) \}/.exec(raw) || [])[1],
          comm: g("comm"),
          name: g("name"),
          src: g("src"),
          scontext: g("scontext"),
          tcontext: g("tcontext"),
          tclass: g("tclass"),
        };
      });
  }

  // a process's domain: services run confined, a login shell's commands unconfined
  const DOMAIN = {
    "httpd": "httpd_t",
    "nginx": "httpd_t",
    "sshd": "sshd_t",
    "postgres": "postgresql_t",
    "postmaster": "postgresql_t",
    "systemd": "init_t",
    "systemd-journald": "syslogd_t",
    "rsyslogd": "syslogd_t",
    "crond": "crond_t",
    "chronyd": "chronyd_t",
    "firewalld": "firewalld_t",
    "auditd": "auditd_t",
    "NetworkManager": "NetworkManager_t",
    "mysqld": "mysqld_t",
    "redis-server": "redis_t",
    "prometheus": "prometheus_t",
  };
  function procLabel(p) {
    if (p.tty && p.tty !== "?") return "unconfined_u:unconfined_r:unconfined_t:s0-s0:c0.c1023";
    const name = p.cmd.replace(/^-/, "").split(/[\s:]/)[0].split("/").pop();
    return `system_u:system_r:${DOMAIN[name] || "unconfined_service_t"}:s0`;
  }

  IG.selinux = {
    WEB_READ,
    procLabel,
    moduleAllows,
    FC,
    FC_TEXT,
    PORTS,
    BOOLS,
    state,
    on,
    active,
    enforcing,
    defaultType,
    typeOf,
    label,
    keepOnMove,
    portsOf,
    portType,
    bool,
    avc,
    avcs,
    webCanRead,
    canBind,
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
