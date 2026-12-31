# CoreLab — インフラ運用トレーニングゲーム

Kubernetes・Docker・Harbor・OpenShift・AWS の「よくある障害」を、ブラウザの中の本物そっくりなターミナルで解決しながら学ぶゲームです。クリアするほど XP が貯まってランクが上がり、ホーム画面の「あなたのデータセンター」のラックが稼働していきます。

- インストール不要・オフラインで動作（外部 CDN も不使用）
- すべての操作はブラウザ内のシミュレーション。実際のクラスタ・クラウド・ネットワークには一切接続しません
- 表示されるホスト名・IP・ログ・脆弱性・顧客データ・パスワードはすべて訓練用の架空データです
- 日本語・한국어・English・中文。画面右上の地球のアイコンで切り替えます（ミッション・学習問題・資格・コマンド辞典まですべて）

## 起動

`index.html` をブラウザで開くだけで遊べます。ローカルサーバーで動かす場合:

```bash
python -m http.server 8123
```

→ http://localhost:8123/

言語は `?lang=ko` / `?lang=en-GB` / `?lang=zh-TW` / `?lang=ja` でも選べます。ミッションは最初からどれでも開けます（例: `http://localhost:8123/#/play/basics-13`）。

## ミッション（36 本 + フリーラボ）

| トラック   | ミッション                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux 基礎 | 初日の当番（grep/パイプ）・抜き打ち障害訓練（毎回ちがう原因: 停止・ufw・権限・root・ポート・設定ミス）・Web サーバーが起動しない（ssh/systemctl/journalctl/nginx -t）・共有ディレクトリに書き込めない（useradd/グループ/setgid）・CPU を食いつぶすプロセス（top/kill/cron）・増設ディスクを使えるようにせよ（mkfs/mount/fstab）・再起動のあとアプリが戻らない（systemd unit/enable）・サーバーの中では動くのに（firewalld --permanent）・データベースの容量が足りない（LVM 拡張）・Ansible で 3 台をそろえる（インベントリ/become/冪等性）・監視のアラートから直す（Prometheus/PromQL/promtool）・SELinux を切ったまま動くサイト（監査ログ/restorecon/semanage port）・アプリがデータベースにつながらない（PostgreSQL の listen_addresses/pg_hba.conf/GRANT） |
| Docker     | はじめてのコンテナ・Compose が立ち上がらない・イメージをビルドせよ・コンテナ同士がつながらない（docker network）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Harbor     | 社内レジストリへ push・脆弱性ポリシーに止められた・private イメージを pull せよ（robot + imagePullSecret）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Kubernetes | キャパシティ復旧・Service に繋がらない・悪いリリースを戻せ・設定が足りない Pod・Pending から抜け出せ・ノードのディスクが満杯・Ready にならない新バージョン（readiness probe）・Helm のリリースを巻き戻せ・Kustomize で本番だけ変える                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| OpenShift  | はじめての OpenShift（login/new-project/new-app/Route）・root で動かないコンテナ（SCC）・HTTPS で開けない（Route の edge 終端と http→https）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| AWS        | EKS クラスタにつなげ・HTTPS が届かない（SG）・S3 公開事故を止めろ・Terraform で手作業の変更を戻せ                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

ミッション中の助け:

