/* Track: Linux basics — monitoring. The lab's Prometheus (sim/monitor.js) fires alerts for two of
 * four app servers; the player asks Prometheus (promtool / its HTTP API / the モニタ view) which
 * server and what, fixes both, and checks with a query that the alerts are gone. */
(function (IG) {
  "use strict";
  const HOME = "/home/operator";
  const host = (w, n) => w.hosts[n];
  const CONF = "/etc/report-worker.conf";
  const LOG = "/var/log/app/debug.log";
  const PROM = /promtool\s+query|prometheus(\.lab\.local)?:9090\/(api\/v1\/(query|alerts|rules)|federate)/;

  IG.registerMission({
    id: "basics-11",
    track: "basics",
    order: 11,
    difficulty: 2,
    par: 540,
    xp: 200,
    title: "監視のアラートから直す",
    summary: "Prometheus に発火中のアラートを聞き、どのサーバーの何が壊れたかを突き止めて直す",
    story: [
      "夜のうちに監視（Prometheus）がアラートを出し続けていました。アプリサーバーは app-01 から app-04 までの 4 台です。",
      "1 台ずつ ssh して見て回る前に、Prometheus に「いま何が起きているか」を聞いてください。http://prometheus:9090 で動いています。",
      "原因を直したら、もう一度 Prometheus に聞いて、アラートが消えたことを確かめれば完了です。",
    ],
    cwd: HOME,
    setup(w, B) {
      const night = IG.strftime("%b %d %H:%M:%S", w.now() - 5 * 3600e3);
      for (let i = 1; i <= 4; i++)
        w.addHost(`app-0${i}`, {
          user: "ubuntu",
          ip: `10.0.1.${80 + i}`,
          diskGiB: 20,
          baseUsedGiB: 9 + i,
          services: Object.assign({ nginx: "active", ssh: "active" }, i === 2 ? { "report-worker": "failed" } : {}),
          files: i === 3 ? { [LOG]: { content: "DEBUG ...\n", size: 7.4 * 1024 ** 3, mode: 0o640 } } : {},
          journal:
            i === 2
              ? {
                  "report-worker": [
                    "systemd[1]: Starting report-worker.service - Nightly report worker...",
                    "report-worker[2411]: open /srv/report: no such file or directory",
                    "systemd[1]: report-worker.service: Main process exited, code=exited, status=1/FAILURE",
                    "systemd[1]: report-worker.service: Failed with result 'exit-code'.",
                  ].map((l) => `${night} app-02 ${l}`),
                }
              : {},
        });
      const a2 = host(w, "app-02");
      a2.vfs.write(
        "/etc/systemd/system/report-worker.service",
        "[Unit]\nDescription=Nightly report worker\nAfter=network-online.target\n\n[Service]\nEnvironmentFile=/etc/report-worker.conf\nExecStart=/opt/report/bin/report-worker\nRestart=on-failure\n\n[Install]\nWantedBy=multi-user.target\n",
      );
      a2.vfs.write("/opt/report/bin/report-worker", "\x7fELF\x02\x01\x01", { mode: 0o755, mkdirs: true });
      a2.vfs.write(CONF, "# report-worker\nDB_HOST=10.0.1.90\nOUTPUT_DIR=/srv/report\nSCHEDULE=02:00\n");
      a2.vfs.mkdirp("/srv/reports", { mode: 0o755 });
      const last = IG.strftime("%F", w.now() - 29 * 3600e3); // the night before
      a2.vfs.write(`/srv/reports/${last}.csv`, `date,orders\n${last},412\n`);
      a2.enabled["report-worker"] = true;
      // the worker reads OUTPUT_DIR from its file; the folder that is really there is /srv/reports
      a2.checks["report-worker"] = (h) => {
        const dir = ((h.vfs.read(CONF) || "").match(/^OUTPUT_DIR=(.*)$/m) || [])[1];
        if (!dir) return ["config: OUTPUT_DIR is not set"];
        return h.vfs.isDir(dir.trim()) ? null : [`open ${dir.trim()}: no such file or directory`];
      };
      B.files(w, {
        [HOME + "/oncall/README.txt"]: IG.t(
          "当番メモ\n\n監視: http://prometheus:9090（Prometheus）\n  発火中のアラート: promtool query instant http://prometheus:9090 'ALERTS'\n  HTTP API でも: curl -s http://prometheus:9090/api/v1/alerts\n  画面右上の「モニタ」にもグラフとアラートが出ます\n\nサーバー: app-01 〜 app-04（ssh app-0N、ユーザー ubuntu、sudo 可）\n",
        ),
      });
    },
    objectives: [
      {
        title: "発火中のアラートを確かめる",
        detail: "Prometheus に、いま出ているアラートを聞く",
        hints: [
          "~/oncall/README.txt に聞き方があります。`promtool query instant http://prometheus:9090 'ALERTS'`",
          "結果の alertname が何のアラートか、instance がどのサーバーかを表します（:9100 はサーバーの監視用ポート）。",
        ],
        check: (w, c) => c.ran(PROM),
      },
      {
        title: "ディスクがいっぱいのサーバーを空ける",
        detail: "HostDiskAlmostFull が出ているサーバーで、ディスクを使っているファイルを片づける",
        hints: [
          "`promtool query instant http://prometheus:9090 'node_filesystem_avail_bytes / node_filesystem_size_bytes * 100'` で、各サーバーの空きが % で見られます。",
          "`ssh app-03` → `sudo du -sh /var/log/* | sort -h` で大きいものを探します。消せないログは `sudo truncate -s 0 <ファイル>` で中身だけ空にできます。",
        ],
        check: (w) => host(w, "app-03").diskPct() < 85,
      },
      {
        title: "落ちたサービスを動かす",
        detail: "SystemdUnitFailed が出ているサービスを、原因を直して起動する",
        hints: [
          "アラートの name と instance を見ます。`ssh app-02` → `systemctl status report-worker` と `sudo journalctl -u report-worker`。",
          "ログに `open /srv/report: no such file or directory`。設定ファイル /etc/report-worker.conf の OUTPUT_DIR と、実際にあるディレクトリ（`ls /srv`）を見比べます。直したら `sudo systemctl restart report-worker`。",
        ],
        check: (w) => host(w, "app-02").svcState("report-worker") === "active",
      },
      {
        title: "アラートが消えたことを確かめる",
        detail: "2 つを直したあとで Prometheus に聞き、発火中のアラートがないことを確かめる",
        hints: [
          "直したあとで、もう一度 `promtool query instant http://prometheus:9090 'ALERTS'`。",
          "何も表示されなければ、発火中（firing）も保留中（pending）もありません。",
        ],
        check: (w, c) => c.ranSince(1, PROM) && c.ranSince(2, PROM) && !!w.monitor && !w.monitor.alerts().length,
      },
    ],
    solution: [
      "cat ~/oncall/README.txt",
      "promtool query instant http://prometheus:9090 'ALERTS'",
      'promtool query instant http://prometheus:9090 \'node_filesystem_avail_bytes{mountpoint="/"} / node_filesystem_size_bytes{mountpoint="/"} * 100\'',
      "ssh app-03",
      "sudo du -sh /var/log/* | sort -h | tail -3",
      "sudo truncate -s 0 /var/log/app/debug.log",
      "df -h /",
      "exit",
      "ssh app-02",
      "systemctl status report-worker",
      "sudo journalctl -u report-worker -n 5",
      "ls /srv",
      "sudo sed -i 's#^OUTPUT_DIR=/srv/report$#OUTPUT_DIR=/srv/reports#' /etc/report-worker.conf",
      "sudo systemctl restart report-worker",
      "exit",
      "promtool query instant http://prometheus:9090 'ALERTS'",
    ],
    debrief: {
      points: [
        "台数が増えると 1 台ずつ見て回るのは遅い。監視に「いま何が起きているか」を聞けば、どのサーバーの何かが最初に分かる。",
        'Prometheus の値はメトリクス名とラベルで選ぶ（例: up{job="node"}）。instance がどのサーバー、job が何を集めたか。割り算や比較（< 10）もそのまま書ける。',
        "アラートは「条件が for の時間続いたら発火」。直したらもう一度聞いて、消えたことまで確かめる。",
        "curl で PromQL を送るときは {} と [] を curl が自分の記号として読む。-g を付けるか、-G --data-urlencode 'query=...' で送る。",
      ],
      commands: [
        ["promtool query instant <URL> '<PromQL>'", "今の値を聞く"],
        ['ALERTS{alertstate="firing"}', "発火中のアラート"],
        ["node_filesystem_avail_bytes / node_filesystem_size_bytes * 100", "ディスクの空き（%）"],
        ["rate(http_requests_total[5m])", "1 秒あたりのリクエスト数（5 分平均）"],
        ["curl -sG --data-urlencode 'query=up' http://prometheus:9090/api/v1/query", "HTTP API で聞く"],
        ["sudo truncate -s 0 <file>", "ファイルを残したまま中身だけ空にする"],
      ],
    },
  });
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
