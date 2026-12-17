/* Track: Linux basics — a fault-injection drill. Each play breaks the web server web-09 in one of six
 * ways (picked from the time the mission starts, so 巻き戻し and the answer replay the same one). The
 * player finds the cause from the symptoms, fixes it, and proves it survives a reboot.
 * IG.chaosFault = <index> fixes the pick (tests/run-solutions.js plays every one). */
(function (IG) {
  "use strict";
  const HOME = "/home/operator";
  const CONF = "/etc/nginx/conf.d/shop.conf";
  const conf = (listen, root) =>
    `server {\n    listen ${listen};\n    server_name shop.lab.local web-09;\n    root ${root};\n    index index.html;\n\n    location / {\n        try_files $uri $uri/ =404;\n    }\n}\n`;

  /* id, how it is broken (commands run as ubuntu@web-09 before the play), the command that shows the
   * cause, and a fix that also survives a reboot. */
  const FAULTS = [
    {
      id: "stopped",
      setup: ["sudo systemctl disable --now nginx"],
      diag: /systemctl\s+(status|is-active|is-enabled|list-units)|\bss\s+-\w*l|\bps\b.*(nginx|aux|-ef)|pgrep\s+nginx/,
      fix: ["sudo systemctl status nginx", "sudo systemctl enable --now nginx"],
    },
    {
      id: "firewall",
      setup: ["sudo ufw default deny incoming", "sudo ufw allow 22/tcp", "sudo ufw --force enable"],
      diag: /\bufw\s+status|iptables\s+-\w*L|nft\s+list/,
      fix: ["sudo ufw status", "sudo ufw allow 80/tcp"],
    },
    {
      id: "perm",
      setup: ["sudo chmod 600 /var/www/shop/index.html"],
      diag: /ls\s+-\w*l\w*\s+\S*\/var\/www|stat\s+\S*\/var\/www|namei|tail\s.*error\.log|cat\s.*error\.log|less\s.*error\.log/,
      fix: ["ls -l /var/www/shop", "sudo chmod 644 /var/www/shop/index.html"],
    },
    {
      id: "root",
      setup: [`sudo sed -i 's#root /var/www/shop;#root /var/www/shop-new;#' ${CONF}`, "sudo systemctl reload nginx"],
      diag: /(cat|less|grep|vi|vim|nano|head)\b.*\/etc\/nginx|nginx\s+-T|tail\s.*error\.log|cat\s.*error\.log/,
      fix: [`cat ${CONF}`, `sudo sed -i 's#/var/www/shop-new#/var/www/shop#' ${CONF}`, "sudo systemctl reload nginx"],
    },
    {
      id: "port",
      setup: [`sudo sed -i 's/listen 80;/listen 8081;/' ${CONF}`, "sudo systemctl restart nginx"],
      diag: /\bss\s+-\w*l|netstat\s+-\w*l|lsof\s+-i|(cat|less|grep|vi|vim|nano)\b.*\/etc\/nginx|nginx\s+-T/,
      fix: ["sudo ss -tlnp", `sudo sed -i 's/listen 8081;/listen 80;/' ${CONF}`, "sudo systemctl restart nginx"],
    },
    {
      id: "config",
      setup: [`sudo sed -i 's/listen 80;/listen 80/' ${CONF}`, "sudo systemctl restart nginx || true"],
      diag: /nginx\s+-t|journalctl\b.*nginx|systemctl\s+status\s+nginx|tail\s.*error\.log|cat\s.*error\.log/,
      fix: ["sudo nginx -t", `sudo sed -i 's/listen 80$/listen 80;/' ${CONF}`, "sudo systemctl restart nginx"],
    },
  ];
  IG.chaosFaults = FAULTS.map((f) => f.id);
  const host = (w) => w.hosts["web-09"];
  const fault = (w) => FAULTS[w.chaos];
  // the last request from the bastion to http://web-09/ (port 80)
  const lastSite = (c) =>
    c.lastHttp((r) => r.src === "bastion" && r.port === 80 && !!r.target && r.target.name === "web-09");

  IG.registerMission({
    id: "basics-09",
    track: "basics",
    order: 9,
    difficulty: 3,
    par: 480,
    xp: 220,
    title: "抜き打ち障害訓練",
    summary: "毎回ちがう原因で止まる Web サーバーを、症状から切り分けて直す",
    story: [
      "今日は抜き打ちの障害訓練です。訓練担当が web-09 のどこかを壊しました。何を壊したかは、挑戦するたびに変わります。",
      "まず外から症状を見て、サーバーに入って原因を突き止め、直してください。最後に再起動しても元に戻らないことを確かめれば訓練終了です。",
    ],
    cwd: HOME,
    setup(w, B) {
      const n = FAULTS.length;
      const k = Number.isInteger(IG.chaosFault) ? IG.chaosFault : IG.util.hash(String(w.seed)) % n;
      w.chaos = ((k % n) + n) % n;
      w.addHost("web-09", {
        user: "ubuntu",
        ip: "10.0.1.59",
        services: { nginx: "active", ssh: "active" },
        files: {
          "/etc/nginx/nginx.conf":
            "user www-data;\nworker_processes auto;\n\nevents { worker_connections 768; }\n\nhttp {\n    include /etc/nginx/mime.types;\n    access_log /var/log/nginx/access.log;\n    error_log /var/log/nginx/error.log;\n    include /etc/nginx/conf.d/*.conf;\n}\n",
          [CONF]: conf(80, "/var/www/shop"),
          "/etc/nginx/mime.types": "types { text/html html; }\n",
          "/var/www/shop/index.html": IG.t(
            "<!doctype html><title>Lab Shop</title><h1>Lab Shop</h1><p>営業中です。</p>",
          ),
        },
      });
      const sh = new IG.Shell(w);
      sh.exec("ssh web-09");
      for (const l of fault(w).setup) sh.exec(l);
      w.chaosBoot = host(w).bootAt;
      B.files(w, {
        [HOME + "/drill/README.txt"]: IG.t(
          "障害訓練の手順\n\n1. 踏み台から curl -I http://web-09/ で症状を見る（接続できない / 時間切れ / 403 / 404）\n2. ssh web-09 で入り、症状に合わせて調べる\n   - 接続できない: systemctl status nginx、sudo ss -tlnp、sudo nginx -t\n   - 時間切れ: sudo ufw status\n   - 403: ls -l /var/www/shop、/var/log/nginx/error.log\n   - 404: /etc/nginx/conf.d/shop.conf の root\n3. 直したら踏み台から 200 を確かめる\n4. sudo reboot のあと、もう一度 200 を確かめる\n",
        ),
      });
    },
    objectives: [
      {
        title: "外から症状を確かめる",
        detail: "踏み台から http://web-09/ にアクセスして、どう失敗するかを見る",
        hints: [
          "`curl -I http://web-09/` で、ステータスコードか、エラーの種類（Connection refused / timed out）が分かります。",
          "時間切れまで待ちたくなければ `curl -m 5 -I http://web-09/`。",
        ],
        check: (w, c) => c.ran(/\b(curl|wget)\b.*web-09/),
      },
      {
        title: "原因を突き止める",
        detail: "web-09 に入り、症状の原因を示すコマンドを実行する",
        hints: [
          "`ssh web-09` で入ります。~/drill/README.txt に、症状ごとの調べ方があります。",
          "接続できない → `systemctl status nginx` / `sudo ss -tlnp` / `sudo nginx -t`。時間切れ → `sudo ufw status`。403 → `ls -l /var/www/shop`。404 → `cat /etc/nginx/conf.d/shop.conf`。",
        ],
        check: (w, c) => c.ran(fault(w).diag),
      },
      {
        title: "サイトを戻す",
        detail: "踏み台から http://web-09/ に 200 が返るようにする",
        hints: [
          "原因に合わせて直します。設定を変えたら `sudo systemctl reload nginx`（または restart）。",
          "直したら `exit` で踏み台に戻り、`curl -I http://web-09/` で 200 を確かめます。",
        ],
        check: (w, c) => {
          const r = lastSite(c);
          return !!r && r.status === 200;
        },
      },
      {
        title: "再起動しても戻ることを確かめる",
        detail: "web-09 を再起動し、そのあとも踏み台から 200 が返ることを確かめる",
        hints: [
          "`ssh web-09` → `sudo reboot`。今だけ動かした（start だけで enable していない）ものは、再起動で止まります。",
          "再起動のあと、踏み台から `curl -I http://web-09/` をもう一度。",
        ],
        check: (w, c) => {
          const h = host(w);
          const r = lastSite(c);
          return h.bootAt !== w.chaosBoot && !!r && r.status === 200 && r.at >= h.bootAt;
        },
      },
    ],
    solution: [
      "curl -s -m 5 -I http://web-09/",
      "ssh web-09",
      ...[0, 1, 2].map((i) => (w) => fault(w).fix[i] || "true"),
      "exit",
      "curl -s -I http://web-09/",
      "ssh web-09",
      "sudo reboot",
      "curl -s -I http://web-09/",
    ],
    debrief: {
      points: [
        "外から見た症状で、調べる場所が絞れる。Connection refused は「その番号で誰も待ち受けていない」（止まっている・ポート違い・設定エラー）、時間切れは途中で捨てられている（ファイアウォール）、403 は権限、404 は置き場所（root）。",
        "直したつもりでも、`systemctl start` だけでは再起動で止まる。`enable --now` で次の起動にも残す。ufw の allow や設定ファイルの変更は再起動後も残る。",
        "訓練では毎回ちがう原因になる。もう一度挑戦して、6 種類すべてを見てみよう。",
      ],
      commands: [
        ["curl -I <URL>", "ヘッダーとステータスコードだけを見る"],
        ["systemctl status nginx", "動いているか・最後のエラー"],
        ["sudo ss -tlnp", "どのポートで待ち受けているか"],
        ["sudo nginx -t", "設定ファイルの文法チェック"],
        ["sudo ufw status", "ファイアウォールの許可"],
        ["sudo systemctl enable --now nginx", "今すぐ起動し、再起動後も起動する"],
      ],
    },
  });
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