- **段階ヒント**: 各目標のヒントは「考え方 → 使うコマンド → 答え」の順に 1 段ずつ。最後の段は模範解答のうちその目標を達成するコマンドだけを示します（ヒント 2 回分として数えます）
- **巻き戻し**: ターミナル右上の「↶ 戻す」で直前のコマンドを取り消し、その前の状態に戻ります（それまでの操作をはじめから同じ時刻で再生し直すので、Pod 名なども同じ。エディタで保存した内容や、聞かれて答えた内容も再現）
- **Tab 補完**: コマンド・ファイル・kubectl のリソース名に加え、`-` のあとは各コマンドのオプション（man ページと辞典の使用例から。`kubectl get` なら get で使うものだけ）、`ip`・`nmcli`・`git` などはサブコマンドも
- **履歴の書き出し**: クリア画面の「あなたの手順をファイルに保存（.sh）」と、ホーム下の「コマンド履歴を書き出す」（直近 100 回分を Markdown で）
- **IaC ツール**: `ansible` / `ansible-playbook`（INI・YAML インベントリ、主なモジュール、handler、`--check --diff`、Jinja）、`terraform`（HCL、init/plan/apply/destroy、tfstate、手作業のずれ検出。AWS の S3・SG・EC2 と local_file）、`helm`（repo・install・upgrade・history・rollback・template、Go テンプレート）、`kustomize` と `kubectl apply -k`（overlay・patches・images・replicas・configMapGenerator）
- **LIVE VIEW の 3 画面**: ラック（従来の表示）・構成図（踏み台から各サーバー・コンテナ・Service と Pod・AWS までを状態の色つきで自動で描く。直近の通信は線が流れる）・モニタ（Grafana 風。ラボの Prometheus のディスク・負荷・メモリ・止まったサービス・Pod・HTTP のグラフ、発火中のアラート、PromQL 欄）。⤢ で大きく表示
- **監視**: すべてのミッションに Prometheus（`http://prometheus:9090`）。HTTP API（`/api/v1/query`・`query_range`・`alerts`・`rules`・`targets`・`series`・`labels`・`/federate`）、PromQL のサブセット（ラベル照合・範囲・rate など 25 関数・集計・on/ignoring/group_left・bool）、アラートルール 5 本、`promtool query`/`check rules`/`check config`。curl は URL の `{}` `[]` を本物と同じく自分の記号として読む（`-g`・`-G --data-urlencode`）
- **当番**（`#/shift`、js/game/shift.js・js/ui/duty.js）: 15・30・60 分のあいだ、選んだ分野のミッションが 1 件ずつ鳴る（範囲は「進んだところまで」か「全ミッション」）。直した件数・目標時間内の件数・直すまでの平均時間を数え、長さごとの自己最高を進捗と一緒に残す
- **障害報告書**（クリア画面、js/game/report.js）: 打ったコマンドと目標を達成した時刻から経過を作り、影響・原因・対応・再発防止を書いて、ミッションの要点と照らす。このブラウザに 60 件まで残し、Markdown でコピー・保存・まとめて書き出し
- **自作ミッション**（`#/make`、js/game/custom.js・js/ui/make.js）: フリーラボの環境にファイル・準備のコマンド・目標（コマンドを実行した / ファイルがある・無い / サービスが動いている・止まっている）を足して作る。このブラウザに保存し、共有リンク（`#/share/<データ>`: ミッションそのものを deflate して URL に入れる。サーバーには送らない）で渡す。目標は正規表現を使わないデータだけ
- **端末間の同期と解き方の比較**（js/game/cloud.js）: Home Page のサーバーの `/_corelab/sync`（同期コード 12 文字、進捗と自作ミッション）と `/_corelab/runs`（クリアの行数・時間・コマンド名だけを匿名で）を使う。PC アプリと GitHub Pages の写しでは使えない
- **PostgreSQL**: `psql`（`-c`・`-f`・`-tA`・`-x`・`-v ON_ERROR_STOP=1`・URI、対話プロンプトと `\l` `\dt` `\d` `\du` `\dp` `\c` `\conninfo` `\x`）、`pg_isready`、`createdb`/`createuser`。SQL は SELECT（WHERE・GROUP BY・ORDER BY・LIMIT・集計）・INSERT・UPDATE・DELETE・CREATE/DROP TABLE・INDEX・DATABASE・ROLE・GRANT/REVOKE・EXPLAIN・SHOW と pg_stat_activity などの一覧。接続はソケットか TCP（ファイアウォール・listen_addresses は再起動、pg_hba.conf は reload で読み直し）、パスワードは PGPASSWORD・~/.pgpass・URI
- **SELinux と監査ログ**（RHEL のホスト）: ファイルのラベル（`mv` は元のラベルのまま、`cp` は置き場所のラベル）・ポートの型・boolean・Enforcing/Permissive。拒否は `/var/log/audit/audit.log` に AVC として残り、`ausearch`・`aureport`・`audit2why`・`audit2allow`・`sealert` で読めます。`getenforce`/`setenforce`/`sestatus`・`ls -Z`/`ps -Z`/`id -Z`・`restorecon`/`chcon`/`matchpathcon`・`semanage fcontext|port|boolean`・`getsebool`/`setsebool -P`・`semodule`。再起動すると /etc/selinux/config のモードに戻ります
- **エディタ**: `vi`/`vim` は本物と同じ NORMAL モードで開きます（`i` `a` `o` `dd` `yy` `p` `x` `dw` `cw` `u` `Ctrl+R` `.` `/検索` `n` `:%s/a/b/g` `:wq` `ZZ`、回数つき `3dd` など。js/core/vim.js）。`nano` は `^O` 保存・`^X` 終了・`^K`/`^U` 切り取りと貼り付け・`^W` 検索

ミッションはどれからでも始められます（分野ごとに、やさしい順）。ホームは、まだの分野の最初のミッションか、クリアしたものの次をすすめます。★3 = ヒントなし＆目標時間内（一覧に目標時間、クリア後は自己ベストを表示）。

進捗はブラウザ（localStorage）に保存されます。ホーム右下の「進捗を書き出す」で JSON に保存し、別の端末やブラウザで「ファイルから読み込む」と、各ミッション・学習問題のよいほうの結果をまとめて引き継げます。

## ラーニング（学習問題と資格対策）

