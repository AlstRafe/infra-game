#!/usr/bin/env node
/* Regression tests for SELinux and the audit log on the RHEL hosts (sim/selinux.js, cmd/selinux.js):
 * modes, labels kept by mv and fixed by restorecon/chcon/semanage fcontext, port types and httpd's bind,
 * booleans, AVC records read by ausearch/aureport/audit2why/audit2allow/sealert, policy modules,
 * ls/ps/id -Z, a reboot reading /etc/selinux/config, and Ubuntu (no policy).
 * Each case runs in a fresh world: a bastion, an RHEL host "rh" with httpd on port 80 serving
 * /var/www/html, a site prepared in ec2-user's home, and an Ubuntu host "ub".
 * Usage: node tests/run-selinux.js [filter] [-v] */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const scripts = [...html.matchAll(/<script src="\.\/(js\/[^"]+)"/g)]
  .map((m) => m[1])
  .filter((s) => !s.startsWith("js/ui/") && !s.startsWith("js/game/missions/"));
const ctx = vm.createContext({ console, Buffer, Date, Math, JSON, TextEncoder, TextDecoder, setTimeout, clearTimeout });
ctx.globalThis = ctx;
for (const s of scripts) vm.runInContext(fs.readFileSync(path.join(root, s), "utf8"), ctx, { filename: s });
const IG = ctx.IG;
const args = process.argv.slice(2);
const verbose = args.includes("-v");
const filter = args.find((a) => !a.startsWith("-"));
let pass = 0,
  fail = 0;
const SITE = "/home/ec2-user/site";

