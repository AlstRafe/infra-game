# Linux シミュレータ対応表

CoreLab の Linux はブラウザ内のシミュレーションです。インフラ運用でよく使う範囲について、実機（Ubuntu 22.04 / 24.04、RHEL 9）と同じ書式・出力・エラーメッセージ・終了コードになるよう作り込んでいます。網羅性のチェックには LPIC-1（101/102）と LFCS（Operations / Networking / Storage / Essential Commands / Users & Groups）の出題範囲を使いました。

- 実装コマンド数: 約 430
- 回帰テスト: `node tests/run-linux.js`（約 580 件、実機の出力と照合）、`node tests/run-programs.js`、`node tests/run-terminal.js`（`tests/terminal/`。アカウント・sudo・ファイル・圧縮の約 2,900 行は、本物の Ubuntu 22.04 と Rocky Linux 9 に同じ行を打って見比べたもの）
- 練習場所: フリーラボの `ssh lab-ubuntu`（Ubuntu 24.04・未使用の 20GB ディスク付き）と `ssh lab-rhel`（RHEL 9・LVM 構成・10GB ディスク付き）

凡例: ✅ 対応 / △ 一部対応（制限あり） / ❌ 非対応（理由つき）

## シェル（bash 5.1 相当）

本物の bash 5.1.16 に同じスクリプトを渡し、出力・エラーの文・終了コードを比べています（`tests/programs/shell.txt`、245 本）。

| 機能                                                                                            | 状態 | 備考                                                                                                |
| ----------------------------------------------------------------------------------------------- | ---- | --------------------------------------------------------------------------------------------------- |
| 変数・`export`・`unset`・`readonly`・`local`・`declare`（`-i` `-l` `-u` `-n` `-p` `-f`）        | ✅   | `export` しない変数は子プロセス（`bash -c`、スクリプト）に渡らない                                  |
| 配列・連想配列（`${a[@]}`・`${!a[@]}`・`${#a[@]}`・`+=`）・`mapfile`・`read -a`                 | ✅   | 連想配列の並び順も bash のハッシュのとおり                                                          |
| `${var:-x}` `${#v}` `${v%.*}` `${v//a/b}` `${v:0:3}` `${v^^}` `${!v}` `${v@Q}` など             | ✅   |                                                                                                     |
| `$(...)`・バッククォート・`<(...)`・`$((...))`・`((...))`・`let`                                | ✅   | 計算は 64 ビット整数。`2#101`・`**`・`?:` も                                                        |
| ブレース展開・`~`・グロブ（`globstar`・`extglob`・`nullglob`）・単語分割・クォート（`$'...'`）  | ✅   | 一致しないグロブはそのまま残る（bash と同じ）                                                       |
| `if`・`for`（リスト/C 形式）・`while`・`until`・`case`（`;&` `;;&`）・`select`・関数・`return`  | ✅   | `FUNCNAME`・`BASH_LINENO`・`caller` も                                                              |
| `[ ]`・`test`・`[[ ]]`（パターン・`=~` と `BASH_REMATCH`）                                      | ✅   |                                                                                                     |
| パイプ・`&&`・`\|\|`・`;`・`!`・`\|&`・`PIPESTATUS`・サブシェル `( )`・グループ `{ }`           | ✅   | `coproc` は ❌                                                                                      |
| リダイレクト（`>` `>>` `>\|` `<` `<>` `2>&1` `&>` `3>` `>&-` `{fd}>`）・ヒアドキュメント・`<<<` | ✅   | `sudo echo x > /etc/f` が失敗するのも実機どおり                                                     |
| `read`（パイプ・ヒアドキュメント・`while read`・端末で打った行）                                | ✅   | `-s`（表示しない）、`-p`（プロンプト）、`-n`、`-d`、`-u`、`-t`（時間切れは 142）も。終わりは Ctrl+D |
| 入力を待つコマンド（スクリプトの中でも）                                                        | ✅   | 答えると続きから動く。Ctrl+C で中断、`timeout` の時間切れも。`$( )` の中だけは待てない              |
| `printf`（`%q` `%b` `%(...)T` `-v`）・`getopts`・`shift`・`eval`・`exec`                        | ✅   |                                                                                                     |
| `trap`（`EXIT` `ERR` `DEBUG` `RETURN` とシグナル）                                              | ✅   |                                                                                                     |
| `set`（`-e` `-u` `-x` `-v` `-n` `-f` `-C` `-E` `-T` `-o pipefail` など）・`shopt`               | ✅   | `-e` が効かない場所（`if` の条件、`&&` の左など）も実機どおり                                       |
| 書き間違い（閉じ忘れ・余分な `done` など）                                                      | ✅   | 行番号とメッセージも bash のとおり。`bash -n` でも確かめられる                                      |
| 履歴（`history`・`!!`・`!n`・`!$`・Ctrl+R）・`alias`・`source`・`type`                          | ✅   |                                                                                                     |
| 複数行入力・Tab 補完                                                                            | ✅   |                                                                                                     |
| スクリプト実行（shebang・`chmod +x`・`bash -x`）                                                | ✅   | `python3`・`node` のスクリプトも動く（小さな処理系）。Perl・Ruby は ❌                              |
| バックグラウンド `&`・`jobs`・`fg`・`wait`（`-n`）・`kill %1`・`nohup`・`disown`                | ✅   | 待ち受けるもの（`python3 -m http.server &` など）は動き続ける                                       |

