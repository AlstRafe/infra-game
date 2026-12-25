/* Track: Linux basics — SELinux and the audit log. The night shift moved a new shop site out of a home
 * directory with mv (so it kept its user_home_t label) and onto port 8081 (not a web port to SELinux),
 * saw httpd fail, and "fixed" it with setenforce 0. The player reads the denials in the audit log,
 * fixes the port type and the labels the right way, and turns enforcing back on. */
(function (IG) {
  "use strict";
  const HOME = "/home/operator";
  const ROOT = "/var/www/shop";
  const host = (w) => w.hosts["web-21"];
  const SE = () => IG.selinux;
  const AUDIT = "/var/log/audit/audit.log";
  // move the audit records written since `from` back in time by `ms` (they happened last night)
  function backdate(h, from, ms) {
    const n = h.vfs.node(AUDIT);
    if (!n) return;
    n.content =
      n.content.slice(0, from) +
      n.content.slice(from).replace(/audit\((\d+\.\d+):/g, (m, t) => `audit(${(Number(t) - ms / 1000).toFixed(3)}:`);
  }
  const auditLen = (h) => (h.vfs.read(AUDIT) || "").length;

  IG.registerMission({
    id: "basics-12",
    track: "basics",
    order: 12,
    difficulty: 3,
    par: 600,
    xp: 240,
    title: "SELinux を切ったまま動くサイト",
    summary: "監査ログで SELinux の拒否を読み、ポートとラベルを正しく直して Enforcing に戻す",
    story: [
      "web-21（RHEL 9）で、新しいショップサイトを昨夜ポート 8081 で公開しました。最初は httpd が起動せず、起動しても 403 しか返しませんでした。",
      "夜間の担当者は `setenforce 0` で SELinux を止めて「直した」ことにしています。いまは表示されますが、SELinux が守っていない状態で、再起動すれば設定ファイルどおり Enforcing に戻ってまた落ちます。",
      "監査ログから SELinux が何を拒否したかを読み、SELinux を止めずに済むように直して、Enforcing に戻してください。",
    ],
    cwd: HOME,
    setup(w, B) {
      const night = IG.strftime("%b %d %H:%M:%S", w.now() - 7 * 3600e3);
      w.addHost("web-21", {
        os: "rhel",
        user: "ec2-user",
        ip: "10.0.1.71",
        pkgs: ["httpd"],
        services: { httpd: "active" },
        journal: {
          httpd: [
            "systemd[1]: Starting httpd.service - The Apache HTTP Server...",
            "httpd[2412]: (13)Permission denied: AH00072: make_sock: could not bind to address [::]:8081",
            "httpd[2412]: (13)Permission denied: AH00072: make_sock: could not bind to address 0.0.0.0:8081",
            "httpd[2412]: no listening sockets available, shutting down",
            "httpd[2412]: AH00015: Unable to open logs",
            "systemd[1]: httpd.service: Main process exited, code=exited, status=1/FAILURE",
            "systemd[1]: httpd.service: Failed with result 'exit-code'.",
            "systemd[1]: Failed to start httpd.service - The Apache HTTP Server.",
          ].map((l) => `${night} web-21 ${l}`),
        },
      });
      const h = host(w);
      h.vfs.write(
        "/etc/httpd/conf/httpd.conf",
        `ServerRoot "/etc/httpd"\n\n# ${IG.strftime("%Y-%m", w.now() - 7 * 3600e3)} shop: moved from 80 to 8081 (the load balancer sends 8081 here)\nListen 8081\n\nInclude conf.modules.d/*.conf\nUser apache\nGroup apache\nServerAdmin root@localhost\n\nDocumentRoot "${ROOT}"\n<Directory "${ROOT}">\n    Options FollowSymLinks\n    AllowOverride None\n    Require all granted\n</Directory>\n\nDirectoryIndex index.html\nErrorLog "logs/error_log"\nLogLevel warn\nIncludeOptional conf.d/*.conf\n`,
        { mkdirs: true },
      );
      h.vfs.mkdirp("/var/log/httpd", { mode: 0o700 });
      h.vfs.write("/var/log/httpd/access_log", "", { mode: 0o644 });
      const rel = "/home/ec2-user/shop-release";
      const own = { owner: "ec2-user", group: "ec2-user", mkdirs: true, mode: 0o644 };
      h.vfs.write(
        rel + "/index.html",
        "<!doctype html>\n<title>Lab Shop</title>\n<h1>Lab Shop</h1>\n<p>Winter sale</p>\n",
        own,
      );
      h.vfs.write(rel + "/css/site.css", "body { font-family: sans-serif; }\n", own);
      h.vfs.write(rel + "/img/logo.svg", '<svg xmlns="http://www.w3.org/2000/svg"/>\n', own);
      // what the night shift did, in order: mv the release (keeps user_home_t), restart (8081 refused),
      // setenforce 0, restart (allowed but logged), a test request (the read is logged too)
      const sh = new IG.Shell(w);
      sh.exec("ssh web-21");
      sh.exec(`sudo mv ${rel} ${ROOT}`);
      let at = auditLen(h);
      sh.exec("sudo systemctl restart httpd");
      backdate(h, at, 7 * 3600e3);
      at = auditLen(h);
      sh.exec("sudo setenforce 0");
      sh.exec("sudo systemctl restart httpd");
      sh.exec("curl -s http://localhost:8081/");
      backdate(h, at, 6.8 * 3600e3);
      // their requests are not part of the player's traffic
      w.httpLog.length = 0;
      h.vfs.write(
        "/home/ec2-user/.bash_history",
        `sudo mv ${rel} ${ROOT}\nsudo systemctl restart httpd\nsudo journalctl -u httpd -n 20\nsudo setenforce 0\nsudo systemctl restart httpd\ncurl -s http://localhost:8081/\n`,
        {
          owner: "ec2-user",
          group: "ec2-user",
          mode: 0o600,
        },
      );
      B.files(w, {
        [HOME + "/tickets/INC-2207.txt"]: IG.t(
          "件名: web-21 のショップサイト（ポート 8081）\n対象: web-21 (10.0.1.71) / ユーザー ec2-user（sudo 可）\n接続: ssh web-21\n\n夜間の引き継ぎ:\n  httpd が起動しなかったので SELinux を止めた（setenforce 0）。表示は確認済み。\n  /etc/selinux/config はそのまま（Enforcing）。\n\n依頼: SELinux を Enforcing に戻しても、サイトが表示されるようにしてください。\n",
        ),
      });
    },
    objectives: [
      {
        title: "SELinux が何を拒否したかを調べる",
        detail: "いまのモードを確かめ、監査ログで拒否（AVC）の記録を読む",
        hints: [
          "`getenforce` で今のモード（Enforcing / Permissive）が分かります。拒否の記録は `sudo ausearch -m avc` で読めます。",
          "`sudo sealert -a /var/log/audit/audit.log` だと、拒否ごとに直し方の候補まで出ます。name_bind はポート、read はファイルのラベルの問題です。",
        ],
        check: (w, c) => c.ran(/\b(getenforce|sestatus)\b/) && c.ran(/\b(ausearch|sealert|audit2why|aureport)\b/),
      },
      {
        title: "8081 番を Web サーバーのポートにする",
        detail: "SELinux に、8081/tcp が Web サーバー用のポートだと登録する",
        hints: [
          "httpd が待ち受けてよいのは http_port_t などの型が付いたポートだけです。`sudo semanage port -l | grep http` で一覧を見られます。",
          "`sudo semanage port -a -t http_port_t -p tcp 8081`",
        ],
        check: (w) => ["http_port_t", "http_cache_port_t"].includes(SE().portType(host(w), 8081)),
      },
      {
        title: "サイトのファイルを Web 用のラベルに戻す",
        detail: `${ROOT} の中身を、Web サーバーが読めるラベル（httpd_sys_content_t）にする`,
        hints: [
          `\`ls -Z ${ROOT}\` で各ファイルのラベルを見られます。ホームから mv したので user_home_t のままです。`,
          `\`sudo restorecon -Rv ${ROOT}\` で、場所に合ったラベルに付け直せます。`,
        ],
        check: (w) => {
          const h = host(w);
          if (!h.vfs.isDir(ROOT)) return false;
          return [ROOT, ...h.vfs.walk(ROOT)].every((p) => SE().WEB_READ.includes(SE().typeOf(h, p)));
        },
      },
      {
        title: "Enforcing に戻してサイトを確かめる",
        detail: "SELinux を Enforcing に戻し、ルールの穴を開けずにサイト（8081）が表示されることを確かめる",
        hints: [
          "`sudo setenforce 1` のあと `curl -s http://localhost:8081/`。`sudo systemctl restart httpd` しても起動することも確かめておくと安心です。",
          "audit2allow で作ったモジュールや、ホームのファイルを読ませる boolean では「直した」ことになりません。ポートとラベルを直すのが正解です。",
        ],
        check: (w, c) => {
          const h = host(w);
          const se = SE().state(h);
          const cfg = /^\s*SELINUX\s*=\s*enforcing\s*$/m.test(h.vfs.read("/etc/selinux/config") || "");
          const last = c.lastHttp((r) => r.port === 8081);
          return (
            se.mode === "enforcing" &&
            cfg &&
            !Object.keys(se.modules || {}).length &&
            !SE().bool(h, "httpd_read_user_content") &&
            h.svcState("httpd") === "active" &&
            !!last &&
            last.ok &&
            last.at >= (se.modeAt || 0)
          );
        },
      },
    ],
    solution: [
      "cat ~/tickets/INC-2207.txt",
      "ssh web-21",
      "getenforce",
      "sudo ausearch -m avc -ts today",
      "sudo sealert -a /var/log/audit/audit.log",
      "sudo semanage port -a -t http_port_t -p tcp 8081",
      `ls -Z ${ROOT}`,
      `sudo restorecon -Rv ${ROOT}`,
      "sudo setenforce 1",
      "sudo systemctl restart httpd",
      "curl -s http://localhost:8081/",
    ],
    debrief: {
      points: [
        "SELinux は「誰が何に触れてよいか」をファイルやポートのラベル（型）で決める。権限（rwx）が正しくてもラベルが違えば拒否される。",
        "拒否は監査ログ（/var/log/audit/audit.log）に AVC として残る。ausearch -m avc で読み、sealert が直し方の候補を出す。",
        "mv はラベルを持ったまま移す。ホームから動かしたファイルは user_home_t のままなので、restorecon で場所に合ったラベルに付け直す。",
        "標準以外のポートで待ち受けるときは semanage port でポートに型を付ける。setenforce 0 や audit2allow での穴あけは最後の手段。",
      ],
      commands: [
        ["getenforce / sestatus", "SELinux のモード"],
        ["sudo ausearch -m avc -ts recent", "最近の拒否（AVC）"],
        ["sudo sealert -a /var/log/audit/audit.log", "拒否ごとの直し方の候補"],
        ["ls -Z <path>", "ファイルのラベル"],
        ["sudo restorecon -Rv <path>", "場所に合ったラベルに戻す"],
        ["sudo semanage port -a -t http_port_t -p tcp <port>", "ポートを Web 用にする"],
        ["sudo setenforce 1", "Enforcing に戻す"],
      ],
    },
  });
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
