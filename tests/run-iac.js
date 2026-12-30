#!/usr/bin/env node
/* Regression tests for the infrastructure-as-code tools: ansible / ansible-playbook / ansible-inventory,
 * terraform, helm, kustomize and kubectl -k. Each case runs in a fresh world: a bastion, two Ubuntu
 * hosts (web1 web2), a RHEL host (rh1), a Kubernetes cluster (namespaces default + shop) and an
 * AWS account. Files are written with FILES before the commands run.
 * Usage: node tests/run-iac.js [filter] [-v] */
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
// the texts of kubectl explain and --help, which the browser fetches
for (const n of ["kube", "oc"])
  ctx.IG.kubeDocs.use(n, JSON.parse(fs.readFileSync(path.join(root, `${n}.json`), "utf8")));
const IG = ctx.IG;
const args = process.argv.slice(2);
const verbose = args.includes("-v");
const filter = args.find((a) => !a.startsWith("-"));
const HOME = "/home/operator";

function fresh(files) {
  IG.clock.offset = 0;
  const w = new IG.World();
  w.bootstrap = true;
  w.addHost("web1", { user: "ubuntu", ip: "10.0.1.81", services: { ssh: "active" } });
  w.addHost("web2", { user: "ubuntu", ip: "10.0.1.82", pkgs: ["nginx"], services: { nginx: "active", ssh: "active" } });
  w.addHost("rh1", { os: "rhel", user: "ec2-user", ip: "10.0.1.83" });
  w.features.add("k8s");
  IG.build.cluster(w, {
    name: "lab",
    server: "https://10.0.0.10:6443",
    ns: "default",
    namespaces: ["default", "shop"],
    nodes: [{ name: "n1" }, { name: "n2" }],
  });
  w.features.add("aws");
  w.aws = new IG.AWS(w, {});
  w.addImage("registry.lab.local/shop/api:2.0", { kind: "app", app: "api", port: 8080 });
  w.addImage("registry.lab.local/shop/api:2.1", { kind: "app", app: "api", port: 8080 });
  IG.build.files(w, files || {});
  w.bootstrap = false;
  const sh = new IG.Shell(w);
  sh.frame.cwd = HOME + "/w";
  w.hosts.bastion.vfs.mkdirp(HOME + "/w", { owner: "operator", group: "operator" });
  return { w, sh };
}
const W = HOME + "/w/";
const INV = { [W + "inv.ini"]: "[web]\nweb[1:2]\n\n[rhel]\nrh1\n\n[web:vars]\nport=8080\n" };
const PLAY = (become, tasks) => `- hosts: web\n  become: ${become}\n  tasks:\n${tasks}`;
const TF_LOCAL = {
  [W + "main.tf"]:
    'resource "local_file" "hello" {\n  filename = "hello.txt"\n  content  = "hi ${var.who}\\n"\n}\n\nvariable "who" {\n  default = "lab"\n}\n\noutput "file" {\n  value = local_file.hello.filename\n}\n',
};
const BASE = {
  [W + "base/kustomization.yaml"]:
    "resources:\n  - d.yaml\nconfigMapGenerator:\n  - name: conf\n    literals:\n      - A=1\n",
  [W + "base/d.yaml"]:
    "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: api\nspec:\n  replicas: 1\n  selector:\n    matchLabels:\n      app: api\n  template:\n    metadata:\n      labels:\n        app: api\n    spec:\n      containers:\n        - name: api\n          image: registry.lab.local/shop/api:2.0\n          envFrom:\n            - configMapRef:\n                name: conf\n",
  [W + "prod/kustomization.yaml"]:
    'namespace: shop\nnamePrefix: prod-\nresources:\n  - ../base\nreplicas:\n  - name: api\n    count: 2\nimages:\n  - name: registry.lab.local/shop/api\n    newTag: "2.1"\npatches:\n  - patch: |-\n      apiVersion: v1\n      kind: ConfigMap\n      metadata:\n        name: conf\n      data:\n        A: "2"\n',
};