画面上部の「ラーニング」から、分野ごとの学習問題に進めます。ミッションの目標欄からも、その回に必要な知識の問題集へ直接飛べます（戻るとミッションは続きから再開し、離れていた時間はタイムに加算されません）。

- **6 分野 × 5 段階**: 入門 → 基礎 → 実務 → 応用 → エキスパート（Linux / Docker / Harbor / Kubernetes / OpenShift / AWS）
- **資格対策の補講 24 本**: 段階別では扱いきれない試験範囲（シェルスクリプト、SELinux、Ansible、Swarm、Podman、CKA のクラスタ構築、サプライチェーン、AWS の監視・設計など）
- **全 333 問**: 選択式とコマンド記述式。1 問ごとに解説と、公式ドキュメントへの出典リンクが付きます
- **資格 60 試験**: 公式の出題範囲（ドメインと配点）を掲載し、各ドメインにどの問題集が対応しているかとカバー率を表示。配点に応じて出題する模擬試験つき
  - Linux: LFCA / LFCS / RHCSA(EX200) / RHCE(EX294) / LPIC-1〜3 / LinuC レベル1〜3 / CompTIA Linux+
  - コンテナ: DCA / EX188、レジストリは CKS のサプライチェーン分野に対応
  - Kubernetes: KCNA / KCSA / CKAD / CKA / CKS / CKNE / CNPA / CNPE と CNCF の関連認定（CAPA・CCA・KCA・ICA・PCA・OTCA・CGOA）
  - OpenShift: EX180 / EX280 / EX380 / EX288 / EX282 / EX316 / EX156 / EX336 / EX370 / EX430 / EX432 / EX378 / EX267
  - AWS: CLF-C02 / SAA-C03 / SOA-C03 / DVA-C02 / SAP-C02 / DOP-C02 / SCS-C03 / ANS-C01 / AIF-C01 / AIB-C01 / AIP-C01 / MLA-C02 / DEA-C01

問題集を終えたら、間違えた問題だけを集めた「解き直し」をすぐに始められます（解き直しの結果は記録を上書きしません）。

- **今日の 5 問と連続日数**（`#/today`）: 全分野から日付で決まる 5 問。毎日解くと連続日数が伸びます（この 7 日間の表示・最長記録）
- **間隔反復**: 間違えた問題は 1・2・4・8・16 日後に「復習」として戻り、5 回続けて正解すると「覚えた問題」になります（ドリル・模擬試験・今日の 5 問のすべての回答が対象）
- **資格別ロードマップ**（`#/roadmap/<試験 id>`）: CKA・RHCSA・SAA-C03 を学習ページの上に。基礎 → 実務 → 試験範囲の補講 → 演習ミッション → 模擬試験 → 本番モードの順に、次にやることを 1 つ示します（ほかの 57 試験も各試験範囲から開けます）
- **本番モードの模擬試験**（`#/exam/<id>/timed`）: 1 問 90 秒の制限時間、解説は最後にまとめて。結果は出題範囲（ドメイン）ごとの正答率つき
- **すべてから探す**（`#/search?q=`）: ミッション・問題集・学習問題 1 問ずつ・資格・コマンド辞典をまとめて検索。1 問だけ解くこともできます（`#/q/<問題 id>`）

AI・機械学習や言語フレームワークなど、このゲームの範囲外のドメインは「範囲外」と明示しています（カバー率には含めません）。合格すると XP とバッジが得られ、ミッションと同じキャリアに積み上がります。

## コマンド辞典（検索と関連）

画面上部の「コマンド辞典」、またはどの画面でも <kbd>Ctrl</kbd>+<kbd>K</kbd>（<kbd>/</kbd>・右上の ⌕）で開けます。ミッション中に開いても環境はそのままで、使用例の「入力」でターミナルに入ります。

- **コマンド名でも「やりたいこと」でも**: `ss`、`k get pods`、`ポートを使っているプロセス`、`消したい ファイル`、`CrashLoopBackOff` などで検索。言い換え（消したい→削除、重い→CPU/負荷）や助詞の違いを吸収します
- **660 項目 + 182 レシピ**: Linux（LPIC/LFCS の範囲とシェル組み込み・制御構文）、Docker、Harbor、kubectl、oc、aws。シミュレータで動かないが実務で必要なもの（helm・trivy・git など）も「実機のみ」として収録
- **関連をたどれる**: 各コマンドに書式・使用例・主なオプション・関連コマンド・一緒に使われるコマンド・そのコマンドを使うレシピ・学習問題・ミッション・公式ドキュメント
- **ターミナルからも同じ辞典**: `man <コマンド>` / `<コマンド> --help` / `whatis` が全コマンドに対応し、`apropos <やりたいこと>`（`man -k`）は日本語でも探せます
- 早見表（ミッション右側）・学習問題の「出てくるコマンド」・クリア画面のコマンド表も辞典につながっています

