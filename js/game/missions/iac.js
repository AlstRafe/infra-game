/* Infrastructure as code: Ansible (basics-10), Terraform (aws-04), Helm (k8s-08), Kustomize (k8s-09). */
(function (IG) {
  "use strict";
  const HOME = "/home/operator";
  const U = IG.util;

  /* ================================================================ Ansible */
  const WEB = ["web-21", "web-22", "web-23"];
  const AN = HOME + "/ansible";
  const PLAYBOOK = `- name: Web servers
  hosts: web
  become: false
  vars:
    site_version: v2
  tasks:
    - name: Install nginx
      ansible.builtin.apt:
        name: nginx
        state: present

    - name: Put the shop page
      ansible.builtin.template:
        src: index.html.j2
        dest: /var/www/html/index.html
        mode: "0644"
      notify: Reload nginx

    - name: Start nginx now and at boot
      ansible.builtin.service:
        name: nginx
        state: started
        enabled: true

  handlers:
    - name: Reload nginx
      ansible.builtin.service:
        name: nginx
        state: reloaded
`;
  const lastRun = (w) => (w.ansibleRuns || []).filter((r) => !r.check && /site\.yml$/.test(r.file)).slice(-1)[0];
  const allWeb = (r) => !!r && WEB.every((h) => r.stats[h] && !r.stats[h].failed && !r.stats[h].unreachable);
  const webOk = (w) =>
    WEB.every((n) => {
      const h = w.hosts[n];
      const page = h.vfs.read("/var/www/html/index.html") || "";
      return (
        h.pkgs.has("nginx") && h.svcState("nginx") === "active" && h.enabled.nginx !== false && /Lab Shop v2/.test(page)
      );
    });

  IG.registerMission({
    id: "basics-10",
    track: "basics",
    order: 10,
    difficulty: 2,
    par: 600,
    xp: 220,
    title: "Ansible で 3 台をそろえる",
    summary: "インベントリとプレイブックを直し、3 台の Web サーバーを同じ状態にする",
    story: [
      "Web サーバー web-21〜23 は、手作業で設定してきたせいで 3 台ともばらばらです。nginx が入っていない台も、止まっている台もあります。",
      "前任者が ~/ansible に Ansible のインベントリとプレイブックを用意しましたが、まだ一度も最後まで流れていません。",
      "直して 3 台を同じ状態にそろえ、もう一度流しても何も変わらない（冪等）ことまで確かめてください。",
    ],
    cwd: AN,
    setup(w, B) {
      w.addHost("web-21", {
        user: "ubuntu",
        ip: "10.0.1.71",
        pkgs: ["nginx"],
        services: { nginx: "active", ssh: "active" },
      });
      w.addHost("web-22", {
        user: "ubuntu",
        ip: "10.0.1.72",
        pkgs: ["nginx"],
        services: { nginx: "inactive", ssh: "active" },
      });
      w.addHost("web-23", { user: "ubuntu", ip: "10.0.1.73", services: { ssh: "active" } });
      w.hosts["web-21"].installNginxFiles && w.hosts["web-21"].installNginxFiles();
      w.hosts["web-22"].installNginxFiles && w.hosts["web-22"].installNginxFiles();
      w.hosts["web-22"].enabled.nginx = false;
      w.hosts["web-21"].vfs.write("/var/www/html/index.html", "<h1>Lab Shop v1</h1>\n", { mkdirs: true });
      w.hosts["web-22"].vfs.write("/var/www/html/index.html", "<h1>Welcome to nginx!</h1>\n", { mkdirs: true });
      B.files(w, {
        [AN + "/inventory.ini"]: "[web]\nweb-21\nweb-22\nweb-32\n",
        [AN + "/site.yml"]: PLAYBOOK,
        [AN + "/templates/index.html.j2"]:
          "<!doctype html>\n<title>Lab Shop</title>\n<h1>Lab Shop {{ site_version }}</h1>\n<p>served by {{ inventory_hostname }}</p>\n",
        [AN + "/README.md"]: IG.t(
          "# Web サーバーの構成\n\n- 対象: web-21, web-22, web-23（ログインユーザーは ubuntu、sudo 可）\n- 試す: ansible all -i inventory.ini -m ping\n- 流す: ansible-playbook -i inventory.ini site.yml\n- 変更内容だけ見る: --check --diff\n",
        ),
      });
    },
    objectives: [
      {
        title: "3 台に届くことを確かめる",
        detail: "ansible の ping モジュールで web-21〜23 の 3 台すべてから pong を受け取る",
        hints: [
          "`ansible all -i inventory.ini -m ping`。UNREACHABLE の台は、名前が合っているか見てみましょう。",
          "inventory.ini の web-32 は web-23 の打ち間違いです。`sed -i 's/web-32/web-23/' inventory.ini` のあと、もう一度 ping。",
        ],
        check: (w) =>
          (w.ansibleAdhoc || []).some((r) => r.mod === "ping" && r.code === 0 && WEB.every((h) => r.hosts.includes(h))),
      },
      {
        title: "プレイブックを最後まで通す",
        detail: "site.yml を 3 台に流し、failed も unreachable も 0 で終える",
        hints: [
          "`ansible-playbook -i inventory.ini site.yml` を流し、どのタスクがなぜ失敗したかを読みます。",
          "パッケージやサービスの操作には root 権限が要ります。site.yml の `become: false` を `become: true` に（`sed -i 's/become: false/become: true/' site.yml`）。",
        ],
        check: (w) => (w.ansibleRuns || []).some((r) => !r.check && /site\.yml$/.test(r.file) && allWeb(r)),
      },
      {
        title: "3 台とも同じ状態にする",
        detail: "3 台とも nginx が入って動き、起動時にも立ち上がり、同じ v2 のページを返す",
        hints: [
          "プレイブックが最後まで通れば、3 台とも同じになります。`curl http://web-22/` で確かめられます。",
          "`ansible web -i inventory.ini -a 'systemctl is-enabled nginx'` で 3 台まとめて確認できます。",
        ],
        check: (w) => webOk(w),
      },
      {
        title: "もう一度流して何も変わらないことを確かめる",
        detail: "同じプレイブックをもう一度流し、3 台とも changed=0 になる（冪等性）",
        hints: [
          "Ansible のモジュールは「あるべき状態」を書くので、2 回目は何も変えません。",
          "もう一度 `ansible-playbook -i inventory.ini site.yml`。PLAY RECAP の changed=0 を見ます。",
        ],
        check: (w) => {
          const r = lastRun(w);
          return allWeb(r) && WEB.every((h) => r.stats[h].changed === 0) && webOk(w);
        },
      },
    ],
    solution: [
      "ansible all -i inventory.ini -m ping",
      "sed -i 's/web-32/web-23/' inventory.ini",
      "ansible all -i inventory.ini -m ping",
      "ansible-playbook -i inventory.ini site.yml",
      "sed -i 's/become: false/become: true/' site.yml",
      "ansible-playbook -i inventory.ini site.yml --check --diff",
      "ansible-playbook -i inventory.ini site.yml",
      "curl -s http://web-22/",
      "ansible-playbook -i inventory.ini site.yml",
    ],
    debrief: {
      points: [
        "インベントリは「どの台に」、プレイブックは「どうあるべきか」。台数が増えても手順は同じで、打ち間違いや手順の抜けが起きにくい。",
        "apt や service は root 権限が要る。ログインは一般ユーザーのまま、become: true で sudo して実行する。",
        "モジュールはあるべき状態を書くので、2 回目は changed=0 になる（冪等性）。--check --diff で、流す前に変わる所だけを見られる。",
        "handler（notify）は、変更があったときだけ最後に 1 回動く。ページを書き換えたときだけ nginx を reload する、という書き方ができる。",
      ],
      commands: [
        ["ansible all -i inv -m ping", "全台に届くか"],
        ["ansible web -i inv -a 'cmd'", "全台で同じコマンド"],
        ["ansible-playbook -i inv site.yml --check --diff", "流す前に差分を見る"],
        ["ansible-playbook -i inv site.yml", "あるべき状態にそろえる"],
        ["ansible-inventory -i inv --graph", "グループと台の一覧"],
      ],
    },
  });

  /* ================================================================ Terraform */
  const TF = HOME + "/infra";
  const MAIN_TF = `terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
}

provider "aws" {
  region = "ap-northeast-1"
}

variable "env" {
  type    = string
  default = "prod"
}

resource "aws_s3_bucket" "assets" {
  bucket = "corelab-\${var.env}-assets"
  tags   = { Env = var.env }
}

resource "aws_s3_bucket_public_access_block" "assets" {
  bucket                  = aws_s3_bucket.assets.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_security_group" "web" {
  name        = "corelab-\${var.env}-web"
  description = "web servers"

  ingress {
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  ingress {
    from_port   = 22
    to_port     = 22
    protocol    = "tcp"
    cidr_blocks = ["198.51.100.0/24"]
  }
}

resource "aws_instance" "web" {
  ami                    = "ami-0d52744d6551d851e"
  instance_type          = "t3.micro"
  vpc_security_group_ids = [aws_security_group.web.id]
  tags                   = { Name = "corelab-\${var.env}-web" }
}
`;
  const OUT_TF = `output "web_public_ip" {
  value = aws_instance.web.public_ip
}

output "assets_bucket" {
  value = aws_s3_bucket.assets.bucket
}
`;
  const tfSg = (w) => Object.values(w.aws.sgs).find((s) => s.name === "corelab-prod-web");
  const tfInst = (w) => w.aws.instances.find((i) => i.name === "corelab-prod-web" && i.state !== "terminated");
  const tfFixed = (w) => {
    const sg = tfSg(w);
    const b = w.aws.buckets["corelab-prod-assets"];
    const i = tfInst(w);
    return (
      !!sg &&
      !!b &&
      !!i &&
      !sg.ingress.some((r) => r.from <= 22 && r.to >= 22 && r.cidrs.includes("0.0.0.0/0")) &&
      sg.ingress.some((r) => r.from === 443) &&
      Object.values(b.pab).every(Boolean) &&
      i.type === "t3.small" &&
      /instance_type\s*=\s*"t3\.small"/.test(w.hosts.bastion.vfs.read(TF + "/main.tf") || "")
    );
  };

  IG.registerMission({
    id: "aws-04",
    track: "aws",
    order: 4,
    difficulty: 2,
    par: 540,
    xp: 220,
    title: "Terraform で手作業の変更を戻せ",
    summary: "コンソールで直接いじられた設定を plan で見つけ、コードどおりに戻す",
    story: [
      "本番の Web サーバー一式（S3・セキュリティグループ・EC2）は ~/infra の Terraform で管理しています。",
      "ところが昨夜の障害対応で、誰かがコンソールから直接設定を変えたようです。コードと実物がずれたままでは、次の apply で何が起きるか読めません。",
      "ずれを見つけてコードどおりに戻し、ついでにチケットの「web を t3.small に上げる」もコードで反映してください。",
    ],
    cwd: TF,
    setup(w, B) {
      w.features.add("aws");
      w.aws = new IG.AWS(w, {});
      B.files(w, {
        [TF + "/main.tf"]: MAIN_TF,
        [TF + "/outputs.tf"]: OUT_TF,
        [TF + "/TICKET.txt"]: IG.t(
          "チケット INFRA-212\n- web（corelab-prod-web）を t3.micro から t3.small に上げる\n- 変更は必ず Terraform のコードで行う（コンソールで直接変えない）\n",
        ),
      });
      // what was applied before (the state file kept with the code), then hand-made changes
      const r = B.sh(w, "terraform init && terraform apply -auto-approve", TF);
      if (r.code) throw new Error("aws-04 setup: " + r.out);
      const b = w.hosts.bastion;
      b.vfs.remove(TF + "/.terraform", true);
      for (const f of [TF + "/terraform.tfstate.backup"]) if (b.vfs.exists(f)) b.vfs.remove(f);
      const sg = tfSg(w);
      sg.ingress.push({ proto: "tcp", from: 22, to: 22, cidrs: ["0.0.0.0/0"], description: "" });
      w.aws.buckets["corelab-prod-assets"].pab = {
        BlockPublicAcls: false,
        BlockPublicPolicy: false,
        IgnorePublicAcls: false,
        RestrictPublicBuckets: false,
      };
      w.tfSawDrift = false;
      w.tfLast = null;
    },
    objectives: [
      {
        title: "作業ディレクトリを準備する",
        detail: "~/infra で Terraform のプロバイダを用意する",
        hints: ["新しい踏み台では、まずプロバイダを取ってくる必要があります。", "`terraform init`"],
        check: (w) => w.hosts.bastion.vfs.isDir(TF + "/.terraform/providers"),
      },
      {
        title: "手作業の変更を見つける",
        detail: "コードと実物のずれ（Terraform の外で変えられたもの）を表示させる",
        hints: [
          "`terraform plan` は、実物を読み直して（refresh）コードと比べます。",
          "「Objects have changed outside of Terraform」の欄に、コンソールで変えられた所が出ます。SSH の 0.0.0.0/0 と、S3 のパブリックアクセスブロックです。",
        ],
        check: (w) => !!w.tfSawDrift,
      },
      {
        title: "コードどおりに戻し、t3.small に上げる",
        detail:
          "SSH の全開放とパブリックアクセスブロックの無効化を元に戻し、web を t3.small にする（コードを直して apply）",
        hints: [
          "手作業の変更はコードに無いので、apply すればコードの状態に戻ります。t3.small はコードを直してから。",
          "`sed -i 's/t3.micro/t3.small/' main.tf` → `terraform apply -auto-approve`",
        ],
        check: (w) => tfFixed(w),
      },
      {
        title: "差分がゼロになったことを確かめる",
        detail: "最後に terraform plan を実行し、No changes になる",
        hints: ["apply のあとにもう一度 `terraform plan`。「No changes.」が出れば、コードと実物が一致しています。"],
        check: (w) => !!w.tfLast && w.tfLast.verb === "plan" && w.tfLast.none && tfFixed(w),
      },
    ],
    solution: [
      "terraform init",
      "terraform plan",
      "sed -i 's/t3.micro/t3.small/' main.tf",
      "terraform apply -auto-approve",
      "terraform plan",
    ],
    debrief: {
      points: [
        "terraform plan は毎回実物を読み直す（refresh）。コンソールでの手作業は「Objects have changed outside of Terraform」として見える。",
        "コードに無い変更は、次の apply で消される。残したい変更なら、先にコードへ書く。",
        "terraform.tfstate は「Terraform が作った物の台帳」。消したり手で書き換えたりしない。チームではリモートの置き場所（S3 など）にロック付きで置く。",
        "apply の前に plan を読み、「何が作られ・変わり・消えるか」の数を確かめる。-out で保存した plan を apply すれば、読んだとおりの変更だけが行われる。",
      ],
      commands: [
        ["terraform init", "プロバイダを用意"],
        ["terraform plan", "差分とずれを見る"],
        ["terraform apply", "差分を反映（-auto-approve で確認なし）"],
        ["terraform state list", "管理している物の一覧"],
        ["terraform output", "出力値（IP など）"],
        ["terraform fmt", "書式をそろえる"],
      ],
    },
  });

  /* ================================================================ Helm */
  const SHOP = HOME + "/shop";
  function shopCluster(w, B, namespaces) {
    w.features.add("k8s");
    return B.cluster(w, {
      name: "training-cluster",
      server: "https://10.0.0.10:6443",
      ns: namespaces[0],
      namespaces,
      nodes: [{ name: "cp-1", role: "control-plane" }, { name: "worker-1" }, { name: "worker-2" }],
    });
  }
  const helmRev = (w) => {
    const cl = w.clusters["training-cluster"];
    return IG.helm.current(cl, "shop", "shop");
  };

  IG.registerMission({
    id: "k8s-08",
    track: "k8s",
    order: 8,
    difficulty: 2,
    par: 480,
    xp: 200,
    title: "Helm のリリースを巻き戻せ",
    summary: "失敗したアップグレードを helm rollback で戻し、正しい値で上げ直す",
    story: [
      "ショップの Web（Helm リリース shop、Namespace shop）を、さっき同僚がチャート 1.3.0 に上げました。直後から Pod が起動しなくなっています。",
      "まず直前の状態に巻き戻してサイトを戻し、それから ~/shop/values-prod.yaml の値で 1.3.0 に上げ直してください。",
    ],
    cwd: SHOP,
    setup(w, B) {
      shopCluster(w, B, ["shop"]);
      B.files(w, {
        [SHOP + "/values-prod.yaml"]:
          '# production values for the shop release (chart lab/web)\nreplicaCount: 3\nimage:\n  tag: "1.27"\n',
        [SHOP + "/NOTE.txt"]: IG.t(
          "shop リリースのメモ\n- チャート: lab/web（helm repo add lab https://charts.lab.local 済み）\n- 本番の値: values-prod.yaml（3 台、nginx 1.27）\n- 昨日まで: チャート 1.2.0・2 台\n",
        ),
      });
      const steps = [
        "helm repo add lab https://charts.lab.local",
        "helm install shop lab/web --version 1.2.0 -n shop --set replicaCount=2",
        "helm upgrade shop lab/web --version 1.3.0 -n shop --reuse-values --set image.tag=1.72",
      ];
      for (const s of steps) {
        const r = B.sh(w, s, SHOP);
        if (r.code) throw new Error("k8s-08 setup: " + s + "\n" + r.out);
      }
      const revs = IG.helm.revisions(w.clusters["training-cluster"], "shop", "shop");
      revs[0].updated -= 86400e3;
      revs[1].updated -= 900e3;
    },
    objectives: [
      {
        title: "リリースの履歴を見る",
        detail: "shop リリースのリビジョンの一覧を表示する",
        hints: ["Helm はリリースのリビジョンを全部覚えています。", "`helm history shop -n shop`"],
        check: (w, c) => c.ran(/\bhelm\s+(history|hist)\b.*\bshop\b/),
      },
      {
        title: "直前のリビジョンに巻き戻す",
        detail: "helm rollback でリビジョン 1 に戻し、2 台とも Ready にする",
        hints: [
          "`kubectl get pods -n shop` で ImagePullBackOff を確認。`helm get values shop -n shop` で image.tag=1.72 が見えます（1.27 の打ち間違い）。",
          "`helm rollback shop 1 -n shop`",
        ],
        check: (w) =>
          IG.helm
            .revisions(w.clusters["training-cluster"], "shop", "shop")
            .some((r) => r.description === "Rollback to 1"),
      },
      {
        title: "正しい値で 1.3.0 に上げ直す",
        detail: "values-prod.yaml を使ってチャート 1.3.0 に上げ、3 台すべて Ready にする",
        hints: [
          "`helm upgrade` に `-f values-prod.yaml` を付けると、その値が使われます。",
          "`helm upgrade shop lab/web --version 1.3.0 -n shop -f values-prod.yaml` → `kubectl get pods -n shop`",
        ],
        check: (w) => {
          const r = helmRev(w);
          const cl = w.clusters["training-cluster"];
          const d = cl.get("Deployment", "shop", "shop-web");
          return (
            !!r &&
            r.status === "deployed" &&
            r.chart === "web-1.3.0" &&
            !!d &&
            d.spec.template.spec.containers[0].image === "nginx:1.27" &&
            cl.healthy("shop", "shop-web", 3)
          );
        },
      },
    ],
    solution: [
      "helm history shop -n shop",
      "kubectl get pods -n shop",
      "helm get values shop -n shop",
      "helm rollback shop 1 -n shop",
      "kubectl get pods -n shop",
      "helm upgrade shop lab/web --version 1.3.0 -n shop -f values-prod.yaml",
      "kubectl rollout status deploy/shop-web -n shop",
      "helm list -n shop",
    ],
    debrief: {
      points: [
        "Helm はリリースのリビジョンを全部残す。helm history で何がいつ入ったかが分かり、helm rollback で任意のリビジョンに戻せる（戻すこと自体も新しいリビジョンになる）。",
        "helm upgrade は Pod が起動したかを待たない。--wait（失敗したら自動で戻すなら --atomic）を付けると、起動しないアップグレードを失敗として扱える。",
        "値は -f で渡すファイルにまとめ、Git で管理する。--set の打ち間違いは履歴に残らない値になりやすい。",
      ],
      commands: [
        ["helm list -n ns", "リリースの一覧"],
        ["helm history name -n ns", "リビジョンの履歴"],
        ["helm get values name -n ns", "そのリリースに渡した値"],
        ["helm rollback name N -n ns", "リビジョン N に戻す"],
        ["helm upgrade name chart -f values.yaml", "値ファイルで上げる"],
        ["helm template name chart -f values.yaml", "適用せずにマニフェストを見る"],
      ],
    },
  });

  /* ================================================================ Kustomize */
  const KZ = HOME + "/deploy";
  const BASE_DEPLOY = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
  labels:
    app: api
spec:
  replicas: 1
  selector:
    matchLabels:
      app: api
  template:
    metadata:
      labels:
        app: api
    spec:
      containers:
        - name: api
          image: registry.lab.local/shop/api:2.0
          ports:
            - containerPort: 8080
          envFrom:
            - configMapRef:
                name: api-conf
`;
  const BASE_SVC = `apiVersion: v1
kind: Service
metadata:
  name: api
spec:
  selector:
    app: api
  ports:
    - port: 80
      targetPort: 8080
`;
  const BASE_K = `resources:
  - deployment.yaml
  - service.yaml
configMapGenerator:
  - name: api-conf
    literals:
      - LOG_LEVEL=info
`;
  const STAGING_K = `namespace: staging
resources:
  - ../../base
labels:
  - pairs:
      env: staging
`;
  const PROD_K = `resources:
  - ../../base
labels:
  - pairs:
      env: prod
images:
  - name: registry.lab.local/shop/api
    newTag: "2.1"
patches:
  - path: log-level.yaml
  - target:
      kind: Deployment
      name: web
    patch: |-
      - op: replace
        path: /spec/replicas
        value: 3
`;
  const PROD_PATCH = `apiVersion: v1
kind: ConfigMap
metadata:
  name: api-conf
data:
  LOG_LEVEL: warn
`;
  const prodOk = (w) => {
    const cl = w.clusters["training-cluster"];
    const d = cl.get("Deployment", "prod", "api");
    return !!d && /:2\.1$/.test(d.spec.template.spec.containers[0].image) && cl.healthy("prod", "api", 3);
  };
  const defaultClean = (w) => {
    const cl = w.clusters["training-cluster"];
    return (
      !cl.get("Deployment", "default", "api") &&
      !cl.get("Service", "default", "api") &&
      !cl.list("ConfigMap", "default").some((c) => /^api-conf/.test(c.metadata.name))
    );
  };

  IG.registerMission({
    id: "k8s-09",
    track: "k8s",
    order: 9,
    difficulty: 3,
    par: 540,
    xp: 220,
    title: "Kustomize で本番だけ変える",
    summary: "base と overlay の仕組みを読み、本番用 overlay を直して正しい Namespace に出す",
    story: [
      "api のマニフェストは ~/deploy で Kustomize を使い、共通部分（base）と環境ごとの差分（overlays/staging・overlays/prod）に分けています。",
      "さっき本番に 2.1 を出そうと `kubectl apply -k overlays/prod` したところ、なぜか default の Namespace に 1 台だけ出てしまいました。",
      "本番用の overlay を直し、prod に 3 台で出してください。間違って default に出たものの片付けもお願いします。",
    ],
    cwd: KZ,
    setup(w, B) {
      const cl = shopCluster(w, B, ["default", "staging", "prod"]);
      w.addImage("registry.lab.local/shop/api:2.0", {
        kind: "app",
        app: "api",
        port: 8080,
        version: "2.0.3",
        size: "64MB",
      });
      w.addImage("registry.lab.local/shop/api:2.1", {
        kind: "app",
        app: "api",
        port: 8080,
        version: "2.1.0",
        size: "65MB",
      });
      B.files(w, {
        [KZ + "/base/kustomization.yaml"]: BASE_K,
        [KZ + "/base/deployment.yaml"]: BASE_DEPLOY,
        [KZ + "/base/service.yaml"]: BASE_SVC,
        [KZ + "/overlays/staging/kustomization.yaml"]: STAGING_K,
        [KZ + "/overlays/prod/kustomization.yaml"]: PROD_K,
        [KZ + "/overlays/prod/log-level.yaml"]: PROD_PATCH,
      });
      for (const s of ["kubectl apply -k overlays/staging", "kubectl apply -k overlays/prod"]) {
        const r = B.sh(w, s, KZ);
        if (r.code) throw new Error("k8s-09 setup: " + s + "\n" + r.out);
      }
      void cl;
    },
    objectives: [
      {
        title: "本番用に組み立てた結果を見る",
        detail: "overlays/prod から作られるマニフェストを、適用せずに表示する",
        hints: [
          "Kustomize は base に overlay の差分を重ねたマニフェストを作ります。適用せずに中身だけ見られます。",
          "`kubectl kustomize overlays/prod`（または `kustomize build overlays/prod`）。namespace と replicas に注目。",
        ],
        check: (w, c) => c.ran(/\b(kubectl\s+kustomize|kustomize\s+build)\b.*overlays\/prod/),
      },
      {
        title: "間違って default に出たものを片付ける",
        detail: "default の Namespace から api の Deployment・Service・ConfigMap を消す",
        hints: [
          "overlay に namespace が書かれていないので、今の接続先の default に出ました。",
          "overlay を直す前なら `kubectl delete -k overlays/prod` で、出したものだけをまとめて消せます。",
        ],
        check: (w) => defaultClean(w),
      },
      {
        title: "prod に 3 台で出す",
        detail: "overlays/prod を直し、prod の Namespace で api（2.1）を 3 台 Ready にする",
        hints: [
          "overlays/prod/kustomization.yaml には namespace が無く、台数を変える patches の target の name が web（正しくは api）です。",
          "`echo 'namespace: prod' >> overlays/prod/kustomization.yaml` → `sed -i 's/name: web/name: api/' overlays/prod/kustomization.yaml` → `kubectl apply -k overlays/prod`",
        ],
        check: (w) => prodOk(w) && defaultClean(w),
      },
    ],
    solution: [
      "kubectl kustomize overlays/prod",
      "kubectl get all,cm -n default",
      "kubectl delete -k overlays/prod",
      "echo 'namespace: prod' >> overlays/prod/kustomization.yaml",
      "sed -i 's/name: web/name: api/' overlays/prod/kustomization.yaml",
      "kubectl kustomize overlays/prod",
      "kubectl apply -k overlays/prod",
      "kubectl rollout status deploy/api -n prod",
      "kubectl get deploy,cm -n prod",
    ],
    debrief: {
      points: [
        "Kustomize は「共通の base」に「環境ごとの overlay」を重ねる。テンプレートの言語を覚えなくても、YAML のまま差分だけを書ける。",
        "namespace を overlay に書いておかないと、kubectl の今の接続先（ここでは default）に出てしまう。apply の前に kubectl kustomize で中身を確かめる。",
        "patches の target や images の名前が間違っていても、何も言わずに無視される。出力を見て、変えたつもりの値が入っているか確かめる。",
        "configMapGenerator は中身からハッシュ付きの名前を作り、Deployment の参照も書き換える。設定を変えると名前が変わるので、Pod が自動で入れ替わる。",
      ],
      commands: [
        ["kubectl kustomize dir", "組み立てた結果を見る"],
        ["kubectl apply -k dir", "組み立てて適用"],
        ["kubectl delete -k dir", "組み立てた物を削除"],
        ["kustomize edit set image name=new:tag", "イメージの差し替えを追記"],
      ],
    },
  });
  void U;
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