// [description, files, commands (only the last is checked unless all: true), expectation, check(w)]
const T = [
  // ---------------- ansible
  [
    "ansible ping all",
    INV,
    ["ansible all -i inv.ini -m ping"],
    /web1 \| SUCCESS[\s\S]*"ping": "pong"[\s\S]*rh1 \| SUCCESS/,
  ],
  [
    "ansible unknown host",
    { [W + "inv.ini"]: "web9\n" },
    ["ansible all -i inv.ini -m ping"],
    { re: /web9 \| UNREACHABLE! => [\s\S]*Could not resolve hostname web9/, code: 4 },
  ],
  [
    "ansible pattern no match",
    INV,
    ["ansible db -i inv.ini -m ping"],
    /Could not match supplied host pattern, ignoring: db[\s\S]*No hosts matched/,
  ],
  ["ansible command", INV, ["ansible web1 -i inv.ini -a hostname"], /^web1 \| CHANGED \| rc=0 >>\nweb1$/],
  [
    "ansible command fails",
    INV,
    ["ansible web1 -i inv.ini -a 'ls /nope'"],
    { re: /web1 \| FAILED \| rc=2 >>[\s\S]*No such file or directory[\s\S]*non-zero return code/, code: 2 },
  ],
  [
    "ansible no args to command",
    INV,
    ["ansible web -i inv.ini"],
    { re: /No argument passed to command module/, code: 1 },
  ],
  [
    "ansible bad module",
    INV,
    ["ansible web -i inv.ini -m nginxx"],
    { re: /couldn't resolve module\/action 'nginxx'/, code: 1 },
  ],
  [
    "apt needs become",
    INV,
    ["ansible web1 -i inv.ini -m apt -a name=nginx"],
    { re: /web1 \| FAILED! =>[\s\S]*Could not open lock file/, code: 2 },
  ],
  [
    "apt with -b installs",
    INV,
    ["ansible web1 -i inv.ini -b -m apt -a name=nginx"],
    /web1 \| CHANGED/,
    (w) => w.hosts.web1.pkgs.has("nginx"),
  ],
  ["apt on rhel", INV, ["ansible rh1 -i inv.ini -b -m apt -a name=nginx"], /Could not import python modules: apt/],
  [
    "dnf on rhel",
    INV,
    ["ansible rh1 -i inv.ini -b -m dnf -a name=httpd"],
    /rh1 \| CHANGED/,
    (w) => w.hosts.rh1.pkgs.has("httpd"),
  ],
  [
    "apt unknown package",
    INV,
    ["ansible web1 -i inv.ini -b -m apt -a name=nosuchpkg"],
    /No package matching 'nosuchpkg' is available/,
  ],
  [
    "service start needs root",
    INV,
    ["ansible web2 -i inv.ini -m service -a 'name=nginx state=restarted'"],
    /Interactive authentication required/,
  ],
  [
    "copy content + check",
    INV,
    ["ansible web1 -i inv.ini -b -m copy -a 'content=hello dest=/etc/motd' --check"],
    /web1 \| CHANGED/,
    (w) => w.hosts.web1.vfs.read("/etc/motd") !== "hello",
  ],
  [
    "copy content",
    INV,
    ["ansible web1 -i inv.ini -b -m copy -a 'content=hello dest=/etc/motd mode=0640'"],
    /CHANGED/,
    (w) =>
      w.hosts.web1.vfs.read("/etc/motd") === "hello" && (w.hosts.web1.vfs.node("/etc/motd").mode & 0o777) === 0o640,
  ],
  [
    "copy without become",
    INV,
    ["ansible web1 -i inv.ini -m copy -a 'content=x dest=/etc/motd'"],
    /Destination \/etc not writable/,
  ],
  [
    "inventory graph",
    INV,
    ["ansible-inventory -i inv.ini --graph"],
    "@all:\n  |--@ungrouped:\n  |--@web:\n  |  |--web1\n  |  |--web2\n  |--@rhel:\n  |  |--rh1",
  ],
  ["inventory host vars", INV, ["ansible-inventory -i inv.ini --host web2"], /"port": 8080/],
  [
    "inventory yaml",
    { [W + "inv.yml"]: "all:\n  children:\n    db:\n      hosts:\n        web1:\n          role: primary\n" },
    ["ansible-inventory -i inv.yml --host web1"],
    /"role": "primary"/,
  ],
  [
    "playbook ok + idempotent",
    Object.assign(
      {
        [W + "p.yml"]: PLAY(
          "true",
          "    - apt:\n        name: nginx\n    - service:\n        name: nginx\n        state: started\n        enabled: true\n",
        ),
      },
      INV,
    ),
    ["ansible-playbook -i inv.ini p.yml", "ansible-playbook -i inv.ini p.yml"],
    /web1 +: ok=3 +changed=0 +unreachable=0 +failed=0/,
  ],
  [
    "playbook first run changes",
    Object.assign({ [W + "p.yml"]: PLAY("true", "    - apt:\n        name: nginx\n") }, INV),
    ["ansible-playbook -i inv.ini p.yml"],
    /web1 +: ok=2 +changed=1[\s\S]*web2 +: ok=2 +changed=0/,
  ],
  [
    "playbook failure stops host",
    Object.assign(
      {
        [W + "p.yml"]: PLAY(
          "false",
          "    - name: pkg\n      apt:\n        name: nginx\n    - name: after\n      debug:\n        msg: hi\n",
        ),
      },
      INV,
    ),
    ["ansible-playbook -i inv.ini p.yml"],
    {
      re: /fatal: \[web1\]: FAILED![\s\S]*TASK \[after\][\s\S]*ok: \[web2\] => \{\n    "msg": "hi"\n\}[\s\S]*web1 +: ok=1 +changed=0 +unreachable=0 +failed=1/,
      code: 2,
    },
  ],
  [
    "playbook when + loop + register",
    Object.assign(
      {
        [W + "p.yml"]: PLAY(
          "true",
          "    - command: echo {{ item }}\n      loop: [a, b]\n      register: out\n    - debug:\n        msg: \"{{ out.results | length }} {{ port }}\"\n      when: ansible_os_family == 'Debian' and out is changed\n",
        ),
      },
      INV,
    ),
    ["ansible-playbook -i inv.ini p.yml -l web1"],
    /changed: \[web1\] => \(item=a\)\nchanged: \[web1\] => \(item=b\)[\s\S]*"msg": "2 8080"/,
  ],
  [
    "playbook handler only on change",
    Object.assign(
      {
        [W + "p.yml"]: PLAY(
          "true",
          "    - copy:\n        content: x\n        dest: /tmp/x\n      notify: h\n  handlers:\n    - name: h\n      debug:\n        msg: handled\n",
        ),
      },
      INV,
    ),
    ["ansible-playbook -i inv.ini p.yml", "ansible-playbook -i inv.ini p.yml"],
    (o) => !/RUNNING HANDLER/.test(o) && /changed=0/.test(o),
  ],
  [
    "playbook template + diff",
    Object.assign(
      {
        [W + "p.yml"]: PLAY("true", "    - template:\n        src: t.j2\n        dest: /etc/motd\n"),
        [W + "templates/t.j2"]:
          "{% for h in groups['web'] %}{{ h }}{% if not loop.last %},{% endif %}{% endfor %} on {{ inventory_hostname | upper }}\n",
      },
      INV,
    ),
    ["ansible-playbook -i inv.ini p.yml --diff -l web2"],
    /\+\+\+ after: \/etc\/motd[\s\S]*\+web1,web2 on WEB2/,
  ],
  [
    "playbook undefined variable",
    Object.assign({ [W + "p.yml"]: PLAY("true", '    - debug:\n        msg: "{{ nope }}"\n') }, INV),
    ["ansible-playbook -i inv.ini p.yml"],
    { re: /undefined variable[\s\S]*'nope' is undefined/, code: 2 },
  ],
  [
    "playbook unknown module",
    Object.assign({ [W + "p.yml"]: PLAY("true", "    - aptt:\n        name: x\n") }, INV),
    ["ansible-playbook -i inv.ini p.yml"],
    { re: /^ERROR! couldn't resolve module\/action 'aptt'/, code: 4 },
  ],
  [
    "playbook two modules",
    Object.assign(
      { [W + "p.yml"]: PLAY("true", "    - apt:\n        name: x\n      service:\n        name: x\n") },
      INV,
    ),
    ["ansible-playbook -i inv.ini p.yml"],
    { re: /conflicting action statements: apt, service/, code: 4 },
  ],
  [
    "playbook missing hosts",
    { [W + "p.yml"]: "- tasks: []\n" },
    ["ansible-playbook p.yml"],
    { re: /the field 'hosts' is required/, code: 4 },
  ],
  [
    "playbook not found",
    {},
    ["ansible-playbook nope.yml"],
    { re: /the playbook: nope.yml could not be found/, code: 1 },
  ],
  [
    "playbook syntax-check",
    Object.assign({ [W + "p.yml"]: PLAY("true", "    - ping:\n") }, INV),
    ["ansible-playbook -i inv.ini p.yml --syntax-check"],
    /playbook: p.yml/,
  ],
  ["ansible-doc", {}, ["ansible-doc apt"], /ANSIBLE.BUILTIN.APT/],
  // ---------------- terraform
  [
    "terraform needs init",
    TF_LOCAL,
    ["terraform plan"],
    { re: /Inconsistent dependency lock file[\s\S]*terraform init/, code: 1 },
  ],
  [
    "terraform init",
    TF_LOCAL,
    ["terraform init"],
    /Installed hashicorp\/local v[\d.]+ \(signed by HashiCorp\)[\s\S]*successfully initialized/,
    (w) => w.hosts.bastion.vfs.isFile(W + ".terraform.lock.hcl"),
  ],
  [
    "terraform plan create",
    TF_LOCAL,
    ["terraform init", "terraform plan"],
    /\+ resource "local_file" "hello" \{\n {6}\+ content += <<-EOT\n {10}hi lab\n {8}EOT[\s\S]*Plan: 1 to add, 0 to change, 0 to destroy\./,
  ],
  [
    "terraform apply needs yes",
    TF_LOCAL,
    ["terraform init", "terraform apply"],
    { re: /Enter a value: \n\nApply cancelled\./, code: 1 },
  ],
  [
    "terraform apply + output",
    TF_LOCAL,
    ["terraform init", "terraform apply -auto-approve -var who=you", "terraform output -raw file"],
    "hello.txt",
    (w) => w.hosts.bastion.vfs.read(W + "hello.txt") === "hi you\n",
  ],
  [
    "terraform no changes",
    TF_LOCAL,
    ["terraform init", "terraform apply -auto-approve", "terraform plan"],
    /No changes\. Your infrastructure matches the configuration\./,
  ],
  [
    "terraform drift: deleted file",
    TF_LOCAL,
    ["terraform init", "terraform apply -auto-approve", "rm hello.txt", "terraform plan"],
    /# local_file.hello has been deleted[\s\S]*Plan: 1 to add/,
  ],
  [
    "terraform content change replaces",
    TF_LOCAL,
    ["terraform init", "terraform apply -auto-approve", "terraform plan -var who=x"],
    /must be replaced[\s\S]*# forces replacement[\s\S]*Plan: 1 to add, 0 to change, 1 to destroy/,
  ],
  [
    "terraform destroy",
    TF_LOCAL,
    ["terraform init", "terraform apply -auto-approve", "echo yes | terraform destroy", "terraform state list"],
    "",
    (w) => !w.hosts.bastion.vfs.exists(W + "hello.txt"),
  ],
  [
    "terraform undeclared var",
    TF_LOCAL,
    ["terraform init", "terraform plan -var nope=1"],
    /Value for undeclared variable/,
  ],
  [
    "terraform syntax error",
    { [W + "main.tf"]: 'resource "local_file" "x" {\n  filename = "a"\n' },
    ["terraform validate"],
    { re: /Unclosed configuration block/, code: 1 },
  ],
  [
    "terraform unknown argument",
    { [W + "main.tf"]: 'resource "local_file" "x" {\n  filename = "a"\n  colour = "b"\n}\n' },
    ["terraform init", "terraform validate"],
    /Unsupported argument[\s\S]*"colour"/,
  ],
  [
    "terraform undeclared resource",
    { [W + "main.tf"]: 'output "x" {\n  value = aws_instance.web.id\n}\n' },
    ["terraform validate"],
    /Reference to undeclared resource/,
  ],
  [
    "terraform aws sg drift",
    {
      [W + "main.tf"]:
        'resource "aws_security_group" "w" {\n  name = "w"\n  ingress {\n    from_port   = 80\n    to_port     = 80\n    protocol    = "tcp"\n    cidr_blocks = ["0.0.0.0/0"]\n  }\n}\n',
    },
    [
      "terraform init",
      "terraform apply -auto-approve",
      "aws ec2 authorize-security-group-ingress --group-id $(terraform state show aws_security_group.w | awk '$1==\"id\"{print $3}' | tr -d '\"') --protocol tcp --port 22 --cidr 0.0.0.0/0",
      "terraform plan",
    ],
    /# aws_security_group.w has changed[\s\S]*will be updated in-place[\s\S]*Plan: 0 to add, 1 to change, 0 to destroy/,
  ],
  [
    "terraform s3 bucket + pab",
    {
      [W + "main.tf"]:
        'resource "aws_s3_bucket" "b" {\n  bucket = "my-lab-bucket"\n}\nresource "aws_s3_bucket_public_access_block" "b" {\n  bucket            = aws_s3_bucket.b.id\n  block_public_acls = true\n}\n',
    },
    ["terraform init", "terraform apply -auto-approve"],
    /Apply complete! Resources: 2 added/,
    (w) => w.aws.buckets["my-lab-bucket"].pab.BlockPublicAcls === true,
  ],
  [
    "terraform fmt",
    { [W + "main.tf"]: 'resource "local_file" "x" {\nfilename="a"\n    content = "b"\n}\n' },
    ["terraform fmt", "cat main.tf"],
    'resource "local_file" "x" {\n  filename = "a"\n  content  = "b"\n}',
  ],
  [
    "terraform fmt -check",
    { [W + "main.tf"]: 'resource "local_file" "x" {\nfilename="a"\n}\n' },
    ["terraform fmt -check"],
    { out: "main.tf", code: 3 },
  ],
  // ---------------- helm
  [
    "helm repo add bad",
    {},
    ["helm repo add x https://nope.example"],
    /not a valid chart repository or cannot be reached/,
  ],
  [
    "helm install + list",
    {},
    ["helm repo add lab https://charts.lab.local", "helm install shop lab/web -n shop", "helm list -n shop"],
    /shop +shop +1 +.* deployed +web-1\.3\.0 +1\.27/,
  ],
  [
    "helm install twice",
    {},
    ["helm repo add lab https://charts.lab.local", "helm install shop lab/web", "helm install shop lab/web"],
    { re: /cannot re-use a name that is still in use/, code: 1 },
  ],
  [
    "helm install missing ns",
    {},
    ["helm repo add lab https://charts.lab.local", "helm install shop lab/web -n nope"],
    /namespaces "nope" not found/,
  ],
  [
    "helm create-namespace",
    {},
    [
      "helm repo add lab https://charts.lab.local",
      "helm install shop lab/web -n new --create-namespace",
      "kubectl get deploy -n new",
    ],
    /shop-web/,
  ],
  [
    "helm upgrade --set + values",
    {},
    [
      "helm repo add lab https://charts.lab.local",
      "helm install shop lab/web --version 1.2.0",
      "helm upgrade shop lab/web --reuse-values --set replicaCount=3",
      "helm get values shop",
    ],
    "USER-SUPPLIED VALUES:\nreplicaCount: 3",
    (w) => w.clusters.lab.get("Deployment", "default", "shop-web").spec.replicas === 3,
  ],
  [
    "helm rollback",
    {},
    [
      "helm repo add lab https://charts.lab.local",
      "helm install shop lab/web --version 1.2.0",
      "helm upgrade shop lab/web",
      "helm rollback shop 1",
      "helm history shop",
    ],
    /1 .* superseded +web-1\.2\.0[\s\S]*2 .* superseded +web-1\.3\.0[\s\S]*3 .* deployed +web-1\.2\.0 .*Rollback to 1/,
  ],
  [
    "helm uninstall removes objects",
    {},
    [
      "helm repo add lab https://charts.lab.local",
      "helm install shop lab/web",
      "helm uninstall shop",
      "kubectl get deploy shop-web",
    ],
    /NotFound/,
  ],
  [
    "helm template local chart",
    {},
    ["helm create demo", "helm template r ./demo --set replicaCount=4 | grep -E 'replicas|image:'"],
    '  replicas: 4\n          image: "nginx:1.27"',
  ],
  [
    "helm template bad value syntax",
    {},
    [
      "helm create demo",
      "sed -i 's/.Values.replicaCount }}/.Values.replicaCount | nope }}/' demo/templates/deployment.yaml",
      "helm template ./demo",
    ],
    /function "nope" not defined/,
  ],
  ["helm lint", {}, ["helm create demo", "helm lint demo"], /1 chart\(s\) linted, 0 chart\(s\) failed/],
  [
    "helm --atomic rolls back",
    {},
    [
      "helm repo add lab https://charts.lab.local",
      "helm install shop lab/web",
      "helm upgrade shop lab/web --set image.tag=9.9 --atomic",
      "helm history shop",
    ],
    /Upgrade "shop" failed[\s\S]*Rollback to 1/,
  ],
  // ---------------- kustomize
  [
    "kustomize build",
    BASE,
    ["kustomize build prod"],
    /^apiVersion: v1\ndata:\n  A: "2"\nkind: ConfigMap\nmetadata:\n  name: (prod-conf-\w{10})\n  namespace: shop\n---\n[\s\S]*name: prod-api\n  namespace: shop[\s\S]*replicas: 2[\s\S]*configMapRef:\n +name: \1\n +image: registry.lab.local\/shop\/api:2.1\n/,
  ],
  ["kustomize missing file", {}, ["kustomize build ."], /unable to find one of 'kustomization.yaml'/],
  [
    "kustomize bad field",
    { [W + "k/kustomization.yaml"]: "resource:\n  - a.yaml\n" },
    ["kustomize build k"],
    /unknown field "resource"/,
  ],
  ["kubectl apply -k", BASE, ["kubectl apply -k prod", "kubectl get deploy -n shop"], /prod-api/],
  [
    "kubectl delete -k",
    BASE,
    ["kubectl apply -k prod", "kubectl delete -k prod", "kubectl get deploy -n shop"],
    /No resources found/,
  ],
  ["kubectl -f and -k", BASE, ["kubectl apply -k prod -f x.yaml"], /only one of -f or -k/],
  [
    "kustomize edit set image",
    BASE,
    ["cd prod", "kustomize edit set image registry.lab.local/shop/api:2.0", "kustomize build . | grep image:"],
    /api:2\.0$/,
  ],
];

let pass = 0,
  fail = 0;
for (const [name, files, cmds, want, check] of T) {
  if (filter && !name.includes(filter)) continue;
  const { w, sh } = fresh(files);
  let r;
  for (const c of cmds) r = sh.exec(c);
  const out = r.chunks
    .map((c) => c.text)
    .join("")
    .replace(/\x1b\[[\d;]*m(\x1b\[K)?/g, "")
    .replace(/\n$/, "");
  let ok;
  if (typeof want === "function") ok = want(out);
  else if (want instanceof RegExp) ok = want.test(out);
  else if (typeof want === "string") ok = out === want;
  else
    ok =
      (!want.re || want.re.test(out)) &&
      (want.out === undefined || out === want.out) &&
      (want.code === undefined || r.code === want.code);
  if (ok && check) ok = !!check(w);
  if (ok) pass++;
  else fail++;
  if (!ok || verbose)
    console.log(
      `${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n      code ${r.code}\n      ${out.split("\n").slice(0, 30).join("\n      ")}`}`,
    );
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