## シミュレータが扱えるもの（抜粋）

- **Linux（Ubuntu 22.04/24.04・RHEL 9）**: bash 互換シェル（変数展開・`$(...)`・ヒアドキュメント・関数・ループ・`[[ ]]`・リダイレクト・履歴・Tab 補完）、権限（所有者・umask・sudo・ACL・chattr）、ユーザー管理、入力を待つコマンド（`passwd`・`sudo`・`read`・`rm -i`・`visudo` など。スクリプトの中でも答えると続きから動く）、systemd/journalctl、apt/dnf、ネットワーク（ip/ss/ufw/firewalld/nmcli/netplan）、ストレージ（parted・LVM・mkfs・fstab・スワップ・オンライン拡張）など約 430 コマンド。対応範囲と再現できないものは [docs/LINUX-COVERAGE.md](docs/LINUX-COVERAGE.md) を参照
- **kubectl / oc**: get（-o wide/yaml/json/name/jsonpath, -l, -A, --show-labels）・describe・logs・apply/create/delete/edit/patch・scale・set image/env・rollout status/history/undo/restart・exec・run --rm・expose・top・cordon/drain・config。OpenShift は login・new-project・new-app・expose（Route）・SCC
- **Kubernetes の挙動**: スケジューラ（requests・taint・DiskPressure）、イメージ pull（存在しないタグ・401・Harbor ポリシー）、ConfigMap/Secret 参照、RollingUpdate（失敗時に旧 Pod を残す）、Service/Endpoints（selector・targetPort）、readinessProbe
- **docker / docker compose**: 実際のサブコマンドとオプションの大半（run・exec・cp・commit・build・volume・network・inspect・stats・events、compose の up・logs・exec・run・--build など）。コンテナの中は 1 台の小さなホストで、`docker run -it ubuntu bash` で入って `apt-get install` でき、Python（Flask・FastAPI）・Node.js（Express）・Go のアプリ、nginx・PostgreSQL・Redis が動きます。メモリの上限（137）、読み取り専用、ヘルスチェック、再起動の方針にも対応
- **harbor**: プロジェクト・自動スキャン・脆弱性一覧・脆弱性ブロック・robot アカウント
- **aws**: configure（対話式・プロファイル）・sts・ec2（インスタンス・SG・タグ・`--filters`・`wait`）・s3（ls・cp・mv・rm・sync・mb・rb）・s3api（ポリシー・Block Public Access・オブジェクト）・eks、`--query`（JMESPath 全体）/`--output json|text|table|yaml`。表示は本物の CLI の部品と見比べています（`tests/run-aws.js`）

## 開発者向け