## ファイル・権限

| 機能                                                                                                         | 状態 | 備考                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------ | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ls`・`cp`・`mv`・`rm`・`mkdir -p`・`ln -s`・`link`/`unlink`・`install`・`mkfifo`・`shred`                   | ✅   | `rm -rf /` は実機同様に拒否。`-i` や書き込み禁止のファイルは聞いてくる。ハードリンクと穴あきファイルも                                                 |
| パーミッション（rwx・所有者・グループ・umask・sticky bit）での拒否                                           | ✅   | `/etc/shadow`・`/root` は一般ユーザーから読めない                                                                                                      |
| `chmod`（数値・記号）・`chown`・`chgrp`（-R）                                                                | ✅   | setgid ディレクトリの中に作ったファイル・ディレクトリはグループを引き継ぐ                                                                              |
| ACL（`setfacl -m/-x/-b/-d/-R`・`getfacl`）                                                                   | ✅   | 名前付きユーザー/グループ・マスク・既定 ACL の継承まで権限判定に反映。`ls -l` の `+` 表示あり。Ubuntu では `sudo apt install acl` が必要（実機どおり） |
| `chattr +i / +a`・`lsattr`                                                                                   | ✅   | `+i` は root でも書き込み・削除不可（Operation not permitted）。`+a` はリダイレクトの追記のみ許可し、削除を拒否                                        |
| `stat`・`file`・`du`・`find`（-name -type -size -mtime -user -perm -exec -delete …）                         | ✅   |                                                                                                                                                        |
| `md5sum`・`sha1sum`・`sha256sum`・`sha384sum`・`sha512sum`・`cksum`（実際の値・`-c` 検証）                   | ✅   |                                                                                                                                                        |
| `tar`（c/x/t/r/u/d・z/j/J・-C・--exclude・--strip-components）・`gzip`・`xz`・`bzip2`・`zstd`・`zip`/`unzip` | ✅   | gzip と zip の大きさは実際に圧縮した値。中身はシミュレータ独自形式（`file` での判別は実機どおり）                                                      |
| `od`・`xxd`（-p -r -i）・`hexdump -C`                                                                        | ✅   |                                                                                                                                                        |
| `vi`/`vim`/`nano`                                                                                            | ✅   | 画面上のエディタ。vi は NORMAL モードから（移動・`dd` `yy` `p` `u` `.`・検索・`:%s`・`:wq`）。スクリプトの途中で開いたときは、閉じるまで待つ           |
| `less`/`more`                                                                                                | △    | 全文表示（ページ送り・検索なし）                                                                                                                       |

## テキスト処理

| 機能                                                                                                                     | 状態 | 備考                                             |
| ------------------------------------------------------------------------------------------------------------------------ | ---- | ------------------------------------------------ |
| `grep`（-i -v -n -c -l -r -E -F -P -w -o -A/-B/-C -q）・カラー表示                                                       | ✅   |                                                  |
| `sed`（s///・アドレス・範囲・d p a i c y q・-n -i -E・ホールドスペース）                                                 | ✅   |                                                  |
| `awk`（BEGIN/END・連想配列・制御構文・printf・split/sub/gsub/match・-F -v）                                              | ✅   | `getline` は ❌                                  |
| `sort`・`uniq`・`cut`・`paste`・`tr`・`wc`・`head`・`tail`・`join`・`split`・`comm`・`column`・`fmt`・`nl`・`tac`・`rev` | ✅   | `tail -f` は現時点の内容のみ                     |
| `diff`（-u -q）・`cmp`・`xargs`（-p も）・`tee`・`printf`・`seq`・`expr`・`bc`・`numfmt`・`factor`                       | ✅   |                                                  |
| `jq`                                                                                                                     | ✅   | 本物の jq の文法（WebAssembly 版）               |
| `iconv`（-f -t -l・ASCII 変換時の illegal input 検出）                                                                   | △    | 変換表は持たず、文字コードの判定とエラーのみ再現 |
| `date`（+書式・-d）・`base64`・`strings`（binutils 導入後）                                                              | ✅   |                                                  |

## ユーザー・権限昇格

| 機能                                                                                                                                                                  | 状態 | 備考                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `whoami`・`id`・`groups`・`who`・`w`・`last`・`lastb`・`getent`・`logname`・`tty`                                                                                     | ✅   |                                                                                                                                               |
| `sudo`（-i -u -l -v -k -n -S -b -e）・`/etc/sudoers` と `sudoers.d`（別名・`NOPASSWD`・`Defaults`）・auth.log への記録                                                | ✅   | 打った文字は表示されず、3 回まで聞き直す。一度通ると 15 分（RHEL は 5 分）は聞かれない                                                        |
| `useradd`・`usermod`・`userdel -r`・`groupadd`・`groupmod`・`gpasswd`・`chpasswd`・`passwd`（-l -u -d -e -S）・`chage`・`chsh`・`chfn`・`adduser`/`deluser`（Ubuntu） | ✅   | `/etc/passwd` `/etc/group` `/etc/shadow` に反映。弱いパスワードの断り方、聞かれる順番、終了コードも実機どおり。`chsh` は `/etc/shells` を検証 |
| `su`（- と -c）・`runuser`・`newgrp`・`sg`                                                                                                                            | ✅   | 一般ユーザーは相手のパスワードを聞かれる。パスワードのない相手には入れない                                                                    |
| `visudo`（-c -f）・`vipw`・`vigr`・`sudoedit`                                                                                                                         | ✅   | 書き間違えたまま閉じると「What now?」と聞いてくる。`/etc/passwd` を直接書き換えてもアカウントは変わらない                                     |
| グループ追加の反映タイミング                                                                                                                                          | ❌   | 実機では再ログインまで新しいグループが効かないが、シミュレータでは即時に反映される                                                            |

## プロセス・サービス・ログ・ジョブ

| 機能                                                                                                                         | 状態 | 備考                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `ps`・`pgrep`・`pidof`・`pstree`・`kill`・`pkill`・`killall`・`nice`・`renice`・`pmap`・`ionice -p`・`taskset -p`・`chrt -p` | ✅   | `nohup`・`setsid`・`timeout`・`flock`・`stdbuf`・`env` で起動したものも親子関係のとおりに並ぶ                                          |
| `top`・`htop`・`watch`                                                                                                       | △    | 1 回分のスナップショットを表示                                                                                                         |
| `systemctl`（status/start/stop/restart/reload/enable/disable/--now/mask/cat/show/daemon-reload/--failed）                    | ✅   | 自作ユニットも起動可。ExecStart 不備は 203/EXEC で失敗                                                                                 |
| `journalctl`（-u -n -f -e -x -p -k -r --since）・`logger`・syslog/auth.log・`logrotate`                                      | ✅   | `-f` は現時点まで表示                                                                                                                  |
| `crontab`（-l -e -r・書式検証）・`at`/`atq`/`atrm`（at 導入後）                                                              | △    | 登録・一覧・削除は可能。時刻になってもジョブは実行されない                                                                             |
| `reboot`・`shutdown -r`                                                                                                      | ✅   | enable 済みのサービスだけ起動し、マウントは fstab から復元。nofail のない壊れた fstab 行は警告（実機は emergency mode で起動が止まる） |
| `loginctl`（list-sessions / enable-linger）・`systemd-run`・`coredumpctl`・`udevadm`                                         | △    | 表示と基本操作のみ                                                                                                                     |
| `sar`（-u -r -q -b -n・間隔指定）・`pidstat`・`iostat`・`vmstat`・`mpstat`（sysstat 導入後）                                 | ✅   | Ubuntu は収集無効が既定のため `sar` 単体はエラー（実機どおり）                                                                         |

## パッケージ

| 機能                                                                                           | 状態 | 備考                                                                               |
| ---------------------------------------------------------------------------------------------- | ---- | ---------------------------------------------------------------------------------- |
| `apt`/`apt-get`（update・install・remove・purge・list・search・show・policy）・`dpkg -l/-L/-S` | ✅   | 導入するとコマンドが使えるようになり、nginx・apache2・redis 等はサービスとして起動 |
| `dnf`/`yum`・`rpm -qa/-q/-qf/-ql/-qi`                                                          | ✅   |                                                                                    |
| 未導入コマンドの案内（Ubuntu の command-not-found）                                            | ✅   | 例: `strings` → `sudo apt install binutils`、`nmcli` → `network-manager`           |
| 実際のパッケージの中身・依存解決                                                               | ❌   | 収録カタログ内のパッケージのみ                                                     |

## ネットワーク

| 機能                                                                                                                              | 状態 | 備考                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `ip a/link/route/neigh`・`hostname -I`・`ifconfig`・`ethtool`（-i -S）                                                            | ✅   |                                                                                                                                               |
| `ss`・`netstat`・`lsof -i`・`fuser`                                                                                               | ✅   |                                                                                                                                               |
| `ping`・`traceroute`・`tracepath`・`mtr --report`・`arping`・`dig`・`host`・`nslookup`・`resolvectl`                              | ✅   | `/etc/hosts` は ping/curl/getent に効き、dig/host には効かない（実機どおり）                                                                  |
| `curl`・`wget`・`nc -zv`・`telnet`・`openssl s_client`                                                                            | ✅   | 外部インターネットには出られない（`whois` もエラー）                                                                                          |
| `ssh`（config・known_hosts・リモートコマンド）・`scp`・`rsync`・`ssh-keygen`・`ssh-copy-id`・`ssh-keyscan`・`ssh-agent`/`ssh-add` | ✅   | 鍵認証のみ。秘密鍵のパーミッションが緩いと ssh-add が拒否                                                                                     |
| `ufw`・`iptables`・`firewall-cmd`（--permanent と --reload の違い、--runtime-to-permanent を含む）                                | ✅   | 他ホストからの到達性に実際に反映（firewalld が拒否すると `No route to host`）。reboot で runtime だけのルールは消える                         |
| `nmcli`（general/device/connection show・modify・up）・`netplan`（get/generate/try/apply/status）・`networkctl`                   | △    | 表示、設定値の保存、netplan の YAML 検証（未知のキー・パーミッション警告）まで。IP アドレス自体は変わらない（他ホストとの通信を壊さないため） |
| `ip addr add` など一時的なアドレス変更                                                                                            | ❌   | 案内を表示                                                                                                                                    |
| `tcpdump`・`nmap`                                                                                                                 | △    | 代表的な出力のみ                                                                                                                              |
| `openssl`（version・rand・passwd・genrsa・req -x509・x509 -text/-dates/-checkend・dgst）                                          | ✅   | シミュレータで作った証明書は内容を読み戻せる                                                                                                  |
| Web/DB サーバー（nginx・apache2 の `apache2ctl configtest`/`a2ensite`・`httpd -t`・`redis-cli`・`psql -l`）                       | △    | 起動・設定ファイル・ポートは反映。任意の SQL や redis の高度なコマンドは ❌                                                                   |

## ストレージ

| 機能                                                                                                                                                                     | 状態 | 備考                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- | ---------------------------------------------------------------------------------------------------------------- |
| `df`（-h -T -i）・`lsblk`（-f -o -p -d）・`blkid`（-s -o value）・`findmnt`（--verify）・`mount`・`umount`（使用中は busy）                                              | ✅   |                                                                                                                  |
| パーティション作成: `parted -s`（mklabel・mkpart・rm・resizepart・set）・`fdisk` へのパイプ入力（g/o/n/d/t/p/w）・`growpart`                                             | ✅   | `parted -l`・`fdisk -l` にも反映。fdisk の対話画面は ❌（パイプで入力）                                          |
| ファイルシステム: `mkfs.ext4`/`mkfs.xfs`（既存署名の確認・-F/-f）・`wipefs`・`e2label`・`e2fsck`・`xfs_repair`                                                           | ✅   | ルートディスクの変更は訓練環境では禁止                                                                           |
| LVM: `pvcreate`・`vgcreate`・`vgextend`・`vgreduce`・`lvcreate`（-L / -l 100%FREE）・`lvextend`（-r）・`lvreduce`・`lvremove`・`lvrename`・`pvs`/`vgs`/`lvs`・`*display` | ✅   | エクステント（4MiB）単位の計算、空き不足・使用中・確認プロンプト（-y）を再現。スナップショット・thin・RAID は ❌ |
| オンライン拡張: `resize2fs`・`xfs_growfs`                                                                                                                                | ✅   | LV を広げただけでは `df` は増えない。ext4 のオフライン縮小は e2fsck 必須、XFS は縮小不可（実機どおり）           |
| スワップ: `mkswap`（デバイス/ファイル）・`swapon`（--show -a）・`swapoff`・`free` への反映                                                                               | ✅   | スワップファイルのパーミッション警告あり                                                                         |
| `/etc/fstab`（UUID= / LABEL= / デバイス名・nofail・noauto）・`mount -a`・daemon-reload の警告                                                                            | ✅   |                                                                                                                  |

## システム情報・ロケール・時刻

| 機能                                                                                            | 状態 | 備考                                                                                      |
| ----------------------------------------------------------------------------------------------- | ---- | ----------------------------------------------------------------------------------------- |
| `free`・`vmstat`・`uptime`・`uname`・`lscpu`・`lspci`・`dmidecode`・`getconf`・`ldd`・`hwclock` | ✅   |                                                                                           |
| `sysctl`（-a -w -p）と `/proc/sys`・`dmesg`・`lsmod`・`hostnamectl`・`timedatectl`・`chronyc`   | ✅   |                                                                                           |
| `locale`・`locale -a`・`locale-gen`・`localectl`（status / set-locale / list-locales）          | ✅   | 日本語ロケールは Ubuntu は `locale-gen`、RHEL は `glibc-langpack-ja` が必要（実機どおり） |

## 再現できないもの（シミュレーションの限界）

- 対話型の画面操作（top/htop のキー操作、less のページ送り、tmux/screen、fdisk・parted の対話モード）
- apt・dnf・fdisk・mkfs などの `[y/n]` の確認と、ssh のパスワード認証。代わりに `-y`・`-F`・`echo y |` などを案内します
- Perl・Ruby など、bash・Python・JavaScript・Go 以外の言語（Python と JavaScript は小さな処理系、Go は手引きに出てくる形だけ）、git、コンパイル（gcc/make）
- 本物のネットワークとカーネル機能（インターネット・SELinux・cgroups・名前空間）
- 時間経過で動く処理（cron/at ジョブの実行、ログの継続出力）
- IP アドレスの実際の変更、グループ追加が再ログインまで効かない挙動
- ファイルの実データ（アーカイブ・圧縮ファイルの中身はシミュレータ独自形式）

上記を使おうとした場合は、可能な限り「ℹ 〜は未対応です。代わりに〜」という案内を表示します。