function fresh() {
  IG.clock.offset = 0;
  const w = new IG.World();
  w.bootstrap = true;
  w.addHost("rh", { os: "rhel", user: "ec2-user", ip: "10.0.1.91", pkgs: ["httpd"], services: { httpd: "active" } });
  w.addHost("ub", { user: "ubuntu", ip: "10.0.1.92", pkgs: ["nginx"], services: { nginx: "active" } });
  const h = w.hosts.rh;
  h.vfs.write("/etc/httpd/conf/httpd.conf", 'Listen 80\nDocumentRoot "/var/www/html"\n', { mkdirs: true });
  h.vfs.write("/var/www/html/index.html", "ok\n", { mkdirs: true });
  const own = { owner: "ec2-user", group: "ec2-user", mkdirs: true, mode: 0o644 };
  h.vfs.write(SITE + "/index.html", "site\n", own);
  h.vfs.write(SITE + "/a/b.css", "b\n", own);
  w.reconcile();
  w.bootstrap = false;
  const sh = new IG.Shell(w);
  sh.exec("ssh rh");
  return { w, sh, h };
}
const run = (sh, line) => {
  const r = sh.exec(line);
  const text = (r.chunks || []).map((c) => c.text).join("");
  return { code: r.code, out: text.replace(/\x1b\[[\d;]*[mK]/g, "") };
};
const S = IG.selinux;
const MOVE = `sudo mv ${SITE} /var/www/site`;
const PORT = "sudo sed -i 's/^Listen 80$/Listen 8081/' /etc/httpd/conf/httpd.conf";

/* [name, commands (last one is checked), expected (string | RegExp | {re, out, code}), extra check(w, h)] */
const CASES = [
  // ---- modes
  ["getenforce", ["getenforce"], "Enforcing"],
  ["setenforce needs root", ["setenforce 0"], { re: /security_setenforce\(\) failed:  Permission denied/, code: 1 }],
  ["setenforce 0", ["sudo setenforce 0", "getenforce"], "Permissive"],
  ["setenforce word", ["sudo setenforce permissive", "sudo setenforce Enforcing", "getenforce"], "Enforcing"],
  ["setenforce bad", ["sudo setenforce 2"], { re: /^usage:  setenforce/, code: 1 }],
  [
    "sestatus",
    ["sudo setenforce 0", "sestatus | grep -i mode"],
    /Current mode:\s+permissive\nMode from config file:\s+enforcing/,
  ],
  ["selinuxenabled", ["selinuxenabled; echo $?"], "0"],
  ["config file", ["grep ^SELINUX= /etc/selinux/config"], "SELINUX=enforcing"],
  // ---- labels
  [
    "default label",
    ["ls -Z /var/www/html/index.html"],
    "system_u:object_r:httpd_sys_content_t:s0 /var/www/html/index.html",
  ],
  ["home label", [`ls -Z ${SITE}/index.html`], `unconfined_u:object_r:user_home_t:s0 ${SITE}/index.html`],
  [
    "mv keeps the label",
    [MOVE, "ls -Z /var/www/site/a/b.css"],
    "unconfined_u:object_r:user_home_t:s0 /var/www/site/a/b.css",
  ],
  [
    "cp takes the new place's label",
    [`sudo cp ${SITE}/index.html /var/www/html/x.html`, "ls -Z /var/www/html/x.html"],
    /httpd_sys_content_t/,
  ],
  [
    "ls -lZ column",
    [MOVE, "ls -lZ /var/www/site/index.html"],
    /^-rw-r--r-- 1 ec2-user ec2-user unconfined_u:object_r:user_home_t:s0 5 /,
  ],
  [
    "403 for a wrong label",
    [
      MOVE,
      "sudo sed -i 's#/var/www/html#/var/www/site#' /etc/httpd/conf/httpd.conf",
      "curl -s -o /dev/null -w '%{http_code}' localhost/",
    ],
    "403",
  ],
  [
    "the denial is logged",
    [
      MOVE,
      "sudo sed -i 's#/var/www/html#/var/www/site#' /etc/httpd/conf/httpd.conf",
      "curl -s localhost/ >/dev/null",
      "sudo ausearch -m avc | grep -c 'denied  { read }'",
    ],
    "1",
  ],
  [
    "restorecon -Rv",
    [MOVE, "sudo restorecon -Rv /var/www/site"],
    /^Relabeled \/var\/www\/site from unconfined_u:object_r:user_home_t:s0 to unconfined_u:object_r:httpd_sys_content_t:s0\nRelabeled \/var\/www\/site\/a from [\s\S]*\/var\/www\/site\/index.html from/,
  ],
  [
    "restorecon then 200",
    [
      MOVE,
      "sudo sed -i 's#/var/www/html#/var/www/site#' /etc/httpd/conf/httpd.conf",
      "sudo restorecon -R /var/www/site",
      "curl -s localhost/",
    ],
    "site",
  ],
  [
    "restorecon needs root",
    [MOVE, "restorecon /var/www/site/index.html"],
    { re: /Could not set context for \/var\/www\/site\/index.html:  Operation not permitted/, code: 255 },
  ],
  ["restorecon nothing to do", ["sudo restorecon -v /var/www/html/index.html"], ""],
  [
    "restorecon -n changes nothing",
    [MOVE, "sudo restorecon -n -R /var/www/site", "ls -Z /var/www/site/index.html"],
    /user_home_t/,
  ],
  [
    "restorecon -F resets the user",
    [MOVE, "sudo restorecon -F -R /var/www/site", "ls -Z /var/www/site/index.html"],
    "system_u:object_r:httpd_sys_content_t:s0 /var/www/site/index.html",
  ],
  [
    "restorecon missing",
    ["sudo restorecon /nope"],
    { re: /lstat\(\/nope\) failed: No such file or directory/, code: 255 },
  ],
  [
    "chcon -t",
    [MOVE, "sudo chcon -t httpd_sys_content_t /var/www/site/index.html", "ls -Z /var/www/site/index.html"],
    /httpd_sys_content_t/,
  ],
  ["chcon bad type", [MOVE, "sudo chcon -t nope_t /var/www/site/index.html"], { re: /Invalid argument/, code: 1 }],
  [
    "chcon by others",
    ["chcon -t httpd_sys_content_t /var/www/html/index.html"],
    { re: /Operation not permitted/, code: 1 },
  ],
  [
    "chcon --reference -R",
    [MOVE, "sudo chcon -R --reference=/var/www/html /var/www/site", "ls -Z /var/www/site/a/b.css"],
    /httpd_sys_content_t/,
  ],
  [
    "chcon is undone by restorecon",
    ["sudo chcon -t tmp_t /var/www/html/index.html", "sudo restorecon -v /var/www/html/index.html"],
    /from system_u:object_r:tmp_t:s0 to system_u:object_r:httpd_sys_content_t:s0/,
  ],
  // ---- file context rules
  [
    "semanage fcontext -a then restorecon",
    [
      "sudo mkdir -p /srv/shop",
      "sudo touch /srv/shop/i.html",
      "sudo semanage fcontext -a -t httpd_sys_content_t '/srv/shop(/.*)?'",
      "sudo restorecon -Rv /srv/shop",
    ],
    /Relabeled \/srv\/shop\/i.html from system_u:object_r:default_t:s0 to system_u:object_r:httpd_sys_content_t:s0/,
  ],
  [
    "fcontext twice",
    [
      "sudo semanage fcontext -a -t httpd_sys_content_t '/srv/x(/.*)?'",
      "sudo semanage fcontext -a -t httpd_sys_content_t '/srv/x(/.*)?'",
    ],
    { re: /already defined/, code: 1 },
  ],
  [
    "fcontext bad type",
    ["sudo semanage fcontext -a -t nope_t '/srv/x(/.*)?'"],
    { re: /must be a file or device type/, code: 1 },
  ],
  [
    "fcontext needs root",
    ["semanage fcontext -a -t httpd_sys_content_t '/srv/x'"],
    { re: /not managed or store cannot be accessed/, code: 1 },
  ],
  [
    "fcontext -l -C",
    ["sudo semanage fcontext -a -t httpd_sys_content_t '/srv/x(/.*)?'", "sudo semanage fcontext -l -C | tail -1"],
    /^\/srv\/x\(\/\.\*\)\?\s+all files\s+system_u:object_r:httpd_sys_content_t:s0$/,
  ],
  [
    "fcontext -d",
    [
      "sudo semanage fcontext -a -t httpd_sys_content_t '/srv/x'",
      "sudo semanage fcontext -d '/srv/x'",
      "matchpathcon /srv/x",
    ],
    "/srv/x\tsystem_u:object_r:default_t:s0",
  ],
  ["matchpathcon", ["matchpathcon /var/www/html/a"], "/var/www/html/a\tsystem_u:object_r:httpd_sys_content_t:s0"],
  [
    "matchpathcon -V",
    [MOVE, "matchpathcon -V /var/www/site/index.html"],
    /has context unconfined_u:object_r:user_home_t:s0, should be system_u:object_r:httpd_sys_content_t:s0/,
  ],
  // ---- ports
  [
    "httpd cannot bind 8081",
    [PORT, "sudo systemctl restart httpd"],
    { code: 1 },
    (w, h) => h.svcState("httpd") === "failed",
  ],
  [
    "journal says why",
    [PORT, "sudo systemctl restart httpd", "sudo journalctl -u httpd -n 10 | grep -c 'Permission denied: AH00072'"],
    "2",
  ],
  [
    "name_bind AVC",
    [PORT, "sudo systemctl restart httpd", "sudo ausearch -m avc -c httpd | grep -o 'name_bind.*src=8081'"],
    'name_bind } for  pid=2579 comm="httpd" src=8081',
  ],
  [
    "port -a then start",
    [
      PORT,
      "sudo semanage port -a -t http_port_t -p tcp 8081",
      "sudo systemctl restart httpd",
      "curl -s localhost:8081/",
    ],
    "ok",
  ],
  [
    "http_cache_port_t is fine",
    [
      "sudo sed -i 's/^Listen 80$/Listen 8080/' /etc/httpd/conf/httpd.conf",
      "sudo systemctl restart httpd",
      "curl -s localhost:8080/",
    ],
    "ok",
  ],
  [
    "permissive binds but logs",
    [PORT, "sudo setenforce 0", "sudo systemctl restart httpd", "sudo ausearch -m avc | grep -c permissive=1"],
    "1",
    (w, h) => h.svcState("httpd") === "active",
  ],
  [
    "port -l",
    [PORT, "sudo semanage port -a -t http_port_t -p tcp 8081", "semanage port -l | grep '^http_port_t'"],
    /^http_port_t\s+tcp\s+8081, 80, 81, 443/,
  ],
  [
    "port defined",
    ["sudo semanage port -a -t http_port_t -p tcp 443"],
    { re: /Port tcp\/443 already defined/, code: 1 },
  ],
  [
    "port -m moves a policy port",
    ["sudo semanage port -m -t http_port_t -p tcp 9090", "semanage port -l | grep ^http_port_t"],
    /9090/,
  ],
  [
    "port needs proto",
    ["sudo semanage port -a -t http_port_t 8081"],
    { re: /Protocol udp or tcp is required/, code: 1 },
  ],
  ["port bad type", ["sudo semanage port -a -t nope_t -p tcp 8081"], { re: /must be a port type/, code: 1 }],
  [
    "port -d local",
    ["sudo semanage port -a -t http_port_t -p tcp 8081", "sudo semanage port -d -p tcp 8081", "semanage port -l -C"],
    "",
  ],
  ["port -d policy", ["sudo semanage port -d -p tcp 80"], { re: /defined in policy, cannot be deleted/, code: 1 }],
  // ---- booleans
  ["getsebool", ["getsebool httpd_can_network_connect"], "httpd_can_network_connect --> off"],
  ["getsebool unknown", ["getsebool nope"], { re: /Error getting active value for nope/, code: 1 }],
  [
    "setsebool",
    ["sudo setsebool httpd_can_network_connect on", "getsebool httpd_can_network_connect"],
    "httpd_can_network_connect --> on",
  ],
  ["setsebool needs root", ["setsebool httpd_can_network_connect on"], { re: /Permission denied/, code: 1 }],
  ["setsebool invalid", ["sudo setsebool nope on"], { re: /Invalid boolean/, code: 1 }],
  ["setsebool a=b", ["sudo setsebool httpd_use_nfs=1", "getsebool httpd_use_nfs"], "httpd_use_nfs --> on"],
  [
    "boolean lets httpd read homes",
    [
      MOVE,
      "sudo sed -i 's#/var/www/html#/var/www/site#' /etc/httpd/conf/httpd.conf",
      "sudo setsebool httpd_read_user_content 1",
      "curl -s localhost/",
    ],
    "site",
  ],
  [
    "setsebool without -P is gone after reboot",
    [
      "sudo setsebool httpd_use_nfs on",
      "sudo setsebool -P httpd_can_network_connect on",
      "sudo reboot",
      "ssh rh",
      "getsebool httpd_use_nfs httpd_can_network_connect",
    ],
    "httpd_use_nfs --> off\nhttpd_can_network_connect --> on",
  ],
  // ---- reboot
  ["reboot reads the config", ["sudo setenforce 0", "sudo reboot", "ssh rh", "getenforce"], "Enforcing"],
  [
    "config permissive",
    [
      "sudo sed -i 's/^SELINUX=enforcing/SELINUX=permissive/' /etc/selinux/config",
      "sudo reboot",
      "ssh rh",
      "getenforce",
    ],
    "Permissive",
  ],
  [
    "reboot fails httpd on 8081",
    [PORT, "sudo setenforce 0", "sudo systemctl restart httpd", "sudo reboot", "ssh rh", "systemctl is-active httpd"],
    { out: "failed", code: 3 },
  ],
  // ---- the audit log
  ["ausearch needs root", ["ausearch -m avc"], { re: /Permission denied/, code: 1 }],
  ["ausearch nothing", ["sudo ausearch -m avc"], { out: "<no matches>", code: 1 }],
  ["ausearch bad type", ["sudo ausearch -m nope"], { re: /Invalid message type - NOPE/, code: 1 }],
  ["ausearch bad time", ["sudo ausearch -m avc -ts soon"], { re: /Invalid start time/, code: 1 }],
  [
    "ausearch groups events",
    [PORT, "sudo systemctl restart httpd", "sudo ausearch -m avc"],
    /^----\ntime->\w{3} \w{3} \d\d \d\d:\d\d:\d\d \d{4}\ntype=SYSCALL [^\n]+\ntype=AVC /,
  ],
  [
    "ausearch -i",
    [
      PORT,
      "sudo systemctl restart httpd",
      "sudo ausearch -m avc -i | grep -o 'syscall=bind.*exit=EACCES(Permission denied)'",
    ],
    "syscall=bind success=no exit=EACCES(Permission denied)",
  ],
  [
    "ausearch -c filters",
    [PORT, "sudo systemctl restart httpd", "sudo ausearch -m avc -c sshd"],
    { out: "<no matches>", code: 1 },
  ],
  [
    "ausearch -ts recent",
    [PORT, "sudo systemctl restart httpd", "sleep 900", "sudo ausearch -m avc -ts recent"],
    { out: "<no matches>", code: 1 },
  ],
  [
    "aureport -a",
    [PORT, "sudo systemctl restart httpd", "sudo aureport -a | grep '^1\\.'"],
    /^1\. \d\d\/\d\d\/\d{4} \d\d:\d\d:\d\d httpd system_u:system_r:httpd_t:s0 49 tcp_socket name_bind system_u:object_r:unreserved_port_t:s0 denied \d+$/,
  ],
  ["aureport summary", [PORT, "sudo systemctl restart httpd", "sudo aureport | grep AVC"], "Number of AVC's: 1"],
  [
    "audit2why port",
    [PORT, "sudo systemctl restart httpd", "sudo ausearch -m avc | audit2why | grep -c 'Missing type enforcement'"],
    "1",
  ],
  [
    "audit2why boolean",
    [
      MOVE,
      "sudo sed -i 's#/var/www/html#/var/www/site#' /etc/httpd/conf/httpd.conf",
      "curl -s localhost/ >/dev/null",
      "sudo audit2why -a | grep setsebool",
    ],
    "\t# setsebool -P httpd_read_user_content 1",
  ],
  ["audit2why no input", ["audit2why"], { re: /no input/, code: 1 }],
  [
    "audit2allow",
    [PORT, "sudo systemctl restart httpd", "sudo ausearch -m avc --raw | audit2allow"],
    /#============= httpd_t ==============\nallow httpd_t unreserved_port_t:tcp_socket name_bind;/,
  ],
  [
    "audit2allow -M + semodule -i lets it bind",
    [
      PORT,
      "sudo systemctl restart httpd",
      "sudo ausearch -m avc --raw | audit2allow -M myhttpd",
      "sudo semodule -i myhttpd.pp",
      "semodule -l",
      "sudo systemctl restart httpd",
      "systemctl is-active httpd",
    ],
    "active",
    (w, h) => S.moduleAllows(h, "httpd_t", "unreserved_port_t", "tcp_socket", "name_bind"),
  ],
  [
    "semodule -r",
    [
      PORT,
      "sudo systemctl restart httpd",
      "sudo ausearch -m avc --raw | audit2allow -M m1",
      "sudo semodule -i m1.pp",
      "sudo semodule -r m1",
      "semodule -l",
    ],
    "",
  ],
  ["semodule missing", ["sudo semodule -i nope.pp"], { re: /Failed on nope.pp/, code: 1 }],
  [
    "sealert port",
    [PORT, "sudo systemctl restart httpd", "sudo sealert -a /var/log/audit/audit.log | grep '^# semanage'"],
    "# semanage port -a -t PORT_TYPE -p tcp 8081",
  ],
  [
    "sealert label",
    [
      MOVE,
      "sudo sed -i 's#/var/www/html#/var/www/site#' /etc/httpd/conf/httpd.conf",
      "curl -s localhost/ >/dev/null",
      "sudo sealert -a /var/log/audit/audit.log | grep -A1 'default label'",
    ],
    "/var/www/site/index.html default label should be httpd_sys_content_t.\nThen you can run restorecon. The access attempt may have been stopped due to insufficient permissions to access a parent directory in which case try to change the following command accordingly.",
  ],
  ["sealert needs root", ["sealert -a /var/log/audit/audit.log"], { re: /Permission denied/, code: 1 }],
  // ---- -Z everywhere
  ["ps -eZ", ["ps -eZ | grep -m1 httpd"], /^system_u:system_r:httpd_t:s0\s+\d+ \?/],
  ["id -Z", ["id -Z"], "unconfined_u:unconfined_r:unconfined_t:s0-s0:c0.c1023"],
  ["id -Z user", ["id -Z root"], { re: /cannot print security context when user specified/, code: 1 }],
  // ---- Ubuntu has no policy
  ["ubuntu getenforce", ["exit", "ssh ub", "getenforce"], { re: /not found/, code: 127 }],
  ["ubuntu ls -Z", ["exit", "ssh ub", "ls -Z /etc/hostname"], "? /etc/hostname"],
  ["ubuntu id -Z", ["exit", "ssh ub", "id -Z"], { re: /works only on an SELinux-enabled kernel/, code: 1 }],
  [
    "ubuntu mv keeps nothing",
    ["exit", "ssh ub", "sudo cp /etc/hostname /tmp/h", "sudo mv /tmp/h /var/www/html/h"],
    "",
    (w) => !w.hosts.ub.vfs.lnode("/var/www/html/h").secon,
  ],
];

for (const [name, lines, want, check] of CASES) {
  if (filter && !name.includes(filter)) continue;
  const { w, sh, h } = fresh();
  let r;
  for (const l of lines) {
    if (/^sleep (\d+)$/.test(l)) {
      IG.clock.offset += Number(RegExp.$1) * 1000;
      continue;
    }
    r = run(sh, l);
    w.reconcile();
  }
  const out = r.out.replace(/\n$/, "");
  let ok;
  if (want instanceof RegExp) ok = want.test(out);
  else if (typeof want === "string") ok = out === want;
  else
    ok =
      (!want.re || want.re.test(out)) &&
      (want.out === undefined || out === want.out) &&
      (want.code === undefined || r.code === want.code);
  if (ok && check) ok = !!check(w, h);
  if (ok) pass++;
  else fail++;
  if (!ok || verbose)
    console.log(
      `${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n      code ${r.code}\n      ${out.split("\n").slice(0, 20).join("\n      ")}`}`,
    );
}

// ---- the policy functions themselves
{
  const { h } = fresh();
  const t = (name, ok) => {
    if (filter && !name.includes(filter)) return;
    if (ok) pass++;
    else fail++;
    if (!ok || verbose) console.log(`${ok ? "PASS" : "FAIL"}  policy: ${name}`);
  };
  t("most specific rule wins", S.defaultType(h, "/home/ec2-user/.ssh/authorized_keys") === "ssh_home_t");
  t("public_html", S.defaultType(h, "/home/ec2-user/public_html/a") === "httpd_user_content_t");
  t(
    "port types",
    S.portType(h, 80) === "http_port_t" &&
      S.portType(h, 10005) === "http_cache_port_t" &&
      S.portType(h, 8081) === "unreserved_port_t" &&
      S.portType(h, 81) === "http_port_t" &&
      S.portType(h, 1000) === "reserved_port_t",
  );
  t("ubuntu is off", !S.on({ os: "ubuntu" }) && S.webCanRead({ os: "ubuntu" }, "nginx", "/home/x"));
  t(
    "avcs parses",
    (() => {
      S.webCanRead(h, "httpd", SITE + "/index.html");
      const a = S.avcs(h).pop();
      return (
        a.perm === "read" &&
        a.comm === "httpd" &&
        a.name === "index.html" &&
        a.tclass === "file" &&
        /user_home_t/.test(a.tcontext)
      );
    })(),
  );
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