```
index.html            画面構造（スクリプトの読み込み順もここが正）
css/app.css           「当番の机」の配色（先頭の変数。上のバー・ターミナル・ラックは両テーマとも暗い）・レイアウト・動き・レスポンシブ
css/fonts/            IBM Plex Mono / Sans（ラテン文字だけ。OFL）
js/core/util.js       共通処理・YAML パーサ/シリアライザ・仮想ファイルシステム
js/core/i18n.js       言語の選択と翻訳（IG.t・IG.i18n.deep・言語メニュー。下の「言語」を参照）
js/core/theme.js      ダーク/ライトの切り替え（自動→オフ→オン。localStorage "theme" は Home Page の全サイト共通）
js/core/first.js      最初の描画が知っておくこと（開く画面・保存データの有無・サイト一覧の中か）。トップの最初の画面は tools/desk.js が index.html に書いてある
js/i18n/<言語>/*.js   翻訳（ko / en-GB / zh-TW。ui・sim・missions・learn・ref の 5 ファイル）
js/sim/               シミュレーションモデル（DOM 非依存）
  images.js           イメージカタログとコンテナ起動判定
  world.js            1 ミッション分の世界（ホスト・クラスタ・HTTP 経路解決）
  linux.js            ホスト（ファイル・アカウント・サービス・パッケージ）
  inside.js           イメージとコンテナの中（小さなホスト。どのコマンドがあり、何のプログラムが動くか）
  servers.js nginx.js redis.js pg.js   コンテナやホストで動くサーバー（nginx の設定、Redis、PostgreSQL の SQL など）
  python.js pylib.js pytools.js pyweb.js   小さな Python とそのライブラリ（Flask・FastAPI・gunicorn・uvicorn）
  jslang.js node.js   小さな JavaScript と Node.js のライブラリ（Express など）
  k8s.js              Kubernetes / OpenShift クラスタ。1 つのクラスを pods.js（コンテナの中とボリューム）→ policy.js（権限と検査）→ openshift.js → workloads.js（コントローラ）→ kubelive.js（今の状態）→ kubenet.js（通信）→ k8s.js の順に継ぎ足している
  kinds.js            マニフェストの検査と既定値。kubetypes.js（型の表）・kuberoles.js（RBAC の既定のロール）は tools/kube.js が書く
  docker.js dockerfile.js registry.js   Docker エンジン・docker build（BuildKit の手順とキャッシュ）・レジストリ
  harbor.js aws.js monitor.js selinux.js   ほかのサービスのモデル（harbor は CLI も）
  crypt.js sudoers.js deflate.js   パスワードのハッシュ（SHA-512 などは本物と同じ値、Ubuntu の yescrypt は形だけ）、sudoers の文法と判定、gzip と zip の圧縮後の大きさ
  jmespath.js awsprint.js pyyaml.js   aws の --query と --output（表・テキスト）、PyYAML と同じ書き方の YAML
js/cmd/bash.js        bash の字句解析・構文木・展開・計算・実行（エラーの文も bash 5.1 のとおり）
js/cmd/shell.js       シェル本体（コマンド実行・変数・権限・ssh/sudo のスタック・ジョブ・Tab 補完）。入力を待つコマンドはジェネレータで、yield* ctx.ask(…) が 1 行、yield* ctx.edit(…) がエディタを待つ
js/cmd/builtins.js printf.js   組み込みコマンド（declare・set・trap・getopts・read・mapfile など）と、awk も使う printf
js/cmd/passwd.js shadow.js sudo.js accounts.js   パスワードを決める・確かめる、アカウントの追加と変更（shadow-utils）、su と sudo、Ubuntu の adduser
js/cmd/ls.js filecopy.js filetools.js findxargs.js tar.js compress.js   ls、cp・mv・rm など、chmod・stat など、find と xargs、tar、gzip・xz・zip など
js/cmd/launchers.js     ほかのコマンドを起動するもの（env・timeout・nohup・setsid・flock・watch など）
js/cmd/dates.js         日付の読み書き（date、strftime、「next monday」などの言い方）とタイムゾーン。サーバーの時計とログは UTC
js/cmd/coreutils.js textproc.js sysutils.js netutils.js extras.js curl.js   Linux コマンド群
js/cmd/storage.js partitions.js filesystems.js blockdev.js   ディスク: mount・df・lsblk とディスクの状態、fdisk・parted・sfdisk、mkfs・e2fsck・wipefs など、dd と /dev への読み書き
js/cmd/lvm.js lvmvolumes.js lvmreports.js lvmhelp.js dmsetup.js   LVM（pv・vg のコマンド / lv のコマンド / pvs・vgs・lvs の表 / 本物の --help の文章と列の一覧）と dmsetup
js/cmd/dns.js          名前を引くコマンド（dig / nslookup / host。クラスタの中では CoreDNS の答え）
js/cmd/options.js     存在しないオプションの文面（どのオプションがあるかは本物の coreutils と grep に尋ねた表）
js/cmd/docker.js compose.js   docker と docker compose（オプションの一覧は --help の文面そのもの）
js/cmd/python.js node.js go.js pkginside.js   python3・pip・venv、node・npm、go、コンテナの中の apt-get と apk
js/cmd/aws.js awsops.js awss3.js   aws（オプションと設定ファイルの読み方・エラーの文面 / ec2・eks・sts / s3・s3api）
js/cmd/dialog.js      質問をして答えを待つコマンドの土台（aws configure など）
js/cmd/listen.js      待ち受けるもの（python3 -m http.server、nc -l、kubectl port-forward、ssh -L / -R のトンネル）と python3 -m json.tool
js/core/yaml.js       YAML の読み書き（kubectl が使うライブラリと同じ読み方とエラーの文面）
js/cmd/kubectl.js     kubectl。作る・変えるは kubechange.js と kubemake.js、表と -o は kubeprint.js、describe は kubedescribe.js、中に入る logs・exec・run・cp・debug は podcmd.js、explain と --help は kubedocs.js（文章は kube.json と oc.json）、オプションの表は kubeflags.js（tools/kube.js が書く）、Tab の候補は kubewords.js
js/cmd/oc.js kustomize.js crictl.js   oc だけにあるコマンド、kustomize、ノードの中のコンテナを見る crictl
js/cmd/jqwasm.js      本物の jq（下の wasm/corelab-jq.wasm）を読み込んで呼ぶ。読み込み前は textproc.js の JS 版 jq が答える
wasm/jq/              jq の Rust 側（jaq を WebAssembly に。時間 2 秒・メモリ 256 MB・出力 1 MB で止める）
wasm/corelab-jq.wasm  その成果物（コミットする。VM ではビルドしない）
js/game/engine.js     トラック・ランク・バッジ・セッション（目標判定/採点）・進捗保存
js/game/learn.js      ラーニング層（段階・問題集・資格カタログ・ドリル/模擬試験の実行と採点）
js/game/study.js      学習の習慣づけ（問題 id・間隔反復・今日の 5 問と連続日数・資格別ロードマップ・本番モード・全文検索）
js/game/drills/*.js   学習問題（段階別は <分野>.js、資格対策の補講は extra-<分野>.js）
js/game/certs/*.js    資格カタログ（試験コード・公式 URL・出題範囲と配点・対応する問題集）
js/game/missions/*.js ミッション定義（データ駆動）
js/ui/datacenter.js   アイソメトリックのデータセンター描画（Canvas 2D）
js/ref/cmdref.js      コマンド辞典の本体（登録・検索・関連づけ・apropos。DOM 非依存）
js/ref/<分野>.js      辞典のデータ（linux.js / linux-tasks.js / docker.js / harbor.js / k8s.js / openshift.js / aws.js）
js/ui/ref.js          辞典の画面部品（#/ref のページと Ctrl+K の検索で共用）
js/ui/home.js         ホーム（いま鳴っている障害・ターミナル・全ミッション・キャリア）
js/ui/duty.js         当番と障害報告書の画面
js/ui/app.js          画面制御（ミッション・ターミナル・エディタ・画面の切り替え）
js/ui/wrap.js         日本語・中国語の自然な改行（文節で折り返す）と、-h・web-21 などを途中で切らない印
portal.json           サイト一覧（Home Page）の CoreLab カードに出す「すぐ遊べるミッション」
find.json             全サイトの検索（Home Page の Ctrl+K）に渡す一覧（ミッション・問題集・資格・レシピ・コマンド、4 言語）。tools/find.js が作る
app/                  ホーム画面に追加したとき（Android、PC の Chrome・Edge）の名前・アイコン・長押しのメニュー（<言語>.json。js/core/i18n.js が選ぶ）
og.png                リンクを貼ったときのプレビュー画像（1200×630。index.html の og:image）/ apple-touch-icon.png ホーム画面のアイコン
tests/run-solutions.js 全ミッションの模範解答を自動プレイして解けることを検証（portal.json のミッションも確認）
tests/run-linux.js    Linux シミュレータの回帰テスト（実機の出力・エラー・終了コードと照合）
tests/run-manifests.js 書き間違えたものも含む YAML と Kustomize のフォルダを、本物の kubectl の値・エラーの文と比べる
tests/run-programs.js tests/programs/ の Python・JavaScript・シェルスクリプトを動かし、本物の Python 3.10・Node.js 22・bash 5.1 の出力と比べる
tests/run-terminal.js tests/terminal/ の操作（打った行と画面）をもう一度たどり、同じ画面になるか比べる
tests/run-aws.js      aws の --query と --output を、本物の AWS CLI の部品の答え（tests/aws/。record.py で取り直す）と比べる
tests/run-learn.js    学習問題・資格カタログの検証（出典・配点・採点・模擬試験・進捗）
tests/run-ref.js      コマンド辞典の検証（全コマンドの収録・リンク・全使用例の実行・検索品質・man/apropos）
tests/run-i18n.js     翻訳の検証（訳のない文・{名前} の欠け・各言語で全ミッションが解けるか・portal.json・用語集どおりの訳語・ターミナル出力に日本語が残らないか）
tests/run-wrap.js     改行してよい場所の検証（かつて単語の途中で切れた文）
tests/run-motion.js   スクロールに結び付けた動きが、始まりの姿でも読めるか（ページ全体のスクリーンショットで抜けないように）
tests/run-find.js     find.json が今の内容どおりか、アドレスが実在するか
tests/run-fonts.js    書体のファイル（ブラウザが 1 年持つので、中身を変えたら名前も変える）と、その先読み
tests/run-ui.js       実際のブラウザで全画面を操作（4 言語）: スクリプトエラーゼロ、ko / en-GB / zh-TW の画面に日本語が残らないか、壊れたアドレスや壊れた保存データでも止まらないか
```

