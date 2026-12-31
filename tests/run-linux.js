#!/usr/bin/env node
/* Regression tests for the Linux/bash simulator. Each case runs in a fresh world with a
 * bastion (Ubuntu 22.04) and an extra Ubuntu host "srv1" plus a RHEL host "rhel1".
 * Usage: node tests/run-linux.js [filter] [-v] */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const scripts = [...html.matchAll(/<script src="\.\/(js\/[^"]+)"/g)]
  .map((m) => m[1])
  .filter((s) => !s.startsWith("js/ui/") && !s.startsWith("js/game/missions/"));
const ctx = vm.createContext({ console, Buffer, Date, Math, JSON, TextEncoder, setTimeout, clearTimeout });
ctx.globalThis = ctx;
for (const s of scripts) vm.runInContext(fs.readFileSync(path.join(root, s), "utf8"), ctx, { filename: s });
// the texts of kubectl explain and --help, which the browser fetches
for (const n of ["kube", "oc"])
  ctx.IG.kubeDocs.use(n, JSON.parse(fs.readFileSync(path.join(root, `${n}.json`), "utf8")));
const IG = ctx.IG;

function fresh(at) {
  IG.clock.offset = at ? at - Date.now() : 0;
  const w = new IG.World();
  w.addHost("srv1", {
    user: "ubuntu",
    ip: "10.0.1.40",
    services: { nginx: "active" },
    disks: [{ name: "nvme1n1", sizeGiB: 20 }],
  });
  w.addHost("rhel1", { os: "rhel", user: "ec2-user", ip: "10.0.1.50", disks: [{ name: "nvme1n1", sizeGiB: 10 }] });
  const sh = new IG.Shell(w);
  return { w, sh };
}
const strip = (s) => s.replace(/\x1b\[[\d;]*m(\x1b\[K)?/g, "");

// [description, commands (string or array; only the last is checked), expectation]
// expectation: RegExp (matches full output), string (exact), or {out, err, code}
const T = [
  // ---------------- shell syntax & expansion
  ["echo basic", "echo hello world", "hello world"],
  ["variables", ["NAME=CoreLab", 'echo "Hi $NAME"'], "Hi CoreLab"],
  ["single quotes", `echo '$HOME'`, "$HOME"],
  ["HOME", "echo $HOME", "/home/operator"],
  ["tilde", "echo ~", "/home/operator"],
  ["default value", "echo ${UNSET:-fallback}", "fallback"],
  ["string length", ["X=abcdef", "echo ${#X}"], "6"],
  ["suffix strip", ["F=archive.tar.gz", "echo ${F%.gz} ${F%%.*} ${F#*.}"], "archive.tar archive tar.gz"],
  ["substitution", ["S=a-b-c", "echo ${S//-/_}"], "a_b_c"],
  ["substring", ["S=kubernetes", "echo ${S:0:4}"], "kube"],
  ["upper", ["S=abc", "echo ${S^^}"], "ABC"],
  ["arithmetic", "echo $((3 * (4 + 5) % 7))", "6"],
  ["arith vars", ["a=5", "b=3", "echo $((a*b+1))"], "16"],
  ["let/inc", ["i=1", "((i++))", "echo $i"], "2"],
  ["command substitution", 'echo "today: $(echo ok)"', "today: ok"],
  ["backticks", "echo `echo nested`", "nested"],
  ["brace expansion", "echo file{1..3}.txt", "file1.txt file2.txt file3.txt"],
  ["brace list", "echo {a,b}{x,y}", "ax ay bx by"],
  ["exit status", ["false", "echo $?"], "1"],
  ["&& ||", "true && echo yes || echo no", "yes"],
  ["|| on failure", "false && echo yes || echo no", "no"],
  ["semicolon", "echo a; echo b", "a\nb"],
  ["negation", "! false && echo negated", "negated"],
  ["if/else", "if [ 3 -gt 2 ]; then echo bigger; else echo smaller; fi", "bigger"],
  ["elif", ["x=5", "if [ $x -lt 3 ]; then echo a; elif [ $x -lt 10 ]; then echo b; else echo c; fi"], "b"],
  ["for list", "for i in 1 2 3; do echo n$i; done", "n1\nn2\nn3"],
  ["for C-style", 'for ((i=0; i<3; i++)); do printf "%d," $i; done', "0,1,2,"],
  ["while", ["n=0", "while [ $n -lt 3 ]; do n=$((n+1)); done; echo $n"], "3"],
  ["until", ["n=0", "until [ $n -ge 2 ]; do n=$((n+1)); done; echo $n"], "2"],
  ["break/continue", "for i in 1 2 3 4 5; do [ $i -eq 2 ] && continue; [ $i -eq 4 ] && break; echo $i; done", "1\n3"],
  ["case", ["f=report.csv", "case $f in *.txt) echo text;; *.csv|*.tsv) echo table;; *) echo other;; esac"], "table"],
  ["function", ['greet() { echo "hi $1 ($#)"; }', "greet bob x"], "hi bob (2)"],
  ["function return", ["ok() { return 3; }", "ok; echo $?"], "3"],
  ["local", ["v=global", "f() { local v=inner; echo $v; }", "f; echo $v"], "inner\nglobal"],
  ["[[ pattern ]]", "[[ nginx.service == *.service ]] && echo match", "match"],
  ["[[ regex ]]", '[[ "v1.30.4" =~ ^v([0-9]+)\\.([0-9]+) ]] && echo ${BASH_REMATCH[2]}', "30"],
  ["test -f/-d", "test -d /etc && [ -f /etc/passwd ] && echo both", "both"],
  ["string compare", '[ "abc" = "abc" ] && [ -n "x" ] && [ -z "" ] && echo yes', "yes"],
  ["integer error", "[ abc -eq 1 ]", { err: /integer expression expected/, code: 2 }],
  ["subshell isolation", ["x=1", "(x=2; echo in $x)", "echo out $x"], "out 1"],
  ["group", "{ echo a; echo b; } | wc -l", "2"],
  ["array", ["arr=(alpha beta gamma)", "echo ${arr[1]} ${#arr[@]} ${arr[@]}"], "beta 3 alpha beta gamma"],
  ["heredoc", ["cat <<EOF > /tmp/h.txt", "line1 $HOME", "EOF"].join("\n") + "\ncat /tmp/h.txt", "line1 /home/operator"],
  ["heredoc quoted", "cat <<'EOF'\n$HOME\nEOF", "$HOME"],
  ["herestring", 'read a b <<< "one two three"; echo "$b"', "two three"],
  [
    "while read",
    ['printf "a\\nb\\nc\\n" > /tmp/l.txt', 'while read line; do echo "<$line>"; done < /tmp/l.txt'],
    "<a>\n<b>\n<c>",
  ],
  ["pipe into while", 'printf "x 1\\ny 2\\n" | while read k v; do echo $v$k; done', "1x\n2y"],
  [
    "glob",
    ["mkdir -p /tmp/g && touch /tmp/g/a.log /tmp/g/b.log /tmp/g/c.txt", "echo /tmp/g/*.log"],
    "/tmp/g/a.log /tmp/g/b.log",
  ],
  ["glob no match stays", "echo /tmp/nomatch*", "/tmp/nomatch*"],
  ["quoted glob", 'echo "*.log"', "*.log"],
  ["word splitting", ['L="a  b   c"', 'for x in $L; do echo "[$x]"; done'], "[a]\n[b]\n[c]"],
  ["quoted no split", ['L="a  b"', 'for x in "$L"; do echo "[$x]"; done'], "[a  b]"],
  ["history !!", ["echo first", "!!"], "echo first\nfirst"],
  ["alias", ['alias hi="echo hello"', "hi there"], "hello there"],
  ["ll alias", "type ll", "ll is aliased to `ls -alF'"],
  ["export to child", ["export FOO=bar", "bash -c 'echo $FOO'"], "bar"],
  ["not exported", ["BAR=baz", "bash -c 'echo \"[$BAR]\"'"], "[]"],
  ["env prefix", "GREETING=hey env | grep GREETING", "GREETING=hey"],
  ["set -e in script", ['printf "set -e\\necho one\\nfalse\\necho two\\n" > /tmp/s.sh', "bash /tmp/s.sh"], "one"],
  [
    "script args",
    ["printf '#!/bin/bash\\necho \"$0 got $# args: $1\"\\n' > ~/a.sh", "chmod +x ~/a.sh", "./a.sh x y"],
    "./a.sh got 2 args: x",
  ],
  ["script no exec bit", ['echo "echo hi" > ~/b.sh', "./b.sh"], { err: /Permission denied/, code: 126 }],
  ["command not found", "nosuchcmd", { err: /nosuchcmd: command not found/, code: 127 }],
  ["ubuntu suggests package", "netstat -tlnp", { err: /sudo apt install net-tools/, code: 127 }],
  ["syntax error", "if true; then", { incomplete: true }],
  ["unexpected token", "echo hi ;; echo", { err: /syntax error near unexpected token/ }],
  ["printf formats", 'printf "%-5s|%05.1f|%x|%3d\\n" ab 3.14159 255 7', "ab   |003.1|ff|  7"],
  ["printf repeat", 'printf "%s=%s\\n" a 1 b 2', "a=1\nb=2"],
  ["echo -e", 'echo -e "a\\tb"', "a\tb"],
  ["seq | paste", "seq 3 | paste -sd+ | bc", "6"],
  ["xargs", "echo a b c | xargs -n1 echo item", "item a\nitem b\nitem c"],
  ["xargs -I", 'printf "x\\ny\\n" | xargs -I{} echo "<{}>"', "<x>\n<y>"],
  ["stderr redirect", "ls /nope 2>/dev/null; echo code=$?", "code=2"],
  ["2>&1 into pipe", 'ls /nope 2>&1 | grep -c "No such"', "1"],
  ["&> file", ["ls /nope /etc/hostname &> /tmp/both.txt", "wc -l < /tmp/both.txt"], "2"],
  ["append", ["echo a > /tmp/ap", "echo b >> /tmp/ap", "cat /tmp/ap"], "a\nb"],
  ["noclobber-free overwrite", ["echo a > /tmp/ov", "echo b > /tmp/ov", "cat /tmp/ov"], "b"],
  ["pipefail", ["set -o pipefail", "false | true; echo $?"], "1"],
  ["background job", ["sleep 1 &", "jobs"], /\[1\]\+\s+Done\s+sleep 1|\[1\]\+\s+(Running|Done)/],
  // ---------------- files & permissions
  ["pwd", "pwd", "/home/operator"],
  ["cd -", ["cd /etc", "cd /tmp", "cd -"], "/etc"],
  [
    "ls -l format",
    ["echo hi > f.txt", "ls -l f.txt"],
    /^-rw-rw-r-- 1 operator operator 3 \w{3} [ \d]\d \d\d:\d\d f\.txt$/,
  ],
  ["ls -la dotfiles", "ls -a ~", /\.bashrc/],
  [
    "mkdir -p & tree",
    ["mkdir -p proj/{src,docs}", "touch proj/src/main.c", "tree proj"],
    /proj\n├── docs\n└── src\n    └── main\.c\n\n2 directories, 1 file/,
  ],
  ["mkdir existing", ["mkdir d1", "mkdir d1"], { err: /mkdir: cannot create directory ‘d1’: File exists/ }],
  ["rm dir needs -r", ["mkdir d2", "rm d2"], { err: /rm: cannot remove 'd2': Is a directory/ }],
  ["cp -r & diff", ["mkdir -p a/b && echo x > a/b/f", "cp -r a c", "diff -r a/b/f c/b/f && echo same"], "same"],
  ["mv rename", ["touch old", "mv old new", "ls new"], "new"],
  ["ln -s & readlink", ["ln -s /etc/hostname hn", "readlink hn", "cat hn"], "bastion"],
  ["ls -l symlink", ["ln -s /etc/hosts h", "ls -l h"], /h -> \/etc\/hosts$/],
  ["chmod numeric", ["touch p", "chmod 640 p", 'stat -c "%a %A" p'], "640 -rw-r-----"],
  ["chmod symbolic", ["touch q", "chmod u+x,o-r q", "stat -c %A q"], "-rwxrw----"],
  ["cannot read shadow", "cat /etc/shadow", { err: /cat: \/etc\/shadow: Permission denied/, code: 1 }],
  ["sudo read shadow", "sudo head -1 /etc/shadow", /^root:/],
  ["cannot write /etc", "echo x > /etc/test", { err: /bash: \/etc\/test: Permission denied/ }],
  ["sudo echo redirect still fails", "sudo echo x > /etc/test2", { err: /Permission denied/ }],
  [
    "sudo tee works",
    ['echo "net.ipv4.ip_forward=1" | sudo tee /etc/sysctl.d/99-fwd.conf > /dev/null', "cat /etc/sysctl.d/99-fwd.conf"],
    "net.ipv4.ip_forward=1",
  ],
  ["root dir unreadable", "ls /root", { err: /ls: cannot open directory '\/root': Permission denied/ }],
  ["chown needs root", ["touch o", "chown root o"], { err: /Operation not permitted/ }],
  ["sudo chown", ["touch o2", "sudo chown root:root o2", 'stat -c "%U:%G" o2'], "root:root"],
  ["/tmp sticky", "stat -c %A /tmp", "drwxrwxrwt"],
  [
    "find -name",
    ["mkdir -p fx/y && touch fx/a.log fx/y/b.log fx/c.txt", 'find fx -name "*.log" | sort'],
    "fx/a.log\nfx/y/b.log",
  ],
  ["find -type d", ["mkdir -p fy/z", "find fy -type d"], "fy\nfy/z"],
  ["find -exec", ["mkdir fz && echo hi > fz/1", "find fz -type f -exec cat {} \\;"], "hi"],
  ["find -size", ["fallocate -l 5M big.bin", "find . -maxdepth 1 -size +1M"], "./big.bin"],
  ["du -sh", ["mkdir dd && fallocate -l 2M dd/x", "du -sh dd"], /^2\.1M\tdd$|^2\.0M\tdd$/],
  ["df -h root", "df -h /", /\/dev\/root\s+50G\s+\S+\s+\S+\s+\d+% \//],
  [
    "file types",
    ['echo "#!/bin/bash" > s.sh', "file s.sh /etc /bin"],
    /s\.sh: Bourne-Again shell script.*\n\/etc: directory\n\/bin: symbolic link to usr\/bin/,
  ],
  ["stat", "stat /etc/passwd", /Access: \(0644\/-rw-r--r--\)  Uid: \(    0\/    root\)/],
  [
    "sha256sum",
    ["printf hello > hw", "sha256sum hw"],
    "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824  hw",
  ],
  ["md5sum -c", ["echo data > m", "md5sum m > m.md5", "md5sum -c m.md5"], "m: OK"],
  [
    "tar czf/tzf/xzf",
    ["mkdir -p t/sub && echo 1 > t/sub/f", "tar czf t.tgz t", "rm -r t", "tar tzf t.tgz"],
    "t/\nt/sub/\nt/sub/f",
  ],
  ["tar extract", ["mkdir -p t2 && echo 7 > t2/v", "tar cf t2.tar t2", "rm -r t2", "tar xf t2.tar && cat t2/v"], "7"],
  ["gzip/gunzip", ["echo zz > gz.txt", "gzip gz.txt", "ls gz.txt*", "gunzip gz.txt.gz && cat gz.txt"], "zz"],
  ["zcat", ["echo inside > z1", "gzip z1", "zcat z1.gz"], "inside"],
  // ---------------- text processing
  ["grep -n", ['printf "a\\nerror x\\nb\\nERROR y\\n" > log', "grep -n error log"], "2:error x"],
  ["grep -i -c", ['printf "a\\nerror x\\nERROR y\\n" > log', "grep -ic error log"], "2"],
  ["grep -v", ['printf "a\\nb\\n" > l2', "grep -v a l2"], "b"],
  ["grep -E alt", ['printf "cat\\ndog\\nbird\\n" > an', 'grep -E "cat|dog" an'], "cat\ndog"],
  ["grep BRE \\|", ['printf "cat\\ndog\\nbird\\n" > an', 'grep "cat\\|bird" an'], "cat\nbird"],
  ["grep -o", 'echo "ip=10.0.1.5 ip=10.0.1.6" | grep -oE "[0-9]+(\\.[0-9]+){3}"', "10.0.1.5\n10.0.1.6"],
  ["grep -r", ["mkdir -p gr/x && echo needle > gr/x/f && echo hay > gr/g", "grep -r needle gr"], "gr/x/f:needle"],
  ["grep -A1", ['printf "1\\nhit\\n2\\n3\\n" > ga', "grep -A1 hit ga"], "hit\n2"],
  ["grep no match code", "echo a | grep b; echo $?", "1"],
  ["grep -w", 'printf "port\\nports\\n" | grep -w port', "port"],
  ["sed s///g", 'echo "a-b-c" | sed "s/-/+/g"', "a+b+c"],
  ["sed -n p range", 'seq 10 | sed -n "3,5p"', "3\n4\n5"],
  ["sed d regex", 'printf "keep\\n#drop\\nkeep2\\n" | sed "/^#/d"', "keep\nkeep2"],
  [
    "sed -i backref",
    ['echo "name: foo" > y.yml', 'sed -i -E "s/name: (.*)/name: \\1-bar/" y.yml', "cat y.yml"],
    "name: foo-bar",
  ],
  ["sed append", 'printf "a\\nb\\n" | sed "/a/a inserted"', "a\ninserted\nb"],
  ["sed &", 'echo port | sed "s/port/[&]/"', "[port]"],
  ["sed $ last", "seq 3 | sed -n '$p'", "3"],
  ['sed "$p" expands var (empty)', 'seq 3 | sed -n "$p"', ""],
  ["awk fields", "echo \"a b c\" | awk '{print $2, $NF}'", "b c"],
  ["awk -F", 'echo "root:x:0:0" | awk -F: \'{print $1 "-" $3}\'', "root-0"],
  ["awk sum", "printf \"a 3\\nb 4\\n\" | awk '{s+=$2} END {print s}'", "7"],
  ["awk count", "printf \"x\\ny\\nx\\n\" | awk '{c[$1]++} END {for (k in c) print k, c[k]}' | sort", "x 2\ny 1"],
  ["awk condition", "printf \"a 10\\nb 200\\n\" | awk '$2 > 100 {print $1}'", "b"],
  ["awk NR", "seq 5 | awk 'NR>3'", "4\n5"],
  ["awk printf", "echo 3.14159 | awk '{printf \"%.2f\\n\", $1}'", "3.14"],
  ["awk gsub/length", 'echo "a.b.c" | awk \'{n=gsub(/\\./,"-"); print $0, n, length($0)}\'', "a-b-c 2 5"],
  ["awk -v", "echo x | awk -v who=ops '{print who}'", "ops"],
  ["awk BEGIN only", "awk 'BEGIN {print 2^10}'", "1024"],
  ["sort -n", 'printf "10\\n9\\n100\\n" | sort -n', "9\n10\n100"],
  ["sort -k -r", 'printf "a 2\\nb 10\\nc 1\\n" | sort -k2 -nr', "b 10\na 2\nc 1"],
  ["sort -h", 'printf "1G\\n20M\\n3K\\n" | sort -h', "3K\n20M\n1G"],
  ["sort | uniq -c", 'printf "b\\na\\nb\\n" | sort | uniq -c', "      1 a\n      2 b"],
  ["cut -d -f", 'echo "a,b,c" | cut -d, -f2,3', "b,c"],
  ["cut -c", "echo abcdef | cut -c2-4", "bcd"],
  ["tr upper", "echo hello | tr a-z A-Z", "HELLO"],
  ["tr -d", 'echo "a1b2" | tr -d 0-9', "ab"],
  ["tr -s", 'echo "a   b" | tr -s " "', "a b"],
  ["wc -l", 'printf "1\\n2\\n3\\n" | wc -l', "3"],
  ["head -n", "seq 100 | head -3", "1\n2\n3"],
  ["tail -n +", "seq 5 | tail -n +4", "4\n5"],
  ["tac", "seq 3 | tac", "3\n2\n1"],
  ["column -t", 'printf "a bb\\nccc d\\n" | column -t', "a    bb\nccc  d"],
  ["diff -u", ['printf "a\\nb\\n" > d1', 'printf "a\\nc\\n" > d2', "diff -u d1 d2 | tail -3"], " a\n-b\n+c"],
  [
    "diff normal",
    ['printf "a\\nb\\n" > e1', 'printf "a\\nc\\n" > e2', "diff e1 e2"],
    { out: "2c2\n< b\n---\n> c", code: 1 },
  ],
  ["jq", `echo '{"items":[{"name":"a","v":1},{"name":"b","v":2}]}' | jq -r '.items[] | select(.v > 1) | .name'`, "b"],
  ["jq length", `echo '[1,2,3]' | jq length`, "3"],
  ["base64 roundtrip", "echo -n secret | base64 | base64 -d", "secret"],
  ["expr", "expr 7 \\* 6", "42"],
  ["bc", 'echo "scale=2; 10/3" | bc', "3.33"],
  ["rev", "echo abc | rev", "cba"],
  ["nl", 'printf "a\\nb\\n" | nl', "     1\ta\n     2\tb"],
  ["date format", "date -d @0 +%F", "1970-01-01"],
  ["basename/dirname", "basename /var/log/syslog .log; dirname /var/log/syslog", "syslog\n/var/log"],
  // ---------------- users, sudo
  ["whoami", "whoami", "operator"],
  [
    "id",
    "id",
    "uid=1000(operator) gid=1000(operator) groups=1000(operator),4(adm),24(cdrom),27(sudo),30(dip),46(plugdev),110(lxd),999(docker)",
  ],
  ["sudo whoami", "sudo whoami", "root"],
  ["sudo -i & exit", ["sudo -i", "whoami", "pwd"], "/root"],
  ["useradd needs root", "useradd bob", { err: /useradd: Permission denied/ }],
  [
    "useradd & id",
    ["sudo useradd -m -s /bin/bash -G docker alice", "id alice"],
    /uid=1001\(alice\) gid=1001\(alice\) groups=1001\(alice\),999\(docker\)/,
  ],
  ["home created", ["sudo useradd -m carol", "sudo ls -ld /home/carol"], /^drwxr-x--- \d+ carol carol/],
  ["usermod -aG", ["sudo useradd -m dave", "sudo usermod -aG adm dave", "groups dave"], "dave : dave adm"],
  [
    "passwd file updated",
    ["sudo useradd -m erin", "grep erin /etc/passwd"],
    /^erin:x:1001:1001::\/home\/erin:\/bin\/sh$/,
  ],
  [
    "chpasswd",
    ["sudo useradd -m fay", "echo 'fay:Secret123' | sudo chpasswd", "sudo grep fay /etc/shadow | cut -c1-7"],
    "fay:$y$",
  ],
  ["userdel -r", ["sudo useradd -m gus", "sudo userdel -r gus", "id gus"], { err: /id: ‘gus’: no such user/ }],
  ["su needs password", ["su - ", "nope"], { err: /su: Authentication failure/, code: 1 }],
  ["sudo su - user", ["sudo useradd -m hank", "sudo su - hank", "whoami; pwd"], "hank\n/home/hank"],
  [
    "non-sudoer",
    ["sudo useradd -m ivy", "echo ivy:secret-1 | sudo chpasswd", "sudo su - ivy", "sudo ls", "secret-1"],
    { err: /ivy is not in the sudoers file/ },
  ],
  ["getent", "getent passwd root", "root:x:0:0:root:/root:/bin/bash"],
  ["sudo builtin", "sudo cd /root", { err: /sudo: cd: command not found/ }],
  [
    "auth.log records sudo",
    ["sudo true", 'sudo grep "COMMAND=/usr/bin/true" /var/log/auth.log'],
    /sudo: operator : TTY=pts\/0 ; PWD=\/home\/operator ; USER=root ; COMMAND=\/usr\/bin\/true/,
  ],
  // ---------------- processes & services
  ["ps aux shows sshd", 'ps aux | grep -c "[s]shd"', /^[1-9]\d*$/],
  ["ps -ef header", "ps -ef | head -1", /^UID\s+PID\s+PPID\s+C\s+STIME\s+TTY\s+TIME\s+CMD$/],
  ["pgrep", "pgrep -l cron", /^\d+ cron$/],
  ["kill others denied", "kill $(pgrep cron)", { err: /Operation not permitted/ }],
  [
    "systemctl status",
    "systemctl status cron",
    /● cron\.service - Regular background program processing daemon\n\s+Loaded: loaded .*\n\s+Active: active \(running\)/,
  ],
  ["systemctl stop needs sudo", "systemctl stop cron", { err: /Interactive authentication required/ }],
  ["systemctl stop/is-active", ["sudo systemctl stop cron", "systemctl is-active cron"], { out: "inactive", code: 3 }],
  ["systemctl unknown", "systemctl status nosuch", { err: /Unit nosuch\.service could not be found\./, code: 4 }],
  ["disable/is-enabled", ["sudo systemctl disable cron", "systemctl is-enabled cron"], { out: "disabled", code: 1 }],
  [
    "custom unit",
    [
      "printf '#!/bin/bash\\nwhile true; do sleep 60; done\\n' | sudo tee /usr/local/bin/myapp >/dev/null",
      "sudo chmod +x /usr/local/bin/myapp",
      'printf "[Unit]\\nDescription=My App\\n[Service]\\nExecStart=/usr/local/bin/myapp\\n[Install]\\nWantedBy=multi-user.target\\n" | sudo tee /etc/systemd/system/myapp.service >/dev/null',
      "sudo systemctl daemon-reload",
      "sudo systemctl enable --now myapp",
      "systemctl is-active myapp",
    ],
    "active",
  ],
  [
    "custom unit missing exec",
    [
      'printf "[Service]\\nExecStart=/opt/none\\n" | sudo tee /etc/systemd/system/broken.service >/dev/null',
      "sudo systemctl daemon-reload",
      "sudo systemctl start broken",
    ],
    { err: /Job for broken\.service failed/ },
  ],
  ["journalctl -u", ["sudo systemctl restart cron", "journalctl -u cron -n 1"], /Started cron\.service/],
  [
    "journalctl group gate",
    ["sudo useradd -m jo", "sudo -u jo journalctl -n 1"],
    /Users in groups 'adm', 'systemd-journal' can see all messages/,
  ],
  ["free -h", "free -h | head -1", /^\s+total\s+used\s+free\s+shared\s+buff\/cache\s+available$/],
  ["uptime", "uptime", /up 12 days/],
  [
    "crontab install & list",
    ['echo "*/5 * * * * /usr/local/bin/backup.sh" | crontab -', "crontab -l"],
    "*/5 * * * * /usr/local/bin/backup.sh",
  ],
  ["crontab invalid", 'echo "61 * * * * x" | crontab -', { err: /bad minute/ }],
  ["crontab empty", "crontab -l", { err: /no crontab for operator/, code: 1 }],
  ["sysctl read", "sysctl net.ipv4.ip_forward", "net.ipv4.ip_forward = 0"],
  ["sysctl -w", ["sudo sysctl -w net.ipv4.ip_forward=1 >/dev/null", "cat /proc/sys/net/ipv4/ip_forward"], "1"],
  ["dmesg restricted", "dmesg", { err: /Operation not permitted/ }],
  [
    "timedatectl tz",
    ["sudo timedatectl set-timezone Asia/Tokyo", 'timedatectl | grep "Time zone"'],
    /Asia\/Tokyo \(JST, \+0900\)/,
  ],
  ["hostnamectl", 'hostnamectl | grep "Operating System"', "Operating System: Ubuntu 22.04.4 LTS"],
  // ---------------- packages
  ["apt needs root", "apt install tree", { err: /are you root\?/, code: 100 }],
  ["apt install net-tools", ["sudo apt install -y net-tools > /dev/null", "which netstat"], "/usr/bin/netstat"],
  ["apt unknown pkg", "sudo apt install -y nosuchpkg", { err: /^E: Unable to locate package nosuchpkg$/m, code: 100 }],
  [
    "apt-get -qq",
    "sudo apt-get update -qq; sudo apt-get install -qqy nginx | head -1",
    "Selecting previously unselected package nginx-common.",
  ],
  [
    "apt install nginx serves",
    ["sudo apt install -y nginx > /dev/null", 'curl -s localhost | grep -o "<h1>.*</h1>"'],
    "<h1>Welcome to nginx!</h1>",
  ],
  ["dpkg -l", "dpkg -l bash | tail -1", /^ii  bash/],
  [
    "dnf on ubuntu",
    "dnf install x",
    { err: /Command 'dnf' not found, but can be installed with:\nsudo apt install dnf/, code: 127 },
  ],
  // ---------------- networking
  ["ip -br a", "ip -br a", /^lo\s+UNKNOWN\s+127\.0\.0\.1\/8 .*\neth0\s+UP\s+10\.0\.1\.20\/24/],
  ["ip route", "ip r | head -1", "default via 10.0.1.1 dev eth0 proto dhcp src 10.0.1.20 metric 100"],
  ["ss -tln", 'ss -tln | grep -c ":22 "', /^[12]$/],
  ["ss -tlnp needs root for proc", "sudo ss -tlnp | grep 22", /users:\(\("sshd",pid=\d+,fd=6\)\)/],
  ["ping internal", "ping -c 1 srv1", /1 packets transmitted, 1 received, 0% packet loss/],
  ["ping unknown", "ping -c 1 nope.example", { err: /Name or service not known/, code: 2 }],
  ["curl srv1 nginx", 'curl -s http://srv1/ | grep -o "<h1>.*</h1>"', "<h1>Welcome to nginx!</h1>"],
  ["curl refused", "curl http://srv1:8080/", { err: /Failed to connect to srv1 port 8080/, code: 7 }],
  ["curl -w code", 'curl -s -o /dev/null -w "%{http_code}" http://srv1/nope', "404"],
  [
    "nc -zv open",
    "nc -zv srv1 80",
    { err: /Connection to srv1 \(10\.0\.1\.40\) 80 port \[tcp\/http\] succeeded!/, code: 0 },
  ],
  ["nc -zv closed", "nc -zv srv1 81", { err: /Connection refused/, code: 1 }],
  ["dig +short", "dig +short srv1", "10.0.1.40"],
  ["dig of an address", "dig +short -x 10.0.1.40", "srv1.lab.local."],
  ["dig, only the answer", "dig +noall +answer srv1.lab.local", "srv1.lab.local.\t\t30\tIN\tA\t10.0.1.40"],
  ["dig, an unknown option", "dig +nosuch srv1", { err: /^Invalid option: \+nosuch\nUsage: {2}dig /, code: 1 }],
  [
    "nslookup fills in the domain",
    "nslookup srv1 | tail -n +4",
    "Non-authoritative answer:\nName:\tsrv1.lab.local\nAddress: 10.0.1.40\n",
  ],
  ["nslookup of nothing", "nslookup nope | tail -n +4", "** server can't find nope: NXDOMAIN\n"],
  [
    "host",
    "host srv1; host 10.0.1.40",
    "srv1.lab.local has address 10.0.1.40\n40.1.0.10.in-addr.arpa domain name pointer srv1.lab.local.",
  ],
  [
    "a name server that is far away",
    "dig @8.8.8.8 +tries=1 example.com",
    { out: /no servers could be reached/, code: 9 },
  ],
  [
    "/etc/hosts used by ping not dig",
    [
      'echo "10.0.1.40 portal.corp" | sudo tee -a /etc/hosts >/dev/null',
      "getent hosts portal.corp",
      "dig +short portal.corp",
    ],
    "",
  ],
  [
    "getent hosts via /etc/hosts",
    ['echo "10.0.1.40 portal.corp" | sudo tee -a /etc/hosts >/dev/null', "getent hosts portal.corp"],
    /^10\.0\.1\.40\s+portal\.corp$/,
  ],
  ["ssh via config", ["ssh srv1", "whoami; hostname"], "ubuntu\nsrv1"],
  ["ssh remote cmd", 'ssh srv1 "systemctl is-active nginx"', { out: "active", err: /Permanently added 'srv1'/ }],
  ["ssh root denied", "ssh root@srv1", { err: /Permission denied \(publickey\)/, code: 255 }],
  ["ssh unknown host", "ssh nohost", { err: /Could not resolve hostname nohost/, code: 255 }],
  ["scp to remote", ["echo payload > pl.txt", "scp pl.txt srv1:/tmp/", "ssh srv1 cat /tmp/pl.txt"], { out: "payload" }],
  [
    "ssh-keygen",
    ['ssh-keygen -t ed25519 -N "" -f ~/.ssh/test_key > /dev/null', "ls -1 ~/.ssh/test_key*"],
    "/home/operator/.ssh/test_key\n/home/operator/.ssh/test_key.pub",
  ],
  [
    "ufw enable blocks",
    [
      'ssh srv1 "sudo ufw allow 22/tcp && sudo ufw --force enable" > /dev/null',
      "curl -s -m 2 http://srv1/; echo code=$?",
    ],
    /code=28/,
  ],
  [
    "ufw allow http",
    [
      'ssh srv1 "sudo ufw allow 22/tcp; sudo ufw allow 80/tcp; sudo ufw --force enable" > /dev/null',
      'curl -s -o /dev/null -w "%{http_code}" http://srv1/',
    ],
    "200",
  ],
  [
    "ufw status",
    ['ssh srv1 "sudo ufw allow OpenSSH; sudo ufw --force enable" > /dev/null', "ssh srv1 sudo ufw status | head -1"],
    "Status: active",
  ],
  [
    "rhel firewalld",
    [
      "ssh rhel1",
      "sudo firewall-cmd --add-service=http --permanent",
      "sudo firewall-cmd --reload",
      "sudo firewall-cmd --list-services",
    ],
    "ssh dhcpv6-client cockpit http",
  ],
  ["rhel prompt & dnf", ["ssh rhel1", "sudo dnf install -y httpd > /dev/null", "rpm -q httpd"], /^httpd-/],
  ["rhel no apt", ["ssh rhel1", "apt install x"], { err: "bash: apt: command not found", code: 127 }],
  ["ssh exit", ["ssh srv1", "exit"], "logout\nConnection to srv1 closed."],
  // ---------------- storage (srv1 has an extra 20G disk nvme1n1)
  ["lsblk extra disk", ["ssh srv1", "lsblk | grep nvme1n1"], /^nvme1n1\s+259:4\s+0\s+20G\s+0\s+disk$/],
  [
    "mount unformatted fails",
    ["ssh srv1", "sudo mkdir /data", "sudo mount /dev/nvme1n1 /data"],
    { err: /wrong fs type/ },
  ],
  [
    "mkfs + mount + df",
    [
      "ssh srv1",
      "sudo mkfs.ext4 /dev/nvme1n1 > /dev/null",
      "sudo mkdir /data",
      "sudo mount /dev/nvme1n1 /data",
      "df -h /data | tail -1",
    ],
    /^\/dev\/nvme1n1\s+20G\s+24K\s+19G\s+1% \/data$/,
  ],
  ["blkid uuid", ["ssh srv1", "sudo mkfs.ext4 /dev/nvme1n1 > /dev/null", "sudo blkid | grep -c nvme1n1"], "1"],
  ["a program of a package that is not there", ["ssh srv1", "nmap rhel1"], { err: /sudo apt install nmap/, code: 127 }],
  [
    "sudo with a program that is not there",
    ["ssh srv1", "sudo nmap rhel1"],
    { err: /^sudo: nmap: command not found/, code: 1 },
  ],
  [
    "fstab mount -a",
    [
      "ssh srv1",
      "sudo mkfs.ext4 /dev/nvme1n1 >/dev/null",
      "sudo mkdir /data",
      'echo "/dev/nvme1n1 /data ext4 defaults 0 2" | sudo tee -a /etc/fstab >/dev/null',
      "sudo mount -a",
      "findmnt | grep -c /data",
    ],
    "1",
  ],
  [
    "umount busy",
    [
      "ssh srv1",
      "sudo mkfs.ext4 /dev/nvme1n1 >/dev/null",
      "sudo mkdir /data",
      "sudo mount /dev/nvme1n1 /data",
      "cd /data",
      "sudo umount /data",
    ],
    { err: /target is busy/ },
  ],
  [
    "reboot keeps fstab mounts only",
    [
      "ssh srv1",
      "sudo mkfs.ext4 /dev/nvme1n1 >/dev/null",
      "sudo mkdir /data",
      "sudo mount /dev/nvme1n1 /data",
      "sudo reboot",
      'ssh srv1 "findmnt | grep -c /data"',
    ],
    { out: "0" },
  ],
  [
    "mkfs root disk refused",
    ["ssh srv1", "sudo mkfs.ext4 /dev/nvme0n1p1"],
    { err: /\/dev\/nvme0n1p1 is mounted; will not make a filesystem here!/, code: 1 },
  ],
  // ---------------- services & processes (more)
  [
    "reboot: disabled service stays down",
    ["ssh srv1", "sudo systemctl disable nginx", "sudo reboot", "ssh srv1 systemctl is-active nginx"],
    { out: "inactive" },
  ],
  [
    "reboot: enabled service comes back",
    ["ssh srv1", "sudo systemctl stop nginx", "sudo reboot", "ssh srv1 systemctl is-active nginx"],
    { out: "active" },
  ],
  [
    "kill nginx master stops service",
    ["ssh srv1", 'sudo kill $(pgrep -f "nginx: master")', "systemctl is-active nginx"],
    { out: "inactive", code: 3 },
  ],
  [
    "nginx config error blocks reload",
    ["ssh srv1", 'echo "server { listn 81; }" | sudo tee /etc/nginx/conf.d/bad.conf >/dev/null', "sudo nginx -t"],
    { err: /unknown directive "listn"/, code: 1 },
  ],
  [
    "nginx restart fails on bad config",
    [
      "ssh srv1",
      'echo "server { listn 81; }" | sudo tee /etc/nginx/conf.d/bad.conf >/dev/null',
      "sudo systemctl restart nginx",
      "systemctl is-active nginx",
    ],
    { out: "failed", code: 3 },
  ],
  [
    "nginx new site port",
    [
      "ssh srv1",
      'sudo sed -i "s/listen 80 default_server;/listen 8080 default_server;/" /etc/nginx/sites-available/default',
      "sudo systemctl reload nginx",
      "exit",
      'curl -s -o /dev/null -w "%{http_code}" http://srv1:8080/',
    ],
    /200$/,
  ],
  [
    "docroot custom page",
    [
      "ssh srv1",
      'echo "<h1>hi ops</h1>" | sudo tee /var/www/html/index.html >/dev/null',
      "exit",
      "curl -s http://srv1/",
    ],
    /<h1>hi ops<\/h1>/,
  ],
  ["ss shows nginx", ["ssh srv1", 'sudo ss -tlnp | grep ":80 "'], /users:\(\("nginx",pid=\d+,fd=6\)/],
  ["lsof -i :80", ["ssh srv1", "sudo lsof -i :80 | sed -n 2p"], /^nginx\s+\d+\s+root\s+6u\s+IPv4/],
  ["ps -o", "ps -o pid,cmd -p 1", /PID CMD\n\s+1 \/sbin\/init/],
  ["logger to syslog", ['logger -t backup "nightly ok"', 'grep "backup: nightly ok" /var/log/syslog | wc -l'], "1"],
  [
    "logrotate -f",
    [
      "echo line | sudo tee /var/log/app.log >/dev/null",
      'printf "/var/log/app.log {\\n  rotate 3\\n  compress\\n}\\n" | sudo tee /etc/logrotate.d/app >/dev/null',
      "sudo logrotate -f /etc/logrotate.d/app",
      "ls /var/log/app.log*",
    ],
    /\/var\/log\/app\.log\s+\/var\/log\/app\.log\.1\.gz/,
  ],
  [
    "journalctl -p err",
    [
      "ssh srv1",
      'echo "server { listn 81; }" | sudo tee /etc/nginx/conf.d/bad.conf >/dev/null',
      "sudo systemctl restart nginx",
      "journalctl -u nginx -p err | grep -c emerg",
    ],
    { out: "1" },
  ],
  [
    "daemon-reload warning",
    [
      'printf "[Service]\\nExecStart=/bin/true\\n" | sudo tee /etc/systemd/system/x.service >/dev/null',
      "sudo systemctl daemon-reload",
      "sudo systemctl start x",
      'printf "[Service]\\nExecStart=/bin/true\\n# edit\\n" | sudo tee /etc/systemd/system/x.service >/dev/null',
      "systemctl status x",
    ],
    /changed on disk. Run 'systemctl daemon-reload'/,
  ],
  // ---------------- files (more)
  ["find -perm", ["touch pp && chmod 777 pp", "find . -maxdepth 1 -perm 777"], "./pp"],
  ["find -user", ["sudo touch /tmp/rootfile", "find /tmp -maxdepth 1 -user root -type f"], "/tmp/rootfile"],
  ["ls -lh human", ["fallocate -l 3M m3", "ls -lh m3"], /-rw-rw-r-- 1 operator operator 3\.0M .* m3$/],
  ["ls -t order", ['touch -d "2 days ago" older', "touch newer", "ls -t | head -2"], /^newer\nolder$|^newer  older$/],
  [
    "tar -C",
    [
      "mkdir -p src/x && echo 1 > src/x/a",
      "tar czf b.tgz -C src x",
      "mkdir dst && tar xzf b.tgz -C dst",
      "cat dst/x/a",
    ],
    "1",
  ],
  [
    "tar leading slash",
    "tar czf /tmp/etc.tgz /etc/hostname",
    { err: /Removing leading `\/' from member names/, code: 0 },
  ],
  ["rsync -av", ["mkdir -p r1/s && echo z > r1/s/f", "rsync -av r1/ r2/ | head -1", "cat r2/s/f"], "z"],
  [
    "cp permission denied",
    "cp /etc/hostname /etc/hostname.bak",
    { err: /cp: cannot create regular file '\/etc\/hostname\.bak': Permission denied/ },
  ],
  [
    "mv into /usr/local/bin needs sudo",
    ['echo "echo hi" > tool', "mv tool /usr/local/bin/"],
    { err: /Permission denied/ },
  ],
  [
    "install script to PATH",
    ['printf "#!/bin/bash\\necho tooled\\n" > tool', "chmod +x tool", "sudo mv tool /usr/local/bin/", "tool"],
    "tooled",
  ],
  ["rm -rf / refused", "sudo rm -rf /", { err: /dangerous to operate recursively on '\/'/ }],
  ["wc -l multiple", ["seq 3 > w1", "seq 5 > w2", "wc -l w1 w2"], " 3 w1\n 5 w2\n 8 total"],
  ["head -c", "echo abcdef | head -c 3", "abc"],
  ["umask affects new files", ["umask 077", "touch secret", "stat -c %a secret"], "600"],
  // ---------------- network/firewall (more)
  [
    "ufw delete numbered",
    [
      "ssh srv1",
      "sudo ufw allow 22/tcp >/dev/null",
      "sudo ufw allow 80/tcp >/dev/null",
      "sudo ufw --force delete 2",
      "sudo ufw status numbered | grep -c 80",
    ],
    { out: "0" },
  ],
  [
    "iptables drop blocks",
    ["ssh srv1", "sudo iptables -A INPUT -p tcp --dport 80 -j DROP", "exit", "curl -s -m 1 http://srv1/; echo code=$?"],
    /code=28/,
  ],
  [
    "iptables -L",
    ["ssh srv1", "sudo iptables -A INPUT -p tcp --dport 443 -j ACCEPT", "sudo iptables -L INPUT -n"],
    /ACCEPT\s+tcp\s+--\s+0\.0\.0\.0\/0\s+0\.0\.0\.0\/0\s*tcp dpt:443/,
  ],
  [
    "firewalld permanent without reload",
    ["ssh rhel1", "sudo firewall-cmd --permanent --add-port=8080/tcp", "sudo firewall-cmd --list-ports"],
    { out: "" },
  ],
  ["rhel wheel sudo", ["ssh rhel1", "id -nG"], { out: "ec2-user adm wheel" }],
  ["rhel prompt", ["ssh rhel1"], /Red Hat|Welcome/],
  ["wget", ["wget -q http://srv1/ -O page.html", "grep -c nginx page.html"], /^[1-9]/],
  ["telnet refused", "telnet srv1 25", { err: /Connection refused/, code: 1 }],
  ["tracepath", "tracepath srv1", /reached/],
  ["ip addr", "ip a show eth0", /inet 10\.0\.1\.20\/24/],
  ["hostname -I", "hostname -I", /^10\.0\.1\.20/],
  [
    "hosts file edit used by curl",
    [
      'echo "10.0.1.40 portal.corp" | sudo tee -a /etc/hosts > /dev/null',
      'curl -s -o /dev/null -w "%{http_code}" http://portal.corp/',
    ],
    "200",
  ],
  // ---------------- misc
  ["man", "man ls | head -1", /^LS\(1\)\s+User Commands\s+LS\(1\)$/],
  ["--help generic", "grep --help | head -1", "Usage: grep [OPTION...] PATTERNS [FILE...]"],
  ["type builtin", "type cd", "cd is a shell builtin"],
  ["which", "which ls", "/usr/bin/ls"],
  ["command -v", "command -v find", "/usr/bin/find"],
  ["command -v alias", "command -v grep", "alias grep='grep --color=auto'"],
  ["history", ["echo one", "history | tail -2 | head -1"], /^\s+1\s+echo one$/],
  ["source bashrc alias", ["echo \"alias gs='echo src'\" >> ~/.bashrc", "source ~/.bashrc", "gs"], "src"],
  ["umask", "umask", "0002"],

  // ---------------- partitions / LVM / swap / fstab (storage.js)
  [
    "parted mkpart + print",
    [
      "ssh srv1",
      "sudo parted -s /dev/nvme1n1 mklabel gpt mkpart primary ext4 0% 100%",
      "sudo parted -s /dev/nvme1n1 print | tail -2",
    ],
    /^ 1\s+1049kB\s+21\.5GB\s+21\.5GB\s+primary$/m,
  ],
  [
    "parted unlabeled disk",
    ["ssh srv1", "sudo parted -s /dev/nvme1n1 print"],
    { err: /unrecognised disk label/, code: 1 },
  ],
  [
    "lsblk partition tree",
    ["ssh srv1", "sudo parted -s /dev/nvme1n1 mklabel gpt mkpart primary 0% 100%", "lsblk /dev/nvme1n1 | tail -1"],
    /^└─nvme1n1p1\s+259:\d+\s+0\s+20G\s+0\s+part$/,
  ],
  [
    "fdisk piped script",
    [
      "ssh srv1",
      "printf 'g\\nn\\n\\n\\n+5G\\nw\\n' | sudo fdisk /dev/nvme1n1 > /dev/null",
      "sudo fdisk -l /dev/nvme1n1 | tail -1",
    ],
    /^\/dev\/nvme1n1p1\s+2048\s+10487807\s+10485760\s+5G Linux filesystem$/,
  ],
  [
    "fdisk step by step",
    ["ssh srv1", "sudo fdisk /dev/nvme1n1", "g", "n", "", "", "+2G", "p"],
    /^\/dev\/nvme1n1p1\s+2048\s+4196351\s+4194304\s+2G Linux filesystem$/m,
  ],
  [
    "fdisk q leaves the disk as it was",
    ["ssh srv1", "sudo fdisk /dev/nvme1n1", "n", "", "", "", "", "q", "lsblk /dev/nvme1n1 | wc -l"],
    "2",
  ],
  [
    "parted asks before it destroys a label",
    [
      "ssh srv1",
      "sudo parted -s /dev/nvme1n1 mklabel gpt mkpart a 1MiB 1GiB",
      "sudo parted /dev/nvme1n1 mklabel gpt",
      "no",
      "lsblk /dev/nvme1n1 | tail -1",
    ],
    /^└─nvme1n1p1\s+259:\d+\s+0\s+1023M/,
  ],
  [
    "growpart",
    ["ssh srv1", "sudo parted -s /dev/nvme1n1 mklabel gpt mkpart p 1MiB 5GiB", "sudo growpart /dev/nvme1n1 1"],
    /^CHANGED: partition=1 start=2048 old: size=10483712 /,
  ],
  [
    "growpart nochange",
    ["ssh srv1", "sudo parted -s /dev/nvme1n1 mklabel gpt mkpart p 0% 100%", "sudo growpart /dev/nvme1n1 1"],
    { out: /^NOCHANGE: partition 1 /, code: 1 },
  ],
  [
    "vgcreate + lvcreate + lvs",
    ["ssh srv1", "sudo vgcreate vg0 /dev/nvme1n1 > /dev/null", "sudo lvcreate -L 5G -n data vg0", "sudo lvs | tail -1"],
    /^\s+data\s+vg0\s+-wi-a-----\s+5\.00g\s*$/,
  ],
  [
    "vgs free space",
    [
      "ssh srv1",
      "sudo vgcreate vg0 /dev/nvme1n1 > /dev/null",
      "sudo lvcreate -L 5G -n data vg0 > /dev/null",
      "sudo vgs | tail -1",
    ],
    /^\s+vg0\s+1\s+1\s+0\s+wz--n-\s+<20\.00g\s+<15\.00g$/,
  ],
  [
    "pvs attr",
    ["ssh srv1", "sudo pvcreate /dev/nvme1n1 > /dev/null", "sudo pvs | tail -1"],
    /^\s+\/dev\/nvme1n1\s+lvm2\s+---\s+20\.00g\s+20\.00g$/,
  ],
  [
    "lvcreate insufficient",
    ["ssh srv1", "sudo vgcreate vg0 /dev/nvme1n1 > /dev/null", "sudo lvcreate -L 30G -n big vg0"],
    { err: /insufficient free space \(5119 extents\): 7680 required/, code: 5 },
  ],
  ["lvm needs root", ["ssh srv1", "lvs"], { err: /Running as a non-root user/, code: 5 }],
  [
    "LV mount via mapper",
    [
      "ssh srv1",
      "sudo vgcreate vg0 /dev/nvme1n1 > /dev/null",
      "sudo lvcreate -L 5G -n data vg0 > /dev/null",
      "sudo mkfs.ext4 -q /dev/vg0/data",
      "sudo mkdir /data",
      "sudo mount /dev/vg0/data /data",
      "df -h /data | tail -1",
    ],
    /^\/dev\/mapper\/vg0-data\s+4\.9G\s+24K\s+4\.6G\s+1% \/data$/,
  ],
  [
    "lvextend without -r keeps fs size",
    [
      "ssh srv1",
      "sudo vgcreate vg0 /dev/nvme1n1 > /dev/null",
      "sudo lvcreate -L 5G -n data vg0 > /dev/null",
      "sudo mkfs.ext4 -q /dev/vg0/data",
      "sudo mkdir /data",
      "sudo mount /dev/vg0/data /data",
      "sudo lvextend -L +5G /dev/vg0/data > /dev/null",
      "df -h /data | tail -1",
    ],
    /^\/dev\/mapper\/vg0-data\s+4\.9G/,
  ],
  [
    "resize2fs online grow",
    [
      "ssh srv1",
      "sudo vgcreate vg0 /dev/nvme1n1 > /dev/null",
      "sudo lvcreate -L 5G -n data vg0 > /dev/null",
      "sudo mkfs.ext4 -q /dev/vg0/data",
      "sudo mkdir /data",
      "sudo mount /dev/vg0/data /data",
      "sudo lvextend -L +5G /dev/vg0/data > /dev/null",
      "sudo resize2fs /dev/vg0/data > /dev/null",
      "df -h /data | tail -1",
    ],
    /^\/dev\/mapper\/vg0-data\s+9\.8G/,
  ],
  [
    "lvextend -r",
    [
      "ssh srv1",
      "sudo vgcreate vg0 /dev/nvme1n1 > /dev/null",
      "sudo lvcreate -L 5G -n data vg0 > /dev/null",
      "sudo mkfs.ext4 -q /dev/vg0/data",
      "sudo mkdir /data",
      "sudo mount /dev/vg0/data /data",
      "sudo lvextend -r -L +5G /dev/vg0/data",
    ],
    /Size of logical volume vg0\/data changed from 5\.00 GiB \(1280 extents\) to 10\.00 GiB \(2560 extents\)[\s\S]*on-line resizing required[\s\S]*now 2621440 \(4k\) blocks long/,
  ],
  [
    "resize2fs offline needs fsck",
    [
      "ssh srv1",
      "sudo vgcreate vg0 /dev/nvme1n1 > /dev/null",
      "sudo lvcreate -L 5G -n data vg0 > /dev/null",
      "sudo mkfs.ext4 -q /dev/vg0/data",
      "sudo mkdir /data",
      "sudo mount /dev/vg0/data /data",
      "sudo umount /data",
      "sudo lvextend -L +1G /dev/vg0/data > /dev/null",
      "sudo resize2fs /dev/vg0/data",
    ],
    { err: /Please run 'e2fsck -f \/dev\/vg0\/data' first/, code: 1 },
  ],
  [
    "lvreduce warns",
    [
      "ssh srv1",
      "sudo vgcreate vg0 /dev/nvme1n1 > /dev/null",
      "sudo lvcreate -L 5G -n data vg0 > /dev/null",
      "sudo mkfs.ext4 -q /dev/vg0/data",
      "echo n | sudo lvreduce -L 2G /dev/vg0/data",
    ],
    {
      err: /THIS MAY DESTROY YOUR DATA \(filesystem etc\.\)\nDo you really want to reduce vg0\/data\? \[y\/n\]: .*Logical volume vg0\/data NOT reduced\./s,
      code: 5,
    },
  ],
  [
    "xfs cannot shrink",
    [
      "ssh rhel1",
      "sudo vgcreate vg0 /dev/nvme1n1 > /dev/null",
      "sudo lvcreate -l 100%FREE -n web vg0 > /dev/null",
      "sudo mkfs.xfs /dev/vg0/web > /dev/null",
      "sudo lvreduce -r -L 2G /dev/vg0/web",
    ],
    { err: /not supported \(xfs\)/, code: 5 },
  ],
  [
    "xfs_growfs needs mount",
    [
      "ssh rhel1",
      "sudo vgcreate vg0 /dev/nvme1n1 > /dev/null",
      "sudo lvcreate -L 2G -n web vg0 > /dev/null",
      "sudo mkfs.xfs /dev/vg0/web > /dev/null",
      "sudo xfs_growfs /dev/vg0/web",
    ],
    { err: /is not a mounted XFS filesystem/, code: 1 },
  ],
  [
    "resize2fs on xfs",
    ["ssh rhel1", "sudo mkfs.xfs /dev/nvme1n1 > /dev/null", "sudo resize2fs /dev/nvme1n1"],
    { err: /Bad magic number in super-block/, code: 1 },
  ],
  [
    "lvremove in use",
    [
      "ssh srv1",
      "sudo vgcreate vg0 /dev/nvme1n1 > /dev/null",
      "sudo lvcreate -L 1G -n d vg0 > /dev/null",
      "sudo mkfs.ext4 -q /dev/vg0/d",
      "sudo mkdir /d",
      "sudo mount /dev/vg0/d /d",
      "sudo lvremove -y /dev/vg0/d",
    ],
    { err: /contains a filesystem in use/, code: 5 },
  ],
  [
    "lvremove needs confirmation",
    [
      "ssh srv1",
      "sudo vgcreate vg0 /dev/nvme1n1 > /dev/null",
      "sudo lvcreate -L 1G -n d vg0 > /dev/null",
      "echo n | sudo lvremove /dev/vg0/d",
    ],
    {
      err: /Do you really want to remove (and DISCARD )?active logical volume vg0\/d\? \[y\/n\]: .*Logical volume vg0\/d not removed\./s,
      code: 5,
    },
  ],
  [
    "lvremove -y",
    [
      "ssh srv1",
      "sudo vgcreate vg0 /dev/nvme1n1 > /dev/null",
      "sudo lvcreate -L 1G -n d vg0 > /dev/null",
      "sudo lvremove -y vg0/d",
    ],
    '  Logical volume "d" successfully removed',
  ],
  [
    "pvcreate partitioned disk",
    ["ssh srv1", "sudo parted -s /dev/nvme1n1 mklabel gpt mkpart p 0% 100%", "sudo pvcreate /dev/nvme1n1"],
    { err: /Cannot use \/dev\/nvme1n1: device is partitioned/, code: 5 },
  ],
  [
    "pvcreate over fs asks",
    ["ssh srv1", "sudo mkfs.ext4 -q /dev/nvme1n1", "echo n | sudo pvcreate /dev/nvme1n1"],
    {
      err: /ext4 signature detected on \/dev\/nvme1n1 at offset 1080\. Wipe it\? \[y\/n\]: .*Aborted wiping of ext4/s,
      code: 5,
    },
  ],
  [
    "mkfs over fs asks",
    [
      "ssh srv1",
      "sudo mkfs.ext4 -q -L old /dev/nvme1n1",
      "sudo mkfs.ext4 /dev/nvme1n1",
      "n",
      "lsblk -no LABEL /dev/nvme1n1",
    ],
    "old",
  ],
  [
    "mkfs -F forces",
    ["ssh srv1", "sudo mkfs.ext4 -q /dev/nvme1n1", "sudo mkfs.ext4 -F -q /dev/nvme1n1; echo $?"],
    /^\/dev\/nvme1n1 contains a ext4 file system\n\tcreated on .*\n0$/,
  ],
  [
    "root LV protected",
    ["ssh rhel1", "sudo lvremove -y /dev/rhel/root"],
    { err: /Logical volume rhel\/root contains a filesystem in use\./, code: 5 },
  ],
  [
    "rhel lsblk lvm root",
    ["ssh rhel1", "lsblk"],
    /└─nvme0n1p3\s+259:3\s+0\s+48\.4G\s+0\s+part\n\s+├─rhel-root\s+253:0\s+0\s+46\.4G\s+0\s+lvm\s+\/\n\s+└─rhel-swap\s+253:1\s+0\s+2G\s+0\s+lvm\s+\[SWAP\]/,
  ],
  ["rhel swap active", ["ssh rhel1", "swapon --show"], /\/dev\/dm-1 partition\s+2G\s+0B\s+-2/],
  [
    "mount swap device",
    ["ssh srv1", "sudo mkswap /dev/nvme1n1 > /dev/null", "sudo mkdir /x", "sudo mount /dev/nvme1n1 /x"],
    { err: /unknown filesystem type 'swap'/, code: 32 },
  ],
  [
    "swapfile flow",
    [
      "ssh srv1",
      "sudo fallocate -l 2G /swapfile",
      "sudo chmod 600 /swapfile",
      "sudo mkswap /swapfile > /dev/null",
      "sudo swapon /swapfile",
      "swapon --show",
    ],
    /^NAME\s+TYPE\s+SIZE\s+USED\s+PRIO\n\/swapfile\s+file\s+2G\s+0B\s+-2$/,
  ],
  [
    "swap in free",
    [
      "ssh srv1",
      "sudo fallocate -l 2G /swapfile",
      "sudo chmod 600 /swapfile",
      "sudo mkswap /swapfile > /dev/null",
      "sudo swapon /swapfile",
      "free -h | tail -1",
    ],
    /^Swap:\s+2\.0Gi\s+0B\s+2\.0Gi$/,
  ],
  [
    "mkswap insecure perms",
    ["ssh srv1", "sudo fallocate -l 1G /swapfile", "sudo mkswap /swapfile"],
    { err: /insecure permissions 0644, fix with: chmod 0600 \/swapfile/ },
  ],
  [
    "swapon without header",
    ["ssh srv1", "sudo fallocate -l 1G /swapfile", "sudo swapon /swapfile"],
    { err: /read swap header failed/, code: 255 },
  ],
  [
    "fstab daemon-reload hint",
    [
      "ssh srv1",
      "sudo mkfs.ext4 -q /dev/nvme1n1",
      "sudo mkdir /data",
      'echo "/dev/nvme1n1 /data ext4 defaults 0 2" | sudo tee -a /etc/fstab > /dev/null',
      "sudo mount -a",
    ],
    { err: /your fstab has been modified, but systemd still uses the old version/ },
  ],
  [
    "findmnt --verify error",
    [
      "ssh srv1",
      'echo "UUID=deadbeef /data ext4 defaults 0 2" | sudo tee -a /etc/fstab > /dev/null',
      "sudo mkdir /data",
      "sudo systemctl daemon-reload",
      "sudo findmnt --verify",
    ],
    { out: /\[E\] unreachable source: UUID=deadbeef[\s\S]*1 error/, code: 1 },
  ],
  ["findmnt --verify clean", ["ssh srv1", "sudo findmnt --verify"], "Success, no errors or warnings detected"],
  [
    "reboot mounts fstab",
    [
      "ssh srv1",
      "sudo mkfs.ext4 -q /dev/nvme1n1",
      "sudo mkdir /data",
      'echo "/dev/nvme1n1 /data ext4 defaults,nofail 0 2" | sudo tee -a /etc/fstab > /dev/null',
      "sudo reboot",
      'ssh srv1 "findmnt -n /data | wc -l"',
    ],
    "1",
  ],
  [
    "reboot warns bad fstab",
    ["ssh srv1", 'echo "/dev/nvme9n1 /bad ext4 defaults 0 2" | sudo tee -a /etc/fstab > /dev/null', "sudo reboot"],
    { err: /emergency mode/ },
  ],
  [
    "fstab by UUID",
    [
      "ssh srv1",
      "sudo mkfs.ext4 -q /dev/nvme1n1",
      "sudo mkdir /data",
      'echo "UUID=$(sudo blkid -s UUID -o value /dev/nvme1n1) /data ext4 defaults 0 2" | sudo tee -a /etc/fstab > /dev/null',
      "sudo mount -a 2>/dev/null",
      "findmnt -n -o SOURCE /data; findmnt /data | tail -1",
    ],
    /\/data\s+\/dev\/nvme1n1\s+ext4/,
  ],
  ["blkid value", ["ssh srv1", "sudo mkfs.ext4 -q /dev/nvme1n1", "sudo blkid -s TYPE -o value /dev/nvme1n1"], "ext4"],
  [
    "wipefs -a",
    ["ssh srv1", "sudo mkfs.ext4 -q /dev/nvme1n1", "sudo wipefs -a /dev/nvme1n1"],
    "/dev/nvme1n1: 2 bytes were erased at offset 0x00000438 (ext4): 53 ef",
  ],
  [
    "e2fsck mounted",
    [
      "ssh srv1",
      "sudo mkfs.ext4 -q /dev/nvme1n1",
      "sudo mkdir /d",
      "sudo mount /dev/nvme1n1 /d",
      "sudo e2fsck -f /dev/nvme1n1",
    ],
    { err: /is mounted\.\ne2fsck: Cannot continue, aborting/, code: 8 },
  ],

  // ---------------- ACL / file attributes
  ["setfacl needs acl on ubuntu", "setfacl -m u:nobody:r /tmp", { err: /sudo apt install acl/, code: 127 }],
  [
    "ACL grants read",
    [
      "sudo apt install -y acl > /dev/null",
      "sudo useradd -m bob",
      "echo top | sudo tee /srv/secret > /dev/null",
      "sudo chmod 600 /srv/secret",
      "sudo setfacl -m u:bob:r /srv/secret",
      "sudo -u bob cat /srv/secret",
    ],
    "top",
  ],
  [
    "ACL mask limits",
    [
      "sudo apt install -y acl > /dev/null",
      "sudo useradd -m bob",
      "echo top | sudo tee /srv/secret > /dev/null",
      "sudo setfacl -m u:bob:r /srv/secret",
      "sudo chmod 600 /srv/secret",
      "sudo -u bob cat /srv/secret",
    ],
    { err: /Permission denied/, code: 1 },
  ],
  [
    "ls shows ACL +",
    [
      "sudo apt install -y acl > /dev/null",
      "sudo useradd -m bob",
      "sudo touch /srv/f",
      "sudo chmod 600 /srv/f",
      "sudo setfacl -m u:bob:r /srv/f",
      "ls -l /srv/f",
    ],
    /^-rw-r-----\+ 1 root root 0 /,
  ],
  [
    "getfacl effective",
    [
      "sudo apt install -y acl > /dev/null",
      "sudo useradd -m bob",
      "sudo touch /srv/f",
      "sudo setfacl -m u:bob:rw /srv/f",
      "sudo chmod g-w /srv/f",
      "getfacl -c /srv/f 2>/dev/null | grep bob",
    ],
    /^user:bob:rw-\t+#effective:r--$/,
  ],
  [
    "default ACL inherited",
    [
      "sudo apt install -y acl > /dev/null",
      "sudo useradd -m bob",
      "sudo mkdir /srv/share",
      "sudo setfacl -d -m u:bob:rwx /srv/share",
      "sudo touch /srv/share/new",
      "getfacl -c /srv/share/new 2>/dev/null | grep bob",
    ],
    /^user:bob:rwx\t+#effective:rw-$/,
  ],
  [
    "setfacl unknown user",
    ["sudo apt install -y acl > /dev/null", "sudo setfacl -m u:nosuch:r /tmp"],
    { err: "setfacl: Option -m: Invalid argument near character 3", code: 2 },
  ],
  [
    "setfacl not owner",
    ["sudo apt install -y acl > /dev/null", "setfacl -m u:root:r /etc/hosts"],
    { err: "setfacl: /etc/hosts: Operation not permitted", code: 1 },
  ],
  [
    "chattr +i blocks root rm",
    ["touch f", "sudo chattr +i f", "sudo rm f", "y"],
    { err: "rm: cannot remove 'f': Operation not permitted", code: 1 },
  ],
  [
    "chattr +i blocks redirect",
    ["touch f", "sudo chattr +i f", "echo x > f"],
    { err: "bash: f: Operation not permitted", code: 1 },
  ],
  ["lsattr", ["touch f", "sudo chattr +i f", "lsattr f"], "----i---------e------- f"],
  ["chattr +a allows append", ["touch f", "sudo chattr +a f", "echo a >> f", "echo b > f", "cat f"], "a"],
  [
    "chattr needs root",
    ["touch f", "chattr +i f"],
    { err: "chattr: Operation not permitted while setting flags on f", code: 1 },
  ],

  // ---------------- extra commands (extras.js)
  ["od -c", "printf 'hi\\n' | od -c", "0000000   h   i  \\n\n0000003"],
  ["od -An -tx1", "printf 'AB' | od -An -tx1", " 41 42"],
  ["xxd", "printf 'hello world\\n' | xxd", "00000000: 6865 6c6c 6f20 776f 726c 640a            hello world."],
  ["xxd -r -p", "echo -n hello | xxd -p | xxd -r -p", "hello"],
  [
    "hexdump -C",
    "printf 'hello world\\n' | hexdump -C",
    "00000000  68 65 6c 6c 6f 20 77 6f  72 6c 64 0a              |hello world.|\n0000000c",
  ],
  [
    "sha512sum",
    "echo -n abc | sha512sum",
    "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f  -",
  ],
  ["cksum", "printf '123456789' | cksum", "930766865 9"],
  ["numfmt", "numfmt --to=iec 1048576 1500", "1.0M\n1.5K"],
  ["factor", "factor 12", "12: 2 2 3"],
  ["join", ["printf '1 a\\n2 b\\n' > a", "printf '1 x\\n2 y\\n' > b", "join a b"], "1 a x\n2 b y"],
  ["split -l", ["seq 1 5 | split -l 2 - part_", "ls part_* | wc -l"], "3"],
  ["strings needs binutils", "strings /usr/bin/ls", { err: /sudo apt install binutils/, code: 127 }],
  ["tty in pipe", "echo | tty", { out: "not a tty", code: 1 }],
  ["ldd script", ["printf '#!/bin/bash\\necho\\n' > s.sh", "ldd s.sh"], { err: /not a dynamic executable/, code: 1 }],
  [
    "iconv illegal",
    "echo 'ほげ' | iconv -f UTF-8 -t ASCII",
    { err: "iconv: illegal input sequence at position 0", code: 1 },
  ],
  [
    "at queue",
    ["sudo apt install -y at > /dev/null", "echo 'echo hi' | at now + 5 minutes 2>/dev/null", "atq"],
    /^1\t\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4} a operator$/,
  ],
  [
    "locale not generated",
    "sudo localectl set-locale LANG=ja_JP.UTF-8",
    { err: /Locale ja_JP\.UTF-8 not installed, refusing/, code: 1 },
  ],
  [
    "locale-gen then set",
    ["sudo locale-gen ja_JP.UTF-8 > /dev/null", "sudo localectl set-locale LANG=ja_JP.UTF-8", "localectl | head -1"],
    "System Locale: LANG=ja_JP.UTF-8",
  ],
  [
    "openssl self-signed cert",
    [
      'openssl req -x509 -newkey rsa:2048 -nodes -keyout k.pem -out c.pem -days 365 -subj "/CN=web.example.com" 2>/dev/null',
      "openssl x509 -in c.pem -noout -subject",
    ],
    "subject=CN = web.example.com",
  ],
  [
    "openssl checkend",
    [
      'openssl req -x509 -newkey rsa:2048 -nodes -keyout k.pem -out c.pem -days 1 -subj "/CN=a" 2>/dev/null',
      "openssl x509 -in c.pem -noout -checkend 172800",
    ],
    { out: "Certificate will expire", code: 1 },
  ],
  [
    "ssh-agent + ssh-add",
    ["eval $(ssh-agent) > /dev/null", "ssh-add 2>/dev/null", "ssh-add -l"],
    /^256 SHA256:\S+ operator@bastion \(ED25519\)$/,
  ],
  [
    "ssh-add without agent",
    "ssh-add -l",
    { err: "Could not open a connection to your authentication agent.", code: 2 },
  ],
  ["ssh-keyscan", "ssh-keyscan -t ed25519 srv1 2>/dev/null", /^srv1 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI\w+$/],
  ["nmcli not on ubuntu", "nmcli dev status", { err: /sudo apt install network-manager/, code: 127 }],
  ["nmcli on rhel", ["ssh rhel1", "nmcli dev status | sed -n 2p"], /^eth0\s+ethernet\s+connected\s+System eth0/],
  [
    "nmcli modify dns",
    [
      "ssh rhel1",
      'sudo nmcli con mod "System eth0" ipv4.dns 1.1.1.1',
      'nmcli con show "System eth0" | grep "^ipv4.dns:"',
    ],
    /^ipv4\.dns:\s+1\.1\.1\.1$/,
  ],
  [
    "netplan unknown key",
    ["sudo sed -i 's/dhcp4:/adresses:/' /etc/netplan/50-cloud-init.yaml", "sudo netplan apply"],
    { err: /Error in network definition: unknown key 'adresses'/, code: 1 },
  ],
  ["netplan apply ok", "sudo netplan apply", { out: "", code: 0 }],
  [
    "apache configtest",
    ["ssh srv1", "sudo apt install -y apache2 > /dev/null 2>&1", "sudo apache2ctl configtest"],
    { err: /AH00558[\s\S]*Syntax OK/, code: 0 },
  ],
  [
    "a2ensite missing",
    ["ssh srv1", "sudo apt install -y apache2 > /dev/null 2>&1", "sudo a2ensite foo"],
    { err: "ERROR: Site foo does not exist!", code: 1 },
  ],
  [
    "redis-cli refused",
    ["sudo apt install -y redis-server > /dev/null 2>&1", "sudo systemctl stop redis-server", "redis-cli ping"],
    { err: "Could not connect to Redis at 127.0.0.1:6379: Connection refused", code: 1 },
  ],
  ["chronyc on rhel", ["ssh rhel1", "chronyc tracking | head -1"], "Reference ID    : A9FEA97B (169.254.169.123)"],
  ["dmidecode needs root", "dmidecode", { err: /Permission denied/, code: 1 }],
  [
    "chsh invalid shell",
    ["sudo useradd -m bob", "sudo chsh -s /bin/fish bob"],
    { err: "chsh: Warning: /bin/fish does not exist", code: 0 },
  ],
  ["chsh ok", ["sudo useradd -m bob", "sudo chsh -s /bin/sh bob", "getent passwd bob | cut -d: -f7"], "/bin/sh"],
  ["tar -J xz", ["echo hi > a.txt", "tar cJf a.tar.xz a.txt", "file a.tar.xz"], /XZ compressed data/],
  ["xz roundtrip", ["echo hi > f", "xz f", "ls f*", "unxz f.xz", "cat f"], "hi"],
  ["xz file", ["echo hi > f", "xz f", "ls f*"], "f.xz"],
  ["mkfifo", ["mkfifo p1", "ls -l p1"], /^prw-rw-r-- 1 operator operator 0 /],
  [
    "sar not collecting",
    ["sudo apt install -y sysstat > /dev/null 2>&1", "sar"],
    { err: /Please check if data collecting is enabled/, code: 1 },
  ],
  [
    "sar interval",
    ["sudo apt install -y sysstat > /dev/null 2>&1", "sar -u 1 2 | tail -1"],
    /^Average:\s+all\s+[\d.]+\s+0\.00/,
  ],
  ["rhel motd", "ssh rhel1", /Red Hat Insights/],
  ["perl hint", "perl -e 1", { err: /Perl の実行はこのシミュレータでは未対応/, code: 1 }],
  // ---------------- odd input: a clear error instead of a crash, a frozen tab or "undefined"
  ["printf format without arguments to take", "printf '%%d\\n' 5", "%d"],
  ["printf \\c is text in the format", "printf 'x\\cy\\n'; echo END", "x\\cy\nEND"],
  ["printf %b stops at \\c", "printf '%b.' 'x\\cy' z; echo END", "xEND"],
  [
    "a function without an end",
    ["f() { f; }", "f"],
    { err: /^ℹ 関数 f が自分を呼び続けたため、中断しました。\n$/, code: 139 },
  ],
  [
    "a loop without an end runs the traps of its script",
    [
      `printf '%s\\n' "trap 'echo gone' EXIT" "trap 'echo int; exit 3' INT" 'while :; do sleep 1; done' > loop.sh`,
      "bash loop.sh",
    ],
    { out: /int\ngone$/, code: 130 },
  ],
  ["echo -e \\c stops the output", "echo -e 'a\\cb'; echo END", "aEND"],
  ["printf lone backslash", "printf '\\'", "\\"],
  ["seq counting down", "seq 5 -1 3", "5\n4\n3"],
  ["seq zero step", "seq 1 0 3", { err: /invalid Zero increment value/, code: 1 }],
  ["tail -n -N", "seq 5 | tail -n -2", "4\n5"],
  ["head bad count", "seq 5 | head -n x", { err: "head: invalid number of lines: ‘x’", code: 1 }],
  ["head -n without a value", "head -n", { err: /option requires an argument -- 'n'/, code: 1 }],
  ["xargs -n 0", "echo a | xargs -n 0", { err: /value 0 for -n option should be >= 1/, code: 1 }],
  ["xargs -L counts lines", "printf 'a b\\nc\\n' | xargs -L 1 echo X", "X a b\nX c"],
  ["fold -w 0", "fold -w 0 /etc/hostname", { err: /invalid number of columns/, code: 1 }],
  ["split -l 0", "split -l 0 /etc/passwd", { err: /invalid number of lines/, code: 1 }],
  ["shuf from a huge range", "shuf -i 1-999999999 -n 2 | wc -l", "2"],
  ["openssl rand too much", "openssl rand -hex 99999999", { err: /上限に達したため中断しました/, code: 130 }],
  [
    "sort -o needs write access",
    "sort -o /etc/hosts /etc/passwd",
    { err: /open failed: \/etc\/hosts: Permission denied/ },
  ],
  ["uniq output needs write access", "uniq /etc/hostname /etc/hosts", { err: "uniq: /etc/hosts: Permission denied" }],
  [
    "unzip -d needs write access",
    ["echo hi > a", "zip a.zip a > /dev/null", "unzip -d /etc a.zip"],
    { err: /cannot create \/etc\/a\n\s+Permission denied/, code: 50 },
  ],
  ["ssh-keygen -f needs write access", "ssh-keygen -N '' -f /etc/k", { err: /Saving key "\/etc\/k" failed/, code: 1 }],
  ["mktemp template without X", "mktemp /tmp", { err: "mktemp: too few X's in template ‘/tmp’", code: 1 }],
  ["tee into a directory", "echo a | tee /tmp", { err: "tee: /tmp: Is a directory", code: 1 }],
  ["usermod without a user", "sudo usermod", { err: /^Usage: usermod \[options\] LOGIN\n\nOptions:/, code: 2 }],
  ["groupadd without a name adds no group", "sudo groupadd; getent group undefined", { code: 2 }],
  ["getent without a database", "getent", { err: /wrong number of arguments/, code: 1 }],
  ["pgrep with a leading *", "pgrep '*'", { out: "", code: 1 }],
  ["pidof is not a pattern", "pidof 'ssh.*'", { out: "", code: 1 }],
  ["nc with a port name", "nc -z srv1 ssh", { code: 0 }],
  ["nc with a bad port", "nc srv1 nope", { err: /Servname not supported/, code: 1 }],
  ["lsblk empty name", "lsblk ''", { err: "lsblk: : not a block device", code: 32 }],
  ["cmp without files", "cmp", { err: /missing operand/, code: 2 }],
  ["sed without a command", "echo a | sed 5", { err: /missing command/, code: 1 }],
  ["bash on a directory", "bash /tmp", { err: "bash: /tmp: Is a directory", code: 126 }],
  ["apt remove without a package", "sudo apt remove", { out: /^(?!.*undefined)[\s\S]*0 to remove/, code: 0 }],
  ["tar into a directory", "tar cf /tmp /etc/hosts", { err: /tar: \/tmp: Cannot open: Is a directory/, code: 2 }],
  ["tar from a directory", "tar tf /tmp", { err: /tar: \/tmp: Cannot read: Is a directory/, code: 2 }],
  ["awk -v without a value", "awk -v", { err: /option requires an argument -- v/, code: 2 }],
  ["awk -v without =", "awk -v x 1", { err: /not in `var=value' form/, code: 2 }],
  ["find -name without a pattern", "find -name", { err: "find: missing argument to `-name'", code: 1 }],
  ["timedatectl set-timezone without a zone", "sudo timedatectl set-timezone", { err: "Too few arguments.", code: 1 }],

  // ---------------- found while writing the Linux missions 3-8 (2026-11-19)
  [
    "a user's own group skips a GID that is taken",
    ["sudo groupadd deploy", "sudo useradd -m -G deploy bob", "id bob"],
    "uid=1001(bob) gid=1002(bob) groups=1002(bob),1001(deploy)",
  ],
  [
    "setgid directory: new files and directories take its group",
    [
      "sudo groupadd team",
      "sudo mkdir /srv/share",
      "sudo chgrp team /srv/share",
      "sudo chmod 2777 /srv/share",
      "touch /srv/share/f; mkdir /srv/share/d",
      "stat -c '%G %A' /srv/share/f /srv/share/d",
    ],
    "team -rw-rw-r--\nteam drwxrwsr-x",
  ],
  [
    "uptime counts the CPU the processes use, like top",
    [
      "ssh srv1",
      `[ "$(uptime | sed 's/.*average: //')" = "$(top -b -n1 | head -1 | sed 's/.*average: //')" ] && echo same`,
    ],
    "same",
  ],
  [
    "firewalld refuses with No route to host",
    ["ssh rhel1", "exit", "curl -s -o /dev/null -w '%{http_code}' http://rhel1:8080/; nc -zv rhel1 8080"],
    { err: /No route to host/, code: 1 },
  ],
  [
    "firewall-cmd --runtime-to-permanent keeps a runtime rule over a reload",
    [
      "ssh rhel1",
      "sudo firewall-cmd --add-port=8080/tcp",
      "sudo firewall-cmd --runtime-to-permanent",
      "sudo firewall-cmd --reload",
      "sudo firewall-cmd --list-ports",
    ],
    "8080/tcp",
  ],
  [
    "a reboot drops runtime-only firewalld rules",
    [
      "ssh rhel1",
      "sudo firewall-cmd --add-port=9000/tcp",
      "sudo reboot",
      "ssh rhel1",
      "sudo firewall-cmd --list-ports",
    ],
    "",
  ],
  [
    "a unit of one's own runs its ExecStart again at boot (203/EXEC if not executable)",
    [
      "ssh srv1",
      "printf '#!/bin/sh\\nexit 0\\n' | sudo tee /usr/local/bin/app > /dev/null",
      "printf '[Service]\\nExecStart=/usr/local/bin/app\\n[Install]\\nWantedBy=multi-user.target\\n' | sudo tee /etc/systemd/system/app.service > /dev/null",
      "sudo chmod +x /usr/local/bin/app",
      "sudo systemctl enable --now app > /dev/null 2>&1",
      "sudo chmod -x /usr/local/bin/app",
      "sudo reboot",
      "ssh srv1",
      "systemctl is-active app; sudo journalctl -u app | tail -1",
    ],
    { out: /^failed\n.*status=203\/EXEC|^failed\n.*Failed with result/s },
  ],
  [
    "a unit of one's own shows its own process and start time",
    [
      "ssh srv1",
      "printf '#!/bin/sh\\n' | sudo tee /usr/local/bin/app > /dev/null",
      "sudo chmod +x /usr/local/bin/app",
      "printf '[Service]\\nExecStart=/usr/local/bin/app --serve\\n' | sudo tee /etc/systemd/system/app.service > /dev/null",
      "sudo systemctl start app",
      "systemctl status app | grep -E 'Active|Main PID|─'",
    ],
    /Active: active \(running\) since .*; \d+s ago\n {3}Main PID: \d+ \(app\)\n {13}└─\d+ \/usr\/local\/bin\/app --serve/,
  ],
  [
    "vgs lists volume groups by name",
    [
      "ssh rhel1",
      "sudo vgcreate aaa /dev/nvme1n1 > /dev/null",
      "sudo vgs --noheadings -o vg_name 2>/dev/null || sudo vgs | awk 'NR>1{print $1}'",
    ],
    /aaa[\s\S]*rhel/,
  ],
  // journalctl: identifiers, field matches, priorities, output formats, boots
  ["journalctl -t -o cat", "sudo journalctl -t CRON -o cat", /^\(root\) CMD/],
  ["journalctl -o json", "sudo journalctl -t CRON -o json | jq -r .SYSLOG_IDENTIFIER", { out: "CRON" }],
  ["journalctl _COMM=", "sudo journalctl _COMM=cron -o cat | head -1", /CMD/],
  ["journalctl -o short-iso", "sudo journalctl -n 1 -o short-iso", /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+0000 /],
  ["journalctl -p bad", "sudo journalctl -p loud", { err: /Failed to parse log level 'loud'/, code: 1 }],
  ["journalctl -o bad", "sudo journalctl -o fancy", { err: /Unknown output format 'fancy'/, code: 1 }],
  ["journalctl -b -1", "sudo journalctl -b -1", { err: /No such boot ID/, code: 1 }],
  ["journalctl --list-boots", "journalctl --list-boots", /^ 0 [0-9a-f]{32} /],
  [
    "journalctl -p warning..err",
    [
      "ssh srv1",
      'echo "server { listn 81; }" | sudo tee /etc/nginx/conf.d/bad.conf >/dev/null',
      "sudo systemctl restart nginx",
      "journalctl -u nginx -p warning..err -o cat | grep -c emerg",
    ],
    { out: "1" },
  ],
  ["journalctl -n 1 -r", "sudo journalctl -r -n 1 | wc -l", { out: "1" }],
];

/* The same, at a time of its own: lines of the journal have no year, and a zone has its summer time. */
const NEW_YEAR = Date.UTC(2027, 0, 1, 3, 0, 0);
const AT = [
  [
    "journal: --since on New Year's Day",
    ["sudo systemctl restart cron", "journalctl -u cron --since '1 hour ago' -o cat"],
    /Started cron/,
  ],
  [
    "journal: last year's lines are last year's",
    ["ssh srv1", "sudo journalctl --until '2026-12-31 23:59' -k -o short-iso | head -1 | cut -c1-4"],
    /2026$/,
  ],
  ["journal: --since today", "journalctl --since tomorrow", "-- No entries --"],
  [
    "journal: --since in words it does not know",
    "journalctl --since soon",
    { err: "Failed to parse timestamp: soon", code: 1 },
  ],
  ["journal: --since -10min", ["logger hello", "journalctl --since -10min -t operator -o cat"], "hello"],
  ["date", "date", "Fri Jan  1 03:00:05 UTC 2027"],
  ["date TZ=", "TZ=Asia/Tokyo date '+%F %R %Z %z'", "2027-01-01 12:00 JST +0900"],
  ["date TZ=JST-9", "TZ=JST-9 date +%R%Z", "12:00JST"],
  [
    "date summer and winter",
    "for t in 1798761600 1782864000; do TZ=America/New_York date -d @$t +%Z%z; done",
    "EST-0500\nEDT-0400",
  ],
  [
    "date in the server's zone",
    ["sudo timedatectl set-timezone Asia/Tokyo", "date +%H%Z; date -u +%H%Z; timedatectl | grep zone"],
    /^12JST\n03UTC\n +Time zone: Asia\/Tokyo \(JST, \+0900\)$/,
  ],
  [
    "journal in the server's zone",
    ["sudo timedatectl set-timezone Asia/Tokyo", "logger hi", "journalctl -t operator -n 1"],
    /^Jan 01 12:00:10 /,
  ],
  [
    "date words",
    "for d in today yesterday tomorrow 'last month' 'next week' '2 days ago' '-1 day' '1 week'; do date -d \"$d\" +%F; done",
    "2027-01-01\n2026-12-31\n2027-01-02\n2026-12-01\n2027-01-08\n2026-12-30\n2026-12-31\n2027-01-08",
  ],
  [
    "date weekdays",
    "for d in friday monday 'next friday' 'last friday'; do date -d \"$d\" +%F; done",
    "2027-01-01\n2027-01-04\n2027-01-08\n2026-12-25",
  ],
  [
    "date with a time",
    "date -d 'yesterday 10:30' '+%F %T'; date -d '2026-12-31 +1 day' +%F; date -d '9pm' +%H",
    "2026-12-31 10:30:00\n2027-01-01\n21",
  ],
  [
    "date month names",
    "date -d 'Dec 25' +%F; date -d '25 dec 2025' +%F; date -d 'Jan 5, 2027 08:00' '+%F %R'",
    "2027-12-25\n2025-12-25\n2027-01-05 08:00",
  ],
  ["date zone in the text", "date -u -d '2027-01-01 09:00 +0900' +%FT%TZ", "2027-01-01T00:00:00Z"],
  ["date no such day", "date -d 2026-02-30", { err: "date: invalid date ‘2026-02-30’", code: 1 }],
  [
    "date ISO",
    "date -I; date -Iseconds; date --rfc-3339=date; date -R",
    "2027-01-01\n2027-01-01T03:00:05+00:00\n2027-01-01\nFri, 01 Jan 2027 03:00:05 +0000",
  ],
  [
    "date -I in a word it does not know",
    "date -Iweeks",
    { err: /^date: invalid argument ‘weeks’ for ‘--iso-8601’/, code: 1 },
  ],
  ["date weeks of the year", "date +%G-W%V-%u; date -d 2027-12-31 +%j.%U.%W", "2026-W53-5\n365.52.52"],
  ["date padding", "date '+%-d|%_d|%e|%3d|%^a|%q'", "1| 1| 1|001|FRI|1"],
  ["date -s without root", "date -s 10:00", { err: "date: cannot set date: Operation not permitted", code: 1 }],
  [
    "touch -t and ls's styles",
    [
      "touch -t 202612010900 a",
      "ls -l --time-style=long-iso a | cut -d' ' -f6,7; ls -l --time-style=+%s a | cut -d' ' -f6",
    ],
    "2026-12-01 09:00\n1796115600",
  ],
  ["touch -d bad", "touch -d someday a", { err: "touch: invalid date format ‘someday’", code: 1 }],
  ["find -newermt", ["touch -d '3 days ago' old", "touch new", "find . -name '[on]*' -newermt yesterday"], "./new"],
  [
    "systemctl list-timers",
    "systemctl list-timers | sed -n 2p",
    /^Fri 2027-01-01 06:41:12 UTC 3h 41min left Thu 2026-12-31 06:41:12 UTC 20h ago/,
  ],
  ["uptime -p", "uptime -p", "up 1 week, 5 days, 3 hours"],
  ["last -n", "last -n 1 | grep -c pts", "1"],
  [
    "chage",
    ["sudo useradd -m bob", "sudo chage -M 90 -I 14 -E 2027-12-31 bob", "sudo chage -l bob | cut -f2- | tr -d '\\t'"],
    /^: Jan 01, 2027\n: Apr 01, 2027\n: Apr 15, 2027\n: Dec 31, 2027\n/,
  ],
  [
    "chage in /etc/shadow",
    ["sudo useradd -m bob", "sudo chage -M 90 -E 2027-12-31 bob", "sudo grep ^bob /etc/shadow | cut -d: -f3-8"],
    "20819:0:90:7::21183",
  ],
  [
    "chage -d 0",
    ["sudo useradd -m bob", "sudo chage -d 0 bob", "sudo chage -l bob | head -1"],
    /password must be changed$/,
  ],
  [
    "chage bad date",
    ["sudo useradd -m bob", "sudo chage -E someday bob"],
    { err: /^chage: invalid date 'someday'\nUsage: chage \[options\] LOGIN/, code: 2 },
  ],
  [
    "an expired account",
    ["sudo useradd -m -s /bin/bash bob", "sudo usermod -e 2026-12-31 bob", "sudo su - bob"],
    { err: /^Your account has expired/, code: 1 },
  ],
  [
    "an account that expires later",
    ["sudo useradd -m -s /bin/bash -e 2027-12-31 bob", "sudo su - bob -c whoami"],
    "bob",
  ],
  ["passwd -S", ["sudo passwd -x 60 operator", "sudo passwd -S operator"], "operator L 12/02/2026 0 60 7 -1"],
  [
    "cal",
    ["sudo apt install -y ncal > /dev/null", "cal"],
    "    January 2027\nSu Mo Tu We Th Fr Sa\n                1  2\n 3  4  5  6  7  8  9\n10 11 12 13 14 15 16\n17 18 19 20 21 22 23\n24 25 26 27 28 29 30\n31",
  ],
  [
    "cal -3 goes over the new year",
    ["sudo apt install -y ncal > /dev/null", "cal -3 | head -1"],
    "   December 2026          January 2027         February 2027",
  ],
  ["ncal", ["sudo apt install -y ncal > /dev/null", "ncal 2 2027 | sed -n '2p;8p'"], "Mo  1  8 15 22\nSu  7 14 21 28"],
];
/* Jobs, programs that wait for connections, process substitution: the terminal of a real server. */
T.push(
  // ---------------- jobs
  ["a job in the background", ["sleep 100 &", "jobs"], /^\[1\]\+ {2}Running {17}sleep 100 &$/],
  ["a job ends by itself", ["sleep 3 &", "sleep 5"], /^\[1\]\+ {2}Done {20}sleep 3$/],
  ["wait shows the late output once", ["(sleep 3; echo late) &", "wait"], /^late\n\[1\]\+ {2}Done/],
  ["wait -n, wait of a stranger", "wait 1234; echo $?", /pid 1234 is not a child of this shell\n127$/],
  ["kill %1", ["sleep 100 &", "kill %1", "jobs"], ""],
  ["kill -STOP, bg", ["sleep 100 &", "kill -STOP %1", "jobs"], /^\[1\]\+ {2}Stopped/],
  ["fg waits for the job", ["sleep 60 &", "a=$SECONDS; fg", "echo $((SECONDS - a > 50))"], "1"],
  ["disown", ["sleep 100 &", "disown", "jobs; pgrep -a sleep"], /^\d+ sleep 100$/],
  ["pkill ends a job", ["sleep 100 &", "pkill sleep", "pgrep sleep; echo $?"], /1$/],
  ["$! and wait", ["(exit 3) &", "wait $!; echo $?"], /3$/],
  [
    "nohup outlives the login",
    ["ssh srv1", "nohup sleep 500 > /dev/null 2>&1 &", "exit", "ssh srv1 pgrep -a sleep"],
    /sleep 500$/,
  ],
  ["without nohup it goes with the login", ["ssh srv1", "sleep 500 &", "exit", "ssh srv1 pgrep -c sleep"], /0$/],
  [
    "a loop without an end in the background",
    ["while true; do echo tick; sleep 1; done > t.log &", "sleep 3", "kill %1; head -2 t.log"],
    /tick\ntick/,
  ],
  // ---------------- time and timeout
  ["time", "time sleep 2", /^\nreal\t0m2\.\d{3}s\nuser\t0m0\.\d{3}s\nsys\t0m0\.\d{3}s$/],
  ["time -p", "time -p sleep 1", /^real 1\.\d\d\nuser 0\.\d\d\nsys 0\.\d\d$/],
  ["time of a group", "time { sleep 1; sleep 2; }", /real\t0m3\./],
  ["timeout", "timeout 2 sleep 5; echo $?", "124"],
  ["timeout -s KILL", "timeout -s KILL 1 sleep 3; echo $?", /137$/],
  ["timeout lets a short one end", "timeout 5 echo ok; echo $?", "ok\n0"],
  ["sleep with units", "time sleep 1m 30s", /real\t1m30\./],
  ["sleep bad", "sleep abc", { err: /^sleep: invalid time interval ‘abc’/, code: 1 }],
  // ---------------- <( ) and >( )
  ["diff of two commands", "diff <(printf 'a\\nb\\n') <(printf 'a\\nc\\n')", "2c2\n< b\n---\n> c"],
  ["comm of two commands", "comm -12 <(seq 3) <(seq 2 4)", "2\n3"],
  ["while read from a command", "n=0; while read x; do n=$((n + x)); done < <(seq 4); echo $n", "10"],
  ["tee into a command", "echo hello | tee >(tr a-z A-Z > up.txt) > /dev/null; cat up.txt", "HELLO"],
  ["source a command's output", ["source <(echo zz=5)", "echo $zz"], "5"],
  ["the files go again", ["cat <(echo a) <(echo b)", "ls /dev/fd 2>/dev/null | wc -l"], "0"],
  // ---------------- programs that listen
  [
    "http.server",
    ["mkdir www; echo hi > www/a.txt", "cd www && python3 -m http.server 8000 &", "curl -s localhost:8000/a.txt"],
    /hi$/,
  ],
  [
    "http.server in the foreground",
    "python3 -m http.server",
    { out: /^Serving HTTP on 0\.0\.0\.0 port 8000 /, err: /&/, code: 130 },
  ],
  [
    "http.server's own log",
    ["python3 -m http.server 8000 > w.log 2>&1 &", "curl -s localhost:8000/none > /dev/null", "tail -1 w.log"],
    /"GET \/none HTTP\/1\.1" 404 -$/,
  ],
  [
    "a port in use",
    ["python3 -m http.server 8000 > /dev/null &", "python3 -m http.server 8000"],
    /Address already in use/,
  ],
  ["a port below 1024", "python3 -m http.server 80", /PermissionError: \[Errno 13\] Permission denied$/],
  [
    "ss names it",
    ["python3 -m http.server 8000 > /dev/null &", "ss -tlnp | grep 8000"],
    /users:\(\("python3",pid=\d+,fd=\d+\)\)/,
  ],
  [
    "gone after kill",
    ["python3 -m http.server 8000 > /dev/null 2>&1 &", "kill %1", "curl -sS localhost:8000"],
    /Connection refused/,
  ],
  [
    "from another host",
    ["ssh srv1 'nohup python3 -m http.server 8080 > /dev/null 2>&1 &'", "curl -s srv1:8080 | grep -c '<li>'"],
    /^\d+$/,
  ],
  ["nc -l takes one message", ["nc -l 9000 > got &", "echo hello | nc -N localhost 9000", "cat got; jobs"], /^hello$/],
  [
    "nc -lk stays",
    ["nc -lk 9000 > got &", "echo a | nc localhost 9000", "echo b | nc localhost 9000", "cat got; jobs"],
    /^a\nb\n\[1\]\+ {2}Running/,
  ],
  [
    "127.0.0.1 is not for others",
    ["python3 -m http.server --bind 127.0.0.1 8001 > /dev/null 2>&1 &", "curl -sS http://10.0.1.20:8001"],
    /Connection refused/,
  ],
  // ---------------- ssh
  ["ssh -V", "ssh -V; echo $?", /^OpenSSH_[^\n]+\n0$/],
  ["ssh host ls -la", "ssh srv1 ls -la / | head -2", /^total \d+\ndrwxr-xr-x/m],
  ["ssh host -l user", "ssh -o ConnectTimeout=5 srv1 -l ubuntu whoami", { out: "ubuntu" }],
  [
    "ssh -L in the background",
    ["ssh -fN -L 8080:localhost:80 srv1", "curl -sI localhost:8080 | head -1"],
    "HTTP/1.1 200 OK",
  ],
  ["ssh -L is no job of the shell", ["ssh -fN -L 8080:localhost:80 srv1", "jobs; pgrep -f 'ssh -fN' | wc -l"], "1"],
  ["ssh -L &", ["ssh -N -L 7000:srv1:80 rhel1 &", "curl -sI localhost:7000 | head -1; kill %1"], /200 OK/],
  [
    "ssh -L to nobody",
    ["ssh -fN -L 9998:nohost:80 srv1", "curl localhost:9998"],
    { err: /channel 2: open failed[^\n]*\n[^]*Empty reply from server/, code: 52 },
  ],
  [
    "ssh -L twice",
    ["ssh -fN -L 8080:localhost:80 srv1", "ssh -fN -L 8080:localhost:80 srv1"],
    { err: /^bind \[127\.0\.0\.1\]:8080: Address already in use/, code: 255 },
  ],
  [
    "ssh -R",
    [
      "python3 -m http.server 3000 > /dev/null 2>&1 &",
      "ssh -fN -R 9000:localhost:3000 srv1",
      "ssh srv1 curl -sI localhost:9000 | head -1",
    ],
    /200 OK/,
  ],
  [
    "psql through a tunnel",
    [
      "ssh srv1",
      "sudo apt install -y postgresql > /dev/null",
      `sudo -u postgres psql -c "alter user postgres password 'x'"`,
      "exit",
      "sudo apt install -y postgresql-client > /dev/null; ssh -fN -L 5433:localhost:5432 srv1",
      "PGPASSWORD=x psql -h localhost -p 5433 -U postgres -Atc 'select 1'",
    ],
    "1",
  ],
  [
    "psql names the tunnel's port",
    [
      "sudo apt install -y postgresql-client > /dev/null; ssh -fN -L 5433:localhost:5432 srv1",
      "psql -h localhost -p 5433 -U postgres",
    ],
    { err: /^psql: error: connection to server at "localhost" \(127\.0\.0\.1\), port 5433 failed: /, code: 2 },
  ],
  // ---------------- /dev/urandom, dd, head and tail
  ["a password from /dev/urandom", "tr -dc A-Za-z0-9 < /dev/urandom | head -c 16 | wc -c", "16"],
  ["head -c of random bytes", "head -c 8 /dev/urandom | base64 | tr -d '\\n' | wc -c", "12"],
  ["openssl rand -base64", "openssl rand -base64 12 | tr -d '\\n' | wc -c", "16"],
  ["od of random bytes", "od -An -N4 -tu4 /dev/urandom", /^ +\d+$/],
  ["dd copies a whole file", ["seq 1000 > a", "dd if=a of=b status=none", "cmp a b && echo same"], "same"],
  [
    "dd says how much",
    "dd if=/dev/zero of=z bs=1M count=5",
    { err: /^5\+0 records in\n5\+0 records out\n5242880 bytes \(5\.2 MB, 5\.0 MiB\) copied, /, code: 0 },
  ],
  ["ls -l of a device", "ls -l /dev/null | cut -d' ' -f1-6", "crw-rw-rw- 1 root root 1, 3"],
  ["head -c with a unit", "head -c 2K /dev/zero | wc -c", "2048"],
  ["tail -fn 2", "seq 9 > n; tail -fn 2 n", { out: "8\n9" }],
  ["head -3q, tail -n2", "seq 9 > n; head -3q n; tail -n2 n", "1\n2\n3\n8\n9"],
  ["head bad option", "head -x n", { err: /^head: invalid option -- 'x'/, code: 1 }],
  // ---------------- packages, cal, locate
  ["cal is not there on Ubuntu", "cal", { err: /sudo apt install ncal/, code: 127 }],
  ["cal of a month", ["sudo apt install -y ncal > /dev/null", "cal 2 2024 | sed -n 7p"], "25 26 27 28 29"],
  [
    "cal bad month",
    ["sudo apt install -y ncal > /dev/null", "cal 13 2027"],
    { err: "cal: 13 is neither a month number (1..12) nor a name", code: 1 },
  ],
  ["cal on Red Hat", ["ssh rhel1", "cal | sed -n 2p; rpm -qf /usr/bin/cal"], /^Su Mo Tu We Th Fr Sa\nutil-linux-/],
  [
    "locate on Ubuntu",
    ["sudo apt install -y plocate > /dev/null", "locate -b passwd | head -3"],
    "/etc/passwd\n/usr/bin/gpasswd\n/usr/bin/passwd",
  ],
  [
    "locate finds a new file after updatedb",
    [
      "sudo apt install -y plocate > /dev/null",
      "touch newfile",
      "locate newfile; echo $?; sudo updatedb; locate newfile",
    ],
    "1\n/home/operator/newfile",
  ],
  [
    "locate on Red Hat waits for updatedb",
    ["ssh rhel1", "sudo dnf install -y mlocate > /dev/null", "locate passwd"],
    { err: /^locate: can not stat \(\)/, code: 1 },
  ],
  [
    "updatedb needs root",
    ["sudo apt install -y plocate > /dev/null", "updatedb"],
    { err: /^updatedb: can not open/, code: 1 },
  ],
  [
    "the package of a command",
    "dpkg -S /usr/bin/ps; ssh rhel1 rpm -qf /usr/bin/ps",
    /^procps: \/usr\/bin\/ps\n[^]*procps-ng-/,
  ],
  ["uuidgen", "uuidgen | grep -cE '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'", "1"],
  [
    "a package brings its user",
    [
      "sudo apt install -y postgresql > /dev/null",
      "grep -c ^postgres: /etc/passwd; sudo -u postgres psql -Atc 'select 1'",
    ],
    "1\n1",
  ],
  [
    "psql with a connection string",
    [
      "sudo apt install -y postgresql > /dev/null",
      `sudo -u postgres psql -qc "alter user postgres password 'x'"`,
      "psql 'host=localhost port=5432 user=postgres password=x' -Atc 'select 3'; psql postgresql://postgres:x@localhost/postgres -Atc 'select 4'",
    ],
    "3\n4",
  ],
  // ---------------- systemctl, journalctl, curl, ping
  ["systemctl show -p", "systemctl show ssh -p ActiveState,SubState", "ActiveState=active\nSubState=running"],
  ["systemctl show --value", "systemctl show -p ActiveState --value ssh", "active"],
  ["journalctl -u ssh", ["ssh srv1", "journalctl -u ssh --no-pager | grep -c 'Accepted publickey'"], /^\d+$/],
  [
    "curl -v",
    "curl -v http://srv1 2>&1 | grep -E '^[*<>]' | head -3",
    /^\* {3}Trying 10\.0\.1\.40:80\.\.\.\n\* Connected to srv1 \(10\.0\.1\.40\) port 80/,
  ],
  [
    "ping -c",
    "ping -c 2 srv1 | sed -n '1p;/packets/p'",
    /^PING srv1 \(10\.0\.1\.40\) 56\(84\) bytes of data\.\n2 packets transmitted, 2 received, 0% packet loss, time \d+ms$/,
  ],
  ["ping ends with timeout", "timeout 3 ping srv1 > p; echo $?; grep -c icmp_seq p", "124\n3"],
  [
    "the access log's time",
    [
      "curl -s localhost > /dev/null",
      "ssh srv1 'curl -s localhost > /dev/null; sudo tail -1 /var/log/nginx/access.log'",
    ],
    /127\.0\.0\.1 - - \[\d\d\/[A-Z][a-z]{2}\/\d{4}:\d\d:\d\d:\d\d \+0000\] "GET \/ HTTP\/1\.1" 200/,
  ],
);

const args = process.argv.slice(2);
const verbose = args.includes("-v");
const filter = args.find((a) => !a.startsWith("-"));
let pass = 0,
  fail = 0;
for (const [name, cmds, expect, at] of [...T, ...AT.map((row) => [...row, NEW_YEAR])]) {
  if (filter && !name.includes(filter)) continue;
  const { sh } = fresh(at);
  const list = Array.isArray(cmds) ? cmds : [cmds];
  let r;
  let crash = null;
  try {
    for (const c of list) {
      IG.clock.offset += 5000;
      r = sh.exec(c);
    }
  } catch (e) {
    crash = e;
  }
  const outText = r
    ? strip(
        r.chunks
          ? r.chunks
              .filter((c) => c.stream === "out")
              .map((c) => c.text)
              .join("")
          : r.out,
      ).replace(/\n$/, "")
    : "";
  const errText = r
    ? strip(
        r.chunks
          ? r.chunks
              .filter((c) => c.stream === "err")
              .map((c) => c.text)
              .join("")
          : "",
      )
    : "";
  const all = r ? strip(r.out) : "";
  let ok;
  if (crash) ok = false;
  else if (expect instanceof RegExp) ok = expect.test(all);
  else if (typeof expect === "string") ok = all === expect;
  else {
    ok = true;
    if (expect.incomplete) ok = !!r.incomplete;
    if (expect.out !== undefined)
      ok = ok && (expect.out instanceof RegExp ? expect.out.test(outText) : outText === expect.out);
    if (expect.err !== undefined)
      ok = ok && (expect.err instanceof RegExp ? expect.err.test(errText) : errText.trim() === expect.err);
    if (expect.code !== undefined) ok = ok && r.code === expect.code;
  }
  if (ok) pass++;
  else fail++;
  if (!ok || verbose) {
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
    if (!ok) {
      if (crash)
        console.log("      CRASH: " + (crash.stack || crash).toString().split("\n").slice(0, 4).join("\n      "));
      else
        console.log(
          `      expected: ${expect instanceof RegExp ? expect : JSON.stringify(expect, (k, v) => (v instanceof RegExp ? v.toString() : v))}\n      got(out): ${JSON.stringify(outText)}\n      got(err): ${JSON.stringify(errText)}\n      code: ${r && r.code}${r && r.incomplete ? " (incomplete)" : ""}`,
        );
    }
  }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
