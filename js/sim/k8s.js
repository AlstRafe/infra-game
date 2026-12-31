/* A Kubernetes, EKS or OpenShift cluster: its objects as they were sent (`objects`), what the API server does with a new
 * or a changed one, and what is in kube-system from the start. What happens by itself is in workloads.js, what can be seen
 * of it in kubelive.js, the network in kubenet.js, the rules in policy.js and the insides of the pods in pods.js. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const { stable } = U;
  const { KINDS, LIST, selects, fill, fieldProblems, problems, upgraded, canonical } = IG.kinds;
  const { iso, SYSTEM } = IG.workloads;
  const DAY = 86400e3;
  const LAST = "kubectl.kubernetes.io/last-applied-configuration";
  /** Kinds whose changes are counted (metadata.generation). */
  const COUNTED =
    /^(Deployment|ReplicaSet|StatefulSet|DaemonSet|Job|CronJob|HorizontalPodAutoscaler|PodDisruptionBudget|PriorityClass|Ingress|IngressClass|NetworkPolicy|CustomResourceDefinition)$/;
  /** What the API server and the controllers write into the metadata. */
  const OWN = ["creationTimestamp", "uid", "resourceVersion", "generation", "managedFields", "selfLink"];
  const CONTROLLED = /^(deployment\.kubernetes\.io\/revision|deprecated\.daemonset\.template\.generation)$/;
  const KEEPS_PODS = /^(Deployment|ReplicaSet|StatefulSet|DaemonSet|Job)$/;
  /** The state of a new object, before any controller has looked at it. */
  const UNSEEN = Object.assign({}, IG.kinds.BLANK, {
    Namespace: { phase: "Active" },
    PersistentVolumeClaim: { phase: "Pending" },
  });

  const matches = (selector, labels) =>
    !!selector && Object.keys(selector).length > 0 && selects({ matchLabels: selector }, labels);

  /** What kubectl apply makes of an object: `next` is the manifest, `last` the one before, `live` what is there. A list
   * of things with names (containers, env, ports, volumes) is put together by the names. */
  function merged(last, next, live) {
    if (U.isObj(next) && U.isObj(live)) {
      const out = {};
      for (const k of Object.keys(live)) if (!(k in next) && !(U.isObj(last) && k in last)) out[k] = live[k];
      for (const k of Object.keys(next)) out[k] = merged(U.isObj(last) ? last[k] : undefined, next[k], live[k]);
      return out;
    }
    const lists = Array.isArray(next) && Array.isArray(live) && next.length > 0;
    const by =
      lists &&
      ["name", "mountPath", "containerPort", "port", "ip"].find((k) =>
        next.concat(live).every((x) => U.isObj(x) && x[k] !== undefined),
      );
    if (by) {
      const before = Array.isArray(last) ? last : [];
      const of = (l, x) => l.find((y) => U.isObj(y) && y[by] === x[by]);
      return next
        .map((x) => merged(of(before, x), x, of(live, x)))
        .concat(live.filter((x) => !of(next, x) && !of(before, x)));
    }
    return next;
  }

  /** What the API server refuses, in the words of kubectl. reason: "NotFound", "Invalid" …; why: the server's own words. */
  class ApiError extends Error {
    constructor(text, reason = "", why = text) {
      super(text);
      Object.assign(this, { reason, why });
    }
  }
  /** file: the manifest that it came from. */
  /** What a manifest lacks to be one, in the words of kubectl's check, or "". */
  function lacks(m) {
    if (!U.isObj(m)) return "invalid object to validate";
    const none = [m.apiVersion ? "" : "apiVersion not set", m.kind ? "" : "kind not set"].filter(Boolean);
    return none.length > 1 ? `[${none.join(", ")}]` : none[0] || "";
  }
  const refusal = (reason, why, file, doing = "creating") =>
    new ApiError(`Error from server (${reason}): ${file ? `error when ${doing} "${file}": ` : ""}${why}`, reason, why);
  /** An object with mistakes in it. kubectl shows a single one as a list, several with the file that each is from. */
  const invalid = ({ kind, group }, name, list, file, doing = "creating") => {
    const words = list.length > 1 ? list.map((p) => `\n* ${p}`).join("") : list[0];
    const what = `${kind}${group ? "." + group : ""} "${name}" is invalid: `;
    const why = what + (list.length > 1 ? `[${list.join(", ")}]` : list[0]);
    return Object.assign(new ApiError(`The ${kind} "${name}" is invalid: ${words}`, "Invalid", why), {
      many: refusal("Invalid", why, file, doing).message,
      causes: list,
    });
  };

  /* ================================================================ what is in a cluster from the start */
  const critical = (more) => Object.assign({ priorityClassName: "system-cluster-critical" }, more);
  const everywhere = (more) =>
    Object.assign(
      { hostNetwork: true, priorityClassName: "system-node-critical", tolerations: [{ operator: "Exists" }] },
      more,
    );
  const asks = (cpu, memory, limit) =>
    Object.assign(
      { requests: Object.assign({ cpu }, memory ? { memory } : {}) },
      limit ? { limits: { memory: limit } } : {},
    );
  const port = (name, containerPort, more) => Object.assign({ name, containerPort }, more);
  const CONTROL = { key: "node-role.kubernetes.io/control-plane", effect: "NoSchedule", operator: "Exists" };
  const COREFILE = `.:53 {
    errors
    health {
       lameduck 5s
    }
    ready
    kubernetes cluster.local in-addr.arpa ip6.arpa {
       pods insecure
       fallthrough in-addr.arpa ip6.arpa
       ttl 30
    }
    prometheus :9153
    forward . /etc/resolv.conf {
       max_concurrent 1000
    }
    cache 30
    loop
    reload
    loadbalance
}
`;
  const DNS = (image) => ({
    name: "coredns",
    image,
    args: ["-conf", "/etc/coredns/Corefile"],
    ports: [port("dns", 53, { protocol: "UDP" }), port("dns-tcp", 53), port("metrics", 9153)],
    resources: asks("100m", "70Mi", "170Mi"),
    livenessProbe: { httpGet: { path: "/health", port: 8080 }, initialDelaySeconds: 60 },
    readinessProbe: { httpGet: { path: "/ready", port: 8181 } },
    volumeMounts: [{ name: "config-volume", mountPath: "/etc/coredns", readOnly: true }],
  });
  const dnsSpec = (image) =>
    critical({
      serviceAccountName: "coredns",
      nodeSelector: { "kubernetes.io/os": "linux" },
      tolerations: [{ key: "CriticalAddonsOnly", operator: "Exists" }, CONTROL],
      containers: [DNS(image)],
      volumes: [
        { name: "config-volume", configMap: { name: "coredns", items: [{ key: "Corefile", path: "Corefile" }] } },
      ],
    });
  const METRICS = critical({
    serviceAccountName: "metrics-server",
    nodeSelector: { "kubernetes.io/os": "linux" },
    containers: [
      {
        name: "metrics-server",
        image: "registry.k8s.io/metrics-server/metrics-server:v0.8.1",
        args: ["--cert-dir=/tmp", "--secure-port=10250", "--kubelet-insecure-tls", "--metric-resolution=15s"],
        ports: [port("https", 10250)],
        resources: asks("100m", "200Mi"),
      },
    ],
  });
  /** [kind, namespace, name, replicas (or null), labels, pod spec] */
  const WORKS = {
    kubernetes: [
      [
        "Deployment",
        "kube-system",
        "coredns",
        2,
        { "k8s-app": "kube-dns" },
        dnsSpec("registry.k8s.io/coredns/coredns:v1.14.3"),
      ],
      ["Deployment", "kube-system", "metrics-server", 1, { "k8s-app": "metrics-server" }, METRICS],
      [
        "Deployment",
        "kube-system",
        "local-path-provisioner",
        1,
        { app: "local-path-provisioner" },
        {
          serviceAccountName: "local-path-provisioner-service-account",
          containers: [
            {
              name: "local-path-provisioner",
              image: "rancher/local-path-provisioner:v0.0.36",
              command: ["local-path-provisioner", "start", "--config", "/etc/config/config.json"],
            },
          ],
        },
      ],
      [
        "DaemonSet",
        "kube-system",
        "traefik",
        null,
        { "app.kubernetes.io/name": "traefik" },
        {
          serviceAccountName: "traefik",
          containers: [
            {
              name: "traefik",
              image: "traefik:v3.8.1",
              args: [
                "--entryPoints.web.address=:8000/tcp",
                "--entryPoints.websecure.address=:8443/tcp",
                "--providers.kubernetesingress",
              ],
              ports: [port("web", 8000, { hostPort: 80 }), port("websecure", 8443, { hostPort: 443 })],
            },
          ],
        },
      ],
      [
        "DaemonSet",
        "kube-system",
        "kube-proxy",
        null,
        { "k8s-app": "kube-proxy" },
        everywhere({
          serviceAccountName: "kube-proxy",
          containers: [
            {
              name: "kube-proxy",
              image: "registry.k8s.io/kube-proxy:v1.37.4",
              command: ["/usr/local/bin/kube-proxy", "--config=/var/lib/kube-proxy/config.conf"],
            },
          ],
        }),
      ],
      [
        "DaemonSet",
        "kube-system",
        "calico-node",
        null,
        { "k8s-app": "calico-node" },
        everywhere({
          serviceAccountName: "calico-node",
          containers: [
            { name: "calico-node", image: "quay.io/calico/node:v3.32.1", resources: { requests: { cpu: "250m" } } },
          ],
        }),
      ],
      [
        "Deployment",
        "kube-system",
        "calico-kube-controllers",
        1,
        { "k8s-app": "calico-kube-controllers" },
        critical({
          serviceAccountName: "calico-kube-controllers",
          tolerations: [{ key: "CriticalAddonsOnly", operator: "Exists" }, CONTROL],
          containers: [{ name: "calico-kube-controllers", image: "quay.io/calico/kube-controllers:v3.32.1" }],
        }),
      ],
    ],
    eks: [
      [
        "Deployment",
        "kube-system",
        "coredns",
        2,
        { "k8s-app": "kube-dns" },
        dnsSpec("602401143452.dkr.ecr.ap-northeast-1.amazonaws.com/eks/coredns:v1.14.3-eksbuild.1"),
      ],
      ["Deployment", "kube-system", "metrics-server", 1, { "k8s-app": "metrics-server" }, METRICS],
      [
        "Deployment",
        "kube-system",
        "ebs-csi-controller",
        2,
        { app: "ebs-csi-controller" },
        critical({
          serviceAccountName: "ebs-csi-controller-sa",
          containers: [
            {
              name: "ebs-plugin",
              image: "602401143452.dkr.ecr.ap-northeast-1.amazonaws.com/eks/aws-ebs-csi-driver:v1.56.0",
              resources: asks("10m", "40Mi", "256Mi"),
            },
          ],
        }),
      ],
      [
        "DaemonSet",
        "kube-system",
        "aws-node",
        null,
        { "k8s-app": "aws-node" },
        everywhere({
          serviceAccountName: "aws-node",
          containers: [
            {
              name: "aws-node",
              image: "602401143452.dkr.ecr.ap-northeast-1.amazonaws.com/amazon-k8s-cni:v1.21.1-eksbuild.7",
              resources: asks("25m"),
            },
            {
              name: "aws-eks-nodeagent",
              image:
                "602401143452.dkr.ecr.ap-northeast-1.amazonaws.com/amazon/aws-network-policy-agent:v1.3.1-eksbuild.1",
              resources: asks("25m"),
            },
          ],
        }),
      ],
      [
        "DaemonSet",
        "kube-system",
        "kube-proxy",
        null,
        { "k8s-app": "kube-proxy" },
        everywhere({
          serviceAccountName: "kube-proxy",
          containers: [
            {
              name: "kube-proxy",
              image: "602401143452.dkr.ecr.ap-northeast-1.amazonaws.com/eks/kube-proxy:v1.37.1-minimal-eksbuild.2",
              resources: asks("100m"),
            },
          ],
        }),
      ],
    ],
    openshift: [
      [
        "DaemonSet",
        "openshift-dns",
        "dns-default",
        null,
        { "dns.operator.openshift.io/daemonset-dns": "default" },
        {
          priorityClassName: "system-node-critical",
          serviceAccountName: "dns",
          tolerations: [CONTROL],
          containers: [
            {
              name: "dns",
              image: "quay.io/openshift-release-dev/ocp-v5.0-art-dev@sha256:0f1c5b4a",
              ports: [port("dns", 5353, { protocol: "UDP" }), port("dns-tcp", 5353)],
              resources: asks("50m", "70Mi"),
            },
          ],
        },
      ],
      [
        "Deployment",
        "openshift-ingress",
        "router-default",
        2,
        { "ingresscontroller.operator.openshift.io/deployment-ingresscontroller": "default" },
        critical({
          serviceAccountName: "router",
          containers: [
            {
              name: "router",
              image: "quay.io/openshift-release-dev/ocp-v5.0-art-dev@sha256:7c2d9e61",
              ports: [port("http", 80), port("https", 443), port("metrics", 1936)],
              resources: asks("100m", "256Mi"),
            },
          ],
        }),
      ],
      [
        "Deployment",
        "openshift-monitoring",
        "metrics-server",
        2,
        { "app.kubernetes.io/name": "metrics-server" },
        critical({
          serviceAccountName: "metrics-server",
          containers: [
            {
              name: "metrics-server",
              image: "quay.io/openshift-release-dev/ocp-v5.0-art-dev@sha256:b84f03aa",
              ports: [port("https", 10250)],
              resources: asks("1m", "40Mi"),
            },
          ],
        }),
      ],
    ],
  };
  /** What the kubelet of a control-plane node starts from the files in /etc/kubernetes/manifests: [name, CPU, command]. */
  const STATIC = [
    ["etcd", "registry.k8s.io/etcd:3.7.0-0", "100m", "--data-dir=/var/lib/etcd"],
    ["kube-apiserver", "registry.k8s.io/kube-apiserver:v1.37.4", "250m", "--authorization-mode=Node,RBAC"],
    ["kube-controller-manager", "registry.k8s.io/kube-controller-manager:v1.37.4", "200m", "--leader-elect=true"],
    ["kube-scheduler", "registry.k8s.io/kube-scheduler:v1.37.4", "100m", "--leader-elect=true"],
  ];
  const CLASSES = {
    kubernetes: ["local-path", "rancher.io/local-path", true, {}],
    eks: ["gp2", "kubernetes.io/aws-ebs", false, { fsType: "ext4", type: "gp2" }],
    openshift: ["gp3-csi", "ebs.csi.aws.com", true, { encrypted: "true", type: "gp3" }],
  };
  const LOGS = {
    "coredns": (at, w) => [
      [at, ".:53"],
      [at, `[INFO] plugin/reload: Running configuration SHA512 = ${U.hex("corefile" + w, 128)}`],
      [at, "CoreDNS-1.14.3"],
      [at, "linux/amd64, go1.26.11, a6fde3f"],
    ],
    "kube-proxy": (at) =>
      ["Using iptables proxy", "Successfully retrieved node IP(s)", "Caches are synced for service config"].map(
        (t, i) => [
          at + i * 40,
          `I${IG.strftime("%m%d %H:%M:%S", at + i * 40)}.${String(200000 + i * 40000)}       1 server_linux.go:${132 + i}] "${t}"`,
        ],
      ),
    "metrics-server": (at) =>
      ["Generated self-signed cert (/tmp/apiserver.crt, /tmp/apiserver.key)", "Serving securely on [::]:10250"].map(
        (t, i) => [
          at + i * 300,
          `I${IG.strftime("%m%d %H:%M:%S", at + i * 300)}.${String(135175 + i * 142000)}       1 serving.go:${405 + i}] ${t}`,
        ],
      ),
  };

  class Cluster extends IG.Reach {
    constructor(world, o) {
      super();
      this.world = world;
      this.name = o.name;
      this.server = o.server || `https://${o.name}.lab.local:6443`;
      this.openshift = !!o.openshift;
      this.flavor = o.flavor || (o.openshift ? "openshift" : "kubernetes");
      const eks = this.flavor === "eks";
      this.version = o.version || (o.openshift ? "v1.36.7" : eks ? "v1.37.1-eks-3a7c5f2" : "v1.37.4");
      [, this.minor] = /^v(\d+\.\d+)/.exec(this.version) || [null, "1.37"];
      this.engine = o.openshift
        ? "cri-o://1.36.4-3.rhaos5.0.git2a9f1c7.el10"
        : eks
          ? "containerd://2.1.5"
          : "containerd://2.3.8";
      this.osImage = o.openshift
        ? "Red Hat Enterprise Linux CoreOS 10.2.20261213-1"
        : eks
          ? "Amazon Linux 2023.9.20251117"
          : "Ubuntu 22.04.4 LTS";
      this.appsDomain = o.appsDomain || "apps." + o.name + ".lab.local";
      this.users = o.users || { admin: { admin: true } };
      this.created = world.now() - 40 * DAY;
      this.objects = new Map();
      this.applied = new Map(); // the manifests that a mission began with, as kubectl apply has sent them
      this.lives = {}; // how often an object of a name has been deleted
      this.hushed = {}; // namespace → until when its events have been deleted
      this.podOf = new WeakMap(); // an object that has been given out → its pod
      this.seq = 1;
      this.rr = 0;
      this.nodes = (o.nodes || [{ name: "worker-1" }, { name: "worker-2" }]).map((n, i) =>
        Object.assign(
          {
            role: "worker",
            cpu: 4000,
            mem: 8192,
            ready: true,
            cordoned: false,
            labels: {},
            taints: n.role === "control-plane" ? [{ effect: CONTROL.effect, key: CONTROL.key }] : [],
            ip: `10.0.${o.subnet || 1}.${11 + i}`,
            index: i + 1,
            created: this.created,
            images: {}, // what has been pulled: image → {at, pod}
          },
          n,
        ),
      );
      this.found();
      for (const ns of o.namespaces || []) this.ensureNamespace(ns, true);
    }

    /* ------------------------------------------------------------ objects */
    key(kind, ns, name) {
      return `${kind}/${KINDS[kind] && KINDS[kind].ns ? ns : ""}/${name}`;
    }
    get(kind, ns, name) {
      if (IG.policy.RBAC.test(kind)) this.seedRoles();
      return this.objects.get(this.key(kind, ns, name)) || null;
    }
    list(kind, ns) {
      if (IG.policy.RBAC.test(kind)) this.seedRoles();
      const out = [];
      for (const o of this.objects.values())
        if (o.kind === kind && (ns == null || !KINDS[kind].ns || o.metadata.namespace === ns)) out.push(o);
      return out.sort((a, b) => (a.metadata.name < b.metadata.name ? -1 : a.metadata.name > b.metadata.name ? 1 : 0));
    }
    /** The id of an object: always the same for the same name, until it is deleted and made again. */
    uidOf(kind, ns, name) {
      const seed = `${this.name}/${kind}/${ns || ""}/${name}`;
      const h = U.hex("uid:" + seed, 32);
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
    }
    /** The id that an object of this name gets now. */
    freshUid(kind, ns, name) {
      const n = this.lives[this.key(kind, ns, name)];
      return this.uidOf(kind, ns, n ? `${name}#${n}` : name);
    }
    /** A namespace with what every one gets. */
    ensureNamespace(name, system) {
      if (this.get("Namespace", null, name)) return;
      const at = system ? this.created : undefined;
      const labels = { "kubernetes.io/metadata.name": name };
      this.store({ apiVersion: "v1", kind: "Namespace", metadata: { name, labels } }, at);
      this.furnish(name, at);
    }
    furnish(ns, at) {
      const make = (kind, name, more) => {
        if (!this.get(kind, ns, name))
          this.store(Object.assign({ apiVersion: "v1", kind, metadata: { name, namespace: ns } }, more), at);
      };
      const cert = `-----BEGIN CERTIFICATE-----\nMIIDBTCCAe2gAwIBAgII${U.hex(this.name + "ca", 44)}\n-----END CERTIFICATE-----\n`;
      make("ServiceAccount", "default");
      for (const name of this.openshift ? ["builder", "deployer"] : []) make("ServiceAccount", name);
      make("ConfigMap", "kube-root-ca.crt", { data: { "ca.crt": cert } });
      if (!this.openshift) return;
      make("ConfigMap", "openshift-service-ca.crt", { data: { "service-ca.crt": cert } });
      this.bindAccounts(ns, at);
      const { metadata: md } = this.get("Namespace", null, ns);
      const { annotations, labels } = this.marksOf(ns);
      md.annotations = Object.assign({}, annotations, md.annotations);
      md.labels = Object.assign({}, labels, md.labels);
    }
    /** What the API server keeps. created: when it was made, if not now. */
    store(obj, created) {
      const md = obj.metadata;
      const prev = this.objects.get(this.key(obj.kind, md.namespace, md.name));
      md.creationTimestamp = prev ? prev.metadata.creationTimestamp : iso(created || this.world.stamp());
      md.uid = prev ? prev.metadata.uid : this.freshUid(obj.kind, md.namespace, md.name);
      md.resourceVersion = String(1000 + this.seq++ * 7);
      if (COUNTED.test(obj.kind)) {
        const same = prev && stable([prev.spec, prev.value]) === stable([obj.spec, obj.value]);
        md.generation = prev ? (prev.metadata.generation || 1) + (same ? 0 : 1) : 1;
      }
      this.objects.set(this.key(obj.kind, md.namespace, md.name), obj);
      this.moves++;
      return obj;
    }
    /** An object that a controller makes: as if it had been sent. */
    admitted(obj) {
      return this.store(this.prepared(fill(obj), null));
    }
    /** What the API server and its controllers add to an object at once. */
    prepared(obj, prev) {
      const { kind, metadata: md, spec } = obj;
      const finalizer = { PersistentVolumeClaim: "pvc", PersistentVolume: "pv" }[kind];
      if (finalizer && !prev) md.finalizers = [`kubernetes.io/${finalizer}-protection`];
      if (kind === "Service") this.prepareService(obj, prev);
      if (kind === "Route") this.prepareRoute(obj);
      if (kind === "Namespace") {
        md.labels = Object.assign({ "kubernetes.io/metadata.name": md.name }, md.labels);
        delete obj.spec;
      }
      if (kind === "PersistentVolumeClaim" && spec.storageClassName === undefined && !prev)
        spec.storageClassName = this.defaultClass();
      if (kind === "Ingress" && !spec.ingressClassName && !(md.annotations || {})["kubernetes.io/ingress.class"]) {
        const c = this.list("IngressClass").find(
          (x) => (x.metadata.annotations || {})["ingressclass.kubernetes.io/is-default-class"] === "true",
        );
        if (c) spec.ingressClassName = c.metadata.name;
      }
      if (kind === "Job" && !prev && !spec.manualSelector) {
        const uid = this.freshUid("Job", md.namespace, md.name);
        const B = "batch.kubernetes.io/";
        const own = {
          [B + "controller-uid"]: uid,
          [B + "job-name"]: md.name,
          "controller-uid": uid,
          "job-name": md.name,
        };
        const t = spec.template;
        t.metadata = Object.assign({}, t.metadata, { labels: Object.assign({}, (t.metadata || {}).labels, own) });
        if (!md.labels || !Object.keys(md.labels).length) md.labels = Object.assign({}, t.metadata.labels);
        spec.selector = { matchLabels: { [B + "controller-uid"]: uid } };
        spec.manualSelector = false;
      }
      return obj;
    }
    prepareService(obj, prev) {
      const s = obj.spec;
      const { name, namespace } = obj.metadata;
      if (s.type === "ExternalName") {
        for (const k of ["clusterIP", "clusterIPs", "ipFamilies", "ipFamilyPolicy", "internalTrafficPolicy"])
          delete s[k];
        return;
      }
      const taken = new Set(
        this.list("Service")
          .filter((x) => x !== prev)
          .map((x) => x.spec.clusterIP),
      );
      if (!s.clusterIP) {
        s.clusterIP = prev && prev.spec.clusterIP;
        for (let i = 0; !s.clusterIP || (taken.has(s.clusterIP) && s.clusterIP !== "None"); i++)
          s.clusterIP = `10.96.${(U.hash(namespace + name + (i || "")) % 200) + 10}.${(U.hash(name + (i || "")) % 240) + 10}`;
      }
      Object.assign(s, { clusterIPs: [s.clusterIP], ipFamilies: ["IPv4"], ipFamilyPolicy: "SingleStack" });
      const open = /^(NodePort|LoadBalancer)$/.test(s.type);
      const used = new Set(
        this.list("Service")
          .filter((x) => x !== prev)
          .flatMap((x) => (x.spec.ports || []).map((p) => p.nodePort)),
      );
      s.ports = (s.ports || []).map((p, i) => {
        const out = Object.assign({}, p, { protocol: p.protocol || "TCP", targetPort: p.targetPort || p.port });
        if (!open) delete out.nodePort;
        else if (!out.nodePort) {
          const old = prev && (prev.spec.ports || []).find((x) => x.port === p.port);
          let n = (old && old.nodePort) || 30000 + (U.hash(name + i) % 2700);
          while (used.has(n)) n++;
          out.nodePort = n;
        }
        used.add(out.nodePort);
        return out;
      });
      if (!s.ports.length) delete s.ports;
      if (!open) delete s.externalTrafficPolicy;
    }
    prepareRoute(obj) {
      const md = obj.metadata;
      if (!obj.spec.host) {
        obj.spec.host = `${md.name}-${md.namespace}.${this.appsDomain}`;
        md.annotations = Object.assign({}, md.annotations, { "openshift.io/host.generated": "true" });
      }
      obj.spec.to = Object.assign({ kind: "Service", weight: 100 }, obj.spec.to);
      obj.spec.wildcardPolicy = obj.spec.wildcardPolicy || "None";
    }
    /** An object without what the server writes itself: to see whether something has changed. */
    stripForCompare(o) {
      const c = U.clone(o);
      delete c.status;
      const md = c.metadata || {};
      for (const k of OWN) delete md[k];
      for (const k of Object.keys(md.annotations || {})) if (k === LAST || CONTROLLED.test(k)) delete md.annotations[k];
      for (const k of ["annotations", "labels"]) if (md[k] && !Object.keys(md[k]).length) delete md[k];
      return c;
    }

    /* ------------------------------------------------------------ sending an object */
    /** Sends a manifest as kubectl apply -f or create -f does. Returns "deployment.apps/web created" (configured,
     * unchanged). Throws ApiError in the words of kubectl. */
    apply(manifest, defaultNs, opt = {}) {
      const { label, verb } = this.send(manifest, defaultNs, opt);
      return `${label} ${verb}`;
    }
    /** opt: {file, create: it must be new, replace: it must be there, merge: kubectl apply (only what the manifest says
     * is changed), dry: nothing is kept, validate: "strict" | "warn" | "ignore", warn: (text), user}.
     * Returns {label, verb, object (as it is then), changed, before}. */
    send(manifest, defaultNs, opt = {}) {
      const { file } = opt;
      const K = this.kindOf(manifest, opt);
      const { kind } = K;
      const raw = upgraded(U.clone(manifest));
      let sent = raw;
      const md = (sent.metadata = sent.metadata || {});
      if (!md.name && md.generateName && opt.create)
        md.name = md.generateName + U.suffix(md.generateName + this.seq++, 5);
      if (!md.name) throw nameless(K, md, defaultNs, opt);
      if (K.ns) md.namespace = md.namespace || defaultNs;
      else delete md.namespace;
      const { name, namespace: ns } = md;
      const label = `${K.display}/${name}`;
      const from = opt.quiet ? "" : file; // the words of "kubectl run" do not name a file
      if (K.ns && !this.get("Namespace", null, ns)) throw refusal("NotFound", `namespaces "${ns}" not found`, from);
      this.catchUp();
      const doing = opt.replace ? "replacing" : "creating";
      const whole = canonical(raw); // kubectl apply also writes down what the API server does not know
      const { unknown, wrong } = fieldProblems(sent);
      if (wrong || (unknown.length && !/^(warn|ignore)$/.test(opt.validate || ""))) {
        const why = wrong || `strict decoding error: ${unknown.map((u) => `unknown field "${u}"`).join(", ")}`;
        throw refusal(
          "BadRequest",
          `${kind} in version "${K.version}" cannot be handled as a ${kind}: ${why}`,
          from,
          doing,
        );
      }
      if (unknown.length) {
        if (opt.validate === "warn" && opt.warn) for (const u of unknown) opt.warn(`Warning: unknown field "${u}"`);
        sent = IG.kinds.known(sent);
      }
      sent = canonical(sent);
      const there = this.living(kind, ns, name);
      const prev = opt.create ? null : there;
      if (opt.replace && !prev) throw refusal("NotFound", `${K.full} "${name}" not found`, from, doing);
      const key = this.key(kind, ns, name);
      let obj = U.clone(sent);
      let quiet = false; // kubectl apply has nothing to send
      if (opt.merge) {
        // kubectl apply writes down what it has sent: what others have added since then stays
        const last = prev && this.lastSent(prev, key);
        if (prev && !last && opt.warn)
          opt.warn(
            `Warning: resource ${K.plural}/${name} is missing the ${LAST} annotation which is required by kubectl apply. kubectl apply should only be used on resources created declaratively by either kubectl create --save-config or kubectl apply. The missing annotation will be patched automatically.`,
          );
        if (prev) {
          const live = this.stripForCompare(prev);
          obj = merged(last || {}, obj, live);
          const noted = (prev.metadata.annotations || {})[LAST];
          quiet =
            !!last &&
            (!noted || noted === this.sentText(whole, ns)) &&
            stable(this.stripForCompare(merged(last, raw, live))) === stable(live);
        }
        obj.metadata.annotations = Object.assign({}, obj.metadata.annotations, { [LAST]: this.sentText(whole) });
      }
      for (const k of Object.keys((obj.metadata || {}).annotations || {}))
        if (CONTROLLED.test(k)) delete obj.metadata.annotations[k];
      delete obj.status;
      if (kind === "Service" && prev) easeService(obj.spec, prev.spec);
      const wrongs = problems(obj, this, prev);
      if (wrongs.length) throw invalid(K, name, wrongs, from, doing);
      const why = prev ? "" : this.unwanted(K, obj);
      if (why) throw refusal("Forbidden", `${K.full} "${name}" is forbidden: ${why}`, from);
      if (opt.create && there) throw refusal("AlreadyExists", `${K.full} "${name}" already exists`, from);
      obj = this.prepared(fill(obj), prev);
      if (prev && kind !== "Pod" && kind !== "Node") this.keepParts(prev, obj);
      const same = !!prev && stable(this.stripForCompare(prev)) === stable(this.stripForCompare(obj));
      const verb = !prev ? "created" : (opt.merge ? quiet : same) ? "unchanged" : "configured";
      const before = prev && U.clone(prev);
      if (opt.dry) return { label, verb, object: this.asDone(obj, prev), changed: !same, before };
      if (same && prev && opt.merge && kind !== "Pod" && kind !== "Node")
        prev.metadata.annotations = Object.assign({}, prev.metadata.annotations, {
          [LAST]: obj.metadata.annotations[LAST],
        });
      if (!same) this.keep(K, obj, prev, from, opt.who);
      if (this.world.bootstrap && !opt.merge) this.applied.set(key, sent);
      if (kind === "Namespace" && !prev) {
        this.furnish(name);
        if (this.openshift && opt.owner) this.giveProject(name, opt.owner);
      }
      const first = prev || this.world.bootstrap ? null : this.unseen(kind, ns, name);
      this.reconcile();
      if (!same && !this.world.bootstrap) this.world.emit(`${label} ${verb} (${this.name})`);
      return { label, verb, object: first || this.object(kind, ns, name), changed: !same, before };
    }
    /** A new object as the API server answers with it. */
    unseen(kind, ns, name) {
      if (kind !== "Pod") {
        const o = U.clone(this.get(kind, ns, name));
        return o && UNSEEN[kind] ? Object.assign(o, { status: U.clone(UNSEEN[kind]) }) : o;
      }
      const o = this.object(kind, ns, name);
      const { nodeName, ...spec } = o.spec;
      void nodeName;
      return Object.assign({}, o, { spec, status: { phase: "Pending", qosClass: o.status.qosClass } });
    }
    /** The kind of a manifest; throws what kubectl says when it cannot tell. */
    kindOf(m, { file = "-", validate = "" } = {}) {
      const why = lacks(m);
      if (why && (!U.isObj(m) || !/^(false|ignore)$/.test(validate)))
        throw new ApiError(
          `error: error validating "${file}": error validating data: ${why}; if you choose to ignore these errors, turn validation off with --validate=false`,
        );
      if (why)
        throw new ApiError(
          `error: unable to decode "${file}": Object '${m.kind ? "apiVersion" : "Kind"}' is missing in '${U.stable(m)}'`,
        );
      const K = KINDS[m.kind];
      const old = m.kind === "HorizontalPodAutoscaler" && m.apiVersion === "autoscaling/v1";
      if (K && (K.api === m.apiVersion || old) && (!K.openshift || this.openshift)) return K;
      const { name = "", namespace = "" } = m.metadata || {};
      throw new ApiError(
        `error: resource mapping not found for name: "${name}" namespace: "${namespace}" from "${file}": no matches for kind "${m.kind}" in version "${m.apiVersion}"\nensure CRDs are installed first`,
      );
    }
    /** An object as it is kept (pods and nodes: as they are shown), or null. */
    living(kind, ns, name) {
      if (kind === "Pod" || kind === "Node") return this.object(kind, ns, name);
      if (kind === "Project") return this.get("Namespace", null, name);
      const o = this.get(kind, ns, name);
      if (o || !/^(ReplicaSet|Endpoints|EndpointSlice|ControllerRevision|Lease|CSINode)$/.test(kind)) return o;
      return this.object(kind, ns, name);
    }
    /** A manifest as kubectl apply writes it down in the annotation. */
    sentText(sent, ns) {
      const o = U.clone(sent);
      const md = (o.metadata = Object.assign({}, o.metadata));
      if (ns) md.namespace = md.namespace || ns;
      md.annotations = Object.assign({}, md.annotations);
      delete md.annotations[LAST];
      for (const k of OWN) delete md[k];
      return JSON.stringify(sorted(o)) + "\n";
    }
    /** What kubectl apply has sent for an object the last time, or null. */
    lastSent(o, key) {
      const text = (o.metadata.annotations || {})[LAST];
      if (!text) return this.applied.get(key) || null;
      try {
        return JSON.parse(text);
      } catch (e) {
        return null;
      }
    }
    /** Why something new is not let in, or "". A pod is looked at in newPod. */
    unwanted(K, obj) {
      const { namespace: ns } = obj.metadata;
      if (!K.ns) return "";
      const space = this.get("Namespace", null, ns);
      if (space.metadata.deletionTimestamp)
        return `unable to create new content in namespace ${ns} because it is being terminated`;
      if (K.kind === "Pod" || !this.list("ResourceQuota", ns).length) return "";
      const size = K.kind === "PersistentVolumeClaim" ? U.mem(((obj.spec.resources || {}).requests || {}).storage) : 0;
      const { type = "" } = obj.spec || {};
      return this.overQuota(ns, (k) => {
        const [word] = k.replace(/^count\//, "").split(".");
        if (k === "requests.storage") return size;
        if (k === "services.loadbalancers") return type === "LoadBalancer" ? 1 : 0;
        if (k === "services.nodeports") return /^(NodePort|LoadBalancer)$/.test(type) ? 1 : 0;
        return word === K.plural ? 1 : 0;
      });
    }
    /** What a change does not take away: the state, and who the object belongs to. */
    keepParts(prev, obj) {
      if (prev.status) obj.status = U.clone(prev.status);
      const { finalizers, ownerReferences, deletionTimestamp } = prev.metadata;
      const md = obj.metadata;
      if (finalizers && !md.finalizers) md.finalizers = finalizers;
      if (ownerReferences && !md.ownerReferences) md.ownerReferences = ownerReferences;
      if (deletionTimestamp) md.deletionTimestamp = deletionTimestamp;
      if (obj.kind === "PersistentVolumeClaim" && prev.spec.volumeName) obj.spec.volumeName = prev.spec.volumeName;
    }
    /** An object that is only looked at (--dry-run=server): with what it would get. */
    asDone(obj, prev) {
      const { namespace: ns, name } = obj.metadata;
      const md = Object.assign({}, obj.metadata);
      if (!prev) {
        Object.assign(md, { creationTimestamp: iso(this.world.now()), uid: this.freshUid(obj.kind, ns, name) });
        if (COUNTED.test(obj.kind)) md.generation = 1;
        const status = obj.kind === "Pod" ? { phase: "Pending", qosClass: this.qosOf(obj.spec) } : UNSEEN[obj.kind];
        return Object.assign({}, obj, { metadata: md }, status ? { status } : {});
      }
      // what only the cluster writes stays as it is
      const now = this.object(obj.kind, ns, name) || prev;
      const { creationTimestamp, uid, resourceVersion, generation, annotations = {} } = now.metadata;
      Object.assign(md, { creationTimestamp, uid, resourceVersion });
      if (generation) md.generation = generation + (stable(prev.spec) === stable(obj.spec) ? 0 : 1);
      for (const [k, v] of Object.entries(annotations))
        if (CONTROLLED.test(k)) md.annotations = Object.assign({}, md.annotations, { [k]: v });
      return Object.assign({}, obj, { metadata: md }, now.status ? { status: now.status } : {});
    }
    /** Puts a new or a changed object in its place. */
    keep(K, obj, prev, file, who) {
      const { name, namespace: ns, labels, annotations, generateName } = obj.metadata;
      if (K.kind === "Node") return this.changeNode(name, obj);
      if (K.kind === "Project") return this.ensureNamespace(name);
      if (K.kind !== "Pod") {
        // a ReplicaSet of a Deployment is set right by that at once
        if (prev && !this.objects.has(this.key(K.kind, ns, name))) return undefined;
        return this.store(obj);
      }
      if (prev) return this.changePod(this.podNamed(ns, name) || this.leaving.find((p) => p.name === name), obj);
      const old = this.leaving.find((p) => p.ns === ns && p.name === name);
      if (old) throw refusal("AlreadyExists", `object is being deleted: pods "${name}" already exists`, file);
      if (!this.newPod(ns, { name, labels, annotations, spec: obj.spec, generateName, who }))
        throw refusal("Forbidden", this.refusal, file);
      return undefined;
    }
    /** What may be changed of a pod that is there: its labels, annotations and images. */
    changePod(pod, obj) {
      const { spec } = obj;
      const was = this.podObject(pod).spec;
      const FREE = ["activeDeadlineSeconds", "tolerations", "terminationGracePeriodSeconds"];
      const plain = (s) => {
        const c = U.clone(s);
        for (const k of FREE) delete c[k];
        for (const x of (c.containers || []).concat(c.initContainers || [])) delete x.image;
        return stable(c);
      };
      if (plain(was) !== plain(spec))
        throw invalid(KINDS.Pod, pod.name, [
          "spec: Forbidden: pod updates may not change fields other than `spec.containers[*].image`,`spec.initContainers[*].image`,`spec.activeDeadlineSeconds`,`spec.tolerations` (only additions to existing tolerations),`spec.terminationGracePeriodSeconds` (allow it to be set to 1 if it was previously negative)",
        ]);
      const of = (list, name) => (list || []).find((x) => x.name === name);
      for (const c of (pod.spec.containers || []).concat(pod.spec.initContainers || [])) {
        const { image } = of(spec.containers, c.name) || of(spec.initContainers, c.name) || c;
        if (image === c.image) continue;
        c.image = image;
        if (pod.good) delete pod.good[c.name];
        this.renew(pod, c.name);
      }
      pod.labels = Object.assign({}, obj.metadata.labels);
      pod.annotations = Object.assign({}, obj.metadata.annotations);
      pod.version = 1000 + this.seq++ * 7;
      this.moves++;
    }
    /** kubectl debug: one more container in a pod that is there. dry: nothing is kept. */
    addLate(pod, c, dry = false) {
      const had = this.latesOf(pod);
      const others = (pod.spec.containers || []).concat(pod.spec.initContainers || []);
      const at = `spec.ephemeralContainers[${had.length}]`;
      const wrong = had.some((x) => x.name === c.name)
        ? `spec.ephemeralContainers: Forbidden: existing ephemeral containers "${c.name}" may not be changed`
        : others.some((x) => x.name === c.name)
          ? `${at}.name: Duplicate value: "${c.name}"`
          : c.targetContainerName && !others.some((x) => x.name === c.targetContainerName)
            ? `${at}.targetContainerName: Not found: "${c.targetContainerName}"`
            : "";
      if (wrong) throw invalid(KINDS.Pod, pod.name, [wrong]);
      if (dry) return;
      const now = this.world.now();
      pod.spec.ephemeralContainers = had.concat(c);
      IG.kinds.fillPod(pod.spec);
      pod.added = Object.assign({}, pod.added, { [c.name]: now + 900 });
      const { images } = this.nodes.find((n) => n.name === pod.node) || { images: {} };
      if (!images[c.image]) images[c.image] = { at: now, pod: pod.uid };
      pod.version = 1000 + this.seq++ * 7;
      this.moves++;
    }
    /** A request for a certificate is approved or denied; an approved one is signed at once. */
    judge(name, condition) {
      const o = this.get("CertificateSigningRequest", null, name);
      const { conditions = [], ...status } = o.status || {};
      o.status = Object.assign(status, { conditions: conditions.filter((c) => c.type !== condition.type) });
      o.status.conditions.push(condition);
      if (condition.type === "Approved")
        o.status.certificate = U.b64(
          `-----BEGIN CERTIFICATE-----\n${U.b64(U.hex(o.metadata.uid, 90))}\n-----END CERTIFICATE-----\n`,
        );
      this.moves++;
    }
    /** What an administrator changes of a node: labels, annotations, taints, and whether it takes pods. */
    changeNode(name, obj) {
      const n = this.nodes.find((x) => x.name === name);
      const base = this.nodeLabels(Object.assign({}, n, { labels: {} }));
      n.labels = Object.fromEntries(Object.entries(obj.metadata.labels || {}).filter(([k, v]) => base[k] !== v));
      n.annotations = Object.fromEntries(
        Object.entries(obj.metadata.annotations || {}).filter(
          ([k]) => !/^(node\.alpha|projectcalico|volumes)\./.test(k),
        ),
      );
      n.taints = ((obj.spec || {}).taints || []).filter((t) => !/^node\.kubernetes\.io\//.test(t.key));
      n.cordoned = !!(obj.spec || {}).unschedulable;
      this.moves++;
    }

    /* ------------------------------------------------------------ taking away */
    /** Deletes an object with what belongs to it. seconds: the grace time of its pods (else their own); orphan: what
     * belongs to it stays. False: it was not there.
     * @param {{seconds?: number, orphan?: boolean}} [opt] */
    remove(kind, ns, name, opt = {}) {
      const { seconds, orphan = false } = opt;
      this.catchUp();
      const done = this.take(kind === "Project" ? "Namespace" : kind, ns, name, seconds, orphan);
      if (done) this.reconcile();
      return done;
    }
    take(kind, ns, name, seconds, orphan) {
      if (kind === "Pod") {
        const pod = this.podNamed(ns, name);
        const late = this.leaving.find((p) => p.ns === ns && p.name === name);
        if (pod) this.drop([pod], seconds);
        else if (late && seconds === 0) this.leaving = this.leaving.filter((p) => p !== late);
        return !!(pod || late);
      }
      if (kind === "Node") {
        const n = this.nodes.find((x) => x.name === name);
        if (!n) return false;
        this.nodes = this.nodes.filter((x) => x !== n);
        this.drop(
          this.everyPod().filter((p) => p.node === name),
          0,
        );
        this.moves++;
        return true;
      }
      if (kind === "Event") {
        this.hushed[ns] = this.world.now();
        this.events = this.events.filter((e) => e.ns !== ns);
        return true;
      }
      const o = this.get(kind, ns, name);
      if (!o) {
        if (kind !== "ReplicaSet") return !!this.object(kind, ns, name);
        for (const d of this.list("Deployment", ns)) {
          const all = this.deployHistory(ns, d.metadata.name);
          const i = all.findIndex((r) => `${d.metadata.name}-${r.hash}` === name);
          if (i < 0) continue;
          // the one of now comes back at once, with new pods; an old revision is gone for good
          this.drop(
            this.podsOf(d).filter((p) => p.hash === all[i].hash),
            seconds,
          );
          if (i < all.length - 1) all.splice(i, 1);
          this.moves++;
          return true;
        }
        return false;
      }
      if (KEEPS_PODS.test(kind)) {
        const mine = this.podsOf(o);
        if (!orphan) this.drop(mine, seconds);
        else if (kind === "Deployment") {
          // its ReplicaSets go on without it
          const sets = this.deployHistory(ns, name).map((r) => this.setOf(o, r));
          this.forget(o);
          for (const s of sets) {
            delete s.status;
            delete s.metadata.ownerReferences;
            this.store(s);
          }
          for (const p of mine) p.owner = null;
          return true;
        } else for (const p of mine) p.by = null;
        const { whenDeleted } = (kind === "StatefulSet" && o.spec.persistentVolumeClaimRetentionPolicy) || {};
        if (whenDeleted === "Delete")
          for (const t of o.spec.volumeClaimTemplates || [])
            for (const p of mine) this.take("PersistentVolumeClaim", ns, `${t.metadata.name}-${p.name}`);
      }
      if (kind === "CronJob" && !orphan)
        for (const j of this.list("Job", ns))
          if ((j.metadata.ownerReferences || []).some((r) => r.uid === o.metadata.uid))
            this.take("Job", ns, j.metadata.name, seconds, false);
      const now = iso(this.world.now());
      if (kind === "Namespace") {
        o.metadata.deletionTimestamp = o.metadata.deletionTimestamp || now;
        for (const x of [...this.objects.values()])
          if (x.metadata.namespace === name && x.kind !== "PersistentVolumeClaim") this.forget(x);
        this.drop(
          this.home(name).filter((p) => p.ns === name),
          seconds,
        );
        this.moves++;
        return true; // letGo() ends it when its pods are gone
      }
      const held =
        kind === "PersistentVolumeClaim"
          ? this.usersOf(o).length > 0
          : kind === "PersistentVolume" && !!(o.status && o.status.phase === "Bound");
      if (held) {
        o.metadata.deletionTimestamp = o.metadata.deletionTimestamp || now;
        o.metadata.deletionGracePeriodSeconds = 0;
        this.moves++;
      } else this.forget(o);
      return true;
    }
    /** An object is really gone. */
    forget(o) {
      const { namespace: ns, name, uid } = o.metadata;
      const key = this.key(o.kind, ns, name);
      if (this.objects.get(key) !== o) return;
      this.objects.delete(key);
      this.applied.delete(key);
      this.lives[key] = (this.lives[key] || 0) + 1;
      delete this.memos[uid];
      this.history.delete(key);
      this.moves++;
      if (o.kind === "PersistentVolumeClaim") delete this.making[`${ns}/${name}`];
      if (o.kind === "PersistentVolume" && (o.metadata.annotations || {})["pv.kubernetes.io/provisioned-by"])
        this.wipe(o);
      if (o.kind !== "Namespace") return;
      for (const x of [...this.objects.values()]) if (x.metadata.namespace === name) this.forget(x);
      this.events = this.events.filter((e) => e.ns !== name);
    }

    /* ------------------------------------------------------------ time */
    /** Everything that has happened by itself until now, before somebody changes something. */
    catchUp() {
      if (!this.busy && !this.world.bootstrap) this.reconcile();
    }

    /* ------------------------------------------------------------ nodes */
    nodeState(n) {
      const host = n.host ? this.world.hosts[n.host] : null;
      const kubelet = host ? host.services.kubelet !== "inactive" : true;
      const diskPressure = host ? host.diskPct() >= 85 : !!n.diskPressure;
      const ready = n.ready && kubelet;
      const taints = n.taints.slice();
      if (diskPressure) taints.push({ effect: "NoSchedule", key: "node.kubernetes.io/disk-pressure" });
      if (!ready) taints.push({ effect: "NoSchedule", key: "node.kubernetes.io/unreachable" });
      if (n.cordoned) taints.push({ effect: "NoSchedule", key: "node.kubernetes.io/unschedulable" });
      return { ready, diskPressure, taints, kubelet, diskPct: host ? host.diskPct() : 40 };
    }

    /* ------------------------------------------------------------ helpers for missions & UI */
    deployPods(ns, name) {
      return this.home(ns).filter((p) => p.ns === ns && p.owner === name);
    }
    readyCount(ns, name) {
      const d = this.get("Deployment", ns, name);
      if (!d) return 0;
      const hash = this.templateHash(d.spec.template);
      return this.deployPods(ns, name).filter((p) => p.hash === hash && this.podStatus(p, true).ready).length;
    }
    healthy(ns, name, n) {
      const d = this.get("Deployment", ns, name);
      if (!d) return false;
      const want = n ?? d.spec.replicas ?? 1;
      return this.readyCount(ns, name) >= want && this.deployPods(ns, name).every((p) => this.podStatus(p, true).ready);
    }

    /* ------------------------------------------------------------ the beginning */
    /** What the installer of the cluster has made, 40 days ago. */
    found() {
      const { world, created, flavor } = this;
      const early = world.bootstrap;
      const make = (o) => this.store(this.prepared(fill(o), null), created);
      const spaces = ["default", "kube-node-lease", "kube-public", "kube-system"];
      if (this.openshift) spaces.push("openshift", "openshift-dns", "openshift-ingress", "openshift-monitoring");
      for (const ns of spaces) this.ensureNamespace(ns, true);
      for (const [name, value, description] of [
        [
          "system-cluster-critical",
          2000000000,
          "Used for system critical pods that must run in the cluster, but can be moved to another node if necessary.",
        ],
        [
          "system-node-critical",
          2000001000,
          "Used for system critical pods that must not be moved from their current node.",
        ],
      ])
        make({ apiVersion: "scheduling.k8s.io/v1", kind: "PriorityClass", metadata: { name }, value, description });
      make({
        apiVersion: "v1",
        kind: "Service",
        metadata: {
          name: "kubernetes",
          namespace: "default",
          labels: { component: "apiserver", provider: "kubernetes" },
        },
        spec: { clusterIP: "10.96.0.1", ports: [{ name: "https", port: 443, targetPort: 6443 }] },
      });
      const service = (ns, name, labels, ports, selector, more) =>
        make({
          apiVersion: "v1",
          kind: "Service",
          metadata: { name, namespace: ns, labels },
          spec: Object.assign({ selector, ports }, more),
        });
      const dns = [
        { name: "dns", port: 53, protocol: "UDP" },
        { name: "dns-tcp", port: 53, protocol: "TCP" },
        { name: "metrics", port: 9153, protocol: "TCP" },
      ];
      if (this.openshift)
        service(
          "openshift-dns",
          "dns-default",
          {},
          dns.map((p) => Object.assign({}, p, { targetPort: p.name })),
          { "dns.operator.openshift.io/daemonset-dns": "default" },
          { clusterIP: "10.96.0.10" },
        );
      else {
        service(
          "kube-system",
          "kube-dns",
          { "k8s-app": "kube-dns", "kubernetes.io/cluster-service": "true", "kubernetes.io/name": "CoreDNS" },
          dns,
          { "k8s-app": "kube-dns" },
          { clusterIP: "10.96.0.10" },
        );
        service(
          "kube-system",
          "metrics-server",
          { "k8s-app": "metrics-server" },
          [{ name: "https", port: 443, targetPort: "https" }],
          { "k8s-app": "metrics-server" },
        );
        make({
          apiVersion: "v1",
          kind: "ConfigMap",
          metadata: { name: "coredns", namespace: "kube-system" },
          data: { Corefile: COREFILE },
        });
      }
      if (flavor === "kubernetes") {
        service(
          "kube-system",
          "traefik",
          { "app.kubernetes.io/name": "traefik" },
          [
            { name: "web", port: 80, targetPort: "web" },
            { name: "websecure", port: 443, targetPort: "websecure" },
          ],
          { "app.kubernetes.io/name": "traefik" },
        );
        make({
          apiVersion: "networking.k8s.io/v1",
          kind: "IngressClass",
          metadata: {
            name: "traefik",
            annotations: { "ingressclass.kubernetes.io/is-default-class": "true" },
            labels: { "app.kubernetes.io/name": "traefik" },
          },
          spec: { controller: "traefik.io/ingress-controller" },
        });
      }
      if (this.openshift) this.foundOpenShift();
      if (this.openshift)
        make({
          apiVersion: "networking.k8s.io/v1",
          kind: "IngressClass",
          metadata: { name: "openshift-default" },
          spec: {
            controller: "openshift.io/ingress-to-route",
            parameters: { apiGroup: "operator.openshift.io", kind: "IngressController", name: "default" },
          },
        });
      for (const part of ["etcd-0", "scheduler", "controller-manager"])
        make({
          apiVersion: "v1",
          kind: "ComponentStatus",
          metadata: { name: part },
          conditions: [{ type: "Healthy", status: "True", message: "ok" }],
        });
      const [name, provisioner, first, parameters] = CLASSES[flavor] || CLASSES.kubernetes;
      make(
        Object.assign(
          {
            apiVersion: "storage.k8s.io/v1",
            kind: "StorageClass",
            metadata: Object.assign(
              { name },
              first ? { annotations: { "storageclass.kubernetes.io/is-default-class": "true" } } : {},
            ),
          },
          Object.keys(parameters).length ? { parameters } : {},
          { provisioner, volumeBindingMode: "WaitForFirstConsumer" },
        ),
      );
      if (this.openshift) this.get("StorageClass", null, name).allowVolumeExpansion = true;
      const works = WORKS[flavor] || WORKS.kubernetes;
      for (const [kind, ns, n, replicas, labels, spec] of works) {
        const account = spec.serviceAccountName;
        if (account && !this.get("ServiceAccount", ns, account))
          make({ apiVersion: "v1", kind: "ServiceAccount", metadata: { name: account, namespace: ns } });
        make({
          apiVersion: "apps/v1",
          kind,
          metadata: { name: n, namespace: ns, labels: Object.assign({}, labels) },
          spec: Object.assign(replicas === null ? {} : { replicas }, {
            selector: { matchLabels: Object.assign({}, labels) },
            template: { metadata: { labels: Object.assign({}, labels) }, spec: U.clone(spec) },
          }),
        });
      }
      world.bootstrap = false;
      try {
        world.during(created, () => {
          this.until = created;
          for (const n of flavor === "kubernetes" ? this.nodes.filter((x) => x.role === "control-plane") : [])
            for (const [part, image, cpu, arg] of STATIC) this.staticPod(n, part, image, cpu, arg);
          this.busy = true;
          this.turn();
          this.busy = false;
        });
      } finally {
        world.bootstrap = early;
        this.busy = false;
      }
      this.events = []; // that was 40 days ago
      this.ran = 0;
      for (const p of this.systemPods) {
        const [part] = Object.keys(LOGS).filter((k) => p.name.startsWith(k + "-"));
        p.logs = part ? LOGS[part](p.createdAt, this.name).map(([at, text]) => ({ at, text: text + "\n" })) : [];
      }
    }
    staticPod(n, part, image, cpu, arg) {
      const { annotations } = { annotations: { "kubernetes.io/config.hash": U.hex(part + n.name, 32) } };
      Object.assign(annotations, {
        "kubernetes.io/config.mirror": annotations["kubernetes.io/config.hash"],
        "kubernetes.io/config.source": "file",
      });
      const spec = IG.kinds.fillPod({
        hostNetwork: true,
        nodeName: n.name,
        priorityClassName: "system-node-critical",
        tolerations: [{ effect: "NoExecute", operator: "Exists" }],
        automountServiceAccountToken: false,
        containers: [{ name: part, image, command: [part, arg], resources: { requests: { cpu } } }],
      });
      this.newPod("kube-system", {
        name: `${part}-${n.name}`,
        by: { kind: "Node", name: n.name },
        labels: { component: part, tier: "control-plane" },
        annotations,
        spec,
      });
    }
    /** Does a pod belong to the cluster itself? Its images are not looked into: it runs. */
    isPart(ns, spec) {
      return SYSTEM.test(ns) && (spec.containers || []).every((c) => PARTS.has(c.image));
    }
  }
  /** The images of the cluster's own pods. */
  const PARTS = new Set(
    Object.values(WORKS)
      .flat()
      .flatMap(([, , , , , spec]) => spec.containers.map((c) => c.image))
      .concat(STATIC.map(([, image]) => image)),
  );

  /** A Service that no longer wants node ports loses them. */
  function easeService(s, was) {
    const open = (x) => /^(NodePort|LoadBalancer)$/.test(x.type || "");
    if (open(s) || !open(was)) return;
    for (const p of s.ports || []) if ((was.ports || []).some((q) => q.nodePort === p.nodePort)) delete p.nodePort;
    delete s.externalTrafficPolicy;
    delete s.allocateLoadBalancerNodePorts;
  }
  function sorted(v) {
    if (Array.isArray(v)) return v.map(sorted);
    if (!U.isObj(v)) return v;
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, sorted(v[k])]),
    );
  }
  /** What kubectl says about a manifest without a name.
   * @param {any} opt */
  function nameless(K, md, ns, opt) {
    const { create, replace, file = "-" } = opt;
    if (md.generateName) return new ApiError(`error: from ${md.generateName}: cannot use generate name with apply`);
    if (create) return invalid(K, "", ["metadata.name: Required value: name or generateName is required"], opt.file);
    const { api, kind, plural } = K;
    const at = `Resource: "${api}, Resource=${plural}", GroupVersionKind: "${api}, Kind=${kind}"\nName: "", Namespace: "${K.ns ? md.namespace || ns : ""}"`;
    if (replace) return new ApiError(`error: resource name may not be empty`);
    return new ApiError(
      `error: error when retrieving current configuration of:\n${at}\nfrom server for: "${file}": resource name may not be empty`,
    );
  }

  IG.k8s = { Cluster, ApiError, KINDS, LIST, LAST, matches, merged, sorted, refusal, invalid, lacks };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