### テスト

```bash
node tests/run-solutions.js          # 全ミッション
node tests/run-solutions.js k8s-03 -v # 1 本を出力付きで
node tests/run-jq.js                 # jq（WebAssembly 版と JS 版）
node tests/run-linux.js              # Linux の回帰テスト（約 580 件）
node tests/run-linux.js lvm -v       # 名前に lvm を含むケースだけ
node tests/run-terminal.js docker    # 端末の操作の記録（1 ファイルだけ）
node tests/run-terminal.js --record  # 今の画面を記録し直す（git diff を読んで、違いが意図どおりか確かめる）
node tests/run-programs.js --record <python3.10> <node 22> <bash 5.1>   # 本物の出力を取り直す（- は飛ばす）
node tests/run-learn.js              # 学習問題と資格カタログ
node tests/run-learn.js -v           # 資格ごとのカバー率つき
node tests/run-ref.js                # コマンド辞典（約 1,150 の使用例をシミュレータで実行）
node tests/run-i18n.js               # 3 言語の翻訳（ko / en-GB / zh-TW）
node tests/run-i18n.js en-GB -v      # 1 言語だけ、全件表示
npx playwright install chromium      # （初回だけ）run-ui.js 用のブラウザ
node tests/run-ui.js                 # ブラウザで全画面（4 言語、1 言語約 3 分）
node tests/run-ui.js ko --quick      # 1 言語、ミッションとドリルを間引いて約 50 秒
```

各ミッションについて「開始時点で目標が未達成であること」と「模範解答で全目標を達成できること」を確認します。ミッションやシミュレータを変更したら必ず実行してください。

### 書式とチェック

Home Page・News Site と共通のルールです（1 行 120 字・ダブルクォート・LF ほか）。まとめは [Home Page の docs/CONVENTIONS.md](https://github.com/AlstRafe/home-page/blob/master/docs/CONVENTIONS.md)。VS Code は推奨拡張（EditorConfig・Prettier・ESLint）を入れると保存時に整形します。

```bash
npm install       # 初回だけ（Prettier と ESLint。ゲーム自体はパッケージ不要）
npm run format    # Prettier で整形
npm run lint      # 整形済みかの確認と ESLint（警告 0 件まで）と TypeScript の型チェック（tsc -p .）
npm test          # 上のテストをすべて
npm run find      # find.json を作り直す（ミッション・問題集・資格・辞典・その訳を変えたとき）
npm run desk      # トップの最初の画面を index.html と js/i18n/*/desk.js に書き直す（各分野の 1 本目のミッションの文や、そこの画面の文を変えたとき）
```

GitHub に push すると Actions（`.github/workflows/ci.yml`）が `npm test` と `npm run lint`（警告 0 件まで）を通します。VM は master を 1 分以内に配信するので、赤くなったらすぐ直してください。

型は JSDoc（`/** @type {HTMLElement} */` など）と `types/globals.d.ts` に書きます。JS はビルドせずそのまま配信し、TypeScript（tsconfig.json の `checkJs`）は確かめるだけです。

jq の Rust を変えたら `sh wasm/jq/build.sh`（rustup があれば版とターゲットは `wasm/jq/rust-toolchain.toml` が入れる）で `wasm/corelab-jq.wasm` を作り直してコミットします。CI は同じ手順で作って 1 バイトも違わないことを確かめます（`cargo fmt --check`・`clippy -D warnings` も）。Rust の版を上げるときは rust-toolchain.toml と Cargo.toml の rust-version を一緒に。

index.html（本文が翻訳を引くキー）と js/ref・js/i18n（1 行 1 項目の表）は整形しません（`.prettierignore`）。

### コマンド辞典への追加

`js/ref/<分野>.js` の `IG.registerCommands({...})` に足します。書式は `js/ref/cmdref.js` 冒頭のコメントを参照してください。

```js
c('ss', 'net', 8, 'another utility to investigate sockets',          // 名前・分類・man のセクション・man の NAME 行
  '待ち受け中のポート・接続を表示する（netstat の後継）。',             // 説明（最初の文が一覧と apropos に出ます）
  'ss [options] [ FILTER ]',                                          // 書式
  [['sudo ss -tlnp', '待ち受け中の TCP ポートとプロセス']],           // 使用例（3 つ目に 1 を書くと「実機のみ」）
  'netstat, lsof, ip', 'ポート 待ち受け 接続 確認'),                  // 関連コマンド・検索用の言い換え
```

- シミュレータで動かないコマンドは `{ nosim: true }`、別名は `same('egrep', 'grep', 1, '…')`
- 「やりたいこと」は `tasks: [{ q: '〜する', k: '言い換え', do: [['コマンド', '説明']], note: '…' }]`
- シミュレータに新しいコマンドを足したら辞典にも登録してください（`node tests/run-ref.js` の coverage が確認します）
- 使用例は自動でシミュレータ実行され、未対応のオプションや存在しない関連コマンドはテストで検出されます

### 学習問題の追加

`js/game/drills/` で `IG.registerDrills({...})`（段階別 5 本）または `IG.addExtras({...})`（資格対策の補講）を呼びます。

```js
IG.addExtras({
  topic: "k8s",
  refs: { helm: ["Helm Docs", "https://helm.sh/docs/"] }, // 出典（公式ドキュメント）
  extras: [
    {
      id: "workloads",
      title: "ワークロードとパッケージ",
      goal: "到達目標",
      refs: ["helm"],
      points: ["要点…"],
      qs: [
        { q: "設問", c: ["正解", "誤り1", "誤り2"], x: "解説", r: "helm" }, // 選択式（c[0] が正解）
        { q: "設問", a: "helm rollback web", ok: [/^helm rollback web$/], x: "解説", r: "helm" }, // 記述式
      ],
    },
  ],
});
```

段階別の問題集に `missions: ['k8s-01']` を書くと、そのミッションの「必要な知識」に表示されます。資格は `js/game/certs/` で `IG.registerCerts({...})` に公式の出題範囲（配点の合計は 100）と対応する問題集（`'<分野>:<段階>'` または `'<分野>:#<補講 id>'`）を書きます。追加したら `index.html` の `<script>` に足し、`node tests/run-learn.js` を実行してください。

### ミッションの追加

`js/game/missions/` のファイルで `IG.registerMission({...})` を呼ぶだけです。

```js
IG.registerMission({
  id: "k8s-07",
  track: "k8s",
  order: 7,
  difficulty: 2,
  par: 420,
  xp: 180,
  title: "タイトル",
  summary: "一覧に出る一行説明",
  story: ["ブリーフィング本文…"],
  setup(w, B) {
    // w = IG.World, B = IG.build ヘルパー
    const cl = B.cluster(w, { name: "training-cluster", namespaces: ["demo"], ns: "demo" });
    w.addImage("registry.lab.local/demo/app:1.0", { kind: "app", app: "app", port: 8080 });
    B.apply(cl, B.deploy("app", "demo", { image: "registry.lab.local/demo/app:1.0", port: 8080, replicas: 2 }));
    B.files(w, { "/home/operator/manifests/app.yaml": "..." });
  },
  objectives: [
    {
      title: "目標",
      detail: "説明",
      hints: ["ヒント1", "ヒント2 `コマンド`"],
      check: (w, c) => c.cluster().healthy("demo", "app", 2),
    }, // c.ran(/re/), c.http(fn), c.file(path) など
  ],
  solution: ["kubectl get pods", "..."], // テストで自動実行される模範解答
  debrief: { points: ["学び"], commands: [["kubectl …", "説明"]] },
});
```

新しいファイルを作ったら `index.html` の `<script ... defer>` に追加してください（テストも同じ順序で読み込みます。`defer` を付けると HTML を読み終えてから順に実行され、最初の表示を待たせません）。

### 言語

文はすべて日本語で書き、表示するときにその日本語を各言語の訳（`js/i18n/<言語>/*.js` の `"日本語": "訳"`）で引き当てます。訳がない文は日本語のまま出ます。

- コードの文は `IG.t('〜を表示する')`、差し込みは `IG.t('{n} 件', { n })`（画面のコードでは `T(...)`）
- ミッション・学習問題・辞典のデータは登録時に `IG.i18n.deep()` が訳すので、そのまま日本語で書けばよい。`id`・`solution`・`cmd`・`a`・`ok` などターミナルに打つ値は訳しません（一覧は `js/core/i18n.js` の `KEEP`）
- `index.html` の文は起動時に訳します。中にタグを含む文は要素に `data-i18n` を付けて丸ごと 1 文にします
- トップの最初の画面（`index.html` の class `draft`）と見出しの下の文は、スクリプトが描くとおりの形で先に書いてあります（日本語は `index.html`、ほかは `js/i18n/<言語>/desk.js`）。手では直さず `npm run desk` で書き直します
- 選んだ言語は Cookie `lang` に入り、Home Page の他のサイトと共有されます（単体で開いたときは localStorage にも保存）

日本語の文を足したり変えたりしたら、ko / en-GB / zh-TW の 3 ファイルすべてに同じ日本語をキーにした訳を足し、`node tests/run-i18n.js` を実行してください（訳のない文を一覧します）。表記は en-GB が英国式（centre・licence・optimise）、zh-TW が台湾の用語（伺服器・連接埠・映像倉庫）、`{名前}` とコマンド・パス・コードは訳さずそのまま。辞典の検索語（`k`）は各言語の言い換えを空白区切りで書きます。

同じ用語は全ファイルで同じ訳語にします（ポリシー = 정책 / policy / 政策、マニフェスト = 매니페스트 / manifest / 資訊清單、ミッションのクリア = 클리어 / clear / 完成 など）。対応表は `tests/run-i18n.js` の `GLOSSARY` で、外れた訳はテストが一覧します。新しい用語が何度も出てくるなら、そこに 1 行足してください。韓国語の引用は「」ではなく ' ' を使います。

## ロードマップ

- 3D 化: `IG.DC.sceneFromWorld()` / `sceneFromProgress()` が返すシーン（ゾーン・ラック・ユニット・リンク）は描画方式に依存しないデータです。将来は Three.js などの 3D レンダラに差し替えて、Steam の Data Center のようにデータセンター内を歩き回れる形を目指します。
- ミッション追加（NetworkPolicy・PV/PVC・HPA・Ingress・IAM・Terraform など）
- 時間経過で悪化するインシデント（SLA ゲージ）・ランダム障害モード
